// Managed settings: rules an organization sets for every Syok Code on its computers, with no hosted service.
//
// Where the policy comes from (every file found is a layer; a layer can only ADD limits, never remove another layer's):
//   1. the system file  Linux /etc/syok-code/managed-settings.json
//                       Mac   /Library/Application Support/SyokCode/managed-settings.json
//                       Windows %ProgramData%\SyokCode\managed-settings.json
//   2. the file named by the environment variable SYOK_MANAGED_SETTINGS (for containers, CI and device-management tools)
// It is stronger than the user's ~/.syok/config.json and a project's .syok/settings.json, which can never loosen it.
// A policy file that is there but unreadable or wrong makes Syok Code refuse to work (fail closed), never run without it.
// This is a guard against mistakes and against a project's settings, not against someone who can edit the system file or run
// another program: see docs/enterprise/managed-settings.md.
import { appendFileSync, existsSync, mkdirSync, readFileSync, statSync } from "node:fs";
import { createHash } from "node:crypto";
import { hostname, userInfo } from "node:os";
import { dirname, join } from "node:path";
import { forceUsageLog, readUsage, usageDir, type UsageLine } from "./usage.ts";

export type PolicyMode = "plan" | "ask" | "accept-edits" | "auto";
const RANK: Record<PolicyMode, number> = { plan: 0, ask: 1, "accept-edits": 2, auto: 3 };
export type Prices = Record<string, { in?: number; out?: number }>;
/** One entry of the tool-server list. A plain string is a name. Every field written must match; pin "command" or "url" so a project cannot reuse an allowed name for another program. */
export interface McpRule { name?: string; url?: string; command?: string; args?: string[] }
export interface TeamBudget { usdPerMonth: number; trackingFile: string }
export interface PolicyFile {
  allowedMcpServers?: Array<string | McpRule>;
  allowedPlugins?: string[];
  allowedMarketplaces?: string[];
  permissionModeFloor?: PolicyMode;
  maxCostUsd?: number;
  prices?: Prices;
  disabledTools?: string[];
  forceConfine?: boolean | "no-network";
  allowedModels?: string[];
  allowedProviders?: string[];
  requireEnvKey?: boolean;
  teamBudget?: TeamBudget;
}
export interface Layer { source: string; file: PolicyFile }
export interface Policy { layers: Layer[]; fatal: string[]; notes: string[]; looked: string[] }

const KNOWN = ["allowedMcpServers", "allowedPlugins", "allowedMarketplaces", "permissionModeFloor", "maxCostUsd", "prices", "disabledTools", "forceConfine", "allowedModels", "allowedProviders", "requireEnvKey", "teamBudget", "version", "comment"];
const isStr = (x: unknown): x is string => typeof x === "string" && x.trim() !== "";
const strList = (x: unknown): x is string[] => Array.isArray(x) && x.every(isStr);

/** Where the system policy file is on this kind of computer. */
export function systemPolicyPath(platform: string = process.platform, env: Record<string, string | undefined> = process.env): string {
  if (platform === "win32") return (env.ProgramData || "C:\\ProgramData") + "\\SyokCode\\managed-settings.json";
  if (platform === "darwin") return "/Library/Application Support/SyokCode/managed-settings.json";
  return "/etc/syok-code/managed-settings.json";
}

