// .syokignore: paths the AI must not read, search, list or edit with its file tools. gitignore-style, no dependencies.
// A project file (<project>/.syokignore) and an optional global file (~/.syok/ignore) are read; the project file is read last,
// so its lines win (as in git, the last matching line decides). Nothing in .syok/settings.json can switch this off.
import { existsSync, readFileSync, statSync, realpathSync } from "node:fs";
import { homedir } from "node:os";
import { join, resolve, relative, sep, isAbsolute } from "node:path";

export const IGNORE_FILE = ".syokignore";
/** The home folder, read from the environment at the time of the call (HOME or USERPROFILE), so it can be pointed elsewhere. */
const userHome = () => process.env.HOME || process.env.USERPROFILE || homedir();
export const globalIgnorePath = (home = userHome()) => join(home, ".syok", "ignore");

interface Rule { re: RegExp; negate: boolean; dirOnly: boolean; anchored: boolean; source: string }

/** One gitignore pattern body (no leading "!", no trailing "/") as a regular expression over a "/"-separated path. */
function patternRe(p: string, anchored: boolean, flags: string): RegExp {
  let r = "";
  for (let i = 0; i < p.length; i++) {
    const ch = p[i];
    if (ch === "*") {
      if (p[i + 1] === "*") {
        const before = i === 0 || p[i - 1] === "/", after = p[i + 2] === "/" || i + 2 >= p.length;
        if (before && after) {
          if (p[i + 2] === "/") { r += "(?:.*/)?"; i += 2; } // "**/": any number of folders, also none
          else { r += ".*"; i += 1; }                         // trailing "/**": everything inside
        } else { r += "[^/]*"; i += 1; }                      // "a**b" works like one star
      } else r += "[^/]*";
    } else if (ch === "?") r += "[^/]";
    else if (ch === "[") {
      const end = p.indexOf("]", i + 2);
      if (end < 0) r += "\\[";
      else { let body = p.slice(i + 1, end); if (body[0] === "!") body = "^" + body.slice(1); r += "[" + body.replace(/\\/g, "\\\\") + "]"; i = end; }
    } else if (ch === "\\" && i + 1 < p.length) { i++; r += p[i].replace(/[.+^${}()|[\]\\*?]/g, "\\$&"); }
    else r += ch.replace(/[.+^${}()|[\]\\]/g, "\\$&");
  }
  return new RegExp("^" + r + "$", flags);
}

/** Turn the text of an ignore file into rules. Blank lines and lines starting with # are skipped. */
export function parseIgnore(text: string, source = IGNORE_FILE, ignoreCase = false): Rule[] {
  const rules: Rule[] = [];
  for (let line of text.replace(/^\uFEFF/, "").split(/\r?\n/)) {
    line = line.replace(/(?<!\\)\s+$/, "").replace(/\\(\s)$/, "$1"); // trailing spaces go, unless escaped with a backslash
    if (!line || line[0] === "#") continue;
    let negate = false;
    if (line[0] === "!") { negate = true; line = line.slice(1); } else if (line.startsWith("\\!") || line.startsWith("\\#")) line = line.slice(1);
    let dirOnly = false;
    if (line.endsWith("/")) { dirOnly = true; line = line.replace(/\/+$/, ""); }
    if (!line) continue;
    const anchored = line.includes("/"); // a slash at the start or in the middle ties the pattern to the project root
    if (line[0] === "/") line = line.slice(1);
    if (!line) continue;
    rules.push({ re: patternRe(line, anchored, ignoreCase ? "i" : ""), negate, dirOnly, anchored, source });
  }
  return rules;
}

export interface Ignore {
  /** Is this path (relative to the project, or absolute) off limits? Folders matched by a rule hide everything inside them. */
  isIgnored(path: string, isDir?: boolean): boolean;
  /** The file the deciding rule came from (".syokignore" or the global file), or null when the path is allowed. */
  why(path: string, isDir?: boolean): string | null;
  /** True when no rules are loaded at all. */
  empty: boolean;
  root: string;
}

let current: Ignore | null = null;
function readIf(p: string): string | null { try { return existsSync(p) && statSync(p).isFile() ? readFileSync(p, "utf8") : null; } catch { return null; } }

