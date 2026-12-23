// Permission rules: .syok/permissions.json (the project) and ~/.syok/permissions.json (you).
//   { "deny": ["run_command:rm *", "edit_file:**/.env*"], "ask": ["run_command:git push*"], "allow": ["run_command:npm test*"] }
// A rule is "tool:pattern" (or just "tool": every call of that tool). Order of strength: deny, then ask, then allow.
// Your file and the project's are added together. A project can add deny and ask rules, and can never take away one of yours:
// whatever is denied or asked by either file stays denied or asked, because deny and ask beat allow. A project's allow rules
// only count in a trusted folder (see trust.ts).
// This is a rule list over what the AI asks for, not a sandbox: a command rule reads the command's text. Use "confine" to hold commands inside the project.
import { existsSync, readFileSync, realpathSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join, relative, resolve, sep } from "node:path";

export type Decision = "deny" | "ask" | "allow";
export interface Rule { tool: string; pattern: string | null; raw: string; source: "user" | "project" }
export interface RuleSet { deny: Rule[]; ask: Rule[]; allow: Rule[] }
export interface Verdict { decision: Decision | "none"; rule?: Rule }
export const emptyRules = (): RuleSet => ({ deny: [], ask: [], allow: [] });
export const KINDS: Decision[] = ["deny", "ask", "allow"];

const CMD_TOOLS = new Set(["run_command", "bg_start", "job_start", "pty_start"]);
// A rule for one of these applies to all of them: otherwise "edit_file:**/.env*" could be walked around with write_file.
const FAMILIES: string[][] = [["run_command", "bg_start", "job_start", "pty_start"], ["edit_file", "write_file"], ["read_file", "peek_file", "outline"], ["web_fetch"], ["web_search"]];
// Claude Code's names, so a rule list brought from there works.
const ALIAS: Record<string, string> = { Bash: "run_command", Edit: "edit_file", Write: "write_file", Read: "read_file", WebFetch: "web_fetch", WebSearch: "web_search" };

export function parseRule(raw: string, source: Rule["source"]): Rule | null {
  const s = String(raw).trim(); if (!s) return null;
  const i = s.indexOf(":");
  const tool = (i < 0 ? s : s.slice(0, i)).trim(), pattern = i < 0 ? null : s.slice(i + 1).trim();
  if (!tool || !/^[\w*|.-]+$/.test(tool)) return null;
  if (pattern === "") return null;
  return { tool, pattern, raw: s, source };
}
const reOf = (g: string) => new RegExp("^" + g.split("*").map((x) => x.replace(/[.+^${}()|[\]\\?]/g, "\\$&")).join(".*") + "$");
function toolMatches(ruleTool: string, name: string): boolean {
  return ruleTool.split("|").some((t) => {
    t = ALIAS[t] || t;
    if (t.includes("*")) return reOf(t).test(name);
    if (t === name) return true;
    return FAMILIES.some((f) => f.includes(t) && f.includes(name));
  });
}
/** A command pattern: * is anything (slashes too), ? is one character; a trailing " *" also matches the bare command ("rm *" matches "rm"). */
export function commandGlob(p: string): RegExp {
  let r = ""; const g = p.trim();
  const tail = g.endsWith(" *"); const body = tail ? g.slice(0, -2) : g;
  for (const ch of body) r += ch === "*" ? ".*" : ch === "?" ? "." : ch.replace(/[.+^${}()|[\]\\]/g, "\\$&");
  return new RegExp("^" + r + (tail ? "(?:\\s.*)?" : "") + "$", "s");
}
// A path pattern, relative to the project: a double star crosses folders, a single star does not; "double-star slash" may match nothing.
export function pathGlob(p: string): RegExp {
  let g = p.trim().replace(/\\/g, "/"); if (g.startsWith("./")) g = g.slice(2);
  let r = "";
  for (let i = 0; i < g.length; i++) {
    const ch = g[i];
    if (ch === "*") { if (g[i + 1] === "*") { i++; if (g[i + 1] === "/") { i++; r += "(?:.*/)?"; } else r += ".*"; } else r += "[^/]*"; }
    else if (ch === "?") r += "[^/]"; else r += ch.replace(/[.+^${}()|[\]\\]/g, "\\$&");
  }
  return new RegExp("^" + r + "$", process.platform === "linux" ? "" : "i");
}

