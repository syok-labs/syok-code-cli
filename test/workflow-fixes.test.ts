// Workflow fixes: plain agent step uses the CLI's base/key/model, an approved loop carries on, loop.gate runs, init --force.
// The AI is a local fake server (async, answers 200): no real AI calls.
import { test, expect, beforeAll, afterAll } from "bun:test";
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, existsSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { runWorkflow, initWorkflow } from "../src/workflow.ts";
import { call } from "./helpers.ts";

let ai: any; const seen: { auth: string; model: string; task: string }[] = []; let reviewVerdict = "APPROVED";
beforeAll(() => {
  ai = Bun.serve({ port: 0, hostname: "127.0.0.1", async fetch(req) {
    const b: any = await req.json().catch(() => ({}));
    const first = String([...(b.messages || [])].reverse().find((m: any) => m.role === "user")?.content || "");
    seen.push({ auth: req.headers.get("authorization") || "", model: String(b.model || ""), task: first });
    const summary = /^Review/.test(first) ? reviewVerdict : "worked: " + first.slice(0, 40);
    return Response.json({ choices: [{ message: call("finish", { summary }) }], usage: { total_tokens: 1 } });
  } });
});
afterAll(() => ai.stop(true));

const proj = (steps: any[]) => {
  const root = mkdtempSync(join(tmpdir(), "syok-wf-fix-")); mkdirSync(join(root, ".syok/workflows"), { recursive: true });
  writeFileSync(join(root, ".syok/workflows/w.json"), JSON.stringify({ name: "w", description: "d", steps }));
  return root;
};
const run = (root: string) => runWorkflow({ root, name: "w", task: "T", base: `http://127.0.0.1:${ai.port}`, key: "syk_test", model: "m-test", mode: "auto", settings: {}, profile: {}, ask: async () => "", log: () => {} });
const loop = (extra: any = {}) => ({ id: "build", loop: { max: 2, body: { agent: { name: "w", prompt: "Build {{task}} notes:{{loop.notes}}" }, reviewers: [{ agent: { name: "r", prompt: "Review it" } }] }, ...extra } });

test("plain agent step uses the CLI's base, key and model (no base.trim crash)", async () => {
  seen.length = 0; const root = proj([{ id: "a", agent: { name: "w", prompt: "Do {{task}}" } }]);
  try {
    expect((await run(root)).status).toBe("completed");
    expect(seen.length).toBeGreaterThan(0); expect(seen[0].auth).toContain("syk_test"); expect(seen[0].model).toBe("m-test");
    expect(readFileSync(join(root, ".syok/workflows/runs", readdirOne(root), "a/output.txt"), "utf8")).toContain("worked: Do T");
  } finally { rmSync(root, { recursive: true, force: true }); }
});
function readdirOne(root: string) { return require("node:fs").readdirSync(join(root, ".syok/workflows/runs"))[0]; }

test("an approved loop does not end the run: later steps still run", async () => {
  seen.length = 0; reviewVerdict = "APPROVED"; const root = proj([loop(), { id: "after", agent: { name: "w", prompt: "AFTER-LOOP step" } }]);
  try {
    expect((await run(root)).status).toBe("completed");
    expect(seen.some((s) => s.task.startsWith("AFTER-LOOP"))).toBe(true);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test("a loop that is never approved still stops with 'not approved' and skips later steps", async () => {
  seen.length = 0; reviewVerdict = "needs work"; const root = proj([loop(), { id: "after", agent: { name: "w", prompt: "AFTER-LOOP step" } }]);
  try {
    expect((await run(root)).status).toBe("not approved");
    expect(seen.some((s) => s.task.startsWith("AFTER-LOOP"))).toBe(false);
  } finally { reviewVerdict = "APPROVED"; rmSync(root, { recursive: true, force: true }); }
});

test("loop.gate runs: passing gate lets the run go on; its command really ran", async () => {
  seen.length = 0; const root = proj([loop({ gate: { command: "echo ran > gate-ran.txt" } }), { id: "after", agent: { name: "w", prompt: "AFTER-LOOP step" } }]);
  try {
    expect((await run(root)).status).toBe("completed");
    expect(existsSync(join(root, "gate-ran.txt"))).toBe(true);
    expect(seen.some((s) => s.task.startsWith("AFTER-LOOP"))).toBe(true);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test("loop.gate failing: loops again up to max (gate output goes to the next pass), then 'gate failed'", async () => {
  seen.length = 0; const root = proj([loop({ gate: { command: "echo x >> count.txt; echo GATE-BOOM; exit 3" } }), { id: "after", agent: { name: "w", prompt: "AFTER-LOOP step" } }]);
  try {
    expect((await run(root)).status).toBe("gate failed");
    expect(readFileSync(join(root, "count.txt"), "utf8").trim().split("\n").length).toBe(2); // max 2 passes
    expect(seen.filter((s) => s.task.startsWith("Build")).length).toBe(2);
    expect(seen.filter((s) => s.task.startsWith("Build"))[1].task).toContain("GATE-BOOM"); // the notes carry the gate output
    expect(seen.some((s) => s.task.startsWith("AFTER-LOOP"))).toBe(false);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test("loop.gate failing once then passing: the run completes", async () => {
  seen.length = 0; const root = proj([loop({ gate: { command: "if [ -f ok ]; then exit 0; else touch ok; exit 1; fi" } })]);
  try { expect((await run(root)).status).toBe("completed"); expect(seen.filter((s) => s.task.startsWith("Build")).length).toBe(2); }
  finally { rmSync(root, { recursive: true, force: true }); }
});

test("initWorkflow: --force overwrites, no force keeps the old file", () => {
  const root = mkdtempSync(join(tmpdir(), "syok-wf-init-")); const f = join(root, ".syok/workflows/x.json");
  try {
    initWorkflow(root, "x", "first"); initWorkflow(root, "x", "second");
    expect(JSON.parse(readFileSync(f, "utf8")).description).toBe("first");
    initWorkflow(root, "x", "second", true);
    expect(JSON.parse(readFileSync(f, "utf8")).description).toBe("second");
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test("CLI: syok workflow init <name> \"desc\" --force overwrites and keeps the flag out of the description", async () => {
  const home = mkdtempSync(join(tmpdir(), "syok-wf-cli-")); const main = join(import.meta.dir, "..", "src", "main.ts");
  const go = async (...a: string[]) => { const p = Bun.spawn({ cmd: [process.execPath, main, "workflow", "init", "x", ...a], cwd: home, env: { ...process.env, HOME: home, SYOK_BASE_URL: "http://127.0.0.1:1", SYOK_API_KEY: "k" }, stdout: "pipe", stderr: "pipe" }); await p.exited; };
  try {
    await go("one"); await go("two"); const f = join(home, ".syok/workflows/x.json");
    expect(JSON.parse(readFileSync(f, "utf8")).description).toBe("one");
    await go("two", "--force"); expect(JSON.parse(readFileSync(f, "utf8")).description).toBe("two");
  } finally { rmSync(home, { recursive: true, force: true }); }
});
