// The landing page look (layout, colors, type scale), checked statically: no network, no AI.
import { test, expect } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";

const DIR = join(import.meta.dir, "..", "site");
const rd = (f: string) => readFileSync(join(DIR, f), "utf8");
const html = rd("index.html"), css = rd("site.css"), font = rd("font.css"), js = rd("site.js");

test("page background variable and text colors", () => {
  expect(css).toMatch(/--k-bg:#f2f1f4/);
  expect(css).toMatch(/--k-tx:#352f3d/);
  expect(css).toMatch(/--k-bd:#c1bec6/);
});

test("primary button is #9046ff with a 16px radius and 48px height", () => {
  expect(css).toMatch(/--k-btn:#9046ff/);
  const pb = /\.pb\{[^}]*\}/.exec(css)?.[0] || "";
  expect(pb).toContain("var(--k-btn)");
  expect(pb).toContain("border-radius:16px");
  expect(pb).toContain("height:48px");
});

test("plain body text; headings and buttons use the built-in rounded font", () => {
  expect(css).toMatch(/--k-mono:ui-monospace,"SF Mono","Cascadia Mono","Roboto Mono",Menlo,Consolas,"Liberation Mono",monospace/);
  expect(css).toMatch(/body\{[^}]*font:16px\/24px var\(--k-sans\)/);
  expect(font).toMatch(/@font-face\{font-family:"Syok Sono";src:url\(data:font\/woff2;base64,/);
  expect(font).toContain("SIL Open Font License");
  expect(css).toMatch(/h1\{font-size:60px;line-height:66px/);
});

test("floating top bar with an 18px radius", () => {
  const bar = /\.bar\{[^}]*\}/.exec(css)?.[0] || "";
  expect(bar).toContain("position:fixed");
  expect(bar).toContain("border-radius:18px");
  expect(bar).toContain("height:63px");
  expect(html).toMatch(/<header class="bar"/);
});

test("lavender panel has a 48px radius and holds the phone mock", () => {
  const lav = /\.lav\{[^}]*\}/.exec(css)?.[0] || "";
  expect(lav).toContain("border-radius:48px");
  expect(css).toMatch(/--k-lav:#d9c2ff/);
  expect(html).toContain('class="lav"');
  expect(html).toContain('class="phone"');
});

test("five download cards", () => {
  const sec = html.slice(html.indexOf('id="downloads"'), html.indexOf('id="faq"'));
  expect((sec.match(/class="card dl"/g) || []).length).toBe(5);
  for (const n of ["CLI", "Web app", "Phone app", "VS Code", "JetBrains"]) expect(sec).toContain(`<h3>${n}</h3>`);
});

test("FAQ rows toggle with a plus and a minus", () => {
  expect((html.match(/<details>/g) || []).length).toBeGreaterThanOrEqual(7);
  expect(css).toMatch(/summary::after\{content:"\+"/);
  expect(css).toMatch(/details\[open\] summary::after\{content:"\\2212"/);
});

test("closing band and footer theme switch", () => {
  expect(css).toMatch(/--k-band:#7138cc/);
  expect(html).toMatch(/<section id="start" class="band"/);
  for (const m of ["system", "dark", "light"]) expect(html).toContain(`data-theme-set="${m}"`);
  expect(js).toContain("data-theme-set");
  expect(js).toContain("syok-code-theme");
});

test("no external URLs in assets, and no outside brand words", () => {
  for (const [n, s] of [["html", html], ["css", css], ["js", js]] as const) {
    expect(/kiro/i.test(s), n + " must not name another product").toBe(false);
  }
  for (const m of html.matchAll(/\s(?:src|href)="(https?:\/\/[^"]+)"/g)) {
    expect(m[1], m[0]).toMatch(/^https:\/\/(github\.com\/syok-labs\/syok-code-cli|syok-ai\.com\/syok-code)/);
  }
  for (const m of css.matchAll(/url\(\s*['"]?([^'")]+)/g)) expect(m[1]).not.toMatch(/^(https?:)?\/\//);
});

test("narrow screens: single column rules and no horizontal overflow", () => {
  expect(css).toMatch(/@media \(max-width:700px\)/);
  expect(css).toMatch(/body\{[^}]*overflow-x:hidden/);
  expect(css).toMatch(/\.lav\{border-radius:28px/);
  expect(css).toMatch(/\.five\{grid-template-columns:minmax\(0,1fr\)\}/);
});

test("mirrored rows give the picture the wide column", () => {
  expect(css).toMatch(/\.row\{[^}]*grid-template-columns:390px minmax\(0,826px\)/);
  expect(css).toMatch(/\.row\.flip\{grid-template-columns:minmax\(0,826px\) 390px\}/);
});

test("underlined list items are real links", () => {
  for (const m of html.matchAll(/<li><svg[^>]*>.*?<\/svg>(.*?)<\/li>/g)) expect(m[1]).toMatch(/^<a href="/);
});

test("the app and the editor use their own base files, never the landing page's", () => {
  for (const f of ["app.html", "ide.html"]) {
    expect(rd(f)).toContain('href="/syok-code/base.css"');
    expect(rd(f)).not.toMatch(/\/syok-code\/site\.(css|js)/);
  }
  expect(rd("app.html")).toContain('src="/syok-code/base.js"');
  // the app's light/dark choice lives in Settings (no button in a bar), saved under the key base.js reads at load
  const app = rd("app.html"), dlg = app.slice(app.indexOf('<dialog id="settings"'), app.indexOf("</dialog>"));
  expect([...dlg.matchAll(/name="appearance" value="([a-z]+)"/g)].map((m) => m[1])).toEqual(["light", "dark", "device"]);
  expect(app).not.toContain('id="theme"');
  expect(rd("base.js")).toContain('var KEY = "syok-code-theme";');
  expect(rd("app.js")).toContain('var THEME_KEY = "syok-code-theme";');
});

test("the phone app's saved files are used only when offline", () => {
  const s = rd("sw.js"), at = s.lastIndexOf("e.respondWith(");
  expect(s.slice(at, at + 40)).toContain("e.respondWith(fetch(req)");
  expect(s).not.toContain("hit || net");
});