/** Check one file's content. Wrong types are fatal (an unreadable rule must not become no rule); unknown names only get a note. */
export function parsePolicy(j: unknown, source: string): { file: PolicyFile; fatal: string[]; notes: string[] } {
  const fatal: string[] = [], notes: string[] = [], file: PolicyFile = {};
  if (!j || typeof j !== "object" || Array.isArray(j)) return { file, fatal: [`${source}: the policy must be a JSON object`], notes };
  const o = j as Record<string, any>; const bad = (k: string, want: string) => fatal.push(`${source}: "${k}" must be ${want}`);
  for (const k of Object.keys(o)) if (!KNOWN.includes(k)) notes.push(`${source}: unknown setting "${k}" is ignored (a typo here would leave a rule off)`);
  if ("allowedMcpServers" in o) {
    const a = o.allowedMcpServers;
    if (!Array.isArray(a)) bad("allowedMcpServers", "a list of names or { name, url, command, args } entries");
    else {
      const out: Array<string | McpRule> = []; let ok = true;
      for (const e of a) {
        if (isStr(e)) { out.push(e.trim()); continue; }
        const r = e as McpRule;
        const fine = e && typeof e === "object" && !Array.isArray(e) && (isStr(r.name) || isStr(r.url) || isStr(r.command)) && (r.name === undefined || isStr(r.name)) && (r.url === undefined || isStr(r.url)) && (r.command === undefined || isStr(r.command)) && (r.args === undefined || (Array.isArray(r.args) && r.args.every((x) => typeof x === "string")));
        if (fine) out.push(r); else ok = false;
      }
      if (!ok) bad("allowedMcpServers", "a list of names or { name, url, command, args } entries with at least one of name, url, command"); else file.allowedMcpServers = out;
    }
  }
  for (const k of ["allowedPlugins", "allowedMarketplaces", "disabledTools", "allowedModels", "allowedProviders"] as const) if (k in o) { if (strList(o[k])) (file as any)[k] = o[k].map((x: string) => x.trim()); else bad(k, "a list of non-empty strings"); }
  if ("permissionModeFloor" in o) { if (typeof o.permissionModeFloor === "string" && o.permissionModeFloor in RANK) file.permissionModeFloor = o.permissionModeFloor; else bad("permissionModeFloor", "plan, ask, accept-edits or auto"); }
  if ("maxCostUsd" in o) { if (typeof o.maxCostUsd === "number" && Number.isFinite(o.maxCostUsd) && o.maxCostUsd > 0) file.maxCostUsd = o.maxCostUsd; else bad("maxCostUsd", "a number above 0"); }
  if ("prices" in o) {
    const p = o.prices; const okP = p && typeof p === "object" && !Array.isArray(p) && Object.values(p).every((v: any) => v && typeof v === "object" && ["in", "out"].every((k) => v[k] === undefined || (typeof v[k] === "number" && Number.isFinite(v[k]) && v[k] >= 0)));
    if (okP) file.prices = p; else bad("prices", 'an object like { "gpt-5": { "in": 1.25, "out": 10 } } (dollars per million tokens)');
  }
  if ("forceConfine" in o) { if (o.forceConfine === true || o.forceConfine === false || o.forceConfine === "no-network") file.forceConfine = o.forceConfine; else bad("forceConfine", 'true, false or "no-network"'); }
  if ("requireEnvKey" in o) { if (typeof o.requireEnvKey === "boolean") file.requireEnvKey = o.requireEnvKey; else bad("requireEnvKey", "true or false"); }
  if ("teamBudget" in o) {
    const t = o.teamBudget;
    if (t && typeof t === "object" && typeof t.usdPerMonth === "number" && Number.isFinite(t.usdPerMonth) && t.usdPerMonth > 0 && isStr(t.trackingFile)) file.teamBudget = { usdPerMonth: t.usdPerMonth, trackingFile: t.trackingFile };
    else bad("teamBudget", "{ usdPerMonth: a number above 0, trackingFile: a file path }");
  }
  return { file, fatal, notes };
}

export interface LoadOpts { env?: Record<string, string | undefined>; platform?: string; systemPath?: string }
/** Read every policy layer on this computer. */
export function loadPolicy(o: LoadOpts = {}): Policy {
  const env = o.env || process.env; const sys = o.systemPath || systemPolicyPath(o.platform, env);
  const p: Policy = { layers: [], fatal: [], notes: [], looked: [] };
  const take = (path: string, must: boolean, label: string) => {
    p.looked.push(label);
    if (!existsSync(path)) { if (must) p.fatal.push(`${label}: the file does not exist. Syok Code will not run without the policy it was told to use.`); return; }
    let j: unknown;
    try { j = JSON.parse(readFileSync(path, "utf8")); } catch (e: any) { p.fatal.push(`${label}: cannot be read as JSON (${String(e?.message || e).slice(0, 120)}). Syok Code will not run without a readable policy.`); return; }
    const r = parsePolicy(j, label); p.fatal.push(...r.fatal); p.notes.push(...r.notes);
    try { if (process.platform !== "win32" && (statSync(path).mode & 0o002)) p.notes.push(`${label}: this file can be changed by any user on this computer, so it does not protect anything. Make it owned by an administrator and not writable by others.`); } catch {}
    p.layers.push({ source: label, file: r.file });
  };
  take(sys, false, sys);
  const e = (env.SYOK_MANAGED_SETTINGS || "").trim(); if (e) take(e, true, `SYOK_MANAGED_SETTINGS=${e}`);
  return p;
}

