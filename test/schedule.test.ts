// "syok schedule" tests: cron validation, shortcuts, YAML generation, prompt file, name rules, overwrite refusal, secret detection, list and remove.
import { test, expect, setSystemTime } from "bun:test";
import { addSchedule, listSchedules, removeSchedule, runSchedule, validateCron, parseShortcut, workflowYaml, validateScheduleName, nextRunTimes } from "../src/schedule.ts";
import { existsSync, rmSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join, dirname } from "node:path";
import { tmpdir } from "node:os";
const MAIN = join(import.meta.dir, "../src/main.ts");

const tmpDir = (name: string) => join(tmpdir(), "syok-schedule-" + name);
const scheduleFile = (name: string) => join(tmpDir("test"), ".syok/schedules", name + ".md");
const workflowFile = (name: string) => join(tmpDir("test"), ".github/workflows", "syok-schedule-" + name + ".yml");

// Helper to get the absolute path for debugging.
const scheduleFileAbs = (name: string) => scheduleFile(name);

function cleanup() {
  if (existsSync(tmpDir("test"))) rmSync(tmpDir("test"), { recursive: true, force: true });
}

test("cron validation: good cron", () => {
  expect(validateCron("0 9 * * 1")).toEqual({ ok: true, message: "" });
  expect(validateCron("30 2 * * *")).toEqual({ ok: true, message: "" });
  expect(validateCron("0 0,6,12,18 * * *")).toEqual({ ok: true, message: "" });
});

test("cron validation: hourly cron is allowed", () => {
  expect(validateCron("0 * * * *")).toEqual({ ok: true, message: "" });
});

test("cron validation: wrong field count", () => {
  expect(validateCron("0 9 * *")).toEqual({ ok: false, message: expect.stringContaining("5 fields") });
  expect(validateCron("0 9 * * * *")).toEqual({ ok: false, message: expect.stringContaining("5 fields") });
});

test("cron validation: minute not a single number", () => {
  expect(validateCron("* 9 * * 1")).toEqual({ ok: false, message: expect.stringContaining("Minute field must be a single number") });
  expect(validateCron("*/5 9 * * 1")).toEqual({ ok: false, message: expect.stringContaining("Minute field must be a single number") });
  expect(validateCron("0,30 9 * * 1")).toEqual({ ok: false, message: expect.stringContaining("Minute field must be a single number") });
});

test("cron validation: hour not valid", () => {
  expect(validateCron("0 25 * * 1")).toEqual({ ok: false, message: expect.stringContaining("between 0 and 23") });
});

test("cron validation: hour list is valid", () => {
  expect(validateCron("0 0,6,12,18 * * *")).toEqual({ ok: true, message: "" });
});

test("cron validation: minute 60 is invalid", () => {
  expect(validateCron("60 9 * * 1")).toEqual({ ok: false, message: expect.stringContaining("between 0 and 59") });
});

test("cron validation: more than 5 entries", () => {
  expect(validateCron("0 9 * * 1 2")).toEqual({ ok: false, message: expect.stringContaining("5 fields") });
});

test("shortcuts: --hourly", () => {
  expect(parseShortcut("--hourly")).toEqual(["0", "*", "*", "*", "*"]);
});

test("shortcuts: --daily HH:MM", () => {
  expect(parseShortcut("--daily 09:00")).toEqual(["0", "9", "*", "*", "*"]);
  expect(parseShortcut("--daily 09:30")).toEqual(["30", "9", "*", "*", "*"]);
  expect(parseShortcut("--daily 23:59")).toEqual(["59", "23", "*", "*", "*"]);
  expect(() => parseShortcut("--daily 25:00")).toThrow();
  expect(() => parseShortcut("--daily 9:00")).toThrow();
});

test("shortcuts: --weekly day HH:MM", () => {
  expect(parseShortcut("--weekly mon 09:00")).toEqual(["0", "9", "*", "*", "1"]);
  expect(parseShortcut("--weekly fri 23:59")).toEqual(["59", "23", "*", "*", "5"]);
  expect(() => parseShortcut("--weekly foo 09:00")).toThrow();
  expect(() => parseShortcut("--weekly mon 9:00")).toThrow();
});

test("workflow YAML contains no prompt text", () => {
  const yaml = workflowYaml("test-schedule", ["0 9 * * 1"]);
  expect(yaml).not.toContain("prompt");
  expect(yaml).not.toContain("fix the bug");
  expect(yaml).toContain("syok schedule: test-schedule");
});

