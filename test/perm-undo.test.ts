import { test, expect } from "bun:test";
import { mkdirSync, writeFileSync, readFileSync, existsSync } from "node:fs";
import { join } from "node:path";
import { allowCommand, checkCommand, irreversible, type Settings } from "../src/perm.ts";
import { makeCtx, runTool } from "../src/tools.ts";
import { loadRules, parseRule, emptyRules } from "../src/rules.ts";
import { typedProblem, ptySupported } from "../src/pty.ts";
import { DEFAULT } from "../src/profiles.ts";
import { tmpProject, tmpDir } from "./helpers.ts";

const lx = (c: string, s: Settings = {}) => checkCommand(c, s, "linux");
const never = async () => { throw new Error("nobody should be asked"); };
const auto = (c: string, s: Settings = {}) => allowCommand("auto", never, c, s);

// A forced push in every way git lets you write one. Before: only "--force" and a lone "-f" straight after "git push" were seen.
const FORCED = [
  "git push --force origin main", "git push -f", "git push --force-with-lease",
  "git push origin +main", "git push origin '+main'", "git push origin \"+main\"", "git push origin \\+main", "git push origin +HEAD:main", "git push origin +refs/heads/*:refs/heads/*", "git push origin main +dev", "git push origin -- +main", "git push -u origin +main:main",
  "git push -uf origin main", "git push -fu origin main", "git push --mirror", "git push --mirror origin",
  "git -C sub push origin +main", "git -C sub push --force", "git --git-dir=x/.git push -f", "git -c push.default=current push origin +main",
  "git -c remote.origin.push=+refs/heads/main push", "git -c remote.origin.mirror=true push origin", "git config remote.origin.push +refs/heads/main:refs/heads/main",
  "cd x && git push origin +main", "(git push origin +main)", "bash -c 'git push origin +main'", "bash -lc \"git push origin +main\"", "echo $(git push origin +main)", "echo \"`git push origin +main`\"", "true; env A=1 git push origin +main", "GIT_SSH=x git push origin +main", "timeout 30 git push origin +main", "/usr/bin/git push origin +main",
  "git push origin {+main,dev}", "X=+main; git push origin $X", "eval 'git push origin +main'", "bash <<E\ngit push origin +main\nE", "git \\\n  push origin +main", "if true; then git push origin +main; fi", "git push origin 2>&1 +main", "git push origin $'+main'",
];
test("every form of a forced push is blocked, in every mode", async () => {
  for (const c of FORCED) expect([c, lx(c)]).toEqual([c, "deny"]);
  for (const c of ["git.exe push origin +main", "git push origin ^+main", "git push origin `+main", "cmd /c git push origin +main", "powershell -Command \"git push origin +main\""]) expect([c, checkCommand(c, {}, "win32")]).toEqual([c, "deny"]);
  expect(typedProblem("git push origin +main")).toContain("blocked");
});
test("an ordinary push, and a plus sign elsewhere, is not a forced push", () => {
  for (const c of ["git push", "git push origin main", "git push -u origin feat/x", "git push origin HEAD:main", "git push origin c++", "git push origin feature+fix", "git push --tags", "git push --follow-tags origin main",
    "git commit -m 'explain git push origin +main'", "echo 1 +2", "git log +main", "git push origin main && date +%s", "cat > notes.md <<'E'\nnever run git push origin +main\nE"]) expect([c, lx(c) === "deny"]).toEqual([c, false]);
});