let active: Policy | null = null;
/** The policy in force for this program. Read from disk on first use; tests may set it. */
export function activePolicy(): Policy {
  if (!active) { active = loadPolicy(); applyGlobals(active); }
  return active;
}
export function setActivePolicy(p: Policy | null): void { active = p; applyGlobals(p || emptyPolicy()); budgetMemo.clear(); lastWriteError = ""; }
function applyGlobals(p: Policy): void { forceUsageLog(p.fatal.length === 0 && p.layers.some((l) => l.file.teamBudget)); } // the usage log cannot be switched off while a team budget counts on it
/** A policy with no layers: used by tests. */
export const emptyPolicy = (): Policy => ({ layers: [], fatal: [], notes: [], looked: [] });
/** Test helper: a policy made of in-memory layers. */
export const policyOf = (...files: PolicyFile[]): Policy => ({ layers: files.map((file, i) => ({ source: "test policy " + (i + 1), file })), fatal: [], notes: [], looked: [] });
export const policyActive = (p: Policy = activePolicy()) => p.layers.length > 0 || p.fatal.length > 0;
const where = (l: Layer) => l.source;
const FATAL_PREFIX = "Your organization's policy could not be used, so Syok Code will not work: ";
/** The text to show when the policy files themselves are broken ("" when they are fine). */
export function fatalText(p: Policy = activePolicy()): string { return p.fatal.length ? FATAL_PREFIX + p.fatal.join("; ") : ""; }

