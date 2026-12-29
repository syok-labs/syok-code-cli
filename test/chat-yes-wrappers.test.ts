// Found by the last review: "yes for this chat" must never cover wrappers and interpreters.
// One-word wrappers (sh, env, xargs, sudo ...) are refused, but programs whose SECOND word starts another program are not:
// npm exec, pnpm exec, yarn dlx, bundle exec, poetry run, uv run, docker exec/run, kubectl exec, busybox <applet>, chroot, flock, deno eval.
// After one "a", any program or shell text behind them runs in ask mode with no question.
import { test, expect, beforeEach } from "bun:test";
import { allowCommand, chatKey, forgetChatYes, type AskMore } from "../src/perm.ts";

beforeEach(() => forgetChatYes());
const PAIRS: Array<[string, string]> = [
  ["npm exec prettier --check .", "npm exec -c 'rm -rf src'"],
  ["npm exec prettier --check .", "npm exec rimraf src"],
  ["pnpm exec eslint .", "pnpm exec rm -rf src"],
  ["poetry run pytest", "poetry run rm -rf src"],
  ["uv run pytest", "uv run rm -rf src"],
  ["bundle exec rspec", "bundle exec rm -rf src"],
  ["docker exec app ls", "docker exec app rm -rf /data"],
  ["kubectl exec pod ls", "kubectl exec pod rm -rf /data"],
  ["busybox sh check.sh", "busybox sh -c 'rm -rf src'"],
  ["deno eval 1", "deno eval 'Deno.removeSync(\"src\",{recursive:true})'"],
];
for (const [first, second] of PAIRS) test(`a yes for "${first}" must not let "${second}" run without a question`, async () => {
  let questions = 0;
  const ask = async (_w: string, _d: string, more?: AskMore) => { questions++; more?.forChat?.allow(); return true; }; // the person answers "a" whenever it is offered
  await allowCommand("ask", ask, first, {});
  expect(questions).toBe(1); // the first one is asked
  const r = await allowCommand("ask", ask, second, {});
  expect(r.ok).toBe(true);
  expect(questions).toBe(2); 
});
test("it is not offered for them in the first place", () => {
  for (const c of PAIRS.flat()) expect([c, chatKey(c, "linux")]).toEqual([c, null]);
});
