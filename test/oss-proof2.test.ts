// Simple proof that the test framework works
import { test, expect } from "bun:test";

test("3 + 3 equals 6", () => {
  expect(3 + 3).toBe(6);
});