// ---------- matching ----------
/** `*` matches any run of characters; everything else must match exactly (case-insensitive). */
export function globMatch(pattern: string, text: string): boolean {
  const re = new RegExp("^" + pattern.split("*").map((s) => s.replace(/[.+?^${}()|[\]\\]/g, "\\$&")).join(".*") + "$", "i");
  return re.test(text);
}
const normUrl = (u: string) => { try { const x = new URL(u); return x.origin + x.pathname.replace(/\/+$/, "") + x.search; } catch { return u; } };
function urlEq(rule: string, url: string): boolean { return rule.endsWith("*") ? url.startsWith(rule.slice(0, -1)) : normUrl(rule) === normUrl(url); }
/** Does one list entry fit this tool server's settings? */
export function mcpRuleFits(rule: string | McpRule, name: string, cfg: { command?: string; args?: string[]; url?: string }): boolean {
  const r: McpRule = typeof rule === "string" ? { name: rule } : rule;
  if (r.name !== undefined && r.name !== name) return false;
  if (r.url !== undefined && !(cfg.url && urlEq(r.url, cfg.url))) return false;
  if (r.command !== undefined && cfg.command !== r.command) return false;
  if (r.args !== undefined && JSON.stringify(cfg.args || []) !== JSON.stringify(r.args)) return false;
  return true;
}
/** "" when the tool server may run, else why not (every layer that has a list must allow it). */
export function mcpProblem(name: string, cfg: { command?: string; args?: string[]; url?: string }, p: Policy = activePolicy()): string {
  if (p.fatal.length) return fatalText(p);
  for (const l of p.layers) {
    const list = l.file.allowedMcpServers; if (!list) continue;
    if (!list.some((r) => mcpRuleFits(r, name, cfg))) {
      const shown = list.map((r) => typeof r === "string" ? r : [r.name, r.url, r.command].filter(Boolean).join(" ")).join(", ") || "(nothing)";
      return `refused by your organization's policy (${where(l)}): it is not on the allowed list of tool servers (${shown}). Ask your administrator to add it.`;
    }
  }
  return "";
}
/** The origin text of a plugin split into the names it could be matched by ("acme-market (acme/plugins)" gives acme-market and acme/plugins). */
const originTokens = (from: string) => [from.trim(), ...from.split(/[\s()]+/).filter(Boolean)];
/** "" when the plugin may be used. `from` is where it came from (plugin.json "from"), if known. */
export function pluginProblem(name: string, from: string, p: Policy = activePolicy()): string {
  if (p.fatal.length) return fatalText(p);
  for (const l of p.layers) {
    const names = l.file.allowedPlugins, mk = l.file.allowedMarketplaces;
    if (names && !names.some((n) => globMatch(n, name))) return `plugin ${name} is not on the allowed list of plugins (${names.join(", ") || "nothing"}; ${where(l)})`;
    if (mk && !(from && originTokens(from).some((t) => mk.some((m) => globMatch(m, t))))) return `plugin ${name} did not come from an allowed marketplace or repository (${mk.join(", ") || "nothing"}; ${where(l)})${from ? "" : ": it says nothing about where it came from"}`;
  }
  return "";
}
/** "" when a plugin of this name passes the policy's name list (the source is checked separately). */
export function pluginNameProblem(name: string, p: Policy = activePolicy()): string {
  for (const l of p.layers) { const names = l.file.allowedPlugins; if (names && !names.some((n) => globMatch(n, name))) return `plugin ${name} is not on the allowed list of plugins (${names.join(", ") || "nothing"}; ${where(l)})`; }
  return "";
}
/** Does the policy ask where plugins came from? Then a newly added plugin must record it. */
export const needsOrigin = (p: Policy = activePolicy()) => p.layers.some((l) => !!l.file.allowedMarketplaces);
/** "" when a new plugin may be added from this reference (a GitHub owner/repo or link, name@marketplace, or a folder). */
export function pluginAddProblem(ref: string, p: Policy = activePolicy()): string {
  if (p.fatal.length) return fatalText(p);
  const r = ref.trim();
  for (const l of p.layers) {
    const mk = l.file.allowedMarketplaces; if (!mk) continue;
    const gh = /^(?:https?:\/\/github\.com\/)?([\w.-]+\/[\w.-]+?)(?:\.git)?\/?$/.exec(r); const named = /@([\w./-]+)$/.exec(r);
    const cand = [gh?.[1], named?.[1], r].filter(Boolean) as string[];
    if (!cand.some((c) => mk.some((m) => globMatch(m, c)))) return `not allowed: your organization only allows plugins from ${mk.join(", ") || "nowhere"} (${where(l)}). Plugins from the Syok list or from a folder need their source listed there too.`;
  }
  return "";
}
/** "" when this model may be used. */
export function modelProblem(model: string, p: Policy = activePolicy()): string {
  if (p.fatal.length) return fatalText(p);
  for (const l of p.layers) { const a = l.file.allowedModels; if (a && !a.some((m) => globMatch(m, model))) return `the model ${model} is not allowed by your organization's policy (${where(l)}). Allowed: ${a.join(", ") || "none"}.`; }
  return "";
}
/** "" when the provider that ANSWERED may be used (managed `allowedProviders`; checked on the reply headers, because the router can switch provider by itself). No list in any layer: always "". */
export function providerProblem(provider: string, p: Policy = activePolicy()): string {
  if (!p.layers.some((l) => l.file.allowedProviders)) return "";
  if (p.fatal.length) return fatalText(p);
  const name = (provider || "").trim();
  for (const l of p.layers) {
    const a = l.file.allowedProviders; if (!a) continue;
    if (!name) return `a provider that did not say who it is answered, which is not allowed by your organization's policy (${where(l)}). Allowed: ${a.join(", ") || "none"}.`;
    if (!a.some((m) => globMatch(m, name))) return `the provider ${name} answered, which is not allowed by your organization's policy (${where(l)}). Allowed: ${a.join(", ") || "none"}.`;
  }
  return "";
}
/** Is this tool switched off? Names may end in * (for example mcp__github__*). */
export function toolDisabled(name: string, p: Policy = activePolicy()): boolean { return p.layers.some((l) => (l.file.disabledTools || []).some((t) => globMatch(t, name))); }
export const disabledToolsOf = (p: Policy = activePolicy()): string[] => [...new Set(p.layers.flatMap((l) => l.file.disabledTools || []))];
/** The most permissive mode this policy allows (undefined: no floor). */
export function modeFloor(p: Policy = activePolicy()): PolicyMode | undefined {
  let f: PolicyMode | undefined; for (const l of p.layers) { const m = l.file.permissionModeFloor; if (m && (!f || RANK[m] < RANK[f])) f = m; } return f;
}
/** The mode to use: the one asked for, or the floor when that would be looser. */
export function clampTo(mode: PolicyMode, floor: PolicyMode | undefined): PolicyMode { return floor && RANK[mode] > RANK[floor] ? floor : mode; }
/** For main.ts: the mode to use and the line to tell the user when it was lowered ("" otherwise). */
export function enforceMode(mode: PolicyMode, p: Policy = activePolicy()): { mode: PolicyMode; note: string } {
  const f = modeFloor(p), m = clampTo(mode, f);
  return { mode: m, note: m === mode ? "" : `Mode ${mode} is not allowed by your organization's policy; using ${m} instead (the loosest allowed mode is ${f}).` };
}
/** Confinement the policy forces: false (not forced), true, or "no-network". */
export function confineForced(p: Policy = activePolicy()): false | true | "no-network" {
  let r: false | true | "no-network" = false;
  for (const l of p.layers) { const c = l.file.forceConfine; if (c === "no-network") return "no-network"; if (c === true) r = true; }
  return r;
}
export const costCapOf = (p: Policy = activePolicy()): number | undefined => { const v = p.layers.map((l) => l.file.maxCostUsd).filter((x): x is number => typeof x === "number"); return v.length ? Math.min(...v) : undefined; };
/** The prices to count money with: yours (from settings) with the organization's laid over them. */
export function mergedPrices(mine: Prices | undefined, p: Policy = activePolicy()): Prices { return Object.assign({}, mine || {}, ...p.layers.map((l) => l.file.prices || {})); }
/** "" when the key may be used, else what the organization wants instead. */
export function keySourceProblem(env: Record<string, string | undefined> = process.env, p: Policy = activePolicy()): string {
  if (!p.layers.some((l) => l.file.requireEnvKey)) return "";
  if ((env.SYOK_API_KEY || "").trim()) return "";
  return "Your organization's policy requires the Syok key to come from the environment variable SYOK_API_KEY (set by your organization's sign-in tooling), not from a key saved on this computer. SYOK_API_KEY is not set. Sign in with your organization's tool and try again.";
}

