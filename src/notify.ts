// Slack reply for the "@syok" GitHub job. Pure functions; nothing here throws.
// A Slack bridge opens the issue and puts a marker in its body: <!-- syok-slack:{"c":"C123","t":"1700000000.000100","u":"U123"} -->
export interface SlackMarker { channel: string; ts: string; user: string }

/** The LAST marker in the text, or null when there is none or any field is not in the allowed shape. */
export function slackMarkerOf(issueBody: string): SlackMarker | null {
  const all = [...String(issueBody || "").matchAll(/<!--\s*syok-slack:(\{[^]*?\})\s*-->/g)];
  const last = all[all.length - 1]; if (!last) return null;
  let j: any; try { j = JSON.parse(last[1]!); } catch { return null; }
  if (!j || typeof j !== "object") return null;
  const { c, t, u } = j as { c?: unknown; t?: unknown; u?: unknown };
  if (typeof c !== "string" || !/^[A-Z0-9]{1,20}$/.test(c)) return null;
  if (typeof t !== "string" || !/^[0-9.]{0,24}$/.test(t)) return null;
  if (typeof u !== "string" || !/^[A-Z0-9]{1,20}$/.test(u)) return null;
  return { channel: c, ts: t, user: u };
}

/** Slack's required escaping: & < > become entities, so <!channel>, <!here>, <@U1> and <http://x|y> stay plain text. */
export const slackEscape = (s: string): string => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");

/** A short plain message: Finished / Not finished, at most 600 characters of the summary, then the link. */
export function slackText(o: { ok: boolean; summary: string; url?: string }): string {
  const summary = String(o.summary || "").replace(/\s+\n/g, "\n").trim();
  const cut = summary.length > 600 ? summary.slice(0, 600).trimEnd() + "..." : summary;
  return [o.ok ? "Finished" : "Not finished", cut ? slackEscape(cut) : "", o.url ? slackEscape(o.url) : ""].filter(Boolean).join("\n");
}

/** Posts one message. Never throws; the result never contains the token. */
export async function postToSlack(o: { token: string; channel: string; ts?: string; text: string; fetchImpl?: typeof fetch }): Promise<{ ok: boolean; error?: string }> {
  const scrub = (s: string) => (o.token ? s.split(o.token).join("***") : s);
  try {
    const f = o.fetchImpl || fetch;
    const res = await f("https://slack.com/api/chat.postMessage", { method: "POST", headers: { "content-type": "application/json; charset=utf-8", authorization: "Bearer " + o.token }, body: JSON.stringify({ channel: o.channel, ...(o.ts ? { thread_ts: o.ts } : {}), text: o.text, unfurl_links: false, unfurl_media: false }) });
    let j: any = null; try { j = await res.json(); } catch {}
    if (j && j.ok === true) return { ok: true };
    return { ok: false, error: scrub(String(j?.error || "HTTP " + res.status).slice(0, 200)) };
  } catch (e: any) { return { ok: false, error: scrub(String(e?.message || e).slice(0, 200)) }; }
}

// ---- Replies for Discord, Telegram and Teams (0.27.0) ----
// The hub puts a marker in the issue body: <!-- syok-chat:{"k":"telegram","c":"-100123","m":"55"} -->
//   k = which chat (discord | telegram | teams), c = the conversation id, m = the message to answer (Telegram only).
// The job answers ONLY in the conversation named by that marker. Tokens come from the job's environment and are never printed.
export type ChatKind = "discord" | "telegram" | "teams";
export interface ChatMarker { kind: ChatKind; conversation: string; message: string }

