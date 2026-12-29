// What a command changed can be taken back: /undo and /rewind also restore files that shell commands, terminals and tool servers
// changed, deleted or made, not only the edits of edit_file and write_file.
//
// How: before and after each command that is not on the safe list, the state of the project is noted in a separate git store,
// ~/.syok/snapshots/<project>. Your own .git is never written, and only its list of ignored files is read. Only what differs between "before" and "after"
// counts as the command's work, so your own edits in between are left alone. Only new content is stored, so it is quick after the
// first time. The files git ignores are left out; .env and key files are never put in the store (they are kept in memory for this run).
// Off: "undo_commands": false in your own ~/.syok/config.json. Stores not used for 7 days are removed.
import { chmodSync, copyFileSync, existsSync, lstatSync, mkdirSync, readFileSync, readdirSync, readlinkSync, realpathSync, renameSync, rmSync, statSync, symlinkSync, unlinkSync, utimesSync, writeFileSync } from "node:fs";
import { createHash, randomBytes } from "node:crypto";
import { spawn, spawnSync } from "node:child_process";
import { homedir } from "node:os";
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import { checkCommand } from "./perm.ts";
import { knownSecretFiles, ownSetting } from "./secrets.ts";
import type { Ctx } from "./tools.ts";

/** The most a snapshot may cost. A bigger project: undo covers edits only, and that is said once. */
export const LIMITS = { files: 60_000, bytes: 500_000_000, fileBytes: 20_000_000, ms: 20_000, git: "git" };
const DAY = 86_400_000;
const home = () => process.env.HOME || process.env.USERPROFILE || homedir();
export const snapshotBase = () => process.env.SYOK_SNAPSHOT_DIR || join(home(), ".syok", "snapshots");

/** A file as it was: in the store (oid) or in memory (data: .env and key files). */
interface Was { mode: string; oid?: string; data?: Buffer }
/** One file changed by one command. `edited`: edit_file or write_file had changed it earlier in this chat. */
interface Change { rel: string; before: Was | null; edited: boolean }
interface State { store: Store | null; off: string; log: Change[]; ran: boolean; big: Set<string>; partly: boolean; failed: string[]; note: string; told: boolean }
// Kept beside the list of edited files, which a helper shares with the main agent: so its commands are covered as well.
const states = new WeakMap<object, State>();
const stateOf = (c: Ctx): State => { let s = states.get(c.snapshots); if (!s) { s = { store: null, off: "", log: [], ran: false, big: new Set(), partly: false, failed: [], note: "", told: false }; states.set(c.snapshots, s); } return s; };

class Stop extends Error {}
const EXCLUDE = ["node_modules/", ".venv/", "venv/", "__pycache__/", ".next/", ".syok/sessions/", ".syok/jobs/", ".env", ".env.*", ".envrc", "*.env", ".dev.vars*", "*.pem", "*.key", "*.p12", "*.pfx", "*.ppk", "*.jks", "*.keystore", "id_rsa*", "id_dsa*", "id_ecdsa*", "id_ed25519*", ".npmrc", ".pypirc", ".netrc", "_netrc", ".git-credentials",
  "!.env.example*", "!.env.sample*", "!.env.template*", "!example.env", "!sample.env", "!*.pub", "!*public*.pem", "!*public*.key"];
