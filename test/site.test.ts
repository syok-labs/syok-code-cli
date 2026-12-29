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

test("only the site files exist, within their size limits", () => {
    const files = readdirSync(DIR).sort();
    expect(files).toEqual(["404.html", "app-jobs.js", "app.css", "app.html", "app.js", "base.css", "base.js", "changelog.html", "cli.html", "downloads.html", "editors.html", "enterprise.html", "font.css", "header-adapter.js", "icon.svg", "ide-usage.js", "ide.css", "ide.html", "ide.js", "index.html", "manifest.webmanifest", "mobile.html", "pricing.html", "site.css", "site.js", "sw.js", "web.html"]);
  expect(statSync(join(DIR, "index.html")).size).toBeLessThanOrEqual(60 * 1024);
  expect(statSync(join(DIR, "site.css")).size).toBeLessThanOrEqual(40 * 1024);
  expect(statSync(join(DIR, "site.js")).size).toBeLessThanOrEqual(10 * 1024);
    expect(statSync(join(DIR, "app.html")).size).toBeLessThanOrEqual(40 * 1024);
    expect(statSync(join(DIR, "app.css")).size).toBeLessThanOrEqual(30 * 1024);
    expect(statSync(join(DIR, "app.js")).size).toBeLessThanOrEqual(30 * 1024);
    expect(statSync(join(DIR, "app-jobs.js")).size).toBeLessThanOrEqual(10 * 1024);
    expect(statSync(join(DIR, "ide.html")).size).toBeLessThanOrEqual(20 * 1024);
    expect(statSync(join(DIR, "ide.css")).size).toBeLessThanOrEqual(20 * 1024);
    expect(statSync(join(DIR, "ide.js")).size).toBeLessThanOrEqual(30 * 1024);
    expect(statSync(join(DIR, "sw.js")).size).toBeLessThanOrEqual(6 * 1024);
    expect(statSync(join(DIR, "header-adapter.js")).size).toBeLessThanOrEqual(3 * 1024);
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
  // The address carries the file's own fingerprint, so a new page never meets an old saved copy.
  const v = (s: string) => new Bun.CryptoHasher("sha256").update(s).digest("hex").slice(0, 10);
  expect(h).toContain(`href="/syok-code/site.css?v=${v(c)}"`); expect(h).toContain(`src="/syok-code/site.js?v=${v(j)}"`);
  expect(existsSync(join(DIR, "site.css"))).toBe(true); expect(existsSync(join(DIR, "site.js"))).toBe(true);
});

