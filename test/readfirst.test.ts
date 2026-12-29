// "Read first" (readfirst.ts): risky files first with a reason, in /diff, in `syok pr` and in the GitHub job's pull request.
import { test, expect } from "bun:test";
import { spawnSync } from "node:child_process";
import { mkdirSync, readFileSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { reasons, readFirst, mdCode, prSection, recordOf, diffView } from "../src/readfirst.ts";
import { openPr, realRun, chatRecord, type Run } from "../src/pr.ts";
import { runAction, type AgentOutcome } from "../src/action.ts";
import { makeCtx, runTool } from "../src/tools.ts";
import { runAgent } from "../src/agent.ts";
import { saveSession } from "../src/session.ts";
import { DEFAULT } from "../src/profiles.ts";
import { tmpDir, tmpProject, fakeAI, call } from "./helpers.ts";

const why = (path: string, o: any = {}) => reasons({ path, before: "a", after: "b", ...o });

test("reasons: sign-in, payment, migrations, workflows, deleted files; at most two; ordinary files have none", () => {
  expect(why("src/auth.ts")).toEqual(["sign-in or access"]);
  expect(why("src/LoginForm.tsx")).toEqual(["sign-in or access"]);
  expect(why("app/billing/invoice.py")).toEqual(["payments"]);
  expect(why("db/migrations/002_add.sql")).toEqual(["database"]);
  expect(why(".github/workflows/ci.yml")).toEqual(["build or deploy"]);
  expect(why("package.json")).toEqual(["dependencies"]);
  expect(why(".env.local")).toEqual(["secrets"]);
  expect(reasons({ path: "src/util.ts", before: "a", after: null, deleted: true })).toEqual(["deletes the file"]);
  expect(reasons({ path: "src/auth.test.ts", before: "a", after: null, deleted: true })).toEqual(["deletes a test"]);
  expect(why("db/migrations/payment_login.sql").length).toBe(2);
  for (const p of ["README.md", "src/util.ts", "docs/login.md", "styles/checkout.css", "src/author.ts"]) expect(why(p), p).toEqual([]);
  expect(why("src/util.ts", { added: 3, removed: 80 })).toEqual(["removes 80 lines"]);
});

test("reasons: removed or weakened checks in a test", () => {
  const t = (before: string, after: string, path = "test/a.test.ts") => reasons({ path, before, after });
  const two = 'test("a", () => { expect(1).toBe(x); expect(2).toBe(y); });\ntest("b", () => { expect(3).toBe(z); });';
  expect(t(two, 'test("a", () => { expect(1).toBe(x); expect(2).toBe(y); });')).toEqual(["1 fewer test", "1 fewer check"]);
  expect(t(two, two.replace('test("b"', 'test.skip("b"'))).toEqual(["skips a test"]);
  expect(t(two, two.replace(" expect(2).toBe(y);", "\n// expect(2).toBe(y);\n"))).toEqual(["1 fewer check"]);
  expect(t(two, two + '\ntest("c", () => { expect(4).toBe(w); });')).toEqual([]);
  expect(t("def test_a():\n    assert f() == 1\n    assert g() == 2\n", "def test_a():\n    assert f() == 1\n", "tests/test_a.py")).toEqual(["1 fewer check"]);
});

test("order: files with a reason first, the rest after, each group as it came; no file is dropped", () => {
  const files = ["README.md", "src/auth.ts", "src/a.ts", "test/x.test.ts"].map((path) => ({ path, before: "a" as string | null, after: (path.startsWith("test/") ? null : "b") as string | null }));
  const r = readFirst(files);
  expect(r.first.map((f) => f.path)).toEqual(["src/auth.ts", "test/x.test.ts"]);
  expect(r.other.map((f) => f.path)).toEqual(["README.md", "src/a.ts"]);
  expect(r.first.length + r.other.length).toBe(files.length);
});

test("file names and commands cannot notify anyone, close an issue or break the list", () => {
  for (const s of ["docs/@everyone fixes #12.ts", "a`b``c.ts", "x\n- closes #3\n<!--", "curl https://github.com/o/r/issues/5 && echo GH-7 o/r#9"]) {
    const c = mdCode(s);
    expect(c, s).not.toContain("\n");
    expect(c, s).not.toMatch(/@\w/); expect(c, s).not.toMatch(/#\d/); expect(c, s).not.toMatch(/GH-\d/i); expect(c, s).not.toContain("://");
    const fence = /^`+/.exec(c)![0]; expect(c.endsWith(fence)).toBe(true); expect(c.slice(fence.length, -fence.length)).not.toContain(fence);
  }
  const body = prSection(recordOf(undefined), [{ path: "src/auth @bob fixes #1.ts", why: ["sign-in or access"] }]);
  expect(body).not.toMatch(/@\w|#\d/);
});

test("the recorded result: passed, NOT PASSED or not run, never anything else", () => {
  const p = (state: any, line = "npm test: passed", extra: any = {}) => recordOf({ state, line, testChanges: [], runs: [], ...extra }).verdict;
  expect(p("passed")).toBe("passed");
  expect(p("failed")).toBe("NOT PASSED");
  expect(p("passed", "npm test: NOT PASSED (exit code 1), and it was not run again; npm test x: passed")).toBe("NOT PASSED");
  for (const s of ["not run", "stale", "unfinished", "unknown", "no tests"]) expect(p(s), s).toBe("not run");
  expect(recordOf(undefined).verdict).toBe("not run");
});

test("/diff: Read first, then Other files, diffs in that order, deletions by commands listed", async () => {
  const d = tmpProject({ "README.md": "hi\n", "src/auth.ts": "one\n", "old.ts": "gone\n" });
  const c = makeCtx(d, "auto", async () => true, {}, DEFAULT);
  expect(diffView(c)).toBe("");
  await runTool(c, "write_file", { path: "README.md", content: "hello\n" });
  const plain = diffView(c); expect(plain).not.toContain("Read first"); expect(plain.startsWith("--- README.md")).toBe(true);
  await runTool(c, "write_file", { path: "src/auth.ts", content: "two\n" });
  await runTool(c, "run_command", { command: "rm old.ts" });
  const out = diffView(c);
  expect(out).toContain("Read first"); expect(out).toContain("Other files");
  expect(out.indexOf("src/auth.ts  [sign-in or access]")).toBeLessThan(out.indexOf("Other files"));
  expect(out.indexOf("old.ts  [deletes the file]")).toBeGreaterThan(-1);
  expect(out.indexOf("old.ts")).toBeLessThan(out.indexOf("Other files"));
  expect(out.indexOf("--- src/auth.ts")).toBeLessThan(out.indexOf("--- README.md"));
  expect(out).toContain("+two"); expect(out).toContain("+hello");
});

const git = (cwd: string, ...a: string[]) => { const r = spawnSync("git", ["-c", "user.name=t", "-c", "user.email=t@t", "-c", "init.defaultBranch=main", ...a], { cwd, encoding: "utf8" }); if (r.status !== 0) throw new Error("git " + a.join(" ") + ": " + r.stderr); return r.stdout.trim(); };
function repo(files: Record<string, string>) {
  const remote = tmpDir("remote-"); git(remote, "init", "-q", "--bare");
  const work = tmpProject(files); git(work, "init", "-q"); git(work, "config", "user.name", "t"); git(work, "config", "user.email", "t@t"); git(work, "add", "-A"); git(work, "commit", "-qm", "first"); git(work, "branch", "-M", "main"); git(work, "remote", "add", "origin", remote); git(work, "push", "-q", "-u", "origin", "main");
  return { remote, work };
}
const put = (root: string, p: string, s: string) => { mkdirSync(dirname(join(root, p)), { recursive: true }); writeFileSync(join(root, p), s); };
const FILES = { "README.md": "hi\n", "src/auth.ts": "one\n", "test/a.test.ts": 'test("a", () => { expect(x).toBe(1); expect(y).toBe(2); });\n', "old.ts": "gone\n" };
const change = (work: string) => { put(work, "README.md", "hello\n"); put(work, "src/auth.ts", "two\n"); put(work, "test/a.test.ts", 'test("a", () => { expect(x).toBe(1); });\n'); rmSync(join(work, "old.ts")); };
const callOf = (id: string, name: string, args: any) => ({ role: "assistant", content: "", tool_calls: [{ id, type: "function", function: { name, arguments: JSON.stringify(args) } }] });
const answer = (id: string, content: string) => ({ role: "tool", tool_call_id: id, content });
const chat = (root: string, ...steps: Array<[string, any, string]>) => saveSession(root, { id: "20260101000000-aaaa", model: "m", mode: "auto", messages: [{ role: "user", content: "do it" }, ...steps.flatMap(([n, a, r], i) => [callOf("c" + i, n, a), answer("c" + i, r)]), { role: "assistant", content: "All tests pass." }] as any });
const EDIT: [string, any, string] = ["edit_file", { path: "src/auth.ts" }, "Edited src/auth.ts"];
const PASS: [string, any, string] = ["run_command", { command: "npm test" }, " 5 pass\n 0 fail\n[exit code 0]"];
const FAIL: [string, any, string] = ["run_command", { command: "npm test" }, " 4 pass\n 1 fail\n[exit code 1]"];

test("the record of the saved chat: passed, NOT PASSED, not run; a later change takes 'passed' away", () => {
  const v = (...s: Array<[string, any, string]>) => { const d = tmpProject({}); chat(d, ...s); return chatRecord(d, []).verdict; };
  expect(chatRecord(tmpProject({}), []).verdict).toBe("not run");
  expect(v(EDIT, PASS)).toBe("passed");
  expect(v(EDIT, FAIL)).toBe("NOT PASSED");
  expect(v(EDIT)).toBe("not run");
  expect(v(PASS, EDIT)).toBe("not run");
  expect(v(EDIT, PASS, ["run_command", { command: "sed -i s/a/b/ src/auth.ts" }, "[exit code 0]"])).toBe("not run");
  expect(v(EDIT, PASS, ["task", { role: "worker", task: "change it" }, "done"])).toBe("not run");
  expect(v(EDIT, PASS, ["run_command", { command: "git status" }, "[exit code 0]"])).toBe("passed");
  expect(v(EDIT, PASS, ["run_command", { command: "npm test" }, "[old result removed to save space]"])).toBe("not run");
  // a file changed by hand after the chat was saved
  const d = tmpProject({ "src/auth.ts": "x" }); chat(d, EDIT, PASS);
  expect(chatRecord(d, ["src/auth.ts"]).verdict).toBe("passed");
  const later = new Date(Date.now() + 60_000); utimesSync(join(d, "src/auth.ts"), later, later);
  expect(chatRecord(d, ["src/auth.ts"]).verdict).toBe("not run");
});

async function pr(work: string) {
  let body = "";
  const run: Run = (cmd, args, cwd) => {
    if (cmd !== "gh") return realRun(cmd, args, cwd);
    const i = args.indexOf("--body-file"); body = i >= 0 ? readFileSync(args[i + 1], "utf8") : args[args.indexOf("--body") + 1];
    return { code: 0, out: "https://github.com/o/r/pull/7" };
  };
  const r = await openPr("Change things", run, work, async () => true);
  return { r, body };
}

test("syok pr: the body has the recorded result and the Read first list, and chats are not committed", async () => {
  const { work, remote } = repo(FILES); change(work); put(work, "src/@ops/login fixes #4.ts", "x\n"); chat(work, EDIT, FAIL);
  const { r, body } = await pr(work);
  expect(r.ok).toBe(true);
  expect(body).toContain("Opened with Syok Code.");
  expect(body).toContain("Tests: NOT PASSED");
  expect(body).not.toContain("All tests pass");
  expect(body).toContain("## Read first");
  expect(body).toContain("`src/auth.ts`: sign-in or access");
  expect(body).toContain("`old.ts`: deletes the file");
  expect(body).toContain("`test/a.test.ts`: 1 fewer check");
  expect(body).not.toContain("README.md");
  expect(body).not.toMatch(/@\w|#\d/);
  expect(git(remote, "ls-tree", "-r", "--name-only", "syok/change-things")).not.toContain(".syok/");
});

test("syok pr without any record says not run, and lists no Read first when nothing is risky", async () => {
  const { work } = repo(FILES); put(work, "README.md", "hello\n");
  const { body } = await pr(work);
  expect(body).toContain("Tests: not run");
  expect(body).not.toContain("Read first");
});

async function job(outcome: Partial<AgentOutcome> & Record<string, unknown>) {
  const { work } = repo(FILES); const ev = join(tmpDir("ev-"), "e.json");
  writeFileSync(ev, JSON.stringify({ action: "opened", issue: { number: 3, title: "T", body: "@syok change it", user: { login: "sam" }, author_association: "OWNER" } }));
  const bodies: string[] = [];
  const run: Run = (cmd, args, cwd) => {
    if (cmd !== "gh") return realRun(cmd, args, cwd);
    const i = args.indexOf("--body-file"); if (i >= 0 && args[0] === "pr") bodies.push(readFileSync(args[i + 1], "utf8"));
    return { code: 0, out: args[1] === "create" ? "https://github.com/me/app/pull/9" : "" };
  };
  await runAction({ run, root: work, log: () => {}, env: { GITHUB_EVENT_NAME: "issues", GITHUB_EVENT_PATH: ev, GITHUB_REPOSITORY: "me/app", SYOK_BASE_URL: "https://x", SYOK_API_KEY: "k" }, agent: async () => { change(work); return { summary: "All tests pass.", stopped: "finished", touched: ["src/auth.ts"], ...outcome } as AgentOutcome; } });
  return bodies[0];
}

test("GitHub job: the pull request body has the recorded result and the Read first list", async () => {
  const body = await job({ proof: { state: "failed", line: "npm test @x: NOT PASSED (exit code 1)", testChanges: ["test/a.test.ts checks less than before"], runs: [] } });
  expect(body).toContain("Tests: NOT PASSED");
  expect(body).toContain("## Read first");
  expect(body).toContain("`src/auth.ts`: sign-in or access");
  expect(body).toContain("`old.ts`: deletes the file");
  expect(body).toContain("Closes #3."); expect(body).toContain("All tests pass.");
  expect(body.indexOf("Tests: NOT PASSED")).toBeLessThan(body.indexOf("All tests pass."));
  expect(body).not.toContain("@x");
  expect(await job({ proof: undefined })).toContain("Tests: not run");
});

test("GitHub job: with no record handed over, no test result is made up", async () => {
  const body = await job({});
  expect(body).not.toContain("## Tests");
  expect(body).toContain("## Read first");
});

test("the record is read from what a real run saved, not from the AI's words", async () => {
  for (const [exit, verdict] of [[0, "passed"], [1, "NOT PASSED"]] as const) {
    const d = tmpProject({ "package.json": JSON.stringify({ scripts: { test: "node t.js" } }), "t.js": `console.log(' 3 pass\\n ${exit} fail');process.exit(${exit})\n`, "a.js": "1\n" });
    const ai = fakeAI([call("read_file", { path: "a.js" }), call("edit_file", { path: "a.js", old_text: "1", new_text: "2" }), call("run_command", { command: "npm test" }), call("todo", { todos: [] }), call("finish", { summary: "All tests pass." })]);
    const r = await runAgent({ root: d, task: "do it", base: "http://x", key: "k", model: "m", mode: "auto", fetchImpl: ai.f });
    saveSession(d, { id: "20260101000000-bbbb", model: "m", mode: "auto", messages: r.messages });
    expect(chatRecord(d, ["a.js"]).verdict).toBe(verdict);
  }
});
