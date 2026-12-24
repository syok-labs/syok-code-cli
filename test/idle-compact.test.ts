// Idle compaction: a long chat is summarized shortly before the provider's prompt cache expires.
import { test, expect, describe } from "bun:test";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { idleCompactAt, idleCompactOn, idleMinChars, idleCompactor, IDLE_MIN_CHARS } from "../src/idle-compact.ts";
import { pickProfile, DEFAULT, type Profile } from "../src/profiles.ts";
import { summarizeHistory, summaryIndex } from "../src/compactor.ts";
import { runAgent, size, type Msg } from "../src/agent.ts";
import { makeCtx } from "../src/tools.ts";
import { saveSession, loadSession } from "../src/session.ts";
import { tmpProject, fakeAI, call } from "./helpers.ts";

const base = { lastRequestAt: 1_000_000, ttlSec: 300, chars: 500_000, minChars: 400_000, pending: false, done: false, now: 1_000_000 };

describe("when idle compaction starts", () => {
  test("cache lifetime minus the lead time, when the chat is big enough", () => {
    expect(idleCompactAt(base)).toBe(1_000_000 + 180_000);
    expect(idleCompactAt({ ...base, leadSec: 60 })).toBe(1_000_000 + 240_000);
    expect(idleCompactAt({ ...base, now: 1_000_000 + 250_000 })).toBe(1_000_000 + 180_000); // late but the cache is still warm: at once
  });
  test("never below the floor", () => {
    expect(idleCompactAt({ ...base, chars: 399_999 })).toBeNull();
    expect(idleCompactAt({ ...base, chars: 400_000 })).not.toBeNull();
  });
  test("never when work is pending, already done, or nothing was asked yet", () => {
    expect(idleCompactAt({ ...base, pending: true })).toBeNull();
    expect(idleCompactAt({ ...base, done: true })).toBeNull();
    expect(idleCompactAt({ ...base, lastRequestAt: undefined })).toBeNull();
  });
  test("never once the cache has expired, or when the lifetime does not leave room for the lead", () => {
    expect(idleCompactAt({ ...base, now: 1_000_000 + 300_000 })).toBeNull();
    expect(idleCompactAt({ ...base, ttlSec: 120 })).toBeNull();
    expect(idleCompactAt({ ...base, ttlSec: NaN })).toBeNull();
  });
  test("the floor is 400,000 characters, or the profile's own compaction size when that is larger", () => {
    expect(IDLE_MIN_CHARS).toBe(400_000);
    expect(idleMinChars(DEFAULT)).toBe(400_000);
    expect(idleMinChars(pickProfile("llama-3-8b"))).toBe(400_000);
    expect(idleMinChars({ ...DEFAULT, compactAtChars: 900_000 })).toBe(900_000);
  });
  test("cache lifetime per model family", () => {
    for (const m of ["syok-coder", "claude-sonnet-4", "gpt-4.1", "gpt-5", "gpt-oss-120b", "deepseek-chat", "syok-glm", "@cf/zai-org/glm-5.3"]) expect([m, pickProfile(m).cacheTtlSec]).toEqual([m, 300]);
    for (const m of ["gpt-5.6", "openai/gpt-5.6-mini", "gpt-6"]) expect([m, pickProfile(m).cacheTtlSec]).toEqual([m, 1800]);
    expect(pickProfile("gpt-6", "x", { x: { maxSteps: 3 } }).cacheTtlSec).toBe(1800);
    expect(pickProfile("gpt-6", "x", { x: { cacheTtlSec: 121 } }).cacheTtlSec).toBe(121);
  });
  test("off unless switched on", () => {
    expect(idleCompactOn({}, {}, {})).toBe(false);
    expect(idleCompactOn({}, {}, { SYOK_IDLE_COMPACT: "" })).toBe(false);
  });
  test("switched on by either settings file or the environment variable", () => {
    expect(idleCompactOn({ idle_compact: true }, {}, {})).toBe(true);
    expect(idleCompactOn({}, { idle_compact: true }, {})).toBe(true);
    expect(idleCompactOn({}, { defaults: { idle_compact: true } }, {})).toBe(true);
    for (const v of ["1", "true", "on", "yes"]) expect(idleCompactOn({}, {}, { SYOK_IDLE_COMPACT: v })).toBe(true);
  });
  test("a false setting beats a true one, the environment variable 0 beats both, and never in GitHub Actions", () => {
    expect(idleCompactOn({ idle_compact: false }, { idle_compact: true }, {})).toBe(false);
    expect(idleCompactOn({ idle_compact: true }, { idle_compact: false }, {})).toBe(false);
    expect(idleCompactOn({ idle_compact: true }, { defaults: { idle_compact: false } }, {})).toBe(false);
    for (const v of ["0", "false", "off", "no"]) expect(idleCompactOn({ idle_compact: true }, { idle_compact: true }, { SYOK_IDLE_COMPACT: v })).toBe(false);
    expect(idleCompactOn({ idle_compact: true }, {}, { SYOK_IDLE_COMPACT: "1", GITHUB_ACTIONS: "true" })).toBe(false);
  });
});

