// Microsoft Teams outgoing webhook. Teams signs the raw body: header "Authorization: HMAC <base64>", where the value is
// base64(HMAC-SHA256(key = base64-decoded security token, message = raw body)).
import { timingSafeEqual } from "./core.ts";

const b64Bytes = (s: string): Uint8Array | null => {
  try { const bin = atob(s); const out = new Uint8Array(bin.length); for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i); return out; } catch { return null; }
};
const toB64 = (b: Uint8Array) => { let s = ""; for (const x of b) s += String.fromCharCode(x); return btoa(s); };

export async function verifyTeamsSignature(a: { securityToken: string | undefined; authorization: string | null | undefined; body: string }): Promise<boolean> {
  try {
    if (!a.securityToken || typeof a.authorization !== "string" || typeof a.body !== "string") return false;
    const m = /^HMAC ([A-Za-z0-9+/]+={0,2})$/.exec(a.authorization.trim());
    const keyBytes = b64Bytes(a.securityToken);
    if (!m || !keyBytes || keyBytes.length === 0) return false;
    const key = await crypto.subtle.importKey("raw", keyBytes, { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
    const sig = new Uint8Array(await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(a.body)));
    return timingSafeEqual(toB64(sig), m[1]!);
  } catch { return false; }
}

export type TeamsParsed = { kind: "command"; userIds: string[]; text: string; activityId: string; conversationId: string } | { kind: "ignore" };
/** The person's ids: aadObjectId (a GUID) and the Teams id; either one on the allow-list is enough. The <at>Syok</at> mention and HTML are removed. */
export function parseTeamsMessage(j: any): TeamsParsed {
  const ignore: TeamsParsed = { kind: "ignore" };
  if (!j || j.type !== "message" || typeof j.text !== "string") return ignore;
  const ids = [j.from?.aadObjectId, j.from?.id].map((x: unknown) => String(x ?? "")).filter((x: string) => /^[A-Za-z0-9:._@-]{1,200}$/.test(x));
  if (ids.length === 0) return ignore;
  const text = j.text.replace(/<at>[^<]*<\/at>/gi, " ").replace(/<[^>]+>/g, " ").replace(/&nbsp;/g, " ").replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&amp;/g, "&").replace(/\s+/g, " ").trim();
  const okId = (x: unknown) => typeof x === "string" && /^[A-Za-z0-9:._@;=-]{1,200}$/.test(x) ? x : "";
  return { kind: "command", userIds: ids, text, activityId: okId(j.id), conversationId: okId(j.conversation?.id) };
}
export const teamsReply = (text: string) => ({ type: "message", text: text.slice(0, 1500) });