class Store {
  dir: string; index: string; tree = "";
  constructor(readonly root: string) {
    const id = createHash("sha256").update(process.platform === "win32" ? root.toLowerCase() : root).digest("hex").slice(0, 10);
    const base = snapshotBase(); this.dir = join(base, (basename(root).toLowerCase().replace(/[^a-z0-9]+/g, "-").slice(0, 40) || "project") + "-" + id); this.index = join(this.dir, `index.${process.pid}`);
    mkdirSync(base, { recursive: true, mode: 0o700 }); this.clear(base);
    if (!existsSync(join(this.dir, "HEAD"))) { const r = spawnSync(LIMITS.git, ["init", "-q", "--bare", this.dir], { env: this.env(), encoding: "utf8", windowsHide: true, timeout: LIMITS.ms }); if (r.error) throw new Stop("git was not found on this computer"); if (r.status !== 0) throw new Stop("the snapshot store could not be made"); try { chmodSync(this.dir, 0o700); } catch {} writeFileSync(join(this.dir, "tidied"), ""); }
    mkdirSync(join(this.dir, "info"), { recursive: true });
    writeFileSync(join(this.dir, "info", "attributes"), "* -text -filter -ident -working-tree-encoding\n"); // every file byte for byte, and no program of the project's choice is run
    writeFileSync(join(this.dir, "info", "exclude"), [...EXCLUDE, ...this.otherIgnores()].join("\n") + "\n");
    for (const f of readdirSync(this.dir)) { const m = /^index\.(\d+)/.exec(f); if (m && +m[1] !== process.pid) { try { process.kill(+m[1], 0); } catch (e: any) { if (e?.code !== "EPERM") try { rmSync(join(this.dir, f), { force: true }); } catch {} } } }
    this.fresh(true); this.tidy();
  }
  private env() { const env: NodeJS.ProcessEnv = {}; for (const [k, v] of Object.entries(process.env)) if (!/^GIT_/i.test(k)) env[k] = v; return { ...env, GIT_CONFIG_GLOBAL: "/dev/null", GIT_CONFIG_NOSYSTEM: "1", GIT_TERMINAL_PROMPT: "0", GIT_INDEX_FILE: this.index }; }
  /** The project's own list of ignored files outside .gitignore, and the simple lines of a .gitignore above this folder. */
  private otherIgnores(): string[] {
    const out: string[] = []; const read = (p: string) => { try { return readFileSync(p, "utf8").split(/\r?\n/).filter((l) => l && l[0] !== "#"); } catch { return []; } };
    let at = this.root; for (let i = 0; i < 20; i++) { if (at !== this.root) out.unshift(...read(join(at, ".gitignore")).filter((l) => !l.replace(/\/$/, "").includes("/"))); if (existsSync(join(at, ".git"))) { out.push(...read(join(at, ".git", "info", "exclude"))); return out; } const up = dirname(at); if (up === at) break; at = up; }
    return [];
  }
  /** Start from the saved list of the last run (its files need no second reading), or from nothing. */
  fresh(saved: boolean) {
    this.tree = "";
    // Windows keeps a file locked for a moment after its program was stopped: then go on under another name (the old one is removed by a later run)
    try { rmSync(this.index, { force: true }); rmSync(this.index + ".lock", { force: true }); } catch { this.index = join(this.dir, `index.${process.pid}-${randomBytes(4).toString("hex")}`); }
    if (saved) try { copyFileSync(join(this.dir, "index"), this.index); } catch { try { rmSync(this.index, { force: true }); } catch {} }
  }
  git(args: string[], input?: string | Buffer, any = false): Buffer {
    const r = spawnSync(LIMITS.git, [`--git-dir=${this.dir}`, `--work-tree=${this.root}`, "-c", "core.quotepath=off", "-c", "core.fsync=none", "-c", "core.looseCompression=0", "-c", "core.autocrlf=false", "-c", "core.safecrlf=false", "-c", "core.fsmonitor=false", "-c", "core.longpaths=true", "-c", "gc.auto=0", ...args], { cwd: this.root, env: this.env(), input, maxBuffer: 1 << 30, timeout: LIMITS.ms, windowsHide: true });
    if (r.error) throw new Stop((r.error as any).code === "ENOENT" ? "git was not found on this computer" : (r.error as any).code === "ETIMEDOUT" ? "the project is too large to note its state quickly" : "git failed"); // the caller says what follows from it
    if (r.status !== 0 && !any) throw new Error(String(r.stderr).slice(0, 300)); return r.stdout as Buffer;
  }
  private list(args: string[]) { return [...new Set(this.git(["ls-files", ...args, "-z"]).toString("utf8").split("\0"))].filter((x) => x && !x.endsWith("/")); }
  /** Note the state of the project now. Returns what changed since the last time, with what was there before. */
  note(st: State): Change[] {
    let names = this.list(["-o", "-m", "-d", "--exclude-standard"]); const add: string[] = [], drop: string[] = []; let bytes = 0;
    const weigh = () => { add.length = drop.length = bytes = 0; for (const f of names) { let n = 0; try { const s = lstatSync(join(this.root, f)); n = s.isFile() ? s.size : 0; } catch {} if (n > LIMITS.fileBytes) { st.big.add(f); drop.push(f); } else { bytes += n; add.push(f); } } };
    weigh();
    if (add.length > LIMITS.files || bytes > LIMITS.bytes) {
      if (!this.tree) throw new Stop(`the project is too large (${add.length.toLocaleString("en-US")} files, ${Math.round(bytes / 1e6)} MB that git does not ignore)`);
      st.partly = true; names = this.list(["-m", "-d"]); weigh(); // a command made a flood of new files: keep to the ones that were there
    }
    const old = this.tree;
    if (add.length || drop.length || !old) {
      if (drop.length) this.git(["update-index", "--force-remove", "-z", "--stdin"], drop.join("\0") + "\0");
      const rest = add.length > 100 ? this.pack(add) : add;
      if (rest.length) this.git(["update-index", "--add", "--remove", "--replace", "-z", "--stdin"], rest.join("\0") + "\0");
      this.tree = this.git(["write-tree"]).toString("utf8").trim();
      try { const tmp = this.index + ".save"; copyFileSync(this.index, tmp); renameSync(tmp, join(this.dir, "index")); } catch {}
    }
    if (!old || old === this.tree) return [];
    return this.between(old, this.tree);
  }
  /** Many files at once: their content goes into the store as a few packs, not as one small file each (3,000 of those take 18 seconds on Windows).
   * Returns the ones that are not plain files or could not be read: the usual way decides about them. */
  private pack(names: string[]): string[] {
    const rest: string[] = [], info: string[] = []; let parts: Buffer[] = [], batch: Array<{ f: string; mode: string }> = [], size = 0;
    const marks = this.index + ".marks";
    const flush = () => {
      if (!batch.length) return;
      this.git(["fast-import", "--quiet", "--export-marks=" + marks], Buffer.concat(parts));
      const oid = new Map(readFileSync(marks, "utf8").split("\n").filter(Boolean).map((l) => l.split(" ") as [string, string]));
      batch.forEach((b, i) => { const o = oid.get(":" + (i + 1)); if (o) info.push(`${b.mode} ${o}\t${b.f}`); else rest.push(b.f); });
      parts = []; batch = []; size = 0;
    };
    try {
      for (const f of names) {
        const p = join(this.root, f); let data: Buffer, mode = "100644";
        try { const s = lstatSync(p); if (!s.isFile()) { rest.push(f); continue; } if (process.platform !== "win32" && s.mode & 0o100) mode = "100755"; data = readFileSync(p); } catch { rest.push(f); continue; }
        batch.push({ f, mode }); parts.push(Buffer.from(`blob\nmark :${batch.length}\ndata ${data.length}\n`), data, Buffer.from("\n")); size += data.length;
        if (size > 32_000_000) flush();
      }
      flush();
    } finally { try { rmSync(marks, { force: true }); } catch {} }
    if (info.length) {
      this.git(["update-index", "--add", "--replace", "-z", "--index-info"], info.join("\0") + "\0");
      this.git(["update-index", "-q", "--refresh"], undefined, true); // note size and time of each file, so the next look is quick; a file that changed meanwhile simply counts as changed
    }
    return rest;
  }
  /** What differs between two noted states, with what was there in the first. */
  between(old: string, now: string): Change[] {
    const p = this.git(["diff-tree", "-r", "-z", "--no-renames", "--no-abbrev", old, now]).toString("utf8").split("\0"), out: Change[] = [];
    for (let i = 0; i + 1 < p.length; i += 2) { const m = /^:(\d+) \d+ ([0-9a-f]+) /.exec(p[i]); if (m) out.push({ rel: p[i + 1], before: m[1] === "000000" ? null : { mode: m[1], oid: m[2] }, edited: false }); }
    return out;
  }
  read(oid: string): Buffer { return this.held.get(oid) || this.git(["cat-file", "blob", oid]); }
  private held = new Map<string, Buffer>();
  /** Get many contents with one question to git (one question each takes seconds on Windows); kept until drop(). */
  fetch(oids: string[]) {
    const want = [...new Set(oids)]; if (want.length < 3) return;
    try {
      const out = this.git(["cat-file", "--batch"], want.join("\n") + "\n"); let at = 0;
      while (at < out.length) { const e = out.indexOf(10, at); if (e < 0) break; const m = /^([0-9a-f]+) blob (\d+)$/.exec(out.toString("latin1", at, e)); if (!m) { at = e + 1; continue; } this.held.set(m[1], out.subarray(e + 1, e + 1 + +m[2])); at = e + 2 + +m[2]; }
    } catch { this.held.clear(); } // then one by one
  }
  drop() { this.held.clear(); }
  private clear(base: string) { // stores of projects not worked on for a week
    try { for (const n of readdirSync(base)) { const d = join(base, n); if (d === this.dir) continue; let t = 0; try { t = statSync(join(d, "used")).mtimeMs; } catch { try { t = statSync(d).mtimeMs; } catch { continue; } } if (Date.now() - t > 7 * DAY) rmSync(d, { recursive: true, force: true }); } } catch {}
  }
  private tidy() { // once a day, in the background: pack the store and forget content older than 7 days
    writeFileSync(join(this.dir, "used"), ""); const stamp = join(this.dir, "tidied");
    try { if (Date.now() - statSync(stamp).mtimeMs < DAY) return; } catch {}
    try { writeFileSync(stamp, ""); utimesSync(stamp, new Date(), new Date()); const env = this.env(); delete (env as any).GIT_INDEX_FILE; spawn(LIMITS.git, [`--git-dir=${this.dir}`, "gc", "-q", "--prune=7.days.ago"], { env, detached: true, stdio: "ignore", windowsHide: true }).on("error", () => {}).unref(); } catch {}
  }
}
const stores = new Map<string, Store>();
process.on("exit", () => { for (const s of stores.values()) try { rmSync(s.index, { force: true }); } catch {} });

