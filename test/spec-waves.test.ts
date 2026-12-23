import { test, expect, beforeAll, afterAll, setDefaultTimeout } from "bun:test";
import { readFileSync, existsSync } from "node:fs";
import { join } from "node:path";
import { spawnSync } from "node:child_process";
import { tmpProject } from "./helpers.ts";
import { planWaves, hasDependencies, markTaskDone, describeWaves } from "../src/spec.ts";

setDefaultTimeout(90000);
// Fake AI: a task whose text says "WRITE <file>" gets a write_file call, then "done". Every request is held for DELAY ms and the
// highest number of requests in flight at once is recorded, so a test can tell parallel from one-after-another.
let server: ReturnType<typeof Bun.serve>; let inflight = 0, peak = 0; const DELAY = 400; const taskLog: string[] = [];
beforeAll(() => {
  server = Bun.serve({ port: 0, async fetch(req) {
    const body: any = await req.json(); const msgs: any[] = body.messages || [];
    inflight++; peak = Math.max(peak, inflight); await Bun.sleep(DELAY); inflight--;
    const first = String(msgs.find((m) => m.role === "user")?.content || "");
    const wants = /Task: [^\n]*\bWRITE ([\w./-]+)/.exec(first);
    const sawTool = msgs.some((m) => m.role === "tool");
    if (wants && !sawTool) {
      taskLog.push(wants[1]);
      return Response.json({ choices: [{ message: { role: "assistant", content: "", tool_calls: [{ id: "c1", type: "function", function: { name: "write_file", arguments: JSON.stringify({ path: wants[1], content: "made by " + wants[1] + "\n" }) } }] } }], usage: { total_tokens: 1 } });
    }
    if (/Task: [^\n]*\bBOOM/.test(first)) return new Response("boom", { status: 500 });
    return Response.json({ choices: [{ message: { role: "assistant", content: "done" } }], usage: { total_tokens: 1 } });
  } });
});
afterAll(() => server.stop(true));

const sh = (d: string, ...a: string[]) => spawnSync("git", a, { cwd: d, encoding: "utf8", env: { ...process.env, GIT_AUTHOR_NAME: "t", GIT_AUTHOR_EMAIL: "t@t", GIT_COMMITTER_NAME: "t", GIT_COMMITTER_EMAIL: "t@t" } });
function project(tasks: string, git = true, extra: Record<string, string> = {}) {
  const d = tmpProject({ ".syok/specs/s/tasks.md": tasks, ".syok/specs/s/requirements.md": "r", ".syok/specs/s/design.md": "d", ".syok/specs/s/.config.json": JSON.stringify({ type: "feature", workflow: "requirements-first" }), "README.txt": "x\n", ...extra });
  if (git) { sh(d, "init", "-q"); sh(d, "add", "-A"); sh(d, "commit", "-q", "-m", "init"); }
  return d;
}
async function run(dir: string, args: string[]) {
  inflight = 0; peak = 0; taskLog.length = 0;
  const p = Bun.spawn({ cmd: ["bun", "run", join(import.meta.dir, "../src/main.ts"), "spec", "run", "s", "--cwd", dir, ...args], env: { ...process.env, SYOK_BASE_URL: `http://127.0.0.1:${server.port}`, SYOK_API_KEY: "syk_test" }, stdin: "ignore", stdout: "pipe", stderr: "pipe" });
  const code = await p.exited;
  return { code, out: await new Response(p.stdout).text(), err: await new Response(p.stderr).text(), peak };
}
const tasksOf = (d: string) => readFileSync(join(d, ".syok/specs/s/tasks.md"), "utf8");

test("planWaves: layers from depends, inline and indented, parents expand to sub-tasks", () => {
  const p = planWaves("- [ ] 1. Base\n  - [ ] 1.1 Sub a\n  - [ ] 1.2 Sub b\n- [ ] 2. Other\n- [ ] 3. Last (depends: 1, 2)\n- [ ] 4. Mid\n  depends: 2\n");
  expect(p.waves.map((w) => w.map((t) => t.id))).toEqual([["1.1", "1.2", "2"], ["3", "4"]]);
  expect(p.waves[1].find((t) => t.id === "3")!.deps.sort()).toEqual(["1.1", "1.2", "2"]);
  expect(p.waves[1].find((t) => t.id === "3")!.title).toBe("Last");
  expect(describeWaves("s", p)).toContain("Wave 1 (in parallel, 3 tasks)");
});

test("planWaves: a done dependency is satisfied; hasDependencies", () => {
  const t = "- [x] 1. Done\n- [ ] 2. Next depends: 1\n";
  expect(planWaves(t).waves.map((w) => w.map((x) => x.id))).toEqual([["2"]]);
  expect(hasDependencies(t)).toBe(true); expect(hasDependencies("- [ ] 1. A task\n")).toBe(false);
});

test("planWaves: cycles, missing ids, duplicates and bad entries give clear errors", () => {
  expect(() => planWaves("- [ ] 1. A task depends: 2\n- [ ] 2. B task depends: 1\n")).toThrow(/Dependency cycle in tasks.md: 1 -> 2 -> 1|Dependency cycle in tasks.md: 2 -> 1 -> 2/);
  expect(() => planWaves("- [ ] 1. A task depends: 1\n")).toThrow(/cycle.*1 -> 1/);
  expect(() => planWaves("- [ ] 1. A task depends: 9\n")).toThrow("Task 1 depends on 9, but there is no task 9 in tasks.md.");
  expect(() => planWaves("- [ ] 1. A task\n- [ ] 1. B task\n")).toThrow("Task number 1 appears twice");
  expect(() => planWaves("- [ ] 1. A task depends: banana\n")).toThrow(/bad depends entry "banana"/);
});

