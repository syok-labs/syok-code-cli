// FileSaved hooks and "prompt" hooks. The AI is a scripted fake (no network).
import { test, expect } from "bun:test";
import { readFileSync, existsSync } from "node:fs";
import { join } from "node:path";
import { runAgent } from "../src/agent.ts";
import { runHooks } from "../src/hooks.ts";
import { tmpProject, fakeAI, call } from "./helpers.ts";

const base = "http://fake";

test("FileSaved: fires after write_file and edit_file with path and tool on input; match filters by tool", async () => {
  const d = tmpProject({ "a.txt": "one" });
  const ai = fakeAI([call("write_file", { path: "sub/b.txt", content: "x" }), call("edit_file", { path: "a.txt", old_text: "one", new_text: "two" }), call("finish", { summary: "ok" })]);
  const hook = `cat > "$PWD/ev-$$.json"; echo saved`;
  const r = await runAgent({ root: d, task: "t", base, key: "k", mode: "auto", fetchImpl: ai.f, settings: { hooks: { FileSaved: [{ match: "write_file", command: hook }] } } });
  const files = require("node:fs").readdirSync(d).filter((f: string) => f.startsWith("ev-"));
  expect(files.length).toBe(1); // only the write_file call matched
  const ev = JSON.parse(readFileSync(join(d, files[0]), "utf8"));
  expect(ev.event).toBe("FileSaved"); expect(ev.tool).toBe("write_file"); expect(ev.path).toBe("sub/b.txt");
  expect(r.messages.some((m) => m.role === "tool" && m.name === "write_file" && /\[hook\] saved/.test(String(m.content)))).toBe(true);
  expect(r.messages.some((m) => m.role === "tool" && m.name === "edit_file" && /\[hook\]/.test(String(m.content)))).toBe(false);
});

test("FileSaved: a failed edit does not fire it; a hook that exits 2 only sends its message (the file stays saved)", async () => {
  const d = tmpProject({ "a.txt": "one" });
  const ai = fakeAI([call("edit_file", { path: "a.txt", old_text: "NOPE", new_text: "x" }), call("write_file", { path: "c.txt", content: "c" }), call("finish", { summary: "ok" })]);
  const r = await runAgent({ root: d, task: "t", base, key: "k", mode: "auto", fetchImpl: ai.f, settings: { hooks: { FileSaved: [{ command: "echo 'lint: bad style' >&2; echo ran >> log.txt; exit 2" }] } } });
  expect(readFileSync(join(d, "log.txt"), "utf8").trim().split("\n").length).toBe(1); // once: the failed edit did not fire
  expect(existsSync(join(d, "c.txt"))).toBe(true);
  expect(r.messages.some((m) => m.role === "tool" && m.name === "write_file" && /\[hook\] lint: bad style/.test(String(m.content)))).toBe(true);
});

test("FileSaved: Claude-style plugin hooks are not run for it (not a Claude event)", async () => {
  const r = await runHooks([{ claude: "*", command: "echo claude-ran" }], "FileSaved", { tool: "write_file", path: "a" }, process.cwd(), "write_file");
  expect(r.message + (r.notice || "") + (r.context || "")).not.toContain("claude-ran");
});

test("prompt hook: runs the helper (read-only, no hooks inside) and its notes go back to the AI", async () => {
  const d = tmpProject({ "a.txt": "one" });
  const seenTools: string[][] = []; let helperCalls = 0;
  const ai = fakeAI([
    call("write_file", { path: "n.txt", content: "x" }),
    (req: any) => { // the hook helper's first request: it must not be allowed to write, and must be told the path
      helperCalls++; seenTools.push((req.tools || []).map((t: any) => t.function.name));
      expect(String(req.messages[req.messages.length - 1].content)).toContain("check n.txt");
      return call("finish", { summary: "Style: use tabs in n.txt" });
    },
    call("finish", { summary: "done" }),
  ]);
  const r = await runAgent({ root: d, task: "t", base, key: "k", mode: "auto", fetchImpl: ai.f, settings: { hooks: { FileSaved: [{ type: "prompt", prompt: "check {{path}}", max_turns: 2 }] } } });
  expect(helperCalls).toBe(1);
  expect(seenTools[0]).not.toContain("write_file"); expect(seenTools[0]).not.toContain("edit_file"); expect(seenTools[0]).not.toContain("run_command"); expect(seenTools[0]).not.toContain("delegate");
  expect(r.messages.some((m) => m.role === "tool" && m.name === "write_file" && /\[hook\] Style: use tabs/.test(String(m.content)))).toBe(true);
});

test("prompt hook: answer OK adds nothing; BLOCK: makes a Stop hook send the AI back", async () => {
  const d = tmpProject({ "a.txt": "one" });
  const ai = fakeAI([call("finish", { summary: "first" }), call("finish", { summary: "BLOCK: tests missing" }), call("finish", { summary: "second" }), call("finish", { summary: "OK" }), call("finish", { summary: "third" })]);
  const r = await runAgent({ root: d, task: "t", base, key: "k", mode: "auto", fetchImpl: ai.f, settings: { hooks: { Stop: [{ type: "prompt", prompt: "is the work complete?" }] } } });
  expect(r.messages.some((m) => m.role === "user" && /A Stop hook says the work is not done yet:\ntests missing/.test(String(m.content)))).toBe(true);
  expect(r.summary).toBe("second");
});

test("prompt hook: bounded (steps capped, timeout, never runs inside itself)", async () => {
  // max_turns above the cap is clamped to 8; a hook that never answers in time is skipped with a notice
  const seen: number[] = [];
  const r = await runHooks([{ type: "prompt", prompt: "p", max_turns: 99 }, { type: "prompt", prompt: "slow", timeout_sec: 1 }], "Stop", { cwd: "." }, ".", "", {
    runPrompt: async (task, turns, ms) => { seen.push(turns); if (task.startsWith("slow")) { expect(ms).toBe(1000); throw new Error("timed out"); } return "OK"; },
  });
  expect(seen).toEqual([8, 3]);
  expect(r.block).toBe(false); expect(r.notice).toContain("prompt hook failed: timed out");
  // without a runner (events the loop does not support) it is skipped, saying so
  const n = await runHooks([{ type: "prompt", prompt: "p" }], "SessionStart", {}, ".");
  expect(n.notice).toContain("do not run for SessionStart");
  const e = await runHooks([{ type: "prompt" }], "Stop", {}, ".", "", { runPrompt: async () => "x" });
  expect(e.notice).toContain('no "prompt"');
});

test("prompt hook: cannot trigger itself: hooks are off inside the helper, and only one runs at a time", async () => {
  const d = tmpProject({ "a.txt": "one" });
  let helperToolRuns = 0;
  const ai = fakeAI([
    call("write_file", { path: "n.txt", content: "x" }),
    () => call("read_file", { path: "a.txt" }), // helper reads: PostToolUse prompt hook would fire again if hooks were on
    () => call("finish", { summary: "OK" }),
    call("finish", { summary: "done" }),
  ]);
  const hooks = { FileSaved: [{ type: "prompt", prompt: "p" }], PostToolUse: [{ type: "prompt", prompt: "q" }, { command: "echo post >> post.log" }] };
  const r = await runAgent({ root: d, task: "t", base, key: "k", mode: "auto", fetchImpl: ai.f, settings: { hooks: hooks as any }, log: () => { helperToolRuns++; } });
  expect(r.summary).toBe("done");
  // post.log: written once for the write_file call only; the helper's read_file never fired the command hook
  expect(readFileSync(join(d, "post.log"), "utf8").trim().split("\n").length).toBe(1);
});
