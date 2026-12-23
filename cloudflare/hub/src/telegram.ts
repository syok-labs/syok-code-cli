// Telegram bot webhook. Telegram sends the secret you chose in setWebhook (secret_token) in a header on every request.
import { timingSafeEqual } from "./core.ts";

/** Constant-time compare of the header with TELEGRAM_WEBHOOK_SECRET. No secret set = nothing passes. */
export function verifyTelegramSecret(secret: string | undefined, header: string | null | undefined): boolean {
  if (!secret || typeof header !== "string" || header === "") return false;
  return timingSafeEqual(secret, header);
}

export type TelegramParsed = { kind: "command"; userId: string; chatId: string; messageId: number; updateId: string; text: string } | { kind: "ignore" };
/** A text message that starts with /syok (or /syok@YourBot) from a person. Edits, bots, channel posts and everything else are ignored. */
export function parseTelegramUpdate(j: any): TelegramParsed {
  const ignore: TelegramParsed = { kind: "ignore" };
  const m = j?.message;
  if (!m || typeof m !== "object" || typeof m.text !== "string" || !m.from || m.from.is_bot) return ignore;
  const userId = typeof m.from.id === "number" || typeof m.from.id === "string" ? String(m.from.id) : "";
  const chatId = typeof m.chat?.id === "number" || typeof m.chat?.id === "string" ? String(m.chat.id) : "";
  if (!/^\d{1,20}$/.test(userId) || !/^-?\d{1,20}$/.test(chatId)) return ignore;
  const c = /^\s*\/syok(?:@[A-Za-z0-9_]{1,64})?(?![A-Za-z0-9_-])/i.exec(m.text);
  if (!c) return ignore;
  return { kind: "command", userId, chatId, messageId: Number.isInteger(m.message_id) ? m.message_id : 0, updateId: j.update_id !== undefined ? `tg:${j.update_id}` : "", text: m.text.slice(c[0].length).trim() };
}
