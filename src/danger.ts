// Commands that cannot be undone: what /undo, a snapshot or git can never bring back (a dropped database, destroyed servers, a
// branch deleted on the server, files git ignores, the .git folder itself), and every way git lets you write a forced push.
// Used by perm.ts. It reads the command line the way the shell does, so quotes, "cd x &&", bash -c '...', git -C, here-documents
// and wrappers (env, timeout, npx, docker exec) do not hide a command, and words inside a message or a file's text do not count.
// It is a reader of text, not a wall: a script file, an alias or a name built at run time is not seen.
import { secretPath } from "./secrets.ts";

/** One plain command inside a command line. `live[i]`: the shell still turns word i into something else ($X, a pattern, {a,b}). */
interface Simple { words: string[]; live: boolean[]; stdin: string }
export interface Danger { /** What a rule must name, for example "terraform destroy". */ name: string; /** The command in plain form. */ command: string; /** What would be lost. */ what: string }

const SHELL = /^(ba|z|da|k|a)?sh$/;
const base = (w: string) => w.split(/[\\/]/).pop()!.toLowerCase().replace(/\.(exe|cmd|bat|ps1)$/, "");

/** The plain commands inside a command line, also those inside $( ), backticks, ( ), sh -c '...', eval and text piped in with <<. */
export function commandsIn(cmd: string, win = false, depth = 0): Simple[] {
  const out: Simple[] = []; if (depth > 4) return out;
  let s: Simple = { words: [], live: [], stdin: "" }, w = "", on = false, live = false, redir = false, here = false;
  const docs: Array<{ delim: string; strip: boolean; to: Simple }> = [];
  const word = () => { if (on) { if (here) s.stdin += w + "\n"; else if (!redir) { s.words.push(w); s.live.push(live); } redir = here = false; } w = ""; on = live = false; };
  const end = () => { word(); if (s.words.length) out.push(s); s = { words: [], live: [], stdin: "" }; redir = here = false; };
  const inner = (from: number): number => { // the index of the ")" that closes "$("
    let d = 1, q = ""; for (let k = from; k < cmd.length; k++) { const c = cmd[k]; if (q) { if (c === q) q = ""; else if (c === "\\" && q === '"') k++; continue; } if (c === "'" || c === '"') q = c; else if (c === "\\" && !win) k++; else if (c === "(") d++; else if (c === ")" && --d === 0) return k; }
    return cmd.length;
  };
  const dollar = (i: number): number => { // at a "$": returns the last index it used
    on = live = true;
    if (cmd[i + 1] === "(") { const e = inner(i + 2); out.push(...commandsIn(cmd.slice(i + 2, e), win, depth + 1)); w += "$()"; return e; }
    if (cmd[i + 1] === "{") { const e = cmd.indexOf("}", i); if (e > 0) { w += cmd.slice(i, e + 1); return e; } }
    w += "$"; return i;
  };
  const tick = (i: number): number => { const e = cmd.indexOf("`", i + 1); if (e < 0) return i; out.push(...commandsIn(cmd.slice(i + 1, e), win, depth + 1)); on = live = true; w += "$()"; return e; };
  for (let i = 0; i < cmd.length; i++) {
    const c = cmd[i], n = cmd[i + 1] ?? "";
    if (c === "'") { const e = cmd.indexOf("'", i + 1); on = true; if (w.endsWith("$")) w = w.slice(0, -1); w += cmd.slice(i + 1, e < 0 ? undefined : e); if (e < 0) break; i = e; continue; }
    if (c === '"') {
      on = true;
      for (i++; i < cmd.length && cmd[i] !== '"'; i++) {
        if (cmd[i] === "\\" && !win) { i++; if (cmd[i] !== "\n") w += (/["\\$`]/.test(cmd[i] ?? "") ? "" : "\\") + (cmd[i] ?? ""); }
        else if (cmd[i] === "$") i = dollar(i); else if (cmd[i] === "`" && !win) i = tick(i); else w += cmd[i];
      }
      continue;
    }
    if (c === "\\" && (!win || n === "\n" || n === "+")) { i++; if (n !== "\n") { w += n; on = true; } continue; }
    if (win && (c === "^" || c === "`")) { if (n === "\r") i += 2; else if (n === "\n") i++; continue; } // the escape signs of cmd and PowerShell
    if (c === "$") { i = dollar(i); continue; }
    if (c === "`") { i = tick(i); continue; }
    if (c === "#" && !on) { while (i + 1 < cmd.length && cmd[i + 1] !== "\n") i++; continue; }
    if (c === "\n") {
      end();
      for (const d of docs.splice(0)) for (;;) { // the text of a here-document belongs to the command that reads it
        if (i + 1 >= cmd.length) break;
        let e = cmd.indexOf("\n", i + 1); if (e < 0) e = cmd.length; const line = cmd.slice(i + 1, e).replace(/\r$/, ""); i = e;
        if ((d.strip ? line.replace(/^\t+/, "") : line) === d.delim) break;
        d.to.stdin += line + "\n";
      }
      continue;
    }
    if (/\s/.test(c)) { word(); continue; }
    if (c === "<" && n === "<") {
      word();
      if (cmd[i + 2] === "<") { here = true; i += 2; continue; }
      const m = /^<<(-?)\s*(?:'([^'\n]*)'|"([^"\n]*)"|\\?([^\s;|&<>()]+))/.exec(cmd.slice(i)); if (m) { docs.push({ delim: m[2] ?? m[3] ?? m[4], strip: !!m[1], to: s }); i += m[0].length - 1; } else i++;
      continue;
    }
    if (c === ">" || c === "<") { if (/^\d$/.test(w)) { w = ""; on = false; } word(); if (n === "(") continue; while (/[>&|]/.test(cmd[i + 1] ?? "")) i++; redir = true; continue; }
    if (c === "&" && n === ">") { word(); continue; }
    if (/[;|&()]/.test(c) || (win && /[{}]/.test(c))) { end(); continue; }
    if (/[*?[{]/.test(c)) live = true;
    w += c; on = true;
  }
  end();
  return out.flatMap((x) => unwrap(x, win, depth));
}
const WRAPPER = new Set(["env", "nohup", "time", "command", "builtin", "exec", "sudo", "doas", "nice", "ionice", "stdbuf", "setsid", "timeout", "gtimeout", "xargs", "parallel", "watch", "caffeinate", "npx", "bunx", "pnpx", "npm", "pnpm", "yarn", "bun", "bundle", "poetry", "pipenv", "uv", "uvx", "rye", "pdm", "hatch", "php", "python", "python3", "py", "ruby", "node", "dotenv", "dotenvx", "doppler", "op", "infisical", "cross-env", "env-cmd", "direnv", "docker", "docker-compose", "podman", "kubectl", "oc", "nix-shell", "nix", "mise", "asdf", "rtk"]);
/** The command behind the words that only start it, and the commands inside a shell's own argument. */
function unwrap(s: Simple, win: boolean, depth: number): Simple[] {
  let k = 0; while (k < s.words.length && (/^(\{|!|if|then|elif|else|while|until|do|time)$/.test(s.words[k]) || /^[A-Za-z_][A-Za-z0-9_]*=/.test(s.words[k]))) k++;
  if (k) s = { words: s.words.slice(k), live: s.live.slice(k), stdin: s.stdin };
  if (!s.words.length) return [];
  const from = (i: number): Simple => ({ words: s.words.slice(i), live: s.live.slice(i), stdin: s.stdin }), p = base(s.words[0]);
  if (SHELL.test(p)) { const i = s.words.findIndex((x, j) => j > 0 && /^-[a-z]*c$/.test(x)); return i > 0 ? commandsIn(s.words[i + 1] || "", win, depth + 1) : s.words.length === 1 || s.words.includes("-s") ? commandsIn(s.stdin, win, depth + 1) : [s]; }
  if (p === "eval" || p === "iex" || p === "invoke-expression") return commandsIn(s.words.slice(1).join(" "), win, depth + 1);
  if (p === "cmd" || p === "powershell" || p === "pwsh") { const i = s.words.findIndex((x, j) => j > 0 && /^(\/[ck]|-c|-command)$/i.test(x)); return i > 0 ? commandsIn(s.words.slice(i + 1).join(" "), win, depth + 1) : [s]; }
  if (p === "ssh") { const i = s.words.findIndex((x, j) => j > 0 && !x.startsWith("-") && !/^-[bcDEeFIiJLlmOopQRSWw]$/.test(s.words[j - 1])); return i > 0 && s.words[i + 1] ? commandsIn(s.words.slice(i + 1).join(" "), win, depth + 1) : [s]; }
  if (WRAPPER.has(p) && !judge(s, "")) { const i = s.words.findIndex((x, j) => j > 0 && (KNOWN.has(base(x)) || SHELL.test(base(x)))); if (i > 0) return unwrap(from(i), win, depth + 1); }
  return [s];
}

/** git's own options before the sub-command ("git -C dir -c a=b push"): the sub-command, its words, and the -c settings. */
function gitCall(s: Simple): { sub: string; a: string[]; live: boolean[]; conf: string[] } | null {
  if (base(s.words[0]) !== "git") return null;
  const conf: string[] = []; let i = 1;
  while (i < s.words.length && s.words[i].startsWith("-")) { const o = s.words[i]; if (o === "-c") conf.push(s.words[i + 1] || ""); i += /^(-C|-c|--git-dir|--work-tree|--namespace|--exec-path|--config-env|--super-prefix)$/.test(o) ? 2 : 1; }
  return { sub: (s.words[i] || "").toLowerCase(), a: s.words.slice(i + 1), live: s.live.slice(i + 1), conf };
}
const letter = (a: string[], l: string) => a.some((x) => new RegExp("^-[a-np-zA-Z0-9]*" + l).test(x)); // "-uf" holds f; "-ofoo" is a value
const FORCE_CONF = /^remote\..*\.(push=\+|mirror=(true|1|yes|on)$)/i;
/** True when this command line pushes with force, in any of the ways git allows (--force, -uf, +main, --mirror, a setting). */
export function forcedPush(cmd: string, win = process.platform === "win32"): boolean {
  if (!/push|send-pack/i.test(cmd) || !/git/i.test(cmd)) return false;
  return commandsIn(cmd, win).some((s) => {
    const g = gitCall(s); if (!g) return false;
    if (g.sub === "config") return g.a.some((x, i) => /^remote\..*\.push$/i.test(x) && /^\+/.test(g.a[i + 1] || ""));
    if (g.sub !== "push" && g.sub !== "send-pack") return false;
    const opts = g.a.filter((x) => x.startsWith("-"));
    if (opts.some((x) => /^--(force(?!-if-includes)|mi)/.test(x)) || letter(opts, "f") || g.conf.some((x) => FORCE_CONF.test(x))) return true;
    return g.a.some((x, i) => !x.startsWith("-") && (/^\+/.test(x) || (g.live[i] && (/[{,]\+/.test(x) || /(^|[\s='"(])\+[\w/*{:]/.test(cmd)))));
  });
}

const SQL = /\bdrop\s+(database|schema|table|keyspace|collection)\b|\btruncate\s+(table\s+)?["`\w]|\bdelete\s+from\s+["'`\w.\[\]]+\s*(;|$|["'])/im;
const MONGO = /\.dropDatabase\s*\(|\.drop\s*\(|\.deleteMany\s*\(\s*(\{\s*\})?\s*\)/;
const SQL_PROGS = new Set(["psql", "mysql", "mariadb", "sqlite3", "sqlite", "sqlcmd", "duckdb", "cockroach", "clickhouse-client", "clickhouse", "cqlsh", "bq", "snowsql", "pgcli", "mycli", "wrangler", "turso", "usql"]);
const HAS = (a: string[], ...w: string[]) => w.every((x) => a.includes(x));
const DB = "a database's contents", INFRA = "servers and their data", REMOTE = "something kept online";
// program -> words that must all be there -> what is lost
const LIST: Array<[string[], string[], string]> = [
  [["terraform", "tofu", "terragrunt"], ["destroy"], INFRA], [["terragrunt"], ["run-all", "destroy"], INFRA], [["pulumi"], ["destroy"], INFRA], [["pulumi"], ["stack", "rm"], INFRA], [["cdk"], ["destroy"], INFRA], [["serverless", "sls"], ["remove"], INFRA],
  [["kubectl", "oc"], ["delete"], INFRA], [["helm"], ["uninstall"], INFRA], [["helm"], ["delete"], INFRA],
  [["docker", "podman"], ["volume", "rm"], DB], [["docker", "podman"], ["volume", "prune"], DB], [["docker", "podman"], ["system", "prune", "--volumes"], DB],
  [["prisma"], ["migrate", "reset"], DB], [["prisma"], ["db", "push", "--force-reset"], DB], [["prisma"], ["db", "push", "--accept-data-loss"], DB], [["supabase"], ["db", "reset"], DB], [["diesel"], ["database", "reset"], DB],
  [["rails", "rake"], ["db:drop"], DB], [["rails", "rake"], ["db:reset"], DB], [["rails", "rake"], ["db:drop:all"], DB], [["rails", "rake"], ["db:migrate:reset"], DB], [["artisan"], ["migrate:fresh"], DB], [["artisan"], ["migrate:reset"], DB], [["artisan"], ["migrate:refresh"], DB], [["artisan"], ["db:wipe"], DB],
  [["manage.py", "django-admin"], ["flush"], DB], [["sequelize", "sequelize-cli"], ["db:drop"], DB], [["typeorm"], ["schema:drop"], DB], [["mix"], ["ecto.drop"], DB], [["mix"], ["ecto.reset"], DB], [["mysqladmin"], ["drop"], DB],
  [["wrangler"], ["d1", "delete"], DB], [["wrangler"], ["r2", "bucket", "delete"], REMOTE], [["wrangler"], ["r2", "object", "delete"], REMOTE], [["wrangler"], ["kv", "delete"], REMOTE], [["wrangler"], ["delete"], REMOTE],
  [["gsutil"], ["rm"], REMOTE], [["gcloud"], ["delete"], INFRA], [["gcloud"], ["storage", "rm"], REMOTE], [["az"], ["delete"], INFRA], [["aws"], ["s3", "rm"], REMOTE], [["aws"], ["s3", "rb"], REMOTE],
  [["gh"], ["repo", "delete"], REMOTE], [["gh"], ["release", "delete"], REMOTE], [["gh"], ["repo", "sync", "--force"], REMOTE], [["fly", "flyctl"], ["destroy"], INFRA], [["heroku"], ["apps:destroy"], INFRA], [["heroku"], ["pg:reset"], DB], [["vercel"], ["remove"], REMOTE], [["vercel"], ["rm"], REMOTE], [["netlify"], ["sites:delete"], REMOTE], [["npm", "pnpm", "yarn"], ["unpublish"], REMOTE],
];
const REMOVERS = new Set(["rm", "unlink", "shred", "srm", "del", "erase", "rd", "rmdir", "remove-item", "ri"]);
const KNOWN = new Set(["git", "dropdb", "find", "redis-cli", "valkey-cli", "mongosh", "mongo", "docker", "docker-compose", "podman", ...SQL_PROGS, ...REMOVERS, ...LIST.flatMap((x) => x[0]).filter((x) => !["npm", "pnpm", "yarn"].includes(x))]);

/** What this one command would destroy for good, or null. `line`: the whole command line (for text piped into a database program). */
function judge(s: Simple, line: string): Danger | null {
  const p = base(s.words[0]), a = s.words.slice(1), low = a.map((x) => x.toLowerCase());
  const hit = (name: string, what: string, words = s.words.slice(1)): Danger => ({ name, what, command: [p, ...words].join(" ") });
  const g = gitCall(s);
  if (g) {
    const o = g.a.filter((x) => x.startsWith("-")), rest = g.a.filter((x) => !x.startsWith("-")), first = rest[0] || "", gh = (name: string, what: string) => hit(name, what, [g.sub, ...g.a]);
    if (g.sub === "push" && (letter(o, "d") || o.some((x) => /^--(de|pru)/.test(x)) || rest.some((x) => /^:./.test(x)))) return gh("git push", "a branch or tag on the server");
    if (g.sub === "clean" && !letter(o, "n") && !o.some((x) => /^--dr/.test(x)) && (letter(o, "x") || letter(o, "X"))) return gh("git clean", "files git ignores (local settings, keys, local databases)");
    if (g.sub === "stash" && (first === "drop" || first === "clear")) return gh("git stash " + first, "work put aside with git stash");
    if (g.sub === "reflog" && (first === "expire" || first === "delete")) return gh("git reflog " + first, "git's own record for getting commits back");
    if ((g.sub === "gc" && o.some((x) => /^--prune=(now|all)/.test(x))) || (g.sub === "prune" && !letter(o, "n") && !o.includes("--dry-run"))) return gh("git " + g.sub, "commits that nothing points to any more");
    if (g.sub === "filter-branch" || g.sub === "filter-repo") return gh("git " + g.sub, "the project's history as it is now");
    return null;
  }
  if (p === "dropdb") return hit("dropdb", DB);
  if (SQL_PROGS.has(p) && (SQL.test(a.join("\n")) || SQL.test(s.stdin) || (/\|/.test(line) && SQL.test(line)))) return hit(p, DB);
  if ((p === "mongosh" || p === "mongo") && (MONGO.test(a.join("\n")) || MONGO.test(s.stdin) || (/\|/.test(line) && MONGO.test(line)))) return hit(p, DB);
  if ((p === "redis-cli" || p === "valkey-cli") && low.some((x) => x === "flushall" || x === "flushdb")) return hit(p, DB);
  if (((p === "docker" || p === "podman") && low[0] === "compose" && low.includes("down")) || (p === "docker-compose" && low.includes("down"))) { if (low.some((x) => x === "--volumes" || /^-[a-z]*v/.test(x))) return hit(p === "docker-compose" ? "docker-compose down" : p + " compose down", DB); return null; }
  if (["terraform", "tofu", "terragrunt"].includes(p) && low.includes("apply") && low.some((x) => /^--?destroy(=true)?$/.test(x))) return hit(p + " apply", INFRA, ["apply", ...a.filter((x) => x !== "apply")]);
  if (p === "gh" && low[0] === "api" && low.some((x, i) => x === "-xdelete" || x === "--method=delete" || (/^(-x|--method)$/.test(x) && low[i + 1] === "delete"))) return hit("gh api", REMOTE);
  if (p === "aws") { const v = low.find((x) => /^(delete|terminate|purge)-/.test(x)), svc = low.find((x) => !x.startsWith("-")); if (v) return hit(`aws ${svc} ${v}`, INFRA, [svc!, v, ...a.filter((x) => x.toLowerCase() !== v && x.toLowerCase() !== svc)]); }
  for (const [progs, need, what] of LIST) if (progs.includes(p) && HAS(low, ...need)) return hit(`${p} ${need.join(" ")}`, what, [...need, ...a.filter((x) => !need.includes(x.toLowerCase()))]);
  if (REMOVERS.has(p)) {
    const deep = low.some((x) => /^-[a-z]*r/.test(x) || x === "--recursive" || x === "/s"), t = a.filter((x) => !/^-/.test(x) && !/^\/[a-z]$/i.test(x)).map((x) => x.replace(/\\/g, "/"));
    if (t.some((x) => /(^|\/)\.git(\/(\*|objects|refs|logs).*|\/)?$/.test(x))) return hit(p, "the project's whole git history");
    if (t.some((x) => secretPath(x))) return hit(p, "a settings or key file that is not kept in git");
    if (deep && t.some((x) => /^(\.\/?|(\.\/)?\*|\$PWD\/?\*?|\$\{PWD\}\/?\*?)$/.test(x))) return hit(p, "the whole project, with the files git ignores");
    if (deep && t.some((x) => /^(\.\.(\/|$)|~|\$HOME|\$\{HOME\}|\$env:)/i.test(x))) return hit(p, "files outside the project");
  }
  if (p === "find" && low.includes("-delete") && !low.some((x) => /^-(i?name|i?path|i?regex|type|newer|mtime|mmin|size|empty|atime|user|wholename)/.test(x)) && (!low[0] || low[0].startsWith("-") || /^\.{1,2}\/?$/.test(low[0]))) return hit(p, "the whole project, with its git history");
  return null;
}
/** Every command in this line that destroys something for good; empty when there is none. */
export function irreversible(cmd: string, platform: string = process.platform): Danger[] {
  const seen = new Set<string>(), out: Danger[] = [];
  for (const s of commandsIn(cmd, platform === "win32")) { const d = judge(s, cmd); if (d && !seen.has(d.command)) { seen.add(d.command); out.push(d); } }
  return out;
}
/** The same question for text typed into a program that is already open (a database prompt in a terminal). */
export function irreversibleText(text: string): string { return SQL.test(text) || MONGO.test(text) || /\bflush(all|db)\b/i.test(text) ? DB : ""; }
