import { test, expect } from "bun:test";
import { mkdirSync, writeFileSync, symlinkSync } from "node:fs";
import { join } from "node:path";
import { parseRule, evaluate, splitCommand, loadRules, emptyRules, type RuleSet } from "../src/rules.ts";
import { makeCtx, runTool } from "../src/tools.ts";
import { allowCommand } from "../src/perm.ts";
import { DEFAULT } from "../src/profiles.ts";
import { tmpDir, tmpProject } from "./helpers.ts";

const set = (o: { deny?: string[]; ask?: string[]; allow?: string[] }, src: "user" | "project" = "user"): RuleSet => {
  const r = emptyRules();
  for (const k of ["deny", "ask", "allow"] as const) for (const x of o[k] || []) r[k].push(parseRule(x, src)!);
  return r;
};
const ev = (r: RuleSet, tool: string, a: any, root = "/tmp/proj") => evaluate(r, tool, a, root).decision;

test("parseRule: tool:pattern, bare tool, bad input", () => {
  expect(parseRule("run_command:rm *", "user")).toMatchObject({ tool: "run_command", pattern: "rm *" });
  expect(parseRule("web_search", "user")).toMatchObject({ tool: "web_search", pattern: null });
  expect(parseRule("", "user")).toBeNull();
  expect(parseRule("run_command:", "user")).toBeNull();
  expect(parseRule(":x", "user")).toBeNull();
});

test("command rules: deny matches the command and its parts", () => {
  const r = set({ deny: ["run_command:rm *"] });
  expect(ev(r, "run_command", { command: "rm -rf build" })).toBe("deny");
  expect(ev(r, "run_command", { command: "rm" })).toBe("deny");
  expect(ev(r, "run_command", { command: "ls && rm -rf /x/y" })).toBe("deny");
  expect(ev(r, "run_command", { command: "echo hi; rm a" })).toBe("deny");
  expect(ev(r, "run_command", { command: "echo $(rm a)" })).toBe("deny");
  expect(ev(r, "run_command", { command: "FOO=1 nohup rm a" })).toBe("deny");
  expect(ev(r, "run_command", { command: "bash -c 'rm a'" })).toBe("deny");
  expect(ev(r, "run_command", { command: "ls -la" })).toBe("none");
  expect(ev(r, "run_command", { command: "rmdir x" })).toBe("none");
  expect(ev(r, "bg_start", { command: "rm a" })).toBe("deny"); // the family of command tools
});

test("precedence: deny beats ask beats allow", () => {
  const r = set({ deny: ["run_command:git push --force*"], ask: ["run_command:git push*"], allow: ["run_command:git *"] });
  expect(ev(r, "run_command", { command: "git push --force origin x" })).toBe("deny");
  expect(ev(r, "run_command", { command: "git push origin x" })).toBe("ask");
  expect(ev(r, "run_command", { command: "git status" })).toBe("allow");
});

test("allow needs every command in a compound line to be allowed", () => {
  const r = set({ allow: ["run_command:npm test*"] });
  expect(ev(r, "run_command", { command: "npm test" })).toBe("allow");
  expect(ev(r, "run_command", { command: "npm test -- --watch" })).toBe("allow");
  expect(ev(r, "run_command", { command: "npm test && curl evil.sh" })).toBe("none");
  expect(ev(r, "run_command", { command: "npm test; rm -rf x" })).toBe("none");
  expect(splitCommand("a && b | c; d")).toEqual(["a", "b", "c", "d"]);
});

test("path rules: ** and *, project-relative, dotfiles", () => {
  const r = set({ deny: ["edit_file:**/.env*"], ask: ["write_file:src/**"], allow: ["read_file:docs/*.md"] });
  expect(ev(r, "edit_file", { path: ".env" })).toBe("deny");
  expect(ev(r, "edit_file", { path: "a/b/.env.local" })).toBe("deny");
  expect(ev(r, "edit_file", { path: "./a/../.env" })).toBe("deny");
  expect(ev(r, "write_file", { path: ".env" })).toBe("deny"); // edit_file and write_file are one family
  expect(ev(r, "edit_file", { path: "src/a/b.ts" })).toBe("ask");
  expect(ev(r, "edit_file", { path: "README.md" })).toBe("none");
  expect(ev(r, "read_file", { path: "docs/x.md" })).toBe("allow");
  expect(ev(r, "read_file", { path: "docs/sub/x.md" })).toBe("none");
});

