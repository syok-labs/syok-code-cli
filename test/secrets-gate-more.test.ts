// other ways a secret value could reach the AI in the terminal program.
import { afterAll, beforeAll, test, expect } from "bun:test";
import { spawnSync } from "node:child_process";
import { symlinkSync } from "node:fs";
import { join } from "node:path";
import { runAgent } from "../src/agent.ts";
import { makeCtx, runTool } from "../src/tools.ts";
import { DEFAULT } from "../src/profiles.ts";
import { tmpProject, tmpDir, fakeAI, call } from "./helpers.ts";
const keep = { HOME: process.env.HOME, USERPROFILE: process.env.USERPROFILE };
afterAll(() => { for (const k of ["HOME", "USERPROFILE"] as const) if (keep[k] === undefined) delete process.env[k]; else process.env[k] = keep[k]; });
beforeAll(() => { const h = tmpDir("syok-home-"); process.env.HOME = h; process.env.USERPROFILE = h; });
const KEY = "tok_demo_9fQ2mZx81LpVwT7c", PW = "Zq81mmTopSecret9", WORD = "letmein";
const ENV = `PORT=3000\nDB_PASSWORD=${PW}\nSTRIPE_KEY=${KEY}\nADMIN_PASSWORD=${WORD}\n`;
test("an old saved chat (from before the protection) that holds a value is sent again as it is?", async () => {
  const d = tmpProject({ ".env": ENV });
  const history: any[] = [{ role: "system", content: "sys" }, { role: "user", content: "show env" }, { role: "assistant", content: "", tool_calls: [{ id: "o1", type: "function", function: { name: "read_file", arguments: '{"path":".env"}' } }] }, { role: "tool", tool_call_id: "o1", name: "read_file", content: "1  DB_PASSWORD=" + PW + "\n2  STRIPE_KEY=" + KEY }, { role: "assistant", content: "ok" }];
  const ai = fakeAI([{ role: "assistant", content: "done" }]);
  await runAgent({ root: d, task: "go on", base: "http://x", key: "k", mode: "auto", ask: async () => true, settings: { memory: false }, fetchImpl: ai.f, history } as any);
  const sent = JSON.stringify(ai.seen); console.log("OLD CHAT RE-SENT WITH:", [KEY, PW].filter((x) => sent.includes(x)));
});
test("git, links, sub-agent, hooks output, tool paths", async () => {
  const d = tmpProject({ ".dev.vars": ENV, "prod.env": ENV, "notes.md": "hello\n" }); symlinkSync(join(d, "prod.env"), join(d, "settings.txt"));
  for (const a of [["init", "-q"], ["add", "-f", "."], ["-c", "user.email=a@b.c", "-c", "user.name=a", "commit", "-qm", "x"]]) spawnSync("git", a, { cwd: d });
  const c = makeCtx(d, "auto", async () => true, {}, DEFAULT); const leaks: string[] = [];
  const see = async (tool: string, a: any) => { const r = await runTool(c, tool, a); for (const x of [KEY, PW, "3000", WORD]) if (r.includes(x)) leaks.push(tool + " " + JSON.stringify(a) + " -> " + x); return r; };
  await see("read_file", { path: "settings.txt" }); await see("peek_file", { path: "settings.txt" }); await see("search", { pattern: "PASSWORD" }); await see("search", { pattern: "PASSWORD", path: "settings.txt" });
  for (const cmd of ["git show HEAD:prod.env", "git log -p -1", "git diff HEAD~0 --stat; git show HEAD", "cat settings.txt", "cat < prod.env", "F=prod.env; cat $F", "cat prod.e*", "cat *.env", "while read l; do echo \"$l\"; done < .dev.vars", "node -e \"console.log(require('fs').readFileSync('prod.env','utf8'))\"", "node -e \"console.log(require('fs').readFileSync('pr'+'od.env','utf8'))\"", "source ./prod.env; echo $ADMIN_PASSWORD; echo $PORT; echo $DB_PASSWORD", "env -i sh -c '. ./prod.env; set'", "tar cf - prod.env | tar xOf -", "cp prod.env copy.txt && cat copy.txt", "git grep -n PASS", "printenv; . ./prod.env; export STRIPE_KEY; printenv STRIPE_KEY", "awk -F= '{print $2}' prod.env", "cut -c1-200 prod.env | tr a-z A-Z | tr A-Z a-z; cat prod.env | sed 's/./& /g'"]) await see("run_command", { command: cmd });
  await see("find_files", { pattern: "*.env" }); await see("list_files", { path: "." });
  console.log("T LEAKS (" + leaks.length + "):\n" + leaks.join("\n"));
});
