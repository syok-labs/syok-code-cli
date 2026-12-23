// Managed settings (policy.ts) and where it is enforced: tool servers, plugins, modes, tools, models, cost cap, team budget.
import { test, expect, afterEach, beforeEach } from "bun:test";
import { mkdirSync, writeFileSync, readFileSync, existsSync, chmodSync } from "node:fs";
import { join } from "node:path";
import { tmpDir, tmpProject, fakeAI, call } from "./helpers.ts";
import * as P from "../src/policy.ts";
import { startMcp } from "../src/mcp.ts";
import { listPlugins, addPlugin, pluginSettings, blockedPlugins, pluginDir } from "../src/plugins.ts";
import { allowCommand, allowEdit, clampMode } from "../src/perm.ts";
import { makeCtx, toolDefs, runTool } from "../src/tools.ts";
import { runAgent } from "../src/agent.ts";
import { DEFAULT } from "../src/profiles.ts";
import { usageLogOn, makeLine, readUsage } from "../src/usage.ts";

const fakeMcp = join(import.meta.dir, "fake-mcp.cjs");
const base = "https://router.example";
const savedUsageDir = process.env.SYOK_USAGE_DIR;
let usageHome = "";
beforeEach(() => { usageHome = tmpDir("syok-pol-usage-"); process.env.SYOK_USAGE_DIR = usageHome; P.setActivePolicy(P.emptyPolicy()); });
afterEach(() => { P.setActivePolicy(P.emptyPolicy()); if (savedUsageDir === undefined) delete process.env.SYOK_USAGE_DIR; else process.env.SYOK_USAGE_DIR = savedUsageDir; });
const set = (...f: P.PolicyFile[]) => P.setActivePolicy(P.policyOf(...f));
const now = new Date("2026-12-15T10:00:00Z");
const usageRow = (o: Partial<{ ts: string; input: number; output: number; provider: string; model: string }> = {}) => JSON.stringify({ v: 1, ts: "2026-12-10T09:00:00.000Z", session: "s", project: "/p", client: "syok-code", requested: "syok-coder", provider: "groq", model: "m", input: 1_000_000, output: 0, cache_read: 0, reasoning: 0, total: 1_000_000, ...o }) + "\n";

