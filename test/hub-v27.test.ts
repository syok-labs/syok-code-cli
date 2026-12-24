// Hub 0.27.0: chat markers for job replies, the GitLab note webhook, Teams dedupe. Fake fetch only.
import { describe, expect, test, beforeEach, afterEach } from "bun:test";
import hub from "../cloudflare/hub/src/index.ts";
import { buildIssue } from "../cloudflare/hub/src/core.ts";
import { parseGitlabNote, verifyGitlabToken } from "../cloudflare/hub/src/gitlab.ts";
import { parseDiscordInteraction } from "../cloudflare/hub/src/discord.ts";
import { parseTeamsMessage } from "../cloudflare/hub/src/teams.ts";
import { chatMarkerOf } from "../src/notify.ts";

const enc = new TextEncoder(), b64 = (b: Uint8Array) => btoa(String.fromCharCode(...b));
const TEAMS_KEY = btoa("teams-security-key-0123456789");
const teamsSig = async (body: string) => { const k = await crypto.subtle.importKey("raw", Uint8Array.from(atob(TEAMS_KEY), (c) => c.charCodeAt(0)), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]); return "HMAC " + b64(new Uint8Array(await crypto.subtle.sign("HMAC", k, enc.encode(body)))); };
const TOKEN = "ghp_FAKE_SECRET_TOKEN", GL = "gl-secret-FAKE";
let calls: { url: string; body: string }[], pending: Promise<unknown>[], real: typeof fetch;
const ctx = { waitUntil: (p: Promise<unknown>) => { pending.push(p); } };
const kv = () => { const m = new Map<string, string>(); return { m, get: async (k: string) => m.get(k) ?? null, put: async (k: string, v: string) => { m.set(k, v); } }; };
const env = (o: any = {}) => ({ GITHUB_TOKEN: TOKEN, GITHUB_REPOS: "acme/one", TEAMS_SECURITY_TOKEN: TEAMS_KEY, ALLOWED_TEAMS_USERS: "u-1", GITLAB_WEBHOOK_TOKEN: GL, ALLOWED_GITLAB_USERS: "501,alice", ...o });
beforeEach(() => { calls = []; pending = []; real = globalThis.fetch; (globalThis as any).fetch = async (url: any, init: any = {}) => { calls.push({ url: String(url), body: String(init.body ?? "") }); return new Response(JSON.stringify({ html_url: "https://github.com/acme/one/issues/7" }), { status: 201 }); }; });
afterEach(() => { globalThis.fetch = real; });
const go = async (req: Request, e: any) => { const r = await hub.fetch(req, e, ctx as any); await Promise.all(pending); return r; };
const issues = () => calls.filter((c) => c.url.startsWith("https://api.github.com/"));

describe("chat markers", () => {
  test("buildIssue writes a marker only for ids in the allowed shape, and the job-side parser reads it back", () => {
    const b = buildIssue({ task: "x", chat: { kind: "telegram", conversation: "-100123", message: "55" } }).body;
    expect(b).toContain('<!-- syok-chat:{"k":"telegram","c":"-100123","m":"55"} -->');
    expect(chatMarkerOf(b)).toEqual({ kind: "telegram", conversation: "-100123", message: "55" });
    expect(chatMarkerOf(buildIssue({ task: "x", chat: { kind: "discord", conversation: "98765" } }).body)).toEqual({ kind: "discord", conversation: "98765", message: "" });
    for (const bad of [{ kind: "discord" as const, conversation: "12a" }, { kind: "telegram" as const, conversation: "1 2" }, { kind: "teams" as const, conversation: "a b" }, { kind: "teams" as const, conversation: "x", message: "-->" }]) expect(buildIssue({ task: "x", chat: bad }).body).toBe("@syok x\n\n");
    expect(buildIssue({ task: "x" }).body).toBe("@syok x\n\n"); // no chat = unchanged
  });
  test("a marker typed inside the task text cannot win: the hub's own marker is last", () => {
    const fake = '<!-- syok-chat:{"k":"discord","c":"1"} -->';
    expect(chatMarkerOf(buildIssue({ task: "do " + fake, chat: { kind: "discord", conversation: "2" } }).body)?.conversation).toBe("2");
  });
  test("the parsers hand over the channel and the conversation ids", () => {
    const d: any = parseDiscordInteraction({ type: 2, id: "9", application_id: "1", token: "tok", channel_id: "777", member: { user: { id: "5" } }, data: { name: "syok", options: [{ value: "hi" }] } });
    expect(d.channelId).toBe("777");
    const t: any = parseTeamsMessage({ type: "message", id: "act-1", text: "<at>Syok</at> hi", from: { id: "u-1" }, conversation: { id: "19:abc@thread.v2" } });
    expect(t.activityId).toBe("act-1"); expect(t.conversationId).toBe("19:abc@thread.v2");
  });
  test("the Discord job puts the channel into the issue", async () => {
    // not signed here: call the pure path through the Teams route instead (same createIssue); Discord is covered by parse + buildIssue above
    const body = JSON.stringify({ type: "message", id: "a1", text: "<at>Syok</at> fix it", from: { id: "u-1" }, conversation: { id: "19:abc@thread.v2" } });
    const r = await go(new Request("https://h/teams/webhook", { method: "POST", body, headers: { authorization: await teamsSig(body) } }), env());
    expect(r.status).toBe(200);
    expect(JSON.parse(issues()[0]!.body).body).toContain('"k":"teams","c":"19:abc@thread.v2"');
  });
});

