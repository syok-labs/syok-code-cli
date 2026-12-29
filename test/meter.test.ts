// The money meter (usage.est_usd), the person's caps (max_task_usd, max_day_usd) and "yes for this chat".
import { test, expect, beforeEach, afterAll } from "bun:test";
import { spawn } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { tmpDir, tmpProject, fakeAI, call } from "./helpers.ts";
import { runAgent, askModel, describeUsage, addUsage, mergeUsage, emptyUsage, costReport } from "../src/agent.ts";
import { moneyWords, usdWords, spentToday, resetMoney, capsNow, moneyStop, withTask, setProjectCaps, makeLine, describeHistory, todayLine } from "../src/usage.ts";
import { allowCommand, chatKey, forgetChatYes, type AskMore } from "../src/perm.ts";
import { parseRule } from "../src/rules.ts";
import { runWorkflow } from "../src/workflow.ts";
import { cleanDefaults, describeDefaults, runSetup } from "../src/setup.ts";

const main = join(import.meta.dir, "..", "src", "main.ts");
const before = { HOME: process.env.HOME, USERPROFILE: process.env.USERPROFILE, SYOK_USAGE_DIR: process.env.SYOK_USAGE_DIR };
const put = (k: string, v: string | undefined) => { if (v === undefined) delete process.env[k]; else process.env[k] = v; };
let home = "";
const config = (c: any) => { mkdirSync(join(home, ".syok"), { recursive: true }); writeFileSync(join(home, ".syok", "config.json"), JSON.stringify(c)); };
beforeEach(() => { home = tmpDir("syok-meter-home-"); process.env.HOME = home; process.env.USERPROFILE = home; delete process.env.SYOK_USAGE_DIR; resetMoney(); forgetChatYes(); });
afterAll(() => { for (const [k, v] of Object.entries(before)) put(k, v); resetMoney(); forgetChatYes(); });

const priced = (est: number) => ({ prompt_tokens: 5, completion_tokens: 5, total_tokens: 10, est_usd: est });
const unpriced = { prompt_tokens: 5, completion_tokens: 5, total_tokens: 10, est_why: "no price for this provider" };
const costing = (m: any, est = 0.03) => ({ ...m, __usage: priced(est) });
const reads = (est = 0.03, n = 8) => Array.from({ length: n }, (_, i) => costing(call("read_file", { path: `f${i}.txt` }), est));
const files = () => tmpProject(Object.fromEntries(Array.from({ length: 8 }, (_, i) => [`f${i}.txt`, "line " + i])));
const run = (root: string, script: any[], o: any = {}) => { const ai = fakeAI(script); return runAgent({ root, task: "read the files", base: "http://ai.test", key: "k", mode: "auto", fetchImpl: ai.f, ...o }).then((r) => ({ r, seen: ai.seen })); };

test("the words: about $0.04, unknown calls named, never $0 for unknown", () => {
  expect(moneyWords(0.0412, 0)).toBe("about $0.04");
  expect(moneyWords(0.04, 3)).toBe("about $0.04 + 3 calls with unknown price");
  expect(moneyWords(0.04, 1)).toBe("about $0.04 + 1 call with unknown price");
  expect(moneyWords(undefined, 3)).toBe("3 calls with unknown price");
  expect(usdWords(0)).toBe("about $0.00"); // known to be free
  expect(usdWords(0.0003)).toBe("about $0.0003");
  expect(usdWords(0.00000001)).toBe("about $0.0001"); // a cost is never shown as nothing
});

