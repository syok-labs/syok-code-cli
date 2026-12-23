// The Agent Client Protocol server ("syok acp"): JSON lines on stdin and stdout. A stand-in AI server answers the model calls.
import { test, expect, beforeAll, afterAll, setDefaultTimeout } from "bun:test";
import { join } from "node:path";
import { tmpProject, call } from "./helpers.ts";

setDefaultTimeout(30000);
const main = join(import.meta.dir, "..", "src", "main.ts");
let script: any[] = []; let i = 0;
let ai: ReturnType<typeof Bun.serve>;
beforeAll(() => { ai = Bun.serve({ port: 0, hostname: "127.0.0.1", fetch: async (req) => { await req.json(); const m = script[Math.min(i++, script.length - 1)] || { role: "assistant", content: "ok" }; return new Response(JSON.stringify({ choices: [{ message: m, finish_reason: "stop" }], usage: { prompt_tokens: 1, completion_tokens: 1 } }), { headers: { "content-type": "application/json" } }); } }); });
afterAll(() => ai.stop(true));

// Starts the server, sends every request line at once, and reads until `want` JSON lines (or the end) have come back.
async function talk(requests: (object | string)[], dir: string, want: number): Promise<any[]> {
  const p = Bun.spawn([process.execPath, main, "acp"], { cwd: dir, stdin: "pipe", stdout: "pipe", stderr: "pipe", env: { ...process.env, SYOK_BASE_URL: `http://127.0.0.1:${ai.port}`, SYOK_API_KEY: "syk_test_key" } });
  p.stdin.write(requests.map((r) => (typeof r === "string" ? r : JSON.stringify(r)) + "\n").join("")); await p.stdin.flush();
  const out: any[] = []; let buf = ""; const dec = new TextDecoder();
  const timer = setTimeout(() => p.kill(), 20000);
  try { for await (const chunk of p.stdout as any) { buf += dec.decode(chunk); let nl; while ((nl = buf.indexOf("\n")) >= 0) { const line = buf.slice(0, nl); buf = buf.slice(nl + 1); if (line.trim()) out.push(JSON.parse(line)); } if (out.length >= want) break; } }
  finally { clearTimeout(timer); p.stdin.end(); p.kill(); }
  return out;
}
const init = { jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion: 1, clientCapabilities: {}, clientInfo: { name: "t", version: "1" } } };

test("initialize: the answer lists what this agent can do", async () => {
  const [r] = await talk([init], tmpProject({}), 1);
  expect(r.id).toBe(1); expect(r.result.protocolVersion).toBe(1);
  expect(r.result.agentCapabilities.loadSession).toBe(false);
  expect(r.result.agentCapabilities.promptCapabilities.image).toBe(false);
  expect(r.result.agentInfo.name).toBe("syok-code");
  expect(r.result.agentInfo.version).toMatch(/^\d+\.\d+\.\d+/);
  expect(r.result.authMethods).toEqual([]);
});

test("several lines that arrive together are all answered, and an unknown method gets -32601", async () => {
  const out = await talk([init, { jsonrpc: "2.0", id: 2, method: "nope", params: {} }, { jsonrpc: "2.0", id: 3, method: "session/new", params: { cwd: "relative", mcpServers: [] } }], tmpProject({}), 3);
  expect(out.map((o) => o.id)).toEqual([1, 2, 3]);
  expect(out[1].error.code).toBe(-32601);
  expect(out[2].error.code).toBe(-32602); expect(out[2].error.message).toContain("absolute");
});

test("a line that is not JSON gets a parse error and the server keeps going", async () => {
  const out = await talk(["this is not json", init], tmpProject({}), 2);
  expect(out[0].error.code).toBe(-32700); expect(out[0].id).toBe(null);
  expect(out[1].id).toBe(1);
});

