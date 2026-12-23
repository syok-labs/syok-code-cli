// Reasoning effort: --effort, SYOK_EFFORT, "effort" in settings, and /effort. Pure functions first, then the real program against a local fake server.
import { test, expect } from "bun:test";
import { spawn } from "node:child_process";
import { readFileSync, writeFileSync, mkdirSync } from "node:fs";
import { join } from "node:path";
import { parseEffort, resolveEffort, effortBody, thinkingBody, effortCommand, THINKING_BUDGET, EFFORTS } from "../src/effort.ts";
import { toMessagesRequest } from "../src/anthropic.ts";
import { shapeBody, askModel } from "../src/agent.ts";
import { cleanDefaults, applyDefaults } from "../src/setup.ts";
import { tmpDir, call } from "./helpers.ts";

const MAIN = join(import.meta.dir, "..", "src", "main.ts");

test("parseEffort accepts the four levels in any letter case and refuses everything else", () => {
  for (const l of EFFORTS) expect(parseEffort(l)).toBe(l);
  expect(parseEffort(" HIGH ")).toBe("high");
  for (const bad of ["", "extreme", "mid", "1", undefined, null, 3, {}]) expect(parseEffort(bad as any)).toBeUndefined();
});

test("precedence: flag, then env, then settings; an invalid value is reported and skipped", () => {
  expect(resolveEffort({ flag: "low", env: "high", setting: "max" })).toMatchObject({ effort: "low", from: "flag" });
  expect(resolveEffort({ env: "high", setting: "max" })).toMatchObject({ effort: "high", from: "env" });
  expect(resolveEffort({ setting: "max" })).toMatchObject({ effort: "max", from: "settings" });
  expect(resolveEffort({ flag: "", env: "  " }).effort).toBeUndefined();
  const r = resolveEffort({ env: "bogus", setting: "medium" });
  expect(r.effort).toBe("medium"); expect(r.invalid).toEqual([{ from: "env", value: "bogus" }]);
  expect(resolveEffort({}).effort).toBeUndefined();
});

test("settings: user defaults and project settings both count; the project wins when both name one", () => {
  expect(cleanDefaults({ effort: "High" }).effort).toBe("high");
  expect(cleanDefaults({ effort: "wild" }).effort).toBeUndefined();
  expect(applyDefaults({}, { effort: "low" }).effort).toBe("low");
  expect(applyDefaults({ effort: "max" }, { effort: "low" }).effort).toBe("max");
  expect(applyDefaults({ effort: "medium" }, {}).effort).toBe("medium");
});

test("OpenAI-style body: reasoning_effort for low, medium, high; max is sent as high; nothing when unset", () => {
  expect(effortBody("low")).toEqual({ reasoning_effort: "low" });
  expect(effortBody("medium")).toEqual({ reasoning_effort: "medium" });
  expect(effortBody("high")).toEqual({ reasoning_effort: "high" });
  expect(effortBody("max")).toEqual({ reasoning_effort: "high" });
  expect(effortBody(undefined)).toEqual({});
  const body = { model: "m", messages: [{ role: "user", content: "hi" }] };
  expect(shapeBody("https://router.example/v1", body, {})).toEqual(body); // unchanged when unset
  expect(shapeBody("https://router.example/v1", body, { SYOK_EFFORT: "max" }).reasoning_effort).toBe("high");
  expect(shapeBody("https://router.example/v1", body, { SYOK_EFFORT: "nonsense" })).toEqual(body);
});

test("Anthropic body: thinking budget 2048/8192/16384/32000, max_tokens above it, no temperature", () => {
  expect(THINKING_BUDGET).toEqual({ low: 2048, medium: 8192, high: 16384, max: 32000 });
  const base = { model: "claude-x", messages: [{ role: "user", content: "hi" }], temperature: 0.2 };
  for (const [lvl, n] of [["low", 2048], ["medium", 8192], ["high", 16384], ["max", 32000]] as const) {
    const r = toMessagesRequest(base, { SYOK_EFFORT: lvl });
    expect(r.thinking).toEqual({ type: "enabled", budget_tokens: n });
    expect(r.max_tokens).toBeGreaterThan(n);
    expect("temperature" in r).toBe(false);
  }
  // a small max_tokens (flag or env) is raised above the budget; a large one is kept
  expect(toMessagesRequest({ ...base, max_tokens: 1000 }, { SYOK_EFFORT: "high" }).max_tokens).toBeGreaterThan(16384);
  expect(toMessagesRequest(base, { SYOK_EFFORT: "low", SYOK_MAX_TOKENS: "500" }).max_tokens).toBeGreaterThan(2048);
  expect(toMessagesRequest({ ...base, max_tokens: 64000 }, { SYOK_EFFORT: "max" }).max_tokens).toBe(64000);
  expect(thinkingBody("max", 32000).max_tokens).toBeGreaterThan(32000); // the default 32000 equals the max budget: must be raised
});

