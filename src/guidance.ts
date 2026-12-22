// Y16 (Syok Bot plan v4, Phase 20): "syok guidance" prints the Syok Bot guidance file: Syok Bot's names, limits and always-ask
// rules, for writing instructions, skills and routines. It is the same text as the "Download" in Syok Bot settings: both take
// the router's answer (GET /v1/syokbot-guidance -> {name, version, sha256, body}), check its sha256, and give exactly `body`.
import { createHash } from "node:crypto";
import { writeFileSync } from "node:fs";
import { join } from "node:path";

export const DEFAULT_URL = "https://syok-ai-router.hosehmanagement.workers.dev/v1/syokbot-guidance";
const BAD = "The guidance file could not be checked, so it was not used. Try again in a moment.";
export async function getGuidance(o: { fetchImpl?: typeof fetch; env?: Record<string, string | undefined>; saveDir?: string } = {}): Promise<{ ok: boolean; text: string; message: string; file?: string }> {
  const url = (o.env ?? process.env).SYOK_GUIDANCE_URL || DEFAULT_URL;
  if (!/^https:\/\//.test(url)) return { ok: false, text: "", message: "SYOK_GUIDANCE_URL must start with https://." };
  let f: { name?: unknown; sha256?: unknown; body?: unknown };
  try { const r = await (o.fetchImpl ?? fetch)(url); if (!r.ok) return { ok: false, text: "", message: BAD }; f = await r.json(); } catch { return { ok: false, text: "", message: BAD }; }
  if (typeof f?.body !== "string" || typeof f.sha256 !== "string" || createHash("sha256").update(f.body, "utf8").digest("hex") !== f.sha256) return { ok: false, text: "", message: BAD };
  if (o.saveDir) {
    const name = typeof f.name === "string" && /^[a-z0-9-]+\.md$/.test(f.name) ? f.name : "syok-bot-guidance.md";
    const file = join(o.saveDir, name); writeFileSync(file, f.body);
    return { ok: true, text: f.body, message: `Saved ${file}.`, file };
  }
  return { ok: true, text: f.body, message: "" };
}
