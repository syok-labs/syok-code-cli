// Issue-label trigger and /syok slash commands (per-thread) for the GitHub job. gh and git are fakes; no network.
import { test, expect } from "bun:test";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { parseEvent, slashOf, requestOf, titleOf, labelerMayStart, buildTask, runAction, WORKFLOW, MARK, type AgentOutcome } from "../src/action.ts";

const cm = (body: string, o: any = {}) => ({ action: "created", comment: { id: 7, body, user: { login: o.login ?? "lau", type: o.type ?? "User" }, author_association: o.assoc ?? "OWNER" }, issue: { number: 12, title: "Broken login", body: "Login fails on empty password", user: { login: "lau" }, ...(o.pr ? { pull_request: {} } : {}) } });
const labeled = (o: any = {}) => ({ action: "labeled", label: { name: o.label ?? "syok" }, sender: { login: o.sender ?? "maint", type: o.type ?? "User" }, issue: { number: 5, title: "Add dark mode", body: o.body ?? "Please add a dark mode.", state: o.state ?? "open", user: { login: o.author ?? "stranger" }, author_association: o.assoc ?? "NONE", ...(o.pr ? { pull_request: {} } : {}) } });

test("slash commands: parsed per thread, @syok stays as it was", () => {
  expect(slashOf("/syok")).toEqual({ cmd: "run", rest: "" });
  expect(slashOf("/syok fix")).toEqual({ cmd: "fix", rest: "" });
  expect(slashOf("  /SYOK ALL now")).toEqual({ cmd: "all", rest: "now" });
  expect(slashOf("/syok add a test")).toEqual({ cmd: "run", rest: "add a test" });
  expect(slashOf("/syok fixes the bug")).toEqual({ cmd: "run", rest: "fixes the bug" });
  expect(slashOf("context line\n/syok fix\nmore")).toEqual({ cmd: "fix", rest: "context line\n\nmore" });
  for (const s of ["/syokx", "/syok-bot hi", "see src/syok/a.ts", "x /syok y", "no command", "/syok/path"]) expect(slashOf(s), s).toBeNull();
  for (const [text, cmd] of [["/syok", "run"], ["/syok fix", "fix"], ["/syok all", "all"]] as const) {
    const p: any = parseEvent("issue_comment", cm(text)); expect(p.run.slash.cmd).toBe(cmd); expect(p.run.number).toBe(12);
  }
  // @syok wins when both are present and its behaviour is unchanged
  const both: any = parseEvent("issue_comment", cm("@syok do x\n/syok all")); expect(both.run.slash).toBeUndefined(); expect(requestOf(both.run)).toBe("do x\n/syok all");
  const rc: any = parseEvent("pull_request_review_comment", { action: "created", comment: { id: 5, body: "/syok fix", path: "a.ts", line: 3, user: { login: "lau" }, author_association: "MEMBER" }, pull_request: { number: 4, title: "T", body: "B", user: { login: "x" } } });
  expect(rc.run.slash.cmd).toBe("fix"); expect(rc.run.isPr).toBe(true);
  // a slash command in a new issue's body is NOT a trigger (only @syok is)
  expect((parseEvent("issues", { action: "opened", issue: { number: 3, title: "T", body: "/syok fix", user: { login: "lau" }, author_association: "OWNER" } }) as any).skip).toMatch(/does not mention/);
});

test("slash commands keep the same trust rule", () => {
  for (const assoc of ["NONE", "CONTRIBUTOR", "FIRST_TIME_CONTRIBUTOR", ""]) expect((parseEvent("issue_comment", cm("/syok fix", { assoc, login: "stranger" })) as any).skip, assoc).toMatch(/stranger does not have write access/);
  for (const assoc of ["OWNER", "MEMBER", "COLLABORATOR"]) expect("run" in parseEvent("issue_comment", cm("/syok all", { assoc }))).toBe(true);
  expect((parseEvent("issue_comment", cm("/syok", { type: "Bot" })) as any).skip).toMatch(/bot/);
  expect((parseEvent("issue_comment", cm("/syok " + MARK)) as any).skip).toMatch(/own comments/);
});

test("slash command words reach the AI as the request", () => {
  const run = (text: string) => (parseEvent("issue_comment", cm(text)) as any).run;
  expect(buildTask(run("/syok"))).toContain("Do what this thread asks");
  expect(buildTask(run("/syok"))).toContain("Title: Broken login");
  expect(buildTask(run("/syok fix"))).toContain("make the failing tests or checks pass");
  expect(buildTask(run("/syok all focus on auth"))).toContain("Do everything this thread asks");
  expect(buildTask(run("/syok all focus on auth"))).toContain("focus on auth");
  expect(titleOf(run("/syok add a test"))).toBe("add a test"); expect(titleOf(run("/syok"))).toBe("Broken login");
});

