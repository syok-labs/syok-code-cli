import { test, expect, beforeAll, afterAll, setDefaultTimeout } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { tmpProject } from "./helpers.ts";
import { parseTaskArg, findTask, parseTasks } from "../src/spec.ts";

setDefaultTimeout(60000);
let server: ReturnType<typeof Bun.serve>;
let hits = 0;
beforeAll(() => {
  server = Bun.serve({ port: 0, fetch() { hits++; return Response.json({ choices: [{ message: { role: "assistant", content: "done" } }], usage: { total_tokens: 1 } }); } });
});
afterAll(() => server.stop(true));

const TASKS = "- [ ] 1. First\n  - [ ] 1.1 Sub one\n- [ ] 2. Second\n- [x] 3. Third\n";
const proj = () => tmpProject({ ".syok/specs/s/tasks.md": TASKS, ".syok/specs/s/requirements.md": "r", ".syok/specs/s/design.md": "d", ".syok/specs/s/.config.json": JSON.stringify({ type: "feature", workflow: "requirements-first" }) });

async function run(dir: string, args: string[], stdin?: string) {
  const p = Bun.spawn({
    cmd: ["bun", "run", join(import.meta.dir, "../src/main.ts"), "spec", "run", "s", "--cwd", dir, ...args],
    env: { ...process.env, SYOK_BASE_URL: `http://127.0.0.1:${server.port}`, SYOK_API_KEY: "syk_test" },
    stdin: stdin === undefined ? "ignore" : new Blob([stdin]), stdout: "pipe", stderr: "pipe",
  });
  const code = await p.exited;
  return { code, out: await new Response(p.stdout).text(), err: await new Response(p.stderr).text() };
}
const tasksOf = (d: string) => readFileSync(join(d, ".syok/specs/s/tasks.md"), "utf8");

test("parseTaskArg: both --task=2 and --task 2", () => {
  expect(parseTaskArg(["--task=2"])).toBe("2");
  expect(parseTaskArg(["--task", "2.1"])).toBe("2.1");
  expect(parseTaskArg(["--all"])).toBeUndefined();
  expect(parseTaskArg(["--task"])).toBeUndefined();
});

test("findTask finds sub-tasks like 1.1", () => {
  expect(findTask(parseTasks(TASKS), "1.1")?.title).toBe("Sub one");
});

test("spec run --task 2 (separate args) runs task 2, not task 1", async () => {
  const d = proj();
  const r = await run(d, ["--task", "2"]);
  expect(r.code).toBe(0);
  const t = parseTasks(tasksOf(d));
  expect(t.find((x) => x.id === "2")?.done).toBe(true);
  expect(t.find((x) => x.id === "1")?.done).toBe(false);
});

test("spec run --task=2 still works", async () => {
  const d = proj();
  expect((await run(d, ["--task=2"])).code).toBe(0);
  expect(parseTasks(tasksOf(d)).find((x) => x.id === "2")?.done).toBe(true);
});

test("spec run --task 1.1 runs a sub-task", async () => {
  const d = proj();
  expect((await run(d, ["--task", "1.1"])).code).toBe(0);
  expect(findTask(parseTasks(tasksOf(d)), "1.1")?.done).toBe(true);
});

test("running an already-done task keeps it done (never reopens)", async () => {
  const d = proj();
  const r = await run(d, ["--task", "3"]);
  expect(r.code).toBe(0);
  expect(parseTasks(tasksOf(d)).find((x) => x.id === "3")?.done).toBe(true);
  await run(d, ["--task=3"]);
  expect(parseTasks(tasksOf(d)).find((x) => x.id === "3")?.done).toBe(true);
});

test("ask(): y/yes true, anything else false, no 'ask is not defined'", async () => {
  for (const [input, want] of [["y\n", "true"], ["YES\n", "true"], ["n\n", "false"], ["\n", "false"], ["", "false"]] as const) {
    const p = Bun.spawn({
      cmd: ["bun", "-e", `import {ask} from ${JSON.stringify(join(import.meta.dir, "../src/spec.ts"))}; console.log("R:"+await ask("Q?"))`],
      stdin: new Blob([input]), stdout: "pipe", stderr: "pipe",
    });
    await p.exited;
    expect(await new Response(p.stdout).text()).toContain("R:" + want);
  }
});

test("tickTask keeps sub-tasks in tasks.md", async () => {
  const { tickTask } = await import("../src/spec.ts");
  const out = tickTask("- [ ] 1. Alpha\n  - [ ] 1.1 Sub\n- [ ] 2. Beta\n", "2");
  expect(findTask(parseTasks(out), "1.1")?.title).toBe("Sub");
});
