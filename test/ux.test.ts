// Memory sync, the multi-session view and voice input. Real git (a local bare repository as the "remote"), real files,
// and tiny fake recorder / speech programs placed on PATH. CLI runs use a local fake AI service for SYOK_BASE_URL.
import { test, expect, beforeAll, afterAll } from "bun:test";
import { existsSync, readFileSync, writeFileSync, mkdirSync, statSync, symlinkSync, utimesSync, chmodSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { spawnSync } from "node:child_process";
import { tmpDir, tmpProject } from "./helpers.ts";
import { memorySync, repoProblem, githubRepoOf, defaultIsPublic, readSyncRepo, noteFiles, syncWorkDir } from "../src/memory-sync.ts";
import { saveSession, newSessionId, loadSession, listSessions } from "../src/session.ts";
import { markRunning, clearRunning, rowsOf, renderRows, closeSession, chatSessionsCommand, tabsLoop, runningPid } from "../src/sessions-view.ts";
import { voiceMessage, voiceSetup, recordCommand, transcribeCommand, cleanTranscript, INSTALL_STEPS, describeSetup } from "../src/voice.ts";

const win = process.platform === "win32";
const MAIN = join(import.meta.dir, "..", "src", "main.ts");
let ai: ReturnType<typeof Bun.serve>;
beforeAll(() => { ai = Bun.serve({ port: 0, hostname: "127.0.0.1", fetch: () => new Response(JSON.stringify({ choices: [{ message: { role: "assistant", content: "ok" }, finish_reason: "stop" }], usage: { prompt_tokens: 1, completion_tokens: 1 } }), { headers: { "content-type": "application/json" } }) }); });
afterAll(() => ai.stop(true));
const cli = (args: string[], env: Record<string, string> = {}, input = "", cwd?: string) => spawnSync(process.execPath, [MAIN, ...args], { encoding: "utf8", input, cwd, timeout: 60000, env: { ...process.env, SYOK_BASE_URL: `http://127.0.0.1:${ai.port}`, SYOK_API_KEY: "syk_" + "a".repeat(30), ...env } });
const sh = (cmd: string, args: string[], cwd?: string) => { const r = spawnSync(cmd, args, { cwd, encoding: "utf8" }); if (r.status !== 0) throw new Error(cmd + " " + args.join(" ") + ": " + r.stderr); return r.stdout.trim(); };
const bare = () => { const d = tmpDir("syok-bare-"); sh("git", ["init", "--bare", "--quiet", d]); return d; };
const inBare = (b: string, rel: string) => { const r = spawnSync("git", ["--git-dir", b, "show", "HEAD:" + rel], { encoding: "utf8" }); return r.status === 0 ? r.stdout : null; };
const mem = (files: Record<string, string>) => { const d = join(tmpDir("syok-mem-"), "memory"); for (const [p, c] of Object.entries(files)) { mkdirSync(join(d, p, ".."), { recursive: true }); writeFileSync(join(d, p), c); } mkdirSync(d, { recursive: true }); return d; };
const PRIVATE = { isPublic: async () => false };
const ME = "# Syok Code: notes about you\n\n- [2026-12-01] The user likes short answers.\n";
const PROJ = "# notes\n\n- [2026-12-01] Tests run with bun test.\n";
const rel = (d: string, p: string) => readFileSync(join(d, p), "utf8");

// ---------- 1. memory sync ----------
test("sync sends notes to an empty private repository and a second computer receives them", async () => {
  const remote = bare(); const a = mem({ "me.md": ME, "projects/app-1234567890.md": PROJ });
  const r1 = await memorySync(a, remote, PRIVATE); expect(r1.ok).toBe(true); expect(r1.pushed.sort()).toEqual(["me.md", "projects/app-1234567890.md"]);
  expect(inBare(remote, "me.md")).toBe(ME);
  const b = mem({}); const r2 = await memorySync(b, remote, PRIVATE); expect(r2.ok).toBe(true); expect(r2.pulled.length).toBe(2); expect(rel(b, "me.md")).toBe(ME);
  if (!win) expect(statSync(join(b, "me.md")).mode & 0o777).toBe(0o600);
  const r3 = await memorySync(b, remote, PRIVATE); expect(r3.pushed).toEqual([]); expect(r3.pulled).toEqual([]); expect(r3.conflicts).toEqual([]); // nothing changed: nothing happens
  expect(existsSync(syncWorkDir(b))).toBe(true); expect(syncWorkDir(b).startsWith(b + "/")).toBe(false); // the working copy sits beside the memory folder, not inside it
});

test("both sides changed: the newer file wins and the older one is kept as a conflict copy that is never sent", async () => {
  const remote = bare(); const a = mem({ "me.md": ME }); await memorySync(a, remote, PRIVATE);
  const b = mem({}); await memorySync(b, remote, PRIVATE);
  const newer = ME + "- [2026-12-02] Added on computer B.\n"; writeFileSync(join(b, "me.md"), newer);
  const old = new Date(Date.now() - 3600_000); writeFileSync(join(a, "me.md"), ME + "- [2026-12-02] Added on computer A.\n"); utimesSync(join(a, "me.md"), old, old);
  const r = await memorySync(b, remote, PRIVATE); expect(r.conflicts.length).toBe(1);
  expect(inBare(remote, "me.md")).toBe(newer); // computer B's file is newer than what was already in the repository
  // now A (older file, repository newer)
  const ra = await memorySync(a, remote, PRIVATE); expect(rel(a, "me.md")).toBe(newer); expect(ra.conflicts.length).toBe(1);
  const copy = ra.conflicts[0]; expect(copy).toMatch(/^me\.conflict-\d{14}\.md$/); expect(rel(a, copy)).toContain("Added on computer A");
  expect(noteFiles(a)).toEqual(["me.md"]); // a conflict copy is not a note file: it is neither read as memory nor sent
  const rb = await memorySync(b, remote, PRIVATE); expect(inBare(remote, copy)).toBeNull(); expect(rb.ok).toBe(true);
});

test("a file with a key, password or token in it is skipped in both directions, with a warning", async () => {
  const remote = bare(); const bad = "# n\n\n- [2026-12-01] The deploy key is ghp_abcdefghijklmnopqrstuvwxyz0123456789 for CI.\n";
  const a = mem({ "me.md": ME, "projects/leaky-1234567890.md": bad });
  const r = await memorySync(a, remote, PRIVATE); expect(r.ok).toBe(true); expect(r.pushed).toEqual(["me.md"]); expect(r.skipped.map((s) => s.file)).toEqual(["projects/leaky-1234567890.md"]);
  expect(r.message).toContain("SKIPPED"); expect(inBare(remote, "projects/leaky-1234567890.md")).toBeNull();
  for (const sneaky of ["the admin password is hunter2secret", "token: eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9abcdefghij", "-----BEGIN RSA PRIVATE KEY-----", "AKIAIOSFODNN7EXAMPLE", "syk_0123456789abcdefghijklmn"]) {
    const d = mem({ "projects/x-1234567890.md": "# n\n\n- [2026-12-01] " + sneaky + "\n" }); expect((await memorySync(d, bare(), PRIVATE)).skipped.length).toBe(1);
  }
  // a bad file arriving from the repository is not written
  const other = tmpDir("syok-clone-"); sh("git", ["clone", "--quiet", remote, other + "/c"]); mkdirSync(other + "/c/projects", { recursive: true }); writeFileSync(other + "/c/projects/theirs-1234567890.md", bad);
  sh("git", ["add", "."], other + "/c"); sh("git", ["-c", "user.name=t", "-c", "user.email=t@t", "commit", "-qm", "x"], other + "/c"); sh("git", ["push", "-q", "origin", "HEAD"], other + "/c");
  const b = mem({}); const rb = await memorySync(b, remote, PRIVATE); expect(existsSync(join(b, "projects", "theirs-1234567890.md"))).toBe(false); expect(rb.skipped.map((s) => s.file)).toContain("projects/theirs-1234567890.md");
  // ... and a clean note that merely talks about passwords is fine
  const ok = mem({ "me.md": "# n\n\n- [2026-12-01] The password reset page lives in src/auth/reset.tsx.\n" }); expect((await memorySync(ok, bare(), PRIVATE)).pushed).toEqual(["me.md"]);
});

test("nothing outside the memory folder's note files is read, sent or written: stray files, links, odd names in the repository", async () => {
  const remote = bare(); const outside = tmpDir("syok-out-"); writeFileSync(join(outside, "secret.md"), "# private\n\n- [2026-12-01] outside the memory folder entirely.\n");
  const a = mem({ "me.md": ME, "notes.txt": "x", "other/x.md": "x", "projects/Bad Name.md": "x", "projects/sub/deep.md": "x" });
  if (!win) { symlinkSync(join(outside, "secret.md"), join(a, "projects", "linked-1234567890.md")); symlinkSync(outside, join(a, "linkdir")); }
  const r = await memorySync(a, remote, PRIVATE); expect(r.pushed).toEqual(["me.md"]);
  const tree = sh("git", ["--git-dir", remote, "ls-tree", "-r", "--name-only", "HEAD"]); expect(tree).toBe("me.md");
  // a repository that contains a link, a traversal-looking name and other folders
  const c = tmpDir("syok-clone-") + "/c"; sh("git", ["clone", "--quiet", remote, c]); mkdirSync(c + "/projects", { recursive: true }); mkdirSync(c + "/evil", { recursive: true });
  if (!win) symlinkSync(join(outside, "secret.md"), c + "/projects/pwn-1234567890.md");
  writeFileSync(c + "/evil/x.md", "x"); writeFileSync(c + "/notes.md", "x"); writeFileSync(c + "/projects/ok-1234567890.md", PROJ);
  sh("git", ["add", "-A"], c); sh("git", ["-c", "user.name=t", "-c", "user.email=t@t", "commit", "-qm", "x"], c); sh("git", ["push", "-q", "origin", "HEAD"], c);
  const b = mem({}); const rb = await memorySync(b, remote, PRIVATE);
  expect(rb.pulled).toContain("projects/ok-1234567890.md"); expect(rb.pulled).not.toContain("projects/pwn-1234567890.md");
  expect(existsSync(join(b, "evil"))).toBe(false); expect(existsSync(join(b, "notes.md"))).toBe(false);
  expect(readdirSync(join(b, "projects"))).toEqual(["ok-1234567890.md"]);
});

test("a public repository is refused before anything is sent; an unknown one only warns", async () => {
  const remote = bare(); const a = mem({ "me.md": ME });
  const r = await memorySync(a, remote, { isPublic: async () => true }); expect(r.ok).toBe(false); expect(r.message).toContain("PUBLIC"); expect(inBare(remote, "me.md")).toBeNull(); expect(existsSync(syncWorkDir(a))).toBe(false);
  const u = await memorySync(a, remote, { isPublic: async () => null }); expect(u.ok).toBe(true); expect(u.warnings.join(" ")).toContain("could not check");
});

test("public-or-private detection for GitHub addresses uses the (fake) API only", async () => {
  expect(githubRepoOf("https://github.com/acme/notes.git")).toEqual({ owner: "acme", name: "notes" }); expect(githubRepoOf("git@github.com:acme/notes.git")).toEqual({ owner: "acme", name: "notes" });
  expect(githubRepoOf("git@example.com:acme/notes.git")).toBeNull(); expect(githubRepoOf("/tmp/x")).toBeNull();
  const paths: string[] = []; const api = Bun.serve({ port: 0, hostname: "127.0.0.1", fetch: (req) => { const p = new URL(req.url).pathname; paths.push(p); if (p.endsWith("/pub")) return Response.json({ private: false }); if (p.endsWith("/priv")) return Response.json({ private: true }); if (p.endsWith("/gone")) return new Response("no", { status: 404 }); return new Response("boom", { status: 500 }); } });
  try {
    const env = { SYOK_GITHUB_API: `http://127.0.0.1:${api.port}` };
    expect(await defaultIsPublic("https://github.com/acme/pub", env)).toBe(true); expect(await defaultIsPublic("https://github.com/acme/priv", env)).toBe(false);
    expect(await defaultIsPublic("https://github.com/acme/gone", env)).toBe(false); expect(await defaultIsPublic("https://github.com/acme/other", env)).toBeNull();
    expect(await defaultIsPublic("/some/local/path", env)).toBeNull(); expect(paths).toEqual(["/repos/acme/pub", "/repos/acme/priv", "/repos/acme/gone", "/repos/acme/other"]);
  } finally { api.stop(true); }
});

test("odd repository addresses are refused; no repository set and an unreachable one give plain messages", async () => {
  for (const bad of ["--upload-pack=touch /tmp/x", "-oProxyCommand=x", "ext::sh -c touch% /tmp/x", "fd::17", "https://x/a b.git", "a\nb"]) expect(repoProblem(bad)).not.toBe("");
  expect(repoProblem("git@example.com:me/notes.git")).toBe(""); expect(repoProblem("/srv/git/notes.git")).toBe("");
  const a = mem({ "me.md": ME });
  const none = await memorySync(a, "", PRIVATE); expect(none.ok).toBe(false); expect(none.message).toContain("memorySyncRepo");
  const evil = await memorySync(a, "--upload-pack=touch /tmp/pwned", PRIVATE); expect(evil.ok).toBe(false); expect(existsSync("/tmp/pwned")).toBe(false);
  const gone = await memorySync(a, join(tmpDir(), "does-not-exist.git"), PRIVATE); expect(gone.ok).toBe(false); expect(gone.message).toContain("Could not reach");
  const home = tmpDir(); mkdirSync(join(home, ".syok")); writeFileSync(join(home, ".syok", "settings.json"), JSON.stringify({ memorySyncRepo: " git@example.com:me/n.git " })); expect(readSyncRepo(join(home, ".syok", "settings.json"))).toBe("git@example.com:me/n.git"); expect(readSyncRepo(join(home, "nope.json"))).toBe("");
});

test("a push that loses a race is retried once from a fresh copy", async () => {
  const remote = bare(); const a = mem({ "me.md": ME }); await memorySync(a, remote, PRIVATE);
  const c = mem({ "me.md": ME, "projects/other-1234567890.md": PROJ }); let raced = 0;
  const git = (args: string[], cwd?: string) => { // just before the first push, another computer pushes
    if (args[0] === "push" && !raced++) { const o = tmpDir("syok-race-") + "/c"; sh("git", ["clone", "--quiet", remote, o]); mkdirSync(o + "/projects", { recursive: true }); writeFileSync(o + "/projects/rival-1234567890.md", PROJ); sh("git", ["add", "-A"], o); sh("git", ["-c", "user.name=t", "-c", "user.email=t@t", "commit", "-qm", "rival"], o); sh("git", ["push", "-q", "origin", "HEAD"], o); }
    const r = spawnSync("git", args, { cwd, encoding: "utf8" }); return { code: r.status ?? 1, out: ((r.stdout || "") + (r.stderr || "")).trim() };
  };
  const rc = await memorySync(c, remote, { ...PRIVATE, git }); expect(rc.ok).toBe(true); expect(raced).toBe(2);
  expect(inBare(remote, "projects/rival-1234567890.md")).not.toBeNull(); expect(inBare(remote, "projects/other-1234567890.md")).not.toBeNull(); expect(rel(c, "projects/rival-1234567890.md")).toBe(PROJ);
});

test("syok memory sync from the command line, with a repository in ~/.syok/settings.json", () => {
  const remote = bare(); const home = tmpDir("syok-home-"); const memdir = join(tmpDir("syok-m-"), "memory"); mkdirSync(join(home, ".syok"), { recursive: true }); mkdirSync(memdir);
  writeFileSync(join(memdir, "me.md"), ME);
  const none = cli(["memory", "sync"], { HOME: home, USERPROFILE: home, SYOK_MEMORY_DIR: memdir }); expect(none.status).toBe(1); expect(none.stderr).toContain("memorySyncRepo");
  writeFileSync(join(home, ".syok", "settings.json"), JSON.stringify({ memorySyncRepo: remote }));
  const ok = cli(["memory", "sync"], { HOME: home, USERPROFILE: home, SYOK_MEMORY_DIR: memdir }); expect(ok.stderr).toBe(""); expect(ok.status).toBe(0); expect(ok.stdout).toContain("Sent 1"); expect(inBare(remote, "me.md")).toBe(ME);
  const shown = cli(["memory"], { HOME: home, USERPROFILE: home, SYOK_MEMORY_DIR: memdir }, "", tmpDir()); expect(shown.status).toBe(0); // the old commands still work
});

// ---------- 2. sessions / tabs ----------
const chat = (root: string, text: string, n = 2) => { const id = newSessionId(); saveSession(root, { id, model: "m", mode: "ask", messages: Array.from({ length: n }, (_, i) => ({ role: i % 2 ? "assistant" : "user", content: i % 2 ? "ok" : "Task: " + text } as any)) }); return id; };
const deadPid = () => spawnSync(process.execPath, ["-e", "0"]).pid!;

test("running chats are marked while their process is alive, and only then", () => {
  const root = tmpProject({}); const a = chat(root, "first"), b = chat(root, "second");
  expect(rowsOf(root).every((r) => r.pid === 0)).toBe(true);
  markRunning(root, a); expect(runningPid(root, a)).toBe(process.pid); const rows = rowsOf(root, a); expect(rows.find((r) => r.id === a)!.mine).toBe(true); expect(renderRows(rows)).toContain("[this chat]");
  const other = rowsOf(root, b).find((r) => r.id === a)!; expect(other.mine).toBe(false); expect(renderRows(rowsOf(root, b))).toContain("running pid " + process.pid);
  markRunning(root, b, deadPid()); expect(runningPid(root, b)).toBe(0); // the program is gone: not running
  clearRunning(root, a, process.pid + 1); expect(runningPid(root, a)).toBe(process.pid); // only its owner clears the marker
  clearRunning(root, a); expect(runningPid(root, a)).toBe(0);
  expect(listSessions(root).length).toBe(2); // markers never show up as chats
  const unsaved = newSessionId(); markRunning(root, unsaved); expect(rowsOf(root, "x").some((r) => r.id === unsaved && r.title === "(not saved yet)")).toBe(true); clearRunning(root, unsaved);
  markRunning(root, "../../etc/evil"); expect(existsSync(join(root, ".syok", "sessions", "../../etc/evil.run"))).toBe(false); // names that are not Syok's are ignored
});

test("closing a chat removes it, but not one that is open", () => {
  const root = tmpProject({}); const a = chat(root, "keep"), b = chat(root, "drop"); const rows = rowsOf(root); const nb = rows.find((r) => r.id === b)!.n, na = rows.find((r) => r.id === a)!.n;
  markRunning(root, a); expect(closeSession(root, na, "other").message).toContain("open in another terminal"); expect(closeSession(root, na, a).message).toContain("the chat you are in");
  const done = closeSession(root, nb, a); expect(done.ok).toBe(true); expect(listSessions(root).map((s) => s.id)).toEqual([a]); expect(closeSession(root, 9).ok).toBe(false);
});

test("/sessions in a chat: list, switch by number, new, close", () => {
  const root = tmpProject({}); const a = chat(root, "alpha task"); const b = chat(root, "beta task"); const mine = newSessionId();
  const list = chatSessionsCommand(root, [], mine); expect(list.text).toContain("alpha task"); expect(list.text).toContain("beta task"); expect(list.text).toContain("/sessions new");
  const n = rowsOf(root).find((r) => r.id === a)!.n; const sw = chatSessionsCommand(root, [String(n)], mine); expect(sw.switchTo?.id).toBe(a); expect(sw.switchTo?.messages.length).toBe(2);
  expect(chatSessionsCommand(root, ["switch", String(n)], mine).switchTo?.id).toBe(a);
  expect(chatSessionsCommand(root, ["new"], mine).fresh).toBe(true); expect(chatSessionsCommand(root, ["99"], mine).text).toContain("no chat number 99"); expect(chatSessionsCommand(root, ["zzz"], mine).text).toContain("Use:");
  markRunning(root, b, process.pid); expect(chatSessionsCommand(root, [String(rowsOf(root).find((r) => r.id === b)!.n)], mine).text).toContain("another terminal"); clearRunning(root, b);
  const nb = rowsOf(root).find((r) => r.id === b)!.n; expect(chatSessionsCommand(root, ["close", String(nb)], mine).text).toContain("Closed"); expect(loadSession(root, b)).toBeNull();
});

test("the tabs view: open by number, new, close, quit; bad input is explained, end of input leaves", async () => {
  const root = tmpProject({}); const a = chat(root, "alpha task"); chat(root, "beta task"); const out: string[] = []; const opened: Array<string | null> = [];
  const script = ["", "banana", "7", "1", "new", "close 2", "close x", "r"]; // then end of input
  await tabsLoop(root, { readLine: async () => script.length ? script.shift()! : null, print: (s) => out.push(s), openChat: async (id) => { opened.push(id); } });
  const all = out.join("\n"); expect(all).toContain("alpha task"); expect(all).toContain("Not understood"); expect(all).toContain("no chat number 7"); expect(all).toContain("Closed and removed"); expect(all).toContain("Say which: close 3");
  expect(opened.length).toBe(2); expect(opened[1]).toBeNull(); expect(listSessions(root).length).toBe(1);
  const out2: string[] = []; const left = listSessions(root)[0].id; markRunning(root, left, process.pid); const s2 = ["1", "q"]; let n = 0;
  await tabsLoop(root, { readLine: async () => s2.shift() ?? null, print: (s) => out2.push(s), openChat: async () => { n++; } }); expect(n).toBe(0); expect(out2.join("\n")).toContain("open in another terminal");
});

test("syok sessions marks a chat that is open; syok tabs works on piped input in a plain terminal", () => {
  const root = tmpProject({}); const a = chat(root, "list me please"); markRunning(root, a, process.pid);
  const ls = cli(["sessions", "--cwd", root]); expect(ls.status).toBe(0); expect(ls.stdout).toContain("list me please"); expect(ls.stdout).toContain("running pid " + process.pid);
  const t = cli(["tabs", "--cwd", root], {}, "close 1\nzzz\n7\nq\n"); expect(t.status).toBe(0); expect(t.stdout).toContain("open in another terminal"); expect(t.stdout).toContain("Not understood"); expect(t.stdout).toContain("no chat number 7");
  clearRunning(root, a); const t2 = cli(["tabs", "--cwd", root], {}, "close 1\nq\n"); expect(t2.stdout).toContain("Closed and removed"); expect(listSessions(root).length).toBe(0);
  const t3 = cli(["tabs", "--cwd", root], {}, ""); expect(t3.status).toBe(0); expect(t3.stdout).toContain("No saved chats yet"); // end of input leaves cleanly
});

test("a chat run leaves its marker only while it runs, and syok tabs can reopen a saved chat in this terminal", () => {
  const root = tmpProject({}); const a = chat(root, "reopen me");
  const spawnLog: string[][] = []; // the real tabs command, with the chat launcher replaced
  const r = spawnSync(process.execPath, ["-e", `const {tabsCommand}=await import(${JSON.stringify(join(import.meta.dir, "..", "src", "sessions-view.ts"))}); await tabsCommand(${JSON.stringify(root)}, {exec:"x",script:"y"}, (a)=>console.log("OPEN "+JSON.stringify(a)));`, "--input-type=module"], { encoding: "utf8", input: "1\nnew\nq\n" });
  void spawnLog; expect(r.stdout).toContain(`OPEN ["--resume","${a}","--cwd",${JSON.stringify(root)}]`); expect(r.stdout).toContain(`OPEN ["--cwd",${JSON.stringify(root)}]`);
  const none = rowsOf(root).filter((x) => x.pid); expect(none).toEqual([]);
});

// ---------- 3. voice ----------
const bin = (dir: string, name: string, body: string) => { const p = join(dir, name); writeFileSync(p, "#!/bin/sh\n" + body + "\n"); chmodSync(p, 0o755); };
const FAKE_REC = 'for a in "$@"; do case "$a" in *.wav) F="$a";; esac; done\nhead -c 4000 /dev/zero > "$F"\ntrap \'kill $P 2>/dev/null; exit 0\' INT TERM\nsleep 30 & P=$!; wait $P';
const FAKE_REC_QUICK = 'for a in "$@"; do case "$a" in *.wav) F="$a";; esac; done\nhead -c 4000 /dev/zero > "$F"';
const tools = (opt: { rec?: string; whisper?: "cpp" | "py"; say?: string } = {}) => {
  const d = tmpDir("syok-bin-"); for (const n of ["sleep", "head"]) { const w = Bun.which(n); if (w) symlinkSync(w, join(d, n)); } if (opt.rec !== "none") bin(d, "rec", opt.rec || FAKE_REC);
  if (opt.whisper === "cpp") bin(d, "whisper-cli", `echo "$@" > "${d}/whisper-args"\necho " ${opt.say ?? "  hello syok, add a test"} "`);
  if (opt.whisper === "py") bin(d, "whisper", `for a in "$@"; do last="$a"; done; echo "$@" > "${d}/whisper-args"; OUT=""; while [ $# -gt 0 ]; do [ "$1" = "--output_dir" ] && OUT="$2"; shift; done; echo "${opt.say ?? "from python whisper"}" > "$OUT/speech.txt"`);
  return d;
};
const model = () => { const h = tmpDir("syok-vh-"); const m = join(h, "ggml-base.bin"); writeFileSync(m, "x"); return m; };
const envOf = (d: string, extra: Record<string, string> = {}) => ({ PATH: d, ...extra });
const io = (answers: string[], enterAfterMs = 50) => { const out: string[] = []; return { out, io: { ask: async (q: string) => { out.push("? " + q); return answers.shift() ?? ""; }, print: (s: string) => { out.push(s); }, enter: (sig: AbortSignal) => new Promise<void>((ok, no) => { const t = setTimeout(ok, enterAfterMs); sig.addEventListener("abort", () => { clearTimeout(t); no(new Error("x")); }, { once: true }); }) } }; };
const voiceTmps = () => readdirSync(tmpdir()).filter((x) => x.startsWith("syok-voice-")).length;

test.skipIf(win)("voice: record, transcribe locally, show the text, use it after a yes", async () => {
  const d = tools({ whisper: "cpp" }); const before = voiceTmps(); const h = io([""]);
  const text = await voiceMessage(h.io, { env: envOf(d, { SYOK_WHISPER_MODEL: model() }), seconds: 5 });
  expect(text).toBe("hello syok, add a test"); expect(h.out.join("\n")).toContain("I heard:\n  hello syok, add a test"); expect(h.out.join("\n")).toContain("Use this as your message?");
  expect(readFileSync(join(d, "whisper-args"), "utf8")).toContain("-nt"); expect(voiceTmps()).toBe(before); // the recording is deleted
});
test.skipIf(win)("voice: no discards, edit replaces, silence says so, the python whisper works too", async () => {
  const env = (d: string) => envOf(d, { SYOK_WHISPER_MODEL: model() });
  const d = tools({ whisper: "cpp" });
  expect(await voiceMessage(io(["n"]).io, { env: env(d) })).toBe(""); expect(await voiceMessage(io(["maybe", "y"]).io, { env: env(d) })).toBe("hello syok, add a test");
  expect(await voiceMessage(io(["e", "  fix the build  "]).io, { env: env(d) })).toBe("fix the build");
  const quiet = tools({ whisper: "cpp", say: "[BLANK_AUDIO] (music)" }); const hq = io([]); expect(await voiceMessage(hq.io, { env: env(quiet) })).toBe(""); expect(hq.out.join("\n")).toContain("No words were heard");
  const py = tools({ whisper: "py", say: "from python whisper" }); expect(await voiceMessage(io([""]).io, { env: envOf(py) })).toBe("from python whisper");
});
test.skipIf(win)("voice: a recorder that stops by itself works without pressing Enter, and a dead microphone is explained", async () => {
  const d = tools({ rec: FAKE_REC_QUICK, whisper: "cpp" }); const h = io([""], 60000);
  expect(await voiceMessage(h.io, { env: envOf(d, { SYOK_WHISPER_MODEL: model() }) })).toBe("hello syok, add a test");
  const dead = tools({ rec: "echo no microphone >&2; exit 3", whisper: "cpp" }); const h2 = io([]); expect(await voiceMessage(h2.io, { env: envOf(dead, { SYOK_WHISPER_MODEL: model() }) })).toBe(""); expect(h2.out.join("\n")).toContain("Nothing was recorded: no microphone");
  const broken = tools({ whisper: "cpp" }); bin(broken, "whisper-cli", "echo model corrupt >&2; exit 1"); const h3 = io([]); expect(await voiceMessage(h3.io, { env: envOf(broken, { SYOK_WHISPER_MODEL: model() }) })).toBe(""); expect(h3.out.join("\n")).toContain("speech-to-text program failed: model corrupt");
});
test("voice: with nothing installed it prints clear install steps and records nothing", async () => {
  const empty = tmpDir("syok-bin-"); const h = io([]); expect(await voiceMessage(h.io, { env: { PATH: empty } })).toBe("");
  const t = h.out.join("\n"); expect(t).toContain("brew install sox"); expect(t).toContain("pip install openai-whisper"); expect(t).toContain("never uploads audio"); expect(t).toBe(describeSetup(voiceSetup({ PATH: empty })));
  if (!win) { const only = tools({ whisper: "cpp" }); bin(only, "x", ""); const nomodel = voiceSetup({ PATH: only, HOME: tmpDir() } as any, "", tmpDir()); expect(nomodel.problems.join(" ")).toContain("no model file"); const norec = tools({ rec: "none", whisper: "py" }); expect(voiceSetup({ PATH: norec }).problems.join(" ")).toContain("No recorder"); }
  expect(INSTALL_STEPS).toContain("~/.syok/models");
});
test("voice: the commands used, and the program never sends audio anywhere", () => {
  const rec = { kind: "sox" as const, path: "/u/rec" }; expect(recordCommand(rec, "/t/a.wav", 9).args).toEqual(["-q", "-r", "16000", "-c", "1", "-b", "16", "/t/a.wav", "trim", "0", "9"]);
  expect(recordCommand({ kind: "arecord", path: "/u/arecord" }, "/t/a.wav", 9).args).toContain("-d"); const ff = recordCommand({ kind: "ffmpeg", path: "/u/ffmpeg" }, "/t/a.wav", 9, "linux"); expect(ff.args.join(" ")).toContain("-f alsa -i default"); expect(recordCommand({ kind: "ffmpeg", path: "f" }, "a", 3, "darwin").args.join(" ")).toContain("avfoundation");
  expect(transcribeCommand({ kind: "whisper-cpp", path: "w" }, "/t/a.wav", "/m/ggml-base.bin", "/t", "en").args).toEqual(["-m", "/m/ggml-base.bin", "-f", "/t/a.wav", "-nt", "-np", "-l", "en"]);
  expect(cleanTranscript(" [BLANK_AUDIO] hello  (music) there ")).toBe("hello there");
  const src = readFileSync(join(import.meta.dir, "..", "src", "voice.ts"), "utf8").replace(/^\s*\/\/.*$/gm, "");
  expect(src).not.toMatch(/fetch\(|https?:\/\/|node:https?|node:net|WebSocket|Bun\.serve|XMLHttpRequest|curl|wget/);
});
test("syok --voice outside a terminal says what is missing, or that it needs a terminal", () => {
  const empty = tmpDir("syok-bin-"); const r = cli(["--voice"], { PATH: empty }); expect(r.status).toBe(2); expect(r.stderr).toContain("brew install sox"); expect(r.stdout).not.toContain("No task given");
  if (!win) { const d = tools({ whisper: "py" }); const r2 = cli(["--voice"], { PATH: d }); expect(r2.status).toBe(2); expect(r2.stderr).toContain("needs a terminal"); }
  expect(cli(["--help"]).stdout).toContain("/voice");
});