test("a prompt: the AI's words come as agent_message_chunk updates, then stopReason end_turn", async () => {
  const d = tmpProject({ "a.txt": "hello\n" }); i = 0; script = [{ role: "assistant", content: "All done here." }];
  const out = await talk([init, { jsonrpc: "2.0", id: 2, method: "session/new", params: { cwd: d, mcpServers: [] } }], d, 2);
  const sessionId = out[1].result.sessionId; expect(typeof sessionId).toBe("string");
  const all = await talk([init, { jsonrpc: "2.0", id: 2, method: "session/new", params: { cwd: d, mcpServers: [] } }, { jsonrpc: "2.0", id: 3, method: "session/prompt", params: { sessionId: "unknown", prompt: [{ type: "text", text: "hi" }] } }], d, 3);
  expect(all[2].error.code).toBe(-32602);
  // a real prompt in the same process: the session id comes back first, so ask in two steps through one process
  const p = Bun.spawn([process.execPath, main, "acp"], { cwd: d, stdin: "pipe", stdout: "pipe", stderr: "pipe", env: { ...process.env, SYOK_BASE_URL: `http://127.0.0.1:${ai.port}`, SYOK_API_KEY: "syk_test_key" } });
  const lines: any[] = []; let buf = ""; const dec = new TextDecoder(); const waiters: (() => void)[] = [];
  (async () => { for await (const c of p.stdout as any) { buf += dec.decode(c); let nl; while ((nl = buf.indexOf("\n")) >= 0) { const l = buf.slice(0, nl); buf = buf.slice(nl + 1); if (l.trim()) { lines.push(JSON.parse(l)); waiters.splice(0).forEach((w) => w()); } } } })();
  const until = async (f: () => boolean) => { const t = Date.now(); while (!f()) { if (Date.now() - t > 20000) throw new Error("timeout; got " + JSON.stringify(lines)); await new Promise<void>((r) => { waiters.push(r); setTimeout(r, 200); }); } };
  try {
    p.stdin.write(JSON.stringify({ jsonrpc: "2.0", id: 2, method: "session/new", params: { cwd: d, mcpServers: [] } }) + "\n"); await p.stdin.flush();
    await until(() => lines.some((l) => l.id === 2));
    const sid = lines.find((l) => l.id === 2).result.sessionId;
    i = 0; script = [{ role: "assistant", content: "All done here." }];
    p.stdin.write(JSON.stringify({ jsonrpc: "2.0", id: 3, method: "session/prompt", params: { sessionId: sid, prompt: [{ type: "text", text: "say hi" }] } }) + "\n"); await p.stdin.flush();
    await until(() => lines.some((l) => l.id === 3));
    const end = lines.find((l) => l.id === 3); expect(end.result.stopReason).toBe("end_turn");
    const chunks = lines.filter((l) => l.method === "session/update" && l.params.update.sessionUpdate === "agent_message_chunk");
    expect(chunks.length).toBeGreaterThan(0); expect(chunks.map((c) => c.params.update.content.text).join("")).toContain("All done here.");
    expect(lines.indexOf(end)).toBeGreaterThan(lines.indexOf(chunks[0]));
  } finally { p.stdin.end(); p.kill(); }
});

test("a prompt that makes the AI read a file: tool_call then tool_call_update, with a valid kind", async () => {
  const d = tmpProject({ "a.txt": "hello\n" });
  const p = Bun.spawn([process.execPath, main, "acp"], { cwd: d, stdin: "pipe", stdout: "pipe", stderr: "pipe", env: { ...process.env, SYOK_BASE_URL: `http://127.0.0.1:${ai.port}`, SYOK_API_KEY: "syk_test_key" } });
  const lines: any[] = []; let buf = ""; const dec = new TextDecoder();
  (async () => { for await (const c of p.stdout as any) { buf += dec.decode(c); let nl; while ((nl = buf.indexOf("\n")) >= 0) { const l = buf.slice(0, nl); buf = buf.slice(nl + 1); if (l.trim()) lines.push(JSON.parse(l)); } } })();
  const until = async (f: () => boolean) => { const t = Date.now(); while (!f()) { if (Date.now() - t > 20000) throw new Error("timeout; got " + JSON.stringify(lines)); await new Promise((r) => setTimeout(r, 50)); } };
  try {
    p.stdin.write(JSON.stringify({ jsonrpc: "2.0", id: 2, method: "session/new", params: { cwd: d, mcpServers: [] } }) + "\n"); await p.stdin.flush();
    await until(() => lines.some((l) => l.id === 2));
    const sid = lines.find((l) => l.id === 2).result.sessionId;
    i = 0; script = [call("read_file", { path: "a.txt" }), { role: "assistant", content: "It says hello." }];
    p.stdin.write(JSON.stringify({ jsonrpc: "2.0", id: 3, method: "session/prompt", params: { sessionId: sid, prompt: [{ type: "text", text: "read a.txt" }] } }) + "\n"); await p.stdin.flush();
    await until(() => lines.some((l) => l.id === 3));
    const ups = lines.filter((l) => l.method === "session/update").map((l) => l.params.update);
    const tc = ups.find((u) => u.sessionUpdate === "tool_call"); expect(tc).toBeDefined();
    expect(tc.kind).toBe("read"); expect(typeof tc.toolCallId).toBe("string");
    const done = ups.filter((u) => u.sessionUpdate === "tool_call_update" && u.toolCallId === tc.toolCallId).map((u) => u.status);
    expect(done).toContain("completed");
  } finally { p.stdin.end(); p.kill(); }
});

