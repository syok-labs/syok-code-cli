// Browser editor and review page (site/ide.*): free checks, no network, no AI.
import { test, expect } from "bun:test";
import { readFileSync, statSync } from "node:fs";
import { join } from "node:path";

const DIR = join(import.meta.dir, "..", "site");
const rd = (f: string) => readFileSync(join(DIR, f), "utf8");
const ide = require(join(DIR, "ide.js"));

test("utf-8 base64 round trip keeps emoji and non-Latin text", () => {
  const s = "héllo 😀 世界 مرحبا\nline2\r\n";
  expect(ide.b64ToUtf8(ide.utf8ToB64(s))).toBe(s);
  expect(ide.b64ToUtf8("aGk=\n")).toBe("hi");
  const big = "😀x".repeat(50000);
  expect(ide.b64ToUtf8(ide.utf8ToB64(big))).toBe(big);
});

test("isBinaryLike", () => {
  expect(ide.isBinaryLike("plain text\nok")).toBe(false);
  expect(ide.isBinaryLike("a\u0000b")).toBe(true);
  expect(ide.isBinaryLike("\ufffd".repeat(50) + "abc")).toBe(true);
});

test("buildTree: folders first, sorted, big input, noise hidden", () => {
  const e = [
    { path: "z.txt", type: "blob" }, { path: "src", type: "tree", sha: "S1" },
    { path: "src/b.ts", type: "blob" }, { path: "src/a.ts", type: "blob" },
    { path: "node_modules/x/i.js", type: "blob" }, { path: ".git/HEAD", type: "blob" },
    { path: "empty", type: "tree", sha: "E1" },
  ];
  const t = ide.buildTree(e, { hideNoise: true });
  expect(t.children.map((c: any) => c.name)).toEqual(["empty", "src", "z.txt"]);
  expect(t.children[1].children.map((c: any) => c.name)).toEqual(["a.ts", "b.ts"]);
  expect(t.children[0].sha).toBe("E1");
  expect(ide.buildTree(e, {}).children.map((c: any) => c.name)).toContain("node_modules");
  const many = Array.from({ length: 60000 }, (_, i) => ({ path: `d${i % 300}/s${i % 7}/f${i}.ts`, type: "blob" }));
  const t0 = Date.now();
  const big = ide.buildTree(many, {});
  expect(big.children.length).toBe(300);
  expect(Date.now() - t0).toBeLessThan(3000);
});

test("parsePatch: hunks, line numbers, no-newline marker", () => {
  const p = "@@ -1,3 +1,3 @@ fn\n a\n-b\n+B\n c\n@@ -10 +10,2 @@\n-x\n+y\n+z\n\\ No newline at end of file";
  const h = ide.parsePatch(p);
  expect(h.length).toBe(2);
  expect(h[0].lines.map((l: any) => l.t)).toEqual(["ctx", "del", "add", "ctx"]);
  expect(h[0].lines[1]).toMatchObject({ o: 2, n: 0, text: "b" });
  expect(h[0].lines[2]).toMatchObject({ o: 0, n: 2, text: "B" });
  expect(h[1].lines[2]).toMatchObject({ t: "add", n: 11 });
  expect(h[1].lines[3].t).toBe("meta");
  expect(ide.parsePatch("")).toEqual([]);
  expect(ide.parsePatch(undefined)).toEqual([]);
});

test("renames are labelled", () => {
  expect(ide.fileLabel({ filename: "b.ts", previous_filename: "a.ts" })).toBe("a.ts \u2192 b.ts");
  expect(ide.fileLabel({ filename: "b.ts" })).toBe("b.ts");
});

test("newBranchName and parseQuery", () => {
  expect(ide.newBranchName(new Date(2026, 11, 5, 9, 7))).toBe("syok-edit-202612050907");
  expect(ide.parseQuery("?repo=a/b&ref=dev&path=src/a.ts")).toMatchObject({ owner: "a", name: "b", ref: "dev", path: "src/a.ts", pr: 0, error: "" });
  expect(ide.parseQuery("?repo=a/b&pr=12").pr).toBe(12);
  expect(ide.parseQuery("?repo=a/b&pr=x").error).not.toBe("");
  expect(ide.parseQuery("?repo=a b").error).not.toBe("");
  expect(ide.parseQuery("?repo=a/b&ref=x..y").error).not.toBe("");
  expect(ide.parseQuery("?repo=a/b&path=../x").path).toBe("");
  expect(ide.parseQuery("").repo).toBe("");
});

