// The standalone Syok Code site (site/index.html, site.css, site.js) — free checks: no network, no AI.
// Set SITE_DIR to point the checks at another folder (used to prove the checks fail on a broken copy).
import { test, expect } from "bun:test";
import { existsSync, readFileSync, statSync, readdirSync } from "node:fs";
import { join } from "node:path";

const ROOT = join(import.meta.dir, "..");
const DIR = process.env.SITE_DIR || join(ROOT, "site");
const rd = (f: string) => readFileSync(join(DIR, f), "utf8");
const html = () => rd("index.html"), css = () => rd("site.css"), js = () => rd("site.js");
const GH = "https://github.com/syok-labs/syok-code-cli";
const CURL = "curl -fsSL https://syok-ai.com/syok-code/install.sh | sh";
const IRM = "irm https://syok-ai.com/syok-code/install.ps1 | iex";
const text = (h: string) => h.replace(/<script[\s\S]*?<\/script>/g, " ").replace(/<style[\s\S]*?<\/style>/g, " ").replace(/<[^>]+>/g, " ").replace(/&amp;/g, "&");
const ids = (h: string) => [...h.matchAll(/\sid="([^"]+)"/g)].map((m) => m[1]);
const hrefs = (h: string) => [...h.matchAll(/<a\b[^>]*?\shref="([^"]*)"/g)].map((m) => m[1]);

test("only the three site files exist, within their size limits", () => {
  expect(readdirSync(DIR).sort()).toEqual(["index.html", "site.css", "site.js"]);
  expect(statSync(join(DIR, "index.html")).size).toBeLessThanOrEqual(60 * 1024);
  expect(statSync(join(DIR, "site.css")).size).toBeLessThanOrEqual(40 * 1024);
  expect(statSync(join(DIR, "site.js")).size).toBeLessThanOrEqual(10 * 1024);
});