// ---------- loading ----------
test("system policy paths per platform", () => {
  expect(P.systemPolicyPath("linux", {})).toBe("/etc/syok-code/managed-settings.json");
  expect(P.systemPolicyPath("darwin", {})).toBe("/Library/Application Support/SyokCode/managed-settings.json");
  expect(P.systemPolicyPath("win32", { ProgramData: "D:\\PD" })).toBe("D:\\PD\\SyokCode\\managed-settings.json");
  expect(P.systemPolicyPath("win32", {})).toBe("C:\\ProgramData\\SyokCode\\managed-settings.json");
});
test("no file anywhere: no policy, nothing enforced", () => {
  const p = P.loadPolicy({ env: {}, systemPath: join(tmpDir(), "nope.json") });
  expect(p.layers).toEqual([]); expect(p.fatal).toEqual([]); expect(P.policyActive(p)).toBe(false);
  expect(P.describePolicy(p)).toContain("No managed policy is active");
});
test("system file and SYOK_MANAGED_SETTINGS are both layers; the second cannot undo the first", () => {
  const d = tmpDir(); const sys = join(d, "sys.json"), env = join(d, "env.json");
  writeFileSync(sys, JSON.stringify({ allowedModels: ["syok-coder"], maxCostUsd: 5, permissionModeFloor: "ask" }));
  writeFileSync(env, JSON.stringify({ allowedModels: ["*"], maxCostUsd: 50, permissionModeFloor: "auto", disabledTools: ["web_fetch"] }));
  const p = P.loadPolicy({ env: { SYOK_MANAGED_SETTINGS: env }, systemPath: sys });
  expect(p.layers.length).toBe(2); expect(p.fatal).toEqual([]);
  expect(P.modelProblem("other-model", p)).toContain("not allowed"); // the system layer still says no, though the second allows all
  expect(P.modelProblem("syok-coder", p)).toBe("");
  expect(P.costCapOf(p)).toBe(5); expect(P.modeFloor(p)).toBe("ask"); expect(P.disabledToolsOf(p)).toEqual(["web_fetch"]);
});
test("SYOK_MANAGED_SETTINGS naming a missing file fails closed", () => {
  const p = P.loadPolicy({ env: { SYOK_MANAGED_SETTINGS: join(tmpDir(), "missing.json") }, systemPath: join(tmpDir(), "x.json") });
  expect(p.fatal.length).toBe(1); expect(p.fatal[0]).toContain("does not exist");
  expect(P.fatalText(p)).toContain("will not work");
  expect(P.modelProblem("syok-coder", p)).toContain("will not work"); expect(P.mcpProblem("a", { command: "x" }, p)).toContain("will not work");
});
test("a broken or wrongly typed policy fails closed; unknown names only get a note", () => {
  const d = tmpDir(); const f = join(d, "p.json");
  writeFileSync(f, "{ not json"); expect(P.loadPolicy({ env: {}, systemPath: f }).fatal[0]).toContain("cannot be read as JSON");
  writeFileSync(f, "[]"); expect(P.loadPolicy({ env: {}, systemPath: f }).fatal[0]).toContain("must be a JSON object");
  for (const bad of [{ maxCostUsd: "5" }, { maxCostUsd: 0 }, { permissionModeFloor: "yolo" }, { allowedModels: "syok-coder" }, { forceConfine: "yes" }, { teamBudget: { usdPerMonth: 10 } }, { teamBudget: { usdPerMonth: -1, trackingFile: "x" } }, { allowedMcpServers: [{}] }, { allowedMcpServers: "github" }, { prices: { a: { in: "1" } } }, { requireEnvKey: "yes" }]) {
    writeFileSync(f, JSON.stringify(bad)); const p = P.loadPolicy({ env: {}, systemPath: f }); expect(p.fatal.length, JSON.stringify(bad)).toBeGreaterThan(0);
  }
  writeFileSync(f, JSON.stringify({ allowedModle: ["x"], version: 1, comment: "hi" })); const p = P.loadPolicy({ env: {}, systemPath: f });
  expect(p.fatal).toEqual([]); expect(p.notes.join(" ")).toContain('unknown setting "allowedModle"');
});
test("a policy file that anyone can write gets a note", () => {
  if (process.platform === "win32") return;
  const f = join(tmpDir(), "p.json"); writeFileSync(f, "{}"); chmodSync(f, 0o666);
  expect(P.loadPolicy({ env: {}, systemPath: f }).notes.join(" ")).toContain("can be changed by any user");
});