const GONE: Array<[string, string]> = [
  ["dropdb shop", "dropdb"], ["psql -c 'DROP DATABASE shop'", "psql"], ["psql \"$URL\" -c \"drop schema public cascade\"", "psql"], ["mysql -e 'TRUNCATE TABLE users'", "mysql"], ["sqlite3 a.db 'delete from users'", "sqlite3"],
  ["echo 'DROP TABLE users;' | psql shop", "psql"], ["psql shop <<E\nDROP TABLE users;\nE", "psql"], ["redis-cli FLUSHALL", "redis-cli"], ["mongosh shop --eval 'db.dropDatabase()'", "mongosh"],
  ["npx prisma migrate reset --force", "prisma migrate reset"], ["bundle exec rails db:drop", "rails db:drop"], ["php artisan migrate:fresh", "artisan migrate:fresh"], ["python manage.py flush --noinput", "manage.py flush"], ["docker compose exec db dropdb -U me shop", "dropdb"],
  ["terraform destroy -auto-approve", "terraform destroy"], ["terraform -chdir=infra destroy", "terraform destroy"], ["tofu apply -destroy", "tofu apply"], ["pulumi destroy --yes", "pulumi destroy"], ["kubectl delete ns prod", "kubectl delete"], ["kubectl -n prod delete pod x", "kubectl delete"], ["docker volume rm data", "docker volume rm"], ["docker compose down -v", "docker compose down"], ["aws s3 rm s3://b --recursive", "aws s3 rm"], ["aws ec2 terminate-instances --instance-ids i-1", "aws ec2 terminate-instances"], ["gh repo delete me/app --yes", "gh repo delete"], ["wrangler d1 delete shop", "wrangler d1 delete"],
  ["git push origin --delete feat", "git push"], ["git push -d origin feat", "git push"], ["git push origin :feat", "git push"], ["git push --prune origin", "git push"],
  ["git clean -fdx", "git clean"], ["git clean -xdf", "git clean"], ["git clean -fX", "git clean"], ["git -C sub clean -d -x -f", "git clean"],
  ["git stash drop", "git stash drop"], ["git stash clear", "git stash clear"], ["git reflog expire --expire=now --all", "git reflog expire"], ["git gc --prune=now", "git gc"],
  ["rm -rf .git", "rm"], ["rm -rf ./.git/", "rm"], ["rm -rf .", "rm"], ["rm -rf ./*", "rm"], ["rm -rf ../other", "rm"], ["rm -rf ~/work", "rm"], ["rm .env", "rm"], ["rm -f config/server.key", "rm"], ["find . -delete", "find"],
  ["cd a && git stash drop", "git stash drop"], ["bash -c 'terraform destroy'", "terraform destroy"], ["ls | xargs git stash drop", "git stash drop"], ["(dropdb shop)", "dropdb"], ["ssh box 'dropdb shop'", "dropdb"],
];
test("the cannot-be-undone list is recognised, however the command is written", () => {
  for (const [c, name] of GONE) expect([c, irreversible(c, "linux").map((x) => x.name)]).toEqual([c, [name]]);
  for (const [c, name] of [["Remove-Item -Recurse -Force .git", "remove-item"], ["rd /s /q .git", "rd"], ["del .env", "del"], ["Remove-Item -Force C:\\proj\\.env", "remove-item"], ["terraform.exe destroy", "terraform destroy"]] as const) expect([c, irreversible(c, "win32").map((x) => x.name)]).toEqual([c, [name]]);
});
test("ordinary work is not on the list", async () => {
  for (const c of ["rm a.txt", "rm -rf dist", "rm -rf node_modules && npm ci", "rm -rf /tmp/build-1", "rm .env.example", "git clean -n", "git clean -ndx", "git clean -fd", "git stash", "git stash pop", "git stash list", "git reset --hard", "git checkout -- .", "git gc", "git reflog",
    "terraform plan", "terraform apply", "terraform plan -destroy", "psql -c 'select 1'", "psql -c \"delete from t where id=1\"", "sqlite3 a.db 'create table t(a)'", "npx prisma migrate dev", "rails db:migrate", "docker compose down", "docker compose up -d", "kubectl get pods", "aws s3 ls", "redis-cli get a", "gh pr list",
    "git commit -m 'fix; git stash drop'", "echo 'terraform destroy'", "grep -rn 'DROP TABLE' src", "cat > a.md <<E\nterraform destroy\ndropdb x\nE", "echo drop database # psql", "find . -name '*.tmp' -delete", "npm run destroy-cache", "make clean", "cat .env"]) {
    expect([c, irreversible(c, "linux")]).toEqual([c, []]); expect([c, (await auto(c)).ok]).toEqual([c, true]);
  }
});

