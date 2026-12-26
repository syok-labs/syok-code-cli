// The Syok Code web app page (site/app.js): free checks, no network, no AI, no DOM library.
import { test, expect } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";

const SRC = readFileSync(join(import.meta.dir, "..", "site", "app.js"), "utf8");
// Load app.js with a minimal stub: no real page, so only the pure functions come out.
const load = () => { const m: any = { exports: {} }; new Function("module", "document", "window", "localStorage", SRC)(m, undefined, {}, { getItem: () => null, setItem() {}, removeItem() {} }); return m.exports; };
const A = load();

test("renderBody escapes script tags, onerror and javascript: links", () => {
  const out = A.renderBody('<script>alert(1)</script> <img src=x onerror=alert(1)> [x](javascript:alert(1)) <a href="https://x">y</a>');
  expect(out).not.toContain("<script"); expect(out).not.toContain("<img"); expect(out).not.toMatch(/<a href="javascript/i);
  expect(out).toContain("&lt;script&gt;"); expect(out).toContain("&lt;img src=x onerror");
  expect(out).not.toContain('href="https://x">y');
});
test("renderBody supports code blocks, inline code, https links, line breaks only", () => {
  const out = A.renderBody("a\nb `c<d>` [t](https://example.com/p?a=1&b=2) http://nope.test\n```js\nlet x = '<b>';\n```");
  expect(out).toContain("a<br>b"); expect(out).toContain("<code>c&lt;d&gt;</code>");
  expect(out).toContain('<a href="https://example.com/p?a=1&amp;b=2" target="_blank" rel="noopener noreferrer">t</a>');
  expect(out).not.toContain('href="http://');
  expect(out).toContain("<pre><code>let x = &#39;&lt;b&gt;&#39;;\n</code></pre>");
  expect(A.renderBody('[x](https://a.test" onmouseover="1)')).not.toMatch(/<a [^>]*onmouseover/);
});
test("renderBody hides the job's own marks, shows bold, and folds the run log; nothing in them can become a tag", () => {
  const out = A.renderBody("**Not finished** `**x**`\n\n<!-- syok-code -->\n\n<details><summary>Run log <b></summary>\n\n<!-- syok-stats -->\n```json\n{\"a\": \"<!-- kept --><img>\"}\n```\n</details>");
  expect(out).toContain("<strong>Not finished</strong>"); expect(out).toContain("<code>**x**</code>"); expect(out).not.toContain("syok-code"); expect(out).not.toContain("syok-stats");
  expect(out).toContain("<details><summary>Run log &lt;b&gt;</summary>"); expect(out).toContain("&lt;!-- kept --&gt;&lt;img&gt;"); expect(out.match(/<\/?details>/g)).toHaveLength(2);
  expect(A.renderBody("<details><summary>x")).not.toContain("<details>"); expect(A.renderBody("**<script>**")).toBe("<strong>&lt;script&gt;</strong>");
});
test("trigger text and issue title", () => {
  expect(A.buildIssueBody("  fix the bug ")).toBe("@syok fix the bug");
  expect(A.buildIssueTitle("x".repeat(100))).toHaveLength(70);
  expect(A.buildIssueTitle("a\n\nb")).toBe("a b");
});
test("parseRepo", () => {
  expect(A.parseRepo("https://github.com/syok-labs/syok-code-cli.git")).toBe("syok-labs/syok-code-cli");
  expect(A.parseRepo(" a/b ")).toBe("a/b");
  for (const bad of ["", "a", "a/b/c", "a b/c", "../x", null]) expect(A.parseRepo(bad as any)).toBe(null);
});
test("parseLinkHeader", () => {
  const h = '<https://api.github.com/user/repos?per_page=100&page=2>; rel="next", <https://api.github.com/user/repos?per_page=100&page=5>; rel="last"';
  expect(A.parseLinkHeader(h)).toEqual({ next: "https://api.github.com/user/repos?per_page=100&page=2", last: "https://api.github.com/user/repos?per_page=100&page=5" });
  expect(A.parseLinkHeader(null)).toEqual({});
});
test("rate limit messages", () => {
  expect(A.rateMessage(200, "5", "1", false)).toBe("");
  expect(A.rateMessage(403, "12", "1", false)).toBe("");
  const m = A.rateMessage(403, "0", "1800000000", false);
  expect(m).toContain("60 per hour"); expect(m).toContain("5000"); expect(m).toContain("Add a token");
  expect(A.rateMessage(429, null, null, true)).not.toContain("Add a token");
});
test("run status, run matching, time, pull request link", () => {
  expect(A.statusFromRun(null)).toBe("");
  expect(A.statusFromRun({ status: "queued" })).toBe("queued");
  expect(A.statusFromRun({ status: "in_progress" })).toBe("running");
  expect(A.statusFromRun({ status: "completed", conclusion: "success" })).toBe("success");
  expect(A.statusFromRun({ status: "completed", conclusion: "failure" })).toBe("failed");
  expect(A.statusFromRun({ status: "completed", conclusion: "cancelled" })).toBe("failed");
  expect(A.statusFromRun({ status: "completed", conclusion: "skipped" })).toBe("skipped");
  const runs = [{ event: "push", display_title: "T" }, { event: "issues", display_title: "T", id: 2 }];
  expect(A.matchRun(runs, { title: "T" }).id).toBe(2);
  expect(A.matchRun(runs, { title: "U" })).toBe(null);
  const now = Date.parse("2026-12-24T12:00:00Z");
  expect(A.formatTimeAgo("2026-12-24T11:59:30Z", now)).toBe("just now");
  expect(A.formatTimeAgo("2026-12-24T11:30:00Z", now)).toBe("30m ago");
  expect(A.formatTimeAgo("2026-12-22T12:00:00Z", now)).toBe("2d ago");
  const pr = A.findPr("Opened https://github.com/o/r/pull/12 for you");
  expect(pr).toEqual({ repo: "o/r", number: 12, url: "https://github.com/o/r/pull/12" });
  expect(A.editorLink("o/r", 12)).toBe("ide?repo=o/r&pr=12");
  expect(A.findPr("http://github.com/o/r/pull/1")).toBe(null);
});
test("settings summary lists hooks and mcp servers, tolerates bad JSON", () => {
  const d = A.describeSettings(JSON.stringify({ hooks: { PreToolUse: [{ match: "edit_file", command: "./c.sh" }] }, mcpServers: { fs: { command: "npx" } } }));
  expect(d.hooks).toEqual(["PreToolUse: edit_file -> ./c.sh"]); expect(d.mcp).toEqual(["fs: npx"]);
  expect(A.describeSettings("{").error).toBe(true);
});
test("the token is only used in one fetch to api.github.com, in an Authorization header", () => {
  expect((SRC.match(/\bfetch\s*\(/g) || []).length).toBe(1);
  expect(SRC).toContain('var API = "https://api.github.com";');
  expect(SRC).toMatch(/var url = path\.indexOf\(API \+ "\/"\) === 0 \? path : API \+ path;/);
  expect((SRC.match(/Authorization/g) || []).length).toBe(1);
  expect(SRC).toContain('headers.Authorization = "Bearer " + tk;');
  expect((SRC.match(/getToken\(\)|TOKEN_KEY/g) || []).length).toBeGreaterThan(0);
  // the token is never written to the page or the console
  expect(SRC).not.toMatch(/console\./);
  expect(SRC).not.toMatch(/innerHTML\s*=[^;]*getToken|textContent\s*=[^;]*getToken\(\)\s*[;+]/);
  expect(SRC).toContain('"syok-code-gh-token"'); expect(SRC).toContain('"syok-code-repo"');
  expect(SRC).not.toMatch(/https?:\/\/(?!api\.github\.com|github\.com)/);
});
test("the workflow name and trigger match what the CLI writes", () => {
  const act = readFileSync(join(import.meta.dir, "..", "src", "action.ts"), "utf8");
  expect(act).toContain('WORKFLOW_PATH = ".github/workflows/syok.yml"');
  expect(SRC).toContain('var WORKFLOW = ".github/workflows/syok.yml";');
  expect(act).toContain('"@syok"');
});
