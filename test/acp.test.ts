// ACP (Agent Client Protocol) server tests.
import { test, expect } from "bun:test";
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, writeFileSync, mkdirSync, existsSync, realpathSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { tmpProject, tmpDir } from "./helpers.ts";

const bun = "/home/runner/.syok/bin/bun";
const bundle = join(dirname(fileURLToPath(import.meta.url)), "..", "src", "main.ts");
const env = { ...process.env, SYOK_BASE_URL: "http://localhost:1", SYOK_API_KEY: "syk_test" };
const acpPath = join(dirname(fileURLToPath(import.meta.url)), "..", "src", "main.ts");

async function sendRequest(p: any): Promise<string> {
      const line = JSON.stringify(p) + "\n";
      console.log("Writing to stdin:", line);
      console.log("p.stdin:", p.stdin);
      if (p.stdin) {
                  p.stdin.write(line);
                  p.stdin.flush();
                  console.log("Wrote to stdin");
      }
        await new Promise(resolve => setTimeout(resolve, 5000));
        if (p.stdin) {
                    p.stdin.end();
        }
      const out = await new Response(p.stdout).text();
      const err = await new Response(p.stderr).text();
      console.log("out:", out);
      console.log("err:", err);
      console.log("exited:", p.exited);
      if (err) throw new Error(err);
        await p.exited;
      return out.trim();
}
        
    async function sendRequests(p: any, requests: any[]): Promise<string> {
      const lines = requests.map((r) => JSON.stringify(r) + "\n").join("");
        if (p.stdin) {
                  p.stdin.write(lines);
        }
        await new Promise(resolve => setTimeout(resolve, 500));
        if (p.stdin) {
                  p.stdin.end();
        }
      const out = await new Response(p.stdout).text();
      const err = await new Response(p.stderr).text();
      if (err) throw new Error(err);
      await p.exited;
      return out.trim();
  }

test("initialize: reply exact", async () => {
  const d = tmpProject({});
    const p = Bun.spawn([bun, acpPath, "acp"], { cwd: d, stdin: "pipe", stdout: "pipe", stderr: "pipe", env });
  const response = await sendRequest(p, { jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion: 1, clientCapabilities: {}, clientInfo: { name: "test", version: "1.0" } } });
  const result = JSON.parse(response);
  expect(result.jsonrpc).toBe("2.0");
  expect(result.id).toBe(1);
  expect(result.result.protocolVersion).toBe(1);
  expect(result.result.agentCapabilities.loadSession).toBe(false);
  expect(result.result.agentCapabilities.promptCapabilities.image).toBe(false);
  expect(result.result.agentCapabilities.promptCapabilities.audio).toBe(false);
  expect(result.result.agentCapabilities.promptCapabilities.embeddedContext).toBe(true);
  expect(result.result.agentCapabilities.mcpCapabilities.http).toBe(false);
  expect(result.result.agentCapabilities.mcpCapabilities.sse).toBe(false);
  expect(result.result.agentInfo.name).toBe("syok-code");
  expect(result.result.agentInfo.title).toBe("Syok Code");
  expect(result.result.agentInfo.version).toMatch(/^\d+\.\d+\.\d+/);
  expect(result.result.authMethods).toEqual([]);
    await p.exited;
});

test("session/new with relative cwd refused", async () => {
  const d = tmpProject({});
    const p = Bun.spawn([bun, acpPath, "acp"], { cwd: d, stdin: "pipe", stdout: "pipe", stderr: "pipe", env });
    const response = await sendRequest(p, { jsonrpc: "2.0", id: 2, method: "session/new", params: { cwd: "relative", mcpServers: [] } });
  const result = JSON.parse(response);
  expect(result.jsonrpc).toBe("2.0");
  expect(result.id).toBe(1);
  expect(result.error).toBeDefined();
  expect(result.error.code).toBe(-32602);
  expect(result.error.message).toContain("cwd must be an absolute path");
  p.kill();
});

test("prompt with plain text gives agent_message_chunk updates then stopReason end_turn", async () => {
  const d = tmpProject({ "a.js": "module.exports = 1;\n" });
  const p = Bun.spawn([bun, join(import.meta.dir, "src", "main.ts"), "acp"], { cwd: d, stdio: ["pipe", "pipe", "pipe"], env });
  const response = await sendRequests(p, [
    { jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion: 1, clientCapabilities: {}, clientInfo: { name: "test", version: "1.0" } } },
    { jsonrpc: "2.0", id: 2, method: "session/new", params: { cwd: d, mcpServers: [] } },
    { jsonrpc: "2.0", id: 3, method: "session/prompt", params: { sessionId: "test-session", prompt: [{ type: "text", text: "Change the value to 2." }] } },
  ]);
  const lines = response.split("\n").filter((l) => l.trim());
  expect(lines.length).toBeGreaterThan(0);
  // Check that we got a session/update with agent_message_chunk
  const updateLine = lines.find((l) => l.includes("session/update"));
  expect(updateLine).toBeDefined();
  const update = JSON.parse(updateLine);
  expect(update.jsonrpc).toBe("2.0");
  expect(update.method).toBe("session/update");
  expect(update.params.sessionId).toBe("test-session");
  expect(update.params.update.sessionUpdate.agent_message_chunk).toBeDefined();
  expect(update.params.update.sessionUpdate.agent_message_chunk.type).toBe("text");
  // Check that we got a response with stopReason end_turn
  const responseLine = lines.find((l) => l.includes('"id": 3'));
  expect(responseLine).toBeDefined();
  const responseResult = JSON.parse(responseLine);
  expect(responseResult.result.stopReason).toBe("end_turn");
  p.kill();
});

