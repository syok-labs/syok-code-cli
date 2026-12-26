// Syok's first section, where API Keys is, is called Home (it was called Work until 26 Dec 2026).
// Directions that still say "Work, then API Keys" send people to a name that is not on the screen.
import { test, expect } from "bun:test";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";

const root = join(import.meta.dir, "..");
const walk = (p: string): string[] => statSync(p).isDirectory() ? readdirSync(p).filter((n) => n !== "node_modules").flatMap((n) => walk(join(p, n))) : [p];
const OLD = /\bWork\b[^A-Za-z0-9]{0,24}(?:then[^A-Za-z0-9]{1,12})?(?:API Keys|Providers|Secrets Manager|Playground)/;

test("the pattern finds the old directions and leaves the new ones alone", () => {
  for (const s of ["Work, then API Keys", "Syok, Work, API Keys", "**Work → API Keys**", "<strong>Work &gt; API Keys", "<b>Work</b>, then <b>API Keys"]) expect(OLD.test(s) || OLD.test(s.replace(/<[^>]+>|&gt;/g, ""))).toBe(true);
  for (const s of ["Home, then API Keys", "**Home → API Keys**", "Work in progress"]) expect(OLD.test(s)).toBe(false);
});

test("no direction in the program, the site or the guides uses the old section name", () => {
  const files = ["src", "site", "vscode", "jetbrains", "cloudflare", "install", "plugins", "README.md"].flatMap((d) => walk(join(root, d))).filter((f) => /\.(ts|js|mjs|kt|kts|html|md|json|sh|ps1|toml)$/.test(f));
  expect(files.length).toBeGreaterThan(50);
  const bad = files.filter((f) => OLD.test(readFileSync(f, "utf8").replace(/<[^>]+>|&gt;/g, " ")));
  expect(bad).toEqual([]);
});