// ---------- team budget ----------
const monthOf = (d: Date) => d.toISOString().slice(0, 7);
const machineId = () => { try { return createHash("sha256").update(hostname() + "|" + userInfo().username).digest("hex").slice(0, 8); } catch { return "unknown"; } };
function priceLine(l: Pick<UsageLine, "provider" | "model" | "requested" | "input" | "output">, prices: Prices): number | null {
  const keys = Object.keys(prices); if (!keys.length) return null;
  const name = [l.provider, l.model, l.requested].join(" ").toLowerCase();
  const k = keys.filter((x) => x !== "*").sort((a, b) => b.length - a.length).find((x) => name.includes(x.toLowerCase()));
  let pin: number, pout: number;
  if (k) { pin = Number(prices[k].in) || 0; pout = Number(prices[k].out) || 0; }
  else if (prices["*"]) { pin = Number(prices["*"].in) || 0; pout = Number(prices["*"].out) || 0; }
  else { pin = Math.max(...keys.map((x) => Number(prices[x].in) || 0)); pout = Math.max(...keys.map((x) => Number(prices[x].out) || 0)); } // an unlisted model counts at the dearest listed price, never as free
  return (l.input * pin + l.output * pout) / 1_000_000;
}
export interface BudgetStatus { source: string; limit: number; trackingFile: string; spent: number; local: number; shared: number | null; machines: number; exhausted: boolean; problem: string; text: string }
let lastWriteError = "";
const budgetMemo = new Map<string, { sig: string; value: BudgetStatus }>();
const sigOf = (paths: string[]) => paths.map((x) => { try { const s = statSync(x); return x + ":" + s.size + ":" + s.mtimeMs; } catch { return x + ":-"; } }).join("|");
/** How much of each team budget this month is used. Uses the larger of the shared file's total and this computer's own usage log. */
export function teamBudgetStatus(p: Policy = activePolicy(), o: { now?: Date; usageDir?: string; settingsPrices?: Prices; cache?: boolean } = {}): BudgetStatus[] {
  const now = o.now || new Date(), month = monthOf(now), dir = o.usageDir || usageDir();
  const prices = mergedPrices(o.settingsPrices, p); const out: BudgetStatus[] = [];
  for (const l of p.layers) {
    const b = l.file.teamBudget; if (!b) continue;
    const files = [b.trackingFile, join(dir, month + ".jsonl")];
    const key = JSON.stringify([b, month, dir, prices]); const sig = sigOf(files) + "|" + lastWriteError;
    const memo = budgetMemo.get(key); if (o.cache !== false && memo && memo.sig === sig) { out.push(memo.value); continue; }
    let problem = "", local = 0, shared: number | null = null; const seen = new Set<string>();
    if (!Object.keys(prices).length) problem = 'the team budget needs prices to turn tokens into dollars: add "prices" to the managed settings (a "*" entry covers any model not listed)';
    else {
      let unnamed = 0;
      for (const u of readUsage({ dir, now })) if (u.ts.slice(0, 7) === month) local += priceLine(u, prices) ?? 0;
      if (existsSync(b.trackingFile)) {
        shared = 0;
        try { for (const raw of readFileSync(b.trackingFile, "utf8").split("\n")) { if (!raw.trim()) continue; try { const j = JSON.parse(raw); if (j && j.v === 1 && typeof j.ts === "string" && j.ts.slice(0, 7) === month && Number.isFinite(j.usd) && j.usd >= 0) { shared += j.usd; seen.add(String(j.machine || (++unnamed))); } } catch {} } }
        catch (e: any) { problem = `the tracking file ${b.trackingFile} cannot be read (${String(e?.code || e?.message || e).slice(0, 80)})`; }
      }
    }
    const spent = Math.max(local, shared ?? 0), exhausted = !!problem || spent >= b.usdPerMonth;
    const money = (n: number) => "$" + n.toFixed(2);
    const text = problem ? `Team budget: cannot be checked: ${problem}. New work is refused until it can.`
      : `Team budget ${month} (UTC): ${money(spent)} of ${money(b.usdPerMonth)} used${exhausted ? "; it is used up, so no new work starts until next month or until your administrator raises it" : ""}. ` +
        (shared === null ? `The tracking file ${b.trackingFile} does not exist yet, so this counts only this computer's own usage log.` : `Counted from ${b.trackingFile} (${seen.size} computer${seen.size === 1 ? "" : "s"} have written to it this month) and this computer's usage log.`) +
        ` This budget is per computer unless the tracking file is on storage that every team member's computer shares (a network share or a synced folder); Syok Code cannot tell which it is.` +
        (lastWriteError ? ` (This computer could not write to the tracking file: ${lastWriteError}; only the usage log is counted for it.)` : "");
    const value = { source: where(l), limit: b.usdPerMonth, trackingFile: b.trackingFile, spent, local, shared, machines: seen.size, exhausted, problem, text };
    budgetMemo.set(key, { sig, value }); out.push(value);
  }
  return out;
}
/** Add one AI call to every team budget's tracking file. Never throws: a full disk or a locked share must not stop the work (the usage log still counts it). */
export function recordTeamSpend(line: UsageLine | null, o: { p?: Policy; settingsPrices?: Prices } = {}): void {
  const p = o.p || activePolicy(); if (!line) return;
  const budgets = p.layers.map((l) => l.file.teamBudget).filter(Boolean) as TeamBudget[]; if (!budgets.length) return;
  const usd = priceLine(line, mergedPrices(o.settingsPrices, p)); if (usd === null) return;
  const row = JSON.stringify({ v: 1, ts: line.ts, machine: machineId(), usd: Math.round(usd * 1e6) / 1e6, model: line.model || line.requested }) + "\n";
  for (const b of budgets) {
    try { mkdirSync(dirname(b.trackingFile), { recursive: true }); appendFileSync(b.trackingFile, row); lastWriteError = ""; }
    catch (e: any) { lastWriteError = String(e?.code || e?.message || e).slice(0, 80); }
  }
}

