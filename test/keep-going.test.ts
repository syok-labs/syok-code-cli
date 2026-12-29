// A crash, a kill or a dead AI service in the middle of a task: the chat is saved after every step, the person is told what was
// changed, and `syok --continue` carries on (src/session.ts, src/main.ts, onStep in src/agent.ts).
import { test, expect } from "bun:test";
import { spawn } from "node:child_process";
import { existsSync, readdirSync, readFileSync, statSync, writeFileSync, mkdirSync } from "node:fs";
import { join } from "node:path";
import { tmpProject, tmpDir, call, fakeAI, serve } from "./helpers.ts";
import * as S from "../src/session.ts";
import { runAgent } from "../src/agent.ts";

const main = join(import.meta.dir, "..", "src", "main.ts");
const start = (dir: string, port: number, args: string[]) => {
  const home = tmpDir("syok-keep-home-");
  const p = spawn("bun", [main, "--mode", "auto", "--no-confine", "--cwd", dir, ...args], { cwd: dir, env: { ...process.env, HOME: home, USERPROFILE: home, SYOK_BASE_URL: `http://127.0.0.1:${port}`, SYOK_API_KEY: "dummy-key-for-test" }, stdio: ["ignore", "pipe", "pipe"] });
  let out = "", err = ""; p.stdout.on("data", (d) => (out += d)); p.stderr.on("data", (d) => (err += d));
  return { p, all: () => out + err, end: new Promise<{ out: string; err: string; code: number | null }>((res) => p.on("exit", (code) => setTimeout(() => res({ out, err, code }), 20))) };
};
const chats = (d: string) => { const f = join(d, ".syok", "sessions"); return existsSync(f) ? readdirSync(f).filter((x) => x.endsWith(".json")) : []; };
const read = (d: string) => JSON.parse(readFileSync(join(d, ".syok", "sessions", chats(d)[0]), "utf8"));

test("the AI service dies in the middle: says what was changed, the chat is saved, --continue finishes the task", async () => {
  const d = tmpProject({ "a.txt": "1", "b.txt": "1" });
  const dead = serve([call("write_file", { path: "a.txt", content: "2" }), { __status: 400 }]);
  let r = await start(d, dead.s.port!, ["-p", "set both files to 2"]).end; dead.s.stop(true);
  expect(r.code).toBe(1); expect(r.err).toContain("error: The AI service failed");
  expect(r.err).toContain("The task is not finished. What it had done before it stopped:\n  files changed: a.txt"); expect(r.err).toContain("To carry on from here: syok --continue");
  expect(chats(d).length).toBe(1); expect(read(d).open.files).toEqual(["a.txt"]);

  const ok = serve([call("write_file", { path: "b.txt", content: "2" }), call("finish", { summary: "Both are 2." })]);
  r = await start(d, ok.s.port!, ["--continue"]).end; ok.s.stop(true); // no new request typed
  expect(r.code).toBe(0); expect(r.err).toContain("was cut off before it finished"); expect(r.err).toContain("files changed: a.txt"); expect(r.out).toContain("Both are 2."); expect(readFileSync(join(d, "b.txt"), "utf8")).toBe("2");
  const sent = ok.seen[0].messages; expect(JSON.stringify(sent)).toContain("set both files to 2"); expect(String(sent.at(-1).content)).toBe(S.CARRY_ON);
  expect(chats(d).length).toBe(1); expect(read(d).open).toBeUndefined(); // the same chat, now whole
}, 60000);

test("killed in the middle of a command: the saved chat names the files, and the open call is answered on --continue", async () => {
  const d = tmpProject({ "a.txt": "1" });
  const both = { role: "assistant", content: "", tool_calls: [call("write_file", { path: "a.txt", content: "2" }).tool_calls[0], call("run_command", { command: process.platform === "win32" ? "ping -n 30 127.0.0.1" : "echo go > started; sleep 30" }).tool_calls[0]] };
  const ai = serve([both]); const run = start(d, ai.s.port!, ["-p", "change it"]);
  for (let i = 0; i < 200 && !run.all().includes("> run_command"); i++) await new Promise((ok) => setTimeout(ok, 50));
  await new Promise((ok) => setTimeout(ok, 300)); run.p.kill("SIGKILL"); await run.end; ai.s.stop(true);
  expect(read(d).open.files).toEqual(["a.txt"]);
  const ok = serve([call("finish", { summary: "Carried on." })]);
  const r = await start(d, ok.s.port!, ["--continue", "-p", "continue"]).end; ok.s.stop(true);
  expect(r.code).toBe(0); expect(r.err).toContain("files changed: a.txt");
  const m = ok.seen[0].messages; const ids = m.flatMap((x: any) => (x.tool_calls || []).map((t: any) => t.id)), answers = m.filter((x: any) => x.role === "tool").map((x: any) => x.tool_call_id);
  expect(answers).toEqual(ids); expect(JSON.stringify(m)).toContain("It may have run, partly or fully");
}, 60000);

