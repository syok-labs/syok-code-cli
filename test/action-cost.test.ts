// Task 7: the lite GLM model by default, GLM-5.3 for follow-up jobs, and a dollar cap per job.
import { test, expect } from "bun:test";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { actionOptions, runAction, type AgentOutcome } from "../src/action.ts";
import { realRun, type Run } from "../src/pr.ts";
import { spawnSync } from "node:child_process";
import { tmpProject, call } from "./helpers.ts";

const git = (cwd: string, ...a: string[]) => { const r = spawnSync("git", ["-c", "user.name=t", "-c", "user.email=t@t", "-c", "init.defaultBranch=main", ...a], { cwd, encoding: "utf8" }); if (r.status !== 0) throw new Error("git " + a.join(" ")); return r.stdout.trim(); };
/** A checked-out project with a local remote, like the runner's checkout. */
function repo(files: Record<string, string> = { "a.js": "module.exports = 1;\n" }) {
  const remote = mkdtempSync(join(tmpdir(), "remote-")); git(remote, "init", "-q", "--bare");
  const work = tmpProject(files); git(work, "init", "-q"); git(work, "add", "-A"); git(work, "commit", "-qm", "first"); git(work, "branch", "-M", "main"); git(work, "remote", "add", "origin", remote); git(work, "push", "-q", "-u", "origin", "main");
  return { remote, work };
}
const comment = (body: string, o: any = {}) => ({ action: "created", comment: { id: 77, body, user: { login: o.login ?? "lau", type: "User" }, author_association: "OWNER" }, issue: { number: o.number ?? 12, title: o.title ?? "T", body: "B.", user: { login: "reporter" }, ...(o.pr ? { pull_request: {} } : {}) } });
const dispatch = (pr: number, chain: number, note = "left to do") => ({ inputs: { pr: String(pr), chain: String(chain), note }, sender: { login: "runner" } });
/** The same harness style as test/action.test.ts, with the agent's options recorded. */
function harness(ev: any, name: string, agent: (task: string, o: any, work: string) => Promise<AgentOutcome> | AgentOutcome, o: { files?: Record<string, string>; options?: any } = {}) {
  const r = repo(o.files); const evFile = join(tmpdir(), "ev-" + Math.random().toString(36).slice(2) + ".json"); writeFileSync(evFile, JSON.stringify(ev));
  const ghCalls: string[][] = []; const bodies: string[] = []; const logs: string[] = []; const agentOpts: any[] = [];
  const run: Run = (cmd, args, cwd) => {
    if (cmd !== "gh") return realRun(cmd, args, cwd);
    ghCalls.push(args);
    const i = args.indexOf("--body-file"); if (i >= 0) bodies.push(readFileSync(args[i + 1], "utf8"));
    if (args[0] === "pr" && args[1] === "checkout") { const c = realRun("git", ["checkout", "-q", "main"], cwd); return { code: c.code, out: c.out }; }
    if (args[0] === "pr" && args[1] === "view") return { code: 0, out: JSON.stringify({ title: "T", body: "B", baseRefName: "main", headRefName: "main" }) };
    if (args[0] === "pr" && args[1] === "create") return { code: 0, out: "https://github.com/me/app/pull/99\n" };
    return { code: 0, out: "" };
  };
  const go = () => runAction({ run, log: (s) => logs.push(s), root: r.work, env: { GITHUB_EVENT_NAME: name, GITHUB_EVENT_PATH: evFile, GITHUB_REPOSITORY: "me/app", SYOK_BASE_URL: "https://me.example", SYOK_API_KEY: "syk_x" }, agent: async (task, opt) => { agentOpts.push(opt); return agent(task, opt, r.work); }, ...(o.options ? { options: o.options } : {}) });
  return { ...r, go, ghCalls, bodies, logs, agentOpts };
}
const edit = (file: string, text: string): any => async (_t: string, _o: any, work: string) => { writeFileSync(join(work, file), text); return { summary: "Set the value to 2 and ran the tests.", stopped: "finished", touched: [file], usageLine: "3 AI calls, 2.0k tokens in, 100 out" }; };