function noteNow(c: Ctx, st: State): Change[] {
  if (st.off) return [];
  try {
    if (!st.store) {
      if (ownSetting("undo_commands") === false) throw new Stop("off");
      const root = realpathSync(c.root); if (root === dirname(root) || root === realpathSync(home())) throw new Stop("this is your whole home folder or disk, not a project");
      let s = stores.get(root); if (!s || !existsSync(s.dir)) { s = new Store(root); stores.set(root, s); } st.store = s;
    }
    const old = st.store.tree;
    try { return st.store.note(st); } catch (e) { // the saved list is damaged: make it again from nothing, once
      if (e instanceof Stop) throw e;
      st.store.fresh(false); st.store.note(st); return old && old !== st.store.tree ? st.store.between(old, st.store.tree) : [];
    }
  } catch (e: any) { if (st.store) { stores.delete(st.store.root); st.store.fresh(false); } st.off = e instanceof Stop ? e.message : "a snapshot could not be made"; return []; }
}
/** Runs something that may change files (a command, a terminal, a tool server) and notes what it changed. `cmd` null: always noted. */
export async function tracked<T>(c: Ctx, cmd: string | null, run: () => Promise<T>): Promise<T> {
  if (c.sandbox || c.mode === "plan" || /[\\/]\.git[\\/]syok-parallel[\\/]/.test(c.root) || (cmd !== null && checkCommand(cmd, {}) === "safe")) return run();
  const st = stateOf(c); st.ran = true; noteNow(c, st);
  const keys = new Map<string, Was>(); for (const f of knownSecretFiles(c.root)) { const rel = relative(c.root, f).split(sep).join("/"); if (rel.startsWith("..") || isAbsolute(rel)) continue; try { const s = lstatSync(f); if (s.isFile()) keys.set(rel, { mode: s.mode & 0o100 ? "100755" : "100644", data: readFileSync(f) }); } catch {} }
  try { return await run(); } finally {
    for (const ch of noteNow(c, st)) st.log.push({ ...ch, edited: c.snapshots.has(ch.rel) });
    for (const [rel, was] of keys) if (differs(c.root, rel, was, st)) st.log.push({ rel, before: was, edited: c.snapshots.has(rel) });
  }
}
/** Said once, when what commands change cannot be taken back here; "" otherwise. */
export function snapshotNotice(c: Ctx): string {
  const st = states.get(c.snapshots); if (!st || !st.off || st.off === "off" || st.told) return ""; st.told = true;
  return `/undo covers the AI's own edits here, but not what commands change: ${st.off}.`;
}
export const commandCount = (c: Ctx): number => states.get(c.snapshots)?.log.length || 0;
/** Can Syok see which files a command changes here? Not in a sandbox, without git, or in a project that is too large. */
export const seesChanges = (c: Ctx): boolean => { const s = states.get(c.snapshots); return !c.sandbox && !s?.off; };

