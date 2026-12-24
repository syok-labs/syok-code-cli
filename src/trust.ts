// Workspace trust. A project's .syok folder can hold things that run commands or widen what the AI may do: hooks, tool servers,
// allow rules, plugins with hooks or tool servers, a project check command, language helpers. They are not loaded until you trust
// the folder. Your choice is kept in ~/.syok/trusted.json, by the folder's real path (so a link into it does not count as another folder).
//   syok trust            trust this folder          syok trust --revoke   stop trusting it          syok trust --list
// Interactive start in an unknown folder: asked once. A declined folder is remembered as not trusted (syok trust changes it).
// No terminal (-p, --task-file, CI, a pipe): untrusted unless --trust, SYOK_TRUST=1, or you trusted the folder before.
// The GitHub job (syok action) trusts its own checkout, and nothing else.
// Never loaded without trust: hooks, mcpServers, allow, allow_hosts, check_command, lsp, action.testFileCommand of the project's
// settings.json; hooks and tool servers of the project's plugins; allow rules of the project's permissions.json.
// Always loaded: deny and ask rules, "deny" in settings.json, and everything of your own (~/.syok).
import { existsSync, mkdirSync, readFileSync, readdirSync, realpathSync, renameSync, writeFileSync, chmodSync, copyFileSync } from "node:fs";
import { createHash } from "node:crypto";
import { homedir } from "node:os";
import { join, resolve, sep } from "node:path";
import { pluginSettings, listPlugins } from "./plugins.ts";
import { loadRules, projectAllowCount } from "./rules.ts";
import type { Settings } from "./perm.ts";

/** hash: fingerprint of the folder's .syok settings files when it was trusted (see configHash). A record without one is an older record: it is trusted once more and the hash is then written. */
export interface TrustEntry { trusted: boolean; at: string; hash?: string }
export interface TrustFile { version: 1; folders: Record<string, TrustEntry> }
export type TrustState = "trusted" | "untrusted" | "unknown";
export const trustPath = (home = homedir()) => join(home, ".syok", "trusted.json");
/** The folder's real path: the key in trusted.json. */
export function keyOf(p: string): string { const a = resolve(p); try { return realpathSync(a); } catch { return a; } }
const obj = (x: unknown): x is Record<string, any> => !!x && typeof x === "object" && !Array.isArray(x);
const readJson = (p: string): any => { try { return JSON.parse(readFileSync(p, "utf8")); } catch { return {}; } };

export function readTrust(home = homedir()): TrustFile {
  const j = readJson(trustPath(home)); const folders: Record<string, TrustEntry> = {};
  if (obj(j) && obj(j.folders)) for (const [k, v] of Object.entries(j.folders)) if (obj(v) && typeof v.trusted === "boolean") folders[k] = { trusted: v.trusted, at: String(v.at || ""), ...(typeof v.hash === "string" && /^[0-9a-f]{64}$/.test(v.hash) ? { hash: v.hash } : {}) };
  return { version: 1, folders };
}
function writeTrust(t: TrustFile, home: string): void {
  const f = trustPath(home); mkdirSync(join(home, ".syok"), { recursive: true });
  if (existsSync(f)) { try { JSON.parse(readFileSync(f, "utf8")); } catch { try { copyFileSync(f, f + ".bak"); } catch {} } } // a damaged file is kept aside, not lost
  const tmp = `${f}.${process.pid}.tmp`;
  writeFileSync(tmp, JSON.stringify(t, null, 2) + "\n", { mode: 0o600 }); try { chmodSync(tmp, 0o600); } catch {}
  renameSync(tmp, f);
}
/** A fingerprint of every file in the folder's .syok that can run commands or widen permissions: settings.json, permissions.json and the project plugins' settings.json. */
export function configHash(root: string): string {
  const h = createHash("sha256"); const files = [".syok/settings.json", ".syok/permissions.json"];
  try { const pd = join(root, ".syok", "plugins"); for (const n of readdirSync(pd).sort()) files.push(`.syok/plugins/${n}/settings.json`); } catch {}
  for (const f of files) { let buf: Buffer | string = "-"; try { buf = readFileSync(join(root, f)); } catch {} h.update(f + "\0"); h.update(buf); h.update("\0"); }
  return h.digest("hex");
}
export function setTrust(folder: string, trusted: boolean, home = homedir(), now = new Date()): string {
  const t = readTrust(home); const k = keyOf(folder); t.folders[k] = { trusted, at: now.toISOString(), ...(trusted ? { hash: configHash(folder) } : {}) }; writeTrust(t, home); return k;
}
/** An older "trusted" record has no hash: write it now (the folder was trusted once, this is that trust being pinned). Keeps the date. */
function pinHash(folder: string, home: string): void {
  const t = readTrust(home); const k = keyOf(folder); const e = t.folders[k]; if (!e || !e.trusted || e.hash) return;
  t.folders[k] = { ...e, hash: configHash(folder) }; writeTrust(t, home);
}
const inside = (child: string, parent: string) => child === parent || child.startsWith(parent.endsWith(sep) ? parent : parent + sep);