// ---------- 1. actionOptions: followUpModel and maxCostUsd ----------
test("T7-1: action.followUpModel and action.maxCostUsd are read; bad values are ignored with a log line", () => {
  const logs: string[] = []; const log = (s: string) => logs.push(s);
  const good = actionOptions({ settings: { action: { model: "syok-glm-lite", followUpModel: "syok-glm", maxCostUsd: 20 } }, log });
  expect(good.followUpModel).toBe("syok-glm"); expect(good.maxCostUsd).toBe(20);
  expect(actionOptions({ settings: { action: { maxCostUsd: 0.1 } }, log }).maxCostUsd).toBe(0.5); // clamped up, not ignored
  expect(actionOptions({ settings: { action: { maxCostUsd: 999 } }, log }).maxCostUsd).toBe(500); // clamped down
  expect(actionOptions({ settings: {}, log }).followUpModel).toBeUndefined();
  expect(actionOptions({ settings: {}, log }).maxCostUsd).toBeUndefined();
  logs.length = 0;
  const bad = actionOptions({ settings: { action: { followUpModel: 42, maxCostUsd: "abc" } }, log });
  expect(bad.followUpModel).toBeUndefined(); expect(bad.maxCostUsd).toBeUndefined();
  expect(logs.join("\n")).toContain("action.followUpModel"); expect(logs.join("\n")).toContain("action.maxCostUsd");
  logs.length = 0;
  expect(actionOptions({ settings: { action: { maxCostUsd: "abc" } }, log }).maxCostUsd).toBeUndefined();
  expect(logs.join("\n")).toContain("Ignored action.maxCostUsd");
  logs.length = 0;
  expect(actionOptions({ settings: { action: { followUpModel: 42 } }, log }).followUpModel).toBeUndefined();
  expect(logs.join("\n")).toContain("Ignored action.followUpModel");
});

// ---------- 2. Model choice: first job, follow-up job, no followUpModel, --model flag ----------
test("T7-2: the first job uses model, a chain-2 job uses followUpModel, no followUpModel means model for both, the --model flag wins", async () => {
  // The model choice is made in src/main.ts from the agent's followUp flag; here the flag itself is what we check.
  const first = harness(comment("@syok fix it"), "issue_comment", edit("a.js", "module.exports = 2;\n"));
  await first.go();
  expect(first.agentOpts[0].followUp).toBe(false); // the first job: model, not followUpModel
  const second = harness(dispatch(99, 2), "workflow_dispatch", edit("a.js", "module.exports = 2;\n"));
  await second.go();
  expect(second.agentOpts[0].followUp).toBe(true); // chain 2 or more: followUpModel
  const chain1 = harness(dispatch(99, 1), "workflow_dispatch", edit("a.js", "module.exports = 2;\n"));
  await chain1.go();
  expect(chain1.agentOpts[0].followUp).toBe(false); // chain 1 is the first job
  // actionOptions: the --model flag wins over both settings
  const logs: string[] = []; const log = (s: string) => logs.push(s);
  expect(actionOptions({ settings: { action: { model: "syok-glm-lite", followUpModel: "syok-glm" } }, flagModel: "other", log }).model).toBe("other");
  expect(actionOptions({ settings: { action: { model: "syok-glm-lite", followUpModel: "syok-glm" } }, log })).toMatchObject({ model: "syok-glm-lite", followUpModel: "syok-glm" });
});

// ---------- 3. The cost cap through the whole job: stopped "budget", work kept, no follow-up, the comment names the setting ----------
test("T7-3: a job that reaches maxCostUsd stops with stopped \"budget\", keeps its work on a draft pull request, starts no follow-up, and the comment names action.maxCostUsd", async () => {
  const budget = harness(comment("@syok big job"), "issue_comment", async (t, o, work) => ({ ...(await edit("a.js", "module.exports = 2;\n")(t, o, work)), stopped: "budget" }), { options: { autoContinue: 10, maxCostUsd: 20 } });
  expect(await budget.go()).toMatchObject({ did: "opened pull request" });
  expect(budget.ghCalls.find((c) => c[1] === "create")!).toContain("--draft"); // the work so far is kept on a draft pull request
  expect(budget.ghCalls.some((c) => c[0] === "workflow" && c[1] === "run")).toBe(false); // no follow-up job
  expect(budget.bodies.at(-1)).toContain("action.maxCostUsd in .syok/settings.json");
  expect(budget.bodies.at(-1)).toContain("$20");
  // the same stop with only maxAiCalls still names action.maxAiCalls
  const calls = harness(comment("@syok big job"), "issue_comment", async (t, o, work) => ({ ...(await edit("a.js", "module.exports = 2;\n")(t, o, work)), stopped: "budget" }), { options: { autoContinue: 10, maxAiCalls: 1500 } });
  await calls.go();
  expect(calls.bodies.at(-1)).toContain("action.maxAiCalls in .syok/settings.json");
  expect(calls.bodies.at(-1)).not.toContain("action.maxCostUsd");
});

