// Found by the last review: the pull request must never say "passed" when files changed after the test run.
// `syok pr` gets this right (pr.ts replay: "dirty"). The GitHub job's pull request does not: it takes the run's own proof
// (action.ts: prSection(recordOf(out.proof), ...)), and that record only knows about edits made with the edit tools.
// A command that rewrites code after the tests (sed, a script, a formatter) leaves "## Tests: passed / Recorded by Syok Code, not written by the AI".
import { test, expect } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { tmpProject, fakeAI, call } from "./helpers.ts";
import { runAgent } from "../src/agent.ts";
import { recordOf, prSection } from "../src/readfirst.ts";
import { chatRecord } from "../src/pr.ts";
import { saveSession } from "../src/session.ts";

const proj = () => tmpProject({ "package.json": JSON.stringify({ scripts: { test: "node t.js" } }), "t.js": "console.log(' 3 pass\\n 0 fail');process.exit(0)\n", "a.js": "1\n", "b.js": "1\n" });
/** The job as main.ts runs it: the AI edits, runs the tests (they pass), then runs `after`, then finishes. */
async function job(after: string) {
  const d = proj();
  const ai = fakeAI([call("read_file", { path: "a.js" }), call("edit_file", { path: "a.js", old_text: "1", new_text: "2" }), call("run_command", { command: "npm test" }), call("run_command", { command: after }), call("todo", { todos: [] }), call("finish", { summary: "All tests pass." })]);
  const r = await runAgent({ root: d, task: "do it", base: "http://x", key: "k", model: "m", mode: "auto", fetchImpl: ai.f, settings: { checks: false } });
  return { d, body: prSection(recordOf(r.proof), []) }; // what action.ts puts at the top of the pull request
}
for (const [what, cmd, file, now] of [
  ["a file the AI never edited", "sed -i s/1/9/ b.js", "b.js", "9\n"],
  ["the file the AI edited", "sed -i s/2/9/ a.js", "a.js", "9\n"],
  ["a file, from a script", "node -e \"require('fs').writeFileSync('b.js','9')\"", "b.js", "9"],
] as const) test(`GitHub job: after the tests passed a command rewrites ${what}: the body must not say passed`, async () => {
  const { d, body } = await job(cmd);
  expect(readFileSync(join(d, file), "utf8")).toBe(now); // the code really changed after the run
  expect(body).not.toContain("## Tests: passed"); 
});

// The same family on `syok pr`: one line that runs the tests and then changes files counts as a clean pass.
test("syok pr: 'npm test && sed -i ...' in one line must not be a clean pass", () => {
  const d = tmpProject({});
  const callOf = (id: string, name: string, args: any) => ({ role: "assistant", content: "", tool_calls: [{ id, type: "function", function: { name, arguments: JSON.stringify(args) } }] });
  const answer = (id: string, content: string) => ({ role: "tool", tool_call_id: id, content });
  saveSession(d, { id: "20260101000000-aaaa", model: "m", mode: "auto", messages: [{ role: "user", content: "do it" }, callOf("c0", "edit_file", { path: "src/auth.ts" }), answer("c0", "Edited src/auth.ts"), callOf("c1", "run_command", { command: "npm test && sed -i s/a/b/ src/auth.ts" }), answer("c1", " 5 pass\n 0 fail\n[exit code 0]"), { role: "assistant", content: "All tests pass." }] as any });
  expect(chatRecord(d, []).verdict).not.toBe("passed"); 
});
