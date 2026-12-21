// "syok action" with a failing `gh pr create`: the comment should include the usage footer.
import { test, expect } from "bun:test";
import { spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, writeFileSync, mkdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { parseEvent, runAction } from "../src/action.ts";
import { realRun, type Run } from "../src/pr.ts";
import { cleanEnv, SECRET_ENV } from "../src/shell.ts";
import { tmpProject, tmpDir } from "./helpers.ts";

const git = (cwd: string, ...a: string[]) => { const r = spawnSync("git", ["-c", "user.name=t", "-c", "user.email=t@t", "-c", "init.defaultBranch=main", ...a], { cwd, encoding: "utf8" }); if (r.status !== 0) throw new Error("git " + a.join(" ") + ": " + r.stderr); return r.stdout.trim(); };
function repo(files: Record<string, string> = { "a.js": "module.exports = 1;\n" }) {
  const remote = tmpDir("remote-"); git(remote, "init", "-q", "--bare");
  const work = tmpProject(files); git(work, "init", "-q"); git(work, "add", "-A"); git(work, "commit", "-qm", "first"); git(work, "branch", "-M", "main"); git(work, "remote", "add", "origin", remote); git(work, "push", "-q", "-u", "origin", "main");
  return { remote, work };
}
const comment = (body: string, o: any = {}) => ({ action: "created", comment: { id: 77, body, user: { login: o.login ?? "lau", type: o.type ?? "User" }, author_association: o.assoc ?? "OWNER" }, issue: { number: o.number ?? 12, title: o.title ?? "Value is wrong", body: o.issueBody ?? "It should be 2.", user: { login: "reporter" }, ...(o.pr ? { pull_request: {} } : {}) } });
function harness(ev: any, name: string, agent: (task: string, o: { readOnly: boolean }, work: string) => Promise<any> | any, o: { files?: Record<string, string>; env?: Record<string, string>; gh?: (args: string[]) => { code: number; out: string } | undefined; prBranch?: string; options?: any; wait?: () => void } = {}) {
  const r = repo(o.files); const evFile = join(tmpDir("ev-"), "event.json"); writeFileSync(evFile, JSON.stringify(ev));
  if (o.prBranch) { git(r.work, "checkout", "-q", "-b", o.prBranch); writeFileSync(join(r.work, "pr.txt"), "pr work\n"); git(r.work, "add", "-A"); git(r.work, "commit", "-qm", "pr work"); git(r.work, "push", "-q", "-u", "origin", o.prBranch); git(r.work, "checkout", "-q", "main"); }
  const ghCalls: string[][] = []; const bodies: string[] = []; const tasks: string[] = []; const logs: string[] = [];
  const run: Run = (cmd, args, cwd) => {
    if (cmd !== "gh") return realRun(cmd, args, cwd);
    ghCalls.push(args);
    const i = args.indexOf("--body-file"); if (i >= 0) bodies.push(readFileSync(args[i + 1], "utf8"));
    const custom = o.gh?.(args); if (custom) return custom;
    if (args[0] === "pr" && args[1] === "checkout") { const c = realRun("git", ["checkout", "-q", o.prBranch || "main"], cwd); return { code: c.code, out: c.out }; }
    if (args[0] === "pr" && args[1] === "view") return { code: 0, out: "false" };
    if (args[0] === "pr" && args[1] === "create") return { code: 1, out: "error: not permitted to create pull requests" };
    return { code: 0, out: "" };
  };
  const go = () => runAction({ run, log: (s) => logs.push(s), root: r.work, env: { GITHUB_EVENT_NAME: name, GITHUB_EVENT_PATH: evFile, GITHUB_REPOSITORY: "me/app", SYOK_BASE_URL: "https://me.example", SYOK_API_KEY: "syk_x", ...(o.env || {}) }, agent: async (task, opt) => { tasks.push(task); return agent(task, opt, r.work); }, ...(o.options ? { options: o.options } : {}), ...(o.wait ? { wait: o.wait } : {}) });
  return { ...r, go, ghCalls, bodies, tasks, logs };
}
const edit = (file: string, text: string, summary = "Set the value to 2 and ran the tests."): any => async (_t: string, _o: any, work: string) => { mkdirSync(join(work, file, ".."), { recursive: true }); writeFileSync(join(work, file), text); return { summary, stopped: "finished", touched: [file], usageLine: "3 AI calls, 2.0k tokens in, 100 out", check: { command: "npm run typecheck", passed: true } }; };

test("action-usage-footer: when gh pr create fails, the comment includes the usage footer", async () => {
  const ev = { action: "opened", issue: { number: 7, title: "Task", body: "@syok set the value to 2", user: { login: "lau" }, author_association: "OWNER" } };
  const h = harness(ev, "issues", edit("a.js", "module.exports = 2;\n"), { gh: (args) => args[0] === "pr" && args[1] === "create" ? { code: 1, out: "error: not permitted to create pull requests" } : undefined });
  await h.go();
  const comment = h.bodies.at(-1)!;
  expect(comment).toContain("3 AI calls, 2.0k tokens in, 100 out");
});
