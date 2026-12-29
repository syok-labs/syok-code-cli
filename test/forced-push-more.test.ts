import { test, expect } from "bun:test";
import { forcedPush } from "../src/danger.ts";
import { DENY } from "../src/perm.ts";
test("git send-pack --force is a forced push; --force-if-includes alone is not", () => {
  expect(forcedPush("git send-pack --force origin main")).toBe(true);
  expect(forcedPush("git send-pack origin main")).toBe(false);
  expect(forcedPush("git push --force-if-includes origin main")).toBe(false);
  expect(DENY.some((r) => r.test("git push --force-if-includes origin main"))).toBe(false);
  for (const c of ["git push --force", "git push -f origin main", "git push --force-with-lease --force-if-includes", "git push --force-if-includes --force"]) expect(DENY.some((r) => r.test(c))).toBe(true);
});