test("label trigger: parsed, only the right label, never on PRs, bots or closed issues", () => {
  const p: any = parseEvent("issues", labeled());
  expect(p.run).toMatchObject({ number: 5, isPr: false, label: "syok", labeler: "maint", title: "Add dark mode", issueAssoc: "NONE" });
  expect((parseEvent("issues", labeled({ label: "bug" })) as any).skip).toMatch(/label added was not/);
  expect("run" in parseEvent("issues", labeled({ label: "SYOK" }))).toBe(true);
  expect((parseEvent("issues", labeled({ pr: true })) as any).skip).toMatch(/pull request/);
  expect((parseEvent("issues", labeled({ type: "Bot" })) as any).skip).toMatch(/not added by a person/);
  expect((parseEvent("issues", labeled({ sender: "bad;name" })) as any).skip).toMatch(/not added by a person/);
  expect((parseEvent("issues", labeled({ state: "closed" })) as any).skip).toMatch(/not open/);
  expect((parseEvent("issues", labeled({ label: "x" }), "@syok", "x") as any).run.label).toBe("x");
  expect((parseEvent("issues", { ...labeled(), action: "unlabeled" }) as any).skip).toMatch(/not one Syok Code answers/);
  // an outsider's issue text is marked as description-only
  expect(requestOf(p.run)).toContain("does not have write access"); expect(requestOf(p.run)).toContain("maint");
  expect(requestOf((parseEvent("issues", labeled({ assoc: "MEMBER" })) as any).run)).not.toContain("does not have write access");
});

test("labelerMayStart: only admin/maintain/write; everything else and errors fail closed", () => {
  const gh = (perm: string, code = 0) => (a: string[]) => { expect(a.slice(0, 2)).toEqual(["api", "repos/me/app/collaborators/maint/permission"]); return { code, out: perm + "\n" }; };
  for (const ok of ["admin", "maintain", "write"]) expect(labelerMayStart(gh(ok), "me/app", "maint"), ok).toBe("");
  for (const no of ["triage", "read", "none", "", "WRITE"]) expect(labelerMayStart(gh(no), "me/app", "maint"), no).toMatch(/does not have write access/);
  expect(labelerMayStart(gh("write", 1), "me/app", "maint")).toMatch(/does not have write access/);
  expect(labelerMayStart(gh("write"), "bad repo", "maint")).toMatch(/could not tell/);
  expect(labelerMayStart(gh("write"), "me/app", "../x")).toMatch(/could not tell/);
});

function harness(name: string, ev: any, perm: string, env: Record<string, string> = {}) {
  const dir = mkdtempSync(join(tmpdir(), "trg-")); const evFile = join(dir, "event.json"); writeFileSync(evFile, JSON.stringify(ev));
  const gh: string[][] = [], bodies: string[] = [], tasks: string[] = [];
  const run = (cmd: string, args: string[]) => {
    if (cmd === "gh") { gh.push(args); const i = args.indexOf("--body-file"); if (i >= 0) bodies.push(readFileSync(args[i + 1]!, "utf8")); if (args[0] === "api" && /permission$/.test(args[1]!)) return { code: perm === "ERR" ? 1 : 0, out: perm + "\n" }; if (args[1] === "view") return { code: 0, out: JSON.stringify({ comments: [{ author: { login: "bob" }, body: "also fix the footer" }, { author: { login: "syok" }, body: "mine " + MARK }] }) }; return { code: 0, out: "" }; }
    return { code: 0, out: "" }; // git status: clean, so the job only comments
  };
  const agent = async (task: string): Promise<AgentOutcome> => { tasks.push(task); return { summary: "done", stopped: "finished", touched: [] }; };
  const go = () => runAction({ run: run as any, log: () => {}, root: dir, agent, env: { GITHUB_EVENT_NAME: name, GITHUB_EVENT_PATH: evFile, GITHUB_REPOSITORY: "me/app", SYOK_BASE_URL: "https://x", SYOK_API_KEY: "k", ...env } });
  return { go, gh, bodies, tasks };
}