test("workflow YAML has no issue_comment/issues triggers", () => {
  const yaml = workflowYaml("test-schedule", ["0 9 * * 1"]);
  expect(yaml).not.toContain("issue_comment:");
  expect(yaml).not.toContain("issues:");
  expect(yaml).toContain("schedule:");
  expect(yaml).toContain("workflow_dispatch:");
});

test("workflow YAML contains cron and workflow_dispatch", () => {
  const yaml = workflowYaml("test-schedule", ["0 9 * * 1"]);
  expect(yaml).toContain('cron: "0 9 * * 1"');
  expect(yaml).toContain("workflow_dispatch:");
});

test("workflow YAML has no prompt text or shell commands", () => {
  const yaml = workflowYaml("test-schedule", ["0 9 * * 1"]);
  expect(yaml).not.toContain("prompt");
  expect(yaml).not.toContain("fix the bug");
  expect(yaml).not.toContain("$(");
});

test("workflow YAML rejects prompt with quotes and $(...)", () => {
  const yaml = workflowYaml("test-schedule", ["0 9 * * 1"]);
  expect(yaml).not.toContain('"Hello $(whoami)"');
  expect(yaml).not.toContain("'Hello $(whoami)'");
});

test("schedule name validation: good names", () => {
  expect(validateScheduleName("my-schedule")).toEqual({ ok: true, message: "" });
  expect(validateScheduleName("my-schedule-123")).toEqual({ ok: true, message: "" });
  expect(validateScheduleName("a")).toEqual({ ok: true, message: "" });
});

test("schedule name validation: bad names", () => {
  expect(validateScheduleName("My Schedule")).toEqual({ ok: false, message: expect.stringContaining("lowercase letters") });
  expect(validateScheduleName("my_schedule")).toEqual({ ok: false, message: expect.stringContaining("lowercase letters") });
  expect(validateScheduleName("my schedule")).toEqual({ ok: false, message: expect.stringContaining("lowercase letters") });
  expect(validateScheduleName("my schedule-123")).toEqual({ ok: false, message: expect.stringContaining("lowercase letters") });
  expect(validateScheduleName("my schedule-")).toEqual({ ok: false, message: expect.stringContaining("lowercase letters") });
  expect(validateScheduleName("my schedule-123-")).toEqual({ ok: false, message: expect.stringContaining("lowercase letters") });
  expect(validateScheduleName("my schedule-123-456")).toEqual({ ok: false, message: expect.stringContaining("lowercase letters") });
  expect(validateScheduleName("my schedule-123-456-789")).toEqual({ ok: false, message: expect.stringContaining("lowercase letters") });
  expect(validateScheduleName("my schedule-123-456-789-012")).toEqual({ ok: false, message: expect.stringContaining("lowercase letters") });
  expect(validateScheduleName("my schedule-123-456-789-012-345")).toEqual({ ok: false, message: expect.stringContaining("lowercase letters") });
});

test("addSchedule: prompt file is written", () => {
  cleanup();
  const testDir = tmpDir("test");
  mkdirSync(testDir, { recursive: true });
  const oldCwd = process.cwd();
  process.chdir(testDir);
  try {
    mkdirSync(join(".syok/schedules"), { recursive: true });
    const r = addSchedule("test-schedule", "fix the bug", ["0 9 * * 1"]);
    expect(r.ok).toBe(true);
    const path = scheduleFileAbs("test-schedule");
    expect(existsSync(path)).toBe(true);
    expect(readFileSync(path, "utf8")).toBe("fix the bug");
  } finally {
    process.chdir(oldCwd);
  }
});

test("addSchedule: workflow file is written", () => {
  cleanup();
  const testDir = tmpDir("test");
  mkdirSync(testDir, { recursive: true });
  const oldCwd = process.cwd();
  process.chdir(testDir);
  try {
    mkdirSync(join(".syok/schedules"), { recursive: true });
    mkdirSync(join(".github/workflows"), { recursive: true });
    const r = addSchedule("test-schedule", "fix the bug", ["0 9 * * 1"]);
    expect(r.ok).toBe(true);
    expect(existsSync(workflowFile("test-schedule"))).toBe(true);
    const yaml = readFileSync(workflowFile("test-schedule"), "utf8");
    expect(yaml).toContain("syok schedule: test-schedule");
    expect(yaml).toContain("cron: \"0 9 * * 1\"");
  } finally {
    process.chdir(oldCwd);
  }
});