// A running ACP process with every raw stdout line kept (so a test can check each one is JSON).
function start(d: string, baseUrl: string) {
  const p = Bun.spawn([process.execPath, main, "acp"], { cwd: d, stdin: "pipe", stdout: "pipe", stderr: "pipe", env: { ...process.env, SYOK_BASE_URL: baseUrl, SYOK_API_KEY: "syk_test_key" } });
  const raw: string[] = []; const lines: any[] = []; let buf = ""; const dec = new TextDecoder();
  (async () => { for await (const c of p.stdout as any) { buf += dec.decode(c); let nl; while ((nl = buf.indexOf("\n")) >= 0) { const l = buf.slice(0, nl); buf = buf.slice(nl + 1); if (l.trim()) { raw.push(l); try { lines.push(JSON.parse(l)); } catch {} } } } })();
  const send = async (o: object) => { p.stdin.write(JSON.stringify(o) + "\n"); await p.stdin.flush(); };
  const until = async (f: () => boolean, ms = 20000) => { const t = Date.now(); while (!f()) { if (Date.now() - t > ms) throw new Error("timeout; got " + JSON.stringify(lines)); await new Promise((r) => setTimeout(r, 25)); } };
  return { p, raw, lines, send, until };
}

test("session/cancel while a prompt is running ends it with stopReason cancelled, long before the AI answers", async () => {
  const stall = Bun.serve({ port: 0, hostname: "127.0.0.1", fetch: async (req) => { await req.json(); await Bun.sleep(3000); return new Response(JSON.stringify({ choices: [{ message: { role: "assistant", content: "late" }, finish_reason: "stop" }], usage: { prompt_tokens: 1, completion_tokens: 1 } }), { headers: { "content-type": "application/json" } }); } });
  const d = tmpProject({});
  const s = start(d, `http://127.0.0.1:${stall.port}`);
  try {
    await s.send({ jsonrpc: "2.0", id: 2, method: "session/new", params: { cwd: d, mcpServers: [] } });
    await s.until(() => s.lines.some((l) => l.id === 2));
    const sid = s.lines.find((l) => l.id === 2).result.sessionId;
    const t0 = Date.now();
    await s.send({ jsonrpc: "2.0", id: 3, method: "session/prompt", params: { sessionId: sid, prompt: [{ type: "text", text: "do something slow" }] } });
    await Bun.sleep(500); // the prompt is now waiting on the stalled AI
    // another request is still answered while the prompt runs
    await s.send({ jsonrpc: "2.0", id: 4, method: "nope", params: {} });
    await s.until(() => s.lines.some((l) => l.id === 4), 2000);
    expect(s.lines.find((l) => l.id === 4).error.code).toBe(-32601);
    expect(s.lines.some((l) => l.id === 3)).toBe(false);
    await s.send({ jsonrpc: "2.0", method: "session/cancel", params: { sessionId: sid } });
    await s.until(() => s.lines.some((l) => l.id === 3), 2500);
    expect(s.lines.find((l) => l.id === 3).result.stopReason).toBe("cancelled");
    expect(Date.now() - t0).toBeLessThan(2900);
  } finally { s.p.stdin.end(); s.p.kill(); stall.stop(true); }
});

test("every line on stdout is a JSON message, even when a prompt reads files", async () => {
  const d = tmpProject({ "a.txt": "hello\n", ".syok/steering/x.md": "---\ninclusion: fileMatch\nfileMatchPattern: \"*.txt\"\n---\nnote\n" });
  const s = start(d, `http://127.0.0.1:${ai.port}`);
  try {
    await s.send(init);
    await s.send({ jsonrpc: "2.0", id: 2, method: "session/new", params: { cwd: d, mcpServers: [] } });
    await s.until(() => s.lines.some((l) => l.id === 2));
    const sid = s.lines.find((l) => l.id === 2).result.sessionId;
    i = 0; script = [call("read_file", { path: "a.txt" }), { role: "assistant", content: "It says hello." }];
    await s.send({ jsonrpc: "2.0", id: 3, method: "session/prompt", params: { sessionId: sid, prompt: [{ type: "text", text: "read a.txt" }] } });
    await s.until(() => s.lines.some((l) => l.id === 3));
    await Bun.sleep(100);
    expect(s.raw.length).toBeGreaterThan(3);
    for (const l of s.raw) { expect(() => JSON.parse(l)).not.toThrow(); expect(JSON.parse(l).jsonrpc).toBe("2.0"); }
    expect(s.raw.length).toBe(s.lines.length);
  } finally { s.p.stdin.end(); s.p.kill(); }
});