/** Read the global file (~/.syok/ignore) and the project's .syokignore. A missing or unreadable file means no rules from it. */
export function loadIgnore(cwd: string, home: string = userHome(), ignoreCase: boolean = process.platform === "win32" || process.platform === "darwin"): Ignore {
  const root = resolve(cwd);
  const rules: Rule[] = [];
  const g = readIf(globalIgnorePath(home)); if (g !== null) rules.push(...parseIgnore(g, "~/.syok/ignore", ignoreCase));
  const p = readIf(join(root, IGNORE_FILE)); if (p !== null) rules.push(...parseIgnore(p, IGNORE_FILE, ignoreCase));
  const decide = (parts: string[], dir: boolean): Rule | null => { // the last rule that matches decides (a "!" rule re-includes)
    const full = parts.join("/"), name = parts[parts.length - 1];
    let hit: Rule | null = null;
    for (const r of rules) { if (r.dirOnly && !dir) continue; if (r.re.test(r.anchored ? full : name)) hit = r; }
    return hit && !hit.negate ? hit : null;
  };
  const why = (path: string, isDir?: boolean): string | null => {
    if (!rules.length) return null;
    const abs = resolve(root, path || ".");
    const rel = relative(root, abs);
    if (!rel || rel.startsWith("..") || isAbsolute(rel)) return null; // outside the project: the tools refuse those paths themselves
    const parts = rel.split(sep);
    let dir = isDir; if (dir === undefined) { try { dir = statSync(abs).isDirectory(); } catch { dir = false; } }
    for (let i = 1; i <= parts.length; i++) { // every folder on the way first: a hidden folder hides all it holds
      const hit = decide(parts.slice(0, i), i < parts.length ? true : !!dir);
      if (hit) return hit.source;
    }
    return null;
  };
  return (current = { isIgnored: (path, isDir) => why(path, isDir) !== null, why, empty: rules.length === 0, root });
}

/** The rules of the most recent loadIgnore(cwd) call. Prefer the object that loadIgnore returns when the project is known. */
export function isIgnored(path: string, isDir?: boolean): boolean { return current ? current.isIgnored(path, isDir) : false; }

/** The same check for a real path on disk: also looks where a link inside the project really points. */
export function ignoredOnDisk(ig: Ignore, abs: string): string | null {
  const direct = ig.why(abs); if (direct) return direct;
  try { const real = relative(realpathSync(ig.root), realpathSync(abs)); if (!real.startsWith("..") && !isAbsolute(real)) return ig.why(join(ig.root, real)); } catch {}
  return null;
}

/** Commands that only read or copy the files named after them. Only these are checked (see commandTouchesIgnored). */
const READERS = new Set(["cat", "tac", "nl", "head", "tail", "less", "more", "bat", "batcat", "strings", "xxd", "od", "hexdump", "base64", "cp", "grep", "egrep", "fgrep", "rg", "ag", "sed", "awk", "sort", "uniq", "wc", "diff", "cmp", "file", "tee"]);
/**
 * Best effort, not a safety wall: when a command line starts a simple reader (cat, head, grep, cp ...) and one of its
 * words is the path of an ignored file, return that path. Pipes, `;`, `&&` and `||` split the line into parts and each part
 * is checked. It does NOT see through variables, `$(...)`, globs, `xargs`, scripts, `python -c`, `git show` and the like.
 */
export function commandTouchesIgnored(ig: Ignore, cmd: string, cwd: string = ig.root): string | null {
  if (ig.empty) return null;
  for (const part of String(cmd).split(/\n|;|&&|\|\||\||&/)) {
    const words = (part.match(/"[^"]*"|'[^']*'|\S+/g) || []).map((w) => w.replace(/^["']|["']$/g, ""));
    while (words.length && /^[A-Za-z_][A-Za-z0-9_]*=/.test(words[0])) words.shift(); // VAR=value cat file
    const prog = (words[0] || "").split("/").pop()!.toLowerCase();
    if (!READERS.has(prog)) continue;
    for (const w of words.slice(1)) {
      if (w.startsWith("-") || !w) continue;
      const abs = resolve(cwd, w.replace(/^<+/, ""));
      const hit = ignoredOnDisk(ig, abs);
      if (hit) return relative(ig.root, abs).split(sep).join("/") || w;
    }
  }
  return null;
}