/** A long chat: a system message and 8 question/answer pairs. */
const longChat = (chars = 30_000): Msg[] => [{ role: "system", content: "s" }, ...Array.from({ length: 8 }, (_, i) => [{ role: "user", content: "q" + i + " " + "x".repeat(chars) }, { role: "assistant", content: "a" + i + " " + "y".repeat(chars) }]).flat()];
/** The controller on a fake clock. */
function rig(o: { summary?: () => Promise<string> } = {}) {
  let now = 0, nextId = 1; const timers = new Map<number, { at: number; fn: () => void }>();
  const s = { history: longChat(), request: { at: 0, ttlSec: 300 } as { at: number; ttlSec: number } | undefined, pending: false, calls: 0, applied: 0, debug: [] as string[] };
  const idle = idleCompactor({
    minChars: 400_000, request: () => s.request, messages: () => s.history, chars: () => size(s.history), pending: () => s.pending,
    summarize: (m) => { s.calls++; return summarizeHistory(m, o.summary || (async () => "SUM"), { task: "q7" }); },
    apply: (m) => { s.applied++; s.history = m; }, debug: (t) => s.debug.push(t),
    now: () => now, setTimer: (fn, ms) => { const id = nextId++; timers.set(id, { at: now + ms, fn }); return id; }, clearTimer: (id) => { timers.delete(id as number); },
  });
  const advance = async (ms: number) => {
    const end = now + ms;
    for (;;) { const due = [...timers].filter(([, t]) => t.at <= end).sort((a, b) => a[1].at - b[1].at)[0]; if (!due) break; timers.delete(due[0]); now = due[1].at; due[1].fn(); await Bun.sleep(0); }
    now = end; await Bun.sleep(0);
  };
  return { s, idle, advance, at: () => now };
}

describe("the idle timer", () => {
  test("fires once, at cache lifetime minus the lead", async () => {
    const r = rig(); r.idle.arm();
    await r.advance(179_999); expect(r.s.calls).toBe(0);
    await r.advance(1); expect([r.s.calls, r.s.applied]).toEqual([1, 1]);
    expect(summaryIndex(r.s.history)).toBe(1);
  });
  test("not twice in one idle period; a new model request starts a new one", async () => {
    const r = rig(); r.idle.arm(); await r.advance(180_000);
    r.s.history = longChat(); r.idle.arm(); await r.advance(1000); expect(r.s.calls).toBe(1);
    r.s.request = { at: r.at(), ttlSec: 300 }; r.idle.arm(); await r.advance(180_000); expect(r.s.calls).toBe(2);
  });
  test("cancelled by a new message or by typing", async () => {
    const r = rig(); r.idle.arm(); await r.advance(100_000); r.idle.cancel(); await r.advance(500_000);
    expect(r.s.calls).toBe(0);
  });
  test("cancelled while the summary call runs: the answer is thrown away", async () => {
    let done!: (s: string) => void; const r = rig({ summary: () => new Promise((ok) => (done = ok)) });
    const before = r.s.history; r.idle.arm(); await r.advance(180_000); expect(r.s.calls).toBe(1);
    r.idle.cancel(); done("SUM"); await r.advance(1);
    expect(r.s.history).toBe(before); expect(r.s.applied).toBe(0);
  });
  test("work pending when the time comes, or the computer slept past the expiry: nothing happens", async () => {
    const r = rig(); r.idle.arm(); r.s.pending = true; await r.advance(180_000); expect(r.s.calls).toBe(0);
    let late!: () => void; let now = 0, calls = 0;
    const idle = idleCompactor({ minChars: 1, request: () => ({ at: 0, ttlSec: 300 }), messages: () => longChat(10), chars: () => 10, pending: () => false, summarize: async (m) => { calls++; return { messages: m, removed: 0 }; }, apply: () => {}, now: () => now, setTimer: (fn) => (late = fn), clearTimer: () => {} });
    idle.arm(); now = 3_600_000; late(); expect(calls).toBe(0);
  });
  test("a failed or empty summary leaves the messages untouched and says nothing", async () => {
    for (const summary of [async () => { throw new Error("boom"); }, async () => "  "]) {
      const r = rig({ summary }); const before = r.s.history, copy = JSON.stringify(before);
      r.idle.arm(); await r.advance(180_000);
      expect(r.s.calls).toBe(1); expect(r.s.applied).toBe(0); expect(r.s.history).toBe(before); expect(JSON.stringify(before)).toBe(copy);
    }
  });
  test("a short chat (12 messages or fewer) is left alone, as in the loop", async () => {
    const r = rig(); r.s.history = longChat(60_000).slice(0, 12); r.idle.arm(); await r.advance(180_000); expect(r.s.calls).toBe(0);
  });
});