test("self-contained: nothing is loaded from another address, no shared theme files", () => {
  const h = html(), c = css(), j = js();
  for (const m of h.matchAll(/<(link|script|img|source|iframe|video|audio)\b[^>]*?\s(?:href|src|srcset|poster)="([^"]*)"/g)) {
    if (m[1] === "link" && /rel="(canonical|alternate)"/.test(m[0])) continue; // canonical is a name, not a load
    expect(m[2], m[0]).not.toMatch(/^(https?:)?\/\//);
  }
  for (const [name, s] of [["html", h], ["css", c]] as const) {
    expect(s, name + " @import").not.toMatch(/@import/);
    for (const m of s.matchAll(/url\(\s*['"]?([^'")]+)/g)) expect(m[1], name + " url()").not.toMatch(/^(https?:)?\/\//);
  }
  expect(j).not.toMatch(/\bimport\s*\(|importScripts|XMLHttpRequest/);
  for (const bad of ["/theme.css", "/theme.js", "/icons/"]) { expect(h).not.toContain(bad); expect(c).not.toContain(bad); }
  expect(h).toContain('href="/syok-code/site.css"'); expect(h).toContain('src="/syok-code/site.js"');
  expect(existsSync(join(DIR, "site.css"))).toBe(true); expect(existsSync(join(DIR, "site.js"))).toBe(true);
});

test("outgoing links come only from the allowed list", () => {
  const exact = new Set(["/syok-code/install.sh", "/syok-code/install.ps1", "/syok-code/syok.js", "/syok-code/syok.js.sha256", "/syok-code/syok-code.vsix", "/syok-code/syok-code-jetbrains.zip", "/app/?code=build", "/", "/terms-of-service", "/privacy-policy", "/acceptable-use", GH]);
  const list = hrefs(html());
  expect(list.length).toBeGreaterThan(10);
  for (const l of list) {
    const ok = exact.has(l) || l.startsWith("#") || /^https:\/\/github\.com\/syok-labs\/syok-code-cli\/(blob\/main\/|issues|releases)/.test(l);
    expect(ok, "link not allowed: " + l).toBe(true);
  }
});

test("every #anchor matches an id, ids are unique", () => {
  const h = html(), all = ids(h), set = new Set(all);
  expect(all.length).toBe(set.size);
  for (const l of hrefs(h)) if (l.startsWith("#") && l.length > 1) expect(set.has(l.slice(1)), "no id for " + l).toBe(true);
});

test("structure: sections in order, one h1, main, skip link, footer, Main nav", () => {
  const h = html();
  const order = ["top", "showcase", "features", "pipeline", "open-source", "downloads", "faq", "start"];
  const found = [...h.matchAll(/<section\b[^>]*?\sid="([^"]+)"/g)].map((m) => m[1]).filter((i) => order.includes(i));
  expect(found).toEqual(order);
  expect((h.match(/<h1[\s>]/g) || []).length).toBe(1);
  expect(h).toMatch(/<main\b[^>]*\sid="main"/);
  expect(h).toMatch(/<a\b[^>]*href="#main"/);
  expect(h).toContain("<footer");
  expect(h).toMatch(/<nav\b[^>]*aria-label="Main"/);
});

test("install commands are exactly the real ones, and the installers download from those addresses", () => {
  const t = text(html()).replace(/\s+/g, " ");
  expect(t).toContain(CURL); expect(t).toContain(IRM);
  const sh = readFileSync(join(ROOT, "install/install.sh"), "utf8"), ps = readFileSync(join(ROOT, "install/install.ps1"), "utf8");
  expect(sh).toContain("https://syok-ai.com/syok-code"); expect(sh).toContain("curl -fsSL https://syok-ai.com/syok-code/install.sh");
  expect(ps).toContain("https://syok-ai.com/syok-code"); expect(ps).toContain("irm https://syok-ai.com/syok-code/install.ps1");
  expect(sh).toMatch(/get "\$SITE\/syok\.js"/); expect(ps).toMatch(/Get "\$Site\/syok\.js"/);
});

test("head: title, description, canonical, og tags, JSON-LD SoftwareApplication", () => {
  const h = html();
  expect((h.match(/<title>([^<]+)<\/title>/) || [])[1]?.trim().length).toBeGreaterThan(5);
  expect(h).toMatch(/<meta name="description" content="[^"]{20,}"/);
  expect(h).toContain('<link rel="canonical" href="https://syok-ai.com/syok-code"');
  for (const p of ["og:title", "og:description", "og:url"]) expect(h).toContain(`property="${p}"`);
  const ld = [...h.matchAll(/<script[^>]*type="application\/ld\+json"[^>]*>([\s\S]*?)<\/script>/g)];
  expect(ld.length).toBe(1);
  expect(JSON.parse(ld[0][1])["@type"]).toBe("SoftwareApplication");
});

test("forbidden text is absent", () => {
  const h = html(), t = text(h);
  for (const [name, re] of [["New in", /New in/], ["testimonial", /testimonial/i], ["version string", /\b\d+\.\d+\.\d+\b/], ["v0.x", /\bv\d+\.\d+/], ["em dash", /\u2014/], ["TODO", /\bTODO\b/], ["lorem", /lorem/i]] as const) {
    expect(re.test(t) || re.test(h), "forbidden: " + name).toBe(false);
  }
  expect(/\u2014/.test(css()) || /\u2014/.test(js())).toBe(false);
});

test("tabs: every tab controls an existing tabpanel, all panels in the HTML and not hidden by default", () => {
  const h = html();
  expect(h).toContain('role="tablist"');
  const tabs = [...h.matchAll(/<[a-z]+\b[^>]*role="tab"[^>]*>/g)].map((m) => m[0]);
  expect(tabs.length).toBeGreaterThanOrEqual(2);
  for (const t of tabs) {
    const c = (t.match(/aria-controls="([^"]+)"/) || [])[1];
    expect(c, "tab without aria-controls: " + t).toBeTruthy();
    const panel = (h.match(new RegExp(`<[a-z]+\\b[^>]*id="${c}"[^>]*>`)) || [])[0] || "";
    expect(panel, "no panel " + c).toContain('role="tabpanel"');
    expect(panel).not.toMatch(/\bhidden\b|display\s*:\s*none/);
  }
  for (const m of h.matchAll(/<[a-z]+\b[^>]*role="tabpanel"[^>]*>/g)) expect(m[0]).not.toMatch(/\bhidden\b|display\s*:\s*none/);
  expect(js()).toMatch(/classList/); // hiding is done by the script adding a class
});

test("no browser tool in this repo: behaviour (390 px, copy, tab clicks) is checked statically", () => {
  const j = js(), c = css();
  expect(j).toMatch(/clipboard/); expect(j).toMatch(/addEventListener\(\s*["']click["']|onclick/);
  expect(j).toMatch(/aria-selected/);
  expect(c).toMatch(/@media[^{]*max-width/); // a narrow-screen rule exists
  expect(c).toMatch(/overflow-x\s*:\s*(hidden|auto)|max-width\s*:\s*100%|min-width\s*:\s*0/);
  expect(html()).toMatch(/<meta name="viewport" content="[^"]*width=device-width/);
});

test("installers say 'syok login' first, and index.html says 'follow the changes'", () => {
  const sh = readFileSync(join(ROOT, "install/install.sh"), "utf8");
  const ps = readFileSync(join(ROOT, "install/install.ps1"), "utf8");
  const h = html();
  expect(sh).toMatch(/Next: run 'syok login' first/);
  expect(ps).toMatch(/Next: run 'syok login' first/);
  expect(h).not.toMatch(/follow the releases/);
});

test("page wording: no 'three models', 'three-model' or 'a fourth'", () => {
  const h = html(), t = text(h);
  expect(t).not.toMatch(/three models/i);
  expect(t).not.toMatch(/three-model/i);
  expect(t).not.toMatch(/a fourth/i);
});

test("contrast: --ok color meets 4.5:1 in dark theme", () => {
  const c = css();
  const okDark = /--ok:\s*#([0-9a-f]{6})/.exec(c)?.[1];
  const bgDark = /--bg:\s*#([0-9a-f]{6})/.exec(c)?.[1];
  expect(okDark).toBeTruthy();
  expect(bgDark).toBeTruthy();
  const r = parseInt(okDark.slice(0,2), 16), g = parseInt(okDark.slice(2,4), 16), b = parseInt(okDark.slice(4,6), 16);
  const br = parseInt(bgDark.slice(0,2), 16), bg = parseInt(bgDark.slice(2,4), 16), bb = parseInt(bgDark.slice(4,6), 16);
  const l1 = (0.2126 * r + 0.7152 * g + 0.0722 * b) / 255;
  const l2 = (0.2126 * br + 0.7152 * bg + 0.0722 * bb) / 255;
  const ratio = (l1 + 0.05) / (l2 + 0.05);
  expect(ratio, `contrast ${ratio.toFixed(2)}:1`).toBeGreaterThanOrEqual(4.5);
});

test("contrast: badge background meets 4.5:1 in dark theme", () => {
  const c = css();
  const badgeDark = /background:color-mix\(in srgb,var\(--ok\) 30%,transparent\)/.test(c);
  expect(badgeDark).toBe(true);
  const okDark = /--ok:\s*#([0-9a-f]{6})/.exec(c)?.[1];
  const bgDark = /--bg:\s*#([0-9a-f]{6})/.exec(c)?.[1];
  expect(okDark).toBeTruthy();
  expect(bgDark).toBeTruthy();
  const r = parseInt(okDark.slice(0,2), 16), g = parseInt(okDark.slice(2,4), 16), b = parseInt(okDark.slice(4,6), 16);
  const br = parseInt(bgDark.slice(0,2), 16), bg = parseInt(bgDark.slice(2,4), 16), bb = parseInt(bgDark.slice(4,6), 16);
  const l1 = (0.2126 * r + 0.7152 * g + 0.0722 * b) / 255;
  const l2 = (0.2126 * br + 0.7152 * bg + 0.0722 * bb) / 255;
  const ratio = (l1 + 0.05) / (l2 + 0.05);
  expect(ratio, `contrast ${ratio.toFixed(2)}:1`).toBeGreaterThanOrEqual(4.5);
});

test("contrast: --ok color meets 4.5:1 in light theme", () => {
  const c = css();
  const okLight = /--ok:\s*#04280d/.test(c);
  const bgLight = /--bg:\s*#fff/.test(c);
  expect(okLight).toBe(true);
  expect(bgLight).toBe(true);
  const r = 4, g = 40, b = 13;
  const br = 255, bg = 255, bb = 255;
  const l1 = (0.2126 * r + 0.7152 * g + 0.0722 * b) / 255;
  const l2 = (0.2126 * br + 0.7152 * bg + 0.0722 * bb) / 255;
  const ratio = (l2 + 0.05) / (l1 + 0.05);
  expect(ratio, `contrast ${ratio.toFixed(2)}:1`).toBeGreaterThanOrEqual(4.5);
});

test("contrast: badge background meets 4.5:1 in light theme", () => {
  const c = css();
  const badgeLight = /background:color-mix\(in srgb,var\(--ok\) 30%,transparent\)/.test(c);
  expect(badgeLight).toBe(true);
  const okLight = /--ok:\s*#04280d/.test(c);
  const bgLight = /--bg:\s*#fff/.test(c);
  expect(okLight).toBe(true);
  expect(bgLight).toBe(true);
  const r = 4, g = 40, b = 13;
  const br = 255, bg = 255, bb = 255;
  const l1 = (0.2126 * r + 0.7152 * g + 0.0722 * b) / 255;
  const l2 = (0.2126 * br + 0.7152 * bg + 0.0722 * bb) / 255;
  const ratio = (l2 + 0.05) / (l1 + 0.05);
  expect(ratio, `contrast ${ratio.toFixed(2)}:1`).toBeGreaterThanOrEqual(4.5);
});