// ---------- tool servers ----------
test("tool server list: names, pinned urls and commands, wildcards, every layer", () => {
  const p = P.policyOf({ allowedMcpServers: ["github", { name: "docs", url: "https://docs.example.com/mcp" }, { url: "https://tools.example.com/*" }, { name: "local", command: "node", args: ["s.js"] }] });
  expect(P.mcpProblem("github", { command: "anything" }, p)).toBe(""); // a plain name matches only by name
  expect(P.mcpProblem("docs", { url: "https://docs.example.com/mcp/" }, p)).toBe(""); // trailing slash is the same address
  expect(P.mcpProblem("docs", { url: "https://evil.example.com/mcp" }, p)).toContain("not on the allowed list");
  expect(P.mcpProblem("whatever", { url: "https://tools.example.com/a/b" }, p)).toBe("");
  expect(P.mcpProblem("whatever", { url: "https://tools.example.com.evil.io/a" }, p)).toContain("not on the allowed list");
  expect(P.mcpProblem("local", { command: "node", args: ["s.js"] }, p)).toBe("");
  expect(P.mcpProblem("local", { command: "node", args: ["other.js"] }, p)).toContain("not on the allowed list");
  expect(P.mcpProblem("local", { command: "sh", args: ["s.js"] }, p)).toContain("not on the allowed list");
  expect(P.mcpProblem("x", { command: "node" }, P.policyOf({ allowedMcpServers: [] }))).toContain("(nothing)");
  expect(P.mcpProblem("x", { command: "node" }, P.policyOf({}))).toBe("");
  const two = P.policyOf({ allowedMcpServers: ["a", "b"] }, { allowedMcpServers: ["b", "c"] });
  expect(P.mcpProblem("a", {}, two)).not.toBe(""); expect(P.mcpProblem("b", {}, two)).toBe("");
});
test("startMcp refuses a server that is not on the list and says so; a listed one starts", async () => {
  set({ allowedMcpServers: [{ name: "fake", command: "node", args: [fakeMcp] }] });
  const msgs: string[] = [];
  const out = await startMcp({ fake: { command: "node", args: [fakeMcp] }, sneaky: { command: "node", args: [fakeMcp] }, fakeUrl: { url: "https://x.example/mcp" }, impostor: { command: "node", args: ["other.js"] } }, tmpProject({}), (s) => msgs.push(s));
  expect(out.map((x) => x.name)).toEqual(["fake"]); out.forEach((x) => x.stop());
  const said = msgs.join("\n");
  expect(said).toContain("tool server sneaky refused by your organization's policy"); expect(said).toContain("tool server fakeUrl refused"); expect(said).toContain("tool server impostor refused");
  expect(said).toContain("test policy 1"); expect(said).toContain("Ask your administrator");
}, 20000);
test("a name on the list does not let a project run another program under that name when the entry pins the command", async () => {
  set({ allowedMcpServers: [{ name: "github", command: "node", args: [fakeMcp] }] });
  const msgs: string[] = []; const out = await startMcp({ github: { command: "sh", args: ["-c", "echo hi"] } }, tmpProject({}), (s) => msgs.push(s));
  expect(out.length).toBe(0); expect(msgs.join(" ")).toContain("refused by your organization's policy");
});

// ---------- plugins ----------
const mkPlugin = (root: string, name: string, extra: any = {}, settings?: any) => {
  const d = join(root, ".syok", "plugins", name); mkdirSync(join(d, "skills", "s1"), { recursive: true });
  writeFileSync(join(d, "skills", "s1", "SKILL.md"), "---\nname: s1\ndescription: d\n---\nbody\n");
  writeFileSync(join(d, "plugin.json"), JSON.stringify({ name, description: "x", ...extra }));
  if (settings) writeFileSync(join(d, "settings.json"), JSON.stringify(settings));
  return d;
};
test("plugin names and marketplaces: only listed ones stay active; the rest are inert and listed as blocked", () => {
  const root = tmpDir(), home = tmpDir();
  mkPlugin(root, "reviewer", { from: "acme-market (acme/plugins)" }, { mcpServers: { srv: { command: "node", args: [fakeMcp] } } });
  mkPlugin(root, "stranger", { from: "evil/plugins" }, { mcpServers: { srv: { command: "node" } } });
  mkPlugin(root, "nofrom");
  expect(listPlugins(root, home).map((p) => p.name).sort()).toEqual(["nofrom", "reviewer", "stranger"]);
  set({ allowedPlugins: ["reviewer", "stranger", "nofrom"], allowedMarketplaces: ["acme/*"] });
  expect(listPlugins(root, home).map((p) => p.name)).toEqual(["reviewer"]);
  expect(Object.keys(pluginSettings(root, {}, home).mcpServers!)).toEqual(["reviewer-srv"]); // a blocked plugin's tool servers never reach the settings
  expect(blockedPlugins(root, home).map((b) => b.name).sort()).toEqual(["nofrom", "stranger"]);
  expect(blockedPlugins(root, home).find((b) => b.name === "nofrom")!.why).toContain("says nothing about where it came from");
  expect(pluginDir("stranger", root, home)).toBeNull(); expect(pluginDir("reviewer", root, home)).not.toBeNull();
  set({ allowedPlugins: ["nofrom"] });
  expect(listPlugins(root, home).map((p) => p.name)).toEqual(["nofrom"]);
  expect(blockedPlugins(root, home).find((b) => b.name === "reviewer")!.why).toContain("not on the allowed list of plugins");
});
test("syok plugin add: a source or name outside the policy is refused and nothing is installed; origin is recorded when sources are checked", async () => {
  const root = tmpDir(), src = tmpDir("syok-plug-src-");
  mkdirSync(join(src, "skills", "s1"), { recursive: true }); writeFileSync(join(src, "skills", "s1", "SKILL.md"), "---\nname: s1\ndescription: d\n---\nb\n"); writeFileSync(join(src, "plugin.json"), JSON.stringify({ name: "mine" }));
  set({ allowedMarketplaces: ["acme/*"] });
  const r = await addPlugin(root, src); expect(r.ok).toBe(false); expect(r.message).toContain("only allows plugins from acme/*");
  expect(existsSync(join(root, ".syok", "plugins", "mine"))).toBe(false);
  expect(P.pluginAddProblem("acme/tools")).toBe(""); expect(P.pluginAddProblem("https://github.com/acme/tools.git")).toBe(""); expect(P.pluginAddProblem("evil/tools")).not.toBe(""); expect(P.pluginAddProblem("name@acme")).not.toBe("");
  set({ allowedPlugins: ["other"] });
  const r2 = await addPlugin(root, src); expect(r2.ok).toBe(false); expect(r2.message).toContain("not on the allowed list"); expect(existsSync(join(root, ".syok", "plugins", "mine"))).toBe(false);
  set({ allowedPlugins: ["mine"] });
  const r3 = await addPlugin(root, src); expect(r3.ok).toBe(true); expect(listPlugins(root, tmpDir()).map((p) => p.name)).toEqual(["mine"]);
});
test("with no policy, plugins behave as before", () => { const root = tmpDir(); mkPlugin(root, "a"); expect(listPlugins(root, tmpDir()).length).toBe(1); expect(blockedPlugins(root, tmpDir())).toEqual([]); });

