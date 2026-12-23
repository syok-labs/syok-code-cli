import { test, expect } from "bun:test";
import { spawnSync } from "node:child_process";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { slackMarkerOf, slackText, postToSlack } from "../src/notify.ts";
import { runAction, WORKFLOW, type AgentOutcome } from "../src/action.ts";
import { realRun, type Run } from "../src/pr.ts";
import { tmpProject, tmpDir } from "./helpers.ts";

const mk = (o: any) => `@syok do it\n\n<!-- syok-slack:${JSON.stringify(o)} -->`;
test("marker: valid, none, malformed, evil, last wins", () => {
  expect(slackMarkerOf(mk({ c: "C123ABC", t: "1700000000.000100", u: "U123ABC" }))).toEqual({ channel: "C123ABC", ts: "1700000000.000100", user: "U123ABC" });
  expect(slackMarkerOf(mk({ c: "C1", t: "", u: "U1" }))).toEqual({ channel: "C1", ts: "", user: "U1" });
  expect(slackMarkerOf("@syok hi")).toBeNull();
  expect(slackMarkerOf("<!-- syok-slack:{not json} -->")).toBeNull();
  expect(slackMarkerOf(mk({ c: "C1/../x", t: "1.2", u: "U1" }))).toBeNull();
  expect(slackMarkerOf(mk({ c: "c1", t: "1.2", u: "U1" }))).toBeNull();
  expect(slackMarkerOf(mk({ c: "C1", t: "abc", u: "U1" }))).toBeNull();
  expect(slackMarkerOf(mk({ c: "C1", t: "1.2", u: "<!channel>" }))).toBeNull();
  expect(slackMarkerOf(mk({ c: 5, t: "1.2", u: "U1" }))).toBeNull();
  expect(slackMarkerOf(mk({ c: "C1", t: "1".repeat(25), u: "U1" }))).toBeNull();
  expect(slackMarkerOf(mk({ c: "C1", t: "1.1", u: "U1" }) + "\n" + mk({ c: "C2", t: "2.2", u: "U2" }))?.channel).toBe("C2");
  // the last marker is the one judged: a bad last marker is null even if an earlier one was fine
  expect(slackMarkerOf(mk({ c: "C1", t: "1.1", u: "U1" }) + "\n" + mk({ c: "bad!", t: "", u: "U1" }))).toBeNull();
});
test("text: first line, 600 chars, escaping, link", () => {
  const t = slackText({ ok: true, summary: "Done <!channel> <!here> <!everyone> <!subteam^S1> <@U1> <http://x|y> & more", url: "https://github.com/a/b/pull/1" });
  expect(t.split("\n")[0]).toBe("Finished"); expect(t.endsWith("https://github.com/a/b/pull/1")).toBe(true);
  expect(t).not.toContain("<"); expect(t).not.toContain(">"); expect(t).toContain("&lt;!channel&gt;"); expect(t).toContain("&lt;!subteam^S1&gt;"); expect(t).toContain("&amp; more");
  expect(slackText({ ok: false, summary: "x", url: "u" }).split("\n")[0]).toBe("Not finished");
  const long = slackText({ ok: true, summary: "a".repeat(2000), url: "" }); expect(long.split("\n")[1]!.length).toBeLessThanOrEqual(603);
});
test("postToSlack: request shape, thread_ts only when set, never throws, token never returned", async () => {
  const calls: any[] = [];
  const f = (async (url: string, init: any) => { calls.push({ url, init, body: JSON.parse(init.body) }); return new Response(JSON.stringify({ ok: true }), { status: 200 }); }) as any;
  expect(await postToSlack({ token: "xoxb-SECRET", channel: "C1", ts: "1.2", text: "hi", fetchImpl: f })).toEqual({ ok: true });
  expect(calls[0].url).toBe("https://slack.com/api/chat.postMessage"); expect(calls[0].init.method).toBe("POST"); expect(calls[0].init.headers.authorization).toBe("Bearer xoxb-SECRET");
  expect(calls[0].body).toEqual({ channel: "C1", thread_ts: "1.2", text: "hi", unfurl_links: false, unfurl_media: false });
  await postToSlack({ token: "t", channel: "C1", ts: "", text: "hi", fetchImpl: f }); expect("thread_ts" in calls[1].body).toBe(false);
  const bad = await postToSlack({ token: "xoxb-SECRET", channel: "C1", text: "x", fetchImpl: (async () => new Response(JSON.stringify({ ok: false, error: "channel_not_found xoxb-SECRET" }))) as any });
  expect(bad.ok).toBe(false); expect(JSON.stringify(bad)).not.toContain("xoxb-SECRET");
  const boom = await postToSlack({ token: "xoxb-SECRET", channel: "C1", text: "x", fetchImpl: (async () => { throw new Error("connect failed for Bearer xoxb-SECRET"); }) as any });
  expect(boom.ok).toBe(false); expect(JSON.stringify(boom)).not.toContain("xoxb-SECRET");
  const html = await postToSlack({ token: "t", channel: "C1", text: "x", fetchImpl: (async () => new Response("<html>", { status: 502 })) as any }); expect(html).toEqual({ ok: false, error: "HTTP 502" });
});
test("the workflow template passes the secret", () => { expect(WORKFLOW).toContain("SLACK_BOT_TOKEN: ${{ secrets.SLACK_BOT_TOKEN }}"); });