test("Anthropic body: nothing added when unset", () => {
  const r = toMessagesRequest({ model: "claude-x", messages: [{ role: "user", content: "hi" }] }, {});
  expect("thinking" in r).toBe(false); expect(r.max_tokens).toBe(32000);
});

test("/effort command text: shows level and choices, sets, rejects invalid and changes nothing", () => {
  const show = effortCommand(undefined, "");
  expect(show.text).toContain("not set"); for (const l of EFFORTS) expect(show.text).toContain(l); expect(show.set).toBeUndefined();
  expect(effortCommand("high", "").text).toContain("high");
  expect(effortCommand(undefined, "medium")).toMatchObject({ set: "medium" });
  expect(effortCommand("low", "MAX").set).toBe("max");
  const bad = effortCommand("low", "turbo");
  expect(bad.set).toBeUndefined(); expect(bad.text).toContain('Unknown effort "turbo"'); expect(bad.text).toContain("stays low");
  expect(effortCommand("low", "off").set).toBeNull();
});

/** A fake chat server in this process: answers 200 and records every request body. */
function fake() {
  const bodies: any[] = [];
  const s = Bun.serve({ port: 0, hostname: "127.0.0.1", fetch: async (req) => {
    bodies.push(await req.json());
    return Response.json({ choices: [{ message: call("finish", { summary: "done" }), finish_reason: "tool_calls" }], usage: { total_tokens: 1 } });
  } });
  return { bodies, base: `http://127.0.0.1:${s.port}`, stop: () => s.stop(true) };
}
async function run(args: string[], env: Record<string, string>, stdin?: string, home = tmpDir("syok-eff-")) {
  const srv = fake();
  try {
    const p = spawn("bun", [MAIN, ...args], { env: { ...process.env, SYOK_EFFORT: "", ...env, SYOK_BASE_URL: srv.base, SYOK_API_KEY: "syk_test", SYOK_ENTRY: "", HOME: home, USERPROFILE: home }, stdio: ["pipe", "pipe", "pipe"] });
    let out = ""; p.stdout.on("data", (b) => (out += b)); p.stderr.on("data", (b) => (out += b));
    p.stdin.end(stdin ?? "");
    const code = await new Promise<number>((r) => p.on("exit", (c) => r(c ?? -1)));
    return { out, code, bodies: srv.bodies, home };
  } finally { srv.stop(); }
}
const task = (d: string, extra: string[]) => ["--mode", "auto", "--no-stream", "--cwd", d, ...extra, "-p", "say done"];

test("the real program: --effort reaches the wire as reasoning_effort and is logged in the stats file", async () => {
  const d = tmpDir("syok-eff-proj-"); const sf = join(d, "stats.json");
  const r = await run(task(d, ["--effort", "medium", "--stats-file", sf]), {});
  expect(r.code).toBe(0); expect(r.bodies.length).toBeGreaterThan(0);
  for (const b of r.bodies) expect(b.reasoning_effort).toBe("medium");
  expect(JSON.parse(readFileSync(sf, "utf8")).effort).toBe("medium");
}, 60000);

test("the real program: max goes out as high; SYOK_EFFORT works; the flag beats it", async () => {
  const d = tmpDir("syok-eff-proj-");
  const a = await run(task(d, []), { SYOK_EFFORT: "max" });
  expect(a.bodies[0].reasoning_effort).toBe("high");
  const b = await run(task(d, ["--effort", "low"]), { SYOK_EFFORT: "high" });
  expect(b.bodies[0].reasoning_effort).toBe("low");
}, 60000);

test("the real program: effort in the project settings is used; env beats settings", async () => {
  const d = tmpDir("syok-eff-proj-"); mkdirSync(join(d, ".syok"), { recursive: true });
  writeFileSync(join(d, ".syok", "settings.json"), JSON.stringify({ effort: "low" }));
  expect((await run(task(d, []), {})).bodies[0].reasoning_effort).toBe("low");
  expect((await run(task(d, []), { SYOK_EFFORT: "high" })).bodies[0].reasoning_effort).toBe("high");
}, 60000);

test("the real program: effort in your own user settings is used", async () => {
  const d = tmpDir("syok-eff-proj-"); const home = tmpDir("syok-eff-home-"); mkdirSync(join(home, ".syok"), { recursive: true });
  writeFileSync(join(home, ".syok", "config.json"), JSON.stringify({ defaults: { effort: "medium" } }));
  expect((await run(task(d, []), {}, undefined, home)).bodies[0].reasoning_effort).toBe("medium");
}, 60000);