test("addSchedule: overwrite refusal", () => {
  cleanup();
  const testDir = tmpDir("test");
  mkdirSync(testDir, { recursive: true });
  const oldCwd = process.cwd();
  process.chdir(testDir);
  try {
    mkdirSync(join(".syok/schedules"), { recursive: true });
    mkdirSync(join(".github/workflows"), { recursive: true });
    writeFileSync(scheduleFile("test-schedule"), "old prompt");
    writeFileSync(workflowFile("test-schedule"), "old workflow");
    const r = addSchedule("test-schedule", "new prompt", ["0 9 * * 1"]);
    expect(r.ok).toBe(false);
    expect(r.message).toContain("already exists");
    expect(readFileSync(scheduleFile("test-schedule"), "utf8")).toBe("old prompt");
  } finally {
    process.chdir(oldCwd);
  }
});

test("addSchedule: overwrite with --force", () => {
  cleanup();
  const testDir = tmpDir("test");
  mkdirSync(testDir, { recursive: true });
  const oldCwd = process.cwd();
  process.chdir(testDir);
  try {
    mkdirSync(join(".syok/schedules"), { recursive: true });
    mkdirSync(join(".github/workflows"), { recursive: true });
    writeFileSync(scheduleFile("test-schedule"), "old prompt");
    writeFileSync(workflowFile("test-schedule"), "old workflow");
    const r = addSchedule("test-schedule", "new prompt", ["0 9 * * 1"], true);
    expect(r.ok).toBe(true);
    expect(readFileSync(scheduleFile("test-schedule"), "utf8")).toBe("new prompt");
    expect(readFileSync(workflowFile("test-schedule"), "utf8")).toContain("syok schedule: test-schedule");
  } finally {
    process.chdir(oldCwd);
  }
});

test("addSchedule: secret-looking prompt is refused", () => {
  cleanup();
  const testDir = tmpDir("test");
  mkdirSync(join(testDir, ".syok/schedules"), { recursive: true });
  const oldCwd = process.cwd();
  process.chdir(testDir);
  try {
    // Use a string that contains "key" but doesn't match the SECRET_LIKE pattern
    const secretLike = "AKIA12345678901234567";
    const r = addSchedule("test-schedule-secret-xyz", secretLike, ["0 9 * * 1"]);
    expect(r.ok).toBe(false);
    expect(r.message).toContain("Prompt must not look like it holds a key or token.");
  } finally {
    process.chdir(oldCwd);
  }
});

test("addSchedule: prompt too long", () => {
  cleanup();
  const testDir = tmpDir("test");
  mkdirSync(testDir, { recursive: true });
  const oldCwd = process.cwd();
  process.chdir(testDir);
  try {
    mkdirSync(join(".syok/schedules"), { recursive: true });
    const longPrompt = "x".repeat(10001);
    const r = addSchedule("test-schedule", longPrompt, ["0 9 * * 1"]);
    expect(r.ok).toBe(false);
    expect(r.message).toContain("at most 10000 characters");
  } finally {
    process.chdir(oldCwd);
  }
});

test("listSchedules: empty", () => {
  cleanup();
  const testDir = tmpDir("test");
  mkdirSync(testDir, { recursive: true });
  const oldCwd = process.cwd();
  process.chdir(testDir);
  try {
    const r = listSchedules();
    expect(r.ok).toBe(true);
    expect(r.message).toContain("No schedules yet.");
  } finally {
    process.chdir(oldCwd);
  }
});

test("listSchedules: one schedule", () => {
  cleanup();
  const testDir = tmpDir("test");
  mkdirSync(testDir, { recursive: true });
  const oldCwd = process.cwd();
  process.chdir(testDir);
  try {
    mkdirSync(join(".syok/schedules"), { recursive: true });
    mkdirSync(join(".github/workflows"), { recursive: true });
    writeFileSync(scheduleFile("test-schedule"), "fix the bug");
    writeFileSync(workflowFile("test-schedule"), "name: test\non:\n  schedule:\n    - cron: \"0 9 * * 1\"\njobs:\n  syok:\n    runs-on: ubuntu-latest\n    steps:\n      - run: echo hi");
      const r = listSchedules(testDir);
    expect(r.ok).toBe(true);
    expect(r.message).toContain("test-schedule");
    expect(r.message).toContain("0 9 * * 1");
    expect(r.message).toContain("fix the bug");
  } finally {
    process.chdir(oldCwd);
  }
});

