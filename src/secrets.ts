// Secrets stay on this computer: the values in .env files and private keys are replaced by a stand-in, [hidden:NAME], in
// everything the tools hand back to the AI (files, searches, command output, tool servers). Names stay readable, so the work goes on.
//  - Reading such a file by its name: every value is hidden.
//  - Anywhere else: the values that look like a secret (a password, a token, a long random text, an address with a password in it)
//    are hidden wherever they turn up. Ordinary settings (PORT=3000, NODE_ENV=production) are left alone there.
//  - Writing: a stand-in is turned back into the real value only when the file being written already holds that value. Otherwise
//    the write is refused, so a stand-in never replaces a secret and a secret is never copied into another file.
// Limits: a value that a command changes first (spells backwards, encrypts, splits) is not recognised. JSON, address (%xx) and base64 forms are.
// Off: "hide_secrets": false in your own ~/.syok/config.json. A project cannot switch it off.
import { existsSync, readFileSync, readdirSync, realpathSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { basename, isAbsolute, join, resolve } from "node:path";

/** Files whose content is secret by their name. */
const ENV_FILE = /(^|\/)(\.env(\.[^/]*)?|\.envrc|[^/]+\.env|\.dev\.vars(\.[^/]*)?)$/i;
const KEY_FILE = /(^|\/)(id_(rsa|dsa|ecdsa|ed25519)(_[^/.]*)?|[^/]+\.(pem|key|p12|pfx|ppk|jks|keystore))$/i;
const LOGIN_FILE = /(^|\/)(\.npmrc|\.pypirc|\.netrc|_netrc|\.git-credentials)$/i;
const EXAMPLE = /(^|\/)[^/]*(example|sample|template|\.dist|\.defaults?)[^/]*$/i;
type Kind = "env" | "key" | "login";
export function secretKind(path: string): Kind | null {
  const p = path.replace(/\\/g, "/"); if (EXAMPLE.test(p)) return null;
  return ENV_FILE.test(p) ? "env" : KEY_FILE.test(p) && !/(^|[/._-])pub(lic)?[._-][^/]*$/i.test(p) ? "key" : LOGIN_FILE.test(p) ? "login" : null;
}
export const secretPath = (path: string): boolean => secretKind(path) !== null;

// ---- which values are worth hiding everywhere ----
const SECRET_NAME = /(^|[_.\-/:])(pass(word|wd|phrase|code)?|pwd|secret|token|(api|access|private|secret|auth|signing|encryption)?_?key|credentials?|dsn|salt|pat|webhook|_?auth(token)?|connection_?string)([_.-]?(\d+|v\d+|base64|b64|hex|value|raw|dev|prod|production|test|live|staging|old|new|url))*$/i;
const nameIsSecret = (n: string) => SECRET_NAME.test(n) || /[a-z](Password|Secret|Token|ApiKey|Key|Passphrase)$/.test(n) || /(password|secret|passwd|apikey|authtoken)$/i.test(n);
const PLAIN = /^(true|false|yes|no|on|off|null|none|nil|undefined|[\d.,:_-]{1,12}|change.?(me|this|it).*|your[-_ ].*|my[-_]?(secret|password|key|token)|replace.*|x{3,}.*|<.*>|\*+|\.{3}|(some|example|sample|dummy|fake|placeholder|insert).*|test(ing)?|todo|tbd|pass(word)?|secret|admin|root|postgres|mysql|redis|user|guest|minioadmin|development|production|staging|local(host)?|default)$/i;
const random = (v: string): boolean => {
  if (v.length < 16 || !/^[\w+/=.:~-]+$/.test(v) || !/\d/.test(v) || !/[a-z]/i.test(v)) return false;
  if (/^eyJ/.test(v)) return true;
  if (/^[0-9a-f]{8}-[0-9a-f]{4}-/i.test(v) || /^[a-z0-9-]+(\.[a-z0-9-]+)+(:\d+)?$/i.test(v)) return false; // an id, a host name
  if (/^[0-9a-f]{32,}$/i.test(v)) return true;
  const kinds = [/[a-z]/, /[A-Z]/, /\d/].filter((r) => r.test(v)).length; let switches = 0;
  const t = (c: string) => (/[a-z]/.test(c) ? 0 : /[A-Z]/.test(c) ? 1 : /\d/.test(c) ? 2 : 3); for (let i = 1; i < v.length; i++) if (t(v[i]) !== t(v[i - 1])) switches++;
  return (kinds === 3 && switches >= v.length / 5) || (v.length >= 24 && switches >= v.length / 4);
};
/** "bare": hidden wherever it appears. "word": an everyday-looking word used as a password, hidden only next to its name. "no": hidden only in the file itself. */
function strength(name: string, v: string): "bare" | "word" | "no" {
  if (v.length < 4 || PLAIN.test(v) || /^\$\{?\w+\}?$/.test(v) || /^\$\(/.test(v)) return "no";
  const url = /^[a-z][\w+.-]*:\/\/(?:([^\s/@:]*):([^\s@]+)@)?(.*)$/i.exec(v);
  if (url) return (url[2] && url[2].length >= 4 && !PLAIN.test(url[2])) || url[3].split(/[/?&=#]/).some((x) => random(x)) ? "bare" : "no";
  if (nameIsSecret(name)) {
    if (/^(\.{0,2}|~|[A-Z]:)[\\/][\w. -]+([\\/][\w. -]+)*[\\/]?$/i.test(v) && !random(v.replace(/[\\/]/g, ""))) return "no"; // a path to a key
    return v.length < 8 || (/^[a-z]+([-_ ][a-z]+)*$/i.test(v) && v.length < 16) ? "word" : "bare";
  }
  return random(v) ? "bare" : "no";
}

// ---- reading the files ----
interface Range { from: number; to: number; name: string }
/** Where the values are in the text of a .env, key or login file. One range never crosses a line end, so line numbers stay true. */
function valuesIn(kind: Kind, text: string, file: string): Range[] {
  const out: Range[] = []; const add = (from: number, to: number, name: string) => { // split at line ends, without the spaces around
    let at = from; for (const part of text.slice(from, to).split("\n")) { const l = part.length - part.trimStart().length, body = part.trim(); if (body && !/^-----(BEGIN|END)[^-]*-----$/.test(body)) out.push({ from: at + l, to: at + l + body.length, name }); at += part.length + 1; }
  };
  if (kind === "key") {
    if (/-----BEGIN/.test(text)) { for (const m of text.matchAll(/-----BEGIN [A-Z ]*PRIVATE KEY-----([\s\S]*?)(-----END|$)/g)) add(m.index! + m[0].indexOf("-----", 11) + 5, m.index! + m[0].length - m[2].length, "PRIVATE_KEY"); return out; }
    add(0, text.length, file); return out;
  }
  let i = 0;
  while (i < text.length) {
    let e = text.indexOf("\n", i); if (e < 0) e = text.length; const line = text.slice(i, e);
    if (kind === "login") {
      const m = /^(\s*)([^\s=#;][^=]*?)(\s*=\s*)(.*)$/.exec(line), net = [...line.matchAll(/\b(password|account)\s+(\S+)/g)], cred = /^(\S+:\/\/[^\s/:@]*:)([^\s@]+)@/.exec(line);
      if (cred) add(i + cred[1].length, i + cred[1].length + cred[2].length, "password");
      else if (m && nameIsSecret(m[2]) && !/^["']?\$\{/.test(m[4])) add(i + line.length - m[4].length, e, m[2]);
      else for (const x of net) add(i + x.index! + x[0].length - x[2].length, i + x.index! + x[0].length, x[1]);
      i = e + 1; continue;
    }
    if (!line.trim()) { i = e + 1; continue; }
    const m = /^(\s*(#?)\s*(?:export\s+|set\s+|\$env:)?)([A-Za-z_][\w.-]*)(\s*([=:])[ \t]*)/.exec(line);
    const stray = m && m[3].length >= 20 && !/_/.test(m[3]) && /^=*\s*$/.test(line.slice(m[0].length)); // the last line of a key, not a name
    if (!m || stray || (m[2] && m[5] === ":" && !nameIsSecret(m[3]))) { if (!/^\s*#/.test(line)) add(i, e, "line"); i = e + 1; continue; }
    const at = i + m[0].length, q = text[at];
    if (!m[2] && (q === '"' || q === "'" || q === "`")) {
      let k = at + 1; while (k < text.length && text[k] !== q) k += q === '"' && text[k] === "\\" ? 2 : 1;
      if (k < text.length) { add(at + 1, k, m[3]); const n = text.indexOf("\n", k); i = n < 0 ? text.length : n + 1; continue; }
    }
    const rest = text.slice(at, e), c = /\s+#/.exec(rest); add(at, c ? at + c.index : e, m[3]); i = e + 1;
  }
  return out;
}

// ---- what is known, per project ----
interface Entry { variants: string[] }
interface Vault { off: boolean; roots: Set<string>; files: Map<string, string>; tokens: Map<string, Entry>; ids: Map<string, string>; count: Map<string, number>; bare: Map<string, string>; word: Array<{ name: string; value: string; token: string }>; pairs: Map<string, string>; shown: Set<string>; re: RegExp | null; dirty: boolean; scanned: number; cost: number; told: boolean }
const vaults = new Map<string, Vault>();
const home = () => process.env.HOME || process.env.USERPROFILE || homedir();
/** Your own settings (~/.syok/config.json, or its "defaults"). A project's settings are never looked at here. */
export function ownSetting(name: string): unknown { try { const j = JSON.parse(readFileSync(join(home(), ".syok", "config.json"), "utf8")); return j?.[name] ?? j?.defaults?.[name]; } catch { return undefined; } }
const mainRoot = (root: string) => resolve(root).split(/[\\/]\.git[\\/]syok-parallel[\\/]/)[0]; // a worker's copy belongs to its project
function vault(root: string): Vault {
  const key = mainRoot(root); let v = vaults.get(key);
  if (!v) {
    v = { off: ownSetting("hide_secrets") === false, roots: new Set([key]), files: new Map(), tokens: new Map(), ids: new Map(), count: new Map(), bare: new Map(), word: [], pairs: new Map(), shown: new Set(), re: null, dirty: true, scanned: 0, cost: 0, told: false }; vaults.set(key, v);
    if (!v.off) { const k = ownSetting("key"); if (typeof k === "string" && k.trim().length >= 8) learn(v, "SYOK_KEY", k.trim(), true); for (const [n, x] of Object.entries(process.env)) if (x && nameIsSecret(n) && strength(n, x.trim()) === "bare") learn(v, n, x.trim()); }
  }
  v.roots.add(resolve(root)); if (!v.off) refresh(v); return v;
}
const clean = (n: string) => n.replace(/[^\w.-]+/g, "_").replace(/^_+(?=\w)/, "").slice(0, 60) || "value";
/** The stand-in for this value of this name; the same one every time. */
function tokenFor(v: Vault, name: string, value: string): string {
  const id = name + "\0" + value; let t = v.ids.get(id); if (t) return t;
  const n = clean(name), k = (v.count.get(n) || 0) + 1; v.count.set(n, k); t = `[hidden:${n}${k > 1 ? "#" + k : ""}]`;
  v.ids.set(id, t); v.tokens.set(t, { variants: [value] }); return t;
}
function learn(v: Vault, name: string, value: string, sure = false): string {
  const t = tokenFor(v, name, value), known = v.pairs.has(name + "\0" + value); if (known) return t; v.pairs.set(name + "\0" + value, t);
  const s = sure ? "bare" : v.shown.has(value) ? "no" : strength(name, value);
  if (s === "word") v.word.push({ name, value, token: t });
  if (s === "bare") {
    const plain = value.replace(/\\(["\\$`])/g, "$1"); const forms = new Set([value, plain]);
    for (const x of [value, plain]) { forms.add(JSON.stringify(x).slice(1, -1)); try { forms.add(encodeURIComponent(x)); } catch {} forms.add(Buffer.from(x).toString("base64").replace(/=+$/, "")); }
    v.tokens.get(t)!.variants = [...forms]; for (const f of forms) if (!v.bare.has(f)) v.bare.set(f, t);
    const pw = /^[a-z][\w+.-]*:\/\/[^\s/@:]*:([^\s@]+)@/i.exec(value)?.[1]; if (pw && pw.length >= 6 && !PLAIN.test(pw)) learn(v, name + ".password", pw, true);
  }
  v.dirty = true; return t;
}
function load(v: Vault, abs: string, kind: Kind | null = secretKind(abs)): void {
  let st; try { st = statSync(abs); } catch { return; } const stamp = st.mtimeMs + ":" + st.size;
  if (!st.isFile() || st.size > 1_000_000 || v.files.get(abs) === stamp) return; v.files.set(abs, stamp);
  let text = ""; try { text = readFileSync(abs, "utf8"); } catch { return; }
  if (!kind) { for (const r of valuesIn("env", text, "")) v.shown.add(text.slice(r.from, r.to)); return; } // an example file: its values are public
  if (text.includes("\0")) return;
  for (const r of valuesIn(kind, text, basename(abs))) { const x = text.slice(r.from, r.to); learn(v, r.name, x, r.name === "PRIVATE_KEY" && x.length >= 24); }
}
const SKIP = new Set([".git", "node_modules", ".venv", "venv", "__pycache__", ".next", ".cache"]);
/** Look for .env and key files in the project: nearest folders first, at most 4,000 folders or half a second. */
function scan(v: Vault): void {
  const t0 = performance.now(); let left = 4000; const found: string[] = [], shown: string[] = [];
  for (const root of v.roots) {
    const queue = [root];
    for (let i = 0; i < queue.length && left > 0 && performance.now() - t0 < 500; i++, left--) {
      let es; try { es = readdirSync(queue[i], { withFileTypes: true }); } catch { continue; }
      for (const e of es) { if (e.isDirectory()) { if (!SKIP.has(e.name)) queue.push(join(queue[i], e.name)); } else if (secretPath(e.name)) found.push(join(queue[i], e.name)); else if (/env|vars/i.test(e.name) && EXAMPLE.test(e.name)) shown.push(join(queue[i], e.name)); }
    }
  }
  for (const f of shown) load(v, f, null); for (const f of found) load(v, f);
  v.cost = performance.now() - t0; v.scanned = performance.now();
}
function refresh(v: Vault): void {
  // scanning again costs at most about one twentieth of the time that goes by
  if (!v.scanned || performance.now() - v.scanned > v.cost * 20) scan(v);
  else for (const f of [...v.files.keys()]) if (secretPath(f)) load(v, f);
}

/** The .env and key files found in this project so far. */
export function knownSecretFiles(root: string): string[] { const v = vault(root); return [...v.files.keys()].filter(secretPath); }

// ---- hiding ----
const esc = (s: string) => s.replace(/[.*+?^${}()|[\]\\/-]/g, "\\$&");
const MARK = /\[hidden:[^\]\n]*\]?/g;
const LINE = /^([+\- >|]*(?:\d+[:\-\s]\s*)?(?:export\s+|set\s+|declare -x )?)([A-Za-z_][\w.-]*)(\s*=\s*|:\s+)(["'`]?)(?!\[hidden:)(\S.*?)(\4)(,?)(\r?)$/;
/** One line of a secret file, seen without the file around it (a search hit, a git diff): the value is hidden whatever it is. */
function hideLine(v: Vault, line: string): string {
  const m = LINE.exec(line);
  if (m) return m[1] + m[2] + m[3] + m[4] + tokenFor(v, m[2], m[5]) + m[6] + m[7] + m[8];
  return line;
}
function hideKeys(v: Vault, text: string): string {
  if (!text.includes("PRIVATE KEY-----")) return text;
  return text.replace(/(-----BEGIN [A-Z ]*PRIVATE KEY-----)((?:\\[nr]|[\s"'+,|>]|\d+ {2}|(?:Proc-Type|DEK-Info):[^\n]*|\[hidden:[^\]\n]*\]|[A-Za-z0-9+/=]+)+)/g, (all, head, body) => (/[A-Za-z0-9+/=]{40,}/.test(body) ? head + body.replace(/\\[nr]|\[hidden:[^\]\n]*\]|[A-Za-z0-9+/=]{16,}/g, (x: string) => (/^[\\[]/.test(x) ? x : tokenFor(v, "PRIVATE_KEY", x))) : all));
}
/** A value that was cut in two at the end or the start of a shown piece: hide the half as well. */
function hideEdges(v: Vault, text: string): string {
  if (!v.bare.size) return text;
  const least = (x: string) => (x.includes("://") ? Math.max(12, x.indexOf("/", x.indexOf("://") + 3) + 4) : Math.max(5, Math.ceil(x.length / 4)));
  const tail = (s: string) => { for (const [x, t] of v.bare) for (let k = Math.min(x.length - 1, s.length); k >= least(x); k--) if (s.endsWith(x.slice(0, k))) return s.slice(0, -k) + t; return s; };
  const head = (s: string) => { for (const [x, t] of v.bare) for (let k = Math.min(x.length - 1, s.length); k >= least(x); k--) if (s.startsWith(x.slice(-k))) return t + s.slice(k); return s; };
  const parts = text.split(/(\n\.\.\.\[[^\]\n]*\](?:\.\.\.)?\n?| \.\.\.\[\+[^\]\n]*\]|\n\[(?:exit code|still running|finished|stopped)[^\]\n]*\]\s*$)/);
  for (let i = 0; i < parts.length; i += 2) { if (i === 0 || /\]\.\.\.\n?$/.test(parts[i - 1])) parts[i] = head(parts[i]); parts[i] = tail(parts[i]); }
  return parts.join("");
}
function hideIn(v: Vault, text: string): string {
  if (!text) return text;
  text = hideKeys(v, text);
  if (v.dirty) { // the longest value first, so an address is hidden whole and not only its password; short ones only as whole words
    const all = [...v.bare.keys()].sort((a, b) => b.length - a.length); v.re = all.length ? new RegExp(all.map((x) => (x.length < 16 ? "(?<![A-Za-z0-9])" + esc(x) + "(?![A-Za-z0-9])" : esc(x))).join("|"), "g") : null; v.dirty = false;
  }
  if (v.re) text = text.replace(v.re, (x) => v.bare.get(x) || x);
  for (const w of v.word) if (text.includes(w.value)) text = text.replace(new RegExp(`(${esc(w.name)}["']?\\s*(?:=|:|=>)\\s*["']?|:)${esc(w.value)}(?![A-Za-z0-9])`, "g"), (all, pre, at, whole) => (pre === ":" && whole[at + all.length] !== "@" ? all : pre + w.token));
  // search hits ("path/.env:3:NAME=value") and git diffs of a secret file
  if (/\.env|\.vars/i.test(text)) {
    let inDiff = false;
    text = text.split("\n").map((l) => {
      if (/^diff --git /.test(l)) { inDiff = false; return l; }
      const f = /^(?:\+\+\+|---) (?:[ab]\/)?(\S+)/.exec(l); if (f) { if (f[1] !== "/dev/null") inDiff = secretPath(f[1]); return l; }
      if (inDiff && /^[+\- ]/.test(l)) return hideLine(v, l);
      const g = /^((?:[A-Za-z]:)?[^\s:]*(?:\.env(?:rc)?|\.vars)(?:\.\w+)*)([:-])(\d+[:-])?(?=\S)/i.exec(l); return g && secretPath(g[1]) ? g[0] + hideLine(v, l.slice(g[0].length)) : l;
    }).join("\n");
  }
  return text;
}
/** Hide every known secret value in a text that goes to the AI. */
export function hideSecrets(root: string, text: string): string { const v = vault(root); return v.off ? text : hideEdges(v, hideIn(v, text)); }
/** The last gate: every message on its way to an AI, whoever wrote it (rules, notes, an old saved chat, a summary). The chat itself is not changed. */
export function hideInMessages<T>(msgs: T): T {
  if (!Array.isArray(msgs)) return msgs;
  if (!vaults.size) vault(process.cwd());
  const vs = [...vaults.values()].filter((v) => !v.off); if (!vs.length) return msgs;
  const h = (t: string) => vs.reduce((x, v) => hideIn(v, x), t);
  return msgs.map((m: any) => {
    if (!m || typeof m !== "object") return m; let out = m;
    if (typeof m.content === "string") { const c = h(m.content); if (c !== m.content) out = { ...out, content: c }; }
    else if (Array.isArray(m.content)) out = { ...out, content: m.content.map((p: any) => typeof p?.text === "string" ? { ...p, text: h(p.text) } : p) };
    if (Array.isArray(m.tool_calls)) out = { ...out, tool_calls: m.tool_calls.map((c: any) => typeof c?.function?.arguments === "string" ? { ...c, function: { ...c.function, arguments: h(c.function.arguments) } } : c) };
    return out;
  }) as T;
}
/** The text of a file, for the AI: every value hidden in a .env or key file, the known values in any other. */
export function hideFile(root: string, abs: string, text: string): string {
  const v = vault(root); if (v.off) return text; const kind = kindOnDisk(abs); if (!kind) return hideIn(v, text);
  let out = "", at = 0; for (const r of valuesIn(kind, text, basename(abs))) { out += text.slice(at, r.from) + learn(v, r.name, text.slice(r.from, r.to), r.name === "PRIVATE_KEY" && r.to - r.from >= 24); at = r.to; }
  return out + text.slice(at);
}
/** The kind of a file, also when it is reached through a link with a harmless name. */
export function kindOnDisk(abs: string): Kind | null { const k = secretKind(abs); if (k) return k; try { const r = realpathSync(abs); return r === abs ? null : secretKind(r); } catch { return null; } }
/** The secret files a command names, also through a pattern ("cat .env*") or git ("HEAD:.env"). */
function namedIn(root: string, cmd: string): string[] {
  return cmd.split(/[\s'"`=()<>|;&,]+/).map((x) => x.replace(/[*?[\]{}]+/g, "")).filter((x) => x && secretPath(x)).map((x) => x.replace(/^~(?=[\\/])/, home())).map((x) => (isAbsolute(x) ? x : resolve(root, x)));
}
const READER = /(^|[\s;&|(/\\])(cat|tac|nl|head|tail|less|more|bat|batcat|strings|grep|egrep|fgrep|rg|sed|awk|cut|sort|uniq|diff|type|get-content|gc|select-string|git)(\.exe)?\s/i;
/** Hide the values in what a command printed. When it reads a secret file by name, every NAME=value line is hidden, whatever the value. */
export function hideOutput(root: string, cmd: string, text: string): string {
  const v = vault(root); if (v.off) return text; const files = namedIn(root, cmd); for (const f of files) if (existsSync(f)) load(v, f);
  if (files.length) {
    const reads = READER.test(cmd), lines = new Map<string, string>(); for (const [id, t] of v.pairs) { const i = id.indexOf("\0"); lines.set(id.slice(i + 1), t); }
    text = text.split("\n").map((l) => { const t = lines.get(l.trim()); if (t) return l.replace(l.trim(), () => t); const m = LINE.exec(l); return m && (reads || v.pairs.has(m[2] + "\0" + m[5])) ? hideLine(v, l) : l; }).join("\n");
  }
  return hideEdges(v, hideIn(v, text));
}
/** Why this command may not run: it would print a secret file in a form nobody can recognise, or it holds a stand-in. "" when it may. */
export function commandProblem(root: string, cmd: string): string {
  const v = vault(root); if (v.off) return "";
  const m = cmd.match(MARK);
  if (m) return `${m[0]} is only a stand-in: Syok Code hid the real value from you, and the command would use or write the stand-in instead. Use the value by its name (for example: set -a; . ./.env; set +a; then "$NAME"), or change files with edit_file, which keeps hidden values.`;
  if (namedIn(root, cmd).length && /(^|[\s;&|(/\\])(base64|base32|xxd|od|hexdump|hd|rev|certutil|format-hex)(\.exe)?(\s|$)/i.test(cmd)) return "It would print a file with secret values in another form, and those values are never sent to an AI. Read the file normally: you get the names, with the values hidden.";
  return "";
}
/** Does this text hold a stand-in (also a cut one)? */
export const hasStandIn = (text: string): boolean => text.includes("[hidden:");
/** Turn the stand-ins in a text the AI wrote back into the real values, only where the file already holds them. */
export function restoreSecrets(root: string, text: string, current: string | null): { text: string } | { problem: string } {
  if (!hasStandIn(text)) return { text }; const v = vault(root); if (v.off) return { text }; let problem = "";
  const out = text.replace(MARK, (t) => {
    const here = (v.tokens.get(t)?.variants || []).filter((x) => current?.includes(x));
    if (here.length === 1) return here[0];
    if (!here.length && current?.includes(t)) return t; // the file really has these words in it
    problem ||= here.length ? `${t} stands for a value this file holds in two different spellings. Change the lines around it with edit_file instead.` : `${t} is a stand-in for a value Syok Code hid from you, and this file does not hold that value, so nothing was written. Refer to it by its name instead (for example an environment variable), or ask the user to put the value there.`;
    return t;
  });
  return problem ? { problem } : { text: out };
}
export const HIDDEN_NOTE = "(Syok Code hid the values in this file. Use them by name. When you write a file, keep [hidden:...] as it is: the real value stays in place.)";
/** Added once per project, the first time something was hidden: what the stand-in means. */
export function firstNote(root: string, text: string): string {
  if (!hasStandIn(text) || text.includes(HIDDEN_NOTE)) return text; const v = vault(root); if (v.off || v.told || !(text.match(MARK) || []).some((t) => v.tokens.has(t))) return text; v.told = true;
  const note = "\n(Syok Code hid secret values: [hidden:NAME] stands for the value of NAME. Use it by name. When you write a file, keep [hidden:...] as it is: the real value stays in place.)";
  const m = /\n\[exit code (-?\d+|none)\]$/.exec(text); return m ? text.slice(0, m.index) + note + m[0] : text + note;
}