test("the real program: nothing is sent when no effort is set", async () => {
  const d = tmpDir("syok-eff-proj-"); const sf = join(d, "stats.json");
  const r = await run(task(d, ["--stats-file", sf]), {});
  expect(r.code).toBe(0); expect("reasoning_effort" in r.bodies[0]).toBe(false);
  expect("effort" in JSON.parse(readFileSync(sf, "utf8"))).toBe(false);
}, 60000);

test("the real program: an invalid --effort stops with a clear error and sends nothing", async () => {
  const d = tmpDir("syok-eff-proj-");
  const r = await run(task(d, ["--effort", "turbo"]), {});
  expect(r.code).toBe(2); expect(r.out).toContain('Unknown --effort "turbo"'); expect(r.bodies.length).toBe(0);
}, 60000);

// Chat needs a real terminal, so this one uses Bun's pseudo-terminal (Linux and Mac only).
const ptyTest = process.platform === "win32" ? test.skip : test;
ptyTest("the real program: /effort in chat shows, rejects, sets, and the next request carries it", async () => {
  const d = tmpDir("syok-eff-proj-"); const home = tmpDir("syok-eff-home-"); const srv = fake();
  let out = ""; const dec = new TextDecoder();
  const proc = (Bun as any).spawn(["bun", MAIN, "--mode", "auto", "--no-stream", "--no-confine", "--cwd", d], {
    env: { ...process.env, SYOK_EFFORT: "", SYOK_BASE_URL: srv.base, SYOK_API_KEY: "syk_test", SYOK_ENTRY: "", HOME: home, USERPROFILE: home },
    terminal: { cols: 200, rows: 50, data: (_t: any, b: Uint8Array) => { out += dec.decode(b, { stream: true }); } },
  });
  const until = async (re: RegExp, from = 0) => { for (let i = 0; i < 300; i++) { if (re.test(out.slice(from))) return; await new Promise((r) => setTimeout(r, 50)); } throw new Error("never saw " + re + " in: " + out); };
  const send = async (line: string, wait: RegExp) => { const from = out.length; proc.terminal.write(line + "\r"); await until(wait, from); };
  try {
    await until(/Syok Code|>/);
    await send("/effort", /not set/);
    await send("/effort turbo", /Unknown effort "turbo"/);
    await send("/effort high", /Reasoning effort: high/);
    await send("say done", /1 AI call/);
    await send("/usage", /effort: high/);
    expect(srv.bodies.length).toBeGreaterThan(0);
    for (const b of srv.bodies) expect(b.reasoning_effort).toBe("high");
    proc.terminal.write("/exit\r");
  } finally { try { proc.kill(9); } catch {} srv.stop(); }
}, 60000);

test("direct Anthropic path on the wire: thinking budget, max_tokens above it, no temperature; and thinking blocks in the answer are ignored", async () => {
  const seen: any[] = [];
  const s = Bun.serve({ port: 0, hostname: "127.0.0.1", fetch: async (req) => {
    seen.push({ path: new URL(req.url).pathname, body: await req.json() });
    return Response.json({ id: "m1", type: "message", role: "assistant", model: "claude-sonnet-5", content: [{ type: "thinking", thinking: "secret thoughts", signature: "x" }, { type: "text", text: "the answer" }], usage: { input_tokens: 1, output_tokens: 1 } });
  } });
  const f = ((u: any, o: any) => fetch(String(u).replace(/^https:\/\/api\.anthropic\.com/, `http://127.0.0.1:${s.port}`), o)) as typeof fetch;
  const old = { e: process.env.SYOK_EFFORT, c: process.env.SYOK_ANTHROPIC_COMPAT };
  try {
    delete process.env.SYOK_ANTHROPIC_COMPAT;
    process.env.SYOK_EFFORT = "high";
    const out = await askModel("https://api.anthropic.com", "sk-ant-test", "claude-sonnet-5", "hi", f);
    expect(out).toBe("the answer");
    expect(seen[0].path).toBe("/v1/messages");
    expect(seen[0].body.thinking).toEqual({ type: "enabled", budget_tokens: 16384 });
    expect(seen[0].body.max_tokens).toBeGreaterThan(16384);
    expect("temperature" in seen[0].body).toBe(false); expect("reasoning_effort" in seen[0].body).toBe(false);
    delete process.env.SYOK_EFFORT;
    await askModel("https://api.anthropic.com", "sk-ant-test", "claude-sonnet-5", "hi", f);
    expect("thinking" in seen[1].body).toBe(false);
  } finally { if (old.e === undefined) delete process.env.SYOK_EFFORT; else process.env.SYOK_EFFORT = old.e; if (old.c !== undefined) process.env.SYOK_ANTHROPIC_COMPAT = old.c; s.stop(true); }
});