test("markTaskDone changes only checkboxes, ticks a finished parent, keeps other lines", () => {
  const t = "- [ ] 1. P\n  _Requirements: 1_\n  - [ ] 1.1 A\n  - [ ] 1.2 B depends: 1.1\n- [ ] 2. Q\n  _Requirements: 2_\n";
  const a = markTaskDone(t, "1.1"); expect(a).toBe(t.replace("[ ] 1.1", "[x] 1.1"));
  const b = markTaskDone(a, "1.2"); expect(b).toContain("- [x] 1. P"); expect(b).toContain("_Requirements: 2_"); expect(b).toContain("- [ ] 2. Q");
  expect(markTaskDone(b, "1.2")).toBe(b);
});

test("--dry-run prints the wave plan first and runs nothing", async () => {
  const d = project("- [ ] 1. One WRITE a.txt\n- [ ] 2. Two WRITE b.txt\n- [ ] 3. Three depends: 1, 2\n");
  const r = await run(d, ["--all", "--dry-run"]);
  expect(r.code).toBe(0); expect(r.out).toContain("Wave plan for s: 3 tasks in 2 waves"); expect(r.out).toContain("Wave 1 (in parallel, 2 tasks)");
  expect(taskLog.length).toBe(0); expect(tasksOf(d)).not.toContain("[x]");
});

test("cycle and missing id: exit 1 with the message, nothing runs", async () => {
  const c = await run(project("- [ ] 1. A task depends: 2\n- [ ] 2. B task depends: 1\n"), ["--all"]);
  expect(c.code).toBe(1); expect(c.err).toContain("Dependency cycle in tasks.md"); expect(taskLog.length).toBe(0);
  const m = await run(project("- [ ] 1. A task depends: 7\n"), ["--all"]);
  expect(m.code).toBe(1); expect(m.err).toContain("Task 1 depends on 7, but there is no task 7");
});

test("a wave runs its tasks in parallel, each in its own copy; results are joined before the next wave", async () => {
  const d = project("- [ ] 1. One WRITE a.txt\n- [ ] 2. Two WRITE b.txt\n- [ ] 3. Three WRITE c.txt depends: 1, 2\n");
  const r = await run(d, ["--all", "--mode", "auto"]);
  expect(r.err).toBe(""); expect(r.code).toBe(0);
  expect(r.out.indexOf("Wave plan for s")).toBeLessThan(r.out.indexOf("Wave 1/2: running 2 tasks in parallel"));
  expect(r.peak).toBeGreaterThanOrEqual(2); // two workers asked at the same time
  for (const f of ["a.txt", "b.txt", "c.txt"]) expect(readFileSync(join(d, f), "utf8")).toBe("made by " + f + "\n");
  expect(taskLog.indexOf("c.txt")).toBeGreaterThan(Math.max(taskLog.indexOf("a.txt"), taskLog.indexOf("b.txt")));
  expect(tasksOf(d).match(/\[x\]/g)?.length).toBe(3);
  expect(existsSync(join(d, ".git/syok-parallel")) ? readdirOrEmpty(join(d, ".git/syok-parallel")) : []).toEqual([]); // copies removed
  expect(sh(d, "status", "--porcelain").stdout).not.toContain("tasks.md.orig");
});
const readdirOrEmpty = (p: string) => { try { return require("node:fs").readdirSync(p) as string[]; } catch { return []; } };

test("--workers 1 runs a wave one after another (no overlap)", async () => {
  const d = project("- [ ] 1. One WRITE a.txt\n- [ ] 2. Two WRITE b.txt\n- [ ] 3. Three depends: 1\n");
  const r = await run(d, ["--all", "--mode", "auto", "--workers", "1"]);
  expect(r.code).toBe(0); expect(r.peak).toBe(1); expect(r.out).toContain("one after another");
  expect(tasksOf(d).match(/\[x\]/g)?.length).toBe(3);
});

test("not a git folder: the wave runs one after another with a notice", async () => {
  const d = project("- [ ] 1. One WRITE a.txt\n- [ ] 2. Two WRITE b.txt\n", false);
  const r = await run(d, ["--all", "--waves", "--mode", "auto"]);
  expect(r.code).toBe(0); expect(r.out).toContain("not a git repository"); expect(r.peak).toBe(1); expect(existsSync(join(d, "b.txt"))).toBe(true);
});

test("a failed task stops before the next wave; finished tasks stay ticked", async () => {
  const d = project("- [ ] 1. Fine WRITE a.txt\n- [ ] 2. Bad BOOM\n- [ ] 3. After WRITE c.txt depends: 1, 2\n");
  const r = await run(d, ["--all", "--mode", "auto"]);
  expect(r.code).toBe(1); expect(r.err).toContain("Wave 1/2 did not finish"); expect(r.err).toContain("2 Bad");
  expect(existsSync(join(d, "c.txt"))).toBe(false);
  const t = tasksOf(d); expect(t).toContain("[x] 1. Fine"); expect(t).toContain("[ ] 2. Bad"); expect(t).toContain("[ ] 3. After");
}, 120000);

test("without any depends, --all keeps the old one-after-another run (no wave plan)", async () => {
  const d = project("- [ ] 1. First\n- [ ] 2. Second\n");
  const r = await run(d, ["--all"]);
  expect(r.code).toBe(0); expect(r.out).not.toContain("Wave plan"); expect(r.peak).toBe(1); expect(tasksOf(d).match(/\[x\]/g)?.length).toBe(2);
});
