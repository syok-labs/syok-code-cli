// Task 8: lite-model proof job (small test) - cost limits
import { test, expect } from "bun:test";
import { actionOptions } from "../src/action.ts";

test("T8-1: maxCostUsd 0.1 is raised to MIN_COST_USD (0.5)", () => {
  const logs: string[] = [];
  const log = (s: string) => logs.push(s);
  const opts = actionOptions({ settings: { action: { maxCostUsd: 0.1 } }, log });
  expect(opts.maxCostUsd).toBe(0.5); // MIN_COST_USD
});

test("T8-2: maxCostUsd 999 is cut to MAX_COST_USD_CAP (500)", () => {
  const logs: string[] = [];
  const log = (s: string) => logs.push(s);
  const opts = actionOptions({ settings: { action: { maxCostUsd: 999 } }, log });
  expect(opts.maxCostUsd).toBe(500); // MAX_COST_USD_CAP
});

test("T8-3: followUpModel 'syok-glm' is kept", () => {
  const logs: string[] = [];
  const log = (s: string) => logs.push(s);
  const opts = actionOptions({ settings: { action: { followUpModel: "syok-glm" } }, log });
  expect(opts.followUpModel).toBe("syok-glm");
});

test("T8-4: followUpModel with a space is ignored", () => {
  const logs: string[] = [];
  const log = (s: string) => logs.push(s);
  const opts = actionOptions({ settings: { action: { followUpModel: "syok glm" } }, log });
  expect(opts.followUpModel).toBeUndefined();
});