test("the line after a task: from usage.est_usd; absent is unknown", () => {
  const u = emptyUsage(); addUsage(u, priced(0.02), { provider: "a", model: "m", attempts: "", details: "" }); addUsage(u, priced(0.02));
  expect(describeUsage(u)).toEndWith("; about $0.04");
  for (let i = 0; i < 3; i++) addUsage(u, unpriced);
  expect(describeUsage(u)).toEndWith("; about $0.04 + 3 calls with unknown price");
  const only = emptyUsage(); addUsage(only, unpriced); expect(describeUsage(only)).toEndWith("; 1 call with unknown price"); expect(describeUsage(only)).not.toContain("$");
  const old = emptyUsage(); addUsage(old, { total_tokens: 5 }); expect(describeUsage(old)).not.toContain("$"); expect(describeUsage(old)).not.toContain("price"); // a server with no estimates: as before
  const both = emptyUsage(); mergeUsage(both, u); mergeUsage(both, only); expect(describeUsage(both)).toEndWith("; about $0.04 + 4 calls with unknown price");
  // your own listed prices fill the gap for calls the server did not price
  const gap = emptyUsage(); addUsage(gap, priced(0.01), { provider: "a", model: "m", attempts: "", details: "" }); addUsage(gap, { prompt_tokens: 1_000_000 }, { provider: "mine", model: "x", attempts: "", details: "" });
  expect(describeUsage(gap, { mine: { in: 2 } })).toEndWith("; about $2.01");
  expect(costReport(u)).toEqual({ calls: 5, tokens_in: 25, tokens_out: 25, est_usd: 0.04, unknown_calls: 3, text: "about $0.04 + 3 calls with unknown price" });
  expect("est_usd" in costReport(only)).toBe(false);
});

test("the usage history keeps the estimate and adds it up", () => {
  const a = makeLine(priced(0.03), { provider: "a", model: "m" }, "syok-coder"), b = makeLine(unpriced, undefined, "syok-coder");
  expect(a.est_usd).toBe(0.03); expect(b.est_unknown).toBe(true); expect("est_usd" in b).toBe(false);
  expect(describeHistory([a, b], { days: 30, dir: "d" }).split("\n")[0]).toEndWith(", about $0.03 + 1 call with unknown price");
});

test("max_task_usd: checked before each call; it stops cleanly and says how to go on", async () => {
  config({ max_task_usd: 0.05 });
  const { r, seen } = await run(files(), reads());
  expect(seen.length).toBe(2); // 0.03, 0.06: no third call
  expect(r.stopped).toBe("budget"); expect(r.capped).toBe(true);
  expect(r.summary).toStartWith("Stopped before the next AI call: this task's AI calls have cost about $0.06, and the cap is $0.05 a task (max_task_usd in ~/.syok/config.json).");
  expect(r.summary).toContain("type continue (or run syok --continue and type continue)");
  expect(r.messages.filter((m) => m.role === "tool").length).toBe(2); // every tool call has its answer: the chat can be carried on
  const again = await run(files(), [costing({ role: "assistant", content: "done" })], { history: r.messages, task: "continue" });
  expect(again.r.stopped).toBe("answered"); expect(again.seen.length).toBe(1); // a new request starts a new count
});

test("a run that ends by itself is not turned into a stop by the last call's cost", async () => {
  config({ max_task_usd: 0.01 });
  const { r, seen } = await run(files(), [costing({ role: "assistant", content: "Here is the answer." })]);
  expect(seen.length).toBe(1); expect(r.stopped).toBe("answered"); expect(r.summary).toBe("Here is the answer."); expect(r.capped).toBeUndefined();
});

test("helpers add to the same count as the main agent", async () => {
  config({ max_task_usd: 0.05 });
  const { r, seen } = await run(files(), [costing(call("delegate", { task: "look at f0.txt" })), costing(call("read_file", { path: "f0.txt" })), ...reads()]);
  expect(seen.length).toBe(2); // one main call, one helper call: the helper's next call and the main agent's are both refused
  expect(r.capped).toBe(true); expect(r.usage.est_usd).toBeCloseTo(0.06, 9);
});

