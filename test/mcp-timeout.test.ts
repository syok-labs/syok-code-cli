// The per-server time limit for one tool call ("timeoutMs"): the pure check, and real stdio and hosted servers.
import { test, expect } from "bun:test";
import { callTimeoutOf, McpClient, HttpMcp, startMcp } from "../src/mcp.ts";
import { tmpProject } from "./helpers.ts";

const PROBLEM = "timeoutMs must be a whole number from 1000 to 3600000 (milliseconds); using 60000";

test("callTimeoutOf: absent or a whole number from 1000 to 3600000; anything else falls back to 60000 with a problem", () => {
  expect(callTimeoutOf({})).toEqual({ ms: 60000, problem: "" });
  expect(callTimeoutOf({ timeoutMs: 1000 })).toEqual({ ms: 1000, problem: "" });
  expect(callTimeoutOf({ timeoutMs: 3600000 })).toEqual({ ms: 3600000, problem: "" });
  expect(callTimeoutOf({ timeoutMs: 600000 })).toEqual({ ms: 600000, problem: "" });
  for (const bad of [999, 3600001, 1500.5, "600000", -1, null]) expect(callTimeoutOf({ timeoutMs: bad } as any)).toEqual({ ms: 60000, problem: PROBLEM });
});

// A stand-in stdio tool server: a slow tool that answers after 1500 ms, and a fast one.
const SERVER_JS = `
const readline = require("node:readline");
const rl = readline.createInterface({ input: process.stdin });
rl.on("line", (line) => {
  let m; try { m = JSON.parse(line); } catch { return; }
  if (m.method === "initialize") { reply(m, { protocolVersion: "2024-11-05", capabilities: { tools: {} }, serverInfo: { name: "t", version: "1" } }); return; }
  if (m.method === "tools/list") { reply(m, { tools: [{ name: "slow", description: "Answers after 1500 ms" }, { name: "fast", description: "Answers at once" }] }); return; }
  if (m.method === "tools/call") {
    const done = () => reply(m, { content: [{ type: "text", text: m.params.name === "slow" ? "slow done" : "fast done" }] });
    if (m.params.name === "slow") setTimeout(done, 1500); else done();
    return;
  }
});
function reply(m, result) { process.stdout.write(JSON.stringify({ jsonrpc: "2.0", id: m.id, result }) + "\\n"); }
`;

function stdioServer() {
  const d = tmpProject({ "server.js": SERVER_JS });
  return { cfg: { command: process.execPath, args: [d + "/server.js"] }, cwd: d };
}

test("a stdio server: a tool call over the limit fails with the new message; under it, the tool's text comes back", async () => {
  const s = stdioServer();
  const c = new McpClient("slowpoke", { ...s.cfg, timeoutMs: 1000 }, s.cwd);
  await c.start();
  const err = await c.call("slow", {}).then(() => null, (e: any) => e);
  expect(err?.message).toBe('slow on tool server slowpoke timed out after 1 s. If it needs longer, set "timeoutMs" for this server (at most 3600000).');
  c.stop();
  const c2 = new McpClient("slowpoke", { ...s.cfg, timeoutMs: 3000 }, s.cwd);
  await c2.start();
  expect(await c2.call("slow", {})).toBe("slow done");
  c2.stop();
});

test("a stdio server without timeoutMs starts and a fast tool works (the default limit is not waited for)", async () => {
  const s = stdioServer();
  const c = new McpClient("plain", s.cfg, s.cwd);
  await c.start();
  expect(await c.call("fast", {})).toBe("fast done");
  c.stop();
});

// A stand-in hosted server, like the ones in mcp-http.test.ts, with the same slow and fast tools.
function hostedServer() {
  const s = Bun.serve({ port: 0, hostname: "127.0.0.1", fetch: async (req) => {
    const body: any = await req.json();
    const reply = (result: any) => Response.json({ jsonrpc: "2.0", id: body.id, result });
    if (body.method === "initialize") return reply({ protocolVersion: "2025-03-26", capabilities: { tools: {} }, serverInfo: { name: "t", version: "1" } });
    if (body.method === "notifications/initialized") return new Response(null, { status: 202 });
    if (body.method === "tools/list") return reply({ tools: [{ name: "slow" }, { name: "fast" }] });
    if (body.method === "tools/call") {
      const text = body.params.name === "slow" ? "slow done" : "fast done";
      if (body.params.name === "slow") await new Promise((r) => setTimeout(r, 1500));
      return reply({ content: [{ type: "text", text }] });
    }
    return Response.json({ jsonrpc: "2.0", id: body.id, error: { code: -32601, message: "no such method" } });
  } });
  return { url: `http://127.0.0.1:${s.port}/mcp`, stop: () => s.stop(true) };
}

test("a hosted server: a tool call over the limit fails with the new message; under it, the tool's text comes back", async () => {
  const srv = hostedServer();
  try {
    const c = new HttpMcp("slowpoke", { url: srv.url, timeoutMs: 1000 });
    await c.start();
    const err = await c.call("slow", {}).then(() => null, (e: any) => e);
    expect(err?.message).toBe('slow on tool server slowpoke timed out after 1 s. If it needs longer, set "timeoutMs" for this server (at most 3600000).');
    c.stop();
    const c2 = new HttpMcp("slowpoke", { url: srv.url, timeoutMs: 3000 });
    await c2.start();
    expect(await c2.call("slow", {})).toBe("slow done");
    c2.stop();
  } finally { srv.stop(); }
});

test("a hosted server without timeoutMs starts and a fast tool works", async () => {
  const srv = hostedServer();
  try {
    const c = new HttpMcp("plain", { url: srv.url });
    await c.start();
    expect(await c.call("fast", {})).toBe("fast done");
    c.stop();
  } finally { srv.stop(); }
});

test("an invalid timeoutMs logs the problem once and the server still starts", async () => {
  const s = stdioServer();
  const logs: string[] = [];
  const got = await startMcp({ bad: { ...s.cfg, timeoutMs: "600000" } as any }, s.cwd, (l) => logs.push(l));
  expect(logs).toEqual([`(tool server bad: ${PROBLEM})`, "(tool server bad: 2 tools)"]);
  expect(got.length).toBe(1);
  expect(await got[0].call("fast", {})).toBe("fast done");
  got[0].stop();
});