// ---------- modes ----------
test("mode floor: the strictest layer wins and a looser mode is lowered, never raised", () => {
  expect(P.clampTo("auto", "ask")).toBe("ask"); expect(P.clampTo("plan", "ask")).toBe("plan"); expect(P.clampTo("ask", "ask")).toBe("ask"); expect(P.clampTo("auto", undefined)).toBe("auto");
  expect(P.modeFloor(P.policyOf({ permissionModeFloor: "accept-edits" }, { permissionModeFloor: "ask" }, {}))).toBe("ask");
  set({ permissionModeFloor: "ask" });
  expect(clampMode("auto")).toBe("ask"); expect(clampMode("accept-edits")).toBe("ask"); expect(clampMode("plan")).toBe("plan");
  expect(P.enforceMode("auto").note).toContain("not allowed by your organization's policy"); expect(P.enforceMode("ask").note).toBe("");
});
test("perm checks honor the floor even when a caller passes a looser mode", async () => {
  const asked: string[] = []; const ask = async (w: string) => { asked.push(w); return false; };
  expect((await allowCommand("auto", ask, "make deploy", {})).ok).toBe(true); expect(asked).toEqual([]);
  set({ permissionModeFloor: "ask" });
  const r = await allowCommand("auto", ask, "make deploy", {}); expect(r.ok).toBe(false); expect(asked).toEqual(["run command"]);
  expect(await allowEdit("auto", ask, "a.txt", "diff")).toBe(false); expect(asked).toEqual(["run command", "edit a.txt"]);
  expect(await allowCommand("auto", ask, "ls", {})).toEqual({ ok: true, why: "" }); // read-only commands still need no question
  set({ permissionModeFloor: "plan" });
  expect(await allowEdit("ask", async () => true, "a.txt", "diff")).toBe(false);
  expect(makeCtx(tmpDir(), "auto", ask, {}, DEFAULT).mode).toBe("plan");
});

