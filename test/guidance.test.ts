// Y16 (Syok Bot plan v4, Phase 20), fixed text: "Guidance: the Syok Code CLI command and the downloadable file produce the
// same text; it contains the names, limits and always-ask rules; a routine created by following it passes the same dry run."
// CLI half: `syok guidance` prints (or with --save writes) EXACTLY the router's body after checking its sha256. The fixture is
// the router's real answer; syok-ai-web's download test uses the same fixture. Written before src/guidance.ts. Never loosen.
import { test, expect } from "bun:test";
import { readFileSync, mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createHash } from "node:crypto";
import * as G from "../src/guidance.ts";

const FIX = JSON.parse(readFileSync(join(import.meta.dir, "fixtures", "syokbot-guidance.json"), "utf8"));
const fake = (body: unknown, seen: string[] = []) => (async (u: string | URL) => { seen.push(String(u)); return new Response(JSON.stringify(body), { status: 200 }); }) as unknown as typeof fetch;

test("Y16 the fixture is the router's real answer (sha256 of exactly its body)", () => {
  expect(createHash("sha256").update(FIX.body, "utf8").digest("hex")).toBe(FIX.sha256);
});
test("Y16 syok guidance gives exactly the body, from the one guidance address", async () => {
  const seen: string[] = [];
  const r = await G.getGuidance({ fetchImpl: fake(FIX, seen), env: {} });
  expect(r.ok).toBe(true); expect(r.text).toBe(FIX.body);
  expect(seen).toEqual([G.DEFAULT_URL]); expect(G.DEFAULT_URL).toMatch(/^https:\/\/.+\/v1\/syokbot-guidance$/);
});
test("Y16 --save writes the same bytes as the download (file name from the server)", async () => {
  const dir = mkdtempSync(join(tmpdir(), "syok-guid-"));
  const r = await G.getGuidance({ fetchImpl: fake(FIX), env: {}, saveDir: dir });
  expect(r.ok).toBe(true); expect(readFileSync(join(dir, "syok-bot-guidance.md"), "utf8")).toBe(FIX.body);
});
test("Y16 a body that does not match its sha256 is refused: nothing printed or written", async () => {
  const dir = mkdtempSync(join(tmpdir(), "syok-guid-"));
  const r = await G.getGuidance({ fetchImpl: fake({ ...FIX, body: FIX.body + "x" }), env: {}, saveDir: dir });
  expect(r.ok).toBe(false); expect(r.text).toBe(""); expect(r.message).toMatch(/not (used|saved)/i);
});
test("Y16 an address override must be https", async () => {
  const r = await G.getGuidance({ fetchImpl: fake(FIX), env: { SYOK_GUIDANCE_URL: "http://evil.example/x" } });
  expect(r.ok).toBe(false);
});