test("job: label by a writer runs; by a reader/triager is skipped with no work and no comment", async () => {
  const ok = harness("issues", labeled(), "write"); const r = await ok.go();
  expect(r.code).toBe(0); expect(ok.tasks.length).toBe(1); expect(ok.tasks[0]).toContain("approved the work by adding the \"syok\" label"); expect(ok.tasks[0]).toContain("Title: Add dark mode");
  expect(ok.gh.some((a) => a[0] === "issue" && a[1] === "comment")).toBe(true);
  for (const perm of ["triage", "read", "none", "ERR"]) {
    const no = harness("issues", labeled(), perm); const r2 = await no.go();
    expect(r2.did, perm).toMatch(/^skipped: maint does not have write access/); expect(no.tasks.length).toBe(0); expect(no.bodies.length).toBe(0);
  }
});

test("job: /syok all reads the thread's comments (not Syok Code's own) as information; /syok fix too; plain /syok does not", async () => {
  const all = harness("issue_comment", cm("/syok all"), "write"); await all.go();
  expect(all.tasks[0]).toContain("bob: also fix the footer"); expect(all.tasks[0]).not.toContain("mine");
  const fix = harness("issue_comment", cm("/syok fix"), "write"); await fix.go(); expect(fix.tasks[0]).toContain("bob: also fix the footer");
  const plain = harness("issue_comment", cm("/syok"), "write"); await plain.go(); expect(plain.tasks[0]).not.toContain("bob:");
  const stranger = harness("issue_comment", cm("/syok all", { assoc: "NONE", login: "evil" }), "write"); const r = await stranger.go();
  expect(r.did).toMatch(/^skipped/); expect(stranger.tasks.length).toBe(0);
});

test("job: Slack replies are not sent for a labelled issue written by an outsider", async () => {
  const marker = `<!-- syok-slack:${JSON.stringify({ c: "C1", t: "1.2", u: "U1" })} -->`;
  const sent: string[] = [];
  const fetchImpl = (async (u: any) => { sent.push(String(u)); return new Response(JSON.stringify({ ok: true }), { status: 200 }); }) as any;
  const out = harness("issues", labeled({ body: "x " + marker }), "write", { SLACK_BOT_TOKEN: "xoxb-1" });
  const dir = mkdtempSync(join(tmpdir(), "trg-")); const f = join(dir, "e.json"); writeFileSync(f, JSON.stringify(labeled({ body: "x " + marker })));
  await runAction({ run: ((c: string, a: string[]) => (c === "gh" && a[0] === "api" ? { code: 0, out: "write\n" } : { code: 0, out: "" })) as any, log: () => {}, root: dir, fetchImpl, agent: async () => ({ summary: "ok", stopped: "finished", touched: [] }), env: { GITHUB_EVENT_NAME: "issues", GITHUB_EVENT_PATH: f, GITHUB_REPOSITORY: "me/app", SYOK_BASE_URL: "https://x", SYOK_API_KEY: "k", SLACK_BOT_TOKEN: "xoxb-1" } });
  expect(sent.length).toBe(0); void out;
  const f2 = join(dir, "e2.json"); writeFileSync(f2, JSON.stringify(labeled({ body: "x " + marker, assoc: "MEMBER", author: "lau" })));
  await runAction({ run: ((c: string, a: string[]) => (c === "gh" && a[0] === "api" ? { code: 0, out: "write\n" } : { code: 0, out: "" })) as any, log: () => {}, root: dir, fetchImpl, agent: async () => ({ summary: "ok", stopped: "finished", touched: [] }), env: { GITHUB_EVENT_NAME: "issues", GITHUB_EVENT_PATH: f2, GITHUB_REPOSITORY: "me/app", SYOK_BASE_URL: "https://x", SYOK_API_KEY: "k", SLACK_BOT_TOKEN: "xoxb-1" } });
  expect(sent.length).toBe(1);
});

test("workflow template: label + slash triggers, no new secrets exposure", () => {
  expect(WORKFLOW).toContain("types: [opened, labeled]");
  expect(WORKFLOW).toContain("github.event.label.name == 'syok'");
  expect(WORKFLOW).toContain("'/syok'");
  expect(WORKFLOW).toContain("contains(github.event.comment.body || github.event.issue.body || '', '@syok')");
  expect(WORKFLOW).not.toMatch(/pull_request_target/);
  for (const line of WORKFLOW.split("\n")) if (line.includes("${{")) expect(/^\s*(if:|group:|SYOK_BASE_URL:|SYOK_API_KEY:|GH_TOKEN:|SLACK_BOT_TOKEN:|SLACK_CHANNELS:|DISCORD_BOT_TOKEN:|DISCORD_CHANNELS:|TELEGRAM_BOT_TOKEN:|TELEGRAM_CHATS:|TEAMS_WEBHOOK_URL:|TEAMS_CONVERSATION_ID:)/.test(line), line).toBe(true);
});
