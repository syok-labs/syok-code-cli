// "syok computer", second version of the exchange with Syok: take, claim after your yes, run, done. A stand-in plays Syok.
import { test, expect } from "bun:test";
import { tmpDir, tmpProject } from "./helpers.ts";
import { connect, serve, EXPIRY_MS, type ServeOpts } from "../src/computer.ts";
import { readConfig, writeConfig } from "../src/setup.ts";

const KEY = "sdk_" + "ab12".repeat(16);
const BASE = "https://me.example.workers.dev/v1";
const DEV = "https://me.example.workers.dev/v1/bot/pc/pc0123456789";
const TAKE = DEV + "/take";
const NOW = 1_800_000_000_000;

let n = 0;
const c = (cmd: string, o: Record<string, unknown> = {}) => ({ id: (++n).toString(16).padStart(32, "0"), cmd, at: NOW - 1000, exp: NOW + 500_000, ...o });
const home = () => { const h = tmpDir(); writeConfig(h, { base: BASE, key: "syk_x", computer: { address: TAKE, key: KEY } }); return h; };
const dated = (body: unknown, status = 200) => Response.json(body, { status, headers: { date: new Date(NOW).toUTCString() } });
const takes = (commands: unknown[], o: Record<string, unknown> = {}) => dated({ ok: true, v: 2, next: 10, name: "My laptop", commands, ...o });

interface Call { step: string; url: string; body: any; headers: any; redirect: string }
type Opts = Partial<ServeOpts> & { ac?: AbortController; answer?: string; claim?: (body: any) => Response; done?: (body: any) => Response; events?: string[]; code?: number; timedOut?: boolean; output?: string; cut?: boolean };
async function run(script: (Response | unknown[])[], o: Opts = {}) {
  const ac = o.ac ?? new AbortController(); let i = 0; // one controller, so a run always ends when the script does
  const calls: Call[] = [], said: string[] = [], asked: string[] = [], ran: string[] = [], waits: number[] = [], events = o.events ?? [];
  const f = (async (url: any, init: any) => {
    const step = String(url).split("/").pop()!, body = init.body ? JSON.parse(init.body) : undefined;
    calls.push({ step, url: String(url), body, headers: init.headers, redirect: init.redirect }); events.push(step);
    if (step === "claim") return o.claim?.(body) ?? dated({ ok: true, v: 2, run: true });
    if (step === "done") return o.done?.(body) ?? dated({ ok: true, v: 2 });
    const next = script[i++];
    if (next === undefined) { ac.abort(); return takes([]); }
    return next instanceof Response ? next : takes(next);
  }) as unknown as typeof fetch;
  const h = o.home ?? home();
  const r = await serve({ home: h, root: tmpDir(), base: BASE, settings: {}, fetchImpl: f, signal: ac.signal, now: () => NOW,
    sleep: async (ms) => { waits.push(ms); },
    say: (t) => { said.push(t); events.push("say:" + t); },
    ask: async (q) => { asked.push(q); events.push("ask"); return o.answer ?? "y"; },
    run: async (cmd) => { ran.push(cmd); events.push("run"); return { code: o.code ?? 0, output: o.output ?? "done", cut: o.cut ?? false, timedOut: o.timedOut ?? false }; }, ...o });
  const of = (step: string) => calls.filter((x) => x.step === step);
  return { ...r, said: said.join("\n"), asked, ran, calls, waits, events, home: h, claims: of("claim"), dones: of("done").map((x) => x.body) };
}

test("take, ask, claim, run, done: in that order, with the version header and the key only in the header", async () => {
  const item = c("ls -la");
  const r = await run([[item]]);
  expect(r.events.filter((e) => ["take", "ask", "claim", "run", "done"].includes(e)).slice(0, 5)).toEqual(["take", "ask", "claim", "run", "done"]);
  for (const x of r.calls) {
    expect(x.headers["x-syok-pc"]).toBe("2"); expect(x.headers.authorization).toBe("Bearer " + KEY); expect(x.redirect).toBe("manual");
    expect(x.url.startsWith(DEV + "/")).toBe(true); expect(JSON.stringify(x.body)).not.toContain(KEY);
  }
  expect(r.claims[0]!.body).toEqual({ id: item.id });
  expect(r.dones).toEqual([{ id: item.id, outcome: "finished", exit: 0, output: "done" }]);
  expect(r.said).not.toContain(KEY);
});