// ---------- 4. The agent loop: the money cap itself ----------
/** A fake AI service that reports real token usage: each call 1M tokens in and 1M out, so $2 at $1/M prices. */
function costlyAI(script: any[], model = "glm-4.7-flash") {
  const seen: any[] = []; let i = 0;
  const f = (async (_u: any, o: any) => {
    seen.push(JSON.parse(o.body));
    const s = script[Math.min(i++, script.length - 1)];
    const msg = typeof s === "function" ? s() : s;
    return new Response(JSON.stringify({ choices: [{ message: msg }], usage: { prompt_tokens: 1_000_000, completion_tokens: 1_000_000, total_tokens: 2_000_000 }, model }), { status: 200 });
  }) as unknown as typeof fetch;
  return { f, seen };
}
test("T7-4: the agent loop stops at the money cap: a fake model with token usage and prices set; helpers count in the same total; without a matching price it warns once and keeps running", async () => {
  const { runAgent, BUDGET_END } = await import("../src/agent.ts");
  const { makeCtx } = await import("../src/tools.ts");
  const { DEFAULT } = await import("../src/profiles.ts");
  const base = "http://fake";
  const prices = { "glm-4.7-flash": { in: 1, out: 1 } }; // $1 per million tokens in and out: each call costs $2
  // A cap of $5 stops the run after the third call ($6 >= $5).
  const ai = costlyAI([() => call("search", { pattern: "q" })]);
  const d = tmpProject({ "a.txt": "x" });
  const c = makeCtx(d, "auto", async () => false, {}, DEFAULT); c.costCap = { limit: 5, prices, warned: false };
  const r = await runAgent({ root: d, task: "t", base, key: "k", fetchImpl: ai.f, profile: { ...DEFAULT, maxSteps: 100 }, ctx: c });
  expect(r.stopped).toBe(BUDGET_END);
  expect(r.summary).toContain("action.maxCostUsd");
  expect(ai.seen.length).toBe(3); // 3 calls x $2 = $6 >= $5
  // Without a matching price: one warning line, and the run is not stopped by cost.
  const logs: string[] = [];
  const d2 = tmpProject({ "a.txt": "x" });
  const c2 = makeCtx(d2, "auto", async () => false, {}, DEFAULT); c2.costCap = { limit: 5, prices: { "other-model": { in: 1, out: 1 } }, warned: false };
  const ai2 = costlyAI([() => call("search", { pattern: "q" })]);
  const r2 = await runAgent({ root: d2, task: "t", base, key: "k", fetchImpl: ai2.f, profile: { ...DEFAULT, maxSteps: 4 }, ctx: c2, log: (s) => logs.push(s) });
  expect(r2.stopped).toBe("max_steps"); // not stopped by cost
  expect(logs.filter((l) => l.includes("maxCostUsd cannot be checked")).length).toBe(1); // warned once
  expect(logs.find((l) => l.includes("maxCostUsd cannot be checked"))).toContain("no price listed for");
  // A helper's usage counts towards the same total: the parent delegates, the helper's $2 calls push it over the cap.
  const d3 = tmpProject({ "a.txt": "x" });
  const c3 = makeCtx(d3, "auto", async () => false, {}, DEFAULT); c3.costCap = { limit: 5, prices, warned: false };
  const ai3 = costlyAI([call("delegate", { role: "explorer", task: "look" }), call("delegate", { role: "explorer", task: "look again" }), call("finish", { summary: "ok" })]);
  const r3 = await runAgent({ root: d3, task: "t", base, key: "k", fetchImpl: ai3.f, profile: { ...DEFAULT, maxSteps: 100 }, ctx: c3 });
  expect(r3.stopped).toBe(BUDGET_END); // the helper's calls count in the same total
  expect(r3.summary).toContain("action.maxCostUsd");
});