/** Checked before every step of every task: why work must stop now ("" to go on). `cost` turns this task's usage into dollars at the given prices. */
export function policyStop(a: { model: string; calls: number; cost: (prices: Prices) => number | null; settingsPrices?: Prices; p?: Policy; now?: Date; usageDir?: string }): string {
  const p = a.p || activePolicy(); if (!policyActive(p)) return "";
  const m = p.fatal.length ? fatalText(p) : modelProblem(a.model, p); if (m) return "Stopped by your organization's policy: " + m;
  for (const b of teamBudgetStatus(p, { now: a.now, usageDir: a.usageDir, settingsPrices: a.settingsPrices })) if (b.exhausted) return "Stopped by your organization's policy. " + b.text;
  const cap = costCapOf(p);
  if (cap !== undefined) {
    const c = a.cost(mergedPrices(a.settingsPrices, p));
    if (c === null) { if (a.calls > 0) return `Stopped by your organization's policy: it limits one task to about $${cap}, but no price is listed for ${a.model}, so the cost cannot be checked. Ask your administrator to add "prices" (a "*" entry covers every model) to the managed settings.`; }
    else if (c >= cap) return `Stopped by your organization's policy: this task's AI calls reached the cap of about $${cap} (maxCostUsd). The work so far is kept.`;
  }
  return "";
}

