// Simple proof that the test framework works
import { test, expect } from "bun:test";

test("2 + 2 equals 4", () => {
  expect(2 + 2).toBe(4);
});
