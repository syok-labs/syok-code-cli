// Schedule fixes: job runs on cron, the prompt reaches the job, remove asks (or demands --yes).
import { test, expect, beforeAll, afterAll } from "bun:test";
import { mkdtempSync, mkdirSync, writeFileSync, existsSync, rmSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { workflowYaml, addSchedule } from "../src/schedule.ts";
import { call } from "./helpers.ts";
const MAIN = join(import.meta.dir, "../src/main.ts");

test("generated job runs for schedule and workflow_dispatch, and hands the prompt file to syok action", () => {
  const y = workflowYaml("daily-report", ["0", "9", "*", "*", "*"]);
  expect(y).toContain("github.event_name == 'schedule'"); expect(y).toContain("github.event_name == 'workflow_dispatch'");
  expect(y).toContain("run: syok action --task-file .syok/schedules/daily-report.md");
  expect(y).not.toContain("prompt text");
});

let ai: any; const seen: string[] = [];
beforeAll(() => { ai = Bun.serve({ port: 0, hostname: "127.0.0.1", async fetch(req) {
  const b: any = await req.json().catch(() => ({})); seen.push(String((b.messages || []).find((m: any) => m.role === "user")?.content || ""));
  return Response.json({ choices: [{ message: call("finish", { summary: "scheduled work done" }) }], usage: { total_tokens: 1 } });
} }); });
afterAll(() => ai.stop(true));

const sh = async (cwd: string, args: string[], stdin?: string) => { const p = Bun.spawn({ cmd: [process.execPath, MAIN, ...args], cwd, env: { ...process.env, HOME: cwd, SYOK_BASE_URL: `http://127.0.0.1:${ai.port}`, SYOK_API_KEY: "k" }, stdin: stdin === undefined ? "ignore" : Buffer.from(stdin), stdout: "pipe", stderr: "pipe" });
  const [o, e] = await Promise.all([new Response(p.stdout).text(), new Response(p.stderr).text()]); const code = await p.exited; return { exitCode: code, stdout: o, stderr: e }; };

test("syok action --task-file reads the schedule's prompt and runs it", async () => {
  const d = mkdtempSync(join(tmpdir(), "syok-sch-act-")); seen.length = 0;
  try {
    expect(addSchedule("nightly", "UNIQUE-PROMPT-123 summarise the repo", ["0", "3", "*", "*", "*"], false, d).ok).toBe(true);
    const r = await sh(d, ["action", "--no-confine", "--task-file", ".syok/schedules/nightly.md"]);
    expect(r.exitCode).toBe(0); expect(r.stdout).toContain("scheduled work done");
    expect(seen.some((s) => s.includes("UNIQUE-PROMPT-123"))).toBe(true);
  } finally { rmSync(d, { recursive: true, force: true }); }
}, 60000);

test("syok action --task-file refuses paths outside .syok/schedules", async () => {
  const d = mkdtempSync(join(tmpdir(), "syok-sch-act2-")); writeFileSync(join(d, "evil.md"), "do bad");
  try { const r = await sh(d, ["action", "--no-confine", "--task-file", "evil.md"]); expect(r.exitCode).toBe(2); expect(r.stderr).toContain(".syok/schedules"); }
  finally { rmSync(d, { recursive: true, force: true }); }
}, 60000);

test("schedule remove without --yes and no terminal: says --yes is required, exits 1, removes nothing", async () => {
  const d = mkdtempSync(join(tmpdir(), "syok-sch-rm-"));
  try {
    addSchedule("gone", "p", ["0", "3", "*", "*", "*"], false, d);
    const r = await sh(d, ["schedule", "remove", "gone"], "y\n"); const out = r.stdout + r.stderr;
    expect(r.exitCode).toBe(1); expect(out).toContain("--yes"); expect(out).not.toContain("Waiting for confirmation");
    expect(existsSync(join(d, ".syok/schedules/gone.md"))).toBe(true);
    expect((await sh(d, ["schedule", "remove", "gone", "--yes"])).exitCode).toBe(0);
    expect(existsSync(join(d, ".syok/schedules/gone.md"))).toBe(false);
  } finally { rmSync(d, { recursive: true, force: true }); }
});
