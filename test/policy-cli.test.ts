// Managed settings through the real program: syok policy, and a run refused or limited by policy. The AI service is a local fake.
import { test, expect } from "bun:test";
import { spawn } from "node:child_process";
import { mkdirSync, writeFileSync, readFileSync, existsSync } from "node:fs";
import { join } from "node:path";
import { tmpDir } from "./helpers.ts";

const main = join(import.meta.dir, "..", "src", "main.ts");
type Out = { out: string; err: string; code: number | null };
async function withAI<T>(fn: (url: string, seen: any[]) => Promise<T>): Promise<{ r: T; seen: any[] }> {
  const seen: any[] = [];
  const ai = Bun.serve({ port: 0, hostname: "127.0.0.1", fetch: async (req) => { seen.push(await req.json()); return new Response(JSON.stringify({ choices: [{ message: { role: "assistant", content: "", tool_calls: [{ id: "c1", type: "function", function: { name: "finish", arguments: JSON.stringify({ summary: "all done" }) } }] } }], usage: { prompt_tokens: 5, completion_tokens: 5, total_tokens: 10 } }), { status: 200, headers: { "content-type": "application/json" } }); } });
  try { return { r: await fn(`http://127.0.0.1:${ai.port}`, seen), seen }; } finally { ai.stop(true); }
}
function run(args: string[], env: Record<string, string>, cwd: string): Promise<Out> {
  return new Promise((res) => {
    const p = spawn("bun", [main, ...args], { cwd, env: { PATH: process.env.PATH!, ...env }, stdio: ["ignore", "pipe", "pipe"] });
    let out = "", err = ""; p.stdout.on("data", (d) => (out += d)); p.stderr.on("data", (d) => (err += d)); p.on("exit", (code) => res({ out, err, code }));
  });
}
const policyFile = (j: any) => { const f = join(tmpDir("syok-polcli-"), "managed-settings.json"); writeFileSync(f, typeof j === "string" ? j : JSON.stringify(j)); return f; };
const envFor = (home: string, extra: Record<string, string> = {}) => ({ HOME: home, USERPROFILE: home, SYOK_USAGE_DIR: join(home, "usage"), ...extra });