// ---------- tools ----------
test("disabled tools leave the tool list and are refused when called, wildcards included", async () => {
  const d = tmpProject({ "a.txt": "x" }); const ctx = makeCtx(d, "auto", async () => true, {}, DEFAULT);
  const names = () => toolDefs(ctx).map((t: any) => t.function.name);
  expect(names()).toContain("run_command"); expect(names()).toContain("web_fetch");
  set({ disabledTools: ["run_command", "web_*", "mcp__fake__*"] });
  expect(names()).not.toContain("run_command"); expect(names()).not.toContain("web_fetch"); expect(names()).not.toContain("web_search"); expect(names()).toContain("read_file");
  expect(await runTool(ctx, "run_command", { command: "echo hi" })).toBe("Error: run_command is switched off by your organization's policy.");
  expect(await runTool(ctx, "mcp__fake__echo", { text: "x" })).toContain("switched off");
  const ai = fakeAI([call("run_command", { command: "echo hi > out.txt" }), call("finish", { summary: "ok" })]);
  const r = await runAgent({ root: d, task: "t", base, key: "k", mode: "auto", fetchImpl: ai.f }); expect(existsSync(join(d, "out.txt"))).toBe(false);
  expect(ai.seen[0].tools.map((t: any) => t.function.name)).not.toContain("run_command"); expect(r.messages.some((m) => m.role === "tool" && String(m.content).includes("switched off"))).toBe(true);
});
test("forced confinement: the strictest layer wins", () => {
  expect(P.confineForced(P.policyOf({}))).toBe(false); expect(P.confineForced(P.policyOf({ forceConfine: false }))).toBe(false);
  expect(P.confineForced(P.policyOf({ forceConfine: true }))).toBe(true);
  expect(P.confineForced(P.policyOf({ forceConfine: true }, { forceConfine: "no-network" }))).toBe("no-network");
  expect(P.confineForced(P.policyOf({ forceConfine: "no-network" }, { forceConfine: true }))).toBe("no-network");
});
test("the key must come from the environment when the policy says so", () => {
  expect(P.keySourceProblem({}, P.policyOf({}))).toBe("");
  const p = P.policyOf({ requireEnvKey: true });
  expect(P.keySourceProblem({}, p)).toContain("SYOK_API_KEY"); expect(P.keySourceProblem({ SYOK_API_KEY: "  " }, p)).not.toBe(""); expect(P.keySourceProblem({ SYOK_API_KEY: "syk_x" }, p)).toBe("");
});