test.if(process.platform !== "win32")("stopped with Ctrl-C or by the system: says what was changed and how to go on", async () => {
  const d = tmpProject({ "a.txt": "1" });
  const ai = serve([call("write_file", { path: "a.txt", content: "2" }), call("run_command", { command: "sleep 30" })]); const run = start(d, ai.s.port!, ["-p", "change it"]);
  for (let i = 0; i < 200 && !run.all().includes("> run_command"); i++) await new Promise((ok) => setTimeout(ok, 50));
  run.p.kill("SIGINT"); const r = await run.end; ai.s.stop(true);
  expect(r.code).toBe(130); expect(r.err).toContain("Stopped."); expect(r.err).toContain("files changed: a.txt"); expect(r.err).toContain("syok --continue");
}, 60000);

test("a first call that fails says one plain line and leaves no empty chat behind", async () => {
  const d = tmpProject({}); const ai = serve([{ __status: 401 }]); const r = await start(d, ai.s.port!, ["-p", "hi"]).end; ai.s.stop(true);
  expect(r.code).toBe(1); expect(r.err.trim().split("\n").filter((l) => !l.startsWith("("))).toHaveLength(1); expect(chats(d)).toEqual([]);
}, 60000);

test("onStep gives the chat after every step; helpers do not call it", async () => {
  const d = tmpProject({ "a.txt": "1" }); const got: [number, string[]][] = [];
  const ai = fakeAI([call("read_file", { path: "a.txt" }), call("write_file", { path: "a.txt", content: "2" }), call("finish", { summary: "ok" })]);
  await runAgent({ root: d, task: "t", base: "http://x", key: "k", model: "m", mode: "auto", fetchImpl: ai.f, onStep: (m, done) => got.push([m.length, done.files]) });
  expect(got).toEqual([[4, []], [5, []], [6, ["a.txt"]]]);
});

test("a saved chat is always whole: written beside the old one, then put in its place; only for you; no temporary file left", () => {
  const d = tmpProject({}); const s = { id: "20260101000000-aaaa", model: "m", mode: "ask", messages: [{ role: "user", content: "hello" }] };
  S.saveSession(d, s); const f = join(d, ".syok", "sessions", s.id + ".json"); const ino = statSync(f).ino;
  S.saveSession(d, { ...s, messages: [...s.messages, { role: "assistant", content: "hi" }] });
  expect(readdirSync(join(d, ".syok", "sessions"))).toEqual([s.id + ".json"]); expect(S.loadSession(d)!.messages.length).toBe(2);
  if (process.platform !== "win32") { expect(statSync(f).ino).not.toBe(ino); expect(statSync(f).mode & 0o777).toBe(0o600); }
  // a save that cannot finish leaves the old chat as it was
  const loop: any = { role: "user", content: [] }; loop.content.push(loop); expect(() => S.saveSession(d, { ...s, messages: [loop] })).toThrow(); expect(S.loadSession(d)!.messages.length).toBe(2);
  mkdirSync(join(d, "x")); writeFileSync(join(d, "x", "keep"), ""); expect(() => S.writeWhole(join(d, "x"), "t")).toThrow(); expect(readdirSync(d).filter((n) => n.endsWith(".tmp"))).toEqual([]);
});

test("nothing that looks like a key goes into the saved chat; ordinary names and pictures stay", () => {
  const d = tmpProject({}); const key = "sk-abcdefghijklmnopqrstuvwxyz0123", pem = "-----BEGIN RSA PRIVATE KEY-----\nMIIabc\n-----END RSA PRIVATE KEY-----";
  const s = S.saveSession(d, { id: "20260101000000-aaaa", model: "m", mode: "ask", messages: [{ role: "user", content: [{ type: "text", text: "x" }, { type: "image_url", image_url: { url: "data:image/png;base64,sk-abcdefghijklmnopqrstuvwxyz" } }] }, call("run_command", { command: "echo " + key }), { role: "tool", tool_call_id: "1", content: `k=${key}\n${pem}\nsrc/task-management-long-file-name.ts` }] });
  const raw = readFileSync(join(d, ".syok", "sessions", s.id + ".json"), "utf8");
  expect(raw).not.toContain(key); expect(raw).not.toContain("MIIabc"); expect(raw).toContain("task-management-long-file-name.ts"); expect(raw).toContain("base64,sk-abc");
  expect(JSON.parse(S.loadSession(d)!.messages[1].tool_calls![0].function.arguments).command).toBe("echo [hidden]");
});

test("healMessages: open calls get an answer, stray answers go, a whole chat is unchanged", () => {
  const a = call("read_file", { path: "a" }), b = call("run_command", { command: "x" }); const t = (c: any, content = "ok") => ({ role: "tool", tool_call_id: c.tool_calls[0].id, content });
  const whole: any[] = [{ role: "system", content: "s" }, { role: "user", content: "u" }, a, t(a), { role: "assistant", content: "done" }];
  expect(S.healMessages(whole)).toEqual(whole);
  const h = S.healMessages([...whole.slice(0, 4), b]); expect(h.length).toBe(6); expect(h[5]).toMatchObject({ role: "tool", tool_call_id: b.tool_calls[0].id }); expect(String(h[5].content)).toContain("may have run");
  expect(S.healMessages([{ role: "user", content: "u" }, t(a)]).map((m) => m.role)).toEqual(["user", "assistant"]);
  expect(S.describeOpen({ files: ["a.txt"], commands: [] }, [call("write_file", { path: "b.txt", content: "" })])).toContain("being written when it stopped (look at it): b.txt");
});