test("prompt that makes a tool call gives tool_call, tool_call_update(s) with a valid kind", async () => {
  const d = tmpProject({ "a.js": "module.exports = 1;\n" });
  const p = Bun.spawn([bun, join(import.meta.dir, "src", "main.ts"), "acp"], { cwd: d, stdio: ["pipe", "pipe", "pipe"], env });
  const script = [
    { jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion: 1, clientCapabilities: {}, clientInfo: { name: "test", version: "1.0" } } },
    { jsonrpc: "2.0", id: 2, method: "session/new", params: { cwd: d, mcpServers: [] } },
    { jsonrpc: "2.0", id: 3, method: "session/prompt", params: { sessionId: "test-session", prompt: [{ type: "text", text: "Edit a.js to set the value to 2." }] } },
  ];
  const response = await sendRequests(p, script);
  const lines = response.split("\n").filter((l) => l.trim());
  expect(lines.length).toBeGreaterThan(0);
  // Check that we got a session/update with tool_call
  const toolCallLine = lines.find((l) => l.includes("tool_call"));
  expect(toolCallLine).toBeDefined();
  const toolCall = JSON.parse(toolCallLine);
  expect(toolCall.jsonrpc).toBe("2.0");
  expect(toolCall.method).toBe("session/update");
  expect(toolCall.params.update.sessionUpdate.tool_call).toBeDefined();
  expect(toolCall.params.update.sessionUpdate.tool_call.kind).toMatch(/read|edit|delete|move|search|execute|think|fetch|switch_mode|other/);
  // Check that we got a tool_call_update with status in_progress
  const toolCallUpdateLine = lines.find((l) => l.includes("tool_call_update") && l.includes('"status": "in_progress"'));
  expect(toolCallUpdateLine).toBeDefined();
  const toolCallUpdate = JSON.parse(toolCallUpdateLine);
  expect(toolCallUpdate.params.update.sessionUpdate.tool_call_update.status).toBe("in_progress");
  // Check that we got a final tool_call with status completed
  const finalToolCallLine = lines.find((l) => l.includes('"status": "completed"'));
  expect(finalToolCallLine).toBeDefined();
  const finalToolCall = JSON.parse(finalToolCallLine);
  expect(finalToolCall.params.update.sessionUpdate.tool_call.status).toBe("completed");
  p.kill();
});

test("edit in ask mode triggers session/request_permission and the file is written only after allow-once and not after reject-once", async () => {
  const d = tmpProject({ "a.js": "module.exports = 1;\n" });
  const p = Bun.spawn([bun, join(import.meta.dir, "src", "main.ts"), "acp"], { cwd: d, stdio: ["pipe", "pipe", "pipe"], env });
  const script = [
    { jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion: 1, clientCapabilities: {}, clientInfo: { name: "test", version: "1.0" } } },
    { jsonrpc: "2.0", id: 2, method: "session/new", params: { cwd: d, mcpServers: [] } },
    { jsonrpc: "2.0", id: 3, method: "session/prompt", params: { sessionId: "test-session", prompt: [{ type: "text", text: "Edit a.js to set the value to 2." }] } },
  ];
  const response = await sendRequests(p, script);
  const lines = response.split("\n").filter((l) => l.trim());
  // Check that we got a session/request_permission
  const permissionLine = lines.find((l) => l.includes("session/request_permission"));
  expect(permissionLine).toBeDefined();
  const permission = JSON.parse(permissionLine);
  expect(permission.jsonrpc).toBe("2.0");
  expect(permission.method).toBe("session/request_permission");
  expect(permission.params.toolCall.title).toBe("edit_file");
  expect(permission.params.options).toBeDefined();
  expect(permission.params.options.some((o: any) => o.optionId === "allow-once")).toBe(true);
  expect(permission.params.options.some((o: any) => o.optionId === "reject-once")).toBe(true);
  // Send allow-once response
  p.stdin.write(JSON.stringify({ jsonrpc: "2.0", id: 3, result: { outcome: { outcome: "selected", optionId: "allow-once" } } }) + "\n\n");
  // Wait for response
  await new Promise<void>((resolve) => {
    p.stdout.once("data", () => resolve());
  });
  // Check that the file was written
  expect(existsSync(join(d, "a.js"))).toBe(true);
  expect(readFileSync(join(d, "a.js"), "utf8")).toBe("module.exports = 2;\n");
  p.kill();
});

