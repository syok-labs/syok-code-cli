import { describe, expect, test, beforeEach, afterEach } from "bun:test";
import {
  verifySlackSignature, verifyHookSignature, timingSafeEqual, parseSlashCommand, parseEvent, parseTask, isAllowed, buildIssue, dedupeKey,
} from "../cloudflare/hub/src/core.ts";
import hub from "../cloudflare/hub/src/index.ts";

const enc = new TextEncoder();
async function hmacHex(secret: string, msg: string): Promise<string> {
  const k = await crypto.subtle.importKey("raw", enc.encode(secret), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  const s = new Uint8Array(await crypto.subtle.sign("HMAC", k, enc.encode(msg)));
  return [...s].map((b) => b.toString(16).padStart(2, "0")).join("");
}
const NOW = 1_800_000_000;
const slackSig = async (secret: string, ts: string | number, body: string) => "v0=" + (await hmacHex(secret, `v0:${ts}:${body}`));

describe("verifySlackSignature", () => {
  const secret = "s3cret", body = "token=x&text=hi";
  test("good signature passes", async () => {
    expect(await verifySlackSignature({ signingSecret: secret, timestamp: String(NOW), signature: await slackSig(secret, NOW, body), body, now: NOW })).toBe(true);
  });
  test("wrong secret fails", async () => {
    expect(await verifySlackSignature({ signingSecret: secret, timestamp: String(NOW), signature: await slackSig("other", NOW, body), body, now: NOW })).toBe(false);
  });
  test("tampered body fails", async () => {
    expect(await verifySlackSignature({ signingSecret: secret, timestamp: String(NOW), signature: await slackSig(secret, NOW, body), body: body + "x", now: NOW })).toBe(false);
  });
  test("old timestamp fails", async () => {
    const t = NOW - 301;
    expect(await verifySlackSignature({ signingSecret: secret, timestamp: String(t), signature: await slackSig(secret, t, body), body, now: NOW })).toBe(false);
  });
  test("future timestamp fails", async () => {
    const t = NOW + 301;
    expect(await verifySlackSignature({ signingSecret: secret, timestamp: String(t), signature: await slackSig(secret, t, body), body, now: NOW })).toBe(false);
  });
  test("edge of window (300 s) passes", async () => {
    const t = NOW - 300;
    expect(await verifySlackSignature({ signingSecret: secret, timestamp: String(t), signature: await slackSig(secret, t, body), body, now: NOW })).toBe(true);
  });
  test("missing headers fail without throwing", async () => {
    expect(await verifySlackSignature({ signingSecret: secret, timestamp: null, signature: null, body, now: NOW })).toBe(false);
    expect(await verifySlackSignature({ signingSecret: secret, timestamp: String(NOW), signature: null, body, now: NOW })).toBe(false);
    expect(await verifySlackSignature({ signingSecret: secret, timestamp: null, signature: "v0=ab", body, now: NOW })).toBe(false);
  });
  test("non-integer timestamp fails", async () => {
    for (const t of ["abc", "1.5", "1e9", "", " 1800000000", "0x10"]) {
      expect(await verifySlackSignature({ signingSecret: secret, timestamp: t, signature: await slackSig(secret, t, body), body, now: NOW })).toBe(false);
    }
  });
  test("empty or missing secret fails even with a matching signature", async () => {
    expect(await verifySlackSignature({ signingSecret: "", timestamp: String(NOW), signature: "v0=" + "0".repeat(64), body, now: NOW })).toBe(false);
    expect(await verifySlackSignature({ signingSecret: undefined as any, timestamp: String(NOW), signature: "v0=00", body, now: NOW })).toBe(false);
  });
  test("garbage signature formats fail", async () => {
    const hex = (await slackSig(secret, NOW, body)).slice(3);
    for (const sig of ["", "v0=", "v1=" + hex, hex, "v0=" + hex.toUpperCase().slice(0, 10), "v0=zz"]) {
      expect(await verifySlackSignature({ signingSecret: secret, timestamp: String(NOW), signature: sig, body, now: NOW })).toBe(false);
    }
  });
});

describe("verifyHookSignature", () => {
  const secret = "hook-secret", body = '{"task":"x"}';
  const sig = async (s: string, ts: string | number, b: string) => "sha256=" + (await hmacHex(s, `${ts}.${b}`));
  test("good passes", async () => {
    expect(await verifyHookSignature({ secret, timestamp: String(NOW), signature: await sig(secret, NOW, body), body, now: NOW })).toBe(true);
  });
  test("wrong secret, tampered body, old, future, missing, non-integer, empty secret all fail", async () => {
    const ok = await sig(secret, NOW, body);
    expect(await verifyHookSignature({ secret, timestamp: String(NOW), signature: await sig("no", NOW, body), body, now: NOW })).toBe(false);
    expect(await verifyHookSignature({ secret, timestamp: String(NOW), signature: ok, body: body + " ", now: NOW })).toBe(false);
    expect(await verifyHookSignature({ secret, timestamp: String(NOW - 301), signature: await sig(secret, NOW - 301, body), body, now: NOW })).toBe(false);
    expect(await verifyHookSignature({ secret, timestamp: String(NOW + 301), signature: await sig(secret, NOW + 301, body), body, now: NOW })).toBe(false);
    expect(await verifyHookSignature({ secret, timestamp: null, signature: ok, body, now: NOW })).toBe(false);
    expect(await verifyHookSignature({ secret, timestamp: String(NOW), signature: null, body, now: NOW })).toBe(false);
    expect(await verifyHookSignature({ secret, timestamp: "12.5", signature: ok, body, now: NOW })).toBe(false);
    expect(await verifyHookSignature({ secret: "", timestamp: String(NOW), signature: "sha256=" + "0".repeat(64), body, now: NOW })).toBe(false);
    expect(await verifyHookSignature({ secret, timestamp: String(NOW), signature: ok.replace("sha256=", ""), body, now: NOW })).toBe(false);
  });
});

describe("timingSafeEqual", () => {
  test("equal and unequal strings", () => {
    expect(timingSafeEqual("abc", "abc")).toBe(true);
    expect(timingSafeEqual("abc", "abd")).toBe(false);
    expect(timingSafeEqual("abc", "abcd")).toBe(false);
    expect(timingSafeEqual("", "")).toBe(true);
    expect(timingSafeEqual("", "a")).toBe(false);
  });
});

describe("isAllowed (default deny)", () => {
  const who = { userId: "U1", channelId: "C1", teamId: "T1" };
  test("empty or missing list denies everyone", () => {
    expect(isAllowed(who, {})).toBe(false);
    expect(isAllowed(who, { ALLOWED_SLACK_USERS: "" })).toBe(false);
    expect(isAllowed(who, { ALLOWED_SLACK_USERS: " , ," })).toBe(false);
    expect(isAllowed(who, { ALLOWED_SLACK_USERS: undefined, ALLOWED_CHANNELS: "C1" })).toBe(false);
  });
  test("listed user allowed, unlisted denied, spaces tolerated", () => {
    expect(isAllowed(who, { ALLOWED_SLACK_USERS: "U9, U1" })).toBe(true);
    expect(isAllowed(who, { ALLOWED_SLACK_USERS: "U9,U8" })).toBe(false);
    expect(isAllowed({ ...who, userId: "" }, { ALLOWED_SLACK_USERS: "U1," })).toBe(false);
  });
  test("channel restriction", () => {
    expect(isAllowed(who, { ALLOWED_SLACK_USERS: "U1", ALLOWED_CHANNELS: "C2" })).toBe(false);
    expect(isAllowed(who, { ALLOWED_SLACK_USERS: "U1", ALLOWED_CHANNELS: "C2,C1" })).toBe(true);
  });
  test("team restriction", () => {
    expect(isAllowed(who, { ALLOWED_SLACK_USERS: "U1", SLACK_TEAM_ID: "T2" })).toBe(false);
    expect(isAllowed(who, { ALLOWED_SLACK_USERS: "U1", SLACK_TEAM_ID: "T1" })).toBe(true);
    expect(isAllowed({ ...who, teamId: "" }, { ALLOWED_SLACK_USERS: "U1", SLACK_TEAM_ID: "T1" })).toBe(false);
  });
});

describe("parseTask", () => {
  const repos = ["acme/one", "acme/two"];
  test("default repo is the first", () => {
    expect(parseTask("fix the bug", { repos })).toEqual({ repo: "acme/one", task: "fix the bug" });
  });
  test("first word picks an allowed repo", () => {
    expect(parseTask("acme/two fix the bug", { repos })).toEqual({ repo: "acme/two", task: "fix the bug" });
  });
  test("repo-like first word not allowed is denied", () => {
    expect(parseTask("evil/repo fix it", { repos })).toEqual({ error: "repo-not-allowed" });
  });
  test("a path-like word that is not owner/name is just task text", () => {
    expect(parseTask("src/a/b.ts is broken", { repos })).toEqual({ repo: "acme/one", task: "src/a/b.ts is broken" });
  });
  test("empty", () => {
    expect(parseTask("   ", { repos })).toEqual({ error: "empty" });
    expect(parseTask("<@U123>", { repos })).toEqual({ error: "empty" });
    expect(parseTask("@syok", { repos })).toEqual({ error: "empty" });
    expect(parseTask("acme/one", { repos })).toEqual({ error: "empty" });
  });
  test("no repos configured -> repo-not-allowed", () => {
    expect(parseTask("do it", { repos: [] })).toEqual({ error: "repo-not-allowed" });
  });
  test("mention markup and @syok stripped", () => {
    expect(parseTask("<@U0BOT123> add tests", { repos }).task).toBe("add tests");
    expect(parseTask("<@U0BOT123|syok> @syok add tests", { repos }).task).toBe("add tests");
    expect(parseTask("/syok add tests", { repos }).task).toBe("add tests");
    expect(parseTask("<@U0BOT123> acme/two add tests", { repos })).toEqual({ repo: "acme/two", task: "add tests" });
  });
  test("Slack escapes are undone", () => {
    expect(parseTask("make a &lt;div&gt; &amp; more", { repos }).task).toBe("make a <div> & more");
  });
  test("cap at 4000", () => {
    const r: any = parseTask("a".repeat(5000), { repos });
    expect(r.task.length).toBe(4000);
  });
  test("repo match is exact (case-sensitive list, no partial)", () => {
    expect(parseTask("acme/onex go", { repos })).toEqual({ error: "repo-not-allowed" });
  });
});

describe("buildIssue", () => {
  test("title and body", () => {
    const r = buildIssue({ task: "fix\nthe bug " + "x".repeat(100) });
    expect(r.title.startsWith("Slack: fix the bug ")).toBe(true);
    expect(r.title.includes("\n")).toBe(false);
    expect(r.title.length).toBe("Slack: ".length + 70);
    expect(r.body).toBe("@syok fix\nthe bug " + "x".repeat(100) + "\n\n");
  });
  test("marker with valid ids", () => {
    const r = buildIssue({ task: "t", slack: { channel: "C1", ts: "1700000000.000100", user: "U1" } });
    expect(r.body).toBe(`@syok t\n\n<!-- syok-slack:${JSON.stringify({ c: "C1", t: "1700000000.000100", u: "U1" })} -->`);
  });
  test("empty ts allowed", () => {
    expect(buildIssue({ task: "t", slack: { channel: "C1", user: "U1" } }).body).toContain('"t":""');
  });
  test("malicious values drop the marker", () => {
    for (const slack of [
      { channel: 'C1"}--><script>', ts: "1.2", user: "U1" },
      { channel: "C1", ts: "1.2-->", user: "U1" },
      { channel: "C1", ts: "1.2", user: "U1 <b>" },
      { channel: "c1", ts: "1.2", user: "U1" },
    ]) {
      const r = buildIssue({ task: "t", slack });
      expect(r.body).not.toContain("<script>");
      expect(r.body).not.toContain("syok-slack");
      expect(r.body.startsWith("@syok t")).toBe(true);
    }
  });
});

describe("parseSlashCommand / parseEvent / dedupeKey", () => {
  test("parseSlashCommand", () => {
    const f = "command=%2Fsyok&text=fix+the+bug%21&user_id=U1&channel_id=C1&team_id=T1&response_url=https%3A%2F%2Fhooks.slack.com%2Fx&trigger_id=TR1";
    expect(parseSlashCommand(f)).toEqual({ command: "/syok", text: "fix the bug!", userId: "U1", channelId: "C1", teamId: "T1", responseUrl: "https://hooks.slack.com/x", triggerId: "TR1" });
  });
  test("parseSlashCommand missing fields -> empty strings", () => {
    expect(parseSlashCommand("")).toEqual({ command: "", text: "", userId: "", channelId: "", teamId: "", responseUrl: "", triggerId: "" });
  });
  test("challenge", () => {
    expect(parseEvent({ type: "url_verification", challenge: "abc" })).toEqual({ kind: "challenge", challenge: "abc" });
  });
  const ev = (over: any = {}) => ({ type: "event_callback", team_id: "T1", event_id: "Ev1", event: { type: "app_mention", user: "U1", channel: "C1", text: "<@UB> hi", ts: "1.2", ...over } });
  test("mention", () => {
    expect(parseEvent(ev())).toEqual({ kind: "mention", userId: "U1", channelId: "C1", teamId: "T1", text: "<@UB> hi", ts: "1.2", threadTs: "1.2", eventId: "Ev1" });
  });
  test("mention inside a thread keeps thread_ts", () => {
    expect((parseEvent(ev({ thread_ts: "0.9" })) as any).threadTs).toBe("0.9");
  });
  test("bot message, bot_id, subtype, edited are ignored", () => {
    expect(parseEvent(ev({ bot_id: "B1" }))).toEqual({ kind: "ignore" });
    expect(parseEvent(ev({ subtype: "bot_message" }))).toEqual({ kind: "ignore" });
    expect(parseEvent(ev({ subtype: "message_changed" }))).toEqual({ kind: "ignore" });
    expect(parseEvent(ev({ edited: { user: "U1", ts: "3" } }))).toEqual({ kind: "ignore" });
    expect(parseEvent(ev({ type: "message" }))).toEqual({ kind: "ignore" });
    expect(parseEvent(ev({ user: undefined }))).toEqual({ kind: "ignore" });
  });
  test("junk is ignored", () => {
    expect(parseEvent(null)).toEqual({ kind: "ignore" });
    expect(parseEvent("x")).toEqual({ kind: "ignore" });
    expect(parseEvent({ type: "event_callback" })).toEqual({ kind: "ignore" });
  });
  test("dedupeKey", () => {
    expect(dedupeKey({ eventId: "Ev1" })).toBe("Ev1");
    expect(dedupeKey({ triggerId: "TR1" })).toBe("cmd:TR1");
    expect(dedupeKey({})).toBe(null);
  });
});

// ---------- end to end ----------
const SECRET = "slack-signing", TOKEN = "ghp_SUPERSECRETTOKEN", BOT = "xoxb-BOTSECRET", HOOK = "hook-sec";
interface Call { url: string; method: string; headers: Record<string, string>; body: string }
let calls: Call[], pending: Promise<unknown>[], realFetch: typeof fetch, ghStatus: number;
const ctx = { waitUntil: (p: Promise<unknown>) => { pending.push(p); }, passThroughOnException() {} };
const kv = () => { const m = new Map<string, { v: string; ttl?: number }>(); return { m, get: async (k: string) => m.get(k)?.v ?? null, put: async (k: string, v: string, o?: any) => { m.set(k, { v, ttl: o?.expirationTtl }); } }; };
const baseEnv = (over: any = {}) => ({ SLACK_SIGNING_SECRET: SECRET, GITHUB_TOKEN: TOKEN, GITHUB_REPOS: "acme/one,acme/two", ALLOWED_SLACK_USERS: "U1", ...over });
const nowSec = () => Math.floor(Date.now() / 1000);

beforeEach(() => {
  calls = []; pending = []; ghStatus = 201; realFetch = globalThis.fetch;
  (globalThis as any).fetch = async (url: any, init: any = {}) => {
    const headers: Record<string, string> = {};
    for (const [k, v] of Object.entries(init.headers || {})) headers[k.toLowerCase()] = String(v);
    calls.push({ url: String(url), method: init.method || "GET", headers, body: String(init.body ?? "") });
    if (String(url).startsWith("https://api.github.com/")) {
      return ghStatus === 201
        ? new Response(JSON.stringify({ html_url: "https://github.com/acme/one/issues/7", number: 7 }), { status: 201, headers: { "x-ratelimit-remaining": "5", authorization: "echo-" + TOKEN } })
        : new Response(JSON.stringify({ message: "boom " + TOKEN }), { status: ghStatus, headers: { "x-secret": TOKEN } });
    }
    if (String(url).includes("chat.postMessage")) return new Response(JSON.stringify({ ok: true, ts: "1700000000.000200", channel: "C1" }), { status: 200 });
    return new Response("ok", { status: 200 });
  };
});
afterEach(() => { globalThis.fetch = realFetch; });

async function signedSlack(path: string, body: string, ctype: string, extra: Record<string, string> = {}, secret = SECRET) {
  const ts = String(nowSec());
  return new Request("https://hub.test" + path, { method: "POST", body, headers: { "content-type": ctype, "x-slack-request-timestamp": ts, "x-slack-signature": await slackSig(secret, ts, body), ...extra } });
}
const cmdBody = (over: Record<string, string> = {}) => new URLSearchParams({ command: "/syok", text: "fix the login bug", user_id: "U1", channel_id: "C1", team_id: "T1", response_url: "https://hooks.slack.com/commands/1", trigger_id: "TR1", ...over }).toString();
const eventBody = (over: any = {}, id = "Ev1") => JSON.stringify({ type: "event_callback", team_id: "T1", event_id: id, event: { type: "app_mention", user: "U1", channel: "C1", text: "<@UBOT> acme/two add tests", ts: "1700000000.000100", ...over } });
const ghCalls = () => calls.filter((c) => c.url.startsWith("https://api.github.com/"));
const slackCalls = () => calls.filter((c) => !c.url.startsWith("https://api.github.com/"));
const run = async (req: Request, env: any) => { const r = await hub.fetch(req, env, ctx as any); await Promise.all(pending); return r; };

describe("hub end to end", () => {
  test("GET / is plain and reveals nothing; unknown routes 404", async () => {
    const r = await run(new Request("https://hub.test/"), baseEnv());
    expect(r.status).toBe(200);
    const t = await r.text();
    expect(t).toBe("Syok hub is running");
    expect(await (await run(new Request("https://hub.test/nope"), baseEnv())).status).toBe(404);
    expect((await run(new Request("https://hub.test/slack/commands"), baseEnv())).status).toBe(404);
  });

  test("slash command accepted: one issue, right headers and body, Slack reply", async () => {
    const r = await run(await signedSlack("/slack/commands", cmdBody(), "application/x-www-form-urlencoded"), baseEnv({ SLACK_BOT_TOKEN: BOT }));
    expect(r.status).toBe(200);
    expect(await r.json()).toEqual({ response_type: "ephemeral", text: "Starting…" });
    const g = ghCalls();
    expect(g.length).toBe(1);
    expect(g[0]!.url).toBe("https://api.github.com/repos/acme/one/issues");
    expect(g[0]!.method).toBe("POST");
    expect(g[0]!.headers["authorization"]).toBe("Bearer " + TOKEN);
    expect(g[0]!.headers["accept"]).toBe("application/vnd.github+json");
    expect(g[0]!.headers["x-github-api-version"]).toBe("2022-11-28");
    expect(g[0]!.headers["user-agent"]).toBe("syok-hub");
    const sent = JSON.parse(g[0]!.body);
    expect(sent.title).toBe("Slack: fix the login bug");
    expect(sent.body).toBe('@syok fix the login bug\n\n<!-- syok-slack:{"c":"C1","t":"1700000000.000200","u":"U1"} -->');
    const posts = slackCalls().filter((c) => c.url.includes("chat.postMessage"));
    expect(posts.length).toBe(2); // the new channel message first, then the "Started" thread reply
    expect(posts[0]!.headers["authorization"]).toBe("Bearer " + BOT);
    expect(posts[1]!.body).toContain("Started: https://github.com/acme/one/issues/7");
    expect(JSON.parse(posts[1]!.body).thread_ts).toBe("1700000000.000200");
  });

  test("slash command without bot token: marker ts empty, reply via response_url", async () => {
    await run(await signedSlack("/slack/commands", cmdBody(), "application/x-www-form-urlencoded"), baseEnv());
    expect(ghCalls().length).toBe(1);
    expect(JSON.parse(ghCalls()[0]!.body).body).toContain('"t":""');
    const back = slackCalls();
    expect(back.some((c) => c.url === "https://hooks.slack.com/commands/1" && c.body.includes("Started: https://github.com/acme/one/issues/7"))).toBe(true);
  });

  test("slash command can pick the second repo", async () => {
    await run(await signedSlack("/slack/commands", cmdBody({ text: "acme/two do x" }), "application/x-www-form-urlencoded"), baseEnv());
    expect(ghCalls()[0]!.url).toBe("https://api.github.com/repos/acme/two/issues");
  });

  test("repo not allowed -> no GitHub call, plain ephemeral message", async () => {
    const r = await run(await signedSlack("/slack/commands", cmdBody({ text: "evil/x do x" }), "application/x-www-form-urlencoded"), baseEnv());
    expect(ghCalls().length).toBe(0);
    expect(r.status).toBe(200);
    expect(((await r.json()) as any).response_type).toBe("ephemeral");
  });

  test("empty task -> no GitHub call", async () => {
    await run(await signedSlack("/slack/commands", cmdBody({ text: "  " }), "application/x-www-form-urlencoded"), baseEnv());
    expect(ghCalls().length).toBe(0);
  });

  test("retry header -> 200 and no GitHub call", async () => {
    const r = await run(await signedSlack("/slack/events", eventBody(), "application/json", { "x-slack-retry-num": "1" }), baseEnv());
    expect(r.status).toBe(200);
    expect(calls.length).toBe(0);
  });

  test("event mention: issue created, thread reply", async () => {
    const r = await run(await signedSlack("/slack/events", eventBody(), "application/json"), baseEnv({ SLACK_BOT_TOKEN: BOT }));
    expect(r.status).toBe(200);
    expect(await r.text()).toBe("");
    expect(ghCalls().length).toBe(1);
    expect(ghCalls()[0]!.url).toBe("https://api.github.com/repos/acme/two/issues");
    expect(JSON.parse(ghCalls()[0]!.body).body).toBe('@syok add tests\n\n<!-- syok-slack:{"c":"C1","t":"1700000000.000100","u":"U1"} -->');
    const post = slackCalls().find((c) => c.url.includes("chat.postMessage"))!;
    const pj = JSON.parse(post.body);
    expect(pj.channel).toBe("C1");
    expect(pj.thread_ts).toBe("1700000000.000100");
    expect(pj.text).toContain("Started: https://github.com/acme/one/issues/7");
  });

  test("url_verification challenge answered after signature check", async () => {
    const r = await run(await signedSlack("/slack/events", JSON.stringify({ type: "url_verification", challenge: "xyz" }), "application/json"), baseEnv());
    expect(r.status).toBe(200);
    expect(await r.text()).toContain("xyz");
    expect((await run(new Request("https://hub.test/slack/events", { method: "POST", body: JSON.stringify({ type: "url_verification", challenge: "xyz" }) }), baseEnv())).status).toBe(401);
  });

  test("duplicate event_id -> one GitHub call", async () => {
    const SEEN = kv();
    const env = baseEnv({ SEEN });
    await run(await signedSlack("/slack/events", eventBody({}, "EvDUP"), "application/json"), env);
    await run(await signedSlack("/slack/events", eventBody({}, "EvDUP"), "application/json"), env);
    expect(ghCalls().length).toBe(1);
    expect(SEEN.m.get("EvDUP")?.ttl).toBe(3600);
  });

  test("duplicate slash command trigger_id -> one GitHub call", async () => {
    const SEEN = kv();
    const env = baseEnv({ SEEN });
    await run(await signedSlack("/slack/commands", cmdBody(), "application/x-www-form-urlencoded"), env);
    await run(await signedSlack("/slack/commands", cmdBody(), "application/x-www-form-urlencoded"), env);
    expect(ghCalls().length).toBe(1);
    expect(SEEN.m.has("cmd:TR1")).toBe(true);
  });

  test("unauthorised user -> no GitHub call, ephemeral refusal without config details", async () => {
    const r = await run(await signedSlack("/slack/commands", cmdBody({ user_id: "U999" }), "application/x-www-form-urlencoded"), baseEnv());
    expect(ghCalls().length).toBe(0);
    const j: any = await r.json();
    expect(j).toEqual({ response_type: "ephemeral", text: "You are not allowed to use Syok here." });
    const e = await run(await signedSlack("/slack/events", eventBody({ user: "U999" }), "application/json"), baseEnv());
    expect(e.status).toBe(200);
    expect(ghCalls().length).toBe(0);
  });

  test("allow-list missing -> everyone denied", async () => {
    await run(await signedSlack("/slack/commands", cmdBody(), "application/x-www-form-urlencoded"), baseEnv({ ALLOWED_SLACK_USERS: "" }));
    expect(ghCalls().length).toBe(0);
  });

  test("bot message event ignored", async () => {
    await run(await signedSlack("/slack/events", eventBody({ bot_id: "B1" }), "application/json"), baseEnv());
    expect(ghCalls().length).toBe(0);
  });

  test("bad signature -> 401, no calls", async () => {
    for (const path of ["/slack/commands", "/slack/events"]) {
      const body = path === "/slack/commands" ? cmdBody() : eventBody();
      const r = await run(await signedSlack(path, body, "application/x-www-form-urlencoded", {}, "wrong-secret"), baseEnv());
      expect(r.status).toBe(401);
    }
    expect(calls.length).toBe(0);
  });

  test("missing signing secret in env -> 401", async () => {
    const r = await run(await signedSlack("/slack/commands", cmdBody(), "application/x-www-form-urlencoded"), baseEnv({ SLACK_SIGNING_SECRET: "" }));
    expect(r.status).toBe(401);
    expect(calls.length).toBe(0);
  });

  test("GitHub 500 -> plain error to Slack, token appears nowhere in outgoing bodies or the response", async () => {
    ghStatus = 500;
    const r = await run(await signedSlack("/slack/commands", cmdBody(), "application/x-www-form-urlencoded"), baseEnv({ SLACK_BOT_TOKEN: BOT }));
    const rt = await r.text();
    expect(rt).not.toContain(TOKEN);
    expect(ghCalls().length).toBe(1);
    const out = slackCalls();
    expect(out.length).toBeGreaterThan(0);
    expect(out.some((c) => /could not|couldn't|failed/i.test(c.body))).toBe(true);
    for (const c of out) { expect(c.body).not.toContain(TOKEN); expect(c.body).not.toContain("boom"); expect(JSON.stringify(c.headers)).not.toContain(TOKEN); }
    expect(out.some((c) => c.body.includes("Started:"))).toBe(false);
  });

  test("GitHub network failure is handled", async () => {
    const f = globalThis.fetch;
    (globalThis as any).fetch = async (url: any, init: any) => { if (String(url).startsWith("https://api.github.com/")) throw new Error("net down " + TOKEN); return f(url, init); };
    await run(await signedSlack("/slack/commands", cmdBody(), "application/x-www-form-urlencoded"), baseEnv());
    expect(calls.some((c) => c.body.includes(TOKEN))).toBe(false);
    expect(calls.some((c) => /could not|couldn't|failed/i.test(c.body))).toBe(true);
  });

  test("no secret is ever logged", async () => {
    const logs: string[] = [];
    const orig = { log: console.log, error: console.error, warn: console.warn };
    console.log = console.error = console.warn = (...a: any[]) => { logs.push(a.map(String).join(" ")); };
    try {
      ghStatus = 500;
      await run(await signedSlack("/slack/commands", cmdBody(), "application/x-www-form-urlencoded"), baseEnv({ SLACK_BOT_TOKEN: BOT }));
    } finally { Object.assign(console, orig); }
    const all = logs.join("\n");
    for (const s of [TOKEN, BOT, SECRET]) expect(all).not.toContain(s);
  });
});

describe("POST /hook", () => {
  const hookReq = async (body: string, secret = HOOK, ts = String(nowSec()), sigOverride?: string) =>
    new Request("https://hub.test/hook", { method: "POST", body, headers: { "x-syok-timestamp": ts, "x-syok-signature": sigOverride ?? "sha256=" + (await hmacHex(secret, `${ts}.${body}`)) } });
  test("good signature creates an issue and returns its url", async () => {
    const r = await run(await hookReq(JSON.stringify({ task: "run the nightly check", repo: "acme/two" })), baseEnv({ HOOK_SECRET: HOOK }));
    expect(r.status).toBe(200);
    expect(await r.json()).toEqual({ ok: true, issue_url: "https://github.com/acme/one/issues/7" });
    expect(ghCalls().length).toBe(1);
    expect(ghCalls()[0]!.url).toBe("https://api.github.com/repos/acme/two/issues");
    expect(JSON.parse(ghCalls()[0]!.body).body).toBe("@syok run the nightly check\n\n");
  });
  test("default repo; repo not allowed -> 400 and no call", async () => {
    await run(await hookReq(JSON.stringify({ task: "x" })), baseEnv({ HOOK_SECRET: HOOK }));
    expect(ghCalls()[0]!.url).toBe("https://api.github.com/repos/acme/one/issues");
    const before = ghCalls().length;
    const r = await run(await hookReq(JSON.stringify({ task: "x", repo: "evil/r" })), baseEnv({ HOOK_SECRET: HOOK }));
    expect(r.status).toBe(400);
    expect(ghCalls().length).toBe(before);
  });
  test("bad JSON / empty task -> 400", async () => {
    expect((await run(await hookReq("not json"), baseEnv({ HOOK_SECRET: HOOK }))).status).toBe(400);
    expect((await run(await hookReq(JSON.stringify({ task: " " })), baseEnv({ HOOK_SECRET: HOOK }))).status).toBe(400);
    expect(ghCalls().length).toBe(0);
  });
  test("bad signature -> 401", async () => {
    expect((await run(await hookReq("{\"task\":\"x\"}", "other"), baseEnv({ HOOK_SECRET: HOOK }))).status).toBe(401);
    expect((await run(await hookReq("{\"task\":\"x\"}", HOOK, String(nowSec() - 1000)), baseEnv({ HOOK_SECRET: HOOK }))).status).toBe(401);
    expect(ghCalls().length).toBe(0);
  });
  test("HOOK_SECRET unset -> 404", async () => {
    expect((await run(await hookReq("{\"task\":\"x\"}"), baseEnv())).status).toBe(404);
    expect(ghCalls().length).toBe(0);
  });
  test("GitHub error -> 502 with no token in the response", async () => {
    ghStatus = 500;
    const r = await run(await hookReq(JSON.stringify({ task: "x" })), baseEnv({ HOOK_SECRET: HOOK }));
    expect(r.status).toBe(502);
    expect(await r.text()).not.toContain(TOKEN);
  });
});
