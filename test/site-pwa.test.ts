// Syok Code web app as an installable phone app (PWA): free checks, no network, no AI.
import { test, expect } from "bun:test";
import { existsSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";

const ROOT = join(import.meta.dir, "..");
const SITE = join(ROOT, "site");
const SNIP = process.env.PWA_SNIPPETS || "/tmp/h27-pwa.snippets";
const rd = (f: string) => readFileSync(join(SITE, f), "utf8");
const manifest = () => JSON.parse(rd("manifest.webmanifest"));

test("manifest parses and has the required fields", () => {
  const m = manifest();
  expect(m.name).toBe("Syok Code");
  expect(m.short_name).toBe("Syok Code");
  expect(m.display).toBe("standalone");
  expect(m.background_color).toBe("#0b0b10");
  expect(m.theme_color).toBe("#0b0b10");
  expect(m.start_url).toBe("/syok-code/app");
  expect(m.scope).toBe("/syok-code/");
  expect(typeof m.description).toBe("string");
  expect(m.description.length).toBeGreaterThan(10);
});

test("start_url is inside scope", () => {
  const m = manifest();
  expect(m.start_url.startsWith(m.scope)).toBe(true);
});

test("icons: any and maskable entries, files exist", () => {
  const m = manifest();
  const purposes = m.icons.map((i: any) => i.purpose);
  expect(purposes).toContain("any");
  expect(purposes).toContain("maskable");
  for (const i of m.icons) {
    expect(i.sizes).toBe("any");
    expect(i.type).toBe("image/svg+xml");
    expect(existsSync(join(SITE, i.src))).toBe(true);
  }
});

test("icon.svg is plain SVG with no outside references or scripts", () => {
  const s = rd("icon.svg");
  expect(s.trimStart().startsWith("<svg")).toBe(true);
  expect(s.trimEnd().endsWith("</svg>")).toBe(true);
  expect(s).toContain('viewBox="0 0 512 512"');
  expect(/<script|onload=|href=|url\(/i.test(s)).toBe(false);
  // the only address allowed is the SVG namespace itself
  const urls = [...s.matchAll(/https?:\/\/[^"'\s)]+/g)].map((x) => x[0]);
  expect(urls).toEqual(["http://www.w3.org/2000/svg"]);
  expect(statSync(join(SITE, "icon.svg")).size).toBeLessThan(4 * 1024);
});

test("sw.js stays under its size cap and has a versioned cache name", () => {
  expect(statSync(join(SITE, "sw.js")).size).toBeLessThanOrEqual(6 * 1024);
  expect(rd("sw.js")).toMatch(/var CACHE = "syok-code-v\d+"/);
});

test("sw.js never fetches or caches another address", () => {
  const s = rd("sw.js");
  // explicit skip of non-same-origin requests, placed before any respondWith
  const skip = s.indexOf("url.origin !== self.location.origin");
  expect(skip).toBeGreaterThan(-1);
  expect(s.slice(skip, skip + 80)).toContain("return;");
  expect(s.indexOf("respondWith")).toBeGreaterThan(skip);
  // every fetch() call takes the request object only, never a literal address
  const calls = [...s.matchAll(/\bfetch\(([^)]*)\)/g)].map((m) => m[1]);
  expect(calls.length).toBeGreaterThan(0);
  for (const a of calls) expect(a).toBe("req");
  expect(/https?:\/\//.test(s)).toBe(false);
  expect(s).not.toContain("api.github.com");
});

test("sw.js has the lifecycle pieces: precache, old caches deleted, claim, navigation fallback", () => {
  const s = rd("sw.js");
  for (const f of ["app", "app.css", "app.js", "site.css", "icon.svg", "manifest.webmanifest", "ide.html", "ide.css", "ide.js"]) expect(s).toContain(`"${f}"`);
  expect(s).toContain("caches.delete");
  expect(s).toContain("clients.claim");
  expect(s).toContain('req.mode === "navigate"');
  expect(s).toContain("caches.match");
});

test("the three snippets exist, are clean and are small", () => {
  for (const [f, cap] of [["head.html", 2048], ["register.js", 6144], ["mobile.css", 6144], ["README.txt", 4096]] as const) {
    const p = join(SNIP, f);
    expect(existsSync(p)).toBe(true);
    const t = readFileSync(p, "utf8");
    expect(statSync(p).size).toBeLessThanOrEqual(cap);
    expect(/malaysia|\bKL\b|founder/i.test(t)).toBe(false);
  }
  expect(readFileSync(join(SNIP, "head.html"), "utf8")).toContain('rel="manifest"');
  const reg = readFileSync(join(SNIP, "register.js"), "utf8");
  expect(reg).toContain("install-app");
  expect(reg).toContain("beforeinstallprompt");
  expect(reg).toContain("Tap Share, then Add to Home Screen");
  expect(readFileSync(join(SNIP, "mobile.css"), "utf8")).toContain("safe-area-inset");
});

test("PWA site files carry no country or founder words", () => {
  for (const f of ["manifest.webmanifest", "icon.svg", "sw.js"]) expect(/malaysia|\bKL\b|founder/i.test(rd(f))).toBe(false);
});
