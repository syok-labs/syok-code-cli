// "syok computer connect" / "start" without a key: a link, a code, and Allow in the browser. A stand-in service plays the server and the browser.
import { test, expect } from "bun:test";
import { readFileSync, statSync } from "node:fs";
import { spawnSync } from "node:child_process";
import { join } from "node:path";
import { tmpDir } from "./helpers.ts";
import { pair } from "../src/computer.ts";
import { boxKey } from "../src/login.ts";
import { configFile, readConfig, writeConfig } from "../src/setup.ts";

const KEY = "sdk_" + "ab12".repeat(16), BASE = "https://me.example.workers.dev/v1", TAKE = "https://me.example.workers.dev/v1/bot/pc/pc0123456789/take";
const b64u = (b: Uint8Array) => Buffer.from(b).toString("base64url");
async function lockFor(pub: any, value: unknown, label: string) {
  const kp = (await crypto.subtle.generateKey({ name: "ECDH", namedCurve: "P-256" }, true, ["deriveBits"])) as CryptoKeyPair;
  const epk = await crypto.subtle.exportKey("jwk", kp.publicKey); const iv = crypto.getRandomValues(new Uint8Array(12));
  const ct = new Uint8Array(await crypto.subtle.encrypt({ name: "AES-GCM", iv }, await boxKey(kp.privateKey, pub, label), new TextEncoder().encode(JSON.stringify(value))));
  return { epk: { kty: "EC", crv: "P-256", x: epk.x, y: epk.y }, iv: b64u(iv), ct: b64u(ct) };
}
async function go(o: { value?: unknown; label?: string; status?: string; kind?: string | null; base?: string } = {}) {
  const home = tmpDir(); writeConfig(home, { base: BASE, key: "syk_x" });
  const said: string[] = [], opened: string[] = [], bodies: any[] = []; let polls = 0;
  const fetchImpl = (async (url: any, init: any) => {
    const b = JSON.parse(init.body); bodies.push({ url: String(url), ...b });
    if (String(url).endsWith("/start")) return Response.json({ code: "ABCD-EFGH", ...(o.kind === null ? {} : { kind: o.kind ?? "computer" }), expiresIn: 600, interval: 1, url: "https://syok-ai.com/app/?pc_link=ABCD-EFGH" });
    if (polls++ < 1) return Response.json({ status: "pending" });
    if (o.status) return Response.json({ status: o.status });
    return Response.json({ status: "approved", box: await lockFor(bodies[0].pub, "value" in o ? o.value : { computer: { address: TAKE, key: KEY, name: "Laptop" } }, o.label ?? "syok-computer-link") });
  }) as unknown as typeof fetch;
  const ok = await pair({ home, base: o.base ?? BASE, say: (t) => said.push(t), env: {}, fetchImpl, sleep: async () => {}, open: (u) => { opened.push(u); return true; }, name: "Laptop" });
  return { ok, home, said: said.join("\n"), opened, bodies, computer: readConfig(home).computer as any };
}

test("Allow links the computer: saved for the owner only, never shown, and asked for as a computer", async () => {
  const r = await go();
  expect(r.ok).toBe(true); expect(r.computer).toEqual({ address: TAKE, key: KEY });
  expect(readConfig(r.home)).toMatchObject({ base: BASE, key: "syk_x" }); // the sign-in stays
  if (process.platform !== "win32") expect(statSync(configFile(r.home)).mode & 0o777).toBe(0o600);
  expect(r.bodies[0].kind).toBe("computer"); expect(r.opened).toEqual(["https://syok-ai.com/app/?pc_link=ABCD-EFGH"]);
  expect(r.said).toContain("ABCD-EFGH"); expect(r.said).toContain('Linked as "Laptop"'); expect(r.said + JSON.stringify(r.bodies)).not.toContain(KEY);
});
test("anything else saves nothing and says why", async () => {
  const c = (address: string, key = KEY) => ({ computer: { address, key } });
  for (const [o, words] of [
    [{ status: "denied" }, "refused in the browser"], [{ status: "expired" }, "expired"],
    [{ label: "syok-cli-login" }, "could not be unlocked"], // a sign-in's box is not a computer's
    [{ value: { base: BASE, key: "syk_x" } }, "Nothing was saved"], [{ value: null }, "Nothing was saved"],
    [{ value: c("https://other.example/v1/bot/pc/pc0123456789/take") }, "same Syok account"],
    [{ value: c(TAKE + "?x=1") }, "not a computer address"], [{ value: c(TAKE, "syk_x") }, "unusable"],
    [{ kind: null }, "does not offer this yet"], // an older server would show the sign-in dialog instead
    [{ base: "" }, "syok login"],
  ] as [any, string][]) {
    const r = await go(o); expect(r.ok).toBe(false); expect(r.said).toContain(words); expect(r.computer).toBeUndefined();
    if (o.kind === null || o.base === "") expect(r.opened).toEqual([]);
  }
});
test("start needs a terminal before it asks for anything", () => {
  const home = tmpDir();
  const r = spawnSync(process.execPath, [join(import.meta.dir, "../src/main.ts"), "computer", "start"], { env: { PATH: process.env.PATH, HOME: home, USERPROFILE: home, SYOK_LOGIN_URL: "http://127.0.0.1:1" }, encoding: "utf8", timeout: 20000 });
  expect(r.status).toBe(2); expect(r.stderr).toContain("needs a terminal"); expect(r.stdout).not.toContain("open this link");
});
