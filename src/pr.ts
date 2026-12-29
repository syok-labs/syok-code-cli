import { spawnSync } from "node:child_process";
import { mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { checkCommand } from "./perm.ts";
import { ProofLog, readCommand } from "./proof.ts";
import { gitChanges, mdCode, prSection, readFirst, recordOf, type TestRecord } from "./readfirst.ts";
import { READONLY } from "./tools.ts";

export type Run = (cmd: string, args: string[], cwd: string) => { code: number; out: string };
export const realRun: Run = (cmd, args, cwd) => {
  const env: Record<string, string | undefined> = { ...process.env }; delete env.SYOK_API_KEY;
  const r = spawnSync(cmd, args, { cwd, encoding: "utf8", timeout: 120_000, env: env as any });
  return { code: r.status ?? 1, out: ((r.stdout || "") + (r.stderr || "") + (r.error ? String(r.error.message) : "")).trim() };
};
export const slug = (s: string) => s.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 40) || "change";

/** The job for a read-only reviewer: the pull request text and diff, read through the GitHub command line (gh). */
export function reviewTask(ref: string, run: Run, cwd: string): { task?: string; error?: string } {
  const info = run("gh", ["pr", "view", ref, "--json", "title,body,baseRefName,headRefName,files"], cwd);
  if (info.code) return { error: "Could not read the pull request with gh: " + info.out.slice(0, 300) };
  const diff = run("gh", ["pr", "diff", ref], cwd);
  if (diff.code) return { error: "Could not read the diff with gh: " + diff.out.slice(0, 300) };
  return { task: "Review this pull request. Find real bugs, missing error handling, security problems, missing tests and unclear code. For each finding give the file and line, why it matters and a concrete fix. Skip style nitpicks. If it is fine, say so briefly. You may read the project files for context; change nothing.\n\nPull request:\n" + info.out.slice(0, 6000) + "\n\nDiff:\n" + diff.out.slice(0, 60000) };
}
/** What one saved chat recorded: proof.ts reads its commands and their results again. `dirty`: after the last test run something ran
 * that may have changed files. null: the chat changed and tested nothing. */
function replay(root: string, messages: any[]): { record: TestRecord; dirty: boolean } | null {
  const log = new ProofLog(root); const results = new Map<string, string>();
  for (const m of messages) if (m?.role === "tool" && typeof m.content === "string") results.set(m.tool_call_id, m.content);
  let dirty = false, lost = false, seen = false;
  for (const m of messages) for (const t of m?.role === "assistant" && Array.isArray(m.tool_calls) ? m.tool_calls : []) {
    const name = String(t?.function?.name || ""), out = results.get(t.id) || ""; let a: any = {}; try { a = JSON.parse(t.function.arguments || "{}"); } catch {}
    if (name === "edit_file" || name === "write_file") { if (/^(Edited|Wrote) /.test(out)) { log.edit(String(a.path || "")); seen = true; } continue; }
    if (READONLY.has(name) && !(name === "lsp" && a.action === "rename")) continue;
    if (/^(todo|web_search|web_fetch|remember|bg_stop|pty_stop|job_stop)$/.test(name) || (name === "delegate" && String(a.role || "explorer") === "explorer")) continue; // these change no project file
    if (name === "bg_output" || name === "job_output") { log.done(name.replace("output", "start") + a.id, out); continue; }
    const cmd = String(a.command || "");
    const test = (name === "run_command" || name === "bg_start" || name === "job_start") && readCommand(cmd)?.kind;
    if (test === "test") {
      seen = true; lost = false; dirty = !!readCommand(cmd)?.more && checkCommand(cmd, {}) !== "safe"; // "npm test && sed -i ..." changes files after the tests
      if (name === "run_command") { log.command(cmd, out); lost = !/\[(?:finished, )?exit code (-?\d+|none)\]/.test(out); } // the result was shortened away
      else { const id = /^Started (?:background|saved) job (\d+)/.exec(out)?.[1]; if (id) { log.started(name + id, cmd); log.done(name + id, out); } else lost = true; }
    } else if ((!test && !(name === "run_command" && checkCommand(cmd, {}) === "safe")) || /\s--(fix|write)\b/.test(cmd)) { dirty = true; seen = true; } // a build or check is fine unless it rewrites files
  }
  if (!seen) return null;
  const record = recordOf(log.check(""));
  if (lost && record.verdict !== "NOT PASSED") return { record: { ...record, verdict: "not run", detail: "the result of the last test run is not in the saved chat" }, dirty };
  return { record, dirty };
}
/** The test result recorded in the newest saved chat of this project that changed or tested something. `files` are the pull
 * request's files (from `top`): one that changed after that chat was saved takes "passed" away. A chat that came with the
 * repository (tracked by git) is not a record of anything that happened here. */
