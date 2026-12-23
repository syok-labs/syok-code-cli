// Syok hub: turns a signed Slack request (or any signed HTTP request) into a GitHub issue that starts with "@syok <task>".
// The GitHub workflow does the work. This Worker only checks who is asking and creates the issue. Web APIs only, no packages.
import { buildIssue, dedupeKey, isAllowed, parseEvent, parseRepos, parseSlashCommand, parseTask, verifyHookSignature, verifySlackSignature } from "./core.ts";

interface KV { get(key: string): Promise<string | null>; put(key: string, value: string, opts?: { expirationTtl?: number }): Promise<void> }
export interface Env {
  SLACK_SIGNING_SECRET?: string; GITHUB_TOKEN?: string; GITHUB_REPOS?: string; ALLOWED_SLACK_USERS?: string; ALLOWED_CHANNELS?: string;
  SLACK_TEAM_ID?: string; SLACK_BOT_TOKEN?: string; HOOK_SECRET?: string; SEEN?: KV;
}
interface Ctx { waitUntil(p: Promise<unknown>): void }

const json = (data: unknown, status = 200) => new Response(JSON.stringify(data), { status, headers: { "content-type": "application/json" } });
const ephemeral = (text: string) => json({ response_type: "ephemeral", text });
const nowSec = () => Math.floor(Date.now() / 1000);
const DENIED = "You are not allowed to use Syok here.";
const FAILED = "Syok could not start the job. Please try again later or ask the person who runs the hub.";

/** Create the issue. Returns the issue address, or null on any failure. Never exposes the token or GitHub's answer. */
async function createIssue(env: Env, repo: string, issue: { title: string; body: string }): Promise<string | null> {
  try {
    const r = await fetch(`https://api.github.com/repos/${repo}/issues`, {
      method: "POST",
      headers: { Authorization: `Bearer ${env.GITHUB_TOKEN}`, Accept: "application/vnd.github+json", "X-GitHub-Api-Version": "2022-11-28", "User-Agent": "syok-hub", "Content-Type": "application/json" },
      body: JSON.stringify(issue),
    });
    if (r.status !== 201) return null;
    const j: any = await r.json();
    return typeof j?.html_url === "string" && j.html_url.startsWith("https://github.com/") ? j.html_url : null;
  } catch { return null; }
}

/** Post a message with the bot token. Returns the message's ts when Slack accepts it. */
async function postMessage(env: Env, body: Record<string, string>): Promise<string | null> {
  if (!env.SLACK_BOT_TOKEN) return null;
  try {
    const r = await fetch("https://slack.com/api/chat.postMessage", {
      method: "POST",
      headers: { Authorization: `Bearer ${env.SLACK_BOT_TOKEN}`, "Content-Type": "application/json; charset=utf-8" },
      body: JSON.stringify(body),
    });
    const j: any = await r.json();
    return j?.ok && typeof j.ts === "string" ? j.ts : null;
  } catch { return null; }
}

async function replyToUrl(url: string, text: string): Promise<void> {
  if (!/^https:\/\/hooks\.slack\.com\//.test(url)) return;
  try { await fetch(url, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ response_type: "ephemeral", text }) }); } catch { /* nothing more to do */ }
}

/** True the first time a key is seen. Without the SEEN binding every request counts as new. */
async function firstTime(env: Env, key: string | null): Promise<boolean> {
  if (!env.SEEN || !key) return true;
  try {
    if (await env.SEEN.get(key)) return false;
    await env.SEEN.put(key, "1", { expirationTtl: 3600 });
  } catch { /* a KV problem must not stop the job */ }
  return true;
}

async function slashJob(env: Env, c: ReturnType<typeof parseSlashCommand>, repo: string, task: string): Promise<void> {
  let ts = "";
  if (env.SLACK_BOT_TOKEN) ts = (await postMessage(env, { channel: c.channelId, text: `<@${c.userId}> started a Syok job.` })) ?? "";
  const url = await createIssue(env, repo, buildIssue({ task, slack: { channel: c.channelId, ts, user: c.userId } }));
  const text = url ? `Started: ${url}` : FAILED;
  if (ts) await postMessage(env, { channel: c.channelId, thread_ts: ts, text });
  else await replyToUrl(c.responseUrl, text);
}

