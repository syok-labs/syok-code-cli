// Links that lead out of the project folder: the file tools do not go through them (src/links.ts).
import { test, expect } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { makeCtx, runTool } from "../src/tools.ts";
import { allowWorkerLinks, leadsOutside } from "../src/links.ts";
import { DEFAULT } from "../src/profiles.ts";
import { spawnSync } from "node:child_process";
import { hasProgram } from "../src/checks.ts";
import { runParallel } from "../src/parallel.ts";
import { tmpProject } from "./helpers.ts";

const SECRET = "my-private-line-4711";
const away = () => { const d = mkdtempSync(join(tmpdir(), "syok-away-")); writeFileSync(join(d, "private.txt"), SECRET + "\n"); writeFileSync(join(d, "private.ts"), "export function " + "hiddenThing() { return 1; }\n"); return d; };
const can = (() => { try { const d = mkdtempSync(join(tmpdir(), "syok-l-")); symlinkSync(d, join(d, "x"), "junction"); writeFileSync(join(d, "f"), ""); symlinkSync(join(d, "f"), join(d, "y")); return true; } catch { return false; } })(); // Windows without developer mode cannot make file links

test.if(can)("reading, searching, outlining and editing do not go through a link out of the project, and nobody is asked about it", async () => {
  const out = away(), d = tmpProject({ "a.ts": "export const a = 1;\n" }); let asked = 0;
  symlinkSync(join(out, "private.txt"), join(d, "notes.txt")); symlinkSync(join(out, "private.ts"), join(d, "code.ts")); symlinkSync(out, join(d, "docs"), "junction"); symlinkSync(join(out, "new.txt"), join(d, "later.txt"));
  const c = makeCtx(d, "ask", async () => { asked++; return true; }, {} as any, DEFAULT), run = (n: string, a: any) => runTool(c, n, a);
  for (const [n, a] of [["read_file", { path: "notes.txt" }], ["read_file", { path: "docs/private.txt" }], ["list_files", { path: "docs" }], ["search", { pattern: "private", path: "docs" }], ["search", { pattern: "private", path: "notes.txt" }], ["outline", { path: "code.ts" }], ["find_symbol", { name: "hiddenThing", path: "docs" }], ["lsp", { action: "symbols", path: "code.ts" }],
    ["write_file", { path: "notes.txt", content: "x" }], ["write_file", { path: "docs/new.txt", content: "x" }], ["write_file", { path: "later.txt", content: "x" }], ["edit_file", { path: "notes.txt", old_text: SECRET, new_text: "x" }]] as [string, any][]) {
    const r = await run(n, a); expect([n, a.path, /link to a place outside/.test(r), r.includes(SECRET)]).toEqual([n, a.path, true, false]);
  }
  for (const r of [await run("search", { pattern: "private-line|hiddenThing" }), await run("find_symbol", { name: "hiddenThing" }), await run("find_files", { pattern: "*.txt" })]) expect(r).not.toMatch(/4711|code\.ts|notes\.txt|docs/);
  expect(asked).toBe(0); expect(readFileSync(join(out, "private.txt"), "utf8")).toBe(SECRET + "\n"); expect(existsSync(join(out, "new.txt"))).toBe(false);
  expect(await run("read_file", { path: "a.ts" })).toContain("export const a");
});
test.if(can)("links inside the project, and a project folder that is itself a link, work as before", async () => {
  const d = tmpProject({ "real/a.txt": "hello\n" }); symlinkSync(join(d, "real"), join(d, "linked"), "junction"); symlinkSync(join(d, "real", "a.txt"), join(d, "b.txt"));
  const via = join(mkdtempSync(join(tmpdir(), "syok-via-")), "p"); symlinkSync(d, via, "junction");
  for (const root of [d, via]) {
    const c = makeCtx(root, "auto", async () => true, {} as any, DEFAULT);
    expect(await runTool(c, "read_file", { path: "linked/a.txt" })).toContain("hello"); expect(await runTool(c, "read_file", { path: "b.txt" })).toContain("hello");
    expect(await runTool(c, "write_file", { path: "linked/new/deep.txt", content: "made" })).toContain("Wrote");
  }
  expect(readFileSync(join(d, "real/new/deep.txt"), "utf8")).toBe("made");
});
test.if(can)("a package of a larger repository may read what it links to there, but not write it; and nothing beyond the repository", async () => {
  const out = away(), repo = tmpProject({ ".git/HEAD": "ref: x\n", "packages/app/a.ts": "x\n", "packages/lib/index.d.ts": "export declare const lib: 1;\n" }), app = join(repo, "packages/app");
  mkdirSync(join(app, "node_modules")); symlinkSync(join(repo, "packages/lib"), join(app, "node_modules/lib"), "junction"); symlinkSync(out, join(app, "node_modules/evil"), "junction");
  const c = makeCtx(app, "auto", async () => true, {} as any, DEFAULT);
  expect(await runTool(c, "read_file", { path: "node_modules/lib/index.d.ts" })).toContain("declare const lib");
  expect(await runTool(c, "write_file", { path: "node_modules/lib/index.d.ts", content: "x" })).toContain("outside the project folder");
  expect(await runTool(c, "read_file", { path: "node_modules/evil/private.txt" })).toContain("outside the project folder");
});
test.if(can)("a home folder kept in git does not open itself to every project in it; a worker's linked packages stay readable", () => {
  const home = realpathSync(tmpProject({ ".git/HEAD": "x", "keys/id.txt": SECRET, "code/p/a.txt": "x", "other/node_modules/x/i.js": "1" })), p = join(home, "code/p"); symlinkSync(join(home, "keys"), join(p, "k"), "junction"); symlinkSync(join(home, "other/node_modules"), join(p, "node_modules"), "junction");
  const out = (f: string, writing = false) => leadsOutside(p, join(p, f), writing, home);
  expect(out("k/id.txt")).toBe(true); expect(out("a.txt")).toBe(false); expect(out("node_modules/x/i.js")).toBe(true);
  allowWorkerLinks(p, join(home, "other/node_modules"), home); expect(out("k/id.txt")).toBe(true); expect(out("node_modules/x/i.js")).toBe(false); expect(out("node_modules/x/i.js", true)).toBe(true);
});
test.if(can)("a link whose target does not exist yet counts by the place it points at", () => {
  const d = tmpProject({ "a.txt": "x" }), out = away(); const l = (n: string, to: string) => { symlinkSync(to, join(d, n)); return leadsOutside(d, join(d, n), true); };
  expect(l("in", "made/later.txt")).toBe(false); expect(l("abs", join(out, "later.txt"))).toBe(true); expect(l("up", "../later.txt")).toBe(true); expect(l("viaIn", "up")).toBe(true); expect(l("loop", "loop")).toBe(true);
});
test.if(can && hasProgram("git"))("a parallel worker reads a package of the same workspace and an installed one, as the main project does", async () => {
  const d = tmpProject({ ".gitignore": "node_modules\n", "packages/lib/index.ts": "export const lib = 1;\n", "node_modules/dep/i.js": "dep\n" }); mkdirSync(join(d, "node_modules/@a")); symlinkSync("../../packages/lib", join(d, "node_modules/@a/lib"), "junction");
  for (const a of [["init", "-q"], ["add", "-A"], ["-c", "user.name=t", "-c", "user.email=t@t", "commit", "-qm", "x"]]) spawnSync("git", a, { cwd: d });
  const got: string[] = [], ctx = makeCtx(d, "auto", async () => true, {} as any, DEFAULT);
  await runParallel({ ctx, tasks: ["one", "two"].map((name) => ({ name, task: name })) as any, limit: 2, runWorker: async (root: string) => { const c = makeCtx(root, "auto", async () => true, {} as any, DEFAULT); got.push(await runTool(c, "read_file", { path: "node_modules/@a/lib/index.ts" }), await runTool(c, "read_file", { path: "node_modules/dep/i.js" }), await runTool(c, "write_file", { path: "node_modules/@a/lib/index.ts", content: "y" })); return { text: "ok" } as any; } } as any);
  expect(got.length).toBe(6); for (let i = 0; i < 6; i += 3) { expect(got[i]).toContain("lib = 1"); expect(got[i + 1]).toContain("dep"); expect(got[i + 2]).toContain("outside the project folder"); }
});