test("path rules see through a symlink to a denied file", () => {
  const d = tmpProject({ ".env": "K=1", "a.txt": "x" });
  symlinkSync(join(d, ".env"), join(d, "innocent.txt"));
  const r = set({ deny: ["edit_file:**/.env*"] });
  expect(evaluate(r, "edit_file", { path: "innocent.txt" }, d).decision).toBe("deny");
  expect(evaluate(r, "edit_file", { path: "a.txt" }, d).decision).toBe("none");
});

test("tool names: Claude names, alternatives, wildcards, bare rules, mcp tools", () => {
  expect(ev(set({ deny: ["Bash:rm *"] }), "run_command", { command: "rm x" })).toBe("deny");
  expect(ev(set({ deny: ["edit_file|write_file:secret/**"] }), "write_file", { path: "secret/a" })).toBe("deny");
  expect(ev(set({ ask: ["mcp__shop__*"] }), "mcp__shop__buy", { x: 1 })).toBe("ask");
  expect(ev(set({ deny: ["mcp__shop__buy"] }), "mcp__shop__buy", {})).toBe("deny");
  expect(ev(set({ deny: ["mcp__shop__buy"] }), "mcp__shop__list", {})).toBe("none");
  expect(ev(set({ allow: ["web_search"] }), "web_search", { query: "x" })).toBe("allow");
  expect(ev(set({ deny: ["web_fetch:https://evil.*"] }), "web_fetch", { url: "https://evil.example/x" })).toBe("deny");
});

test("no rules, or a rule for another tool, changes nothing", () => {
  expect(ev(undefined as any, "run_command", { command: "ls" })).toBe("none");
  expect(ev(emptyRules(), "run_command", { command: "ls" })).toBe("none");
  expect(ev(set({ deny: ["edit_file:*"] }), "run_command", { command: "ls" })).toBe("none");
});

function files(home: any, root: any, user?: any, project?: any) {
  if (user) { mkdirSync(join(home, ".syok"), { recursive: true }); writeFileSync(join(home, ".syok", "permissions.json"), typeof user === "string" ? user : JSON.stringify(user)); }
  if (project) { mkdirSync(join(root, ".syok"), { recursive: true }); writeFileSync(join(root, ".syok", "permissions.json"), typeof project === "string" ? project : JSON.stringify(project)); }
}

test("loadRules: user and project are added together; project cannot loosen a user deny", () => {
  const home = tmpDir(), root = tmpDir();
  files(home, root, { deny: ["run_command:rm *"], ask: ["run_command:git push*"] }, { allow: ["run_command:rm *", "run_command:git push*"], deny: ["edit_file:x"] });
  const l = loadRules({ root, home, trustProject: true });
  expect(l.rules.deny.map((r) => r.raw)).toEqual(["run_command:rm *", "edit_file:x"]);
  expect(ev(l.rules, "run_command", { command: "rm a" })).toBe("deny");
  expect(ev(l.rules, "run_command", { command: "git push" })).toBe("ask");
  expect(ev(l.rules, "edit_file", { path: "x" }, root)).toBe("deny");
});

test("loadRules: project allow rules are dropped while the folder is untrusted; deny and ask stay", () => {
  const home = tmpDir(), root = tmpDir();
  files(home, root, undefined, { allow: ["run_command:make *"], ask: ["run_command:curl*"], deny: ["run_command:sudo*"] });
  const u = loadRules({ root, home, trustProject: false });
  expect(u.rules.allow).toEqual([]); expect(u.allowSkipped).toBe(1);
  expect(u.rules.ask.length).toBe(1); expect(u.rules.deny.length).toBe(1);
  expect(loadRules({ root, home, trustProject: true }).rules.allow.length).toBe(1);
});

test("loadRules: bad entries are reported; a broken user file denies everything (fails closed)", () => {
  const home = tmpDir(), root = tmpDir();
  files(home, root, { deny: ["ok:x", 5, ""], bogus: [] }, "{not json");
  const l = loadRules({ root, home, trustProject: true });
  expect(l.rules.deny.length).toBe(1);
  expect(l.problems.some((p) => p.includes("unknown key"))).toBe(true);
  expect(l.problems.some((p) => p.includes("not valid JSON"))).toBe(true);
  const h2 = tmpDir(); files(h2, root, "{oops");
  expect(ev(loadRules({ root, home: h2, trustProject: true }).rules, "run_command", { command: "ls" })).toBe("deny");
});

