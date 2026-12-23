// .syokignore: pattern matching, and the real tool functions on a temporary project.
import { test, expect, afterAll } from "bun:test";
import { writeFileSync, mkdirSync, symlinkSync, readFileSync, existsSync } from "node:fs";
import { join } from "node:path";
import { tmpDir, tmpProject } from "./helpers.ts";
import { loadIgnore, isIgnored, parseIgnore, commandTouchesIgnored } from "../src/ignore.ts";
import { runTool, makeCtx } from "../src/tools.ts";
import { DEFAULT } from "../src/profiles.ts";

const emptyHome = tmpDir("syok-home-");
/** Rules in a project (no global file), case-sensitive so the results are the same on every system. */
const ig = (rules: string, files: Record<string, string> = {}) => loadIgnore(tmpProject({ ".syokignore": rules, ...files }), emptyHome, false);
const yes = (rules: string, path: string, isDir = false) => expect(ig(rules).isIgnored(path, isDir)).toBe(true);
const no = (rules: string, path: string, isDir = false) => expect(ig(rules).isIgnored(path, isDir)).toBe(false);

// ---- pattern matching (gitignore style) ----
test("a plain name matches at any depth", () => { yes("secret.txt", "secret.txt"); yes("secret.txt", "a/b/secret.txt"); no("secret.txt", "secret.txt.bak"); });
test("a name also hides everything inside a folder of that name", () => { yes("private", "private/a.txt"); yes("private", "x/private/y/z.txt"); });
test("comments and blank lines are skipped", () => { no("# secret.txt\n\n   \n", "secret.txt"); yes("# note\nsecret.txt", "secret.txt"); });
test("an escaped # or ! starts a real pattern", () => { yes("\\#file", "#file"); yes("\\!file", "!file"); });
test("* matches inside one name only", () => { yes("*.pem", "key.pem"); yes("*.pem", "a/b/key.pem"); no("*.pem", "key.pem.txt"); no("a*b", "a/b"); yes("a*b", "axxb"); });
test("? matches exactly one character, not a slash", () => { yes("file?.txt", "file1.txt"); no("file?.txt", "file12.txt"); no("a?b", "a/b"); });
test("[abc] and [a-z] character classes", () => { yes("log[0-9].txt", "log7.txt"); no("log[0-9].txt", "logx.txt"); yes("[!a]x", "bx"); no("[!a]x", "ax"); });
test("a trailing / matches folders only", () => { yes("build/", "build", true); yes("build/", "build/out.js"); no("build/", "build", false); });
test("a trailing / does not match a file with that name", () => { no("logs/", "logs"); yes("logs/", "src/logs/a.log"); });
test("a leading / anchors to the project root", () => { yes("/secret.txt", "secret.txt"); no("/secret.txt", "a/secret.txt"); });
test("a slash in the middle anchors too", () => { yes("docs/private.md", "docs/private.md"); no("docs/private.md", "x/docs/private.md"); });
test("** at the start matches any folders", () => { yes("**/keys", "keys", true); yes("**/keys", "a/b/keys/k.txt"); yes("**/foo.txt", "foo.txt"); });
test("/** at the end matches everything inside, not the folder itself", () => { yes("data/**", "data/a.csv"); yes("data/**", "data/x/y/z"); no("data/**", "data", true); no("data/**", "database/a"); });
test("/**/ in the middle matches zero or more folders", () => { yes("a/**/z.txt", "a/z.txt"); yes("a/**/z.txt", "a/b/c/z.txt"); no("a/**/z.txt", "b/a/z.txt"); });
test("! re-includes a file the rules before it hid", () => { yes("*.env\n!example.env", "prod.env"); no("*.env\n!example.env", "example.env"); });
test("the last matching rule wins", () => { yes("!a.txt\na.txt", "a.txt"); no("a.txt\n!a.txt", "a.txt"); });
test("a file inside a hidden folder cannot be re-included (as in git)", () => { yes("secrets/\n!secrets/ok.txt", "secrets/ok.txt"); });
test("a folder can be hidden while one file in it is re-included with a folder pattern", () => { no("secrets/*\n!secrets/ok.txt", "secrets/ok.txt"); yes("secrets/*\n!secrets/ok.txt", "secrets/bad.txt"); });
test("trailing spaces are dropped, escaped ones kept", () => { yes("a.txt   ", "a.txt"); yes("b.txt\\ ", "b.txt "); });
test("Windows line endings work", () => { yes("a.txt\r\nb.txt\r\n", "b.txt"); yes("a.txt\r\nb.txt\r\n", "a.txt"); });
test("a byte-order mark at the start of the file is ignored", () => { yes("\uFEFFsecret.txt", "secret.txt"); });
test("dots and other regex characters in a pattern are literal", () => { no("a.b", "axb"); yes("a+b(1).txt", "a+b(1).txt"); yes("$x", "$x"); });
test("absolute paths inside the project are checked too", () => {
  const d = tmpProject({ ".syokignore": "secret.txt" }); const i = loadIgnore(d, emptyHome, false);
  expect(i.isIgnored(join(d, "secret.txt"))).toBe(true); expect(i.isIgnored(join(d, "other.txt"))).toBe(false);
});
test("paths outside the project are never matched here (the tools refuse those themselves)", () => { no("*", "../outside.txt"); });
test("./ and .. segments are cleaned up before matching", () => { yes("secret.txt", "./a/../secret.txt"); yes("/a/b.txt", "a/./b.txt"); });
test("no .syokignore means nothing is hidden", () => { const i = loadIgnore(tmpProject({ "a.txt": "x" }), emptyHome, false); expect(i.empty).toBe(true); expect(i.isIgnored("a.txt")).toBe(false); });
test("an unreadable .syokignore (a folder with that name) means no rules, not a crash", () => {
  const d = tmpProject({ ".syokignore/x": "1" }); expect(loadIgnore(d, emptyHome, false).isIgnored("a.txt")).toBe(false);
});
test("case-insensitive matching can be switched on (default on Windows and macOS)", () => {
  const d = tmpProject({ ".syokignore": "Secret.TXT" });
  expect(loadIgnore(d, emptyHome, true).isIgnored("secret.txt")).toBe(true); expect(loadIgnore(d, emptyHome, false).isIgnored("secret.txt")).toBe(false);
});
test("the global file ~/.syok/ignore applies, and the project file can re-include", () => {
  const home = tmpDir("syok-home-"); mkdirSync(join(home, ".syok")); writeFileSync(join(home, ".syok", "ignore"), "*.key\n*.pem\n");
  const d = tmpProject({ ".syokignore": "!public.pem\n" }); const i = loadIgnore(d, home, false);
  expect(i.isIgnored("a.key")).toBe(true); expect(i.isIgnored("x/b.pem")).toBe(true); expect(i.isIgnored("public.pem")).toBe(false);
  expect(i.why("a.key")).toBe("~/.syok/ignore");
});
test("why() names the file the deciding rule came from", () => { const i = ig("a.txt"); expect(i.why("a.txt")).toBe(".syokignore"); expect(i.why("b.txt")).toBeNull(); });
test("isIgnored(path) uses the most recently loaded project", () => {
  const d = tmpProject({ ".syokignore": "only-here.txt" }); loadIgnore(d, emptyHome, false);
  expect(isIgnored("only-here.txt")).toBe(true); expect(isIgnored("other.txt")).toBe(false);
});
test("parseIgnore returns nothing for empty text", () => { expect(parseIgnore("").length).toBe(0); expect(parseIgnore("#a\n\n").length).toBe(0); });

