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
