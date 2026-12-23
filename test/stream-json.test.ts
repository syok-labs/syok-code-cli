// `--output-format stream-json`: one JSON object per line on stdout while the run happens, nothing else there.
// The real CLI is started against a local stand-in AI server (async: a synchronous spawn would block the server).
import { test, expect } from "bun:test";
import { spawn } from "node:child_process";
import { join } from "node:path";
import { tmpProject, tmpDir, call } from "./helpers.ts";

const main = join(import.meta.dir, "..", "src", "main.ts");
const SECRET = "sk-abcdefghijklmnopqrstuvwxyz0123456789";

async function run(extra: string[], opts: { sse?: boolean } = {}) {
  const dir = tmpProject({ "a.txt": "hello\ntoken=" + SECRET + "\n" });
  const script = [call("read_file", { path: "a.txt" }), { role: "assistant", content: "All done: a.txt read." }];
  let i = 0;
  const ai = Bun.serve({ port: 0, hostname: "127.0.0.1", fetch: async (req) => {
    const body: any = await req.json(); const msg = script[Math.min(i++, script.length - 1)] as any;
    if (opts.sse && body.stream) {
      const chunks = [{ choices: [{ delta: { content: msg.content, ...(msg.tool_calls ? { tool_calls: msg.tool_calls.map((t: any, k: number) => ({ index: k, ...t })) } : {}) } }] }, { choices: [], usage: { prompt_tokens: 5, completion_tokens: 5, total_tokens: 10 } }];
      return new Response(chunks.map((c) => "data: " + JSON.stringify(c) + "\n\n").join("") + "data: [DONE]\n\n", { headers: { "content-type": "text/event-stream" } });
    }
    return new Response(JSON.stringify({ choices: [{ message: msg }], usage: { prompt_tokens: 5, completion_tokens: 5, total_tokens: 10 } }), { headers: { "content-type": "application/json" } });
  } });
  try {
    return await new Promise<{ out: string; err: string; code: number | null }>((res) => {
      const p = spawn("bun", [main, "-p", "read a.txt", "--mode", "auto", "--no-confine", "--cwd", dir, ...extra], { cwd: dir, env: { ...process.env, HOME: tmpDir("syok-sj-home-"), USERPROFILE: tmpDir("syok-sj-home-"), SYOK_BASE_URL: `http://127.0.0.1:${ai.port}`, SYOK_API_KEY: "dummy-key-for-test" }, stdio: ["ignore", "pipe", "pipe"] });
      let out = "", err = ""; p.stdout.on("data", (d) => (out += d)); p.stderr.on("data", (d) => (err += d)); p.on("exit", (code) => res({ out, err, code }));
    });
  } finally { ai.stop(true); }
}

for (const flags of [["--output-format", "stream-json"], ["--stream-json"]]) {
  test("stream-json (" + flags.join(" ") + "): every stdout line is JSON, start first, result last, calls pair up, no secret", async () => {
    const { out, code } = await run(flags);
    const lines = out.split("\n").filter((l) => l.length);
    const ev = lines.map((l) => JSON.parse(l)); // throws if any line is not JSON
    expect(out.endsWith("\n")).toBe(true);
    expect(ev[0].type).toBe("start"); expect(ev[0].cwd).toBeTruthy(); expect(ev[0].version).toMatch(/^\d/); expect(ev[0].model).toBeTruthy();
    const last = ev.at(-1); expect(last.type).toBe("result");
    expect(ev.filter((e) => e.type === "result").length).toBe(1);
    expect(last.exit).toBe(code); expect(code).toBe(0);
    expect(last.text).toContain("All done"); expect(last.stats.toolCalls.read_file).toBe(1);
    const calls = ev.filter((e) => e.type === "tool_call"), results = ev.filter((e) => e.type === "tool_result");
    expect(calls.length).toBe(1); expect(results.length).toBe(1);
    expect(calls[0].name).toBe("read_file"); expect(calls[0].input).toEqual({ path: "a.txt" });
    expect(results[0].id).toBe(calls[0].id); expect(results[0].ok).toBe(true); expect(results[0].preview.length).toBeLessThanOrEqual(500);
    expect(results[0].preview).toContain("hello");
    expect(ev.indexOf(calls[0])).toBeLessThan(ev.indexOf(results[0]));
    expect(ev.some((e) => e.type === "text" && e.text.includes("All done"))).toBe(true);
    expect(ev.indexOf(results[0])).toBeLessThan(ev.findIndex((e) => e.type === "text"));
    expect(out).not.toContain(SECRET); expect(results[0].preview).toContain("[redacted]");
  }, 60000);
}

test("stream-json with a streamed (SSE) AI reply still gives only JSON lines on stdout", async () => {
  const { out } = await run(["--output-format", "stream-json"], { sse: true });
  const ev = out.split("\n").filter((l) => l).map((l) => JSON.parse(l));
  expect(ev[0].type).toBe("start"); expect(ev.at(-1).type).toBe("result");
  expect(ev.some((e) => e.type === "text")).toBe(true);
}, 60000);

test("--output-format json keeps its single JSON document", async () => {
  const { out, code } = await run(["--output-format", "json"]);
  expect(code).toBe(0);
  const doc = JSON.parse(out); // one document, not several lines of events
  expect(Object.keys(doc)).toEqual(["summary", "session", "steps", "tokens", "touched", "stopped", "ranTests", "commands", "declined", "usage", "check", "todos", "stats"]);
  expect(doc.summary).toContain("All done"); expect(doc.type).toBeUndefined();
}, 60000);

test("an unknown --output-format value is refused with exit 2 and nothing on stdout", async () => {
  const { out, err, code } = await run(["--output-format", "xml"]);
  expect(code).toBe(2); expect(out).toBe(""); expect(err).toContain("--output-format");
}, 60000);