// ---- simple shell commands ----
test("cat/head/grep/cp with the path of an ignored file are caught; other commands are not", () => {
  const i = ig("secret.txt\nkeys/", { "keys/a.pem": "k" });
  expect(commandTouchesIgnored(i, "cat secret.txt")).toBe("secret.txt");
  expect(commandTouchesIgnored(i, "echo hi && head -n 3 './keys/a.pem'")).toBe("keys/a.pem");
  expect(commandTouchesIgnored(i, "FOO=1 grep -r x keys")).toBe("keys");
  expect(commandTouchesIgnored(i, "cat a.txt | grep x")).toBeNull();
  expect(commandTouchesIgnored(i, "ls keys")).toBeNull(); // not a reader: documented limit
  expect(commandTouchesIgnored(i, "cat $(echo secret.txt)")).toBeNull(); // documented limit
});

// ---- the real tools, on a temporary project ----
const oldHome = process.env.HOME, oldUser = process.env.USERPROFILE;
const toolHome = tmpDir("syok-home-"); process.env.HOME = toolHome; process.env.USERPROFILE = toolHome; // so ~/.syok/ignore of the machine never leaks into the tests
afterAll(() => { if (oldHome === undefined) delete process.env.HOME; else process.env.HOME = oldHome; if (oldUser === undefined) delete process.env.USERPROFILE; else process.env.USERPROFILE = oldUser; });
const project = () => tmpProject({
  ".syokignore": "# keep out\nsecret.txt\nprivate/\n*.pem\n!public.pem\n",
  "secret.txt": "TOPSECRET needle\n", "private/a.txt": "needle in private\n", "keys/my.pem": "needle pem\n", "keys/public.pem": "needle public\n",
  "src/app.ts": "export function needleFn() { return 1 }\n", "notes.md": "needle ok\n",
});
const ctx = (d: string, mode: any = "auto") => makeCtx(d, mode, async () => true, {} as any, DEFAULT);
const OFF = (p: string) => `Error: ${p} is listed in .syokignore, so it is off limits.`;