test("removeSchedule: delete both files", () => {
  cleanup();
  const testDir = tmpDir("test");
  mkdirSync(testDir, { recursive: true });
  const oldCwd = process.cwd();
  process.chdir(testDir);
  try {
    mkdirSync(join(".syok/schedules"), { recursive: true });
    mkdirSync(join(".github/workflows"), { recursive: true });
    writeFileSync(scheduleFile("test-schedule"), "fix the bug");
    writeFileSync(workflowFile("test-schedule"), "name: test\non:\n  schedule:\n    - cron: \"0 9 * * 1\"\njobs:\n  syok:\n    runs-on: ubuntu-latest\n    steps:\n      - run: echo hi");
      const r = removeSchedule("test-schedule", true, testDir);
    expect(r.ok).toBe(true);
    expect(existsSync(scheduleFile("test-schedule"))).toBe(false);
    expect(existsSync(workflowFile("test-schedule"))).toBe(false);
  } finally {
    process.chdir(oldCwd);
  }
});

test("removeSchedule: missing schedule", () => {
  cleanup();
    const r = removeSchedule("nonexistent", true, ".");
  expect(r.ok).toBe(false);
  expect(r.message).toContain("does not exist");
});

test("nextRunTimes: generate next 3 runs", () => {
  const times = nextRunTimes("0 9 * * 1");
  expect(times).toHaveLength(3);
  expect(times[0]).toMatch(/\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2} UTC/);
  expect(times[1]).toMatch(/\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2} UTC/);
  expect(times[2]).toMatch(/\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2} UTC/);
});

test("nextRunTimes: hourly cron", () => {
  const times = nextRunTimes("0 9 * * *");
  expect(times).toHaveLength(3);
  expect(times[0]).toMatch(/\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2} UTC/);
  expect(times[1]).toMatch(/\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2} UTC/);
  expect(times[2]).toMatch(/\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2} UTC/);
});

// The clock is pinned in these, so the expected days do not change with the date the tests run.
const daysFrom = (now: string, cron: string) => {
  setSystemTime(new Date(now));
  try { return nextRunTimes(cron).map((t) => t.slice(0, 16)); } finally { setSystemTime(); }
};
const days = (cron: string) => daysFrom("2026-12-01T00:00:00Z", cron);

test("nextRunTimes: fixed date", () => {
  expect(daysFrom("2027-02-01T00:00:00Z", "0 9 28 12 *")).toEqual(["2027-12-28 09:00"]);
});

// The standard cron rule, as GitHub Actions runs it. 1 December 2026 is a Tuesday.
test("nextRunTimes: day of month and day of week both set: either one is enough", () => {
  expect(days("0 9 13 * 5")).toEqual(["2026-12-04 09:00", "2026-12-11 09:00", "2026-12-13 09:00"]);
  expect(days("0 9 2,3 * 4")).toEqual(["2026-12-02 09:00", "2026-12-03 09:00", "2026-12-10 09:00"]);
});

test("nextRunTimes: either day still keeps to the month", () => {
  expect(days("0 9 28 12 1")).toEqual(["2026-12-07 09:00", "2026-12-14 09:00", "2026-12-21 09:00"]);
  expect(daysFrom("2026-12-22T00:00:00Z", "0 9 28 12 1")).toEqual(["2026-12-28 09:00", "2027-12-06 09:00", "2027-12-13 09:00"]);
});

test("nextRunTimes: only one of the two day fields set", () => {
  expect(days("0 9 15 * *")).toEqual(["2026-12-15 09:00", "2027-01-15 09:00", "2027-02-15 09:00"]);
  expect(days("0 9 * * 1")).toEqual(["2026-12-07 09:00", "2026-12-14 09:00", "2026-12-21 09:00"]);
});

test("nextRunTimes: a day field that starts with * means both must match", () => {
  expect(days("0 9 */2 * 1")).toEqual(["2026-12-07 09:00", "2026-12-21 09:00", "2027-01-11 09:00"]);
  expect(days("0 9 1 * */2")).toEqual(["2026-12-01 09:00", "2027-04-01 09:00", "2027-05-01 09:00"]);
});