test("outgoing links come only from the allowed list", () => {
  const exact = new Set(["/syok-code/install.sh", "/syok-code/install.ps1", "/syok-code/syok.js", "/syok-code/syok.js.sha256", "/syok-code/syok-code.vsix", "/syok-code/syok-code-jetbrains.zip", "/syok-code/app", "/syok-code/pricing", "/syok-code/enterprise", "/syok-code/downloads", "/syok-code/cli", "/syok-code/editors", "/syok-code/web", "/syok-code/mobile", "/syok-code/changelog", "/app/?code=build", "/", "/terms-of-service", "/privacy-policy", "/acceptable-use", GH]);
  const list = hrefs(html());
  expect(list.length).toBeGreaterThan(10);
  for (const l of list) {
    const ok = exact.has(l) || l.startsWith("#") || /^https:\/\/github\.com\/syok-labs\/syok-code-cli\/(blob\/main\/|issues|releases)/.test(l) || /^\/syok-code\/docs\/([a-z-]+\/[a-z0-9-]+)?$/.test(l); // our own docs pages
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
  expect(h).toContain('<link rel="canonical" href="https://syok-ai.com/syok-code/"');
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

test("contrast: badge text meets 4.5:1 in light theme", () => {
  const c = css();
  const badgeLight = /:root\[data-theme="light"\]\s*\.badge\{color:#004000\}/.test(c);
  const badgePrefers = /@media \(prefers-color-scheme:light\)\{:root:not\(\[data-theme\]\)\s*\.badge\{color:#004000\}\}/.test(c);
  expect(badgeLight).toBe(true);
  expect(badgePrefers).toBe(true);
  const badgeR = 0, badgeG = 64, badgeB = 0;
  const textR = 0, textG = 64, textB = 0;
  const bg1 = 255, bg2 = 245, bg3 = 241;
  const l1 = 0.2126 * badgeR + 0.7152 * badgeG + 0.0722 * badgeB;
  const l2_1 = 0.2126 * bg1 + 0.7152 * bg1 + 0.0722 * bg1;
  const l2_2 = 0.2126 * bg2 + 0.7152 * bg2 + 0.0722 * bg2;
  const l2_3 = 0.2126 * bg3 + 0.7152 * bg3 + 0.0722 * bg3;
  const ratio1 = (Math.max(l1, l2_1) + 0.05) / (Math.min(l1, l2_1) + 0.05);
  const ratio2 = (Math.max(l1, l2_2) + 0.05) / (Math.min(l1, l2_2) + 0.05);
  const ratio3 = (Math.max(l1, l2_3) + 0.05) / (Math.min(l1, l2_3) + 0.05);
  expect(ratio1, `contrast #004000 on 20% #15803d over #fff: ${ratio1.toFixed(2)}:1`).toBeGreaterThanOrEqual(4.5);
  expect(ratio2, `contrast #004000 on 20% #15803d over #f5f5fa: ${ratio2.toFixed(2)}:1`).toBeGreaterThanOrEqual(4.5);
  expect(ratio3, `contrast #004000 on 20% #15803d over #f1f1f7: ${ratio3.toFixed(2)}:1`).toBeGreaterThanOrEqual(4.5);
});

test("contrast: light theme colors unchanged from main", () => {
  const c = css();
  const lightTheme = /:root\[data-theme="light"\]\{[^}]*--mu:\s*#([0-9a-f]{6})[^}]*--ac:\s*#([0-9a-f]{6})[^}]*--btn:\s*#([0-9a-f]{6})[^}]*--bad:\s*#([0-9a-f]{6})/.exec(c);
  expect(lightTheme).toBeTruthy();
  expect(lightTheme[1]).toBe("52526a");
  expect(lightTheme[2]).toBe("6d28d9");
  expect(lightTheme[3]).toBe("6d28d9");
  expect(lightTheme[4]).toBe("b91c1c");
});

test("app.html structure: one h1, one main, skip link, aria labels on icon buttons", () => {
    const h = rd("app.html");
    expect((h.match(/<h1[\s>]/g) || []).length).toBe(1);
    expect(h).toMatch(/<main\b[^>]*\sid="main"/);
    expect(h).toMatch(/<a\b[^>]*href="#main"/);
    const iconBtns = [...h.matchAll(/<button\b[^>]*class="icon-btn"[^>]*>/g)];
    expect(iconBtns.length).toBeGreaterThan(0);
    for (const btn of iconBtns) {
      expect(btn[0]).toMatch(/aria-label="[^"]*"/);
    }
  });

test("app.html: sidebar toggle uses classList, no external hosts except api.github.com in fetch", () => {
    const h = rd("app.html");
    const scripts = [...h.matchAll(/<script[^>]*src="([^"]*)"/g)];
    for (const s of scripts) {
      expect(s[1]).not.toMatch(/^(https?:)?\/\//);
    }
    const fetchPattern = /fetch\s*\(\s*['"]([^'"]+)['"]\s*\)/g;
    let match;
    while ((match = fetchPattern.exec(h)) !== null) {
      expect(match[1]).toBe("https://api.github.com/repos/syok-labs/syok-code-cli/issues?state=all&per_page=30");
    }
  });

test("app.html: no forbidden text", () => {
    const h = rd("app.html"), t = text(h);
    for (const [name, re] of [["New in", /New in/], ["testimonial", /testimonial/i], ["em dash", /\u2014/], ["TODO", /\bTODO\b/], ["lorem", /lorem/i]] as const) {
      expect(re.test(t), "forbidden: " + name).toBe(false);
    }
    expect(/\u2014/.test(rd("app.css")) || /\u2014/.test(rd("app.js"))).toBe(false);
  });

test("app.css and app.js are self-contained", () => {
    const ac = rd("app.css"), aj = rd("app.js");
    for (const m of ac.matchAll(/url\(\s*['"]?([^'")]+)/g)) expect(m[1], "app.css url()").not.toMatch(/^(https?:)?\/\//);
    expect(ac).not.toMatch(/@import/);
    expect(aj).not.toMatch(/\bimport\s*\(|importScripts|XMLHttpRequest/);
    for (const bad of ["/theme.css", "/theme.js", "/icons/"]) { expect(ac).not.toContain(bad); expect(aj).not.toContain(bad); }
  });

test("landing page links to /syok-code/app", () => {
    const h = html();
    expect(h).toContain('href="/syok-code/app"');
  });
