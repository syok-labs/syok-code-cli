// Syok Bot plan v5, Phase 20a, fixed tests (verbatim):
//  C2  On a fixed set of 10 tasks in a fixed repository, with and without CodeGraph, tokens used are measured and published;
//      the claim "fewer tokens" is made only if the median is lower; no result is rewritten.
//  P15 Unproven token-saving claims: no savings claim published until C2 measures it.
// Written before bench/codegraph-c2/c2.ts. Never loosen; if a test fails, change the method.
import { test, expect } from "bun:test";
import { mkdtempSync, readFileSync, writeFileSync, readdirSync, statSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import * as C2 from "../bench/codegraph-c2/c2.ts";

const ROOT = join(import.meta.dir, "..");
const pair = (task: string, without: number, withCg: number) => [
  { task, arm: "without" as const, tokens: without, ok: true }, { task, arm: "with" as const, tokens: withCg, ok: true },
];

test("C2 the task set is fixed: exactly 10 tasks, one repository pinned to one full commit", () => {
  const t = C2.loadTasks();
  expect(t.tasks.length).toBe(10);
  expect(new Set(t.tasks.map((x) => x.id)).size).toBe(10);
  expect(t.repo).toMatch(/^https:\/\/github\.com\/[\w.-]+\/[\w.-]+$/); expect(t.commit).toMatch(/^[0-9a-f]{40}$/);
  for (const x of t.tasks) { expect(x.prompt.length).toBeGreaterThan(20); expect(x.prompt).not.toMatch(/codegraph/i); } // the prompt never steers toward the tool
  expect(C2.taskSetHash(t)).toBe(t.sha256); // any change to the set is visible: its hash is pinned in the file
});
test("C2 both arms run every task; tokens are measured per run", () => {
  const plan = C2.plan(C2.loadTasks());
  expect(plan.length).toBe(20);
  for (const id of C2.loadTasks().tasks.map((x) => x.id)) expect(plan.filter((p) => p.task === id).map((p) => p.arm).sort()).toEqual(["with", "without"]);
  expect(C2.tokensOf(JSON.stringify({ summary: "x", tokens: 1234, steps: 3 }))).toBe(1234);
  expect(C2.tokensOf("not json")).toBeNull();
});
test("C2 'fewer tokens' only when the median with CodeGraph is lower; equal or higher = no claim", () => {
  const lower = C2.summarize(Array.from({ length: 10 }, (_, i) => pair(`t${i}`, 1000, 900)).flat());
  expect(lower.claim).toBe(true); expect(lower.text).toMatch(/fewer tokens/);
  const equal = C2.summarize(Array.from({ length: 10 }, (_, i) => pair(`t${i}`, 1000, 1000)).flat());
  expect(equal.claim).toBe(false); expect(equal.text).not.toMatch(/fewer tokens/);
  const higher = C2.summarize(Array.from({ length: 10 }, (_, i) => pair(`t${i}`, 1000, 1100)).flat());
  expect(higher.claim).toBe(false); expect(higher.text).not.toMatch(/fewer|saves?|less/i);
  // mean lower but median not lower: no claim
  const skew = C2.summarize([...pair("t0", 100000, 10), ...Array.from({ length: 9 }, (_, i) => pair(`t${i + 1}`, 1000, 1001)).flat()]);
  expect(skew.claim).toBe(false);
});
test("C2 an incomplete run (fewer than 10 tasks with both arms, or a failed run) makes no claim", () => {
  expect(C2.summarize(Array.from({ length: 9 }, (_, i) => pair(`t${i}`, 1000, 10)).flat()).claim).toBe(false);
  const r = Array.from({ length: 10 }, (_, i) => pair(`t${i}`, 1000, 10)).flat(); r[1].ok = false;
  expect(C2.summarize(r).claim).toBe(false);
});
test("C2 published results are append-only: every line carries the hash of the one before; an edited or removed line is caught", () => {
  const f = join(mkdtempSync(join(tmpdir(), "c2-")), "results.jsonl");
  for (const x of pair("t0", 1000, 900)) C2.append(f, x);
  C2.append(f, { task: "t1", arm: "without", tokens: 5, ok: true });
  expect(C2.verify(f).ok).toBe(true);
  const lines = readFileSync(f, "utf8").trim().split("\n");
  writeFileSync(f, lines.map((l, i) => (i === 0 ? l.replace('"tokens":1000', '"tokens":10') : l)).join("\n") + "\n");
  expect(C2.verify(f).ok).toBe(false);
  writeFileSync(f, [lines[0], lines[2]].join("\n") + "\n");
  expect(C2.verify(f).ok).toBe(false);
});
test("C2 a real run needs an explicit yes (it spends the owner's AI credits)", () => {
  expect(C2.mayRun(["--dry-run"])).toEqual({ run: false, why: expect.stringMatching(/dry run/i) });
  expect(C2.mayRun([]).run).toBe(false);
  expect(C2.mayRun(["--yes"]).run).toBe(true);
});
test("P15 no savings claim about CodeGraph is published unless C2's published results support it", () => {
  const files: string[] = ["README.md"];
  const walk = (d: string) => { for (const f of readdirSync(join(ROOT, d))) { const p = join(d, f); if (statSync(join(ROOT, p)).isDirectory()) walk(p); else if (/\.(md|html|ts|js|json|txt)$/.test(f) && !/\.test\.ts$/.test(f)) files.push(p); } };
  for (const d of ["site", "src", "vscode", "jetbrains"]) if (existsSync(join(ROOT, d))) walk(d);
  const claims: string[] = [];
  for (const f of files) {
    const s = readFileSync(join(ROOT, f), "utf8");
    if (!/codegraph/i.test(s)) continue;
    for (const m of s.matchAll(C2.CLAIM)) claims.push(`${f}: ${m[0]}`);
  }
  const pub = C2.published();
  if (!pub.ok || !pub.summary.claim) expect(claims).toEqual([]);
});
test("P15 setup's own words about CodeGraph promise nothing", () => {
  const s = readFileSync(join(ROOT, "src", "codegraph.ts"), "utf8");
  expect([...s.matchAll(C2.CLAIM)].map((m) => m[0])).toEqual([]);
  expect(s).toMatch(/measured, not promised/);
});
