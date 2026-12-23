// Memory sync: "syok memory sync" copies the notes in ~/.syok/memory to and from a private git repository you choose
// ("memorySyncRepo" in ~/.syok/settings.json), so a second computer has the same notes.
//
// How it stays safe:
//  - only me.md and projects/<name>.md are ever read or written; nothing else in the memory folder, and nothing outside it;
//  - links (symbolic links) are never followed, locally or in the repository;
//  - a repository that is public (when that can be detected) is refused, because notes are private;
//  - a file that has anything key-like in it is neither sent nor accepted: it is skipped with a warning;
//  - plain git only, with its prompts and unusual transports switched off.
// Merging is by file: the newer file wins, and the older version is kept next to it as "<name>.conflict-<time>.md" in the
// memory folder (never sent to the repository). A working copy of the repository lives beside the memory folder
// (~/.syok/memory.sync): it is only a mirror and is rebuilt from the repository on every run.
import { spawnSync } from "node:child_process";
import { chmodSync, existsSync, lstatSync, mkdirSync, readFileSync, readdirSync, renameSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { looksSecret } from "./memory.ts";

export interface GitResult { code: number; out: string }
export interface SyncDeps {
  /** Runs git with these arguments in this folder. */
  git?: (args: string[], cwd?: string) => GitResult;
  /** true = public, false = private, null = cannot tell. */
  isPublic?: (repo: string) => Promise<boolean | null>;
  now?: () => number;
}
export interface SyncResult { ok: boolean; message: string; pushed: string[]; pulled: string[]; conflicts: string[]; skipped: Array<{ file: string; why: string }>; warnings: string[] }

const REL = /^(me\.md|projects\/[a-z0-9][a-z0-9-]*\.md)$/;
export const syncSettingsPath = (home = homedir()) => join(home, ".syok", "settings.json");
export const syncWorkDir = (memDir: string) => memDir.replace(/[\\/]+$/, "") + ".sync";

/** The repository named in ~/.syok/settings.json, or "". */
export function readSyncRepo(file = syncSettingsPath()): string {
  try { const v = JSON.parse(readFileSync(file, "utf8")).memorySyncRepo; return typeof v === "string" ? v.trim() : ""; } catch { return ""; }
}
/** Why a repository address is refused, or "". */
export function repoProblem(repo: string): string {
  if (!repo) return "";
  if (repo.startsWith("-")) return "it starts with a dash, which git would read as an option";
  if (/[\s\0]/.test(repo)) return "it contains spaces or line breaks";
  if (/^[a-z][a-z0-9+.-]*::/i.test(repo)) return "this kind of address runs a helper program, and Syok does not allow it";
  if (/^(ext|fd):/i.test(repo)) return "this kind of address is not allowed";
  return "";
}
/** GitHub owner/name from an address, or null for any other host or a local path. */
export function githubRepoOf(repo: string): { owner: string; name: string } | null {
  const m = /^(?:https?:\/\/(?:[^@/]+@)?github\.com\/|git@github\.com:|ssh:\/\/git@github\.com\/)([^/\s]+)\/([^/\s]+?)(?:\.git)?\/?$/i.exec(repo);
  return m ? { owner: m[1], name: m[2] } : null;
}
export async function defaultIsPublic(repo: string, env: Record<string, string | undefined> = process.env): Promise<boolean | null> {
  const g = githubRepoOf(repo); if (!g) return null;
  try {
    const r = await fetch(`${(env.SYOK_GITHUB_API || "https://api.github.com").replace(/\/$/, "")}/repos/${g.owner}/${g.name}`, { headers: { accept: "application/vnd.github+json", "user-agent": "syok-code" }, signal: AbortSignal.timeout(8000) });
    if (r.status === 200) return (await r.json() as any).private === true ? false : true;
    if (r.status === 404) return false; // not visible without a login: private (or missing)
    return null;
  } catch { return null; }
}
function realGit(args: string[], cwd?: string): GitResult {
  const r = spawnSync("git", ["-c", "protocol.ext.allow=never", "-c", "commit.gpgsign=false", ...args], { cwd, encoding: "utf8", env: { ...process.env, GIT_TERMINAL_PROMPT: "0", GIT_ALLOW_PROTOCOL: "file:https:ssh:git", GIT_ASKPASS: "echo", LC_ALL: "C" }, timeout: 120000 });
  return { code: r.status ?? 1, out: ((r.stdout || "") + (r.stderr || "")).trim() };
}

const isFile = (p: string) => { try { const s = lstatSync(p); return s.isFile() && !s.isSymbolicLink(); } catch { return false; } };
const isRealDir = (p: string) => { try { const s = lstatSync(p); return s.isDirectory() && !s.isSymbolicLink(); } catch { return false; } };
/** The note files under a folder (me.md and projects/*.md), as relative paths with a slash. Links are skipped. */
export function noteFiles(dir: string): string[] {
  const out: string[] = []; if (!isRealDir(dir)) return out;
  if (isFile(join(dir, "me.md"))) out.push("me.md");
  const pd = join(dir, "projects");
  if (isRealDir(pd)) for (const f of readdirSync(pd).sort()) { const rel = "projects/" + f; if (REL.test(rel) && isFile(join(pd, f))) out.push(rel); }
  return out;
}
/** The first key-like thing in a file's text, or "". */
export function secretIn(text: string): string {
  if (looksSecret(text)) return "it looks like it contains a key, a password or a token";
  for (const line of text.split(/\r?\n/)) if (looksSecret(line)) return "it looks like it contains a key, a password or a token";
  return "";
}
function writeAtomic(file: string, text: string, when?: number) {
  mkdirSync(dirname(file), { recursive: true, mode: 0o700 }); const tmp = file + `.${process.pid}.tmp`;
  writeFileSync(tmp, text, { mode: 0o600 }); try { chmodSync(tmp, 0o600); } catch {} renameSync(tmp, file);
  if (when) { try { utimesSync(file, when / 1000, when / 1000); } catch {} }
}
const stamp = (ms: number) => new Date(ms).toISOString().replace(/\D/g, "").slice(0, 14);

export async function memorySync(memDir: string, repo: string, deps: SyncDeps = {}): Promise<SyncResult> {
  const res: SyncResult = { ok: false, message: "", pushed: [], pulled: [], conflicts: [], skipped: [], warnings: [] };
  const fail = (m: string) => { res.message = m; return res; };
  const git = deps.git || realGit, now = deps.now || Date.now;
  if (!repo) return fail("No sync repository is set. Make a PRIVATE git repository, then put its address in ~/.syok/settings.json:\n  { \"memorySyncRepo\": \"git@example.com:you/syok-notes.git\" }\nand run: syok memory sync");
  const bad = repoProblem(repo); if (bad) return fail(`The memorySyncRepo address is refused: ${bad}.`);
  const pub = await (deps.isPublic || defaultIsPublic)(repo);
  if (pub === true) return fail("Refused: that repository is PUBLIC, and your notes are private. Make it private (or use another one), then run this again. Nothing was sent.");
  if (pub === null) res.warnings.push("Syok could not check whether that repository is private. Make sure it is: your notes would be readable by anyone otherwise.");
  const work = syncWorkDir(memDir);
  if (work === memDir || work.startsWith(memDir.replace(/[\\/]+$/, "") + "/")) return fail("Internal error: the working copy must be outside the memory folder.");

  for (let attempt = 0; attempt < 2; attempt++) {
    // 1. A fresh mirror of the repository.
    if (!existsSync(join(work, ".git"))) { rmSync(work, { recursive: true, force: true }); mkdirSync(dirname(work), { recursive: true }); const c = git(["clone", "--quiet", "--", repo, work]); if (c.code) return fail("Could not reach the repository: " + c.out.split("\n").slice(-2).join(" ").slice(0, 300)); }
    else { git(["remote", "set-url", "origin", repo], work); const f = git(["fetch", "--quiet", "origin"], work); if (f.code) return fail("Could not reach the repository: " + f.out.split("\n").slice(-2).join(" ").slice(0, 300)); }
    const sym = git(["symbolic-ref", "--short", "HEAD"], work); const branch = sym.code ? "main" : sym.out.trim() || "main";
    const hasRemote = git(["rev-parse", "--verify", "--quiet", "refs/remotes/origin/" + branch], work).code === 0;
    if (hasRemote) git(["checkout", "--quiet", "-B", branch, "origin/" + branch], work);
    git(["config", "user.name", "Syok Code"], work); git(["config", "user.email", "syok-code@localhost"], work);

    // 2. Merge file by file.
    const local = noteFiles(memDir), remote = noteFiles(work), union = [...new Set([...local, ...remote])].sort();
    res.pushed = []; res.pulled = []; res.conflicts = []; res.skipped = []; let changedRemote = false;
    for (const rel of union) {
      const lp = join(memDir, rel), rp = join(work, rel); const hasL = local.includes(rel), hasR = remote.includes(rel);
      const lt = hasL ? readFileSync(lp, "utf8") : "", rt = hasR ? readFileSync(rp, "utf8") : "";
      const ls = hasL ? secretIn(lt) : "", rs = hasR ? secretIn(rt) : "";
      if (ls) { res.skipped.push({ file: rel, why: "your copy: " + ls + ". It was not sent" + (hasR ? " and the repository's copy was not taken" : "") }); continue; }
      if (rs) { res.skipped.push({ file: rel, why: "the repository's copy: " + rs + ". It was not taken" }); continue; }
      if (hasL && !hasR) { writeAtomic(rp, lt); res.pushed.push(rel); changedRemote = true; continue; }
      if (hasR && !hasL) { const t = Number(git(["log", "-1", "--format=%ct", "--", rel], work).out) * 1000; writeAtomic(lp, rt, t || undefined); res.pulled.push(rel); continue; }
      if (lt === rt) continue;
      const lm = lstatSync(lp).mtimeMs; const rm = (Number(git(["log", "-1", "--format=%ct", "--", rel], work).out) || 0) * 1000;
      const localWins = lm >= rm; // a tie keeps what is on this computer
      const copy = rel.replace(/\.md$/, "") + ".conflict-" + stamp(now()) + ".md";
      writeAtomic(join(memDir, copy), localWins ? rt : lt); res.conflicts.push(copy);
      if (localWins) { writeAtomic(rp, lt); res.pushed.push(rel); changedRemote = true; } else { writeAtomic(lp, rt, rm || undefined); res.pulled.push(rel); }
    }

    // 3. Send what changed.
    if (changedRemote) {
      git(["add", "--", ...res.pushed], work);
      if (git(["status", "--porcelain"], work).out) { const c = git(["commit", "--quiet", "-m", "Syok Code: sync notes"], work); if (c.code) return fail("git could not commit: " + c.out.slice(0, 300)); }
      const p = git(["push", "--quiet", "origin", `HEAD:refs/heads/${branch}`], work);
      if (p.code) { if (attempt === 0) { rmSync(work, { recursive: true, force: true }); continue; } return fail("Could not send to the repository: " + p.out.split("\n").slice(-2).join(" ").slice(0, 300)); }
    }
    const L: string[] = [];
    L.push(`Memory sync done. Sent ${res.pushed.length}, received ${res.pulled.length}, conflicts ${res.conflicts.length}, skipped ${res.skipped.length}.`);
    for (const f of res.pushed) L.push("  sent      " + f); for (const f of res.pulled) L.push("  received  " + f);
    for (const c of res.conflicts) L.push("  conflict  the older version is kept as " + c);
    for (const s of res.skipped) L.push(`  SKIPPED   ${s.file}: ${s.why}`);
    for (const w of res.warnings) L.push("Warning: " + w);
    res.ok = true; res.message = L.join("\n"); return res;
  }
  return fail("Could not send to the repository.");
}