function current(root: string, rel: string): Was | null {
  const p = join(root, rel); let s; try { s = lstatSync(p); } catch { return null; }
  if (s.isSymbolicLink()) return { mode: "120000", data: Buffer.from(readlinkSync(p)) };
  return s.isFile() ? { mode: s.mode & 0o100 ? "100755" : "100644", data: readFileSync(p) } : { mode: "dir" };
}
function same(root: string, rel: string, was: Was | null, st: State): boolean {
  const now = current(root, rel); if (!now || !was) return now === was || (!was && now?.mode === "dir");
  if (now.mode !== was.mode && !(process.platform === "win32" && now.mode !== "dir")) return false;
  return !!now.data?.equals(was.data || st.store!.read(was.oid!));
}
/** Noting what a command changed must never cost the command's own answer: a file that cannot be read now counts as not changed. */
function differs(root: string, rel: string, was: Was, st: State): boolean { try { return !same(root, rel, was, st); } catch { return false; } }
/** The earliest version since command number `from`, for every file a command changed. `edited` ones are known better by the caller. */
export function commandOriginals(c: Ctx, from = 0): Array<{ rel: string; before: Was | null; edited: boolean }> {
  const seen = new Set<string>(); return (states.get(c.snapshots)?.log || []).slice(from).filter((x) => !seen.has(x.rel) && !!seen.add(x.rel));
}
/** Put files back. `text`: from the edit tools (null = the file was not there). Files are removed first, then written, and nothing is written through a link. Returns what changed. */
export function putBack(c: Ctx, want: Map<string, { text: string | null } | { was: Was | null }>, always = false): string[] {
  const store = states.get(c.snapshots)?.store; store?.fetch([...want.values()].flatMap((w) => "was" in w && w.was?.oid ? [w.was.oid] : []));
  try { return putFiles(c, want, always); } finally { store?.drop(); }
}
function putFiles(c: Ctx, want: Map<string, { text: string | null } | { was: Was | null }>, always: boolean): string[] {
  const st = stateOf(c), root = c.root, todo: Array<[string, Was | null]> = [], done: string[] = []; st.failed = [];
  for (const [rel, w] of want) {
    try {
      if ("text" in w) { const now = current(root, rel); const was: Was | null = w.text === null ? null : { mode: now?.mode === "100755" ? "100755" : "100644", data: Buffer.from(w.text) }; const eq = now?.mode === "120000" ? readFileSync(join(root, rel), "utf8") === w.text : was ? !!now?.data?.equals(was.data!) : !now; if (!eq || always) done.push(rel); if (!eq) todo.push([rel, was]); }
      else if (!same(root, rel, w.was, st)) { done.push(rel); todo.push([rel, w.was]); }
    } catch { st.failed.push(rel); }
  }
  const bad = (rel: string) => { st.failed.push(rel); const i = done.indexOf(rel); if (i >= 0) done.splice(i, 1); };
  for (const [rel, was] of todo) if (!was) { try { unlinkSync(join(root, rel)); } catch (e: any) { if (e?.code !== "ENOENT" && e?.code !== "ENOTDIR") bad(rel); } }
  for (const [rel, was] of todo) if (was) {
    try {
      const p = resolve(root, rel), data = was.data || st.store!.read(was.oid!); let up = dirname(p);
      mkdirSync(up, { recursive: true }); up = realpathSync(up); const r = relative(realpathSync(root), up); if (r.startsWith("..") || isAbsolute(r)) { bad(rel); continue; } // a folder on the way is now a link to somewhere else
      const now = current(root, rel); if (now?.mode === "dir") rmDirs(p); else if (now && (now.mode === "120000" || was.mode === "120000")) unlinkSync(p);
      if (was.mode === "120000") symlinkSync(data.toString("utf8"), p); else { writeFileSync(p, data); if (process.platform !== "win32") { const m = statSync(p).mode; const x = was.mode === "100755" ? m | 0o111 : m & ~0o111; if (x !== m) chmodSync(p, x); } }
    } catch { bad(rel); }
  }
  return done;
}
/** Remove a folder that holds nothing but empty folders (it stands where a file was). */
function rmDirs(p: string) { for (const e of readdirSync(p, { withFileTypes: true })) { if (!e.isDirectory()) throw new Error("not empty"); rmDirs(join(p, e.name)); } rmSync(p, { recursive: true }); }
/** Forget the commands from number `from` on (they were just taken back), and keep the honest words for undoNote. */
export function forgetCommands(c: Ctx, from = 0): void {
  const st = states.get(c.snapshots); if (!st) return; const L: string[] = [];
  if (st.failed.length) L.push(`Could not be put back: ${st.failed.slice(0, 10).join(", ")}${st.failed.length > 10 ? ` and ${st.failed.length - 10} more` : ""}.`);
  if (st.ran && st.off && st.off !== "off") L.push(`Only the AI's own edits were taken back, not what commands changed: ${st.off}.`);
  else if (st.ran && st.off) L.push("Only the AI's own edits were taken back, not what commands changed (undo_commands is off in your settings).");
  else if (st.ran) {
    if (st.partly) L.push("A command made a very large number of new files; those were left in place.");
    if (st.big.size) L.push(`Too big to keep a copy of, so not covered: ${[...st.big].slice(0, 5).join(", ")}${st.big.size > 5 ? ` and ${st.big.size - 5} more` : ""}.`);
    L.push("Commands ran in this chat. Undo does not cover: files git ignores (build output, local databases), databases, anything online, files outside this folder, a git repository inside this folder, and what a background program changed after it was started.");
  }
  st.note = L.join("\n"); st.log.length = Math.min(st.log.length, from); if (!from) { st.ran = false; st.partly = false; st.big.clear(); }
}
/** After undoAll or rewindTo: what was not brought back, in plain words; "" when only edits were made. */
export const undoNote = (c: Ctx): string => states.get(c.snapshots)?.note || "";