describe("the agent loop", () => {
  test("notes the chat's last request (not a helper's), and counts an idle summary in the next run's statistics", async () => {
    const d = tmpProject({ "a.txt": "a" }); const ctx = makeCtx(d, "auto", async () => false, {}, DEFAULT);
    ctx.idleCompactions = 1;
    const { f } = fakeAI([call("delegate", { task: "look around" }), { role: "assistant", content: "helper says hi" }, { role: "assistant", content: "done" }]);
    const t0 = Date.now();
    const r = await runAgent({ root: d, task: "go", base: "http://x", key: "k", ctx, fetchImpl: f });
    expect(ctx.chatRequest!.at).toBeGreaterThanOrEqual(t0);
    expect(ctx.chatRequest!.model).toBe("syok-coder");
    expect(ctx.chatRequest!.task).toContain("Task:\ngo");
    expect(r.stats!.compactions).toBe(1);
    expect(ctx.idleCompactions).toBe(0);
  });
});

// The real program in a real terminal, against a local pretend AI service.
const MAIN = join(import.meta.dir, "..", "src", "main.ts");
type Opts = { /** your own config; the feature is switched on unless a test says otherwise */ config?: object; /** the project's .syok/settings.json */ project?: object; env?: Record<string, string>; summary?: () => Response | Promise<Response>; args?: string[] };
const answer = (content: string) => Response.json({ choices: [{ message: { role: "assistant", content } }], usage: { total_tokens: 10 } });
function world(o: Opts) {
  const root = tmpProject({ "profiles.json": JSON.stringify({ idle: { compactAtChars: 400_000, cacheTtlSec: 121 } }) });
  const home = tmpProject({ ".syok/config.json": JSON.stringify(o.config || { idle_compact: true }) });
  if (o.project) { mkdirSync(join(root, ".syok"), { recursive: true }); writeFileSync(join(root, ".syok", "settings.json"), JSON.stringify(o.project)); }
  saveSession(root, { id: "s1", model: "syok-coder", mode: "ask", messages: longChat() });
  const summaries: any[] = [];
  const server = Bun.serve({ port: 0, fetch: async (req) => {
    const body: any = await req.json().catch(() => ({}));
    if (String(body.messages?.[0]?.content).startsWith("Summarize this coding-assistant conversation")) { summaries.push(body); return o.summary ? o.summary() : answer("SUM"); }
    return answer("hello there");
  } });
  const env = { ...process.env, HOME: home, USERPROFILE: home, SYOK_BASE_URL: `http://localhost:${server.port}`, SYOK_API_KEY: "syk_test", GITHUB_ACTIONS: "", SYOK_IDLE_COMPACT: "", NO_PROXY: "localhost,127.0.0.1", no_proxy: "localhost,127.0.0.1", ...o.env };
  const argv = [process.execPath, MAIN, "--cwd", root, "--continue", "--profile", "idle", "--no-stream", "--no-confine", ...(o.args || [])];
  return { root, env, argv, server, summaries, saved: () => loadSession(root, "s1")!.messages };
}
const until = async (f: () => boolean, ms = 15_000) => { const end = Date.now() + ms; while (!f()) { if (Date.now() > end) throw new Error("timed out"); await Bun.sleep(30); } };
async function chat(o: Opts, during: (h: { w: ReturnType<typeof world>; type: (s: string) => void; screen: () => string }) => Promise<void>) {
  const w = world(o); let out = "";
  const p = (Bun as any).spawn(w.argv, { env: w.env, terminal: { cols: 200, rows: 50, data: (_t: any, d: Uint8Array) => { out += new TextDecoder().decode(d); } } });
  try {
    await until(() => out.includes("> "));
    p.terminal.write("say hello\r");
    await until(() => /hello there[\s\S]*\n> /.test(out));
    await during({ w, type: (s) => p.terminal.write(s), screen: () => out });
  } finally { p.kill(9); w.server.stop(true); }
}
const NOTE = "(idle: the earlier conversation was summarized)";

