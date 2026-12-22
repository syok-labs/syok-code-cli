import { tmpProject } from "./helpers.ts";
import { join } from "node:path";

const bun = "/home/runner/.syok/bin/bun";
const bundleDir = join(import.meta.dir, "syok-acp-bundle");
const bundle = join(bundleDir, "syok.js");

const d = tmpProject({ "a.js": "module.exports = 1;\n" });

const init = { jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion: 1, clientCapabilities: {}, clientInfo: { name: "test", version: "1.0" } } };
const sessionNew = { jsonrpc: "2.0", id: 2, method: "session/new", params: { cwd: d, mcpServers: [] } };

async function sendRequests(p, requests) {
  const lines = requests.map((r) => JSON.stringify(r) + "\n").join("");
  if (p.stdin) {
    p.stdin.write(lines);
  }
  p.stdin.end();
  const out = await new Response(p.stdout).text();
  const err = await new Response(p.stderr).text();
  if (err) throw new Error(err);
  return out.trim();
}

const p1 = Bun.spawn([bun, bundle, "acp"], { cwd: d, stdio: ["pipe", "pipe", "pipe"] });
const r1 = await sendRequests(p1, [init]);
console.log("After init:");
console.log(r1);
console.log("---");
p1.kill();

const p2 = Bun.spawn([bun, bundle, "acp"], { cwd: d, stdio: ["pipe", "pipe", "pipe"] });
const r2 = await sendRequests(p2, [sessionNew]);
console.log("After session/new:");
console.log(r2);
console.log("---");
const sessionId = JSON.parse(r2).result.sessionId;
const prompt = { jsonrpc: "2.0", id: 3, method: "session/prompt", params: { sessionId, prompt: [{ type: "text", text: "Change the value to 2." }] } };
const p3 = Bun.spawn([bun, bundle, "acp"], { cwd: d, stdio: ["pipe", "pipe", "pipe"] });
const r3 = await sendRequests(p3, [prompt]);
console.log("After prompt:");
console.log(r3);
console.log("---");

const lines = r3.split("\n").filter((l) => l.trim());
console.log("Lines:", lines.length);
console.log("---");
lines.forEach((l, i) => {
  console.log(i, l);
});
p3.kill();
