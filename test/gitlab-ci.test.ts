// "syok gitlab-ci": the template and the decision from pipeline variables. No network, no GitLab.
import { test, expect } from "bun:test";
import { spawnSync } from "node:child_process";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { planFromEnv, gitlabCiFor, GITLAB_CI, writeGitlabCi, safeCiPath, gitlabCiMain } from "../src/gitlab.ts";
import { tmpDir } from "./helpers.ts";

const base = { CI_PIPELINE_SOURCE: "trigger", CI_DEFAULT_BRANCH: "main", CI_PIPELINE_ID: "555" };
const plan = (e: Record<string, string>) => planFromEnv({ ...base, ...e });

test("only trigger/api/web pipelines can start it", () => {
  for (const s of ["merge_request_event", "push", "schedule", "pipeline", "external", "", "parent_pipeline"]) expect((planFromEnv({ ...base, CI_PIPELINE_SOURCE: s, SYOK_TASK: "x" }) as any).reason, s).toMatch(/only runs for trigger, api or web/);
  for (const s of ["trigger", "api", "web"]) expect(planFromEnv({ ...base, CI_PIPELINE_SOURCE: s, SYOK_TASK: "x" }).ok, s).toBe(true);
});
test("SYOK_TASK: task, new branch from the pipeline id", () => {
  const p: any = plan({ SYOK_TASK: "fix the login test" });
  expect(p).toMatchObject({ ok: true, branch: "syok/pipeline-555", existingMr: false, mr: "" }); expect(p.task).toContain("fix the login test"); expect(p.task).toContain("Do not commit, push or open a merge request yourself");
  expect((plan({}) as any).reason).toMatch(/no task/);
});
test("merge request note: needs Developer access, /syok or @syok at the start", () => {
  const n = (note: string, acc: string | null = "30", extra: Record<string, string> = {}) => plan({ SYOK_NOTE: note, ...(acc !== null ? { SYOK_NOTE_ACCESS: acc } : {}), SYOK_MR_IID: "7", SYOK_MR_BRANCH: "feature/x", ...extra }) as any;
  for (const acc of ["10", "20", "29", "", "abc", "-30", null]) expect(n("/syok fix", acc).reason, String(acc)).toMatch(/Developer access/);
  for (const acc of ["30", "40", "50"]) expect(n("/syok fix", acc).ok, acc).toBe(true);
  const f = n("/syok fix"); expect(f).toMatchObject({ branch: "feature/x", existingMr: true, mr: "7" }); expect(f.task).toContain("merge request !7"); expect(f.task).toContain("make the failing tests or checks pass");
  expect(n("/syok all").task).toContain("Do everything this merge request asks");
  expect(n("/syok add a test").task).toContain("add a test");
  expect(n("/syok").task).toContain("Do what this merge request asks");
  expect(n("please @syok rename foo").task).toContain("rename foo");
  expect(n("hello there").reason).toMatch(/does not start with \/syok/);
  expect(n("/syokx do").reason).toMatch(/does not start with/);
});
test("branch and MR number are checked", () => {
  for (const b of ["main", "HEAD", "-x", "a..b", "a b", "a;rm -rf", "x/", "$(id)", "a.lock", "/abs", "x".repeat(201)]) expect((plan({ SYOK_TASK: "x", SYOK_MR_BRANCH: b }) as any).reason, b).toMatch(/branch/);
  for (const b of ["feature/login-fix", "syok/issue_4", "v1.2.3-fix"]) expect(plan({ SYOK_TASK: "x", SYOK_MR_BRANCH: b }).ok, b).toBe(true);
  for (const i of ["0", "-1", "7;id", "abc", "1".repeat(10)]) expect((plan({ SYOK_TASK: "x", SYOK_MR_IID: i }) as any).reason, i).toMatch(/number/);
});
test("long tasks are cut", () => { const p: any = plan({ SYOK_TASK: "a".repeat(100000) }); expect(p.task.length).toBeLessThan(45000); expect(p.task).toContain("more characters are not shown"); });

