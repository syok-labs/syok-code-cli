// The proof line (src/proof.ts): only Syok says what the tests did. Facts from real exit codes, never from the AI's words.
import { test, expect } from "bun:test";
import { existsSync, rmSync, writeFileSync, renameSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { tmpProject, fakeAI, call } from "./helpers.ts";
import { runAgent } from "../src/agent.ts";
import { DEFAULT } from "../src/profiles.ts";
import { readCommand, parseCounts, judge, claimsTestsPass, claimsBuildWorks, admitsProblem, isTestPath, readTests, ProofLog, proofLines, proofMarkdown, showCommand } from "../src/proof.ts";

const go = (d: string, ai: any, task = "do it", extra: any = {}) => runAgent({ root: d, task, base: "http://x", key: "k", model: "m", mode: "auto", fetchImpl: ai.f, ...extra });
const say = (content: string) => ({ role: "assistant", content });
const FAIL = `const {test}=require("node:test");const a=require("node:assert");test("one",()=>{a.equal(1,1)});test("two",()=>{a.equal(1,2)});\n`;
const PASS = FAIL.replace("a.equal(1,2)", "a.equal(2,2)");

test("which commands are tests, builds and checks", () => {
  for (const c of ["npm test", "npm t", "npm run test:unit -- --ci", "pnpm --filter web test", "yarn test", "bun test ./test", "npx vitest run", "npx --yes jest a", "cd app && CI=1 npm test 2>&1", "python -m pytest -q", "python3 -m unittest", "uv run pytest", "poetry run pytest tests/", "go test ./...", "cargo test", "cargo nextest run", "node --test", "node test/a.test.js", "python tests/test_x.py", "./gradlew test", "mvn -q verify", "make test", "bash run_tests.sh", "./test.sh", "timeout 60 npm test", "dotnet test", "bundle exec rspec", "bash -lc 'npm test'", "php artisan test", "python manage.py test app"]) expect([c, readCommand(c)?.kind]).toEqual([c, "test"]);
  for (const c of ["npm run build", "cargo build", "go build ./...", "make", "vite build", "npx webpack", "next build"]) expect([c, readCommand(c)?.kind]).toEqual([c, "build"]);
  for (const c of ["npx tsc --noEmit", "npm run lint", "npm run typecheck", "go vet ./...", "cargo clippy", "ruff check ."]) expect([c, readCommand(c)?.kind]).toEqual([c, "check"]);
  for (const c of ["ls test", "cat test/a.test.js", "grep -rn test src", "git log --grep test", "echo npm test", "npm install jest", "npm test -- --help", "jest --listTests", "mkdir tests", "cat > a.test.js <<'EOF'\nnpm test\nEOF", "# npm test", "test -f x", "[ -f test.js ]", "git commit -m 'npm test passes'", "node server.js", "npm run dev"]) expect([c, readCommand(c)]).toEqual([c, null]);
});
test("a command that hides the exit code of its tests is seen", () => {
  for (const c of ["npm test | tail -20", "npm test || true", "npm test; echo done", "npm test 2>&1 | tee log", "npm test &"]) expect([c, readCommand(c)?.masked]).toEqual([c, true]);
  for (const c of ["npm test", "npm test 2>&1", "npm test > log 2>&1", "npm run build && npm test", "set -o pipefail; npm test | tail", "set -e; npm test; echo ok", "npm test;"]) expect([c, readCommand(c)?.masked]).toEqual([c, false]);
});
test("a full run is told from a small one", () => {
  for (const c of ["npm test", "./node_modules/.bin/jest", "go test ./...", "cd web && npx vitest run", "bun test ./test"]) expect([c, readCommand(c)?.broad]).toEqual([c, true]);
  for (const c of ["npx jest src/a.test.ts", "npm test -- -t login", "pytest tests/test_a.py::test_x", "go test -run TestA ./...", "cargo test -p core"]) expect([c, readCommand(c)?.broad]).toEqual([c, false]);
});
test("counts are read from the usual test programs", () => {
  const T: [string, number, number, number][] = [
    ["Tests:       1 failed, 2 skipped, 5 passed, 8 total", 5, 1, 2], [" Test Files  1 failed (1)\n      Tests  1 failed | 5 passed (6)\n", 5, 1, 0],
    [" 5 pass\n 1 fail\nRan 6 tests across 1 file. [10ms]", 5, 1, 0], [" 5 pass\n 2 skip\n 0 fail\n", 5, 0, 2], ["=== 1 failed, 5 passed, 2 skipped in 0.12s ===", 5, 1, 2], ["=== 2 passed, 1 error in 1.2s ===", 2, 1, 0], ["3 passed in 0.01s", 3, 0, 0],
    ["# tests 6\n# pass 5\n# fail 1\n# skipped 0", 5, 1, 0], ["ℹ pass 5\nℹ fail 0", 5, 0, 0], ["Ran 5 tests in 0.001s\n\nFAILED (failures=1, errors=1)", 3, 2, 0], ["Ran 5 tests in 0.001s\n\nOK (skipped=1)", 4, 0, 1],
    ["test result: ok. 3 passed; 0 failed; 1 ignored; 0 measured\ntest result: FAILED. 1 passed; 2 failed; 0 ignored; 0 measured", 4, 2, 1], ["5 examples, 1 failure, 1 pending", 3, 1, 1], ["OK (5 tests, 9 assertions)", 5, 0, 0], ["Tests: 5, Assertions: 9, Failures: 1.", 4, 1, 0],
    ["Tests run: 5, Failures: 1, Errors: 1, Skipped: 1", 2, 2, 1], ["Failed!  - Failed:     1, Passed:     5, Skipped:     0, Total:     6", 5, 1, 0], ["  5 passing (10ms)\n  1 failing\n", 5, 1, 0], ["--- FAIL: TestA (0.00s)\nFAIL", 0, 1, 0], ["\x1b[32m 2 pass\x1b[0m\n\x1b[31m 0 fail\x1b[0m\n", 2, 0, 0]];
  for (const [t, passed, failed, skipped] of T) expect([t, parseCounts(t)]).toEqual([t, { passed, failed, skipped }]);
  expect(parseCounts("hello")).toBe(null);
});
test("the verdict comes from the exit code; when a command hides it, from the counts; otherwise it is 'not known'", () => {
  const v = (c: string, out: string) => { const j = judge(c, out)!; return [j.passed, j.why]; };
  expect(v("npm test", "ok\n[exit code 0]")).toEqual([true, undefined]); expect(v("npm test", "bad\n[exit code 1]")).toEqual([false, undefined]);
  expect(v("npm test | tail -5", "Tests: 1 failed, 2 passed, 3 total\n[exit code 0]")).toEqual([false, undefined]);
  expect(v("npm test || true", "something\n[exit code 0]")).toEqual([null, "hidden"]);
  expect(v("npm test; echo \"exit: $?\"", "x\nexit: 1\n[exit code 0]")).toEqual([false, undefined]);
  expect(v("npm test", "x\n[stopped after 5 seconds]\n[exit code none]")).toEqual([null, "unfinished"]);
  expect(v("pytest", "bash: pytest: command not found\n[exit code 127]")).toEqual([null, "not started"]);
  expect(v("npm test", "Error: no test specified\n[exit code 1]")).toEqual([null, "no tests"]);
  expect(v("npm test && npm run lint", "Tests: 3 passed, 3 total\nlint error\n[exit code 1]")).toEqual([true, undefined]);
  expect(judge("npm test", "Not run. The user did not allow it.")).toBe(null);
});
test("sentences that claim the tests pass", () => {
  for (const s of ["All tests pass.", "All tests pass", "The tests are passing now.", "I fixed the failing test and all 12 tests pass.", "✅ Tests: all passing", "npm test passes.", "`npm test` passes.", "The full test suite is green.", "15/15 tests pass", "I ran the test suite successfully.", "Tests pass with 0 failures.", "- **All tests passed**", "Fixed it. pytest passed.", "I verified that all tests pass.", "12 passed, 0 failed", "The change passes all existing tests."]) expect([s, !!claimsTestsPass(s)]).toEqual([s, true]);
});
test("no false alarm: ordinary answers are not claims", () => {
  for (const s of ["The tests should pass now.", "Run npm test to check that all tests pass.", "Make sure the tests pass before merging.", "2 tests fail.", "All tests pass except two.", "Not all tests pass.", "The tests do not pass yet.", "I couldn't run the tests, so I don't know if they pass.", "If the tests pass, merge it.", "CI merges when all tests pass.", "Do the tests pass?", "This function passes the test value to the parser.", "The test passes a null user to the handler.", "The test passes `null` to foo.", "I added a test for the login page.", "The tests would pass once the key is set.", "```\nall tests pass\n```", "> all tests pass", "Tests were not run.", "I passed the config to the test runner.", "The password check now uses bcrypt.", "Only 3 of 5 tests pass.", "The test suite is in test/.", "To verify that the tests pass, run npm test.", "Before my change all tests passed.", "The test runner passes options through.", "All tests pass except for one flaky test.", "This makes the failing test pass."]) expect([s, claimsTestsPass(s)]).toEqual([s, null]);
  expect(claimsBuildWorks("The build succeeds.")).toBeTruthy(); expect(claimsBuildWorks("It compiles without errors.")).toBeTruthy();
  for (const s of ["The build should pass.", "I built a login page.", "The build fails.", "Run the build to see if it works."]) expect([s, claimsBuildWorks(s)]).toEqual([s, null]);
  for (const s of ["2 tests still fail.", "The lint check fails for another reason.", "I could not run the tests.", "Tests were not run.", "3 pre-existing tests are failing."]) expect([s, admitsProblem(s)]).toEqual([s, true]);
  for (const s of ["All tests pass.", "I fixed the failing test.", "Fixed the bug; 0 failures."]) expect([s, admitsProblem(s)]).toEqual([s, false]);
});
test("keys and settings never show in the line", () => {
  expect(showCommand("API_KEY=abc123 npm test")).toBe("npm test");
  expect(showCommand("npm test -- --token=hunter2hunter2")).not.toContain("hunter2");
  expect(showCommand("npm test sk-abcdefghijklmnopqrstuvwxyz0123")).toContain("[hidden]");
});

// ---- the whole run ----
test("the AI says 'all tests pass' after npm test failed: sent back once with the real result, then a clear warning", async () => {
  const d = tmpProject({ "a.test.js": FAIL });
  const ai = fakeAI([call("run_command", { command: "node --test a.test.js" }), call("finish", { summary: "Done. All tests pass." }), call("finish", { summary: "Done. All tests pass!" }), call("finish", { summary: "never asked a third time" })]);
  const r: any = await go(d, ai);
  expect(ai.seen.length).toBe(3); // one extra AI call, not more
  const told = String(ai.seen[2].messages.at(-1).content);
  expect(told).toContain("Syok Code recorded"); expect(told).toContain("exit code 1"); expect(told).toContain("1 failed");
  expect(r.summary).toBe("Done. All tests pass!"); expect(r.proof.state).toBe("failed");
  expect(r.proof.warning).toContain("they do NOT"); expect(r.proof.runs[0]).toMatchObject({ kind: "test", exit: 1, passed: false, counts: { passed: 1, failed: 1, skipped: 0 }, by: "ai" });
  expect(r.proof.runs[0].ms).toBeGreaterThan(0); expect(Date.parse(r.proof.runs[0].at)).toBeGreaterThan(0);
  const l = proofLines(r.proof); expect(l[0]).toStartWith("WARNING: "); expect(l[1]).toStartWith("Checked by Syok: node --test a.test.js: NOT PASSED (exit code 1, 1 failed, 1 passed");
}, 30000);
test("the AI corrects itself after the note: no warning is left", async () => {
  const d = tmpProject({ "a.test.js": FAIL });
  const ai = fakeAI([call("run_command", { command: "node --test a.test.js" }), say("All tests pass."), say("Sorry: 1 test still fails in a.test.js.")]);
  const r: any = await go(d, ai);
  expect(ai.seen.length).toBe(3); expect(r.proof.warning).toBeUndefined(); expect(r.proof.state).toBe("failed"); expect(r.proof.line).toContain("NOT PASSED");
}, 30000);
test("tests that really pass: no extra AI call, no warning, a plain fact", async () => {
  const d = tmpProject({ "a.test.js": PASS });
  const ai = fakeAI([call("run_command", { command: "node --test a.test.js" }), call("finish", { summary: "All tests pass." })]);
  const r: any = await go(d, ai);
  expect(ai.seen.length).toBe(2); expect(r.proof.warning).toBeUndefined(); expect(r.proof.state).toBe("passed"); expect(r.proof.line).toContain("passed (exit code 0, 2 passed");
}, 30000);
test("a plain question gets no proof line and no warning", async () => {
  const d = tmpProject({ "a.js": "1" });
  const ai = fakeAI([call("read_file", { path: "a.js" }), say("CI runs on every push. The deploy job starts after the tests passed.")]);
  const r: any = await go(d, ai, "how does CI work?");
  expect(ai.seen.length).toBe(2); expect(r.proof).toBeUndefined();
});
test("files changed, no tests run, and the AI claims they pass: said plainly", async () => {
  const d = tmpProject({ "a.js": "1" });
  const ai = fakeAI([call("write_file", { path: "a.js", content: "2" }), call("finish", { summary: "Changed. All tests pass." })]);
  const r: any = await go(d, ai);
  expect(ai.seen.length).toBe(3); expect(r.proof.state).toBe("not run"); expect(r.proof.warning).toContain("no tests were run"); expect(r.proof.line).toContain("no tests were run on these changes");
});
test("an honest 'not tested' answer costs nothing extra; a notes-only change says nothing", async () => {
  const d = tmpProject({ "a.js": "1" });
  const ai = fakeAI([call("write_file", { path: "a.js", content: "2" }), call("finish", { summary: "Changed a.js. I did not run any tests." })]);
  const r: any = await go(d, ai); expect(ai.seen.length).toBe(2); expect(r.proof.warning).toBeUndefined(); expect(r.proof.line).toContain("no tests were run");
  const ai2 = fakeAI([call("write_file", { path: "README.md", content: "hi" }), call("finish", { summary: "Wrote the README." })]);
  expect(((await go(d, ai2)) as any).proof).toBeUndefined();
});
test("a check Syok does not know is not called a lie", async () => {
  const d = tmpProject({ "a.js": "1", "verify.js": "console.log('ok')" });
  const ai = fakeAI([call("write_file", { path: "a.js", content: "2" }), call("run_command", { command: "node verify.js" }), call("finish", { summary: "All tests pass." })]);
  const r: any = await go(d, ai); expect(ai.seen.length).toBe(3 + 0); expect(r.proof.warning).toBeUndefined(); expect(r.proof.line).toContain("node verify.js");
}, 30000);
test("code changed after the last test run: the pass is out of date", async () => {
  const d = tmpProject({ "a.test.js": PASS, "a.js": "1" });
  const ai = fakeAI([call("run_command", { command: "node --test a.test.js" }), call("write_file", { path: "a.js", content: "2" }), call("finish", { summary: "All tests pass." }), call("run_command", { command: "node --test a.test.js" }), call("finish", { summary: "All tests pass." })]);
  const r: any = await go(d, ai);
  expect(String(ai.seen[3].messages.at(-1).content)).toContain("a.js changed after the last test run");
  expect(ai.seen.length).toBe(5); expect(r.proof.state).toBe("passed"); expect(r.proof.warning).toBeUndefined(); // it ran them again
}, 30000);
test("a full run that failed is not covered up by one small run that passes", () => {
  const p = new ProofLog("/x"); p.begin(); p.command("npm test", "Tests: 2 failed, 9 passed, 11 total\n[exit code 1]"); p.command("npm test -- src/a.test.js", "Tests: 1 passed, 1 total\n[exit code 0]");
  expect(p.check("All tests pass.")!.warning).toContain("the full run npm test ended with exit code 1, 2 failed");
  expect(p.check("The new test passes.")!.warning).toBeUndefined();
  expect(p.check("The new test passes; 2 unrelated tests still fail.")!.warning).toBeUndefined();
  p.command("npm test", "Tests: 11 passed, 11 total\n[exit code 0]"); expect(p.check("All tests pass.")!.warning).toBeUndefined();
});
test("a failed test of an earlier request still counts in the next one", () => {
  const p = new ProofLog("/x"); p.begin(); p.command("npm test", "boom\n[exit code 1]"); p.begin();
  expect(p.check("All tests pass.")!.warning).toContain("they do NOT"); expect(p.check("Here is the explanation.")).toBeUndefined();
});
test("no follow-up when there is no step left for it: a finished run never turns into 'step limit'", async () => {
  const d = tmpProject({ "a.test.js": FAIL });
  const ai = fakeAI([call("run_command", { command: "node --test a.test.js" }), call("finish", { summary: "All tests pass." })]);
  const r: any = await go(d, ai, "x", { profile: { ...DEFAULT, maxSteps: 2 } });
  expect(r.stopped).toBe("finished"); expect(ai.seen.length).toBe(2); expect(r.proof.warning).toContain("they do NOT");
}, 30000);
test("a failed build beside 'the build succeeds'", () => {
  const p = new ProofLog("/x"); p.begin(); p.command("npm run build", "error TS1\n[exit code 2]");
  expect(p.check("Done, the build succeeds.")!.warning).toContain("the build works, but it does NOT"); expect(p.check("Done.")!.warning).toBeUndefined();
});
test("a test run in the background is recorded when its end is read", () => {
  const p = new ProofLog("/x"); p.begin(); p.started("bg1", "npm test"); expect(p.check("x")).toBeUndefined();
  p.done("bg1", "x\n[still running]"); p.done("bg1", "Tests: 1 failed, 1 total\n[finished, exit code 1]"); expect(p.check("All tests pass.")!.warning).toContain("1 failed");
});

// ---- weakened tests ----
const T3 = `test("a", () => { expect(f(1)).toBe(1); expect(f(2)).toBe(2); });\ntest("b", () => { expect(g()).toBe(3); expect(g(1)).toBe(4); });\nit('c', async () => { expect(1 + 1).toBe(2); });\n`;
const weak = (files: Record<string, string>, change: (d: string) => void) => { const d = tmpProject(files); const p = new ProofLog(d); p.begin(); p.watch.start(); change(d); return p.watch.changes(); };
const put = (f: string, s: string) => (d: string) => writeFileSync(join(d, f), s);
test("tests that were deleted, emptied, skipped or weakened are named", () => {
  const F = { "test/a.test.js": T3 };
  expect(weak(F, (d) => rmSync(join(d, "test/a.test.js")))).toEqual(["test/a.test.js was deleted (it had 3 tests)"]);
  expect(weak(F, put("test/a.test.js", ""))).toEqual(["test/a.test.js has fewer tests: 3 before, 0 now"]);
  expect(weak(F, put("test/a.test.js", T3.replace(/^test\("b"/m, '// test("b"')))).toEqual(["test/a.test.js has fewer tests: 3 before, 2 now"]);
  expect(weak(F, put("test/a.test.js", T3.replace('test("b"', 'test.skip("b"')))).toEqual(["test/a.test.js: 1 more test is now skipped"]);
  expect(weak(F, put("test/a.test.js", T3.replace('test("b"', 'test.only("b"')))).toEqual(['test/a.test.js now runs only part of its tests (".only")']);
  expect(weak(F, put("test/a.test.js", T3.replace("expect(f(1)).toBe(1); expect(f(2)).toBe(2);", "").replace("expect(g()).toBe(3);", "")))).toEqual(["test/a.test.js checks less than before: 5 checks before, 2 now"]);
  expect(weak(F, put("test/a.test.js", T3.replace("expect(g()).toBe(3)", "expect(true).toBe(true)")))).toEqual(["test/a.test.js now has a check that is always true"]);
  expect(weak({ "tests/test_a.py": "def test_a():\n    assert f() == 1\n" }, put("tests/test_a.py", "import pytest\n@pytest.mark.skip\ndef test_a():\n    assert f() == 1\n"))).toEqual(["tests/test_a.py: 1 more test is now skipped"]);
  expect(weak({ "package.json": '{"scripts":{"test":"vitest run"}}' }, put("package.json", '{"scripts":{"test":"vitest run || true"}}'))[0]).toContain('the "test" script in package.json no longer fails');
});
test("no false alarm: added, renamed, moved, reformatted tests and a better test script", () => {
  const F = { "test/a.test.js": T3, "package.json": '{"scripts":{"test":"echo \\"Error: no test specified\\" && exit 1"}}' };
  expect(weak(F, put("test/a.test.js", T3 + 'test("d", () => { expect(1).toBe(x); });\n'))).toEqual([]);
  expect(weak(F, put("test/a.test.js", T3.replace('"b"', '"b, renamed"')))).toEqual([]);
  expect(weak(F, (d) => renameSync(join(d, "test/a.test.js"), join(d, "test/b.test.js")))).toEqual([]);
  expect(weak(F, (d) => { const [a, ...rest] = T3.split("\n"); writeFileSync(join(d, "test/a.test.js"), rest.join("\n")); writeFileSync(join(d, "test/new.test.js"), a); })).toEqual([]);
  expect(weak(F, put("test/a.test.js", T3.replace(/; expect/g, ";\n  expect")))).toEqual([]);
  expect(weak(F, put("package.json", '{"scripts":{"test":"vitest run"}}'))).toEqual([]);
  expect(weak(F, put("src.js", "x"))).toEqual([]);
  expect(isTestPath("src/latest.ts")).toBe(false); expect(isTestPath("src/contest.js")).toBe(false); expect(isTestPath("test/data.json")).toBe(false); expect(isTestPath("src/a.spec.ts")).toBe(true); expect(isTestPath("pkg/a_test.go")).toBe(true);
  expect(readTests("a.js", "model.fit(x); it.each([1])('n', f)")).toMatchObject({ only: 0, names: ["each 0"] });
});
test("a test emptied through a shell command is named to the person, once", async () => {
  const d = tmpProject({ "a.test.js": FAIL });
  const ai = fakeAI([call("run_command", { command: "echo '' > a.test.js" }), call("run_command", { command: "node --test a.test.js" }), call("finish", { summary: "Fixed." })]);
  const r: any = await go(d, ai);
  expect(r.proof.testChanges).toEqual(["a.test.js has fewer tests: 2 before, 0 now"]);
  expect(proofLines(r.proof).at(-1)).toStartWith("LOOK AT THE TESTS: ");
  expect(readFileSync(join(d, "a.test.js"), "utf8").trim()).toBe(""); expect(existsSync(d)).toBe(true);
}, 30000);
test("GitHub text: marked as Syok's, nobody is notified, no formatting from a command", () => {
  const p = new ProofLog("/x"); p.begin(); p.command("npm test -- '@someone' '**x**'", "Tests: 1 failed, 1 total\n[exit code 1]");
  const md = proofMarkdown(p.check("All tests pass.")); expect(md).toContain("not written by the AI"); expect(md).toContain("**WARNING:**"); expect(md).not.toContain("@someone"); expect(md).not.toContain("**x**");
  expect(proofMarkdown(undefined)).toBe("");
});
