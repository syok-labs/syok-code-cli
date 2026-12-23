// Workflow "wait" step: fixed pause, until a file exists, until a command exits 0; timeout and validation.
// The AI is a local fake Bun.serve (answers 200); CLI runs are async Bun.spawn pointed at it with SYOK_BASE_URL.
import { test, expect, beforeAll, afterAll } from "bun:test";
import { mkdirSync, writeFileSync, readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { runWorkflow, validateWorkflow, outlineWorkflow, validateWait, runWait } from "../src/workflow.ts";
import { tmpDir } from "./helpers.ts";
import { call } from "./helpers.ts";

let ai: any; const asked: string[] = [];
beforeAll(() => { ai = Bun.serve({ port: 0, hostname: "127.0.0.1", async fetch(req) {
  const b: any = await req.json().catch(() => ({})); asked.push(String([...(b.messages || [])].reverse().find((m: any) => m.role === "user")?.content || ""));
  return Response.json({ choices: [{ message: call("finish", { summary: "done" }) }], usage: { total_tokens: 1 } });
} }); });
afterAll(() => ai.stop(true));

const proj = (steps: any[]) => { const root = tmpDir("syok-wait-"); mkdirSync(join(root, ".syok/workflows"), { recursive: true }); writeFileSync(join(root, ".syok/workflows/w.json"), JSON.stringify({ name: "w", description: "d", steps })); return root; };
const run = (root: string) => runWorkflow({ root, name: "w", task: "T", base: `http://127.0.0.1:${ai.port}`, key: "syk_test", model: "m", mode: "auto", settings: {}, profile: {}, ask: async () => "", log: () => {} });
const lastRun = (root: string, step: string) => { const d = join(root, ".syok/workflows/runs"); const r = readdirSync(d)[0]; return readFileSync(join(d, r, step, "output.txt"), "utf8"); };

test("validation: exactly one kind, numbers in range, timeout only for conditions", () => {
  expect(validateWait("s", { seconds: 5 })).toEqual([]);
  expect(validateWait("s", { minutes: 2 })).toEqual([]);
  expect(validateWait("s", { until_file: "a.txt", timeout_sec: 30, poll_sec: 1 })).toEqual([]);
  expect(validateWait("s", {})[0]).toContain("needs one of");
  expect(validateWait("s", { seconds: 1, minutes: 1 })[0]).toContain("only one of");
  expect(validateWait("s", { seconds: -1 })[0]).toContain("seconds must be a number");
  expect(validateWait("s", { seconds: 999999 })[0]).toContain("between");
  expect(validateWait("s", { seconds: 1, timeout_sec: 5 }).join()).toContain("timeout_sec only applies");
  expect(validateWait("s", { until_command: "  " }).join()).toContain("non-empty command");
  expect(validateWait("s", "5").join()).toContain("must be an object");
  const w: any = { name: "w", description: "d", steps: [{ id: "a", wait: { seconds: 0 } }] };
  expect(validateWorkflow("w", w).join()).toContain("step a wait seconds");
  expect(validateWorkflow("w", { ...w, steps: [{ id: "a", wait: { seconds: 1 } }] })).toEqual([]);
  expect(outlineWorkflow({ ...w, steps: [{ id: "a", wait: { until_file: "x", timeout_sec: 9 } }] })).toContain("wait: until file x exists (timeout 9s)");
});

test("fixed wait: really pauses, then the next step runs", async () => {
  asked.length = 0; const root = proj([{ id: "p", wait: { seconds: 0.3 } }, { id: "after", agent: { name: "w", prompt: "AFTER wait" } }]);
  const t0 = Date.now(); const r = await run(root);
  expect(r.status).toBe("completed"); expect(Date.now() - t0).toBeGreaterThanOrEqual(290);
  expect(asked.some((a) => a.startsWith("AFTER wait"))).toBe(true); expect(lastRun(root, "p")).toContain("waited 0.3 seconds");
});

test("until_file: continues as soon as the file appears", async () => {
  const root = proj([{ id: "f", wait: { until_file: "ready.flag", timeout_sec: 5, poll_sec: 0.05 } }]);
  setTimeout(() => writeFileSync(join(root, "ready.flag"), "1"), 200);
  const t0 = Date.now(); const r = await run(root);
  expect(r.status).toBe("completed"); expect(Date.now() - t0).toBeGreaterThanOrEqual(150); expect(Date.now() - t0).toBeLessThan(4000);
});

test("until_command: retries until exit 0", async () => {
  const root = proj([{ id: "c", wait: { until_command: "test -f go", timeout_sec: 5, poll_sec: 0.1 } }]);
  setTimeout(() => writeFileSync(join(root, "go"), ""), 300);
  expect((await run(root)).status).toBe("completed");
  expect(lastRun(root, "c")).toContain("command exited 0");
});

test("timeout: the run fails with a clear message and later steps do not run", async () => {
  asked.length = 0; const root = proj([{ id: "c", wait: { until_file: "never.txt", timeout_sec: 1, poll_sec: 0.1 } }, { id: "after", agent: { name: "w", prompt: "AFTER wait" } }]);
  const errs: string[] = []; const orig = console.error; console.error = (...a: any[]) => { errs.push(a.join(" ")); };
  let r: any; try { r = await run(root); } finally { console.error = orig; }
  expect(r.status).toBe("gate failed"); expect(asked.length).toBe(0);
  expect(errs.join("\n")).toContain("Timed out after 1 seconds waiting for file never.txt to exist");
  expect(lastRun(root, "c")).toContain("Timed out after 1 seconds");
  const rr = await runWait(root, { until_command: "exit 3", timeout_sec: 1, poll_sec: 0.2 }, async () => ({ code: 3, output: "nope" }));
  expect(rr.ok).toBe(false); expect(rr.output).toContain("to exit 0"); expect(rr.output).toContain("last exit code 3: nope");
});

test("CLI: `syok workflow validate` reports a bad wait step and accepts a good one", async () => {
  const bad = proj([{ id: "a", wait: { seconds: 1, until_file: "x" } }]);
  const good = proj([{ id: "a", wait: { minutes: 1 } }]);
  const go = async (cwd: string) => { const p = Bun.spawn(["bun", join(import.meta.dir, "../src/main.ts"), "workflow", "validate", "w"], { cwd, env: { ...process.env, SYOK_BASE_URL: `http://127.0.0.1:${ai.port}`, SYOK_API_KEY: "syk_test", HOME: cwd }, stdout: "pipe", stderr: "pipe" });
    const [o, e, c] = await Promise.all([new Response(p.stdout).text(), new Response(p.stderr).text(), p.exited]); return { o, e, c }; };
  const b = await go(bad); expect(b.c).toBe(1); expect(b.e).toContain("only one of seconds, minutes, until_file or until_command");
  const g = await go(good); expect(g.c).toBe(0); expect(g.o).toContain("Workflow is valid.");
});