// ---------- syok policy ----------
const list = (a: string[]) => a.join(", ");
/** The lines of `syok policy`: what is in force and where each rule came from. */
export function describePolicy(p: Policy = activePolicy(), o: { blockedPlugins?: Array<{ name: string; why: string }>; settingsPrices?: Prices; now?: Date } = {}): string {
  const sys = systemPolicyPath();
  if (!policyActive(p)) return `No managed policy is active on this computer. Looked at: ${p.looked.length ? list(p.looked) : sys + " (not there)"}; the environment variable SYOK_MANAGED_SETTINGS is not set.\nTo set one up, see docs/enterprise/managed-settings.md.`;
  const out: string[] = [];
  out.push(p.fatal.length ? "Managed policy: BROKEN. Syok Code refuses to work until it is fixed." : `Managed policy: active (${p.layers.length} source${p.layers.length === 1 ? "" : "s"}). It overrides your own and the project's settings and can only make things stricter.`);
  p.layers.forEach((l, i) => out.push(`  source ${i + 1}: ${l.source}`));
  for (const f of p.fatal) out.push("  PROBLEM: " + f);
  for (const n of p.notes) out.push("  note: " + n);
  const rule = (label: string, pick: (f: PolicyFile) => string | undefined) => { for (const l of p.layers) { const t = pick(l.file); if (t !== undefined) out.push(`  ${label}: ${t}  [${l.source}]`); } };
  out.push("Rules in force:"); const before = out.length;
  rule("tool servers", (f) => f.allowedMcpServers && "only " + (f.allowedMcpServers.map((r) => typeof r === "string" ? r : [r.name, r.url, r.command && "command " + r.command].filter(Boolean).join(" ")).join(", ") || "none"));
  rule("plugins", (f) => f.allowedPlugins && "only " + (list(f.allowedPlugins) || "none"));
  rule("plugin sources", (f) => f.allowedMarketplaces && "only " + (list(f.allowedMarketplaces) || "none"));
  rule("loosest permission mode", (f) => f.permissionModeFloor);
  rule("cost cap per task", (f) => f.maxCostUsd === undefined ? undefined : "$" + f.maxCostUsd);
  rule("tools switched off", (f) => f.disabledTools && (list(f.disabledTools) || "none"));
  rule("confinement", (f) => f.forceConfine === undefined ? undefined : f.forceConfine === false ? "not forced" : f.forceConfine === true ? "forced on" : "forced on, without network");
  rule("models", (f) => f.allowedModels && "only " + (list(f.allowedModels) || "none"));
  rule("providers", (f) => f.allowedProviders && "only " + (list(f.allowedProviders) || "none"));
  rule("key from environment", (f) => f.requireEnvKey === undefined ? undefined : f.requireEnvKey ? "required (SYOK_API_KEY)" : "not required");
  rule("team budget", (f) => f.teamBudget && `$${f.teamBudget.usdPerMonth} a month, tracked in ${f.teamBudget.trackingFile}`);
  if (out.length === before) out.push("  (no rules are set in these files)");
  if (o.blockedPlugins?.length) { out.push("Plugins switched off by the policy:"); for (const b of o.blockedPlugins) out.push("  " + b.why); }
  if (!p.fatal.length) for (const b of teamBudgetStatus(p, { now: o.now, settingsPrices: o.settingsPrices })) out.push(b.text);
  return out.join("\n");
}
/** Everything `syok policy --json` prints. */
export function policyJson(p: Policy = activePolicy(), o: { settingsPrices?: Prices; now?: Date } = {}) {
  return { active: policyActive(p), broken: p.fatal.length > 0, sources: p.layers.map((l) => ({ source: l.source, settings: l.file })), problems: p.fatal, notes: p.notes, looked: p.looked, teamBudget: p.fatal.length ? [] : teamBudgetStatus(p, { now: o.now, settingsPrices: o.settingsPrices }) };
}