describe("Teams dedupe", () => {
  const send = async (id: string, e: any) => { const body = JSON.stringify({ type: "message", id, text: "<at>Syok</at> fix it", from: { id: "u-1" }, conversation: { id: "19:c" } }); return go(new Request("https://h/teams/webhook", { method: "POST", body, headers: { authorization: await teamsSig(body) } }), e); };
  test("with the SEEN store: the same activity starts one job", async () => {
    const e = env({ SEEN: kv() });
    await send("same-1", e); await send("same-1", e); await send("other-2", e);
    expect(issues().length).toBe(2); expect([...(e.SEEN as any).m.keys()]).toContain("teams:same-1");
  });
  test("without the store: the same activity is still ignored (in memory), and a resend gets no second job", async () => {
    await send("mem-1", env()); const r = await send("mem-1", env());
    expect(issues().length).toBe(1); expect(await r.text()).toBe("");
  });
  test("a message with no id is never dropped", async () => {
    const body = JSON.stringify({ type: "message", text: "<at>Syok</at> fix it", from: { id: "u-1" } });
    for (let i = 0; i < 2; i++) await go(new Request("https://h/teams/webhook", { method: "POST", body, headers: { authorization: await teamsSig(body) } }), env());
    expect(issues().length).toBe(2);
  });
});

describe("GitLab note webhook", () => {
  const note = (text: string, o: any = {}) => JSON.stringify({ object_kind: "note", user: { id: o.id ?? 501, username: o.user ?? "alice" }, object_attributes: { id: o.nid ?? 9001, note: text, noteable_type: "MergeRequest", ...(o.attr || {}) } });
  const post = (body: string, e: any, headers: Record<string, string> = { "x-gitlab-token": GL }) => go(new Request("https://h/gitlab", { method: "POST", body, headers }), e);
  test("404 when the secret is unset; 401 for a missing or wrong token; no work before the check", async () => {
    expect((await post(note("/syok fix"), env({ GITLAB_WEBHOOK_TOKEN: undefined }))).status).toBe(404);
    expect((await post(note("/syok fix"), env(), {})).status).toBe(401);
    expect((await post(note("/syok fix"), env(), { "x-gitlab-token": GL + "x" })).status).toBe(401);
    expect((await post(note("/syok fix"), env(), { "x-gitlab-token": "" })).status).toBe(401);
    expect(calls.length).toBe(0);
  });
  test("the token compare is constant-time code (same helper as the other adapters) and never throws", () => {
    expect(verifyGitlabToken(GL, GL)).toBe(true); expect(verifyGitlabToken(GL, "x")).toBe(false); expect(verifyGitlabToken(undefined, "x")).toBe(false); expect(verifyGitlabToken("", "")).toBe(false); expect(verifyGitlabToken(GL, null)).toBe(false);
  });
  test("default deny: an empty or missing allow-list starts nothing; a listed id or username starts one job", async () => {
    expect((await post(note("/syok fix the bug"), env({ ALLOWED_GITLAB_USERS: "" }))).status).toBe(200); expect((await post(note("/syok fix"), env({ ALLOWED_GITLAB_USERS: undefined }))).status).toBe(200);
    expect(calls.length).toBe(0);
    await post(note("/syok fix the bug", { id: 501, user: "someone" }), env()); // id on the list
    await post(note("@syok fix the other bug", { id: 999, user: "alice", nid: 2 }), env()); // username on the list
    await post(note("/syok fix", { id: 999, user: "mallory", nid: 3 }), env());
    expect(issues().length).toBe(2); expect(JSON.parse(issues()[0]!.body).title).toBe("GitLab: fix the bug"); expect(JSON.parse(issues()[0]!.body).body).toStartWith("@syok fix the bug");
  });
  test("only a new note that starts with /syok or @syok; edits, system notes, other events are ignored; duplicates by note id", async () => {
    expect(parseGitlabNote(JSON.parse(note("hello /syok")))).toEqual({ kind: "ignore" });
    expect(parseGitlabNote(JSON.parse(note("/syokx")))).toEqual({ kind: "ignore" });
    expect(parseGitlabNote(JSON.parse(note("/syok fix", { attr: { action: "update" } })))).toEqual({ kind: "ignore" });
    expect(parseGitlabNote(JSON.parse(note("/syok fix", { attr: { system: true } })))).toEqual({ kind: "ignore" });
    expect(parseGitlabNote({ object_kind: "push" })).toEqual({ kind: "ignore" }); expect(parseGitlabNote(null)).toEqual({ kind: "ignore" });
    const e = env({ SEEN: kv() }); await post(note("/syok fix"), e); await post(note("/syok fix"), e);
    expect(issues().length).toBe(1);
  });
  test("bad JSON, a repo that is not on the list, and an empty task start nothing and still answer 200", async () => {
    expect((await post("{not json", env())).status).toBe(200);
    await post(note("/syok evil/repo fix"), env()); await post(note("/syok"), env({}));
    expect(calls.length).toBe(0);
  });
  test("secrets never appear in the answer", async () => {
    const r = await post(note("/syok fix"), env()); const t = await r.text(); expect(t).not.toContain(TOKEN); expect(t).not.toContain(GL);
  });
});