/** The LAST chat marker in the text, or null when there is none or a field is not in the allowed shape. */
export function chatMarkerOf(issueBody: string): ChatMarker | null {
  const all = [...String(issueBody || "").matchAll(/<!--\s*syok-chat:(\{[^]*?\})\s*-->/g)];
  const last = all[all.length - 1]; if (!last) return null;
  let j: any; try { j = JSON.parse(last[1]!); } catch { return null; }
  if (!j || typeof j !== "object") return null;
  const { k, c, m } = j as { k?: unknown; c?: unknown; m?: unknown };
  if (k !== "discord" && k !== "telegram" && k !== "teams") return null;
  if (typeof c !== "string") return null;
  const msg = m === undefined ? "" : m;
  if (typeof msg !== "string" || !/^\d{0,20}$/.test(msg)) return null;
  if (k === "discord" && !/^\d{1,25}$/.test(c)) return null;
  if (k === "telegram" && !/^-?\d{1,20}$/.test(c)) return null;
  if (k === "teams" && !/^[A-Za-z0-9:._@;=-]{1,200}$/.test(c)) return null;
  return { kind: k, conversation: c, message: msg };
}

/** A short plain message for chats that do not escape (Discord and Teams show it as text; Discord also gets allowed_mentions off). */
export function chatText(o: { ok: boolean; summary: string; url?: string }): string {
  const summary = String(o.summary || "").replace(/\s+\n/g, "\n").trim();
  const cut = summary.length > 600 ? summary.slice(0, 600).trimEnd() + "..." : summary;
  return [o.ok ? "Finished" : "Not finished", cut, o.url || ""].filter(Boolean).join("\n").slice(0, 1500);
}

async function postJson(o: { url: string; headers: Record<string, string>; body: unknown; secrets: string[]; fetchImpl?: typeof fetch }): Promise<{ ok: boolean; error?: string }> {
  const scrub = (s: string) => o.secrets.filter(Boolean).reduce((x, k) => x.split(k).join("***"), s);
  try {
    const res = await (o.fetchImpl || fetch)(o.url, { method: "POST", headers: { "content-type": "application/json", ...o.headers }, body: JSON.stringify(o.body) });
    if (res.status >= 200 && res.status < 300) return { ok: true };
    return { ok: false, error: scrub("HTTP " + res.status) };
  } catch (e: any) { return { ok: false, error: scrub(String(e?.message || e).slice(0, 200)) }; }
}

/** Discord: a bot message in the channel. Mentions are switched off, so the text cannot ping anyone. */
export const postToDiscord = (o: { token: string; channel: string; text: string; fetchImpl?: typeof fetch }) =>
  postJson({ url: `https://discord.com/api/v10/channels/${o.channel}/messages`, headers: { authorization: "Bot " + o.token }, body: { content: o.text.slice(0, 1900), allowed_mentions: { parse: [] } }, secrets: [o.token], ...(o.fetchImpl ? { fetchImpl: o.fetchImpl } : {}) });

/** Telegram: plain text (no parse mode, so nothing is read as markup), as a reply to the message that started the job. */
export const postToTelegram = (o: { token: string; chat: string; message: string; text: string; fetchImpl?: typeof fetch }) =>
  postJson({ url: `https://api.telegram.org/bot${o.token}/sendMessage`, headers: {}, body: { chat_id: o.chat, text: o.text.slice(0, 3800), ...(o.message ? { reply_parameters: { message_id: +o.message, allow_sending_without_reply: true } } : {}), link_preview_options: { is_disabled: true } }, secrets: [o.token], ...(o.fetchImpl ? { fetchImpl: o.fetchImpl } : {}) });

/** The only hosts a Teams "incoming webhook" address may have. The address itself is a secret (it holds a key), so it is never logged. */
export const teamsWebhookOk = (u: string): boolean => { try { const x = new URL(u); return x.protocol === "https:" && /(^|\.)(webhook\.office\.com|logic\.azure\.com|powerplatform\.com|office\.com)$/i.test(x.hostname); } catch { return false; } };
/** Teams: an incoming-webhook / Workflows address posts into ONE conversation. */
export const postToTeams = (o: { webhookUrl: string; text: string; fetchImpl?: typeof fetch }) =>
  teamsWebhookOk(o.webhookUrl) ? postJson({ url: o.webhookUrl, headers: {}, body: { type: "message", text: o.text.slice(0, 1500) }, secrets: [o.webhookUrl], ...(o.fetchImpl ? { fetchImpl: o.fetchImpl } : {}) }) : Promise.resolve({ ok: false, error: "the Teams webhook address is not an allowed https address" });