export function chatRecord(root: string, files: string[], tracked: (file: string) => boolean = () => false, top = root): TestRecord {
  const dir = join(root, ".syok", "sessions"); const chats: Array<{ updated: number; messages: any[] }> = [];
  try { for (const n of readdirSync(dir)) if (n.endsWith(".json") && !tracked(".syok/sessions/" + n)) try { const s = JSON.parse(readFileSync(join(dir, n), "utf8")); if (Array.isArray(s.messages)) chats.push({ updated: Date.parse(s.updated) || 0, messages: s.messages }); } catch {} } catch {}
  for (const chat of chats.sort((a, b) => b.updated - a.updated)) {
    const r = replay(root, chat.messages); if (!r) continue;
    if (r.record.verdict !== "passed") return r.record;
    const not = (why: string): TestRecord => ({ verdict: "not run", detail: `${r.record.detail}; ${why}`, changes: r.record.changes });
    if (r.dirty) return not("other commands or helpers ran after that, so files may have changed");
    const newer = files.find((f) => { if (f.startsWith(".syok/")) return false; try { return statSync(join(top, f)).mtimeMs > chat.updated + 2000; } catch { return false; } });
    return newer ? not(`${newer} changed after that chat`) : r.record;
  }
  return recordOf(undefined);
}
/** The body of a `syok pr` pull request: the recorded test result and the files to read first, from git. */
function prBody(run: Run, cwd: string): string {
  const git = (args: string[]) => run("git", ["-c", "core.quotepath=off", ...args], cwd);
  let from = "";
  const head = git(["symbolic-ref", "-q", "--short", "refs/remotes/origin/HEAD"]);
  for (const base of [head.code ? "" : head.out, "origin/main", "origin/master", "main", "master"]) {
    if (!base) continue; const r = git(["merge-base", base, "HEAD"]); if (!r.code && /^[0-9a-f]{40,64}$/.test(r.out)) { from = r.out; break; }
  }
  const changed = gitChanges(git, from || "HEAD~1");
  const top = git(["rev-parse", "--show-toplevel"]);
  const record = chatRecord(cwd, (changed || []).filter((f) => !f.deleted).map((f) => f.path), (f) => !!git(["ls-files", "--", f]).out, top.code || !top.out ? cwd : top.out);
  const section = prSection(record, readFirst(changed || []).first);
  return "Opened with Syok Code.\n\n" + section + (changed ? "" : "\n\nThe list of changed files could not be read, so there is no " + mdCode("Read first") + " list.");
}
export type Approve = (what: string, detail: string) => Promise<boolean>;
/** Commit the current changes on a new branch, push it and open a pull request. Never forces, never touches secrets files. */
export async function openPr(title: string, run: Run, cwd: string, approve: Approve): Promise<{ ok: boolean; message: string; url?: string }> {
  const st = run("git", ["status", "--porcelain"], cwd);
  if (st.code) return { ok: false, message: "This folder is not a git repository (or git failed): " + st.out.slice(0, 200) };
  if (!st.out.trim()) return { ok: false, message: "Nothing to commit: there are no changes." };
  const cur = run("git", ["branch", "--show-current"], cwd).out.trim();
  const branch = /^(main|master|trunk|develop)?$/.test(cur) ? "syok/" + slug(title) : cur;
  if (!(await approve("commit, push and open a pull request on branch " + branch, st.out.slice(0, 1500)))) return { ok: false, message: "Not done: you did not approve." };
  const steps: Array<[string, string[]]> = [];
  if (branch !== cur) steps.push(["git", ["checkout", "-b", branch]]);
  steps.push(["git", ["add", "-A", "--", ".", ":(exclude).env", ":(exclude).env.*", ":(exclude)*.pem", ":(exclude)*.key", ":(exclude).syok/sessions", ":(exclude).syok/jobs", ":(exclude).syok/remote"]]); // chats and job logs stay on this computer
  steps.push(["git", ["commit", "-m", title]]);
  steps.push(["git", ["push", "-u", "origin", branch]]);
  for (const [c, a] of steps) { const r = run(c, a, cwd); if (r.code) return { ok: false, message: "Stopped at: " + c + " " + a.slice(0, 2).join(" ") + "\n" + r.out.slice(0, 400) }; }
  const dir = mkdtempSync(join(tmpdir(), "syok-pr-")); let pr: { code: number; out: string };
  try { // a file, not an argument: Windows limits how long a command line may be
    const file = join(dir, "body.md"); let body = "Opened with Syok Code."; try { body = prBody(run, cwd); } catch {}
    writeFileSync(file, body); pr = run("gh", ["pr", "create", "--title", title, "--body-file", file], cwd);
  } finally { try { rmSync(dir, { recursive: true, force: true }); } catch {} }
  if (pr.code) return { ok: false, message: "The branch " + branch + " was pushed, but the pull request failed: " + pr.out.slice(0, 300) };
  const url = (pr.out.match(/https:\/\/\S+/) || [""])[0];
  return { ok: true, url, message: "Pull request opened: " + (url || pr.out) };
}