test("parallel workers add to the same count", async () => {
  if (!Bun.which("git")) return;
  config({ max_task_usd: 0.05 });
  const root = tmpProject({ "a.txt": "a\n", "b.txt": "b\n" });
  for (const a of [["init", "-q"], ["add", "-A"], ["-c", "user.name=t", "-c", "user.email=t@t", "commit", "-qm", "x"]]) Bun.spawnSync(["git", ...a], { cwd: root });
  let n = 0;
  const { r, seen } = await run(root, [(q: any) => costing(n++ === 0 ? call("parallel_edit", { tasks: [{ name: "one", task: "look" }, { name: "two", task: "look" }] }) : call("read_file", { path: "a.txt" }))]);
  expect(seen.length).toBeLessThanOrEqual(3); // the main call, then at most the two calls already side by side
  expect(r.capped).toBe(true);
});

test("a project can only lower your caps", async () => {
  config({ max_task_usd: 0.05 });
  expect((await run(files(), reads(), { settings: { max_task_usd: 100 } })).seen.length).toBe(2);
  const low = await run(files(), reads(), { settings: { max_task_usd: 0.02 } });
  expect(low.seen.length).toBe(1); expect(low.r.summary).toContain("(max_task_usd in this project's .syok/settings.json)");
  config({});
  expect(capsNow({ max_task_usd: 0.5 }).task).toEqual({ usd: 0.5, where: "this project's .syok/settings.json" });
  expect(capsNow({ max_task_usd: -1, max_day_usd: "0" }).task).toBeUndefined();
  config({ defaults: { max_day_usd: 2 } }); expect(capsNow({}).day?.usd).toBe(2);
  setProjectCaps({ max_day_usd: 1 }); expect(capsNow({}).day?.usd).toBe(1); setProjectCaps({ max_day_usd: 9 }); expect(capsNow({}).day?.usd).toBe(2);
});

test("a cap written wrongly is said, not silently ignored", async () => {
  config({ max_task_usd: "0.50" });
  const lines: string[] = [];
  await run(files(), [costing({ role: "assistant", content: "ok" })], { log: (s: string) => lines.push(s) });
  expect(lines.filter((l) => l.includes("max_task_usd in ~/.syok/config.json is not a number above 0")).length).toBe(1);
});

test("unknown prices do not count towards the cap, and that is said once", async () => {
  config({ max_task_usd: 0.01 });
  const lines: string[] = [];
  const script = [...[0, 1, 2].map((i) => ({ ...call("read_file", { path: `f${i}.txt` }), __usage: unpriced })), { role: "assistant", content: "done", __usage: unpriced }];
  const { r, seen } = await run(files(), script, { log: (s: string) => lines.push(s) });
  expect(seen.length).toBe(4); expect(r.stopped).toBe("answered");
  expect(lines.filter((l) => l.includes("do not count towards your money cap")).length).toBe(1);
});

test("max_day_usd: the day's total is kept on disk and stops the next request, also a summary call", async () => {
  config({ max_day_usd: 0.05, usage_log: false });
  await run(files(), [costing({ role: "assistant", content: "ok" })], { settings: { usage_log: false } });
  await run(files(), [costing({ role: "assistant", content: "ok" })]);
  resetMoney(); // as if another program asked
  expect(spentToday()).toBeCloseTo(0.06, 9);
  const dir = join(home, ".syok", "usage", "spend"); expect(readdirSync(dir).length).toBe(1);
  expect(readFileSync(join(dir, readdirSync(dir)[0]), "utf8")).toBe("0.03000000\n0.03000000\n"); // amounts only
  const { r, seen } = await run(files(), reads());
  expect(seen.length).toBe(0); expect(r.capped).toBe(true);
  expect(r.summary).toContain("today's AI calls on this computer have cost about $0.06, and the cap is $0.05 a day (max_day_usd in ~/.syok/config.json)");
  expect(r.summary).toContain("wait until tomorrow. Then run syok --continue and type continue.");
  const ai = fakeAI([costing({ role: "assistant", content: "sum" })]);
  await expect(askModel("http://ai.test", "k", "syok-coder", "summarize", ai.f)).rejects.toThrow("the cap is $0.05 a day");
  expect(ai.seen.length).toBe(0);
  expect(todayLine()).toBe("Today on this computer: about $0.06 (your caps: $0.05 a day)");
});

