// Discord interactions endpoint (slash command). Pure helpers; web APIs only.
// Discord signs every request with Ed25519: signature over (timestamp + raw body), checked with the app's public key.
import { MAX_AGE_SECONDS } from "./core.ts";

const hexBytes = (h: string): Uint8Array | null => {
  if (typeof h !== "string" || h.length % 2 !== 0 || !/^[0-9a-fA-F]+$/.test(h)) return null;
  const out = new Uint8Array(h.length / 2);
  for (let i = 0; i < out.length; i++) out[i] = parseInt(h.slice(i * 2, i * 2 + 2), 16);
  return out;
};

export interface DiscordSigArgs { publicKey: string | undefined; timestamp: string | null | undefined; signature: string | null | undefined; body: string; now: number }
/** Ed25519 check with WebCrypto. The timestamp must be fresh (300 s) so a captured request cannot be replayed later. Never throws. */
export async function verifyDiscordSignature(a: DiscordSigArgs): Promise<boolean> {
  try {
    if (!a.publicKey || typeof a.signature !== "string" || typeof a.body !== "string") return false;
    if (typeof a.timestamp !== "string" || !/^\d{1,12}$/.test(a.timestamp) || Math.abs(a.now - Number(a.timestamp)) > MAX_AGE_SECONDS) return false;
    const pk = hexBytes(a.publicKey), sig = hexBytes(a.signature);
    if (!pk || pk.length !== 32 || !sig || sig.length !== 64) return false;
    const key = await crypto.subtle.importKey("raw", pk, { name: "Ed25519" }, false, ["verify"]);
    return await crypto.subtle.verify({ name: "Ed25519" }, key, sig, new TextEncoder().encode(a.timestamp + a.body));
  } catch { return false; }
}

export type DiscordParsed =
  | { kind: "ping" }
  | { kind: "command"; userId: string; interactionId: string; appId: string; token: string; channelId: string; text: string }
  | { kind: "ignore" };
/** The /syok command: one string option (any name) holds the task. Type 1 = ping, type 2 = application command. */
export function parseDiscordInteraction(j: any): DiscordParsed {
  const ignore: DiscordParsed = { kind: "ignore" };
  if (!j || typeof j !== "object") return ignore;
  if (j.type === 1) return { kind: "ping" };
  if (j.type !== 2 || !j.data || String(j.data.name || "").toLowerCase() !== "syok") return ignore;
  const userId = String(j.member?.user?.id ?? j.user?.id ?? "");
  if (!/^\d{1,25}$/.test(userId)) return ignore;
  if (j.member?.user?.bot || j.user?.bot) return ignore;
  const opt = Array.isArray(j.data.options) ? j.data.options.find((o: any) => o && typeof o.value === "string") : null;
  const appId = String(j.application_id ?? ""), token = String(j.token ?? "");
  if (!/^\d{1,25}$/.test(appId) || !/^[A-Za-z0-9._-]{1,500}$/.test(token)) return ignore;
  const channelId = /^\d{1,25}$/.test(String(j.channel_id ?? "")) ? String(j.channel_id) : "";
  return { kind: "command", userId, interactionId: String(j.id ?? ""), appId, token, channelId, text: opt ? String(opt.value) : "" };
}

/** The address that edits the "thinking..." answer. Only Discord's own host; the ids were checked by parseDiscordInteraction. */
export const discordFollowupUrl = (appId: string, token: string) => `https://discord.com/api/v10/webhooks/${appId}/${token}/messages/@original`;
/** type 5 = deferred answer; flags 64 = only the person who asked sees it. */
export const discordDeferred = () => ({ type: 5, data: { flags: 64 } });
export const discordMessage = (content: string) => ({ type: 4, data: { content: content.slice(0, 1900), flags: 64, allowed_mentions: { parse: [] as string[] } } });
