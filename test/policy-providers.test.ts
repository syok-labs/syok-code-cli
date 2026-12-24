// Managed policy `allowedProviders`: the provider that ANSWERS (after an automatic switch) must be allowed. The AI service is a fake.
import { test, expect, afterEach } from "bun:test";
import { spawn } from "node:child_process";
import { existsSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { runAgent, askModel } from "../src/agent.ts";
import * as P from "../src/policy.ts";
import { tmpProject, tmpDir, call } from "./helpers.ts";

afterEach(() => P.setActivePolicy(null));
const base = "http://fake";
const ok = (msg: any, provider?: string) => new Response(JSON.stringify({ choices: [{ message: msg }], usage: { total_tokens: 10 } }), { status: 200, headers: provider === undefined ? {} : { "x-syok-provider": provider, "x-syok-model": "m-" + provider, "x-syok-attempts": "1" } });
/** A fake router: step i is answered by providers[i] (the last one repeats). Counts every fetch. */
function router(providers: Array<string | undefined>, script: any[]) {
  let n = 0; const f = (async () => { const i = n++; return ok(script[Math.min(i, script.length - 1)], providers[Math.min(i, providers.length - 1)]); }) as unknown as typeof fetch;
  return { f, calls: () => n };
}
const writeA = (c = "x") => call("write_file", { path: "a.txt", content: c });
const pol = (...f: P.PolicyFile[]) => P.setActivePolicy(P.policyOf(...f));

test("an allowed provider passes and its tool call runs", async () => {
  pol({ allowedProviders: ["claude", "groq"] }); const d = tmpProject({});
  const ai = router(["claude"], [writeA("hi"), call("finish", { summary: "ok" })]);
  const r = await runAgent({ root: d, task: "t", base, key: "k", mode: "auto", fetchImpl: ai.f });
  expect(r.stopped).toBe("finished"); expect(existsSync(join(d, "a.txt"))).toBe(true);
});
test("a disallowed provider stops the run before any tool runs, with a clear message", async () => {
  pol({ allowedProviders: ["claude"] }); const d = tmpProject({}); const tokens: string[] = [];
  const ai = router(["grok"], [writeA(), call("finish", { summary: "ok" })]);
  const r = await runAgent({ root: d, task: "t", base, key: "k", mode: "auto", fetchImpl: ai.f, onToken: (s) => tokens.push(s) });
  expect(r.stopped).toBe("budget"); expect(r.summary).toStartWith("Stopped by your organization's policy: "); expect(r.summary).toContain("the provider grok answered"); expect(r.summary).toContain("Allowed: claude.");
  expect(existsSync(join(d, "a.txt"))).toBe(false); expect(tokens).toEqual([]);
});
test("an error from a disallowed provider is not retried (one fetch)", async () => {
  pol({ allowedProviders: ["claude"] }); const d = tmpProject({});
  const ai = router(["grok"], [{ role: "assistant", content: "hi" }]);
  const r = await runAgent({ root: d, task: "t", base, key: "k", fetchImpl: ai.f });
  expect(r.stopped).toBe("budget"); expect(ai.calls()).toBe(1);
  await expect(askModel(base, "k", "m", "q", ai.f)).rejects.toThrow("Stopped by your organization's policy: the provider grok answered"); expect(ai.calls()).toBe(2);
});
test("a switch mid-run from an allowed to a disallowed provider stops at that answer; its tool call does not run", async () => {
  pol({ allowedProviders: ["claude"] }); const d = tmpProject({ "r.txt": "r" });
  const ai = router(["claude", "grok"], [call("read_file", { path: "r.txt" }), writeA("late"), call("finish", { summary: "ok" })]);
  const r = await runAgent({ root: d, task: "t", base, key: "k", mode: "auto", fetchImpl: ai.f });
  expect(r.stopped).toBe("budget"); expect(r.summary).toContain("grok"); expect(ai.calls()).toBe(2); expect(existsSync(join(d, "a.txt"))).toBe(false);
});
test("streamed answers are refused on the headers, before the body is read", async () => {
  pol({ allowedProviders: ["claude"] }); const d = tmpProject({}); let pulled = false; const tokens: string[] = [];
  const body = new ReadableStream({ pull(c) { pulled = true; c.enqueue(new TextEncoder().encode('data: {"choices":[{"delta":{"content":"SECRET"}}]}\n\n')); c.close(); } });
  const f = (async () => new Response(body, { status: 200, headers: { "content-type": "text/event-stream", "x-syok-provider": "grok" } })) as unknown as typeof fetch;
  const r = await runAgent({ root: d, task: "t", base, key: "k", fetchImpl: f, onToken: (s) => tokens.push(s) });
  expect(r.stopped).toBe("budget"); expect(tokens.join("")).not.toContain("SECRET");
});
test("layers: every layer that lists providers must allow it", async () => {
  const a = { allowedProviders: ["claude", "groq"] }, b = { allowedProviders: ["groq"] };
  P.setActivePolicy(P.policyOf(a, b));
  expect(P.providerProblem("groq")).toBe(""); expect(P.providerProblem("claude")).toContain("test policy 2");
  P.setActivePolicy(P.policyOf(a, {})); expect(P.providerProblem("claude")).toBe("");
});
test("glob patterns match provider names", () => {
  pol({ allowedProviders: ["open*", "claude"] });
  expect(P.providerProblem("openrouter")).toBe(""); expect(P.providerProblem("claude")).toBe(""); expect(P.providerProblem("groq")).toContain("the provider groq answered");
});
test("direct own-key calls are named anthropic / direct and follow the list", async () => {
  const d = tmpProject({});
  pol({ allowedProviders: ["direct"] });
  let ai = router([undefined], [{ role: "assistant", content: "hi" }]);
  expect((await runAgent({ root: d, task: "t", base, key: "k", fetchImpl: ai.f })).stopped).toBe("answered");
  pol({ allowedProviders: ["claude"] });
  ai = router([undefined], [{ role: "assistant", content: "hi" }]);
  const r = await runAgent({ root: d, task: "t", base, key: "k", fetchImpl: ai.f });
  expect(r.stopped).toBe("budget"); expect(r.summary).toContain("the provider direct answered");
  // Anthropic's own API (Messages format)
  const calls: number[] = []; const af = (async () => { calls.push(1); return new Response(JSON.stringify({ id: "m", type: "message", role: "assistant", model: "claude-x", content: [{ type: "text", text: "hi" }], stop_reason: "end_turn", usage: { input_tokens: 1, output_tokens: 1 } }), { status: 200 }); }) as unknown as typeof fetch;
  pol({ allowedProviders: ["anthropic"] });
  expect((await runAgent({ root: d, task: "t", base: "https://api.anthropic.com", key: "k", fetchImpl: af })).stopped).toBe("answered");
  pol({ allowedProviders: ["direct"] });
  const r2 = await runAgent({ root: d, task: "t", base: "https://api.anthropic.com", key: "k", fetchImpl: af });
  expect(r2.stopped).toBe("budget"); expect(r2.summary).toContain("the provider anthropic answered"); expect(calls.length).toBe(2);
});
test("a router that does not name its provider is refused only when a list exists", async () => {
  pol({ allowedProviders: ["claude"] }); expect(P.providerProblem("")).toContain("did not say who it is");
  P.setActivePolicy(P.policyOf({ allowedModels: ["*"] })); expect(P.providerProblem("")).toBe("");
  const f = (async () => new Response(JSON.stringify({ choices: [{ message: { role: "assistant", content: "hi" } }] }), { status: 200, headers: { "x-syok-model": "m" } })) as unknown as typeof fetch;
  pol({ allowedProviders: ["claude"] });
  expect((await runAgent({ root: tmpProject({}), task: "t", base, key: "k", fetchImpl: f })).summary).toContain("did not say who it is");
});
test("a policy without the key changes nothing", async () => {
  P.setActivePolicy(P.policyOf({ allowedModels: ["*"] })); const d = tmpProject({});
  for (const prov of ["grok", undefined, ""]) {
    const ai = router([prov], [writeA("z"), call("finish", { summary: "ok" })]);
    expect((await runAgent({ root: d, task: "t", base, key: "k", mode: "auto", fetchImpl: ai.f })).stopped).toBe("finished");
  }
  P.setActivePolicy(null); expect(P.providerProblem("anything", P.emptyPolicy())).toBe("");
});
test("parser and lint", () => {
  expect(P.parsePolicy({ allowedProviders: "claude" }, "f").fatal[0]).toContain('"allowedProviders" must be a list of non-empty strings');
  expect(P.parsePolicy({ allowedProviders: [" claude "] }, "f").file.allowedProviders).toEqual(["claude"]);
  expect(P.parsePolicy({ allowedProviders: ["a"] }, "f").notes).toEqual([]);
  expect(P.lintPolicy(JSON.stringify({ allowedProviders: [] }))).toContain('policy: "allowedProviders" is an empty list, so no provider can ever match (every AI call is refused)');
  const l = P.lintPolicy(JSON.stringify({ allowedProviders: ["my prov", "x", "x"] }));
  expect(l.some((x) => x.includes('"allowedProviders" entry "my prov" has a space'))).toBe(true); expect(l.some((x) => x.includes('"allowedProviders" lists "x" twice'))).toBe(true);
  expect(P.describePolicy(P.policyOf({ allowedProviders: ["claude", "groq"] }))).toContain("providers: only claude, groq");
});
test("syok policy and syok policy check show the key", async () => {
  const main = join(import.meta.dir, "..", "src", "main.ts"); const home = tmpDir("syok-provcli-home-"); const d = tmpDir();
  const f = join(tmpDir("syok-provcli-"), "managed-settings.json"); writeFileSync(f, JSON.stringify({ allowedProviders: ["claude", "groq"] }));
  const run = (args: string[]) => new Promise<{ out: string; code: number | null }>((res) => { const p = spawn("bun", [main, ...args], { cwd: d, env: { PATH: process.env.PATH!, HOME: home, USERPROFILE: home, SYOK_MANAGED_SETTINGS: f }, stdio: ["ignore", "pipe", "pipe"] }); let out = ""; p.stdout.on("data", (x) => (out += x)); p.stderr.on("data", (x) => (out += x)); p.on("exit", (code) => res({ out, code })); });
  const a = await run(["policy", "--cwd", d]); expect(a.code).toBe(0); expect(a.out).toContain("providers: only claude, groq");
  const g = join(tmpDir("syok-provcli-"), "p.json"); writeFileSync(g, JSON.stringify({ allowedProviders: [] }));
  const b = await run(["policy", "check", g]); expect(b.out).toContain("no provider can ever match");
});