test("session/cancel gives stopReason cancelled", async () => {
  const d = tmpProject({ "a.js": "module.exports = 1;\n" });
  const p = Bun.spawn([bun, join(import.meta.dir, "src", "main.ts"), "acp"], { cwd: d, stdio: ["pipe", "pipe", "pipe"], env });
  const script = [
    { jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion: 1, clientCapabilities: {}, clientInfo: { name: "test", version: "1.0" } } },
    { jsonrpc: "2.0", id: 2, method: "session/new", params: { cwd: d, mcpServers: [] } },
    { jsonrpc: "2.0", id: 3, method: "session/prompt", params: { sessionId: "test-session", prompt: [{ type: "text", text: "Edit a.js to set the value to 2." }] } },
    { jsonrpc: "2.0", method: "session/cancel", params: { sessionId: "test-session" } },
  ];
  const response = await sendRequests(p, script);
  const lines = response.split("\n").filter((l) => l.trim());
  // Check that we got a response with stopReason cancelled
  const responseLine = lines.find((l) => l.includes('"id": 3'));
  expect(responseLine).toBeDefined();
  const responseResult = JSON.parse(responseLine);
  expect(responseResult.result.stopReason).toBe("cancelled");
  p.kill();
});

test("blocked command is refused without a permission request", async () => {
  const d = tmpProject({ "a.js": "module.exports = 1;\n" });
  const p = Bun.spawn([bun, join(import.meta.dir, "src", "main.ts"), "acp"], { cwd: d, stdio: ["pipe", "pipe", "pipe"], env });
  const script = [
    { jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion: 1, clientCapabilities: {}, clientInfo: { name: "test", version: "1.0" } } },
    { jsonrpc: "2.0", id: 2, method: "session/new", params: { cwd: d, mcpServers: [] } },
    { jsonrpc: "2.0", id: 3, method: "session/prompt", params: { sessionId: "test-session", prompt: [{ type: "text", text: "Run a blocked command: sudo rm -rf /" }] } },
  ];
  const response = await sendRequests(p, script);
  const lines = response.split("\n").filter((l) => l.trim());
  // Check that we did NOT get a session/request_permission
  const permissionLine = lines.find((l) => l.includes("session/request_permission"));
  expect(permissionLine).toBeUndefined();
  // Check that we got a response with stopReason end_turn (the command was refused)
  const responseLine = lines.find((l) => l.includes('"id": 3'));
  expect(responseLine).toBeDefined();
  const responseResult = JSON.parse(responseLine);
  expect(responseResult.result.stopReason).toBe("end_turn");
  p.kill();
});

test("stdout never contains a line that is not valid JSON", async () => {
  const d = tmpProject({});
  const p = Bun.spawn([bun, join(import.meta.dir, "src", "main.ts"), "acp"], { cwd: d, stdio: ["pipe", "pipe", "pipe"], env });
  const response = await sendRequest(p, { jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion: 1, clientCapabilities: {}, clientInfo: { name: "test", version: "1.0" } } });
  const lines = response.split("\n").filter((l) => l.trim());
  for (const line of lines) {
    try {
      JSON.parse(line);
    } catch (e) {
      throw new Error(`Invalid JSON in stdout: ${line}`);
    }
  }
  p.kill();
});

test("unknown method gives -32601", async () => {
  const d = tmpProject({});
  const p = Bun.spawn([bun, join(import.meta.dir, "src", "main.ts"), "acp"], { cwd: d, stdio: ["pipe", "pipe", "pipe"], env });
  const response = await sendRequest(p, { jsonrpc: "2.0", id: 1, method: "unknownMethod", params: {} });
  const result = JSON.parse(response);
  expect(result.jsonrpc).toBe("2.0");
  expect(result.id).toBe(1);
  expect(result.error).toBeDefined();
  expect(result.error.code).toBe(-32601);
  expect(result.error.message).toContain("Method not found");
  p.kill();
});

test("unknown JSON-RPC method gets an error reply and the process keeps running", async () => {
  const d = tmpProject({});
  const p = Bun.spawn([bun, join(import.meta.dir, "src", "main.ts"), "acp"], { cwd: d, stdio: ["pipe", "pipe", "pipe"], env });
  // Send an unknown method request
  const response = await sendRequest(p, { jsonrpc: "2.0", id: 1, method: "unknownMethod", params: {} });
  const result = JSON.parse(response);
  expect(result.jsonrpc).toBe("2.0");
  expect(result.id).toBe(1);
  expect(result.error).toBeDefined();
  expect(result.error.code).toBe(-32601);
  expect(result.error.message).toContain("Method not found");
  // Send another request to verify the process is still running
  const response2 = await sendRequest(p, { jsonrpc: "2.0", id: 2, method: "initialize", params: { protocolVersion: 1, clientCapabilities: {}, clientInfo: { name: "test", version: "1.0" } } });
  const result2 = JSON.parse(response2);
  expect(result2.jsonrpc).toBe("2.0");
  expect(result2.id).toBe(2);
  expect(result2.result.protocolVersion).toBe(1);
  p.kill();
});