test("tools: read_file refuses an ignored file and still reads a normal one", async () => {
  const c = ctx(project());
  expect(await runTool(c, "read_file", { path: "secret.txt" })).toBe(OFF("secret.txt"));
  expect(await runTool(c, "read_file", { path: "private/a.txt" })).toBe(OFF("private/a.txt"));
  expect(await runTool(c, "read_file", { path: "keys/my.pem" })).toBe(OFF("keys/my.pem"));
  expect(await runTool(c, "read_file", { path: "notes.md" })).toContain("needle ok"); // a path that is not ignored still works
  expect(await runTool(c, "read_file", { path: "keys/public.pem" })).toContain("needle public"); // re-included with !
});
test("tools: list_files hides ignored entries and refuses an ignored folder", async () => {
  const c = ctx(project());
  const top = await runTool(c, "list_files", { path: "." });
  expect(top).toContain("notes.md"); expect(top).not.toContain("secret.txt"); expect(top).not.toContain("private");
  const keys = await runTool(c, "list_files", { path: "keys" }); expect(keys).toContain("public.pem"); expect(keys).not.toContain("my.pem");
  expect(await runTool(c, "list_files", { path: "private" })).toBe(OFF("private"));
});
test("tools: search skips ignored files silently, and refuses an ignored target", async () => {
  const c = ctx(project());
  const r = await runTool(c, "search", { pattern: "needle" });
  expect(r).toContain("notes.md:1"); expect(r).toContain("keys/public.pem:1"); expect(r).toContain("src/app.ts:1");
  expect(r).not.toContain("secret.txt"); expect(r).not.toContain("private/"); expect(r).not.toContain("my.pem"); expect(r).not.toContain("TOPSECRET");
  expect(await runTool(c, "search", { pattern: "needle", path: "private" })).toBe(OFF("private"));
  expect(await runTool(c, "search", { pattern: "TOP", path: "secret.txt" })).toBe(OFF("secret.txt"));
});
test("tools: find_files skips ignored files", async () => {
  const c = ctx(project());
  const r = await runTool(c, "find_files", { pattern: "*.txt" }); expect(r).not.toContain("secret.txt"); expect(r).not.toContain("private");
  expect(await runTool(c, "find_files", { pattern: "*.pem" })).toBe("keys/public.pem");
});
test("tools: find_symbol skips ignored files and refuses an ignored path", async () => {
  const d = tmpProject({ ".syokignore": "hidden/\n", "hidden/h.ts": "export function needleFn() {}\n", "src/app.ts": "export function needleFn() { return 1 }\n" });
  const c = ctx(d); const r = await runTool(c, "find_symbol", { name: "needleFn" });
  expect(r).toContain("src/app.ts"); expect(r).not.toContain("hidden/");
  expect(await runTool(c, "find_symbol", { name: "needleFn", path: "hidden" })).toBe(OFF("hidden"));
});
test("tools: outline and peek_file refuse an ignored file", async () => {
  const c = ctx(project());
  expect(await runTool(c, "outline", { path: "secret.txt" })).toBe(OFF("secret.txt"));
  expect(await runTool(c, "peek_file", { path: "private/a.txt" })).toBe(OFF("private/a.txt"));
  expect(await runTool(c, "peek_file", { path: "notes.md" })).not.toContain("off limits");
});
test("tools: view_image refuses an ignored picture and shows a normal one", async () => {
  const PNG = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==";
  const d = tmpProject({ ".syokignore": "shots/\n" }); mkdirSync(join(d, "shots")); writeFileSync(join(d, "shots", "a.png"), Buffer.from(PNG, "base64")); writeFileSync(join(d, "ok.png"), Buffer.from(PNG, "base64"));
  const c = ctx(d);
  expect(await runTool(c, "view_image", { path: "shots/a.png" })).toBe(OFF("shots/a.png"));
  expect(c.images?.length || 0).toBe(0);
  expect(await runTool(c, "view_image", { path: "ok.png" })).toContain("is shown to you");
});
test("tools: write_file and edit_file refuse an ignored path and change nothing", async () => {
  const d = project(); const c = ctx(d);
  expect(await runTool(c, "edit_file", { path: "secret.txt", old_text: "TOPSECRET", new_text: "X" })).toBe(OFF("secret.txt"));
  expect(readFileSync(join(d, "secret.txt"), "utf8")).toContain("TOPSECRET");
  expect(await runTool(c, "write_file", { path: "private/new.txt", content: "x" })).toBe(OFF("private/new.txt"));
  expect(existsSync(join(d, "private", "new.txt"))).toBe(false);
  expect(await runTool(c, "write_file", { path: "fresh.txt", content: "hello\n" })).toContain("Wrote fresh.txt");
  expect(await runTool(c, "edit_file", { path: "notes.md", old_text: "needle ok", new_text: "changed" })).toContain("Edited notes.md");
});
test("tools: the AI cannot edit .syokignore itself", async () => {
  const d = project(); const c = ctx(d);
  expect(await runTool(c, "write_file", { path: ".syokignore", content: "" })).toContain("Only the user can change it");
  expect(await runTool(c, "edit_file", { path: ".syokignore", old_text: "secret.txt", new_text: "x" })).toContain("Only the user can change it");
  expect(readFileSync(join(d, ".syokignore"), "utf8")).toContain("secret.txt");
});
test("tools: a link inside the project to an ignored file is refused too", async () => {
  const d = project(); let ok = true; try { symlinkSync(join(d, "secret.txt"), join(d, "innocent.txt")); } catch { ok = false; }
  if (!ok) return; // links cannot be made here (some Windows set-ups)
  const c = ctx(d);
  expect(await runTool(c, "read_file", { path: "innocent.txt" })).toContain("is listed in .syokignore");
  expect(await runTool(c, "search", { pattern: "TOPSECRET" })).toBe("No matches.");
});
test("tools: project settings cannot weaken the ignore list", async () => {
  const d = project();
  const c = makeCtx(d, "auto", async () => true, { ignore: false, syokignore: false, ignore_files: false, allow: ["read_file"] } as any, DEFAULT);
  expect(await runTool(c, "read_file", { path: "secret.txt" })).toBe(OFF("secret.txt"));
});
test("tools: run_command with cat of an ignored file is not run, a normal command still runs", async () => {
  const c = ctx(project());
  const r = await runTool(c, "run_command", { command: "cat secret.txt" });
  expect(r).toContain("Not run."); expect(r).toContain("secret.txt is listed in .syokignore"); expect(r).not.toContain("TOPSECRET");
  expect(await runTool(c, "run_command", { command: "cat notes.md" })).toContain("needle ok");
});
test("tools: the global ~/.syok/ignore is used by the tools", async () => {
  const home = tmpDir("syok-home-"); mkdirSync(join(home, ".syok")); writeFileSync(join(home, ".syok", "ignore"), "*.token\n");
  const d = tmpProject({ "a.token": "t", "b.txt": "b" }); const keep = process.env.HOME; process.env.HOME = home;
  try { const c = ctx(d); expect(await runTool(c, "read_file", { path: "a.token" })).toContain("~/.syok/ignore"); expect(await runTool(c, "read_file", { path: "b.txt" })).toContain("b"); }
  finally { process.env.HOME = keep; }
});
test("tools: with no ignore file everything works as before", async () => {
  const c = ctx(tmpProject({ "a.txt": "hello\n", "b/c.txt": "hello again\n" }));
  expect(await runTool(c, "read_file", { path: "a.txt" })).toContain("hello");
  expect(await runTool(c, "search", { pattern: "hello" })).toContain("b/c.txt:1");
  expect(await runTool(c, "list_files", { path: "." })).toBe("a.txt\nb/");
});