export interface TrustOpts { root: string; home?: string; env?: Record<string, string | undefined>; /** --trust for this run */ flag?: boolean; /** the GitHub job: its own checkout is trusted */ action?: boolean }
/** Whether this folder is trusted, and why. The flag and SYOK_TRUST=1 apply to this run only and are never written down. */
export function trustState(o: TrustOpts): { state: TrustState; why: string; /** trusted before, but the .syok settings files are not the ones that were trusted */ changed?: boolean } {
  const env = o.env ?? process.env;
  if (o.flag) return { state: "trusted", why: "--trust for this run" };
  if (env.SYOK_TRUST === "1") return { state: "trusted", why: "SYOK_TRUST=1" };
  if (o.action && env.GITHUB_ACTIONS === "true" && env.GITHUB_WORKSPACE && inside(keyOf(o.root), keyOf(env.GITHUB_WORKSPACE))) return { state: "trusted", why: "the GitHub job's own checkout" };
  const e = readTrust(o.home).folders[keyOf(o.root)];
  if (e && e.trusted && e.hash && e.hash !== configHash(o.root)) return { state: "untrusted", why: "the .syok settings of this folder changed since you trusted it on " + e.at.slice(0, 10), changed: true };
  if (e) return e.trusted ? { state: "trusted", why: "trusted by you on " + e.at.slice(0, 10) } : { state: "untrusted", why: "not trusted (you said no, or revoked it)" };
  return { state: "unknown", why: "not asked yet" };
}

/** What a folder's own .syok settings would switch on, in words; empty when there is nothing that runs or widens anything. */
export function riskOf(root: string, home = homedir()): string[] {
  const s = readJson(join(root, ".syok", "settings.json")); const out: string[] = [];
  if (obj(s)) {
    if (obj(s.hooks) && Object.values(s.hooks).some((a) => Array.isArray(a) && a.length)) out.push(`hooks (${Object.keys(s.hooks).join(", ")})`);
    if (obj(s.mcpServers) && Object.keys(s.mcpServers).length) out.push(`tool servers (${Object.keys(s.mcpServers).join(", ")})`);
    if (Array.isArray(s.allow) && s.allow.length) out.push(`${s.allow.length} allowed command${s.allow.length === 1 ? "" : "s"}`);
    if (Array.isArray(s.allow_hosts) && s.allow_hosts.length) out.push("web sites read without asking");
    if (typeof s.check_command === "string" && s.check_command.trim()) out.push("a project check command");
    if (obj(s.lsp) && Object.values(s.lsp).some((v: any) => obj(v) && v.command)) out.push("language helper programs");
    if (obj(s.action) && typeof s.action.testFileCommand === "string") out.push("a test command for the GitHub job");
  }
  const n = projectAllowCount(root); if (n) out.push(`${n} allow rule${n === 1 ? "" : "s"} in .syok/permissions.json`);
  for (const p of listPlugins(root, home)) {
    if (p.scope !== "project") continue;
    const st = readJson(join(p.dir, "settings.json"));
    const h = obj(st.hooks) ? Object.keys(st.hooks).length : 0, m = obj(st.mcpServers) ? Object.keys(st.mcpServers).length : 0;
    if (h || m) out.push(`plugin ${p.name} (${[h ? "hooks" : "", m ? "tool servers" : ""].filter(Boolean).join(" and ")})`);
  }
  return out;
}
/** The project's settings without what runs commands or loosens anything. Pure. */
export function stripProject(s: any): Settings {
  const o: Record<string, any> = obj(s) ? { ...s } : {};
  for (const k of ["hooks", "mcpServers", "allow", "allow_hosts", "check_command", "lsp"]) delete o[k];
  if (obj(o.action) && "testFileCommand" in o.action) { o.action = { ...o.action }; delete o.action.testFileCommand; }
  return o as Settings;
}

