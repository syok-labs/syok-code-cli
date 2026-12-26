// The inner pages (pricing, enterprise, downloads, ...): static checks, no network, no AI.
import { test, expect } from "bun:test";
import { readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { PAGES, synced } from "../scripts/site-pages.ts";

const DIR = join(import.meta.dir, "..", "site");
const rd = (f: string) => readFileSync(join(DIR, f), "utf8");
const GH = "https://github.com/syok-labs/syok-code-cli";
const text = (h: string) => h.replace(/<script[\s\S]*?<\/script>/g, " ").replace(/<[^>]+>/g, " ");

test("top bar, footer, icons and file addresses match the home page (bun scripts/site-pages.ts fixes it)", () => {
  for (const p of PAGES) expect(rd(p + ".html") === synced(rd(p + ".html")), p + ".html is out of step").toBe(true);
});

test("each page: one h1, main, skip link, own title, description and address, size cap", () => {
  const titles = new Set<string>();
  for (const p of PAGES) {
    const h = rd(p + ".html");
    expect((h.match(/<h1\b/g) || []).length, p).toBe(1);
    expect(h).toContain('<main id="main">'); expect(h).toContain('class="skip" href="#main"'); expect(h).toContain("<footer>");
    titles.add(/<title>([^<]{6,})<\/title>/.exec(h)![1]);
    expect(/name="description" content="([^"]*)"/.exec(h)![1].length, p).toBeGreaterThanOrEqual(20);
    if (p !== "404") expect(h).toContain(`<link rel="canonical" href="https://syok-ai.com/syok-code/${p}"`);
    expect(statSync(join(DIR, p + ".html")).size, p).toBeLessThanOrEqual(60 * 1024);
  }
  expect(titles.size).toBe(PAGES.length);
});

test("links go only to known places, and same-page links have a target", () => {
  const ok = new RegExp("^(?:/syok-code/(?:#(?:top|showcase|features|pipeline|open-source|downloads|faq|start))?|/syok-code/(?:" + PAGES.filter((p) => p !== "404").join("|") + "|app|ide|syok-code\\.vsix|syok-code-jetbrains\\.zip|syok\\.js(?:\\.sha256)?|install\\.sh|install\\.ps1)|/syok-code/docs/(?:[a-z-]+/[a-z0-9-]+)?|/app/(?:\\?page=billing)?|/|/terms-of-service|/privacy-policy|/acceptable-use|mailto:support@syok-ai\\.com)$");
  for (const p of PAGES) {
    const h = rd(p + ".html"), ids = new Set([...h.matchAll(/\sid="([^"]+)"/g)].map((m) => m[1]));
    for (const m of h.matchAll(/<a\b[^>]*?\shref="([^"]*)"/g)) {
      const l = m[1];
      if (l.startsWith("#")) { expect(ids.has(l.slice(1)), `${p}: no target for ${l}`).toBe(true); continue; }
      expect(ok.test(l) || l === GH || new RegExp("^" + GH + "/(blob/main/|issues|releases)").test(l), `${p}: ${l}`).toBe(true);
    }
  }
});

test("nothing loads from another address; no outside brand, dashes, country or placeholder words", () => {
  for (const p of PAGES) {
    const h = rd(p + ".html");
    for (const m of h.matchAll(/<(?:script|img|source|iframe|link)\b[^>]*?\s(?:src|href)="([^"]*)"/g)) if (!m[0].includes('rel="canonical"')) expect(m[1], p).toMatch(/^\/syok-code\//);
    expect(/\u2014|kiro|malaysia|\bKL\b|founder|testimonial|\bTODO\b|lorem/i.test(h), p).toBe(false);
    if (p !== "changelog") expect(/\b\d+\.\d+\.\d+\b/.test(text(h)), p + ": version number").toBe(false);
  }
});

test("pricing: the three plans, and one place for prices", () => {
  const h = rd("pricing.html");
  expect([...h.matchAll(/<p class="pr">([^<]+)<\/p>/g)].map((m) => m[1])).toEqual(["$0", "$5", "$30"]);
  expect(h).toContain('id="plans"');
  expect((h.match(/href="\/app\/\?page=billing"/g) || []).length).toBe(2);
  const j = rd("site.js");
  expect(j).toContain('getElementById("plans")'); expect(j).toContain("showModal");
  expect(j).not.toMatch(/\$\d/); // the pop-up reads the page, it holds no price of its own
  expect(rd("index.html")).toContain('<a href="/syok-code/pricing" data-plans>Pricing</a>');
});

test("install commands on the downloads page are exact", () => {
  const h = rd("downloads.html");
  expect(h).toContain("curl -fsSL https://syok-ai.com/syok-code/install.sh | sh");
  expect(h).toContain("irm https://syok-ai.com/syok-code/install.ps1 | iex");
});
