// Reads a command line the way the shell does, to answer one question: is it really only the plain commands it looks like?
// Used by the permission check (perm.ts). Pure and strict: anything it does not fully understand counts as "not plain", so the user is asked.

/** Split a command line into its plain commands ("a && b | c" gives a, b, c), or null when it can do more than its first words say:
 *  a single & (a second command), $( ) or `...` (a command inside a command), a redirect that writes a file, grouping, or odd quoting. */
export function plainParts(cmd: string, windows = false): string[] | null {
  const parts: string[] = []; let cur = "", q = "";
  const push = () => { if (cur.trim()) parts.push(cur.trim()); cur = ""; };
  for (let i = 0; i < cmd.length; i++) {
    const c = cmd[i], n = cmd[i + 1] ?? "", prev = cmd[i - 1] ?? "";
    if (c === "`") { if (q !== "'" || windows) return null; cur += c; continue; }
    if (c === "$" && (n === "(" || (n === "{" && /^\$\{[^}]*[({`]/.test(cmd.slice(i))))) { if (q !== "'" || windows) return null; cur += c; continue; }
    // Windows: PowerShell and the Command Prompt quote in different ways, so the characters below count inside quotes too.
    if (windows && /[&(){}<>]/.test(c)) {
      if (c === "&" && n === "&" && !q) { push(); i++; continue; }
      return null;
    }
    if (windows && q && /[|;]/.test(c)) return null;
    if (q) {
      if (c === "\n") return null; // a quote that runs over a line end: too easy to misread
      if (c === "\\" && q === '"' && !windows) { cur += c + n; i++; continue; }
      if (c === q) q = "";
      cur += c; continue;
    }
    if (c === "\\" && !windows) { if (!n || n === "\n") return null; cur += c + n; i++; continue; }
    if (c === "$" && (n === "'" || n === '"')) return null; // $'...' has its own quoting rules
    if (c === "'" || c === '"') { q = c; cur += c; continue; }
    if (c === "#" && (!cur || /\s/.test(prev))) return null; // a comment: the quotes in it do not count for the shell
    if (c === "\n" || c === ";") { push(); continue; }
    if (c === "|") { if (n === "&") return null; if (n === "|") i++; push(); continue; }
    if (c === "&") { if (n === "&") { push(); i++; continue; } const m = /^&>\s*\/dev\/null(?=[\s;|&]|$)/.exec(cmd.slice(i)); if (!m) return null; cur += " "; i += m[0].length - 1; continue; }
    if (c === ">") {
      const m = /^>(?:&[12](?=[\s;|&]|$)|>?\s*\/dev\/null(?=[\s;|&]|$))/.exec(cmd.slice(i));
      if (!m) return null; // writes a file
      cur = cur.replace(/(^|\s)\d$/, "$1") + " "; i += m[0].length - 1; continue; // "2>&1": the 2 is not a word of the command
    }
    if (c === "<" && /[<>(&]/.test(n)) return null;
    if (c === "(" || c === ")") return null;
    cur += c;
  }
  if (q) return null;
  push();
  return parts;
}

/** One word of a command. `live`: the shell still turns it into something else (a pattern, a $variable, {a,b}), so its final text is not known. */
export interface Word { text: string; live: boolean }
/** The words of one plain command, without their quotes and backslashes ("fi\nd" and 'find' both read find). */
export function wordsOf(part: string): Word[] {
  const out: Word[] = []; let cur = "", on = false, q = "", live = false;
  for (let i = 0; i < part.length; i++) {
    const c = part[i];
    if (c === "$" && q !== "'") live = true;
    if (q) { if (c === q) q = ""; else if (c === "\\" && q === '"') { cur += part[++i] ?? ""; } else cur += c; continue; }
    if (c === "'" || c === '"') { q = c; on = true; continue; }
    if (c === "\\") { cur += part[++i] ?? ""; on = true; continue; }
    if (/\s/.test(c)) { if (on) out.push({ text: cur, live }); cur = ""; on = live = false; continue; }
    if (/[*?[{]/.test(c)) live = true;
    cur += c; on = true;
  }
  if (on) out.push({ text: cur, live });
  return out;
}

const BRANCH_READS = /^(-a|-r|-v|-vv|-l|-i|--all|--remotes|--list|--verbose|--show-current|--ignore-case|--no-color|--no-column|--(contains|no-contains|merged|no-merged|points-at|sort|format|color|column|abbrev)(=.*)?)$/;
const BRANCH_LISTS = /^(-l|--list|--contains|--no-contains|--merged|--no-merged|--points-at|--sort|--format)(=|$)/;
/** Programs that only read can still change things, or start another program, with some of their options. True when this command uses one,
 *  or when a word could still turn into one ("rg x *" in a folder that holds a file named "--pre=run.sh"). */
export function writesByOption(words: Word[]): boolean {
  const p = words[0]?.text, a = words.slice(1);
  if (!["find", "rg", "git"].includes(p)) return false;
  if (a.some((w) => w.live && /^[-$*?[{]/.test(w.text))) return true;
  const t = a.map((w) => w.text);
  if (p === "find") return t.some((w) => /^-(exec|execdir|ok|okdir|delete|fprint|fprint0|fprintf|fls)$/.test(w));
  if (p === "rg") return t.some((w) => /^--(pre|hostname-bin)(=|$)/.test(w));
  const [sub, ...rest] = t;
  if (sub !== "branch") return rest.some((w) => /^--(o|ou|out|outp|outpu|output)(=|$)/.test(w) || w === "--ext-diff"); // git takes shortened options too
  if (rest.some((w) => w.startsWith("-") && !BRANCH_READS.test(w))) return true;
  return rest.some((w) => !w.startsWith("-")) && !rest.some((w) => BRANCH_LISTS.test(w)); // "git branch name" makes a branch
}