export interface LoadOpts extends TrustOpts {
  /** No terminal to ask on. */ headless?: boolean;
  /** Ask the question; true = trust. Default: ask on the terminal. */ ask?: (q: string) => Promise<boolean>;
  log?: (s: string) => void;
}
async function ttyAsk(q: string): Promise<boolean> {
  const rl = (await import("node:readline")).createInterface({ input: process.stdin, output: process.stderr });
  const ans = await new Promise<string>((ok) => rl.question(q + " [y/N] ", ok)); rl.close();
  return /^y(es)?$/i.test(ans.trim());
}
/** Settings for this run: your project's .syok/settings.json (plus plugins) with what needs trust left out until the folder is trusted, and the permission rules. */
export async function loadSettings(o: LoadOpts): Promise<Settings> {
  const home = o.home ?? homedir(); const log = o.log ?? ((s: string) => console.error(s));
  const raw = readJson(join(o.root, ".syok", "settings.json"));
  const risk = riskOf(o.root, home);
  let t = trustState({ ...o, home });
  if (risk.length && t.state === "unknown" && !o.headless) {
    const yes = await (o.ask ?? ttyAsk)(`\nThis folder's .syok settings would run commands or widen what the AI may do:\n  - ${risk.join("\n  - ")}\nFolder: ${keyOf(o.root)}\nOnly trust a folder whose files you have read or written yourself. Trust it?`);
    setTrust(o.root, yes, home); t = trustState({ ...o, home });
  }
  if (t.changed) { // trusted once, but its settings are not the ones that were trusted: ask again (no terminal: stays untrusted, and says why)
    if (!risk.length) { setTrust(o.root, true, home); t = trustState({ ...o, home }); }
    else if (!o.headless) {
      const yes = await (o.ask ?? ttyAsk)(`\nThis folder's .syok settings have changed since you trusted it. They would now run commands or widen what the AI may do:\n  - ${risk.join("\n  - ")}\nFolder: ${keyOf(o.root)}\nOnly trust a folder whose files you have read or written yourself. Trust the changed settings?`);
      setTrust(o.root, yes, home); t = trustState({ ...o, home });
    } else log(`(This folder's .syok settings changed since you trusted it, so they are not trusted any more. Read them, then run "syok trust" here to trust the new settings.)`);
  } else if (t.state === "trusted" && t.why.startsWith("trusted by you")) pinHash(o.root, home);
  const trusted = t.state === "trusted";
  if (risk.length && !trusted) log(`(Not loaded, because this folder is not trusted: ${risk.join("; ")}. Run "syok trust" here to load them; or "--trust" / SYOK_TRUST=1 for one run.)`);
  const s = pluginSettings(o.root, trusted ? (obj(raw) ? raw : {}) : stripProject(raw), home, trusted);
  const r = loadRules({ root: o.root, home, trustProject: trusted });
  for (const p of r.problems) log("(permissions: " + p + ")");
  s.rules = r.rules;
  return s;
}

/** syok trust [folder] | --revoke | --list. Returns the exit code. */
export async function trustCommand(argv: string[], cwd: string, home = homedir(), out: (s: string) => void = console.log): Promise<number> {
  const pos: string[] = []; for (let i = 0; i < argv.length; i++) { if (argv[i] === "--cwd") i++; else if (!argv[i].startsWith("--")) pos.push(argv[i]); }
  const flags = new Set(argv.filter((x) => x.startsWith("--")));
  for (const f of flags) if (!["--revoke", "--list", "--cwd", "--trust"].includes(f)) { out(`Unknown option ${f}. Use: syok trust [folder] | syok trust --revoke [folder] | syok trust --list`); return 2; }
  if (flags.has("--list")) {
    const t = readTrust(home); const rows = Object.entries(t.folders);
    out(rows.length ? rows.map(([k, v]) => `  ${v.trusted ? "trusted    " : "not trusted"}  ${k}  (${v.at.slice(0, 10)})`).join("\n") : "No folder has been trusted or refused yet.");
    return 0;
  }
  const folder = resolve(cwd, pos[0] || ".");
  if (!existsSync(folder)) { out(`There is no folder ${folder}.`); return 1; }
  if (flags.has("--revoke")) { const k = setTrust(folder, false, home); out(`No longer trusted: ${k}\nIts hooks, tool servers and allow rules will not load.`); return 0; }
  const risk = riskOf(folder, home); const k = setTrust(folder, true, home);
  out(`Trusted: ${k}\n` + (risk.length ? "Now loaded from this folder's .syok: " + risk.join("; ") : "Its .syok folder has nothing that runs commands or widens permissions right now."));
  return 0;
}