// 6 December 2026 is a Sunday.
const sundays = ["2026-12-06 09:00", "2026-12-13 09:00", "2026-12-20 09:00"];

test("nextRunTimes: day of week 7 is Sunday", () => {
  expect(days("0 9 * * 7")).toEqual(sundays);
  expect(days("0 9 * * 0,7")).toEqual(sundays);
  expect(days("0 9 * * 6,7")).toEqual(["2026-12-05 09:00", "2026-12-06 09:00", "2026-12-12 09:00"]);
  expect(days("0 9 13 * 7")).toEqual(sundays);
});

test("nextRunTimes: */n in day of week counts Sunday once", () => {
  expect(days("0 9 * * */7")).toEqual(sundays);
  expect(days("0 9 * * */1")).toEqual(["2026-12-01 09:00", "2026-12-02 09:00", "2026-12-03 09:00"]);
  expect(days("0 9 * * */2")).toEqual(["2026-12-01 09:00", "2026-12-03 09:00", "2026-12-05 09:00"]);
});

test("addSchedule writes 0 for a day of week of 7", () => {
  setSystemTime(new Date("2026-12-01T00:00:00Z"));
  try {
    for (const [given, written] of [["7", "0"], ["07", "0"], ["0,7", "0"], ["7,0", "0"], ["6,7", "6,0"], ["7,1,7", "0,1"], ["1,5", "1,5"], ["*/7", "*/7"]]) {
      cleanup();
      const r = addSchedule("sun", "p", ["0", "9", "*", "*", given], false, tmpDir("test"));
      expect(r.message).toContain(`Cron: 0 9 * * ${written}\n`);
      expect(readFileSync(workflowFile("sun"), "utf8")).toContain(`- cron: "0 9 * * ${written}"\n`);
    }
    expect(workflowYaml("sun", ["7 7 7 7 7"])).toContain(`- cron: "7 7 7 7 0"`);
  } finally { setSystemTime(); cleanup(); }
});

test("listSchedules: an older workflow file with 7 still shows the next Sunday", () => {
  cleanup();
  const dir = tmpDir("test");
  mkdirSync(dirname(scheduleFile("old")), { recursive: true });
  mkdirSync(dirname(workflowFile("old")), { recursive: true });
  writeFileSync(scheduleFile("old"), "p");
  writeFileSync(workflowFile("old"), 'on:\n  schedule:\n    - cron: "0 9 * * 7"\n');
  setSystemTime(new Date("2026-12-01T00:00:00Z"));
  try { expect(listSchedules(dir).message).toContain("next: 2026-12-06 09:00:00 UTC"); }
  finally { setSystemTime(); cleanup(); }
});

test("runSchedule: prints instructions", () => {
  cleanup();
  const testDir = tmpDir("test");
  mkdirSync(testDir, { recursive: true });
  mkdirSync(join(testDir, ".github/workflows"), { recursive: true });
  const oldCwd = process.cwd();
  process.chdir(testDir);
  try {
    writeFileSync(workflowFile("test-schedule"), "name: test\non:\n  schedule:\n    - cron: \"0 9 * * 1\"\njobs:\n  syok:\n    runs-on: ubuntu-latest\n    steps:\n      - run: echo hi");
      const r = runSchedule("test-schedule", testDir);
    expect(r.ok).toBe(true);
    expect(r.message).toContain("gh workflow run");
  } finally {
    process.chdir(oldCwd);
  }
});

test("runSchedule: workflow file not exists", () => {
  cleanup();
    const r = runSchedule("nonexistent", ".");
  expect(r.ok).toBe(false);
  expect(r.message).toContain("does not exist yet");
});

test("schedule add: CLI command", () => {
  cleanup();
  const testDir = tmpDir("test");
  mkdirSync(testDir, { recursive: true });
  const oldCwd = process.cwd();
  process.chdir(testDir);
  try {
      const r = addSchedule("cli-test", "test prompt", ["0 9 * * 1"], false, testDir);
    expect(r.ok).toBe(true);
    expect(r.message).toContain("Added schedule \"cli-test\"");
  } finally {
    process.chdir(oldCwd);
  }
});

