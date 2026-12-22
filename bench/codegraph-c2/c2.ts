// C2 (Syok Bot plan v5, Phase 20a): does CodeGraph make Syok Code use fewer tokens? Measured, not promised.
// The same 10 fixed questions (tasks.json) on one repository pinned to one commit, each answered twice in plan mode: without
// CodeGraph and with it. Every run's token count is appended to results.jsonl, each line carrying the hash of the line before,
// so no result can be rewritten or dropped unseen. The claim "fewer tokens" is printed only when all 10 pairs finished and
// the median with CodeGraph is lower than the median without. P15: nothing anywhere may claim a saving before that.
//
// A real run spends the owner's AI credits (20 runs): bun bench/codegraph-c2/c2.ts --yes   (--dry-run prints the plan only).
import { createHash } from "node:crypto";
import { appendFileSync, existsSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { spawnSync } from "node:child_process";

const DIR = import.meta.dir;
export const RESULTS = join(DIR, "results.jsonl");
/** Words that would claim a saving (P15). */
export const CLAIM = /\b(fewer|less|saves?|saving|cuts?|reduc\w*|lower)\b[^.\n]{0,40}\btokens?\b|\btokens?\b[^.\n]{0,25}\b(saved|savings?|fewer|less|reduc\w*|cut)\b/gi;

export interface TaskSet { repo: string; commit: string; tasks: { id: string; prompt: string }[]; sha256: string }
export const loadTasks = (): TaskSet => JSON.parse(readFileSync(join(DIR, "tasks.json"), "utf8"));
export const taskSetHash = (t: Pick<TaskSet, "repo" | "commit" | "tasks">) => createHash("sha256").update(JSON.stringify({ repo: t.repo, commit: t.commit, tasks: t.tasks })).digest("hex");

export type Arm = "with" | "without";
export interface Run { task: string; arm: Arm; tokens: number; ok: boolean; at?: string; note?: string }
export const plan = (t: TaskSet): { task: string; arm: Arm }[] => t.tasks.flatMap((x) => [{ task: x.id, arm: "without" as Arm }, { task: x.id, arm: "with" as Arm }]);
/** Tokens from `syok --json` output ({..., tokens: N}); null when it is not there. */
export function tokensOf(out: string): number | null {
  for (const line of out.trim().split("\n").reverse()) { try { const j = JSON.parse(line); if (typeof j?.tokens === "number" && Number.isFinite(j.tokens)) return j.tokens; } catch {} }
  return null;
}
const median = (xs: number[]) => { const s = [...xs].sort((a, b) => a - b); const n = s.length; return n ? (n % 2 ? s[(n - 1) / 2] : (s[n / 2 - 1] + s[n / 2]) / 2) : NaN; };

export interface Summary { pairs: number; medianWithout: number; medianWith: number; claim: boolean; text: string }
/** The last finished run of each task and arm counts. A claim needs all 10 tasks with both arms finished. */
export function summarize(runs: Run[], want = 10): Summary {
  const last = new Map<string, Run>(); for (const r of runs) last.set(`${r.task}|${r.arm}`, r);
  const tasks = [...new Set(runs.map((r) => r.task))];
  const done = tasks.filter((t) => last.get(`${t}|with`)?.ok && last.get(`${t}|without`)?.ok);
  const mw = median(done.map((t) => last.get(`${t}|with`)!.tokens)), mo = median(done.map((t) => last.get(`${t}|without`)!.tokens));
  const failed = [...last.values()].some((r) => !r.ok);
  const claim = done.length === want && !failed && mw < mo;
  const head = `C2: ${done.length} of ${want} tasks measured with and without CodeGraph. Median tokens without: ${Number.isFinite(mo) ? mo : "none"}; with: ${Number.isFinite(mw) ? mw : "none"}.`;
  const text = claim ? `${head} With CodeGraph, Syok Code used fewer tokens (median ${mw} against ${mo}).`
    : `${head} No claim: ${done.length < want || failed ? "the measurement is not complete" : "the median with CodeGraph is not lower"}.`;
  return { pairs: done.length, medianWithout: mo, medianWith: mw, claim, text };
}

/* ---------- append-only results ---------- */
const lineHash = (l: string) => createHash("sha256").update(l).digest("hex");
export function append(file: string, r: Run): void {
  const prev = existsSync(file) ? readFileSync(file, "utf8").trim().split("\n").filter(Boolean).pop() : undefined;
  appendFileSync(file, JSON.stringify({ ...r, at: r.at ?? new Date().toISOString(), prev: prev ? lineHash(prev) : "" }) + "\n");
}
export function verify(file: string): { ok: boolean; runs: Run[]; why?: string } {
  if (!existsSync(file)) return { ok: false, runs: [], why: "no results published" };
  const lines = readFileSync(file, "utf8").split("\n").filter(Boolean); const runs: Run[] = [];
  for (let i = 0; i < lines.length; i++) {
    let j: Run & { prev?: string }; try { j = JSON.parse(lines[i]); } catch { return { ok: false, runs, why: `line ${i + 1} is not JSON` }; }
    if (j.prev !== (i ? lineHash(lines[i - 1]) : "")) return { ok: false, runs, why: `line ${i + 1} does not follow line ${i}` };
    runs.push(j);
  }
  return { ok: true, runs };
}
export function published(): { ok: boolean; summary: Summary } {
  const v = verify(RESULTS); return { ok: v.ok, summary: summarize(v.ok ? v.runs : []) };
}

/* ---------- the real run ---------- */
export function mayRun(argv: string[]): { run: boolean; why: string } {
  if (argv.includes("--dry-run")) return { run: false, why: "Dry run: the plan is printed and nothing is spent." };
  if (!argv.includes("--yes")) return { run: false, why: "A real run makes 20 Syok Code runs on your own AI credits. Add --yes to start it." };
  return { run: true, why: "" };
}
if (import.meta.main) {
  const t = loadTasks();
  if (taskSetHash(t) !== t.sha256) { console.error("tasks.json changed but its sha256 was not updated: a changed set is a new set (new file)."); process.exit(2); }
  const m = mayRun(process.argv.slice(2));
  console.log(plan(t).map((p) => `${p.task} ${p.arm}`).join("\n"));
  if (!m.run) { console.log(m.why); process.exit(0); }
  const syok = join(DIR, "..", "..", "src", "main.ts");
  for (const p of plan(t)) {
    const work = mkdtempSync(join(tmpdir(), `c2-${p.task}-${p.arm}-`));
    const c = spawnSync("git", ["clone", "--quiet", t.repo, work]); const co = spawnSync("git", ["-C", work, "checkout", "--quiet", t.commit]);
    if (c.status !== 0 || co.status !== 0) { append(RESULTS, { task: p.task, arm: p.arm, tokens: 0, ok: false, note: "clone failed" }); continue; }
    // "with": CodeGraph as this copy's tool server (the same entry syok setup writes); "without": no tool server at all.
    const settings = p.arm === "with" ? { mcpServers: { codegraph: (await import("../../src/codegraph.ts")).entry(process.platform, (await import("../../src/codegraph.ts")).unshareWorks()) } } : {};
    spawnSync("mkdir", ["-p", join(work, ".syok")]); writeFileSync(join(work, ".syok", "settings.json"), JSON.stringify(settings));
    const prompt = t.tasks.find((x) => x.id === p.task)!.prompt;
    const r = spawnSync("bun", [syok, "--json", "--mode", "plan", "--cwd", work, prompt], { encoding: "utf8", timeout: 20 * 60_000 });
    const tok = tokensOf(String(r.stdout || ""));
    append(RESULTS, { task: p.task, arm: p.arm, tokens: tok ?? 0, ok: r.status === 0 && tok !== null, ...(r.status !== 0 ? { note: `exit ${r.status}` } : {}) });
  }
  const v = verify(RESULTS); console.log(v.ok ? summarize(v.runs).text : `The results file does not verify: ${v.why}`);
}