async function eventJob(env: Env, e: Extract<ReturnType<typeof parseEvent>, { kind: "mention" }>, repo: string, task: string): Promise<void> {
  const url = await createIssue(env, repo, buildIssue({ task, slack: { channel: e.channelId, ts: e.ts, user: e.userId } }));
  await postMessage(env, { channel: e.channelId, thread_ts: e.threadTs, text: url ? `Started: ${url}` : FAILED });
}

async function handleCommand(req: Request, env: Env, ctx: Ctx, raw: string): Promise<Response> {
  const c = parseSlashCommand(raw);
  if (!isAllowed(c, env)) return ephemeral(DENIED);
  const t = parseTask(c.text, { repos: parseRepos(env.GITHUB_REPOS) });
  if ("error" in t) return ephemeral(t.error === "empty" ? "Tell Syok what to do, for example: /syok fix the login bug" : "That repository is not on the list Syok may use.");
  if (!(await firstTime(env, dedupeKey({ triggerId: c.triggerId })))) return ephemeral("Starting…");
  ctx.waitUntil(slashJob(env, c, t.repo, t.task));
  return ephemeral("Starting…");
}

async function handleEvent(req: Request, env: Env, ctx: Ctx, raw: string): Promise<Response> {
  let payload: unknown;
  try { payload = JSON.parse(raw); } catch { return new Response("", { status: 200 }); }
  const e = parseEvent(payload);
  if (e.kind === "challenge") return new Response(e.challenge, { status: 200, headers: { "content-type": "text/plain" } });
  const ok = new Response("", { status: 200 });
  if (e.kind !== "mention") return ok;
  if (!isAllowed(e, env)) return ok;
  const t = parseTask(e.text, { repos: parseRepos(env.GITHUB_REPOS) });
  if ("error" in t) {
    ctx.waitUntil(postMessage(env, { channel: e.channelId, thread_ts: e.threadTs, text: t.error === "empty" ? "Tell Syok what to do after the mention." : "That repository is not on the list Syok may use." }));
    return ok;
  }
  if (!(await firstTime(env, dedupeKey({ eventId: e.eventId })))) return ok;
  ctx.waitUntil(eventJob(env, e, t.repo, t.task));
  return ok;
}

async function handleHook(req: Request, env: Env, raw: string): Promise<Response> {
  const good = await verifyHookSignature({ secret: env.HOOK_SECRET, timestamp: req.headers.get("x-syok-timestamp"), signature: req.headers.get("x-syok-signature"), body: raw, now: nowSec() });
  if (!good) return json({ ok: false, error: "unauthorized" }, 401);
  let data: any;
  try { data = JSON.parse(raw); } catch { return json({ ok: false, error: "bad json" }, 400); }
  const t = parseTask(`${typeof data?.repo === "string" ? data.repo + " " : ""}${typeof data?.task === "string" ? data.task : ""}`, { repos: parseRepos(env.GITHUB_REPOS) });
  if ("error" in t) return json({ ok: false, error: t.error }, 400);
  const url = await createIssue(env, t.repo, buildIssue({ task: t.task }));
  return url ? json({ ok: true, issue_url: url }) : json({ ok: false, error: "could not create the issue" }, 502);
}

export default {
  async fetch(req: Request, env: Env, ctx: Ctx): Promise<Response> {
    const path = new URL(req.url).pathname;
    if (req.method === "GET" && path === "/") return new Response("Syok hub is running", { headers: { "content-type": "text/plain" } });
    if (req.method !== "POST") return new Response("Not found", { status: 404 });
    if (path === "/hook") {
      if (!env.HOOK_SECRET) return new Response("Not found", { status: 404 });
      return handleHook(req, env, await req.text());
    }
    if (path !== "/slack/commands" && path !== "/slack/events") return new Response("Not found", { status: 404 });
    const raw = await req.text();
    const good = await verifySlackSignature({ signingSecret: env.SLACK_SIGNING_SECRET, timestamp: req.headers.get("x-slack-request-timestamp"), signature: req.headers.get("x-slack-signature"), body: raw, now: nowSec() });
    if (!good) return new Response("Unauthorized", { status: 401 });
    if (req.headers.get("x-slack-retry-num")) return new Response("", { status: 200 });
    return path === "/slack/commands" ? handleCommand(req, env, ctx, raw) : handleEvent(req, env, ctx, raw);
  },
};