const WRAP = /^(?:env|nohup|time|command|exec|builtin|sudo|nice|stdbuf|setsid)\s+/;
/** The separate commands inside one command line, including those inside bash -c '...', $( ), backticks and ( ). */
export function splitCommand(cmd: string, depth = 0): string[] {
  const out: string[] = [];
  const pieces = String(cmd).split(/&&|\|\||[;|&\n`()]|\$\(/).map((x) => x.trim()).filter(Boolean);
  for (let p of pieces) {
    for (let k = 0; k < 6; k++) { const q = p.replace(/^[A-Za-z_][A-Za-z0-9_]*=\S*\s+/, "").replace(WRAP, ""); if (q === p) break; p = q; }
    p = p.replace(/\s+/g, " ").trim(); if (!p) continue;
    out.push(p);
    const inner = depth < 3 ? /^(?:ba|z|da|k)?sh\s+(?:-[a-z]+\s+)*-c\s+(['"])([\s\S]*)\1\s*$/.exec(p) || /^eval\s+(['"])([\s\S]*)\1\s*$/.exec(p) : null;
    if (inner) out.push(...splitCommand(inner[2], depth + 1));
  }
  return out;
}

/** The real path of a file that may not exist yet: the real path of its nearest existing folder plus the rest. */
function realish(abs: string): string {
  let cur = abs; const tail: string[] = [];
  for (let i = 0; i < 64; i++) {
    try { return join(realpathSync(cur), ...tail.reverse()); } catch { const up = dirname(cur); if (up === cur) return abs; tail.push(cur.slice(up.length).replace(/^[\\/]/, "")); cur = up; }
  }
  return abs;
}
export interface Subject { kind: "command" | "path" | "text" | "none"; /** Every group must be matched by an allow rule; any one alternative inside a group may match a deny or ask rule. */ groups: string[][] }
export function subjectOf(tool: string, a: any, root: string): Subject {
  a = a || {};
  if (CMD_TOOLS.has(tool)) { const c = String(a.command ?? ""); const parts = splitCommand(c); return { kind: "command", groups: [[c.replace(/\s+/g, " ").trim()], ...parts.map((p) => [p])] }; }
  if (tool === "web_fetch") return { kind: "text", groups: [[String(a.url ?? "")]] };
  if (tool === "web_search") return { kind: "text", groups: [[String(a.query ?? "")]] };
  const p = a.path ?? a.file;
  if (typeof p === "string" && p) {
    const abs = resolve(root, p); const rel = (x: string) => relative(realish(root), x).split(sep).join("/");
    const logical = [relative(root, abs).split(sep).join("/"), abs.split(sep).join("/")];
    const real = realish(abs); const groups = [logical];
    if (real !== abs) groups.push([rel(real), real.split(sep).join("/")]);
    return { kind: "path", groups };
  }
  return { kind: "none", groups: [] };
}
function ruleHits(r: Rule, kind: Subject["kind"], alt: string): boolean {
  if (r.pattern === null || r.pattern === "*" || r.pattern === "**") return true;
  if (kind === "command") return commandGlob(r.pattern).test(alt);
  if (kind === "path") return pathGlob(r.pattern).test(alt);
  if (kind === "text") return reOf(r.pattern).test(alt);
  return false;
}
// Shell commands that only show a file's text. A deny or ask rule for read_file ("read_file:**/.env*") must catch these too,
// or "cat .env" would walk round it. Only the files named after the command are looked at, so "cat README.md" is unaffected.
const FILE_READERS = new Set(["cat", "tac", "less", "more", "head", "tail", "bat", "batcat", "nl", "strings", "xxd", "od", "hexdump", "grep", "egrep", "fgrep", "rg", "sed", "awk", "cut", "sort", "uniq", "tee", "cp", "base64", "view", "vi", "vim", "nano", "emacs"]);
/** The file names a command line would show, with "<" redirects included. */
export function filesReadBy(command: string): string[] {
  const out: string[] = []; const unq = (x: string) => x.replace(/^(['"])(.*)\1$/, "$2");
  for (const m of String(command).matchAll(/(?:^|[\s;&|(])<\s*(['"]?)([^\s'"<>;&|)]+)\1/g)) out.push(m[2]);
  for (const part of splitCommand(command)) {
    const words = part.match(/"[^"]*"|'[^']*'|\S+/g) || []; const prog = (words[0] || "").split("/").pop() || "";
    if (!FILE_READERS.has(prog)) continue;
    for (const w of words.slice(1)) { if (w.startsWith("-") || w === "--" || /^[<>|&;]/.test(w)) continue; const u = unq(w); if (u && !/^\d+$/.test(u)) out.push(u); }
  }
  return out;
}
/** What the rules say about one tool call. deny, ask and allow are looked at in that order. */
export function evaluate(rules: RuleSet | undefined, tool: string, a: any, root: string): Verdict {
  const own = evalCore(rules, tool, a, root);
  if (!rules || !CMD_TOOLS.has(tool) || own.decision === "deny") return own;
  // the files a reading command names ("cat .env") go through the deny and ask rules for read_file too
  const noAllow: RuleSet = { deny: rules.deny, ask: rules.ask, allow: [] }; let ask: Verdict | null = null;
  for (const f of filesReadBy(String(a?.command ?? ""))) { const v = evalCore(noAllow, "read_file", { path: f }, root); if (v.decision === "deny") return v; if (v.decision === "ask") ask ||= v; }
  return ask && own.decision !== "ask" ? ask : own;
}
function evalCore(rules: RuleSet | undefined, tool: string, a: any, root: string): Verdict {
  if (!rules) return { decision: "none" };
  const sub = subjectOf(tool, a, root);
  for (const kind of ["deny", "ask"] as const) {
    for (const r of rules[kind]) {
      if (!toolMatches(r.tool, tool)) continue;
      if (r.pattern === null || r.pattern === "*" || r.pattern === "**") return { decision: kind, rule: r };
      // the whole command line counts too, not only its parts: "git push*" must catch "git push" inside any wrapper
      if (sub.groups.some((g) => g.some((alt) => ruleHits(r, sub.kind, alt)))) return { decision: kind, rule: r };
    }
  }
  const al = rules.allow.filter((r) => toolMatches(r.tool, tool));
  if (!al.length) return { decision: "none" };
  const bare = al.find((r) => r.pattern === null || r.pattern === "*" || r.pattern === "**");
  if (bare) return { decision: "allow", rule: bare };
  if (sub.kind === "none") return { decision: "none" };
  // a command line is allowed only when every command inside it is; the first group (the whole line) is not needed then
  const groups = sub.kind === "command" ? sub.groups.slice(1) : sub.groups;
  if (!groups.length) return { decision: "none" };
  let first: Rule | undefined;
  for (const g of groups) {
    const hit = al.find((r) => g.some((alt) => ruleHits(r, sub.kind, alt)));
    if (!hit) return { decision: "none" };
    first ||= hit;
  }
  return { decision: "allow", rule: first };
}
export const describeRule = (r: Rule) => `${r.raw} (${r.source === "user" ? "your ~/.syok/permissions.json" : "this project's .syok/permissions.json"})`;

export interface Loaded { rules: RuleSet; problems: string[]; /** Project allow rules left out because the folder is not trusted. */ allowSkipped: number }
function readRuleFile(file: string, source: Rule["source"], problems: string[]): RuleSet | null {
  if (!existsSync(file)) return null;
  let j: any;
  try { j = JSON.parse(readFileSync(file, "utf8")); } catch (e: any) { problems.push(`${file} is not valid JSON (${String(e?.message || e).slice(0, 80)})`); return source === "user" ? { deny: [{ tool: "*", pattern: null, raw: "*", source }], ask: [], allow: [] } : null; }
  if (!j || typeof j !== "object" || Array.isArray(j)) { problems.push(`${file}: expected an object with deny, ask and allow lists`); return source === "user" ? { deny: [{ tool: "*", pattern: null, raw: "*", source }], ask: [], allow: [] } : null; }
  const out = emptyRules();
  for (const k of Object.keys(j)) if (!KINDS.includes(k as Decision)) problems.push(`${file}: unknown key "${k}" ignored (use deny, ask, allow)`);
  for (const k of KINDS) {
    if (j[k] === undefined) continue;
    if (!Array.isArray(j[k])) { problems.push(`${file}: "${k}" must be a list`); continue; }
    for (const x of j[k]) {
      const r = typeof x === "string" ? parseRule(x, source) : null;
      if (r) out[k].push(r); else problems.push(`${file}: ignored ${k} rule ${JSON.stringify(x)?.slice(0, 60)} (write "tool:pattern")`);
    }
  }
  return out;
}
/** Your file and the project's, added together. A project allow rule counts only when trustProject is true. */
export function loadRules(o: { root: string; home?: string; trustProject: boolean }): Loaded {
  const problems: string[] = []; const out = emptyRules(); let allowSkipped = 0;
  const mine = readRuleFile(join(o.home ?? homedir(), ".syok", "permissions.json"), "user", problems);
  const proj = readRuleFile(join(o.root, ".syok", "permissions.json"), "project", problems);
  for (const k of KINDS) { out[k].push(...(mine?.[k] || [])); }
  if (proj) { out.deny.push(...proj.deny); out.ask.push(...proj.ask); if (o.trustProject) out.allow.push(...proj.allow); else allowSkipped = proj.allow.length; }
  return { rules: out, problems, allowSkipped };
}
/** How many project allow rules a folder's own file holds (to say what trusting it would switch on). */
export function projectAllowCount(root: string): number { const p: string[] = []; return readRuleFile(join(root, ".syok", "permissions.json"), "project", p)?.allow.length ?? 0; }
