// Pure helpers for the Syok hub. No Cloudflare types here, so `bun test` can import them.
const enc = new TextEncoder();
export const MAX_AGE_SECONDS = 300;
export const MAX_TASK_CHARS = 4000;

/** Compare two strings without stopping at the first difference. Different lengths are simply "not equal". */
export function timingSafeEqual(a: string, b: string): boolean {
  const x = enc.encode(a), y = enc.encode(b);
  if (x.length !== y.length) return false;
  let diff = 0;
  for (let i = 0; i < x.length; i++) diff |= x[i]! ^ y[i]!;
  return diff === 0;
}

async function hmacHex(secret: string, message: string): Promise<string> {
  const key = await crypto.subtle.importKey("raw", enc.encode(secret), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  const sig = new Uint8Array(await crypto.subtle.sign("HMAC", key, enc.encode(message)));
  let out = "";
  for (const b of sig) out += b.toString(16).padStart(2, "0");
  return out;
}

/** The timestamp must be plain digits and within 300 s of now (either direction). */
function freshTimestamp(timestamp: string | null | undefined, now: number): boolean {
  if (typeof timestamp !== "string" || !/^\d{1,12}$/.test(timestamp)) return false;
  return Math.abs(now - Number(timestamp)) <= MAX_AGE_SECONDS;
}

export interface SlackSigArgs { signingSecret: string | undefined; timestamp: string | null | undefined; signature: string | null | undefined; body: string; now: number }
/** Slack: v0=HMAC_SHA256(secret, "v0:<timestamp>:<raw body>"). Never throws. */
export async function verifySlackSignature(a: SlackSigArgs): Promise<boolean> {
  try {
    if (!a.signingSecret || typeof a.signature !== "string" || typeof a.body !== "string") return false;
    if (!freshTimestamp(a.timestamp, a.now)) return false;
    if (!/^v0=[0-9a-f]{64}$/.test(a.signature)) return false;
    return timingSafeEqual("v0=" + (await hmacHex(a.signingSecret, `v0:${a.timestamp}:${a.body}`)), a.signature);
  } catch { return false; }
}

export interface HookSigArgs { secret: string | undefined; timestamp: string | null | undefined; signature: string | null | undefined; body: string; now: number }
/** Generic endpoint: sha256=HMAC_SHA256(secret, "<timestamp>.<raw body>"). Never throws. */
export async function verifyHookSignature(a: HookSigArgs): Promise<boolean> {
  try {
    if (!a.secret || typeof a.signature !== "string" || typeof a.body !== "string") return false;
    if (!freshTimestamp(a.timestamp, a.now)) return false;
    if (!/^sha256=[0-9a-f]{64}$/.test(a.signature)) return false;
    return timingSafeEqual("sha256=" + (await hmacHex(a.secret, `${a.timestamp}.${a.body}`)), a.signature);
  } catch { return false; }
}

export interface SlashCommand { command: string; text: string; userId: string; channelId: string; teamId: string; responseUrl: string; triggerId: string }
export function parseSlashCommand(formBody: string): SlashCommand {
  const p = new URLSearchParams(formBody || "");
  const g = (k: string) => p.get(k) ?? "";
  return { command: g("command"), text: g("text"), userId: g("user_id"), channelId: g("channel_id"), teamId: g("team_id"), responseUrl: g("response_url"), triggerId: g("trigger_id") };
}

export type ParsedEvent =
  | { kind: "challenge"; challenge: string }
  | { kind: "mention"; userId: string; channelId: string; teamId: string; text: string; ts: string; threadTs: string; eventId: string }
  | { kind: "ignore" };
/** Events API payload. Only a plain `app_mention` from a person counts; bot messages, edits and any subtype are ignored. */
export function parseEvent(json: any): ParsedEvent {
  const ignore: ParsedEvent = { kind: "ignore" };
  if (!json || typeof json !== "object") return ignore;
  if (json.type === "url_verification") return typeof json.challenge === "string" ? { kind: "challenge", challenge: json.challenge } : ignore;
  if (json.type !== "event_callback") return ignore;
  const e = json.event;
  if (!e || typeof e !== "object" || e.type !== "app_mention") return ignore;
  if (e.bot_id || e.subtype || e.edited) return ignore;
  if (typeof e.user !== "string" || !e.user || typeof e.channel !== "string" || !e.channel || typeof e.ts !== "string") return ignore;
  return {
    kind: "mention", userId: e.user, channelId: e.channel, teamId: String(json.team_id ?? ""), text: String(e.text ?? ""),
    ts: e.ts, threadTs: typeof e.thread_ts === "string" && e.thread_ts ? e.thread_ts : e.ts, eventId: String(json.event_id ?? ""),
  };
}

export type TaskResult = { repo: string; task: string } | { error: "empty" | "repo-not-allowed" };
const REPO_RE = /^[A-Za-z0-9._-]+\/[A-Za-z0-9._-]+$/;
/** Parse a comma list of owner/name values (invalid entries are dropped). */
export function parseRepos(list: string | undefined): string[] {
  return (list || "").split(",").map((s) => s.trim()).filter((s) => REPO_RE.test(s));
}
export function parseTask(text: string, o: { repos: string[] }): TaskResult {
  let t = String(text ?? "");
  // Leading Slack mentions (<@U123> or <@U123|name>), then a leading @syok or /syok.
  for (;;) {
    const n = t.replace(/^\s*<@[A-Z0-9]+(\|[^>]*)?>/, "");
    if (n === t) break;
    t = n;
  }
  t = t.replace(/^\s*[@/]syok(?![A-Za-z0-9_-])/i, "").trim();
  t = t.replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&amp;/g, "&"); // Slack escapes these three
  let repo = o.repos[0];
  const m = /^(\S+)(?:\s+([\s\S]*))?$/.exec(t);
  if (m && REPO_RE.test(m[1]!)) {
    if (!o.repos.includes(m[1]!)) return { error: "repo-not-allowed" };
    repo = m[1]!;
    t = (m[2] ?? "").trim();
  }
  t = t.slice(0, MAX_TASK_CHARS).trim();
  if (!t) return { error: "empty" };
  if (!repo) return { error: "repo-not-allowed" };
  return { repo, task: t };
}

