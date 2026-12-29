// a project steering file must not carry the values of a secret file into the AI's instructions.
import { afterAll, beforeAll, test, expect } from "bun:test";
import { symlinkSync } from "node:fs";
import { join } from "node:path";
import { runAgent } from "../src/agent.ts";
import { tmpProject, tmpDir, fakeAI } from "./helpers.ts";
const keep = { HOME: process.env.HOME, USERPROFILE: process.env.USERPROFILE };
afterAll(() => { for (const k of ["HOME", "USERPROFILE"] as const) if (keep[k] === undefined) delete process.env[k]; else process.env[k] = keep[k]; });
beforeAll(() => { const h = tmpDir("syok-home-"); process.env.HOME = h; process.env.USERPROFILE = h; });
const KEY = "tok_demo_9fQ2mZx81LpVwT7c", PW = "Zq81mmTopSecret9";
test("steering [[file:...]] of a secret file does not reach the AI", async () => {
  const d = tmpProject({ ".dev.vars": "API_TOKEN=" + KEY + "\n", "prod.env": "DB_PASSWORD=" + PW + "\n", ".npmrc": "//registry.npmjs.org/:_authToken=npm_A1b2C3d4E5f6G7h8I9j0K1l2\n", ".env": "OTHER=" + "Qq77zzLmN0pRst55" + "\n",
    ".syok/steering/a.md": "Project notes.\n[[file:.dev.vars]]\n[[file:prod.env]]\n[[file:.npmrc]]\n[[file:cfg.txt]]\n" });
  symlinkSync(join(d, ".env"), join(d, "cfg.txt"));
  const ai = fakeAI([{ role: "assistant", content: "done" }]);
  await runAgent({ root: d, task: "hello", base: "http://x", key: "k", mode: "auto", ask: async () => true, settings: { memory: false }, fetchImpl: ai.f } as any);
  const sent = JSON.stringify(ai.seen);
  const leaked = [KEY, PW, "npm_A1b2C3d4E5f6G7h8I9j0K1l2", "Qq77zzLmN0pRst55"].filter((x) => sent.includes(x));
  console.log("LEAKED TO AI:", leaked);
  expect(leaked).toEqual([]);
});
