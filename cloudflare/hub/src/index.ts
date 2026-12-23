// Syok hub: turns a signed Slack request (or any signed HTTP request) into a GitHub issue that starts with "@syok <task>".
// The GitHub workflow does the work. This Worker only checks who is asking and creates the issue. Web APIs only, no packages.
import { buildIssue, dedupeKey, isAllowed, isAllowedId, parseEvent, parseRepos, parseSlashCommand, parseTask, verifyHookSignature, verifySlackSignature } from "./core.ts";
import { discordDeferred, discordFollowupUrl, discordMessage, parseDiscordInteraction, verifyDiscordSignature } from "./discord.ts";
import { parseTelegramUpdate, verifyTelegramSecret } from "./telegram.ts";
import { parseTeamsMessage, teamsReply, verifyTeamsSignature } from "./teams.ts";
import { parseGitlabNote, verifyGitlabToken } from "./gitlab.ts";

interface KV { get(key: string): Promise<string | null>; put(key: string, value: string, opts?: { expirationTtl?: number }): Promise<void> }
export interface Env {
  SLACK_SIGNING_SECRET?: string; GITHUB_TOKEN?: string; GITHUB_REPOS?: string; ALLOWED_SLACK_USERS?: string; ALLOWED_CHANNELS?: string;
  SLACK_TEAM_ID?: string; SLACK_BOT_TOKEN?: string; HOOK_SECRET?: string; SEEN?: KV;
  DISCORD_PUBLIC_KEY?: string; ALLOWED_DISCORD_USERS?: string; TELEGRAM_WEBHOOK_SECRET?: string; TELEGRAM_BOT_TOKEN?: string; ALLOWED_TELEGRAM_USERS?: string; TEAMS_SECURITY_TOKEN?: string; ALLOWED_TEAMS_USERS?: string; GITLAB_WEBHOOK_TOKEN?: string; ALLOWED_GITLAB_USERS?: string;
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

async function discordJob(env: Env, c: { appId: string; token: string; channelId: string }, repo: string, task: string): Promise<void> {
  const url = await createIssue(env, repo, buildIssue({ task, source: "Discord", ...(c.channelId ? { chat: { kind: "discord" as const, conversation: c.channelId } } : {}) }));
  try { await fetch(discordFollowupUrl(c.appId, c.token), { method: "PATCH", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ content: url ? `Started: ${url}` : FAILED, allowed_mentions: { parse: [] } }) }); } catch { /* nothing more to do */ }
}

async function handleDiscord(env: Env, ctx: Ctx, raw: string): Promise<Response> {
  let payload: unknown;
  try { payload = JSON.parse(raw); } catch { return new Response("Bad request", { status: 400 }); }
  const p = parseDiscordInteraction(payload);
  if (p.kind === "ping") return json({ type: 1 });
  if (p.kind !== "command") return json(discordMessage("Syok does not know that command."));
  if (!isAllowedId(p.userId, env.ALLOWED_DISCORD_USERS)) return json(discordMessage(DENIED));
  const t = parseTask(p.text, { repos: parseRepos(env.GITHUB_REPOS) });
  if ("error" in t) return json(discordMessage(t.error === "empty" ? "Tell Syok what to do, for example: /syok fix the login bug" : "That repository is not on the list Syok may use."));
  if (!(await firstTime(env, p.interactionId ? `discord:${p.interactionId}` : null))) return json(discordDeferred());
  ctx.waitUntil(discordJob(env, p, t.repo, t.task));
  return json(discordDeferred());
}

async function telegramSend(env: Env, chatId: string, replyTo: number, text: string): Promise<void> {
  if (!env.TELEGRAM_BOT_TOKEN) return;
  try { await fetch(`https://api.telegram.org/bot${env.TELEGRAM_BOT_TOKEN}/sendMessage`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ chat_id: chatId, text, ...(replyTo ? { reply_parameters: { message_id: replyTo } } : {}), link_preview_options: { is_disabled: true } }) }); } catch { /* nothing more to do */ }
}
async function telegramJob(env: Env, c: { chatId: string; messageId: number }, repo: string, task: string): Promise<void> {
  const url = await createIssue(env, repo, buildIssue({ task, source: "Telegram", chat: { kind: "telegram", conversation: c.chatId, ...(c.messageId ? { message: String(c.messageId) } : {}) } }));
  await telegramSend(env, c.chatId, c.messageId, url ? `Started: ${url}` : FAILED);
}
async function handleTelegram(env: Env, ctx: Ctx, raw: string): Promise<Response> {
  const ok = new Response("", { status: 200 });
  let payload: unknown;
  try { payload = JSON.parse(raw); } catch { return ok; }
  const p = parseTelegramUpdate(payload);
  if (p.kind !== "command") return ok;
  if (!isAllowedId(p.userId, env.ALLOWED_TELEGRAM_USERS)) return ok; // default deny, and no answer to people who are not on the list
  // /syok@Bot is also stripped from the task text by parseTelegramUpdate; parseTask handles an optional leading owner/name.
  const t = parseTask(p.text, { repos: parseRepos(env.GITHUB_REPOS) });
  if ("error" in t) { ctx.waitUntil(telegramSend(env, p.chatId, p.messageId, t.error === "empty" ? "Tell Syok what to do, for example: /syok fix the login bug" : "That repository is not on the list Syok may use.")); return ok; }
  if (!(await firstTime(env, p.updateId || null))) return ok;
  ctx.waitUntil(telegramJob(env, p, t.repo, t.task));
  return ok;
}

