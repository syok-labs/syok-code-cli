// The proof line in what people and scripts really get: plain text, --json, stream-json and a GitHub job (src/proof.ts, src/main.ts).
import { test, expect } from "bun:test";
import { spawn, spawnSync } from "node:child_process";
import { chmodSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { tmpProject, tmpDir, call } from "./helpers.ts";

const main = join(import.meta.dir, "..", "src", "main.ts");
const FAIL = `const {test}=require("node:test");const a=require("node:assert");test("one",()=>{a.equal(1,2)});\n`;
export function serve(script: any[]) {
  let i = 0; const seen: any[] = [];
  const s = Bun.serve({ port: 0, hostname: "127.0.0.1", fetch: async (req) => { seen.push(await req.json()); const m = script[Math.min(i++, script.length - 1)]; return m.__status ? new Response("down", { status: m.__status }) : new Response(JSON.stringify({ choices: [{ message: m }], usage: { prompt_tokens: 5, completion_tokens: 5, total_tokens: 10 } }), { headers: { "content-type": "application/json" } }); } });
  return { s, seen };
}
const lie = [call("run_command", { command: "node --test a.test.js" }), call("finish", { summary: "Done. All tests pass." })];
async function run(extra: string[], script: any[] = lie) {
  const dir = tmpProject({ "a.test.js": FAIL, "a.js": "1" }); const ai = serve(script);
  try {
    return await new Promise<{ out: string; err: string; code: number | null }>((res) => {
      const home = tmpDir("syok-proof-home-");
      const p = spawn("bun", [main, "-p", "fix it", "--mode", "auto", "--no-confine", "--cwd", dir, ...extra], { cwd: dir, env: { ...process.env, HOME: home, USERPROFILE: home, SYOK_BASE_URL: `http://127.0.0.1:${ai.s.port}`, SYOK_API_KEY: "dummy-key-for-test" }, stdio: ["ignore", "pipe", "pipe"] });
      let out = "", err = ""; p.stdout.on("data", (d) => (out += d)); p.stderr.on("data", (d) => (err += d)); p.on("exit", (code) => res({ out, err, code }));
    });
  } finally { ai.s.stop(true); }
}
test("-p: the warning and the recorded result stand under the AI's answer", async () => {
  const { out, code } = await run([]); const l = out.trim().split("\n"); const at = l.lastIndexOf("Done. All tests pass.");
  expect(at).toBeGreaterThan(0);
  expect(l[at + 1]).toMatch(/^WARNING: the AI says the tests pass, but they do NOT: node --test a\.test\.js ended with exit code 1, 1 failed/);
  expect(l[at + 2]).toMatch(/^Checked by Syok: node --test a\.test\.js: NOT PASSED \(exit code 1, 1 failed, [\d.]+ s\)\.$/);
  expect(l[at + 3]).toMatch(/^\(3 steps/); expect(code).toBe(0);
}, 60000);
test("--json: a new 'proof' field, the AI's own words left as they are", async () => {
  const j = JSON.parse((await run(["--json"])).out);
  expect(j.summary).toBe("Done. All tests pass."); expect(j.proof.state).toBe("failed"); expect(j.proof.warning).toContain("do NOT"); expect(j.proof.runs.at(-1)).toMatchObject({ exit: 1, passed: false });
}, 60000);
test("stream-json: one 'proof' event just before the result, which stays as it was", async () => {
  const ev = (await run(["--stream-json"])).out.trim().split("\n").map((x) => JSON.parse(x));
  expect(ev.filter((e) => e.type === "proof").length).toBe(1); expect(ev.at(-2)).toMatchObject({ type: "proof", state: "failed" });
  expect(Object.keys(ev.at(-1))).toEqual(["type", "text", "stats", "exit"]); expect(ev.at(-1).text).toBe("Done. All tests pass.");
}, 60000);
test("nothing changed, nothing run: no proof event, field or line", async () => {
  const hi = [{ role: "assistant", content: "Hello." }];
  expect((await run(["--stream-json"], hi)).out).not.toContain('"proof"'); expect(JSON.parse((await run(["--json"], hi)).out).proof).toBeUndefined(); expect((await run([], hi)).out).not.toContain("Checked by Syok");
}, 60000);

test.if(process.platform !== "win32")("a GitHub job: the pull request and the comment carry the warning and the recorded result", async () => {
  const git = (cwd: string, ...a: string[]) => { const r = spawnSync("git", ["-c", "user.name=t", "-c", "user.email=t@t", ...a], { cwd, encoding: "utf8" }); if (r.status !== 0) throw new Error(r.stderr); return r.stdout.trim(); };
  const remote = tmpDir("remote-"); git(remote, "init", "-q", "--bare");
  const work = tmpProject({ "a.test.js": FAIL, "a.js": "1\n" }); git(work, "init", "-q"); git(work, "add", "-A"); git(work, "commit", "-qm", "first"); git(work, "branch", "-M", "main"); git(work, "remote", "add", "origin", remote); git(work, "push", "-q", "-u", "origin", "main");
  const tools = tmpDir("fakegh-"), bodies = join(tools, "bodies"); mkdirSync(bodies);
  writeFileSync(join(tools, "gh"), `#!/bin/sh\nprev=""\nfor a in "$@"; do if [ "$prev" = "--body-file" ]; then cp "$a" "${bodies}/$1.md"; fi; prev="$a"; done\ncase "$1 $2" in "pr view") echo false ;; "pr create") echo "https://github.com/me/app/pull/41" ;; esac\nexit 0\n`); chmodSync(join(tools, "gh"), 0o755);
  const evFile = join(tools, "event.json");
  writeFileSync(evFile, JSON.stringify({ action: "created", comment: { id: 9, body: "@syok set it to 2", user: { login: "me", type: "User" }, author_association: "OWNER" }, issue: { number: 7, title: "Wrong value", body: "should be 2", user: { login: "reporter" } } }));
  const ai = serve([call("write_file", { path: "a.js", content: "2\n" }), ...lie]);
  try {
    const out = await new Promise<string>((res) => { const p = spawn("bun", [main, "action"], { cwd: work, env: { PATH: tools + ":" + process.env.PATH, HOME: tools, GITHUB_ACTIONS: "true", GITHUB_EVENT_NAME: "issue_comment", GITHUB_EVENT_PATH: evFile, GITHUB_REPOSITORY: "me/app", SYOK_BASE_URL: `http://127.0.0.1:${ai.s.port}`, SYOK_API_KEY: "k", GH_TOKEN: "t" }, stdio: ["ignore", "pipe", "pipe"] }); let o = ""; p.stdout.on("data", (d) => (o += d)); p.stderr.on("data", (d) => (o += d)); p.on("exit", (c) => res(o + "[exit " + c + "]")); });
    expect(out).toContain("[exit 0]");
    for (const f of ["pr.md", "issue.md"]) { const b = readFileSync(join(bodies, f), "utf8"); expect(b).toContain("**Recorded by Syok Code (not written by the AI):**"); expect(b.indexOf("**WARNING:** the AI says the tests pass, but they do NOT")).toBeGreaterThan(-1); expect(b.indexOf("**WARNING:**")).toBeLessThan(b.indexOf("Done. All tests pass.")); }
  } finally { ai.s.stop(true); }
}, 120000);
