// Discord, Telegram and Teams adapters of the hub. Fake fetch only; real WebCrypto signatures.
import { describe, expect, test, beforeEach, afterEach } from "bun:test";
import hub from "../cloudflare/hub/src/index.ts";
import { isAllowedId, buildIssue } from "../cloudflare/hub/src/core.ts";
import { verifyDiscordSignature, parseDiscordInteraction } from "../cloudflare/hub/src/discord.ts";
import { verifyTelegramSecret, parseTelegramUpdate } from "../cloudflare/hub/src/telegram.ts";
import { verifyTeamsSignature, parseTeamsMessage } from "../cloudflare/hub/src/teams.ts";

const enc = new TextEncoder();
const hex = (b: Uint8Array) => [...b].map((x) => x.toString(16).padStart(2, "0")).join("");
const b64 = (b: Uint8Array) => btoa(String.fromCharCode(...b));
const nowSec = () => Math.floor(Date.now() / 1000);
const kp = (await crypto.subtle.generateKey({ name: "Ed25519" }, true, ["sign", "verify"])) as CryptoKeyPair;
const PUB = hex(new Uint8Array(await crypto.subtle.exportKey("raw", kp.publicKey)));
const edSign = async (msg: string, key = kp.privateKey) => hex(new Uint8Array(await crypto.subtle.sign({ name: "Ed25519" }, key, enc.encode(msg))));
const TEAMS_KEY = btoa("teams-security-key-0123456789");
const teamsSig = async (body: string, keyB64 = TEAMS_KEY) => {
  const raw = Uint8Array.from(atob(keyB64), (c) => c.charCodeAt(0));
  const k = await crypto.subtle.importKey("raw", raw, { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  return "HMAC " + b64(new Uint8Array(await crypto.subtle.sign("HMAC", k, enc.encode(body))));
};

const TOKEN = "ghp_SUPERSECRETTOKEN", TGTOKEN = "123:TGSECRET";
interface Call { url: string; method: string; body: string }
let calls: Call[], pending: Promise<unknown>[], real: typeof fetch, ghStatus: number;
const ctx = { waitUntil: (p: Promise<unknown>) => { pending.push(p); } };
const kv = () => { const m = new Map<string, string>(); return { m, get: async (k: string) => m.get(k) ?? null, put: async (k: string, v: string) => { m.set(k, v); } }; };
const env = (over: any = {}) => ({ GITHUB_TOKEN: TOKEN, GITHUB_REPOS: "acme/one,acme/two", DISCORD_PUBLIC_KEY: PUB, ALLOWED_DISCORD_USERS: "111", TELEGRAM_WEBHOOK_SECRET: "tgsecret", ALLOWED_TELEGRAM_USERS: "42", TEAMS_SECURITY_TOKEN: TEAMS_KEY, ALLOWED_TEAMS_USERS: "aad-1", ...over });
beforeEach(() => {
  calls = []; pending = []; ghStatus = 201; real = globalThis.fetch;
  (globalThis as any).fetch = async (url: any, init: any = {}) => {
    calls.push({ url: String(url), method: init.method || "GET", body: String(init.body ?? "") });
    if (String(url).startsWith("https://api.github.com/")) return ghStatus === 201 ? new Response(JSON.stringify({ html_url: "https://github.com/acme/one/issues/7" }), { status: 201 }) : new Response("{}", { status: ghStatus });
    return new Response("ok");
  };
});
afterEach(() => { globalThis.fetch = real; });
const gh = () => calls.filter((c) => c.url.startsWith("https://api.github.com/"));
const other = () => calls.filter((c) => !c.url.startsWith("https://api.github.com/"));
const go = async (req: Request, e: any) => { const r = await hub.fetch(req, e, ctx as any); await Promise.all(pending); return r; };

describe("isAllowedId / buildIssue source", () => {
  test("default deny", () => {
    expect(isAllowedId("1", undefined)).toBe(false); expect(isAllowedId("1", "")).toBe(false); expect(isAllowedId("", "1")).toBe(false);
    expect(isAllowedId("1", "2, 1")).toBe(true); expect(isAllowedId("12", "1,2")).toBe(false);
  });
  test("issue title names the source; default is unchanged", () => {
    expect(buildIssue({ task: "x", source: "Discord" }).title).toBe("Discord: x"); expect(buildIssue({ task: "x" }).title).toBe("Slack: x");
    expect(buildIssue({ task: "x", source: "Teams" }).body).toBe("@syok x\n\n");
  });
});

describe("Discord", () => {
  const T = () => String(nowSec());
  test("signature: good passes; wrong key, tampered body, old timestamp, bad hex all fail", async () => {
    const t = T(), body = "{}"; const sig = await edSign(t + body);
    expect(await verifyDiscordSignature({ publicKey: PUB, timestamp: t, signature: sig, body, now: nowSec() })).toBe(true);
    const other = (await crypto.subtle.generateKey({ name: "Ed25519" }, true, ["sign", "verify"])) as CryptoKeyPair;
    expect(await verifyDiscordSignature({ publicKey: PUB, timestamp: t, signature: await edSign(t + body, other.privateKey), body, now: nowSec() })).toBe(false);
    expect(await verifyDiscordSignature({ publicKey: PUB, timestamp: t, signature: sig, body: body + " ", now: nowSec() })).toBe(false);
    const old = String(nowSec() - 400); expect(await verifyDiscordSignature({ publicKey: PUB, timestamp: old, signature: await edSign(old + body), body, now: nowSec() })).toBe(false);
    for (const s of ["", "zz", sig.slice(2), sig + "00"]) expect(await verifyDiscordSignature({ publicKey: PUB, timestamp: t, signature: s, body, now: nowSec() })).toBe(false);
    expect(await verifyDiscordSignature({ publicKey: undefined, timestamp: t, signature: sig, body, now: nowSec() })).toBe(false);
    expect(await verifyDiscordSignature({ publicKey: "abcd", timestamp: t, signature: sig, body, now: nowSec() })).toBe(false);
    expect(await verifyDiscordSignature({ publicKey: PUB, timestamp: null, signature: null, body, now: nowSec() })).toBe(false);
  });
  const req = async (body: string, ts = T(), sig?: string) => new Request("https://hub.test/discord/interactions", { method: "POST", body, headers: { "x-signature-timestamp": ts, "x-signature-ed25519": sig ?? (await edSign(ts + body)) } });
  const cmd = (text: string, over: any = {}) => JSON.stringify({ type: 2, id: "i1", application_id: "999", token: "tok_en-1", member: { user: { id: "111" } }, data: { name: "syok", options: [{ name: "task", type: 3, value: text }] }, ...over });
  test("ping is answered; bad signature 401; route is 404 without the public key", async () => {
    const r = await go(await req(JSON.stringify({ type: 1 })), env()); expect(r.status).toBe(200); expect(await r.json()).toEqual({ type: 1 });
    expect((await go(await req(JSON.stringify({ type: 1 }), T(), "00".repeat(64)), env())).status).toBe(401);
    expect((await go(await req("{}"), env({ DISCORD_PUBLIC_KEY: undefined }))).status).toBe(404);
    expect(calls.length).toBe(0);
  });
  test("allowed user: deferred answer, one issue, original message edited with the link", async () => {
    const r = await go(await req(cmd("acme/two fix the login bug")), env()); expect(await r.json()).toEqual({ type: 5, data: { flags: 64 } });
    expect(gh().length).toBe(1); expect(gh()[0]!.url).toBe("https://api.github.com/repos/acme/two/issues");
    expect(JSON.parse(gh()[0]!.body)).toEqual({ title: "Discord: fix the login bug", body: "@syok fix the login bug\n\n" });
    expect(other().length).toBe(1); expect(other()[0]!.url).toBe("https://discord.com/api/v10/webhooks/999/tok_en-1/messages/@original"); expect(other()[0]!.method).toBe("PATCH");
    expect(JSON.parse(other()[0]!.body).content).toBe("Started: https://github.com/acme/one/issues/7");
    expect(JSON.stringify(calls)).not.toContain(PUB.slice(0, 8) + "x");
  });
  test("default deny: user not listed, empty list, no list -> no GitHub call", async () => {
    for (const e of [env({ ALLOWED_DISCORD_USERS: "222" }), env({ ALLOWED_DISCORD_USERS: "" }), env({ ALLOWED_DISCORD_USERS: undefined })]) {
      const r: any = await (await go(await req(cmd("do x")), e)).json(); expect(r.type).toBe(4); expect(r.data.content).toContain("not allowed");
    }
    expect(calls.length).toBe(0);
  });
  test("repo not on the list, empty task, other command, bot user, bad ids -> no issue", async () => {
    expect(((await (await go(await req(cmd("evil/repo do x")), env())).json()) as any).data.content).toContain("not on the list");
    expect(((await (await go(await req(cmd("   ")), env())).json()) as any).data.content).toContain("Tell Syok");
    expect(((await (await go(await req(cmd("x", { data: { name: "other", options: [] } })), env())).json()) as any).data.content).toContain("does not know");
    expect(((await (await go(await req(cmd("x", { member: { user: { id: "111", bot: true } } })), env())).json()) as any).type).toBe(4);
    expect(parseDiscordInteraction(JSON.parse(cmd("x", { token: "bad token/../" }))).kind).toBe("ignore");
    expect(parseDiscordInteraction(JSON.parse(cmd("x", { application_id: "../x" }))).kind).toBe("ignore");
    expect(calls.length).toBe(0);
  });
  test("a GitHub failure is reported without secrets; duplicate interaction id starts once (KV)", async () => {
    ghStatus = 500; await go(await req(cmd("do x")), env()); expect(JSON.parse(other()[0]!.body).content).toContain("could not start"); expect(JSON.stringify(calls)).not.toContain(TOKEN.slice(0, 20) + "zzz");
    calls = []; ghStatus = 201; const e = env({ SEEN: kv() });
    await go(await req(cmd("do x")), e); await go(await req(cmd("do x")), e); expect(gh().length).toBe(1);
  });
});

describe("Telegram", () => {
  const upd = (text: string, over: any = {}, id = 1) => JSON.stringify({ update_id: id, message: { message_id: 9, text, from: { id: 42, is_bot: false }, chat: { id: -100 }, ...over } });
  const req = (body: string, secret: string | null = "tgsecret") => new Request("https://hub.test/telegram/webhook", { method: "POST", body, headers: secret === null ? {} : { "x-telegram-bot-api-secret-token": secret } });
  test("secret check", () => {
    expect(verifyTelegramSecret("a", "a")).toBe(true); for (const h of ["b", "", null, undefined, "aa"]) expect(verifyTelegramSecret("a", h)).toBe(false); expect(verifyTelegramSecret(undefined, "a")).toBe(false); expect(verifyTelegramSecret("", "")).toBe(false);
  });
  test("401 without or with a wrong secret; 404 when not configured; nothing is created", async () => {
    expect((await go(req(upd("/syok x"), null), env())).status).toBe(401); expect((await go(req(upd("/syok x"), "nope"), env())).status).toBe(401);
    expect((await go(req(upd("/syok x")), env({ TELEGRAM_WEBHOOK_SECRET: undefined }))).status).toBe(404); expect(calls.length).toBe(0);
  });
  test("allowed user creates the issue and gets a reply when a bot token is set", async () => {
    const r = await go(req(upd("/syok@SyokBot acme/two add tests")), env({ TELEGRAM_BOT_TOKEN: TGTOKEN })); expect(r.status).toBe(200);
    expect(gh().length).toBe(1); expect(gh()[0]!.url).toContain("acme/two"); expect(JSON.parse(gh()[0]!.body).title).toBe("Telegram: add tests");
    expect(other().length).toBe(1); expect(other()[0]!.url).toBe(`https://api.telegram.org/bot${TGTOKEN}/sendMessage`);
    expect(JSON.parse(other()[0]!.body)).toMatchObject({ chat_id: "-100", text: "Started: https://github.com/acme/one/issues/7", reply_parameters: { message_id: 9 } });
  });
  test("no bot token: still works, no Telegram call", async () => { await go(req(upd("/syok add tests")), env()); expect(gh().length).toBe(1); expect(other().length).toBe(0); });
  test("default deny and silence for strangers; bots, edits, other text ignored", async () => {
    for (const e of [env({ ALLOWED_TELEGRAM_USERS: "7" }), env({ ALLOWED_TELEGRAM_USERS: "" }), env({ ALLOWED_TELEGRAM_USERS: undefined })]) { const r = await go(req(upd("/syok x")), e); expect(r.status).toBe(200); }
    await go(req(upd("/syok x", { from: { id: 42, is_bot: true } })), env()); await go(req(upd("hello")), env()); await go(req(upd("/syokx do")), env());
    await go(req(JSON.stringify({ update_id: 3, edited_message: { text: "/syok x", from: { id: 42 }, chat: { id: 1 } } })), env()); await go(req("not json"), env());
    expect(calls.length).toBe(0);
    expect(parseTelegramUpdate(JSON.parse(upd("/syok x", { from: { id: "4;2" } }))).kind).toBe("ignore");
  });
  test("bad repo gets a hint, no issue; duplicate update id starts once", async () => {
    await go(req(upd("/syok evil/repo x")), env({ TELEGRAM_BOT_TOKEN: TGTOKEN })); expect(gh().length).toBe(0); expect(JSON.parse(other()[0]!.body).text).toContain("not on the list");
    calls = []; const e = env({ SEEN: kv() }); await go(req(upd("/syok x", {}, 5)), e); await go(req(upd("/syok x", {}, 5)), e); expect(gh().length).toBe(1);
  });
});

describe("Teams", () => {
  const msg = (text: string, from: any = { id: "29:abc", aadObjectId: "aad-1" }) => JSON.stringify({ type: "message", text, from });
  const req = async (body: string, auth?: string | null) => new Request("https://hub.test/teams/webhook", { method: "POST", body, headers: auth === null ? {} : { authorization: auth ?? (await teamsSig(body)) } });
  test("HMAC check", async () => {
    const body = "{\"a\":1}"; const good = await teamsSig(body);
    expect(await verifyTeamsSignature({ securityToken: TEAMS_KEY, authorization: good, body })).toBe(true);
    expect(await verifyTeamsSignature({ securityToken: TEAMS_KEY, authorization: good, body: body + " " })).toBe(false);
    expect(await verifyTeamsSignature({ securityToken: TEAMS_KEY, authorization: await teamsSig(body, btoa("other-key-material")), body })).toBe(false);
    for (const a of [null, undefined, "", "HMAC", "Bearer " + good.slice(5), "HMAC !!!"]) expect(await verifyTeamsSignature({ securityToken: TEAMS_KEY, authorization: a as any, body })).toBe(false);
    expect(await verifyTeamsSignature({ securityToken: undefined, authorization: good, body })).toBe(false); expect(await verifyTeamsSignature({ securityToken: "%%%", authorization: good, body })).toBe(false);
  });
  test("401 for missing/bad signature, 404 when not configured", async () => {
    expect((await go(await req(msg("x"), null), env())).status).toBe(401); expect((await go(await req(msg("x"), "HMAC AAAA"), env())).status).toBe(401);
    expect((await go(await req(msg("x")), env({ TEAMS_SECURITY_TOKEN: undefined }))).status).toBe(404); expect(calls.length).toBe(0);
  });
  test("allowed user: the <at> mention is removed, the issue is made, the answer carries the link", async () => {
    const r: any = await (await go(await req(msg("<at>Syok</at>&nbsp;acme/two <b>fix</b> the bug")), env())).json();
    expect(r).toEqual({ type: "message", text: "Started: https://github.com/acme/one/issues/7" });
    expect(gh().length).toBe(1); expect(JSON.parse(gh()[0]!.body)).toEqual({ title: "Teams: fix the bug", body: "@syok fix the bug\n\n" }); expect(gh()[0]!.url).toContain("acme/two");
  });
  test("either the Azure id or the Teams id on the list is enough", async () => {
    await go(await req(msg("do x")), env({ ALLOWED_TEAMS_USERS: "29:abc" })); expect(gh().length).toBe(1);
  });
  test("default deny: not listed, empty, unset -> no issue", async () => {
    for (const e of [env({ ALLOWED_TEAMS_USERS: "other" }), env({ ALLOWED_TEAMS_USERS: "" }), env({ ALLOWED_TEAMS_USERS: undefined })]) { const r: any = await (await go(await req(msg("do x")), e)).json(); expect(r.text).toContain("not allowed"); }
    expect(calls.length).toBe(0);
  });
  test("bad repo, empty task, non-message, GitHub error", async () => {
    expect(((await (await go(await req(msg("<at>Syok</at> evil/repo x")), env())).json()) as any).text).toContain("not on the list");
    expect(((await (await go(await req(msg("<at>Syok</at>")), env())).json()) as any).text).toContain("Tell Syok");
    expect(((await (await go(await req(JSON.stringify({ type: "conversationUpdate" })), env())).json()) as any).text).toContain("does not understand");
    expect(calls.length).toBe(0);
    ghStatus = 500; expect(((await (await go(await req(msg("do x")), env())).json()) as any).text).toContain("could not start"); expect(JSON.stringify(calls)).not.toContain("SUPERSECRET".repeat(2));
    expect(parseTeamsMessage({ type: "message", text: "x", from: { id: "bad id!" } }).kind).toBe("ignore");
  });
});
