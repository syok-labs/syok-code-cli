// Idle compaction (off unless switched on): when the interactive chat sits idle, summarize a long chat shortly before the
// provider's prompt cache of its last request expires, so the next turn starts small instead of re-reading everything cold.
// The timing rule follows T3 Code (MIT) as ported in Caveman Code (Apache-2.0); the code is Syok's own.
import type { Msg } from "./agent.ts";
import type { Profile } from "./profiles.ts";

/** Start this long before the cache expires, so the small chat is ready by the time it has. */
export const IDLE_LEAD_SEC = 120;
/** About 100,000 tokens (4 characters each). Below this a cold re-read is cheap, and a summary mostly loses context. */
export const IDLE_MIN_CHARS = 400_000;
/** The floor for a profile: never below the chat size at which the loop itself would start shortening. */
export const idleMinChars = (p: Profile): number => Math.max(IDLE_MIN_CHARS, p.compactAtChars);

/** When to start (milliseconds since 1970; it may already be past, meaning now), or null for never. */
export function idleCompactAt(s: { /** when the chat's last model request was sent */ lastRequestAt?: number; ttlSec: number; leadSec?: number; chars: number; minChars: number; pending: boolean; /** it already ran for this idle period */ done: boolean; now: number }): number | null {
  const lead = s.leadSec ?? IDLE_LEAD_SEC;
  if (s.lastRequestAt === undefined || s.done || s.pending || s.chars < s.minChars || !(s.ttlSec > lead)) return null;
  const expires = s.lastRequestAt + s.ttlSec * 1000;
  return s.now < expires ? expires - lead * 1000 : null; // past it (the computer slept): the cache is cold, leave the chat alone
}

/** Off unless switched on: "idle_compact": true (your config or the project's settings; a false in either wins) or
 * SYOK_IDLE_COMPACT=1. SYOK_IDLE_COMPACT=0 forces it off. Never inside GitHub Actions. */
export function idleCompactOn(settings: { idle_compact?: boolean }, cfg: { idle_compact?: boolean; defaults?: { idle_compact?: boolean } }, env: Record<string, string | undefined> = process.env): boolean {
  const e = env.SYOK_IDLE_COMPACT || "", set = [settings.idle_compact, cfg.idle_compact, cfg.defaults?.idle_compact];
  if (env.GITHUB_ACTIONS === "true" || /^(0|false|off|no)$/i.test(e)) return false;
  return /^(1|true|on|yes)$/i.test(e) || (set.includes(true) && !set.includes(false));
}

export interface IdleDeps {
  minChars: number;
  /** The last model request of the chat now open and how long its cache lives; undefined when unknown. */
  request: () => { at: number; ttlSec: number } | undefined;
  messages: () => Msg[] | undefined; chars: () => number;
  /** A background job or terminal is still running, or the person has started typing. */
  pending: () => boolean;
  summarize: (messages: Msg[], signal: AbortSignal) => Promise<{ messages: Msg[]; removed: number }>;
  apply: (messages: Msg[]) => void;
  debug?: (s: string) => void;
  now?: () => number; setTimer?: (fn: () => void, ms: number) => unknown; clearTimer?: (t: unknown) => void;
}
/** The timer around that rule: arm() when the chat starts waiting for the person, cancel() as soon as they type or send. */
export function idleCompactor(d: IdleDeps) {
  const now = d.now || Date.now;
  const setTimer = d.setTimer || ((fn: () => void, ms: number) => { const t = setTimeout(fn, ms); t.unref?.(); return t; });
  const clearTimer = d.clearTimer || ((t: unknown) => clearTimeout(t as ReturnType<typeof setTimeout>));
  let timer: unknown, running: AbortController | undefined, ranFor: number | undefined;
  const due = (pending: boolean) => {
    const r = d.request(), m = d.messages();
    if (!r || !m || m.length <= 12) return null; // the loop does not summarize 12 messages or fewer either
    const at = idleCompactAt({ lastRequestAt: r.at, ttlSec: r.ttlSec, chars: d.chars(), minChars: d.minChars, pending, done: ranFor === r.at, now: now() });
    return at === null ? null : { at, request: r.at, messages: m };
  };
  const fire = async () => {
    timer = undefined;
    try { // nothing here may reach the top of the program: it runs from a timer, while the person is away
      const go = due(d.pending()); if (!go) return;
      ranFor = go.request; const ctl = (running = new AbortController()), n = go.messages.length;
      const r = await d.summarize(go.messages, ctl.signal);
      // Only a real summary of the very chat that is still waiting.
      if (!ctl.signal.aborted && r.removed && d.messages() === go.messages && go.messages.length === n) d.apply(r.messages);
    } catch (e: any) { d.debug?.("idle compaction failed: " + (e?.message || e)); }
  };
  const cancel = () => { if (timer !== undefined) clearTimer(timer); timer = undefined; running?.abort(); running = undefined; };
  return { cancel, arm: () => { cancel(); const go = due(false); if (go) timer = setTimer(fire, Math.max(0, go.at - now())); } };
}