test("outside a task only the day cap applies", () => {
  config({ max_task_usd: 0.01 });
  expect(moneyStop()).toBe(""); expect(withTask({}, () => moneyStop())).toBe("");
});

test("max_day_usd counts several runs at the same time on one computer", async () => {
  config({ max_day_usd: 0.25 });
  const usage = join(home, "usage");
  const ai = Bun.serve({ port: 0, hostname: "127.0.0.1", fetch: () => Response.json({ choices: [{ message: { role: "assistant", content: "ok" } }], usage: priced(0.1) }) });
  const go = () => new Promise<{ code: number | null; out: string }>((res) => {
    const p = spawn("bun", [main, "-p", "say ok", "--mode", "auto", "--no-confine", "--no-stream", "--stream-json", "--cwd", tmpProject({})], { env: { ...process.env, SYOK_USAGE_DIR: usage, SYOK_BASE_URL: `http://127.0.0.1:${ai.port}`, SYOK_API_KEY: "syk_test" }, stdio: ["ignore", "pipe", "pipe"] });
    let out = ""; p.stdout.on("data", (d) => (out += d)); p.on("close", (code) => res({ code, out }));
  });
  try {
    const together = await Promise.all([go(), go(), go()]);
    expect(together.map((x) => x.code)).toEqual([0, 0, 0]);
    const last = JSON.parse(together[0].out.trim().split("\n").at(-1)!);
    expect(last.cost).toEqual({ calls: 1, tokens_in: 5, tokens_out: 5, est_usd: 0.1, unknown_calls: 0, text: "about $0.10" });
    const blocked = await go(); // 0.30 spent by the three: the fourth may not call
    const end = JSON.parse(blocked.out.trim().split("\n").at(-1)!);
    expect(blocked.code).toBe(1); expect(end.text).toContain("today's AI calls on this computer have cost about $0.30"); expect("cost" in end).toBe(false); // no call was made: nothing to price
  } finally { ai.stop(true); }
}, 90000);

// ---- yes for this chat ----
const NEVER = [
  "git push --force", "git push origin +main", "git push -f", "terraform destroy", "git push origin --delete old", "git clean -fdx", "dropdb shop",
  "npm run a && npm run b", "npm run a; ls", "npm run a | tee log", "npm run a > out.txt", "npm run a 2>&1", "npm run a < in", "npm run a &", "npm run a\nls", "npm run $(cat x)", "npm run `x`",
  "cat .env", "node deploy.js .env.production", "python use.py key.pem", "git add .env", "node x.js --env=.env",
  "prettier --write .github/workflows/ci.yml", "code .github\\workflows\\ci.yml", "npm run x .git/config",
  "bash run.sh", "sh -c ls", "powershell -Command ls", "sudo make", "env npm test", "xargs rm", "rm build.log", "del build.log", "python -c 'print(1)'", "node -e '1'", "git -C other push", "X=1 npm run a", "$TOOL build", "npm $WHAT",
];
test("yes for this chat is never offered where it would cover too much", () => {
  for (const c of NEVER) expect([c, chatKey(c, "linux")]).toEqual([c, null]);
  expect(chatKey("npm run build", "linux")?.label).toBe("npm run build");
  for (const c of ["npm run --script-shell=/tmp/x build", "npm run build --script-shell=/tmp/x", "yarn run $X", "go run ./x", "docker run img", "git config alias.x '!rm -rf src'", "git reset --hard", "git checkout .", "find . -name x", "sed -n 1p a"]) expect([c, chatKey(c, "linux")]).toEqual([c, null]);
  expect(chatKey('git commit -m "a; b > c"', "linux")?.label).toBe("git commit …");
  expect(chatKey("make", "win32")?.label).toBe("make");
});

