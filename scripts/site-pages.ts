// Keeps every landing-style page in step with site/index.html: same icons, top bar and footer, same style and script
// addresses with the files' fingerprints. Run after changing index.html, font.css, site.css or site.js:
//   bun scripts/site-pages.ts          (writes)      bun scripts/site-pages.ts --check   (only reports)
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

const DIR = join(import.meta.dir, "..", "site");
export const PAGES = ["pricing", "enterprise", "downloads", "cli", "editors", "web", "mobile", "changelog", "404"];
const rd = (f: string) => readFileSync(join(DIR, f), "utf8");
const stamp = (f: string) => new Bun.CryptoHasher("sha256").update(rd(f)).digest("hex").slice(0, 10);
export const stamped = (h: string) => h.replace(/\/syok-code\/(font\.css|site\.css|site\.js)(\?v=[0-9a-f]+)?"/g, (_, f) => `/syok-code/${f}?v=${stamp(f)}"`);
const cut = (h: string, a: string, b: string) => { const i = h.indexOf(a), j = h.indexOf(b, i); if (i < 0 || j < 0) throw new Error("missing " + a); return h.slice(i, j + b.length); };
const BLOCKS: [string, string][] = [['<svg class="sr"', "</defs></svg>"], ['<header class="bar">', "</header>"], ["<footer>", "</footer>"]];

/** The page as it should be. Links to a section of the home page get the home page's address in front. */
export function synced(page: string, index = rd("index.html")): string {
  let h = page;
  for (const [a, b] of BLOCKS) h = h.replace(cut(h, a, b), () => cut(index, a, b).replace(/href="#(?!i-)/g, 'href="/syok-code/#'));
  return stamped(h);
}

if (import.meta.main) {
  const check = process.argv.includes("--check"); let off = 0;
  const put = (f: string, want: string) => { if (rd(f) === want) return; off++; console.log((check ? "out of step: " : "updated ") + f); if (!check) writeFileSync(join(DIR, f), want); };
  put("index.html", stamped(rd("index.html")));
  for (const p of PAGES) put(p + ".html", synced(rd(p + ".html")));
  if (check && off) process.exit(1);
}