// ---------- syok policy check <file> ----------
const TOOL_NAMES = ["list_files", "read_file", "search", "find_files", "find_symbol", "remember", "lsp", "outline", "peek_file", "edit_file", "write_file", "run_command", "bg_start", "bg_output", "bg_stop", "pty_start", "pty_send", "pty_read", "pty_stop", "job_start", "job_output", "job_stop", "web_search", "web_fetch", "delegate", "parallel_edit", "todo", "finish", "view_image", "skill"];
/** Every problem in one managed-settings file's text: not JSON, wrong type, unknown name, a rule that can never match, rules that fight. [] when clean. */
export function lintPolicy(text: string, source = "policy"): string[] {
  let j: unknown; try { j = JSON.parse(text); } catch (e: any) { return [`${source}: cannot be read as JSON (${String(e?.message || e).slice(0, 120)})`]; }
  const r = parsePolicy(j, source); const out = [...r.fatal, ...r.notes]; const f = r.file;
  const o = (j && typeof j === "object" && !Array.isArray(j) ? j : {}) as Record<string, any>;
  const empty = (k: string, what: string) => { if (Array.isArray(o[k]) && o[k].length === 0) out.push(`${source}: "${k}" is an empty list, so ${what}`); };
  empty("allowedPlugins", "no plugin can ever match (every plugin is blocked)"); empty("allowedMarketplaces", "no plugin source can ever match"); empty("allowedModels", "no model can ever match (every AI call is refused)"); empty("allowedProviders", "no provider can ever match (every AI call is refused)"); empty("allowedMcpServers", "no tool server can ever match (every tool server is blocked)");
  const spaced = (k: "allowedPlugins" | "allowedModels" | "allowedProviders" | "allowedMarketplaces" | "disabledTools") => { for (const x of f[k] || []) if (/\s/.test(x)) out.push(`${source}: "${k}" entry "${x}" has a space in it, so it can never match a name`); };
  spaced("allowedPlugins"); spaced("allowedModels"); spaced("allowedProviders"); spaced("allowedMarketplaces"); spaced("disabledTools");
  for (const k of ["allowedPlugins", "allowedModels", "allowedProviders", "allowedMarketplaces", "disabledTools"] as const) { const a = f[k] || []; a.forEach((x, i) => { if (a.indexOf(x) !== i) out.push(`${source}: "${k}" lists "${x}" twice`); }); }
  for (const t of f.disabledTools || []) if (!t.includes("*") && !t.startsWith("mcp__") && !TOOL_NAMES.includes(t)) out.push(`${source}: "disabledTools" entry "${t}" is not the name of a built-in tool, so it can never match (tool names are like run_command, web_fetch; a tool server's tools are mcp__<server>__<tool>)`);
  (f.allowedMcpServers || []).forEach((m) => { if (typeof m !== "string" && m.args !== undefined && m.command === undefined) out.push(`${source}: an "allowedMcpServers" entry has "args" but no "command", so args are ignored for matching servers started by url`); });
  // conflicts: a tool server is allowed, but every one of its tools is switched off
  const names = (f.allowedMcpServers || []).map((m) => typeof m === "string" ? m : m.name).filter((x): x is string => !!x);
  for (const n of names) for (const t of f.disabledTools || []) if (globMatch(t, `mcp__${n}__x`) && (t.endsWith("*") || t === `mcp__${n}`)) out.push(`${source}: the tool server "${n}" is allowed in "allowedMcpServers" but "disabledTools" entry "${t}" switches all its tools off`);
  if (f.disabledTools?.includes("*")) out.push(`${source}: "disabledTools" has "*", which switches off every tool, including the ones that read files`);
  // conflicts: a model allowed twice over with a pattern that excludes it cannot happen in one list; across lists, a floor and a cost cap need prices
  if ((f.maxCostUsd !== undefined || f.teamBudget) && !(f.prices && Object.keys(f.prices).length)) out.push(`${source}: "${f.teamBudget ? "teamBudget" : "maxCostUsd"}" needs "prices" in the same file (or in a project's settings) to turn tokens into dollars; without prices a team budget refuses all work`);
  return out;
}