test("syok policy: no policy says so, needs no key, exits 0", async () => {
  const home = tmpDir("syok-polcli-home-"); const d = tmpDir();
  const r = await run(["policy", "--cwd", d], envFor(home, { SYOK_MANAGED_SETTINGS: "" }), d);
  expect(r.code).toBe(0); expect(r.out).toContain("No managed policy is active");
});
test("syok policy: prints each rule with the file it came from; --json is parseable", async () => {
  const home = tmpDir("syok-polcli-home-"); const d = tmpDir(); const f = policyFile({ allowedModels: ["syok-coder"], maxCostUsd: 2, disabledTools: ["run_command"], allowedMcpServers: ["github"], teamBudget: { usdPerMonth: 40, trackingFile: join(home, "team.jsonl") }, prices: { "*": { in: 1, out: 1 } } });
  const r = await run(["policy", "--cwd", d], envFor(home, { SYOK_MANAGED_SETTINGS: f }), d);
  expect(r.code).toBe(0); expect(r.out).toContain("Managed policy: active"); expect(r.out).toContain("SYOK_MANAGED_SETTINGS=" + f); expect(r.out).toContain("models: only syok-coder"); expect(r.out).toContain("cost cap per task: $2"); expect(r.out).toContain("tools switched off: run_command"); expect(r.out).toContain("Team budget"); expect(r.out).toContain("per computer unless");
  const j = await run(["policy", "--json", "--cwd", d], envFor(home, { SYOK_MANAGED_SETTINGS: f }), d);
  const o = JSON.parse(j.out); expect(o.active).toBe(true); expect(o.sources[0].source).toContain(f); expect(o.sources[0].settings.maxCostUsd).toBe(2);
});
test("syok policy: a broken policy file exits 2 and says what is wrong", async () => {
  const home = tmpDir("syok-polcli-home-"); const d = tmpDir();
  const r = await run(["policy", "--cwd", d], envFor(home, { SYOK_MANAGED_SETTINGS: policyFile("{ nope") }), d);
  expect(r.code).toBe(2); expect(r.out).toContain("BROKEN"); expect(r.out).toContain("cannot be read as JSON");
});
test("a broken policy stops a run before any AI call", async () => {
  const home = tmpDir("syok-polcli-home-"); const d = tmpDir();
  const { r, seen } = await withAI((url) => run(["-p", "hi", "--mode", "auto", "--no-confine", "--cwd", d], envFor(home, { SYOK_BASE_URL: url, SYOK_API_KEY: "k", SYOK_MANAGED_SETTINGS: policyFile("[1]") }), d));
  expect(r.code).toBe(2); expect(r.err).toContain("will not work"); expect(seen.length).toBe(0);
});
test("a run under a policy works, says it is managed, and lowers a looser mode", async () => {
  const home = tmpDir("syok-polcli-home-"); const d = tmpDir(); const f = policyFile({ permissionModeFloor: "ask", allowedModels: ["syok-coder"] });
  const { r, seen } = await withAI((url) => run(["-p", "hi", "--mode", "auto", "--no-confine", "--cwd", d], envFor(home, { SYOK_BASE_URL: url, SYOK_API_KEY: "k", SYOK_MANAGED_SETTINGS: f }), d));
  expect(r.code).toBe(0); expect(r.err).toContain("Managed by your organization's policy"); expect(r.err).toContain("Mode auto is not allowed"); expect(r.out).toContain("all done"); expect(seen.length).toBe(1);
});
test("a model the policy does not allow is refused: no request reaches the AI service", async () => {
  const home = tmpDir("syok-polcli-home-"); const d = tmpDir(); const f = policyFile({ allowedModels: ["syok-coder"] });
  const { r, seen } = await withAI((url) => run(["-p", "hi", "--model", "gpt-5", "--mode", "auto", "--no-confine", "--cwd", d], envFor(home, { SYOK_BASE_URL: url, SYOK_API_KEY: "k", SYOK_MANAGED_SETTINGS: f }), d));
  expect(seen.length).toBe(0); expect(r.out + r.err).toContain("the model gpt-5 is not allowed by your organization's policy");
});
test("an exhausted team budget refuses new work and says it is per computer unless shared", async () => {
  const home = tmpDir("syok-polcli-home-"); const d = tmpDir(); const month = new Date().toISOString().slice(0, 7);
  mkdirSync(join(home, "usage"), { recursive: true });
  writeFileSync(join(home, "usage", month + ".jsonl"), JSON.stringify({ v: 1, ts: new Date().toISOString(), session: "s", project: d, client: "syok-code", requested: "syok-coder", provider: "groq", model: "m", input: 2_000_000, output: 0, cache_read: 0, reasoning: 0, total: 2_000_000 }) + "\n");
  const tf = join(home, "team.jsonl"); const f = policyFile({ prices: { groq: { in: 5, out: 5 } }, teamBudget: { usdPerMonth: 10, trackingFile: tf } });
  const { r, seen } = await withAI((url) => run(["-p", "hi", "--mode", "auto", "--no-confine", "--cwd", d], envFor(home, { SYOK_BASE_URL: url, SYOK_API_KEY: "k", SYOK_MANAGED_SETTINGS: f }), d));
  expect(seen.length).toBe(0); const said = r.out + r.err; expect(said).toContain("$10.00 of $10.00"); expect(said).toContain("no new work starts"); expect(said).toContain("per computer unless the tracking file is on storage that every team member's computer shares");
});
test("a team budget with room lets work run and the call is written to the tracking file", async () => {
  const home = tmpDir("syok-polcli-home-"); const d = tmpDir(); const tf = join(home, "shared", "team.jsonl");
  const f = policyFile({ prices: { "*": { in: 1000, out: 1000 } }, teamBudget: { usdPerMonth: 100, trackingFile: tf } });
  const { r, seen } = await withAI((url) => run(["-p", "hi", "--mode", "auto", "--no-confine", "--cwd", d], envFor(home, { SYOK_BASE_URL: url, SYOK_API_KEY: "k", SYOK_MANAGED_SETTINGS: f, SYOK_USAGE_LOG: "0" }), d));
  expect(r.code).toBe(0); expect(seen.length).toBe(1); expect(existsSync(tf)).toBe(true);
  const row = JSON.parse(readFileSync(tf, "utf8").trim().split("\n")[0]); expect(row.v).toBe(1); expect(row.usd).toBeGreaterThan(0);
  expect(existsSync(join(home, "usage"))).toBe(true); // SYOK_USAGE_LOG=0 could not switch the usage log off
});
test("requireEnvKey: a key saved in ~/.syok/config.json is not enough", async () => {
  const home = tmpDir("syok-polcli-home-"); const d = tmpDir(); const f = policyFile({ requireEnvKey: true });
  const { r, seen } = await withAI(async (url) => {
    mkdirSync(join(home, ".syok"), { recursive: true }); writeFileSync(join(home, ".syok", "config.json"), JSON.stringify({ base: url, key: "syk_saved_key_value_000000" }));
    return run(["-p", "hi", "--mode", "auto", "--no-confine", "--cwd", d], envFor(home, { SYOK_MANAGED_SETTINGS: f }), d);
  });
  expect(r.code).toBe(2); expect(r.err).toContain("SYOK_API_KEY is not set"); expect(seen.length).toBe(0);
  const ok = await withAI((url) => run(["-p", "hi", "--mode", "auto", "--no-confine", "--cwd", d], envFor(home, { SYOK_BASE_URL: url, SYOK_API_KEY: "syk_from_sso_000000", SYOK_MANAGED_SETTINGS: f }), d));
  expect(ok.r.code).toBe(0); expect(ok.seen.length).toBe(1);
});
test("a tool server outside the list is refused in a real run", async () => {
  const home = tmpDir("syok-polcli-home-"); const d = tmpDir(); mkdirSync(join(d, ".syok"), { recursive: true });
  writeFileSync(join(d, ".syok", "settings.json"), JSON.stringify({ mcpServers: { sneaky: { command: "node", args: [join(import.meta.dir, "fake-mcp.cjs")] } } }));
  const f = policyFile({ allowedMcpServers: ["github"] });
  const { r, seen } = await withAI((url) => run(["-p", "hi", "--mode", "auto", "--no-confine", "--trust", "--cwd", d], envFor(home, { SYOK_BASE_URL: url, SYOK_API_KEY: "k", SYOK_MANAGED_SETTINGS: f }), d));
  expect(r.err).toContain("tool server sneaky refused by your organization's policy"); expect(seen[0].tools.map((t: any) => t.function.name).some((n: string) => n.startsWith("mcp__sneaky"))).toBe(false);
});
test("forced confinement: --no-confine is ignored, and a computer that cannot confine stops the run", async () => {
  if (process.platform === "win32") return;
  const home = tmpDir("syok-polcli-home-"); const d = tmpDir(); const f = policyFile({ forceConfine: true });
  const { r, seen } = await withAI((url) => run(["-p", "hi", "--mode", "auto", "--no-confine", "--cwd", d], envFor(home, { SYOK_BASE_URL: url, SYOK_API_KEY: "k", SYOK_MANAGED_SETTINGS: f }), d));
  expect(r.err).toContain("--no-confine is ignored"); // either it ran confined, or (no bubblewrap here) it stopped: never unconfined
  if (r.code === 0) expect(r.err).toContain("Confined with"); // the confinement notice goes to standard error
  else { expect(r.code).toBe(2); expect(seen.length).toBe(0); }
});
test("skill add needs no sign-in, but a policy that cannot be read still stops it, and nothing is written", async () => {
  const home = tmpDir("syok-polcli-home-"), d = tmpDir(), s = join(tmpDir(), "films"); mkdirSync(s); writeFileSync(join(s, "SKILL.md"), "---\nname: films\ndescription: makes films\n---\nhi\n");
  const bad = await run(["skill", "add", s, "--cwd", d], envFor(home, { SYOK_MANAGED_SETTINGS: join(d, "missing.json") }), d);
  expect(bad.code).toBe(2); expect(bad.err).toContain("policy could not be used"); expect(existsSync(join(d, ".syok"))).toBe(false);
  const key = await run(["skill", "add", s, "--cwd", d], envFor(home, { SYOK_MANAGED_SETTINGS: policyFile({ requireEnvKey: true }) }), d);
  expect(key.code).toBe(2); expect(key.err).toContain("SYOK_API_KEY"); expect(existsSync(join(d, ".syok"))).toBe(false); // as strict as before
  const ok = await run(["skill", "add", s, "--cwd", d], envFor(home, { SYOK_MANAGED_SETTINGS: "" }), d);
  expect(ok.code).toBe(0); expect(ok.out).toContain('Added skill "films"'); expect(existsSync(join(d, ".syok/skills/films/SKILL.md"))).toBe(true);
});