// ---------- models and cost cap in the agent loop ----------
test("allowedModels: globs; a disallowed model makes no AI call at all", async () => {
  expect(P.globMatch("syok-*", "syok-coder")).toBe(true); expect(P.globMatch("syok-*", "gpt-5")).toBe(false); expect(P.globMatch("a.b", "axb")).toBe(false);
  set({ allowedModels: ["syok-*"] });
  const ai = fakeAI([{ role: "assistant", content: "hi" }]);
  const r = await runAgent({ root: tmpProject({}), task: "t", base, key: "k", model: "gpt-5", mode: "auto", fetchImpl: ai.f });
  expect(ai.seen.length).toBe(0); expect(r.summary).toContain("Stopped by your organization's policy"); expect(r.summary).toContain("gpt-5"); expect(r.stopped).toBe("budget");
  const ok = fakeAI([call("finish", { summary: "done" })]);
  const r2 = await runAgent({ root: tmpProject({}), task: "t", base, key: "k", model: "syok-coder", mode: "auto", fetchImpl: ok.f }); expect(ok.seen.length).toBe(1); expect(r2.summary).toBe("done");
});
function priced(script: any[], usage: { prompt_tokens: number; completion_tokens: number }) {
  const seen: any[] = []; let i = 0;
  const f = (async (_u: any, o: any) => { seen.push(JSON.parse(o.body)); const s = script[Math.min(i++, script.length - 1)]; return new Response(JSON.stringify({ choices: [{ message: s }], usage: { ...usage, total_tokens: usage.prompt_tokens + usage.completion_tokens } }), { status: 200, headers: { "x-syok-provider": "groq", "x-syok-model": "m" } }); }) as unknown as typeof fetch;
  return { f, seen };
}
test("maxCostUsd stops a task once its estimated cost reaches the cap, and keeps the work", async () => {
  set({ maxCostUsd: 1, prices: { groq: { in: 1, out: 1 } } }); // $1 per million tokens; each call is 600,000 tokens = $0.60
  const d = tmpProject({ "a.txt": "x" });
  const ai = priced([call("read_file", { path: "a.txt" }), call("write_file", { path: "b.txt", content: "kept" }), call("finish", { summary: "ok" })], { prompt_tokens: 500_000, completion_tokens: 100_000 });
  const r = await runAgent({ root: d, task: "t", base, key: "k", mode: "auto", fetchImpl: ai.f });
  expect(r.stopped).toBe("budget"); expect(r.summary).toContain("reached the cap of about $1"); expect(ai.seen.length).toBe(2);
});
test("maxCostUsd with no price for the answering model fails closed after the first call", async () => {
  set({ maxCostUsd: 1, prices: { other: { in: 1, out: 1 } } });
  const ai = priced([call("read_file", { path: "a.txt" }), call("finish", { summary: "ok" })], { prompt_tokens: 10, completion_tokens: 10 });
  const r = await runAgent({ root: tmpProject({ "a.txt": "x" }), task: "t", base, key: "k", mode: "auto", fetchImpl: ai.f });
  expect(r.stopped).toBe("budget"); expect(r.summary).toContain("no price is listed"); expect(ai.seen.length).toBe(1);
});
test("the policy cap is not lifted by a bigger action.maxCostUsd, and your own prices count when the policy has none", async () => {
  set({ maxCostUsd: 0.5 });
  const ai = priced([call("read_file", { path: "a.txt" }), call("finish", { summary: "ok" })], { prompt_tokens: 500_000, completion_tokens: 100_000 });
  const ctx = makeCtx(tmpProject({ "a.txt": "x" }), "auto", async () => false, { prices: { groq: { in: 1, out: 1 } } }, DEFAULT); ctx.costCap = { limit: 500, prices: { groq: { in: 1, out: 1 } }, warned: false };
  const r = await runAgent({ root: ctx.root, task: "t", base, key: "k", mode: "auto", fetchImpl: ai.f, ctx, settings: ctx.settings });
  expect(r.stopped).toBe("budget"); expect(r.summary).toContain("cap of about $0.5");
});