test("esc escapes markup", () => {
  expect(ide.esc(`<img src=x onerror="a">&'`)).toBe("&lt;img src=x onerror=&quot;a&quot;&gt;&amp;&#39;");
});

test("network: only api.github.com, token only in the Authorization header", () => {
  const j = rd("ide.js");
  expect(j.match(/fetch\(/g)!.length).toBe(1);
  expect(j).toContain("fetch(API + path");
  expect(j).toContain('var API = "https://api.github.com";');
  expect(j).not.toMatch(/XMLHttpRequest|importScripts|sendBeacon|WebSocket|console\./);
  for (const m of j.matchAll(/https?:\/\/[^\s"'`)]+/g)) expect(m[0]).toMatch(/^https:\/\/(api\.github\.com|github\.com)/);
  expect(j.match(/Authorization/g)!.length).toBe(1);
  expect(j).toContain('h.Authorization = "Bearer " + token');
  expect(j).not.toMatch(/access_token|[?&]token=/);
  // the token variable is only read for: the header, the "has token" checks
  for (const l of j.split("\n")) {
    if (!/\btoken\b/.test(l)) continue;
    if (/\+\s*token\b/.test(l)) expect(l).toContain("h.Authorization");
    if (/(say|textContent|innerHTML|Error)\b.*\btoken\b[^"]/.test(l)) expect(l).not.toMatch(/\+\s*token|\$\{token/);
  }
});

test("ide.html: only site files, no inline handlers, no inline script", () => {
  const h = rd("ide.html");
  for (const m of h.matchAll(/<(?:link|script|img)\b[^>]*?\s(?:href|src)="([^"]*)"/g)) {
    if (m[0].includes('rel="canonical"') || m[0].includes('rel="icon"')) continue;
    expect(m[1]).toMatch(/^\/syok-code\/(base\.css|ide\.css|ide\.js|ide-usage\.js)$/);
  }
  expect(h).not.toMatch(/\son[a-z]+\s*=/i);
  expect(h).not.toMatch(/<script(?![^>]*\ssrc=)/);
  expect(h).not.toMatch(/@import|<iframe/);
});

test("size caps and forbidden words", () => {
  expect(statSync(join(DIR, "ide.js")).size).toBeLessThanOrEqual(30 * 1024);
  expect(statSync(join(DIR, "ide.css")).size).toBeLessThanOrEqual(20 * 1024);
  expect(statSync(join(DIR, "ide.html")).size).toBeLessThanOrEqual(20 * 1024);
  for (const f of ["ide.html", "ide.css", "ide.js"]) {
    const s = rd(f);
    expect(s, f).not.toMatch(/malaysia|\bKL\b|founder/i);
    expect(s, f).not.toMatch(/ghp_[A-Za-z0-9]{10,}/);
  }
});

test("ide.css: hidden parts stay hidden, and the status line has no colored bar", () => {
  const c = readFileSync(join(import.meta.dir, "..", "site", "ide.css"), "utf8");
  expect(c).toContain("[hidden]{display:none!important}");
  expect(/\n\.status\{[^}]*\}/.exec(c)?.[0]).toContain("background:none");
});

test("editor counts time in Syok Code on Syok's site only", () => {
  expect(rd("ide.html")).toContain('<script src="/syok-code/ide-usage.js"></script>');
  const run = (hostname: string) => {
    const added: any[] = [], tracked: string[] = [], w: any = {};
    new Function("window", "location", "document", rd("ide-usage.js"))(w, { hostname }, { createElement: () => ({}), head: { appendChild: (t: any) => added.push(t) } });
    w.SyokHeader = { track: (t: string) => tracked.push(t) };
    added[0]?.onload();
    return { srcs: added.map((t) => t.src), tracked };
  };
  expect(run("syok-ai.com")).toEqual({ srcs: ["/syok-header.js"], tracked: ["code"] });
  expect(run("example.com")).toEqual({ srcs: [], tracked: [] });
  expect(run("notsyok-ai.com")).toEqual({ srcs: [], tracked: [] });
});
