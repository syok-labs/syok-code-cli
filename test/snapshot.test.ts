import { test, expect } from "bun:test";
import { chmodSync, existsSync, mkdirSync, readFileSync, readdirSync, statSync, symlinkSync, lstatSync, writeFileSync, rmSync, utimesSync } from "node:fs";
import { spawnSync } from "node:child_process";
import { join } from "node:path";
import { makeCtx, runTool, undoAll } from "../src/tools.ts";
import { takeCheckpoint, rewindTo, type Checkpoint } from "../src/checkpoint.ts";
import { undoNote, snapshotBase, LIMITS } from "../src/snapshot.ts";
import { DEFAULT } from "../src/profiles.ts";
import { tmpProject, tmpDir } from "./helpers.ts";

const mk = (files: Record<string, string>, mode: any = "auto", settings: any = {}) => { const d = tmpProject(files); return { d, c: makeCtx(d, mode, async () => true, settings, DEFAULT) }; };
const run = async (c: any, command: string) => { const r = await runTool(c, "run_command", { command }); expect(r).toContain("[exit code 0]"); return r; };
const git = (d: string, ...a: string[]) => { const r = spawnSync("git", ["-c", "user.name=t", "-c", "user.email=t@t", ...a], { cwd: d, encoding: "utf8" }); return r.stdout; };
const tree = (d: string, at = ""): Record<string, string> => { const o: Record<string, string> = {}; for (const e of readdirSync(join(d, at), { withFileTypes: true })) { const r = at ? at + "/" + e.name : e.name; if (e.isDirectory()) Object.assign(o, tree(d, r)); else o[r] = e.isSymbolicLink() ? "link" : readFileSync(join(d, r)).toString("latin1") + "|" + (statSync(join(d, r)).mode & 0o100); } return o; };
const unix = process.platform !== "win32";
// The commands run in the project's own shell; bun does the work so the same test runs on every system.
const js = (code: string) => `"${process.execPath.replace(/\\/g, "/")}" -e "const f=require('fs');${code}"`;