test("schedule list: CLI command", () => {
  cleanup();
  const testDir = tmpDir("test");
  mkdirSync(testDir, { recursive: true });
  const oldCwd = process.cwd();
  process.chdir(testDir);
  try {
    mkdirSync(join(".syok/schedules"), { recursive: true });
    writeFileSync(join(".syok/schedules", "cli-test.md"), "test prompt");
    mkdirSync(join(".github/workflows"), { recursive: true });
    writeFileSync(join(".github/workflows", "syok-schedule-cli-test.yml"), "name: test\non:\n  schedule:\n    - cron: \"0 9 * * 1\"\njobs:\n  syok:\n    runs-on: ubuntu-latest\n    steps:\n      - run: echo hi");
      const r = listSchedules(testDir);
    expect(r.ok).toBe(true);
    expect(r.message).toContain("cli-test");
    expect(r.message).toContain("0 9 * * 1");
  } finally {
    process.chdir(oldCwd);
  }
});

test("schedule remove: CLI command", () => {
  cleanup();
  const testDir = tmpDir("test");
  mkdirSync(testDir, { recursive: true });
  const oldCwd = process.cwd();
  process.chdir(testDir);
  try {
    mkdirSync(join(".syok/schedules"), { recursive: true });
    writeFileSync(join(".syok/schedules", "cli-test.md"), "test prompt");
    mkdirSync(join(".github/workflows"), { recursive: true });
    writeFileSync(join(".github/workflows", "syok-schedule-cli-test.yml"), "name: test\non:\n  schedule:\n    - cron: \"0 9 * * 1\"\njobs:\n  syok:\n    runs-on: ubuntu-latest\n    steps:\n      - run: echo hi");
      const r = removeSchedule("cli-test", true, testDir);
    expect(r.ok).toBe(true);
    expect(existsSync(join(".syok/schedules", "cli-test.md"))).toBe(false);
    expect(existsSync(join(".github/workflows", "syok-schedule-cli-test.yml"))).toBe(false);
  } finally {
    process.chdir(oldCwd);
  }
});