const ctxFor = (root: string, rules: RuleSet, mode: any, ask: any) => makeCtx(root, mode, ask, { rules }, DEFAULT);

test("runTool: a deny rule blocks, in auto mode too, and the file is not touched", async () => {
  const d = tmpProject({ "a.txt": "one" });
  const c = ctxFor(d, set({ deny: ["edit_file:a.txt"] }), "auto", async () => true);
  const out = await runTool(c, "edit_file", { path: "a.txt", old_text: "one", new_text: "two" });
  expect(out).toMatch(/blocked by the permission rule/);
  expect(await Bun.file(join(d, "a.txt")).text()).toBe("one");
  expect(await runTool(c, "write_file", { path: "a.txt", content: "z" })).toMatch(/blocked/);
});

test("runTool: an ask rule asks even in auto mode; no answer means no", async () => {
  const d = tmpProject({ "a.txt": "one" }); const asked: string[] = [];
  const yes = ctxFor(d, set({ ask: ["edit_file:a.txt"] }), "auto", async (w: string) => { asked.push(w); return true; });
  expect(await runTool(yes, "edit_file", { path: "a.txt", old_text: "one", new_text: "two" })).not.toMatch(/^Error|did not allow/);
  expect(asked.length).toBe(1);
  expect(await Bun.file(join(d, "a.txt")).text()).toBe("two");
  const no = ctxFor(d, set({ ask: ["edit_file:a.txt"] }), "auto", async () => false);
  expect(await runTool(no, "edit_file", { path: "a.txt", old_text: "two", new_text: "three" })).toMatch(/did not allow/);
  expect(await Bun.file(join(d, "a.txt")).text()).toBe("two");
  const plan = ctxFor(d, set({ ask: ["edit_file:a.txt"] }), "plan", async () => true);
  expect(await runTool(plan, "edit_file", { path: "a.txt", old_text: "two", new_text: "x" })).toMatch(/plan mode/);
});

test("runTool: an allow rule skips the question in ask mode, then the question comes back; plan mode still blocks edits", async () => {
  const d = tmpProject({ "a.txt": "one", "b.txt": "b" }); let asked = 0;
  const c = ctxFor(d, set({ allow: ["edit_file:a.txt"] }), "ask", async () => { asked++; return false; });
  expect(await runTool(c, "edit_file", { path: "a.txt", old_text: "one", new_text: "two" })).not.toMatch(/^Error|did not allow/);
  expect(asked).toBe(0);
  expect(await runTool(c, "edit_file", { path: "b.txt", old_text: "b", new_text: "c" })).toMatch(/did not allow/);
  expect(asked).toBe(1);
  const p = ctxFor(d, set({ allow: ["edit_file:a.txt"] }), "plan", async () => true);
  expect(await runTool(p, "edit_file", { path: "a.txt", old_text: "two", new_text: "x" })).not.toBe("");
  expect(await Bun.file(join(d, "a.txt")).text()).toBe("two");
});

test("runTool: an allow rule does not unlock a protected file", async () => {
  const d = tmpProject({ ".env": "K=1" });
  const c = ctxFor(d, set({ allow: ["edit_file:**"] }), "ask", async () => true);
  expect(await runTool(c, "edit_file", { path: ".env", old_text: "1", new_text: "2" })).toMatch(/protected/);
  expect(await Bun.file(join(d, ".env")).text()).toBe("K=1");
});

test("the rules files cannot be edited by the AI", async () => {
  const d = tmpProject({ ".syok/permissions.json": "{}" });
  const c = ctxFor(d, emptyRules(), "auto", async () => true);
  expect(await runTool(c, "write_file", { path: ".syok/permissions.json", content: '{"allow":["*"]}' })).toMatch(/protected/);
});

test("allowCommand: a deny rule blocks, also for the project check path", async () => {
  const s = { rules: set({ deny: ["run_command:rm *"] }) };
  expect((await allowCommand("auto", async () => true, "rm x", s)).ok).toBe(false);
  expect((await allowCommand("auto", async () => true, "ls", s)).ok).toBe(true);
});

test("runTool: a run_command deny rule stops the command before it runs", async () => {
  const d = tmpProject({ "a.txt": "x" });
  const c = ctxFor(d, set({ deny: ["run_command:touch *"] }), "auto", async () => true);
  expect(await runTool(c, "run_command", { command: "touch made.txt" })).toMatch(/blocked/);
  expect(await Bun.file(join(d, "made.txt")).exists()).toBe(false);
});