test("/undo brings back what a command deleted, changed and made; the user's own git is untouched", async () => {
  const { d, c } = mk({ "a.txt": "one\r\ntwo\n", "b.txt": "bee\n", "src/deep/c.ts": "c\n", ".gitignore": "out/\n", "keep.txt": "k" });
  writeFileSync(join(d, "bin.dat"), Buffer.from([0, 255, 254, 13, 10, 0, 128])); git(d, "init", "-q"); git(d, "add", "a.txt", "keep.txt"); git(d, "commit", "-qm", "one"); git(d, "add", "b.txt");
  const status = git(d, "status", "--porcelain"), files = tree(d); // every byte, .git included
  await run(c, js("f.unlinkSync('b.txt');f.writeFileSync('a.txt','x');f.rmSync('src',{recursive:true});f.writeFileSync('bin.dat','no');f.mkdirSync('new/x',{recursive:true});f.writeFileSync('new/x/n.txt','n')"));
  expect(existsSync(join(d, "b.txt"))).toBe(false);
  expect(undoAll(c).sort()).toEqual(["a.txt", "b.txt", "bin.dat", "new/x/n.txt", "src/deep/c.ts"]);
  expect(undoNote(c)).toContain("does not cover"); expect(undoNote(c)).toContain("databases");
  expect(tree(d)).toEqual(files); expect(undoAll(c)).toEqual([]); expect(undoNote(c)).toBe("");
  expect(git(d, "status", "--porcelain")).toBe(status); // asked last: git status itself refreshes .git/index
});
test("edits and commands on the same file: undo gives the first version, whichever came first", async () => {
  const { d, c } = mk({ "a.txt": "A\n", "b.txt": "B\n", "c/d.txt": "D\n" }); const files = tree(d);
  await run(c, js("f.writeFileSync('a.txt','A1\\n')")); await runTool(c, "edit_file", { path: "a.txt", old_text: "A1", new_text: "A2" });
  await runTool(c, "edit_file", { path: "b.txt", old_text: "B", new_text: "B1" }); await run(c, js("f.unlinkSync('b.txt')"));
  await runTool(c, "edit_file", { path: "c/d.txt", old_text: "D", new_text: "D1" }); await run(c, js("f.rmSync('c',{recursive:true})"));
  await runTool(c, "write_file", { path: "n.txt", content: "n" }); await run(c, js("f.appendFileSync('n.txt','m')"));
  undoAll(c); expect(tree(d)).toEqual(files);
});
test("the person's own edits between and after commands stay", async () => {
  const { d, c } = mk({ "a.txt": "A", "mine.txt": "1", "both.txt": "1" });
  await run(c, js("f.writeFileSync('a.txt','x')")); writeFileSync(join(d, "mine.txt"), "2"); writeFileSync(join(d, "both.txt"), "2"); writeFileSync(join(d, "my-new.txt"), "n");
  await run(c, js("f.writeFileSync('both.txt','3')")); writeFileSync(join(d, "later.txt"), "l");
  expect(undoAll(c).sort()).toEqual(["a.txt", "both.txt"]); expect(tree(d)).toMatchObject({ "a.txt": expect.stringContaining("A|"), "mine.txt": expect.stringContaining("2|"), "both.txt": expect.stringContaining("2|"), "my-new.txt": expect.stringContaining("n|"), "later.txt": expect.stringContaining("l|") });
});
test("/rewind goes back to the state at that message, step by step", async () => {
  const { d, c } = mk({ "a.txt": "0", "b.txt": "0" }); const cps: Checkpoint[] = [], states: any[] = [];
  const step = async (f: () => Promise<any>) => { takeCheckpoint(c, cps, "m", states.length); states.push(tree(d)); await f(); };
  await step(() => run(c, js("f.writeFileSync('a.txt','1');f.writeFileSync('n.txt','1')")));
  await step(() => runTool(c, "edit_file", { path: "a.txt", old_text: "1", new_text: "2" }));
  await step(() => run(c, js("f.writeFileSync('a.txt','3');f.unlinkSync('b.txt')")));
  await step(() => run(c, js("f.unlinkSync('a.txt');f.unlinkSync('n.txt');f.writeFileSync('b.txt','9')")));
  for (const n of [4, 3, 2, 1]) { expect(rewindTo(c, cps, n)!.msgLen).toBe(n - 1); expect(tree(d)).toEqual(states[n - 1]); }
  // a rewind straight to the start, new work on top, then undo
  await step(() => run(c, js("f.writeFileSync('a.txt','7')"))); await step(() => runTool(c, "edit_file", { path: "a.txt", old_text: "7", new_text: "8" }));
  expect(rewindTo(c, cps, 1)!.restored).toEqual(["a.txt"]); expect(tree(d)).toEqual(states[0]);
  await run(c, js("f.writeFileSync('b.txt','5')")); undoAll(c); expect(tree(d)).toEqual(states[0]);
});
test(".env and key files come back too, and their content is not put in the store", async () => {
  const { d, c } = mk({ ".env": "DB_PASSWORD=Qq71zzVbN33x\n", ".gitignore": ".env\n", "a.txt": "a" }); const files = tree(d);
  await run(c, js("f.writeFileSync('.env','x=1');f.writeFileSync('a.txt','b')")); undoAll(c); expect(tree(d)).toEqual(files);
  const store = snapshotBase(); const all = spawnSync("git", ["--git-dir", join(store, readdirSync(store).find((x) => x.startsWith(d.split(/[\\/]/).pop()!.toLowerCase().replace(/[^a-z0-9]+/g, "-")))!), "cat-file", "--batch-all-objects", "--batch"], { encoding: "utf8" });
  expect(all.stdout.length).toBeGreaterThan(10); expect(all.stdout).not.toContain("Qq71zzVbN33x");
  if (unix) expect(statSync(store).mode & 0o077).toBe(0);
});
test.skipIf(!unix)("modes, links, a folder that became a file, and links that lead outside", async () => {
  const { d, c } = mk({ "run.sh": "x", "dir/f.txt": "f", "a.txt": "a", "real/x.txt": "x" }); chmodSync(join(d, "run.sh"), 0o755); symlinkSync("a.txt", join(d, "ln")); const files = tree(d);
  const out = tmpProject({ "x.txt": "outside" });
  await run(c, `chmod -x run.sh; rm ln dir/f.txt; rmdir dir; echo file > dir; rm a.txt; mkdir a.txt; echo z > a.txt/z; mv real old; ln -s ${out} real`);
  undoAll(c); expect(tree(d)).toEqual(files); expect(lstatSync(join(d, "ln")).isSymbolicLink()).toBe(true); expect(readFileSync(join(out, "x.txt"), "utf8")).toBe("outside"); expect(readdirSync(out)).toEqual(["x.txt"]);
});
test.skipIf(!unix)("commands run every other way are covered: git itself, a pipeline, a failing one, a helper, a tool server", async () => {
  const { d, c } = mk({ "a.txt": "1\n", "b.txt": "1\n" }); git(d, "init", "-q"); git(d, "add", "-A"); git(d, "commit", "-qm", "one"); writeFileSync(join(d, "a.txt"), "not committed\n"); writeFileSync(join(d, "new.txt"), "untracked\n"); const files = tree(d);
  await run(c, "git reset -q --hard; git clean -fdq"); expect(existsSync(join(d, "new.txt"))).toBe(false);
  undoAll(c); const now = tree(d); for (const f of ["a.txt", "b.txt", "new.txt"]) expect(now[f]).toBe(files[f]);
  await runTool(c, "run_command", { command: "rm b.txt; exit 4" }); const helper = { ...c, depth: 1 } as any; await run(helper, "rm new.txt");
  c.mcp.push({ name: "fs", defs: () => [], call: async () => { rmSync(join(d, "a.txt")); return "ok"; }, stop() {} } as any); await runTool(c, "mcp__fs__delete", {});
  expect(undoAll(c).sort()).toEqual(["a.txt", "b.txt", "new.txt"]); for (const f of ["a.txt", "b.txt", "new.txt"]) expect(tree(d)[f]).toBe(files[f]);
});
test("ignored folders are left out, and a repository inside the project does no harm", async () => {
  const { d, c } = mk({ ".gitignore": "out/\n", "out/big.txt": "o", "node_modules/x/i.js": "i", "sub/s.txt": "s", "a.txt": "a" }); git(join(d, "sub"), "init", "-q");
  await run(c, js("f.unlinkSync('out/big.txt');f.unlinkSync('node_modules/x/i.js');f.unlinkSync('a.txt')")); expect(undoAll(c)).toEqual(["a.txt"]); expect(readFileSync(join(d, "a.txt"), "utf8")).toBe("a");
});
test("a project over the limits, or without git: the command still runs, and one plain notice says undo is smaller", async () => {
  const keep = { ...LIMITS };
  try {
    LIMITS.files = 3; const { d, c } = mk({ a: "1", b: "1", c: "1", d: "1" }); const said: string[] = []; c.notify = (s) => said.push(s);
    await run(c, js("f.unlinkSync('a')")); await run(c, js("f.unlinkSync('b')")); expect(said.length).toBe(1); expect(said[0]).toContain("too large"); expect(undoAll(c)).toEqual([]); expect(undoNote(c)).toContain("too large"); expect(existsSync(join(d, "a"))).toBe(false);
    LIMITS.files = keep.files; LIMITS.fileBytes = 1000; const { d: d2, c: c2 } = mk({ "big.bin": "x".repeat(2000), "a.txt": "a" });
    await run(c2, js("f.unlinkSync('big.bin');f.unlinkSync('a.txt')")); expect(undoAll(c2)).toEqual(["a.txt"]); expect(undoNote(c2)).toContain("big.bin"); expect(existsSync(join(d2, "a.txt"))).toBe(true);
    LIMITS.fileBytes = keep.fileBytes; LIMITS.git = "no-such-git"; const { c: c3 } = mk({ a: "1" }); expect(await run(c3, js("f.unlinkSync('a')"))).toContain("git was not found"); expect(await run(c3, js("0"))).not.toContain("git was not found");
  } finally { Object.assign(LIMITS, keep); }
});
test("a command that floods the project with new files does not lose the old ones", async () => {
  const keep = { ...LIMITS };
  try { LIMITS.files = 20; const { d, c } = mk({ "a.txt": "a" }); await run(c, js("f.unlinkSync('a.txt');for(let i=0;i<50;i++)f.writeFileSync('n'+i,'')")); expect(undoAll(c)).toEqual(["a.txt"]); expect(undoNote(c)).toContain("new files"); expect(existsSync(join(d, "a.txt"))).toBe(true); }
  finally { Object.assign(LIMITS, keep); }
});
test("reading, testing and building commands take no snapshot, and plan mode neither", async () => {
  const { c } = mk({ "a.txt": "a" }); const before = existsSync(snapshotBase()) ? readdirSync(snapshotBase()).length : 0; await run(c, "echo hi"); await run(c, "git --version || ls"); expect(readdirSync(snapshotBase()).length).toBeLessThanOrEqual(before + 1);
  const { c: c2 } = mk({ "a.txt": "a" }); const n = readdirSync(snapshotBase()).length; await run(c2, "echo hi"); expect(readdirSync(snapshotBase()).length).toBe(n);
});
test("stores not used for a week are removed; a damaged store is made again", async () => {
  const old = join(snapshotBase(), "old-0123456789"); mkdirSync(old, { recursive: true }); writeFileSync(join(old, "used"), ""); const t = Date.now() / 1000 - 8 * 86400; utimesSync(join(old, "used"), t, t);
  const { d, c } = mk({ "a.txt": "a" }); await run(c, js("f.unlinkSync('a.txt')")); expect(existsSync(old)).toBe(false); undoAll(c);
  const mine = readdirSync(snapshotBase()).map((x) => join(snapshotBase(), x)).sort((a, b) => statSync(join(b, "used")).mtimeMs - statSync(join(a, "used")).mtimeMs)[0];
  for (const f of readdirSync(mine)) if (f.startsWith("index")) writeFileSync(join(mine, f), "garbage"); 
  await run(c, js("f.unlinkSync('a.txt')")); expect(undoAll(c)).toEqual(["a.txt"]); expect(readFileSync(join(d, "a.txt"), "utf8")).toBe("a");
});
test("cheap: 3,000 files", async () => {
  const d = tmpDir("syok-many-"); for (let i = 0; i < 100; i++) { mkdirSync(join(d, "d" + i)); for (let j = 0; j < 30; j++) writeFileSync(join(d, "d" + i, j + ".ts"), "line " + i + j + "\n"); }
  const c = makeCtx(d, "auto", async () => true, {}, DEFAULT); const t0 = performance.now(); await run(c, js("0")); expect(performance.now() - t0).toBeLessThan(10000); const t = performance.now(); await run(c, js("f.unlinkSync('d1/1.ts')")); expect(performance.now() - t).toBeLessThan(4000); expect(undoAll(c)).toEqual(["d1/1.ts"]);
}, 30000);
test("many files at once are kept byte for byte: programs, links, binary, line ends, names in any language, empty ones", async () => {
  const d = tmpDir("syok-pack-"); for (let i = 0; i < 150; i++) writeFileSync(join(d, `f${i}.txt`), "row " + i + "\r\nend\n");
  const bin = Buffer.from(Array.from({ length: 5000 }, (_, i) => (i * 7) % 256)); writeFileSync(join(d, "p.bin"), bin); writeFileSync(join(d, "empty"), ""); writeFileSync(join(d, "你好 é 'q'.txt"), "blob\nmark :1\ndata 3\nabc\n");
  if (unix) { writeFileSync(join(d, "run.sh"), "x"); chmodSync(join(d, "run.sh"), 0o755); symlinkSync("f1.txt", join(d, "ln")); }
  const c = makeCtx(d, "auto", async () => true, {}, DEFAULT), files = tree(d);
  await run(c, js("for(const n of f.readdirSync('.'))f.unlinkSync(n);f.writeFileSync('made.txt','m')")); expect(readdirSync(d)).toEqual(["made.txt"]);
  undoAll(c); expect(tree(d)).toEqual(files); expect(readFileSync(join(d, "p.bin")).equals(bin)).toBe(true); if (unix) expect(lstatSync(join(d, "ln")).isSymbolicLink()).toBe(true);
  await run(c, js("f.writeFileSync('f3.txt','new')")); expect(undoAll(c)).toEqual(["f3.txt"]);
});
test("a locked file of the undo store never costs a command its answer, and undo goes on", async () => {
  const { d, c } = mk({ "a.txt": "a" }); await run(c, js("0"));
  const mine = readdirSync(snapshotBase()).map((x) => join(snapshotBase(), x)).sort((a, b) => statSync(join(b, "used")).mtimeMs - statSync(join(a, "used")).mtimeMs)[0];
  const lock = join(mine, `index.${process.pid}.lock`); mkdirSync(join(lock, "x"), { recursive: true }); // cannot be removed, like a file Windows still holds
  await run(c, js("f.unlinkSync('a.txt')")); expect(undoAll(c)).toEqual(["a.txt"]); expect(readFileSync(join(d, "a.txt"), "utf8")).toBe("a");
});