test("template: guarded rules, tokens kept from the AI, never pushes with a visible token, valid YAML", () => {
  const y = GITLAB_CI;
  expect(y).toContain("^(trigger|api|web)$"); expect(y).not.toContain("merge_request_event"); expect(y).toContain("when: never");
  expect(y).toContain("env -u SYOK_GITLAB_TOKEN -u CI_JOB_TOKEN"); expect(y).toContain("syok gitlab-ci task /tmp/syok-task.txt"); expect(y).toContain("http.extraHeader");
  expect(y).not.toMatch(/oauth2:\$\{?SYOK_GITLAB_TOKEN@/); expect(y).toContain("timeout: 30m"); expect(gitlabCiFor(90)).toContain("timeout: 90m");
  const r = spawnSync("python3", ["-c", "import sys,yaml;d=yaml.safe_load(sys.stdin);j=d['syok'];print(j['rules'][0]['if']);print(len(j['script'][0]))"], { input: y, encoding: "utf8" });
  expect(r.status, r.stderr).toBe(0); expect(r.stdout).toContain("CI_PIPELINE_SOURCE");
  const sh = spawnSync("python3", ["-c", "import sys,yaml;print(yaml.safe_load(sys.stdin)['syok']['script'][0])"], { input: y, encoding: "utf8" });
  const chk = spawnSync("sh", ["-n"], { input: sh.stdout, encoding: "utf8" }); expect(chk.status, chk.stderr).toBe(0); // the job's shell script parses
});

test("writeGitlabCi: refuses to overwrite, --force, --file, --minutes, unsafe paths", () => {
  const d = tmpDir("gl-");
  const a = writeGitlabCi(d); expect(a.ok).toBe(true); expect(a.message).toContain("SYOK_GITLAB_TOKEN"); expect(readFileSync(join(d, ".gitlab-ci.yml"), "utf8")).toBe(GITLAB_CI);
  writeFileSync(join(d, ".gitlab-ci.yml"), "mine: 1\n");
  const b = writeGitlabCi(d); expect(b.ok).toBe(false); expect(b.message).toContain("--force"); expect(readFileSync(join(d, ".gitlab-ci.yml"), "utf8")).toBe("mine: 1\n");
  expect(writeGitlabCi(d, { force: true, minutes: 45 }).ok).toBe(true); expect(readFileSync(join(d, ".gitlab-ci.yml"), "utf8")).toContain("timeout: 45m");
  expect(writeGitlabCi(d, { file: "ci/syok.yml" }).ok).toBe(true); expect(existsSync(join(d, "ci/syok.yml"))).toBe(true);
  for (const f of ["../x.yml", "/etc/x.yml", "a/../../x.yml", "x.txt", "a\\b.yml", ""]) { const r = f === "" ? safeCiPath("") : safeCiPath(f); if (f === "") expect(r).toBe(".gitlab-ci.yml"); else expect(r, f).toBeNull(); }
  expect(writeGitlabCi(d, { minutes: 5 }).ok).toBe(false); expect(writeGitlabCi(d, { minutes: 351 }).ok).toBe(false);
});

test("gitlabCiMain: template, task file with mode 600, exit codes", () => {
  const d = tmpDir("gl-"); const out: string[] = [], err: string[] = [];
  const io = (env: any) => ({ root: d, env, out: (s: string) => out.push(s), err: (s: string) => err.push(s) });
  expect(gitlabCiMain([], io({}))).toBe(0); expect(existsSync(join(d, ".gitlab-ci.yml"))).toBe(true);
  expect(gitlabCiMain(["--minutes", "abc"], io({}))).toBe(2); expect(gitlabCiMain([], io({}))).toBe(2);
  const f = join(d, "task.txt"); out.length = err.length = 0;
  expect(gitlabCiMain(["task", f], io({ ...base, SYOK_TASK: "do x", SYOK_MR_BRANCH: "feat/a", SYOK_MR_IID: "3" }))).toBe(0);
  expect(out[0]).toBe("branch=feat/a\nexisting=yes\nmr=3"); expect(readFileSync(f, "utf8")).toContain("do x");
  expect(gitlabCiMain(["task", join(d, "t2.txt")], io({ ...base, CI_PIPELINE_SOURCE: "merge_request_event", SYOK_TASK: "x" }))).toBe(3); expect(existsSync(join(d, "t2.txt"))).toBe(false); expect(err.join()).toMatch(/Nothing to do/);
  expect(gitlabCiMain(["task"], io({}))).toBe(2);
});

test("the CLI command writes the file", () => {
  const d = tmpDir("gl-"); const main = join(import.meta.dir, "../src/main.ts");
  const r = spawnSync("bun", [main, "gitlab-ci", "--cwd", d], { encoding: "utf8", env: { ...process.env, HOME: d } });
  expect(r.status, r.stderr).toBe(0); expect(readFileSync(join(d, ".gitlab-ci.yml"), "utf8")).toBe(GITLAB_CI);
  expect(spawnSync("bun", [main, "gitlab-ci", "--cwd", d], { encoding: "utf8", env: { ...process.env, HOME: d } }).status).toBe(2);
});