describe.skipIf(process.platform === "win32")("in the interactive chat", () => {
  test("summarizes once, and the saved chat has the same shape as after a normal summary", async () => {
    await chat({}, async ({ w, screen }) => {
      await until(() => screen().includes(NOTE));
      await Bun.sleep(1500);
      expect(w.summaries.length).toBe(1);
      const full: Msg[] = [...longChat(), { role: "user", content: "say hello" }, { role: "assistant", content: "hello there" }];
      const normal = await summarizeHistory(full, async () => "SUM", { task: "say hello" });
      expect(w.saved()).toEqual(normal.messages);
      expect(summaryIndex(w.saved())).toBe(1);
    });
  }, 30_000);
  test("typing while the summary is being written cancels it", async () => {
    await chat({ summary: async () => { await Bun.sleep(1500); return answer("SUM"); } }, async ({ w, type, screen }) => {
      await until(() => w.summaries.length === 1);
      type("x"); await Bun.sleep(2500);
      expect(screen()).not.toContain(NOTE); expect(summaryIndex(w.saved())).toBe(-1);
    });
  }, 30_000);
  test("a failed summary call is silent and leaves the chat as it was", async () => {
    await chat({ summary: () => new Response("no", { status: 400 }) }, async ({ w, screen }) => {
      await until(() => w.summaries.length === 1); await Bun.sleep(800);
      expect(screen()).not.toContain("idle:"); expect(screen()).not.toContain("rror"); expect(summaryIndex(w.saved())).toBe(-1);
    });
  }, 30_000);
  for (const [name, o] of [["the project's settings", { config: {}, project: { idle_compact: true } }], ["the environment variable", { config: {}, env: { SYOK_IDLE_COMPACT: "1" } }]] as Array<[string, Opts]>)
    test("switched on by " + name, async () => {
      await chat(o, async ({ w }) => { await until(() => w.summaries.length === 1); });
    }, 30_000);
  // Each case below has the feature switched on somewhere, so it fails if the "off" is ignored.
  for (const [name, o] of [["with default settings", { config: {} }], ["when your config says false and the project says true", { config: { idle_compact: false }, project: { idle_compact: true } }], ["when the project says false and your config says true", { project: { idle_compact: false } }], ["when the environment variable is 0 and the setting is true", { env: { SYOK_IDLE_COMPACT: "0" } }]] as Array<[string, Opts]>)
    test("does not arm " + name, async () => {
      await chat(o, async ({ w, screen }) => { await Bun.sleep(2500); expect(w.summaries.length).toBe(0); expect(screen()).not.toContain("idle:"); });
    }, 30_000);
  test("a one-off -p run never arms it", async () => {
    const w = world({ args: ["-p", "say hello"] });
    try {
      const p = Bun.spawn(w.argv, { env: w.env, stdin: "ignore", stdout: "pipe", stderr: "pipe" });
      expect(await p.exited).toBe(0);
      expect(w.summaries.length).toBe(0); expect(readFileSync(join(w.root, ".syok", "sessions", "s1.json"), "utf8")).not.toContain("[Summary of");
    } finally { w.server.stop(true); }
  }, 30_000);
});