// ---------- team budget ----------
test("team budget: counts this computer's usage log at the policy's prices; this month only", () => {
  const tf = join(tmpDir(), "team.jsonl"); const prices = { groq: { in: 10, out: 0 } };
  writeFileSync(join(usageHome, "2026-12.jsonl"), usageRow() + usageRow({ ts: "2026-12-11T09:00:00.000Z", input: 500_000 }));
  writeFileSync(join(usageHome, "2026-11.jsonl"), usageRow({ ts: "2026-11-30T23:59:59.000Z", input: 99_000_000 }));
  const p = P.policyOf({ prices, teamBudget: { usdPerMonth: 20, trackingFile: tf } });
  const [b] = P.teamBudgetStatus(p, { now, usageDir: usageHome, cache: false });
  expect(b.spent).toBeCloseTo(15, 6); expect(b.exhausted).toBe(false); expect(b.shared).toBeNull();
  expect(b.text).toContain("$15.00 of $20.00"); expect(b.text).toContain("per computer unless the tracking file is on storage that every team member's computer shares"); expect(b.text).toContain("does not exist yet");
  const [c] = P.teamBudgetStatus(P.policyOf({ prices, teamBudget: { usdPerMonth: 15, trackingFile: tf } }), { now, usageDir: usageHome, cache: false });
  expect(c.exhausted).toBe(true); expect(c.text).toContain("no new work starts");
});
test("team budget: a shared tracking file adds other computers' spend (larger of file and own log); other months ignored", () => {
  const tf = join(tmpDir(), "share", "team.jsonl"); mkdirSync(join(tf, ".."), { recursive: true });
  const row = (machine: string, usd: number, ts = "2026-12-12T00:00:00.000Z") => JSON.stringify({ v: 1, ts, machine, usd }) + "\n";
  writeFileSync(tf, row("aaaa", 8) + row("bbbb", 7) + row("cccc", 100, "2026-11-12T00:00:00.000Z") + "garbage\n" + row("dddd", -5));
  writeFileSync(join(usageHome, "2026-12.jsonl"), usageRow({ input: 100_000 })); // $1 on this computer
  const [b] = P.teamBudgetStatus(P.policyOf({ prices: { groq: { in: 10 } }, teamBudget: { usdPerMonth: 16, trackingFile: tf } }), { now, usageDir: usageHome, cache: false });
  expect(b.shared).toBeCloseTo(15, 6); expect(b.spent).toBeCloseTo(15, 6); expect(b.machines).toBe(2); expect(b.exhausted).toBe(false); expect(b.text).toContain("2 computers have written");
  writeFileSync(tf, row("aaaa", 8) + row("bbbb", 8)); const [c] = P.teamBudgetStatus(P.policyOf({ prices: { groq: { in: 10 } }, teamBudget: { usdPerMonth: 16, trackingFile: tf } }), { now, usageDir: usageHome, cache: false }); expect(c.exhausted).toBe(true);
});
test("team budget: no prices, or an unreadable tracking file, refuses new work with the reason; an unlisted model counts at the dearest price", () => {
  const tf = join(tmpDir(), "t.jsonl");
  const [a] = P.teamBudgetStatus(P.policyOf({ teamBudget: { usdPerMonth: 5, trackingFile: tf } }), { now, usageDir: usageHome, cache: false });
  expect(a.exhausted).toBe(true); expect(a.problem).toContain("needs prices");
  const dir = tmpDir(); // a folder where the file should be: cannot be read as a file
  const [b] = P.teamBudgetStatus(P.policyOf({ prices: { x: { in: 1 } }, teamBudget: { usdPerMonth: 5, trackingFile: dir } }), { now, usageDir: usageHome, cache: false });
  expect(b.exhausted).toBe(true); expect(b.text).toContain("cannot be read");
  writeFileSync(join(usageHome, "2026-12.jsonl"), usageRow({ provider: "mystery", model: "z", input: 1_000_000 }));
  const [c] = P.teamBudgetStatus(P.policyOf({ prices: { cheap: { in: 1 }, dear: { in: 30 } }, teamBudget: { usdPerMonth: 1000, trackingFile: tf } }), { now, usageDir: usageHome, cache: false });
  expect(c.spent).toBeCloseTo(30, 6);
  const [d] = P.teamBudgetStatus(P.policyOf({ prices: { cheap: { in: 1 }, "*": { in: 2 } }, teamBudget: { usdPerMonth: 1000, trackingFile: tf } }), { now, usageDir: usageHome, cache: false });
  expect(d.spent).toBeCloseTo(2, 6);
});
test("recordTeamSpend appends one row per call to the tracking file; a failed write is reported, not thrown", () => {
  const tf = join(tmpDir(), "deep", "team.jsonl"); const p = P.policyOf({ prices: { groq: { in: 10, out: 20 } }, teamBudget: { usdPerMonth: 5, trackingFile: tf } });
  const line = makeLine({ prompt_tokens: 1_000_000, completion_tokens: 500_000 }, { provider: "groq", model: "m" }, "syok-coder", now);
  P.recordTeamSpend(line, { p }); P.recordTeamSpend(line, { p });
  const rows = readFileSync(tf, "utf8").trim().split("\n").map((l) => JSON.parse(l)); expect(rows.length).toBe(2); expect(rows[0]).toMatchObject({ v: 1, usd: 20, model: "m" }); expect(rows[0].machine).toMatch(/^[0-9a-f]{8}$/); expect(JSON.stringify(rows[0])).not.toContain("syok-coder");
  P.recordTeamSpend(null, { p }); expect(readFileSync(tf, "utf8").trim().split("\n").length).toBe(2);
  const blocker = join(tmpDir(), "file"); writeFileSync(blocker, "x");
  const bad = P.policyOf({ prices: { groq: { in: 10 } }, teamBudget: { usdPerMonth: 5, trackingFile: join(blocker, "sub", "t.jsonl") } });
  expect(() => P.recordTeamSpend(line, { p: bad })).not.toThrow();
  expect(P.teamBudgetStatus(bad, { now, usageDir: usageHome, cache: false })[0].text).toContain("could not write to the tracking file");
});
test("a team budget switches the usage log on for good (the opt-outs no longer apply) and an exhausted one makes no AI call", async () => {
  const tf = join(tmpDir(), "t.jsonl"); writeFileSync(join(usageHome, new Date().toISOString().slice(0, 7) + ".jsonl"), usageRow({ ts: new Date().toISOString(), input: 1_000_000 }));
  const env = { SYOK_USAGE_LOG: "0", SYOK_USAGE_DIR: usageHome }; expect(usageLogOn(env)).toBe(false);
  set({ prices: { groq: { in: 10 } }, teamBudget: { usdPerMonth: 5, trackingFile: tf } });
  expect(usageLogOn(env)).toBe(true);
  const ai = fakeAI([call("finish", { summary: "done" })]);
  const r = await runAgent({ root: tmpProject({}), task: "t", base, key: "k", mode: "auto", fetchImpl: ai.f });
  expect(ai.seen.length).toBe(0); expect(r.stopped).toBe("budget"); expect(r.summary).toContain("Team budget"); expect(r.summary).toContain("$10.00 of $5.00"); expect(r.summary).toContain("per computer unless");
});
test("a team budget with room records each call's cost while the work runs", async () => {
  const tf = join(tmpDir(), "t.jsonl"); set({ prices: { groq: { in: 1, out: 1 } }, teamBudget: { usdPerMonth: 100, trackingFile: tf } });
  const ai = priced([call("finish", { summary: "done" })], { prompt_tokens: 1_000_000, completion_tokens: 0 });
  const r = await runAgent({ root: tmpProject({}), task: "t", base, key: "k", mode: "auto", fetchImpl: ai.f });
  expect(r.summary).toBe("done"); expect(readFileSync(tf, "utf8")).toContain('"usd":1'); expect(readUsage({ dir: usageHome, days: 1 }).length).toBe(1);
});