// ---- the job wiring ----
const git = (cwd: string, ...a: string[]) => { const r = spawnSync("git", ["-c", "user.name=t", "-c", "user.email=t@t", ...a], { cwd, encoding: "utf8" }); if (r.status !== 0) throw new Error(r.stderr); return r.stdout.trim(); };
async function job(ev: any, name: string, env: Record<string, string>, fetchImpl: any, agent?: () => AgentOutcome) {
  const remote = tmpDir("remote-"); git(remote, "init", "-q", "--bare");
  const work = tmpProject({ "a.js": "1\n" }); git(work, "init", "-q"); git(work, "add", "-A"); git(work, "commit", "-qm", "f"); git(work, "branch", "-M", "main"); git(work, "remote", "add", "origin", remote); git(work, "push", "-q", "-u", "origin", "main");
  const evFile = join(tmpDir("ev-"), "e.json"); writeFileSync(evFile, JSON.stringify(ev)); const logs: string[] = [];
  const run: Run = (c, a, cwd) => c !== "gh" ? realRun(c, a, cwd) : a[0] === "pr" && a[1] === "view" ? { code: 0, out: "false" } : { code: 0, out: "" };
  const res = await runAction({ run, log: (s) => logs.push(s), root: work, env: { GITHUB_EVENT_NAME: name, GITHUB_EVENT_PATH: evFile, GITHUB_REPOSITORY: "me/app", SYOK_BASE_URL: "https://x", SYOK_API_KEY: "k", ...env }, fetchImpl, agent: async () => (agent ? agent() : { summary: "All good.", stopped: "answered", touched: [] }) });
  return { res, logs };
}
const issueOpened = (body: string) => ({ action: "opened", issue: { number: 5, title: "T", body, user: { login: "lau" }, author_association: "OWNER" } });
const comment = (issueBody: string, body = "@syok again") => ({ action: "created", comment: { id: 9, body, user: { login: "lau", type: "User" }, author_association: "OWNER" }, issue: { number: 5, title: "T", body: issueBody, user: { login: "lau" } } });
const M = mk({ c: "C123ABC", t: "1700000000.000100", u: "U123ABC" });
function fake(ok = true) { const calls: any[] = []; const f = (async (u: string, i: any) => { calls.push(JSON.parse(i.body)); return new Response(JSON.stringify(ok ? { ok: true } : { ok: false, error: "invalid_auth" })); }) as any; return { calls, f }; }

test("job: a new issue with a marker and a token gets one Slack reply in the thread", async () => {
  const s = fake(); const { res } = await job(issueOpened(M), "issues", { SLACK_BOT_TOKEN: "xoxb-1" }, s.f);
  expect(res.code).toBe(0); expect(s.calls.length).toBe(1);
  expect(s.calls[0]).toMatchObject({ channel: "C123ABC", thread_ts: "1700000000.000100" }); expect(s.calls[0].text.split("\n")[0]).toBe("Finished"); expect(s.calls[0].text).toContain("All good.");
  expect(s.calls[0].text).toContain("https://github.com/me/app/issues/5");
});
test("job: marker in the issue body on a comment event; not-finished when the job did not finish", async () => {
  const s = fake(); await job(comment(M), "issue_comment", { SLACK_BOT_TOKEN: "xoxb-1" }, s.f, () => ({ summary: "Stuck.", stopped: "stuck", touched: [] }));
  expect(s.calls[0].text.split("\n")[0]).toBe("Not finished");
});
test("job: no reply without token (also empty), without marker, outside SLACK_CHANNELS, or with a marker only in a comment", async () => {
  for (const [ev, name, env] of [[issueOpened(M), "issues", {}], [issueOpened(M), "issues", { SLACK_BOT_TOKEN: "" }], [issueOpened("@syok hi"), "issues", { SLACK_BOT_TOKEN: "t" }], [issueOpened(M), "issues", { SLACK_BOT_TOKEN: "t", SLACK_CHANNELS: "C999" }], [comment("plain", "@syok x\n" + M), "issue_comment", { SLACK_BOT_TOKEN: "t" }]] as any[]) {
    const s = fake(); await job(ev, name, env, s.f); expect(s.calls.length).toBe(0);
  }
  const s = fake(); await job(issueOpened(M), "issues", { SLACK_BOT_TOKEN: "t", SLACK_CHANNELS: "C1, C123ABC" }, s.f); expect(s.calls.length).toBe(1);
});
test("job: a failed or throwing Slack post is logged without the token and never fails the job", async () => {
  const s = fake(false); const a = await job(issueOpened(M), "issues", { SLACK_BOT_TOKEN: "xoxb-SECRET" }, s.f);
  expect(a.res.code).toBe(0); expect(a.logs.join("\n")).toContain("Could not reply in Slack: invalid_auth"); expect(a.logs.join("\n")).not.toContain("xoxb-SECRET");
  const b = await job(issueOpened(M), "issues", { SLACK_BOT_TOKEN: "xoxb-SECRET" }, (async () => { throw new Error("down xoxb-SECRET"); }) as any);
  expect(b.res.code).toBe(0); expect(b.logs.join("\n")).not.toContain("xoxb-SECRET");
});