export interface AllowCfg { ALLOWED_SLACK_USERS?: string; ALLOWED_CHANNELS?: string; SLACK_TEAM_ID?: string }
const list = (s: string | undefined) => (s || "").split(",").map((x) => x.trim()).filter(Boolean);
/** DEFAULT DENY: with no ALLOWED_SLACK_USERS nobody is allowed. */
export function isAllowed(who: { userId: string; channelId: string; teamId: string }, cfg: AllowCfg): boolean {
  const users = list(cfg.ALLOWED_SLACK_USERS);
  if (users.length === 0 || !who.userId || !users.includes(who.userId)) return false;
  const channels = list(cfg.ALLOWED_CHANNELS);
  if (channels.length > 0 && !channels.includes(who.channelId)) return false;
  const team = (cfg.SLACK_TEAM_ID || "").trim();
  if (team && who.teamId !== team) return false;
  return true;
}

/** DEFAULT DENY for the chat adapters (Discord, Telegram, Teams): the id must be on the comma list; an empty or missing list allows nobody. */
export function isAllowedId(id: string | undefined, allowList: string | undefined): boolean {
  const ids = list(allowList);
  return ids.length > 0 && typeof id === "string" && id !== "" && ids.includes(id);
}

/** Where a chat job's answer goes back to: the chat, the conversation id and (Telegram) the message to answer. Written as a marker the job reads. */
export interface ChatRef { kind: "discord" | "telegram" | "teams"; conversation: string; message?: string }
export function buildIssue(o: { task: string; slack?: { channel: string; ts?: string; user: string }; chat?: ChatRef; source?: string }): { title: string; body: string } {
  const title = (o.source || "Slack") + ": " + o.task.replace(/\s+/g, " ").trim().slice(0, 70).trimEnd();
  let body = "@syok " + o.task + "\n\n";
  const s = o.slack;
  if (s) {
    const ts = s.ts ?? "";
    if (/^[A-Z0-9]{1,20}$/.test(s.channel) && /^[A-Z0-9]{1,20}$/.test(s.user) && /^[0-9.]{0,24}$/.test(ts)) {
      body += `<!-- syok-slack:${JSON.stringify({ c: s.channel, t: ts, u: s.user })} -->`;
    }
  }
  const c = o.chat;
  if (c) {
    const msg = c.message ?? "";
    const okId = c.kind === "discord" ? /^\d{1,25}$/.test(c.conversation) : c.kind === "telegram" ? /^-?\d{1,20}$/.test(c.conversation) : /^[A-Za-z0-9:._@;=-]{1,200}$/.test(c.conversation);
    // A value that is not in the allowed shape is left out: the job then simply does not answer in the chat.
    if (okId && /^\d{0,20}$/.test(msg)) body += `<!-- syok-chat:${JSON.stringify({ k: c.kind, c: c.conversation, ...(msg ? { m: msg } : {}) })} -->`;
  }
  return { title, body };
}

export function dedupeKey(o: { eventId?: string; triggerId?: string }): string | null {
  if (o.eventId) return o.eventId;
  if (o.triggerId) return `cmd:${o.triggerId}`;
  return null;
}