test("you are told before the first command that the output goes to your Bot and its AI model", async () => {
  const r = await run([[c("ls")]]);
  const told = r.events.findIndex((e) => e.startsWith("say:") && /sent back to your Syok Bot and its AI model/.test(e));
  expect(told).toBeGreaterThanOrEqual(0);
  expect(told).toBeLessThan(r.events.indexOf("ask"));
});

test("nothing runs without v:2", async () => {
  for (const body of [{ ok: true, commands: [c("ls")] }, { ok: true, v: 1, commands: [c("ls")] }, { ok: true, v: "2", commands: [c("ls")] }, { v: 2, commands: [c("ls")] }]) {
    const r = await run([dated(body)]);
    expect(r.ran).toEqual([]); expect(r.asked).toEqual([]); expect(r.claims).toEqual([]);
  }
});

test("nothing runs after a refused claim, and the claim is only made after your yes", async () => {
  for (const reason of ["expired", "cancelled", "gone"]) {
    const r = await run([[c("ls")]], { claim: () => dated({ ok: true, v: 2, run: false, reason }) });
    expect(r.asked.length).toBe(1); expect(r.ran).toEqual([]); expect(r.dones).toEqual([]); expect(r.said).toContain("Not run");
  }
  for (const bad of [() => dated({ ok: true, run: true }), () => dated({ ok: true, v: 2, run: "true" }), () => dated({ ok: false, v: 2, run: true }), () => new Response("x", { status: 500 }), () => new Response("", { status: 302 })]) {
    const r = await run([[c("ls")]], { claim: bad });
    expect(r.ran).toEqual([]);
  }
  const no = await run([[c("ls")]], { answer: "n" });
  expect(no.claims).toEqual([]);
});