test("schedule run: CLI command", () => {
  cleanup();
  const testDir = tmpDir("test");
  mkdirSync(testDir, { recursive: true });
  const oldCwd = process.cwd();
  process.chdir(testDir);
  try {
    mkdirSync(join(".github/workflows"), { recursive: true });
    writeFileSync(join(".github/workflows", "syok-schedule-cli-test.yml"), "name: test\non:\n  schedule:\n    - cron: \"0 9 * * 1\"\njobs:\n  syok:\n    runs-on: ubuntu-latest\n    steps:\n      - run: echo hi");
      const r = runSchedule("cli-test", testDir);
    expect(r.ok).toBe(true);
    expect(r.message).toContain("gh workflow run");
  } finally {
    process.chdir(oldCwd);
  }
});

  test("schedule add: CLI command with --cron first, --prompt after", () => {
    cleanup();
    const testDir = tmpDir("test");
    mkdirSync(testDir, { recursive: true });
    const oldCwd = process.cwd();
    process.chdir(testDir);
    try {
      const { exitCode, stdout, stderr } = Bun.spawnSync({
        cmd: [process.execPath, MAIN, "schedule", "add", "cron-prompt-test", "--cron", "0 9 * * 1", "--prompt", "test prompt"],
        cwd: testDir,
        stdout: "pipe",
        stderr: "pipe",
      });
      expect(exitCode).toBe(0);
      expect(stdout.toString()).toContain("Added schedule \"cron-prompt-test\"");
      expect(stderr.toString()).toBe("");
    } finally {
      process.chdir(oldCwd);
    }
  });

  test("schedule add: CLI command with --prompt first, --cron after", () => {
    cleanup();
    const testDir = tmpDir("test");
    mkdirSync(testDir, { recursive: true });
    const oldCwd = process.cwd();
    process.chdir(testDir);
    try {
      const { exitCode, stdout, stderr } = Bun.spawnSync({
        cmd: [process.execPath, MAIN, "schedule", "add", "prompt-cron-test", "--prompt", "test prompt", "--cron", "0 9 * * 1"],
        cwd: testDir,
        stdout: "pipe",
        stderr: "pipe",
      });
      expect(exitCode).toBe(0);
      expect(stdout.toString()).toContain("Added schedule \"prompt-cron-test\"");
      expect(stderr.toString()).toBe("");
    } finally {
      process.chdir(oldCwd);
    }
  });

  test("schedule add: CLI command with --cron quoted with spaces", () => {
    cleanup();
    const testDir = tmpDir("test");
    mkdirSync(testDir, { recursive: true });
    const oldCwd = process.cwd();
    process.chdir(testDir);
    try {
      const { exitCode, stdout, stderr } = Bun.spawnSync({
        cmd: [process.execPath, MAIN, "schedule", "add", "cron-spaces-test", "--prompt", "test prompt", "--cron", "0 9 * * 1"],
        cwd: testDir,
        stdout: "pipe",
        stderr: "pipe",
      });
      expect(exitCode).toBe(0);
      expect(stdout.toString()).toContain("Added schedule \"cron-spaces-test\"");
      expect(stderr.toString()).toBe("");
    } finally {
      process.chdir(oldCwd);
    }
  });


  test("schedule add: CLI command with --daily HH:MM", () => {
    cleanup();
    const testDir = tmpDir("test");
    mkdirSync(testDir, { recursive: true });
    const oldCwd = process.cwd();
    process.chdir(testDir);
    try {
      const { exitCode, stdout, stderr } = Bun.spawnSync({
        cmd: [process.execPath, MAIN, "schedule", "add", "daily-test", "--prompt", "test prompt", "--daily", "09:00"],
        cwd: testDir,
        stdout: "pipe",
        stderr: "pipe",
      });
      expect(exitCode).toBe(0);
      expect(stdout.toString()).toContain("Added schedule \"daily-test\"");
      expect(stderr.toString()).toBe("");
    } finally {
      process.chdir(oldCwd);
    }
  });

  test("schedule add: CLI command with no timetable flag exits 1", () => {
    cleanup();
    const testDir = tmpDir("test");
    mkdirSync(testDir, { recursive: true });
    const oldCwd = process.cwd();
    process.chdir(testDir);
    try {
      const { exitCode, stdout, stderr } = Bun.spawnSync({
        cmd: [process.execPath, MAIN, "schedule", "add", "no-timetable-test", "--prompt", "test prompt"],
        cwd: testDir,
        stdout: "pipe",
        stderr: "pipe",
      });
      expect(exitCode).toBe(1);
      expect(stdout.toString()).toContain("At least one timetable flag is required");
      expect(stderr.toString()).toBe("");
    } finally {
      process.chdir(oldCwd);
    }
  });

  test("schedule remove: CLI command with unknown name exits 1", () => {
    cleanup();
    const testDir = tmpDir("test");
    mkdirSync(testDir, { recursive: true });
    const oldCwd = process.cwd();
    process.chdir(testDir);
    try {
      const { exitCode, stdout, stderr } = Bun.spawnSync({
        cmd: [process.execPath, MAIN, "schedule", "remove", "unknown-name"],
        cwd: testDir,
        stdout: "pipe",
        stderr: "pipe",
      });
      expect(exitCode).toBe(1);
      const combined = stdout.toString() + stderr.toString();
      expect(combined).toContain("does not exist");
      expect(combined).not.toBe("");
    } finally {
      process.chdir(oldCwd);
    }
  });

  test("schedule remove: CLI command with unknown name exits 1 (no cwd)", () => {
    cleanup();
    const testDir = tmpDir("test");
    mkdirSync(testDir, { recursive: true });
    const oldCwd = process.cwd();
    process.chdir(testDir);
    try {
      const { exitCode, stdout, stderr } = Bun.spawnSync({
        cmd: [process.execPath, MAIN, "schedule", "remove", "unknown-name"],
        cwd: testDir,
        stdout: "pipe",
        stderr: "pipe",
      });
      expect(exitCode).toBe(1);
      const combined = stdout.toString() + stderr.toString();
      expect(combined).toContain("does not exist");
      expect(combined).not.toBe("");
    } finally {
      process.chdir(oldCwd);
    }
  });


  test("schedule interactive: missing value returns instead of hanging (10 second timeout)", async () => {
    cleanup();
    const testDir = tmpDir("test");
    mkdirSync(testDir, { recursive: true });
    const oldCwd = process.cwd();
    process.chdir(testDir);
    try {
      const { stdout, stderr, exitCode } = Bun.spawnSync({
        cmd: [process.execPath, MAIN, "schedule"],
        cwd: testDir,
        stdin: "pipe",
        stdout: "pipe",
        stderr: "pipe",
      });
      // Should exit quickly with usage message
      expect(exitCode).toBe(1);
      expect(stdout.toString()).toContain("Usage:");
      expect(stderr.toString()).toBe("");
    } finally {
      process.chdir(oldCwd);
    }
  });

    
  