test("auto mode refuses them, says what the person can do, and never asks", async () => {
  for (const [c] of GONE) expect([c, (await auto(c)).ok]).toEqual([c, false]);
  const r = await auto("terraform destroy -auto-approve");
  expect(r.why).toContain("cannot be undone"); expect(r.why).toContain("their own terminal"); expect(r.why).toContain('"run_command:terraform destroy*"'); expect(r.why).toContain("~/.syok/permissions.json");
});
test("ask and accept-edits ask, with a plain warning; an allow list does not skip the question", async () => {
  for (const mode of ["ask", "accept-edits"] as const) {
    const seen: string[] = []; const yes = async (_w: string, d: string) => { seen.push(d); return true; };
    expect((await allowCommand(mode, yes, "git stash drop", { allow: ["git"] })).ok).toBe(true);
    expect(seen.length).toBe(1); expect(seen[0]).toContain("cannot be undone"); expect(seen[0]).toContain("git stash drop");
    expect((await allowCommand(mode, async () => false, "git stash drop", {})).ok).toBe(false);
  }
  expect((await allowCommand("plan", never, "git stash drop", { allow: ["git"] })).ok).toBe(false);
});
test("only the person's own rule that names the command opens it; a project's rule or a blanket rule does not", async () => {
  const rules = (raw: string, source: "user" | "project") => ({ rules: { ...emptyRules(), allow: [parseRule(raw, source)!] } });
  expect((await auto("terraform destroy -auto-approve", rules("run_command:terraform destroy*", "user"))).ok).toBe(true);
  expect((await auto("terraform -chdir=x destroy", rules("Bash:terraform destroy*", "user"))).ok).toBe(true);
  expect((await auto("terraform destroy && dropdb x", rules("run_command:terraform destroy*", "user"))).ok).toBe(false);
  for (const raw of ["run_command", "run_command:*", "run_command:terraform *", "run_command:git *"]) expect([raw, (await auto("terraform destroy", rules(raw, "user"))).ok]).toEqual([raw, false]);
  expect((await auto("terraform destroy", rules("run_command:terraform destroy*", "project"))).ok).toBe(false);
  expect((await auto("terraform destroy", { allow: ["terraform destroy"] })).ok).toBe(false); // settings.json "allow" may come from the project
  expect((await auto("git push origin +main", rules("run_command:git push*", "user"))).ok).toBe(false); // the forced push stays blocked
});
test("the whole tool, with a trusted project's allow rule: auto refuses and nothing runs; ask mode still asks", async () => {
  const d = tmpProject({ "a.txt": "1", ".syok/permissions.json": JSON.stringify({ allow: ["run_command"] }) });
  const settings: Settings = { rules: loadRules({ root: d, home: tmpDir(), trustProject: true }).rules };
  const a = makeCtx(d, "auto", never, settings, DEFAULT);
  expect(await runTool(a, "run_command", { command: "echo hit > hit.txt; rm -rf .git" })).toContain("cannot be undone");
  expect(existsSync(join(d, "hit.txt"))).toBe(false);
  for (const t of ["bg_start", "job_start"]) expect(await runTool(a, t, { command: "git stash drop" })).toContain("cannot be undone");
  const seen: string[] = []; const b = makeCtx(d, "ask", async (_w, x) => { seen.push(x); return false; }, settings, DEFAULT);
  expect(await runTool(b, "run_command", { command: "git stash drop" })).toContain("did not allow"); expect(seen.join()).toContain("cannot be undone");
});
test("an ask rule: one question, and it carries the warning", async () => {
  for (const mode of ["auto", "ask"] as const) {
  const d = tmpProject({ "a.txt": "1" }); mkdirSync(join(d, ".git")); writeFileSync(join(d, ".git", "x"), "1");
  const settings: Settings = { rules: { ...emptyRules(), ask: [parseRule("run_command:rm*", "user")!] } }; const seen: string[] = [];
  const c = makeCtx(d, mode, async (_w, x) => { seen.push(x); return true; }, settings, DEFAULT);
  expect(await runTool(c, "run_command", { command: "rm -rf .git" })).toContain("[exit code 0]");
  expect(seen.length).toBe(1); expect(seen[0]).toContain("cannot be undone"); expect(existsSync(join(d, ".git"))).toBe(false);
  expect(readFileSync(join(d, "a.txt"), "utf8")).toBe("1");
  }
});
test.skipIf(!ptySupported())("typed into an open program: a database drop is refused in auto mode and asked about in ask mode", async () => {
  const d = tmpProject({ "a.txt": "1" });
  const a = makeCtx(d, "auto", never, {}, DEFAULT);
  try {
    expect(await runTool(a, "pty_start", { command: "cat" })).toContain("Started terminal 1");
    expect(await runTool(a, "pty_send", { id: 1, text: "DROP DATABASE shop;", enter: true })).toContain("cannot be undone");
    expect(await runTool(a, "pty_send", { id: 1, text: "select 1;", enter: true })).not.toContain("cannot be undone");
  } finally { a.pty?.stopAll(); }
});