test("a claim that Syok is too busy for is tried again; a refused key stops", async () => {
  let tries = 0;
  const busy = await run([[c("ls")]], { claim: () => (++tries < 3 ? dated({ ok: false, error: "busy" }, 503) : dated({ ok: true, v: 2, run: true })) });
  expect(busy.ran).toEqual(["ls"]); expect(busy.claims.length).toBe(3);
  const key = await run([[c("ls")], [c("pwd")]], { claim: () => dated({ ok: false, error: "key_not_accepted" }, 401) });
  expect(key.ran).toEqual([]); expect(key.ok).toBe(false); expect(key.said).toMatch(/did not accept this computer's key/);
  expect(key.calls.filter((x) => x.step === "take").length).toBe(1);
});

test("the outcome tells what happened: no, blocked here, timed out, exit code", async () => {
  const no = c("ls"), sudo = c("sudo ls"), hidden = c("ls\u200b"), old = c("echo old", { at: NOW - EXPIRY_MS - 1 }), gone = c("echo gone", { exp: NOW - 1 });
  expect((await run([[no]], { answer: "n" })).dones).toEqual([{ id: no.id, outcome: "declined" }]);
  for (const item of [sudo, hidden, old, gone]) {
    const r = await run([[item]]);
    expect(r.dones).toEqual([{ id: item.id, outcome: "refused" }]); expect(r.ran).toEqual([]); expect(r.claims).toEqual([]); expect(r.asked).toEqual([]);
  }
  expect((await run([[c("sleep 9")]], { timedOut: true, code: 137, output: "half" })).dones[0]).toMatchObject({ outcome: "timed_out", output: "half" });
  expect((await run([[c("false")]], { code: 1, output: "" })).dones[0]).toMatchObject({ outcome: "finished", exit: 1, output: "" });
});

test("the output sent is what the screen showed, at most 20,000 characters with a note", async () => {
  for (const [output, cut] of [["a".repeat(20_000), true], ["b".repeat(50_000), false]] as const) {
    const r = await run([[c("yes")]], { output, cut });
    const sent: string = r.dones[0].output;
    expect(sent.length).toBeLessThanOrEqual(20_000); expect(sent).toMatch(/cut: only the first part/);
    expect(r.said).toContain(sent);
  }
});

test("at most one command for each take; a command with a bad id is left alone", async () => {
  const two = await run([[c("echo a"), c("echo b")]]);
  expect(two.ran).toEqual(["echo a"]);
  const bad = await run([[c("echo x", { id: "../claim" })]]);
  expect(bad.ran).toEqual([]); expect(bad.claims).toEqual([]); expect(bad.dones).toEqual([]);
});

test("a failed done is sent again a few times and the command never runs again", async () => {
  const item = c("echo once");
  let tries = 0;
  const late = await run([[item]], { done: () => (++tries < 3 ? dated({ ok: false, error: "busy" }, 503) : dated({ ok: true, v: 2 })) });
  expect(late.ran).toEqual(["echo once"]); expect(late.dones.length).toBe(3); expect(late.dones[2]).toEqual(late.dones[0]);
});

test("a done that always fails stops after a few tries; the same command handed out again is not run", async () => {
  const item = c("echo once");
  const a = await run([[item], [item]], { done: () => new Response("", { status: 500 }) });
  expect(a.ran).toEqual(["echo once"]); expect(a.dones.length).toBeGreaterThan(1); expect(a.dones.length).toBeLessThanOrEqual(5);
  expect(a.said).toContain("could not be sent");
  const b = await run([[item]], { home: a.home });
  expect(b.ran).toEqual([]); expect(b.asked).toEqual([]);
  const twice = await run([[c("ls")]], { done: () => dated({ ok: false, error: "already_done" }, 409) });
  expect(twice.dones.length).toBe(1);
});

test("Syok says when to ask next", async () => {
  const r = await run([takes([], { next: 2 }), takes([], { next: 60 }), takes([], { next: "soon" }), takes([], { next: 0 })]);
  expect(r.waits).toEqual([2000, 60_000, 10_000, 1000]);
});

test("401 means the key is not accepted; 503 means try again later", async () => {
  const no = await run([dated({ ok: false, error: "key_not_accepted" }, 401), [c("ls")]]);
  expect(no.ok).toBe(false); expect(no.ran).toEqual([]); expect(no.said).toMatch(/did not accept this computer's key/);
  const busy = await run([dated({ ok: false, error: "busy" }, 503), [c("ls")]]);
  expect(busy.ran).toEqual(["ls"]); expect(busy.said).toContain("busy");
});

test("Ctrl+C while asked: not claimed, not run, and Syok is told no", async () => {
  const ac = new AbortController(), item = c("echo a");
  const r = await run([[item]], { ac, ask: async () => { ac.abort(); return "y"; } });
  expect(r.ran).toEqual([]); expect(r.claims).toEqual([]); expect(r.dones).toEqual([{ id: item.id, outcome: "declined" }]);
  expect(r.said).toContain("1 command was not run");
});

test("Ctrl+C while running: Syok is told it was stopped, once", async () => {
  const ac = new AbortController();
  const r = await run([[c("sleep 30")]], { ac, run: async () => { ac.abort(); return { code: null, output: "part", cut: false, timedOut: false }; } });
  expect(r.dones).toEqual([{ id: r.dones[0].id, outcome: "stopped", output: "part" }]);
});

test("connect accepts the version 2 answer to a call without the key, and says busy when it is", async () => {
  const h = tmpDir(); writeConfig(h, { base: BASE, key: "syk_x" });
  const go = (res: Response) => connect({ home: h, address: TAKE, base: BASE, say: () => {}, askSecret: async () => KEY, fetchImpl: (async () => res) as any });
  expect(await go(new Response("{}", { status: 401 }))).toBe(false);
  expect(await go(dated({ ok: false, error: "busy" }, 503))).toBe(false);
  expect(readConfig(h).computer).toBeUndefined();
  expect(await go(dated({ ok: false, error: "key_not_accepted" }, 401))).toBe(true);
  expect(readConfig(h).computer).toEqual({ address: TAKE, key: KEY });
});

test(".syokignore still blocks, and Syok is told it was refused", async () => {
  const root = tmpProject({ ".syokignore": "secret.txt\n", "secret.txt": "s" });
  const r = await run([[c("cat secret.txt")]], { root });
  expect(r.ran).toEqual([]); expect(r.dones[0]).toMatchObject({ outcome: "refused" });
});
