// Usage history: one line per AI call, kept on this computer so totals can be shown later ("syok usage")
// and read by other tools that add up token use (for example Tokscale).
//
// Where:  ~/.syok/usage/YYYY-MM.jsonl   (one file per month; SYOK_USAGE_DIR moves it)
// What:   time, chat id, project folder, provider and model, token counts. Never the text of a message.
// Off:    "usage_log": false in ~/.syok/config.json or .syok/settings.json, or SYOK_USAGE_LOG=0.
//
// The money meter is here too: the server's estimate per call (usage.est_usd), the person's caps (max_task_usd, max_day_usd) and the
// day's total, kept in <usage folder>/spend/YYYY-MM-DD.txt (one amount per line, so several runs can add to it at the same time).
import { appendFileSync, existsSync, mkdirSync, readdirSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import { basename, join } from "node:path";
import { AsyncLocalStorage } from "node:async_hooks";
import { ownSetting } from "./secrets.ts";

export interface UsageLine {
  v: 1; ts: string; session: string; project: string; client: "syok-code";
  /** the model or preset that was asked for, e.g. "syok-coder" */
  requested: string;
  /** who really answered (from Syok's X-Syok-* reply headers); empty when the server did not say */
  provider: string; model: string;
  input: number; output: number; cache_read: number; reasoning: number; total: number;
  /** The server's estimate in US dollars (only when it gave one); est_unknown: it said the price is not known. */
  est_usd?: number; est_unknown?: boolean;
}

export const usageDir = (home = homedir(), env: Record<string, string | undefined> = process.env) => env.SYOK_USAGE_DIR || join(home, ".syok", "usage");

let ctx: { session: string; project: string; on: boolean } = { session: "", project: "", on: true };
let forced = false;
/** Called by the managed policy (policy.ts) when a team budget counts on this log: the opt-outs below no longer apply. */
export function forceUsageLog(on = true): void { forced = on; }
/** Called once by the program: which chat and project the following calls belong to, and whether to write at all. */
export function setUsageContext(c: { session?: string; project?: string; on?: boolean }): void { ctx = { ...ctx, ...c }; }

/** Logging is on unless switched off. Inside the test runner it is off, unless a test names its own folder. */
export function usageLogOn(env: Record<string, string | undefined> = process.env): boolean {
  if (!forced && /^(0|false|off|no)$/i.test(env.SYOK_USAGE_LOG || "")) return false;
  if (env.NODE_ENV === "test" && !env.SYOK_USAGE_DIR) return false;
  return forced || ctx.on;
}

const num = (x: any) => (Number.isFinite(Number(x)) ? Math.max(0, Math.round(Number(x))) : 0);
/** Turn one reply's "usage" block (OpenAI style, as Syok returns it) into a line. */
export function makeLine(usage: any, route: { provider?: string; model?: string } | undefined, requested: string, now = new Date()): UsageLine {
  const input = num(usage?.prompt_tokens), output = num(usage?.completion_tokens);
  return {
    v: 1, ts: now.toISOString(), session: ctx.session, project: ctx.project, client: "syok-code", requested: String(requested || ""),
    provider: String(route?.provider || ""), model: String(route?.model || ""),
    input, output,
    cache_read: num(usage?.prompt_tokens_details?.cached_tokens ?? usage?.cache_read_input_tokens),
    reasoning: num(usage?.completion_tokens_details?.reasoning_tokens),
    total: num(usage?.total_tokens) || input + output,
    ...(estimateOf(usage) !== null ? { est_usd: estimateOf(usage)! } : saidUnknown(usage) ? { est_unknown: true } : {}),
  };
}

// ---- money ----
export type Prices = Record<string, { in?: number; out?: number }>;
/** The server's estimate for one reply in US dollars, or null when there is none (absent = not known, never 0). */
export const estimateOf = (usage: any): number | null => (typeof usage?.est_usd === "number" && Number.isFinite(usage.est_usd) && usage.est_usd >= 0 && usage.est_usd <= 1000 ? usage.est_usd : null); // no single AI call costs more than $1,000: such a number is a fault, and counts as unknown
/** The server says in words why this reply has no price. */
export const saidUnknown = (usage: any): boolean => estimateOf(usage) === null && typeof usage?.est_why === "string";
/** The price of these tokens from the person's own list ("prices"), matched by a piece of the name; null when none matches. */
export function listedPrice(name: string, input: number, output: number, prices?: Prices): number | null {
  if (!prices || !name) return null;
  const k = Object.keys(prices).sort((a, c) => c.length - a.length).find((k) => name.toLowerCase().includes(k.toLowerCase()));
  return k ? (input * (Number(prices[k].in) || 0) + output * (Number(prices[k].out) || 0)) / 1_000_000 : null;
}
/** "about $0.04". Small amounts keep four decimals, so a cost is never shown as nothing. */
export const usdWords = (usd: number): string => "about $" + (usd === 0 || usd >= 0.01 ? usd.toFixed(2) : Math.max(usd, 0.0001).toFixed(4));
const unknownWords = (n: number) => `${n} call${n === 1 ? "" : "s"} with unknown price`;
/** "about $0.04", "about $0.04 + 3 calls with unknown price", or (nothing known) "3 calls with unknown price". */
export const moneyWords = (usd: number | undefined, unknown: number): string => (usd === undefined ? unknownWords(unknown) : usdWords(usd) + (unknown > 0 ? " + " + unknownWords(unknown) : ""));

/** A money cap in force: the amount, and the file it is written in. */
export interface Cap { usd: number; where: string }
export interface Caps { task?: Cap; day?: Cap; /** Settings of yours that could not be used, in words. */ problems: string[] }
const OWN = "~/.syok/config.json", PROJECT = "this project's .syok/settings.json";
const amount = (x: unknown): number | null => (typeof x === "number" && Number.isFinite(x) && x > 0 ? x : null);
let projectCaps: Record<string, any> = {};
/** The project's settings, for calls made outside a task (and by commands that run without settings). They can only lower a cap. */
export function setProjectCaps(s: any): void { projectCaps = s && typeof s === "object" ? s : {}; }
/** Your own caps (read at every call, so a raise counts at once), lowered by the project's when those are smaller. */
export function capsNow(project: any = store.getStore()?.project): Caps {
  const out: Caps = { problems: [] };
  for (const [key, to] of [["max_task_usd", "task"], ["max_day_usd", "day"]] as const) {
    const mine = ownSetting(key);
    if (mine !== undefined && amount(mine) === null) out.problems.push(`${key} in ${OWN} is not a number above 0, so there is no such cap. Write it like this: "${key}": 0.5`);
    let cap: Cap | undefined = amount(mine) === null ? undefined : { usd: amount(mine)!, where: OWN };
    for (const p of [project, projectCaps]) { const v = amount(p?.[key]); if (v !== null && (!cap || v < cap.usd)) cap = { usd: v, where: PROJECT }; }
    if (cap) out[to] = cap;
  }
  return out;
}

/** One request of the person: the main agent, its helpers and workers all add to the same amount (kept with the async call chain). */
interface Task { spent: number; project?: any; prices?: Prices }
const store = new AsyncLocalStorage<Task>();
/** Runs fn as one task for the cap. Inside a task already, it just runs: that task's count goes on. */
export function withTask<T>(settings: any, fn: () => T): T { return store.getStore() ? fn() : store.run({ spent: 0, project: settings, prices: settings?.prices }, fn); }

const homeDir = () => process.env.HOME || process.env.USERPROFILE || homedir();
/** The day as the person's clock shows it. */
const today = (d = new Date()) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
const spendFile = () => join(usageDir(homeDir()), "spend", today() + ".txt");
const mine = new Map<string, number>(); // what this program added, in case the file cannot be written
/** What today's calls with a known price cost on this computer, all runs together. */
export function spentToday(): number {
  const f = spendFile(); let sum = 0;
  try { for (const l of readFileSync(f, "utf8").split("\n")) { const n = Number(l); if (Number.isFinite(n) && n > 0) sum += n; } } catch {}
  return Math.max(sum, mine.get(f) || 0);
}
let unknownTold = false, notices: string[] = [], problemsTold = new Set<string>();
/** Tests only: forget what was counted and said. */
export function resetMoney(): void { mine.clear(); unknownTold = false; notices = []; problemsTold = new Set(); projectCaps = {}; }
/** Add one answered call to the task and to the day. Never throws. */
export function chargeCall(usage: any, route: { provider?: string; model?: string } | undefined): void {
  if (!usage) return;
  const t = store.getStore(); const caps = capsNow();
  for (const p of caps.problems) if (!problemsTold.has(p)) { problemsTold.add(p); notices.push(p); }
  const cost = estimateOf(usage) ?? listedPrice([route?.provider, route?.model].filter(Boolean).join(" / "), Number(usage.prompt_tokens) || 0, Number(usage.completion_tokens) || 0, t?.prices);
  if (cost === null) {
    if ((caps.task || caps.day) && !unknownTold) { unknownTold = true; notices.push("Some AI calls have no known price. They do not count towards your money cap, so the real cost can be higher than the cap."); }
    return;
  }
  if (t) t.spent += cost;
  if (!(cost > 0) || (!caps.day && !usageLogOn())) return;
  const f = spendFile(); mine.set(f, (mine.get(f) || 0) + cost);
  try { mkdirSync(join(f, ".."), { recursive: true }); appendFileSync(f, cost.toFixed(8) + "\n"); }
  catch { if (caps.day && !problemsTold.has(f)) { problemsTold.add(f); notices.push("Today's spending could not be written to " + f + ", so max_day_usd only counts this run."); } }
}
/** Things to tell the person about the caps, each given out once. */
export const moneyNotices = (): string[] => notices.splice(0);
/** The same message where no chat can be carried on (a spec task, a workflow): run it again. */
export const runAgain = (stop: string): string => stop.replace(/ To go on: [\s\S]*$/, /max_day_usd in/.test(stop) ? " To go on: raise max_day_usd there, or wait until tomorrow. Then run the same command again." : " To go on: run the same command again, which starts a new count, or raise max_task_usd first.");
/** Why no further AI call may be made, with how to go on; "" while both caps have room. */
export function moneyStop(): string {
  const caps = capsNow(); const t = store.getStore(); const full = (spent: number, cap: Cap) => spent >= cap.usd - 1e-9;
  const limit = (c: Cap) => "$" + (Math.round(c.usd * 100) / 100 === c.usd ? c.usd.toFixed(2) : String(c.usd));
  const head = "Stopped before the next AI call: ", kept = " The work so far is kept. To go on: ";
  if (caps.day) { const s = spentToday(); if (full(s, caps.day)) return `${head}today's AI calls on this computer have cost ${usdWords(s)}, and the cap is ${limit(caps.day)} a day (max_day_usd in ${caps.day.where}).${kept}raise max_day_usd there, or wait until tomorrow. Then run syok --continue and type continue.`; }
  if (caps.task && t && full(t.spent, caps.task)) return `${head}this task's AI calls have cost ${usdWords(t.spent)}, and the cap is ${limit(caps.task)} a task (max_task_usd in ${caps.task.where}).${kept}type continue (or run syok --continue and type continue), which starts a new count, or raise max_task_usd first.`;
  return "";
}
/** For /usage: today's total beside the caps; "" when there is neither. */
export function todayLine(): string {
  const caps = capsNow(), s = spentToday(); if (!s && !caps.day && !caps.task) return "";
  const c = [caps.task ? `$${caps.task.usd} a task` : "", caps.day ? `$${caps.day.usd} a day` : ""].filter(Boolean).join(", ");
  return `Today on this computer: ${s ? usdWords(s) : "no calls with a known price yet"}${c ? ` (your caps: ${c})` : ""}`;
}

/** Append one call. Never throws: a full disk or a read-only home must not stop the work. */
export function recordCall(usage: any, route: any, requested: string, o: { dir?: string; env?: Record<string, string | undefined>; now?: Date } = {}): UsageLine | null {
  const env = o.env || process.env;
  if (!usageLogOn(env) || !usage) return null;
  const line = makeLine(usage, route, requested, o.now);
  if (!line.input && !line.output && !line.total) return null;
  try {
    const d = o.dir || usageDir(homedir(), env); mkdirSync(d, { recursive: true });
    appendFileSync(join(d, line.ts.slice(0, 7) + ".jsonl"), JSON.stringify(line) + "\n");
    return line;
  } catch { return null; }
}

/** Every line from the last `days` days (0 = all). Broken lines are skipped, not fatal. */
export function readUsage(o: { dir?: string; days?: number; now?: Date } = {}): UsageLine[] {
  const d = o.dir || usageDir(); if (!existsSync(d)) return [];
  const now = o.now || new Date(); const since = o.days ? new Date(now.getTime() - o.days * 86_400_000).toISOString() : "";
  const sinceMonth = since.slice(0, 7);
  const out: UsageLine[] = [];
  for (const f of readdirSync(d).filter((f) => /^\d{4}-\d{2}\.jsonl$/.test(f)).sort()) {
    if (sinceMonth && f.slice(0, 7) < sinceMonth) continue;
    for (const raw of readFileSync(join(d, f), "utf8").split("\n")) {
      if (!raw.trim()) continue;
      try { const j = JSON.parse(raw); if (j && j.v === 1 && typeof j.ts === "string" && (!since || j.ts >= since)) out.push(j); } catch {}
    }
  }
  return out;
}

export interface Group { key: string; calls: number; input: number; output: number; cache_read: number; total: number; sessions: number }
export function groupBy(lines: UsageLine[], by: "day" | "model" | "project" | "session"): Group[] {
  const m = new Map<string, Group & { s: Set<string> }>();
  for (const l of lines) {
    const key = by === "day" ? l.ts.slice(0, 10) : by === "model" ? ([l.provider, l.model].filter(Boolean).join(" / ") || l.requested || "(unknown)") : by === "project" ? (l.project || "(unknown)") : (l.session || "(unknown)");
    const g = m.get(key) || { key, calls: 0, input: 0, output: 0, cache_read: 0, total: 0, sessions: 0, s: new Set<string>() };
    g.calls++; g.input += l.input; g.output += l.output; g.cache_read += l.cache_read; g.total += l.total; if (l.session) g.s.add(l.session);
    m.set(key, g);
  }
  const all = [...m.values()].map(({ s, ...g }) => ({ ...g, sessions: s.size }));
  return by === "day" ? all.sort((a, b) => (a.key < b.key ? 1 : -1)) : all.sort((a, b) => b.total - a.total);
}

const fmt = (n: number) => (n >= 1_000_000 ? (n / 1_000_000).toFixed(2) + "M" : n >= 10_000 ? Math.round(n / 1000) + "k" : n >= 1000 ? (n / 1000).toFixed(1) + "k" : String(n));
/** Money only when the person listed prices (per million tokens), matched like the per-task line does. */
export function costOf(lines: UsageLine[], prices?: Record<string, { in?: number; out?: number }>): number | null {
  if (!prices || !Object.keys(prices).length) return null;
  const keys = Object.keys(prices).sort((a, c) => c.length - a.length); let cost = 0, hit = false;
  for (const l of lines) {
    const name = [l.provider, l.model, l.requested].join(" ").toLowerCase();
    const k = keys.find((k) => name.includes(k.toLowerCase())); if (!k) continue; hit = true;
    cost += (l.input * (Number(prices[k].in) || 0) + l.output * (Number(prices[k].out) || 0)) / 1_000_000;
  }
  return hit ? cost : null;
}

/** Money from the server's estimates (your listed prices fill the gaps); null when no line has an estimate, as with an older server. */
export function historyMoney(lines: UsageLine[], prices?: Prices): { usd?: number; unknown: number } | null {
  if (!lines.some((l) => l.est_usd !== undefined || l.est_unknown)) return null;
  let usd: number | undefined, unknown = 0;
  for (const l of lines) { const c = l.est_usd ?? listedPrice([l.provider, l.model, l.requested].join(" "), l.input, l.output, prices); if (c === null) unknown++; else usd = (usd || 0) + c; }
  return { usd, unknown };
}

export function describeHistory(lines: UsageLine[], o: { days: number; by?: "day" | "model" | "project"; prices?: Record<string, { in?: number; out?: number }>; dir: string }): string {
  const span = o.days ? `the last ${o.days} days` : "all time";
  if (!lines.length) return `No AI use recorded for ${span}.\nSyok Code writes one line per AI call to ${o.dir} (token counts only, never what was said).`;
  const sum = groupBy(lines, "session"); const t = lines.reduce((a, l) => ({ i: a.i + l.input, o: a.o + l.output, c: a.c + l.cache_read }), { i: 0, o: 0, c: 0 });
  const metered = historyMoney(lines, o.prices);
  const cost = metered ? null : costOf(lines, o.prices);
  const out = [`Syok Code, ${span}: ${lines.length} AI call${lines.length === 1 ? "" : "s"} in ${sum.length} chat${sum.length === 1 ? "" : "s"}, ${fmt(t.i)} tokens in${t.c ? ` (${fmt(t.c)} of them from cache)` : ""}, ${fmt(t.o)} out` + (metered ? ", " + moneyWords(metered.usd, metered.unknown) : cost === null ? "" : `, about $${cost.toFixed(2)} at your listed prices`)];
  const table = (title: string, gs: Group[], max = 12) => {
    out.push("", title);
    const w = Math.min(40, Math.max(...gs.slice(0, max).map((g) => g.key.length)));
    for (const g of gs.slice(0, max)) out.push(`  ${g.key.length > w ? g.key.slice(0, w - 1) + "…" : g.key.padEnd(w)}  ${String(g.calls).padStart(5)} calls  ${fmt(g.input).padStart(7)} in  ${fmt(g.output).padStart(7)} out`);
    if (gs.length > max) out.push(`  … and ${gs.length - max} more`);
  };
  const want = o.by ? [o.by] : (["day", "model", "project"] as const);
  for (const b of want) table(b === "day" ? "By day:" : b === "model" ? "By provider and model (who really answered):" : "By project:", groupBy(lines, b).map((g) => (b === "project" ? { ...g, key: basename(g.key) || g.key } : g)), b === "day" ? 14 : 8);
  if (cost === null && !metered) out.push("", 'No money amount: list your prices per million tokens under "prices" in .syok/settings.json to see one.');
  return out.join("\n");
}