test("a yes for this chat covers that program and first word only, until the chat is changed", async () => {
  const asked: Array<[string, boolean]> = [];
  const ask = async (_w: string, d: string, more?: AskMore) => { asked.push([d.split("\n").at(-1)!, !!more?.forChat]); more?.forChat?.allow(); return true; };
  const go = (c: string) => allowCommand("ask", ask, c, {});
  await go("npm run seed"); await go("npm run seed -- --fast"); expect(asked.length).toBe(1); await go("npm run migrate"); expect(asked.length).toBe(2); asked.pop(); // another script is another question
  await go("npm install left-pad"); await go("yarn run seed"); await go("npm run seed && npm run x"); await go("npm run seed > log"); expect(asked.map((a) => a[1])).toEqual([true, true, true, false, false]);
  await go("git push origin main"); await go("git push origin main"); expect(asked.length).toBe(6);
  expect((await go("git push origin +main")).ok).toBe(false); // still blocked
  await go("git push origin --delete main"); expect(asked.length).toBe(7); expect(asked[6][1]).toBe(false); // cannot be undone: asked again
  forgetChatYes(); await go("npm run seed"); expect(asked.length).toBe(8);
  expect((await allowCommand("plan", ask, "npm run seed", {})).ok).toBe(false); // an earlier yes does not open plan mode
});

test("the same npm script twice in one chat gives one question, also for a worker's or helper's", async () => {
  let questions = 0;
  const ask = async (_w: string, _d: string, more?: AskMore) => { questions++; more?.forChat?.allow(); return true; };
  await run(tmpProject({ "package.json": "{}" }), [call("run_command", { command: "npm run one" }), call("run_command", { command: "npm run one -- --again" }), { role: "assistant", content: "done" }], { mode: "ask", ask, settings: { checks: false } });
  expect(questions).toBe(1);
});

test("setup keeps and shows caps written by hand", async () => {
  expect(cleanDefaults({ max_task_usd: 0.5, max_day_usd: -1 })).toEqual({ max_task_usd: 0.5 });
  expect(describeDefaults({ max_day_usd: 5, defaults: { max_task_usd: 0.5 } } as any, {}, home)).toContain("Money caps            $0.5 a task, $5 a day (by estimate)");
  config({ defaults: { max_task_usd: 0.5 }, max_day_usd: 5 });
  const r = await runSetup({ home, root: home, env: {}, io: { ask: async () => "", say: () => {}, ended: () => true } });
  expect(r.config.defaults?.max_task_usd).toBe(0.5); expect((r.config as any).max_day_usd).toBe(5);
});

// The real terminal: the prompt's words, /usage and the line after a task. Needs a pseudo-terminal, as on Linux and Mac.
test.skipIf(process.platform === "win32")("in the terminal: [y/N/a], one question for the same npm script twice, the line after the task and /usage", async () => {
  const { Pty } = await import("../src/pty.ts");
  const script = [call("run_command", { command: "npm run one" }), call("run_command", { command: "npm run one -- --again" }), { role: "assistant", content: "Both ran." }];
  let i = 0;
  const ai = Bun.serve({ port: 0, hostname: "127.0.0.1", fetch: () => Response.json({ choices: [{ message: script[Math.min(i++, 2)] }], usage: priced(0.01) }) });
  const root = tmpProject({ "package.json": JSON.stringify({ scripts: { one: "echo 1", two: "echo 2" } }), "go.sh": `HOME='${home}' SYOK_BASE_URL='http://127.0.0.1:${ai.port}' SYOK_API_KEY=syk_test SYOK_USAGE_DIR='${join(home, "usage")}' exec '${process.execPath}' '${main}' --no-confine --no-stream --no-checks\n` });
  const pty = new Pty();
  try {
    const id = pty.start("sh go.sh", root, 200, 50) as number; expect(typeof id).toBe("number");
    let seen = "";
    const until = async (re: RegExp) => { for (let n = 0; n < 150 && !re.test(seen); n++) seen += await pty.read(id, { wait_ms: 200 }); expect(seen).toMatch(re); };
    await until(/> /); pty.send(id, "run both", { enter: true });
    await until(/\[y\/N\/a\] /); expect(seen).toContain('(a = yes for this chat: do not ask again for "npm run one")');
    seen = ""; pty.send(id, "a", { enter: true });
    await until(/3 AI calls.*about \$0\.03\)/); expect(seen).not.toContain("[y/N");
    seen = ""; pty.send(id, "/usage", { enter: true });
    await until(/This session so far: .*about \$0\.03/); await until(/Today on this computer: about \$0\.03/);
    expect(existsSync(join(root, ".syok", "sessions"))).toBe(true);
    pty.send(id, "/exit", { enter: true });
  } finally { pty.stopAll(); ai.stop(true); }
}, 60000);