/** Teams can send the same activity again. With the SEEN store the id is remembered for an hour (same as the other chats).
 * Without it, this Worker copy remembers the last 500 ids in memory. LIMIT: that memory belongs to one running copy of the Worker
 * and is lost when Cloudflare restarts it or runs another copy, so a resend that lands elsewhere can still start a second job. Add the SEEN store for full protection. */
const teamsMemory = new Set<string>();
async function teamsFirstTime(env: Env, id: string): Promise<boolean> {
  if (!id) return true;
  if (env.SEEN) return firstTime(env, `teams:${id}`);
  if (teamsMemory.has(id)) return false;
  teamsMemory.add(id);
  if (teamsMemory.size > 500) teamsMemory.delete(teamsMemory.values().next().value as string);
  return true;
}

/** GitLab note webhook: "/syok <task>" in a comment opens the same kind of GitHub issue as the other entrances. No answer goes back to GitLab. */
async function handleGitlab(env: Env, ctx: Ctx, raw: string): Promise<Response> {
  const ok = new Response("", { status: 200 });
  let payload: unknown;
  try { payload = JSON.parse(raw); } catch { return ok; }
  const p = parseGitlabNote(payload);
  if (p.kind !== "command") return ok;
  if (!p.userIds.some((id) => isAllowedId(id, env.ALLOWED_GITLAB_USERS))) return ok; // default deny: an empty list allows nobody
  const t = parseTask(p.text, { repos: parseRepos(env.GITHUB_REPOS) });
  if ("error" in t) return ok;
  if (!(await firstTime(env, p.noteId ? `gitlab:${p.noteId}` : null))) return ok;
  ctx.waitUntil(createIssue(env, t.repo, buildIssue({ task: t.task, source: "GitLab" })));
  return ok;
}

async function handleTeams(env: Env, raw: string): Promise<Response> {
  let payload: unknown;
  try { payload = JSON.parse(raw); } catch { return json(teamsReply("Bad request.")); }
  const p = parseTeamsMessage(payload);
  if (p.kind !== "command") return json(teamsReply("Syok does not understand that message."));
  if (!p.userIds.some((id) => isAllowedId(id, env.ALLOWED_TEAMS_USERS))) return json(teamsReply(DENIED));
  const t = parseTask(p.text, { repos: parseRepos(env.GITHUB_REPOS) });
  if ("error" in t) return json(teamsReply(t.error === "empty" ? "Tell Syok what to do, for example: @Syok fix the login bug" : "That repository is not on the list Syok may use."));
  if (!(await teamsFirstTime(env, p.activityId))) return new Response("", { status: 200 }); // a resend of an activity already handled
  const url = await createIssue(env, t.repo, buildIssue({ task: t.task, source: "Teams", ...(p.conversationId ? { chat: { kind: "teams" as const, conversation: p.conversationId } } : {}) }));
  return json(teamsReply(url ? `Started: ${url}` : FAILED));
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
    if (path === "/discord/interactions") {
      if (!env.DISCORD_PUBLIC_KEY) return new Response("Not found", { status: 404 });
      const raw = await req.text();
      const good = await verifyDiscordSignature({ publicKey: env.DISCORD_PUBLIC_KEY, timestamp: req.headers.get("x-signature-timestamp"), signature: req.headers.get("x-signature-ed25519"), body: raw, now: nowSec() });
      return good ? handleDiscord(env, ctx, raw) : new Response("Unauthorized", { status: 401 });
    }
    if (path === "/telegram/webhook") {
      if (!env.TELEGRAM_WEBHOOK_SECRET) return new Response("Not found", { status: 404 });
      if (!verifyTelegramSecret(env.TELEGRAM_WEBHOOK_SECRET, req.headers.get("x-telegram-bot-api-secret-token"))) return new Response("Unauthorized", { status: 401 });
      return handleTelegram(env, ctx, await req.text());
    }
    if (path === "/gitlab") {
      if (!env.GITLAB_WEBHOOK_TOKEN) return new Response("Not found", { status: 404 });
      if (!verifyGitlabToken(env.GITLAB_WEBHOOK_TOKEN, req.headers.get("x-gitlab-token"))) return new Response("Unauthorized", { status: 401 });
      return handleGitlab(env, ctx, await req.text());
    }
    if (path === "/teams/webhook") {
      if (!env.TEAMS_SECURITY_TOKEN) return new Response("Not found", { status: 404 });
      const raw = await req.text();
      return (await verifyTeamsSignature({ securityToken: env.TEAMS_SECURITY_TOKEN, authorization: req.headers.get("authorization"), body: raw })) ? handleTeams(env, raw) : new Response("Unauthorized", { status: 401 });
    }
    if (path !== "/slack/commands" && path !== "/slack/events") return new Response("Not found", { status: 404 });
    const raw = await req.text();
    const good = await verifySlackSignature({ signingSecret: env.SLACK_SIGNING_SECRET, timestamp: req.headers.get("x-slack-request-timestamp"), signature: req.headers.get("x-slack-signature"), body: raw, now: nowSec() });
    if (!good) return new Response("Unauthorized", { status: 401 });
    if (req.headers.get("x-slack-retry-num")) return new Response("", { status: 200 });
    return path === "/slack/commands" ? handleCommand(req, env, ctx, raw) : handleEvent(req, env, ctx, raw);
  },
};