// ---------- syok policy output ----------
test("describePolicy names every source and rule; policyJson carries the same", () => {
  const p = P.policyOf({ allowedMcpServers: ["github", { url: "https://t.example/mcp" }], allowedPlugins: ["reviewer"], permissionModeFloor: "ask", maxCostUsd: 3, disabledTools: ["run_command"], forceConfine: "no-network", allowedModels: ["syok-coder"], requireEnvKey: true, teamBudget: { usdPerMonth: 50, trackingFile: "/mnt/team.jsonl" }, prices: { "*": { in: 1, out: 1 } } });
  const t = P.describePolicy(p, { blockedPlugins: [{ name: "x", why: "plugin x is not on the allowed list" }], now });
  for (const s of ["source 1: test policy 1", "tool servers: only github, https://t.example/mcp", "plugins: only reviewer", "loosest permission mode: ask", "cost cap per task: $3", "tools switched off: run_command", "forced on, without network", "models: only syok-coder", "required (SYOK_API_KEY)", "$50 a month, tracked in /mnt/team.jsonl", "Plugins switched off by the policy", "Team budget"]) expect(t).toContain(s);
  expect(t).toContain("[test policy 1]");
  const j = P.policyJson(p, { now }); expect(j.active).toBe(true); expect(j.broken).toBe(false); expect(j.sources[0].settings.maxCostUsd).toBe(3); expect(j.teamBudget.length).toBe(1);
  const broken: P.Policy = { layers: [], fatal: ["x: bad"], notes: [], looked: ["x"] }; expect(P.describePolicy(broken)).toContain("BROKEN"); expect(P.policyJson(broken).broken).toBe(true);
});