test("a rule that says ask is not answered once for all", async () => {
  const offered: boolean[] = []; const ask = async (_w: string, _d: string, more?: AskMore) => { offered.push(!!more?.forChat); return true; };
  await allowCommand("ask", ask, "npm run build2", {});
  await allowCommand("ask", ask, "npm run deploy", { rules: { deny: [], allow: [], ask: [parseRule("run_command:npm run deploy*", "user")!] } } as any);
  expect(offered).toEqual([true, false]);
});
test("at the cap a workflow stops: no later command runs; a spec task is not ticked", async () => {
  config({ max_task_usd: 0.05 }); let n = 0;
  const ai = Bun.serve({ port: 0, async fetch() { n++; return Response.json({ choices: [{ message: call("read_file", { path: `f${n % 8}.txt` }) }], usage: priced(0.06) }); } });
  try {
    const base = `http://127.0.0.1:${ai.port}`, root = files(); mkdirSync(join(root, ".syok", "workflows"), { recursive: true });
    writeFileSync(join(root, ".syok", "workflows", "w.json"), JSON.stringify({ name: "w", description: "d", steps: [{ id: "a", agent: { name: "a", prompt: "look" } }, { id: "b", gate: { command: "echo ran > gate.txt" } }] }));
    await expect(withTask({}, () => runWorkflow({ root, name: "w", task: "T", base, key: "k", model: "m", mode: "auto", settings: {}, profile: { maxSteps: 8 }, ask: async () => "", log: () => {} } as any))).rejects.toThrow("max_task_usd");
    expect(existsSync(join(root, "gate.txt"))).toBe(false);
    resetMoney(); const spec = join(root, ".syok", "specs", "s"); mkdirSync(spec, { recursive: true }); writeFileSync(join(spec, "tasks.md"), "- [ ] 1. First task\n");
    const p = Bun.spawn(["bun", main, "spec", "run", "s", "--task", "1", "--mode", "auto", "--no-confine", "--cwd", root], { cwd: root, env: { ...process.env, SYOK_TRUST: "1", SYOK_BASE_URL: base, SYOK_API_KEY: "k" }, stdout: "pipe", stderr: "pipe" });
    const said = (await new Response(p.stdout).text()) + (await new Response(p.stderr).text()); expect(await p.exited).toBe(1); expect(said).toContain("not finished, so it is not ticked"); expect(said).toContain("max_task_usd");
    expect(readFileSync(join(spec, "tasks.md"), "utf8")).toContain("- [ ] 1.");
  } finally { ai.stop(true); }
}, 60000);

test("an impossible price is unknown, not a day without AI; the message fits where it is said", async () => {
  config({ max_day_usd: 5 }); const { r } = await run(files(), [costing(call("read_file", { path: "f1.txt" }), 1e300), { role: "assistant", content: "done" }]);
  expect(r.stopped).toBe("answered"); expect(moneyStop()).toBe("");
  const { runAgain } = await import("../src/usage.ts");
  expect(runAgain("Stopped: the cap is $1.00 a task (max_task_usd in x). The work so far is kept. To go on: type continue (or run syok --continue)")).toEndWith("run the same command again, which starts a new count, or raise max_task_usd first.");
  expect(runAgain("Stopped after 8 steps without finishing.")).toBe("Stopped after 8 steps without finishing.");
});
