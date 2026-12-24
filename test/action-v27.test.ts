// 0.27.0: job replies in Discord/Telegram/Teams, the label trigger on pull requests, the chain-wide cost cap, hub init --with-action. No network.
import { test, expect } from "bun:test";
import { mkdtempSync, readFileSync, writeFileSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { parseEvent, runAction, takeSpent, spentMarker, WORKFLOW, WORKFLOW_PATH, type AgentOutcome } from "../src/action.ts";
import { hubInit, HUB_SECRETS } from "../src/hub-init.ts";
import { chatMarkerOf, teamsWebhookOk } from "../src/notify.ts";
import { tmpDir } from "./helpers.ts";

const SECRETS = { DISCORD_BOT_TOKEN: "dc-FAKE-TOKEN", TELEGRAM_BOT_TOKEN: "123:TG-FAKE", TEAMS_WEBHOOK_URL: "https://x.webhook.office.com/webhookb2/FAKEKEY" };
const issueEv = (body: string, o: any = {}) => ({ action: "opened", issue: { number: 3, title: "T", body, user: { login: "lau" }, author_association: o.assoc ?? "OWNER" } });
async function job(ev: any, env: Record<string, string>, name = "issues", agent?: any) {
  const dir = mkdtempSync(join(tmpdir(), "v27-")); const f = join(dir, "e.json"); writeFileSync(f, JSON.stringify(ev));
  const sent: { url: string; body: string; headers: any }[] = [], logs: string[] = [];
  const fetchImpl = (async (u: any, i: any) => { sent.push({ url: String(u), body: String(i?.body ?? ""), headers: i?.headers }); return new Response("{}", { status: env.FAIL ? 500 : 200 }); }) as any;
  const r = await runAction({ run: (() => ({ code: 0, out: "" })) as any, log: (s) => logs.push(s), root: dir, fetchImpl, agent: agent || (async () => ({ summary: "all done @everyone", stopped: "finished", touched: [] })), env: { GITHUB_EVENT_NAME: name, GITHUB_EVENT_PATH: f, GITHUB_REPOSITORY: "me/app", SYOK_BASE_URL: "https://x", SYOK_API_KEY: "k", ...env } });
  return { r, sent, logs };
}
const mk = (o: any) => `@syok do it\n\n<!-- syok-chat:${JSON.stringify(o)} -->`;

test("Discord: the answer goes to the marker's channel with the bot token, mentions off; the token is only in the header", async () => {
  const { sent } = await job(issueEv(mk({ k: "discord", c: "777" })), SECRETS);
  expect(sent.length).toBe(1); expect(sent[0]!.url).toBe("https://discord.com/api/v10/channels/777/messages");
  expect(sent[0]!.headers.authorization).toBe("Bot " + SECRETS.DISCORD_BOT_TOKEN);
  const b = JSON.parse(sent[0]!.body); expect(b.allowed_mentions).toEqual({ parse: [] }); expect(b.content).toContain("Finished"); expect(sent[0]!.body).not.toContain(SECRETS.DISCORD_BOT_TOKEN);
});
test("Telegram: replies to the marker's chat and message; plain text; token only in the address", async () => {
  const { sent } = await job(issueEv(mk({ k: "telegram", c: "-100123", m: "55" })), SECRETS);
  expect(sent.length).toBe(1); expect(sent[0]!.url).toBe(`https://api.telegram.org/bot${SECRETS.TELEGRAM_BOT_TOKEN}/sendMessage`);
  const b = JSON.parse(sent[0]!.body); expect(b.chat_id).toBe("-100123"); expect(b.reply_parameters.message_id).toBe(55); expect(b.parse_mode).toBeUndefined(); expect(sent[0]!.body).not.toContain(SECRETS.TELEGRAM_BOT_TOKEN);
});
test("Teams: posts only when the marker's conversation is the one the webhook address belongs to", async () => {
  const m = mk({ k: "teams", c: "19:abc@thread.v2" });
  expect((await job(issueEv(m), SECRETS)).sent.length).toBe(0); // TEAMS_CONVERSATION_ID not set
  expect((await job(issueEv(m), { ...SECRETS, TEAMS_CONVERSATION_ID: "19:other@thread.v2" })).sent.length).toBe(0);
  const { sent } = await job(issueEv(m), { ...SECRETS, TEAMS_CONVERSATION_ID: "19:abc@thread.v2" });
  expect(sent.length).toBe(1); expect(sent[0]!.url).toBe(SECRETS.TEAMS_WEBHOOK_URL); expect(sent[0]!.body).not.toContain("FAKEKEY");
  expect(teamsWebhookOk("https://evil.example.com/x")).toBe(false); expect(teamsWebhookOk("http://a.webhook.office.com/x")).toBe(false); expect(teamsWebhookOk("https://a.webhook.office.com/x")).toBe(true);
  expect((await job(issueEv(m), { ...SECRETS, TEAMS_WEBHOOK_URL: "https://evil.example.com/x", TEAMS_CONVERSATION_ID: "19:abc@thread.v2" })).sent.length).toBe(0);
});
test("no marker, no token, a channel not on the optional list, or an outsider's labelled issue: no reply; a failed post never fails the job and never logs a secret", async () => {
  expect((await job(issueEv("@syok do it"), SECRETS)).sent.length).toBe(0);
  expect((await job(issueEv(mk({ k: "discord", c: "777" })), { TELEGRAM_BOT_TOKEN: "x" })).sent.length).toBe(0);
  expect((await job(issueEv(mk({ k: "discord", c: "777" })), { ...SECRETS, DISCORD_CHANNELS: "1,2" })).sent.length).toBe(0);
  expect((await job(issueEv(mk({ k: "telegram", c: "5" })), { ...SECRETS, TELEGRAM_CHATS: "5" })).sent.length).toBe(1);
  const lab = { action: "labeled", label: { name: "syok" }, sender: { login: "maint", type: "User" }, issue: { number: 5, title: "t", body: mk({ k: "discord", c: "777" }), state: "open", user: { login: "x" }, author_association: "NONE" } };
  expect((await job(lab, SECRETS)).sent.length).toBe(0);
  const bad = await job(issueEv(mk({ k: "telegram", c: "5", m: "1" })), { ...SECRETS, FAIL: "1" });
  expect(bad.r.code).toBe(0); expect(bad.logs.join("\n")).toContain("Could not reply in telegram"); expect(bad.logs.join("\n")).not.toContain(SECRETS.TELEGRAM_BOT_TOKEN);
  for (const k of ["{", '{"k":"slack","c":"1"}', '{"k":"discord","c":"x"}', '{"k":"telegram","c":"1","m":"-->"}']) expect(chatMarkerOf(`<!-- syok-chat:${k} -->`), k).toBeNull();
});
test("the workflow template passes the chat secrets only as env values", () => {
  for (const k of ["DISCORD_BOT_TOKEN", "TELEGRAM_BOT_TOKEN", "TEAMS_WEBHOOK_URL"]) expect(WORKFLOW).toContain(`${k}: \${{ secrets.${k} }}`);
});

// ---- 3. label on a pull request ----
const prLabeled = (o: any = {}) => ({ action: "labeled", label: { name: o.label ?? "syok" }, sender: { login: o.sender ?? "maint", type: o.type ?? "User" }, pull_request: { number: 8, title: "Add x", body: "body", state: o.state ?? "open", user: { login: "dev" }, author_association: "MEMBER", head: { repo: { full_name: o.head ?? "me/app" } }, base: { repo: { full_name: "me/app" } } } });
test("a pull request labelled syok is a trigger (isPr, with the labeler); wrong label, closed, bot and bad names are skipped", () => {
  const p: any = parseEvent("pull_request", prLabeled()); expect(p.run.isPr).toBe(true); expect(p.run.number).toBe(8); expect(p.run.label).toBe("syok"); expect(p.run.labeler).toBe("maint"); expect(p.run.issueAssoc).toBe("MEMBER");
  expect((parseEvent("pull_request", prLabeled({ label: "bug" })) as any).skip).toMatch(/label added was not/);
  expect((parseEvent("pull_request", prLabeled({ state: "closed" })) as any).skip).toMatch(/not open/);
  expect((parseEvent("pull_request", prLabeled({ type: "Bot" })) as any).skip).toMatch(/not added by a person/);
  expect((parseEvent("pull_request", prLabeled({ sender: "a;b" })) as any).skip).toMatch(/not added by a person/);
  expect((parseEvent("pull_request", { ...prLabeled(), action: "opened" }) as any).skip).toMatch(/not one Syok Code answers/);
});
test("job: the labeler needs write access on a pull request too; a fork's pull request is read-only", async () => {
  const dir = mkdtempSync(join(tmpdir(), "v27-")); const f = join(dir, "e.json");
  const go = async (perm: string, ev: any) => { writeFileSync(f, JSON.stringify(ev)); const tasks: any[] = []; const gh: string[][] = [];
    const r = await runAction({ run: ((c: string, a: string[]) => { if (c === "gh") { gh.push(a); if (a[0] === "api" && /permission$/.test(a[1]!)) return { code: 0, out: perm + "\n" }; } return { code: 0, out: "" }; }) as any, log: () => {}, root: dir, agent: async (t: string, o: any) => { tasks.push([t, o]); return { summary: "ok", stopped: "finished", touched: [] }; }, env: { GITHUB_EVENT_NAME: "pull_request", GITHUB_EVENT_PATH: f, GITHUB_REPOSITORY: "me/app", SYOK_BASE_URL: "https://x", SYOK_API_KEY: "k" } }); return { r, tasks, gh }; };
  const ok = await go("write", prLabeled()); expect(ok.tasks.length).toBe(1); expect(ok.tasks[0][0]).toContain("Resolve pull request #8"); expect(ok.gh.some((a) => a[0] === "pr" && a[1] === "checkout")).toBe(true);
  const no = await go("read", prLabeled()); expect(no.tasks.length).toBe(0); expect(no.r.did).toMatch(/^skipped/);
  const fork = await go("write", prLabeled({ head: "stranger/app" })); expect(fork.tasks[0][1].readOnly).toBe(true);
});
test("workflow template: pull_request labeled trigger, still no pull_request_target", () => {
  expect(WORKFLOW).toMatch(/pull_request:\n    types: \[labeled\]/);
  expect(WORKFLOW).toContain("github.event_name == 'pull_request' && github.event.action == 'labeled' && github.event.label.name == 'syok'");
  expect(WORKFLOW).not.toMatch(/pull_request_target/);
});

// ---- 5. one cost cap for the whole chain ----
const chainEv = (note: string) => ({ inputs: { pr: "8", chain: "1", note }, sender: { login: "bot" } });
async function chainJob(ev: any, name: string, agent: any, over: Record<string, any> = {}) {
  const dir = mkdtempSync(join(tmpdir(), "v27-")); const f = join(dir, "e.json"); writeFileSync(f, JSON.stringify(ev)); const gh: string[][] = [], bodies: string[] = [];
  const run = (c: string, a: string[]) => { if (c === "gh") { gh.push(a); const i = a.indexOf("--body-file"); if (i >= 0) bodies.push(readFileSync(a[i + 1]!, "utf8")); } if (c === "git" && a[0] === "status") return { code: 0, out: " M a.ts\n" }; return { code: 0, out: "" }; };
  const r = await runAction({ options: { autoContinue: 5, maxCostUsd: 10, ...over }, run: run as any, log: () => {}, root: dir, agent, env: { GITHUB_EVENT_NAME: name, GITHUB_EVENT_PATH: f, GITHUB_REPOSITORY: "me/app", SYOK_BASE_URL: "https://x", SYOK_API_KEY: "k" } });
  return { r, gh, bodies };
}
const dispatched = (gh: string[][]) => gh.filter((a) => a[0] === "workflow" && a[1] === "run");
const unfinished = (cost: number): AgentOutcome => ({ summary: "half", stopped: "time_limit", touched: ["a.ts"], costUsd: cost });
test("the spent amount is carried in the continuation note and read back", () => {
  expect(spentMarker(3.5)).toBe("[syok-spent:3.5000]"); expect(takeSpent("[syok-spent:3.5000] rest")).toEqual({ spent: 3.5, rest: "rest" });
  expect(takeSpent("no marker")).toEqual({ spent: undefined, rest: "no marker" }); expect(takeSpent("[syok-spent:-1] x").spent).toBeUndefined(); expect(takeSpent("x [syok-spent:9] y").spent).toBeUndefined();
  const p: any = parseEvent("workflow_dispatch", chainEv("[syok-spent:4.2500] left to do")); expect(p.run.spentUsd).toBe(4.25); expect(p.run.note).toBe("left to do");
});
test("chain: under the cap a follow-up starts and carries the sum; at or over the cap it does not", async () => {
  const a = await chainJob(chainEv("[syok-spent:3.0000] more"), "workflow_dispatch", async (_t: string, o: any) => { expect(o.costLimit).toBeCloseTo(7, 5); return unfinished(2.5); });
  expect(dispatched(a.gh).length).toBe(1); expect(dispatched(a.gh)[0]!.join(" ")).toContain("note=[syok-spent:5.5000] half");
  const b = await chainJob(chainEv("[syok-spent:8.0000] more"), "workflow_dispatch", async () => unfinished(2.5)); // 8 + 2.5 >= 10
  expect(dispatched(b.gh).length).toBe(0); expect(b.bodies.join("\n")).toContain("reaches the cap of about $10 for the whole chain");
  const c = await chainJob(chainEv("[syok-spent:10.0000] more"), "workflow_dispatch", async () => { throw new Error("must not run"); }); // already at the cap: the job itself refuses
  expect(c.r.did).toBe("chain cost cap reached"); expect(dispatched(c.gh).length).toBe(0);
});
test("chain: the first job (no earlier spend) starts the chain with its own cost; no cap set = old behaviour, no marker", async () => {
  const ev = { action: "created", comment: { id: 1, body: "@syok go", user: { login: "lau", type: "User" }, author_association: "OWNER" }, issue: { number: 8, title: "t", body: "", user: { login: "lau" }, pull_request: {} } };
  const a = await chainJob(ev, "issue_comment", async (_t: string, o: any) => { expect(o.costLimit).toBe(10); return unfinished(4); });
  expect(dispatched(a.gh)[0]!.join(" ")).toContain("note=[syok-spent:4.0000] half");
  const b = await chainJob(ev, "issue_comment", async (_t: string, o: any) => { expect(o.costLimit).toBeUndefined(); return { ...unfinished(4) }; }, { maxCostUsd: undefined });
  expect(dispatched(b.gh)[0]!.join(" ")).toContain("note=half"); expect(dispatched(b.gh)[0]!.join(" ")).not.toContain("syok-spent");
  const c = await chainJob(ev, "issue_comment", async () => unfinished(10)); expect(dispatched(c.gh).length).toBe(0);
});

// ---- 6. hub init --with-action ----
test("hub init: without the flag no @syok workflow; with it the same file as syok github-action; an existing one is kept unless --force", () => {
  const a = tmpDir("hub-"); hubInit(a); expect(existsSync(join(a, WORKFLOW_PATH))).toBe(false);
  const b = tmpDir("hub-"); const r = hubInit(b, false, true);
  expect(r.written).toContain(WORKFLOW_PATH); expect(readFileSync(join(b, WORKFLOW_PATH), "utf8")).toBe(WORKFLOW); expect(r.message).toContain("SYOK_API_KEY");
  writeFileSync(join(b, WORKFLOW_PATH), "mine\n"); const again = hubInit(b, false, true);
  expect(again.skipped).toContain(WORKFLOW_PATH); expect(readFileSync(join(b, WORKFLOW_PATH), "utf8")).toBe("mine\n");
  hubInit(b, true, true); expect(readFileSync(join(b, WORKFLOW_PATH), "utf8")).toBe(WORKFLOW);
});
test("hub init copies every hub file the Worker imports, and the deploy workflow sets the new chat secrets", () => {
  const d = tmpDir("hub-"); hubInit(d);
  for (const f of ["discord", "telegram", "teams", "gitlab"]) expect(readFileSync(join(d, `cloudflare/hub/src/${f}.ts`), "utf8")).toBe(readFileSync(join(import.meta.dir, "..", `cloudflare/hub/src/${f}.ts`), "utf8"));
  for (const w of ["GITLAB_WEBHOOK_TOKEN", "ALLOWED_GITLAB_USERS", "DISCORD_PUBLIC_KEY", "TELEGRAM_WEBHOOK_SECRET", "TEAMS_SECURITY_TOKEN"]) expect(HUB_SECRETS.some((s) => s.worker === w && !s.required), w).toBe(true);
});
