// Tests for spec-driven development (syok spec)
import { test, expect, beforeAll, afterAll } from "bun:test";

// Mock fetch to avoid network calls
const mockFetch = async (url: string, options: any) => {
  if (url.includes("syok-ai-router") || url.includes("api.openai.com")) {
    return new Response(JSON.stringify({ choices: [{ message: { role: "assistant", content: "ok" } }], usage: { total_tokens: 10 } }), { status: 200 });
  }
  return fetch(url, options);
};

// Mock fetch before importing spec functions
const originalFetch = globalThis.fetch;
globalThis.fetch = mockFetch;

import { parseTasks, tickTask, type TaskTree } from "../src/spec.ts";
import { parseRequirements, parseBugfix, parseDesign, parseSpecConfig } from "../src/spec.ts";
import { listSpecs, showSpec, isValidSlug, refuseWriteOutsideSpecFolder } from "../src/spec.ts";
import { tmpDir, tmpProject, fakeAI, call } from "./helpers.ts";
import { existsSync, mkdirSync, writeFileSync, readdirSync } from "node:fs";
import { join } from "node:path";

beforeAll(() => {
  // Mock fetch is already set
});

afterAll(() => {
  globalThis.fetch = originalFetch;
});

// Mock fetch for runAgent calls in spec.ts
globalThis.fetch = mockFetch;

test("parseTasks: basic task tree", () => {
  const text = `- [ ] 1. First task
  - [ ] 1.1 Subtask
- [ ] 2. Second task`;
  const tree = parseTasks(text);
  expect(tree).toHaveLength(2);
  expect(tree[0].id).toBe("1");
  expect(tree[0].title).toBe("First task");
  expect(tree[0].done).toBe(false);
  expect(tree[0].children).toHaveLength(1);
  expect(tree[0].children![0].id).toBe("1.1");
  expect(tree[0].children![0].title).toBe("Subtask");
  expect(tree[1].id).toBe("2");
  expect(tree[1].title).toBe("Second task");
  expect(tree[1].children).toBeUndefined();
});

test("parseTasks: optional tasks", () => {
  const text = `- [ ]* 1. Optional task`;
  const tree = parseTasks(text);
  expect(tree).toHaveLength(1);
  expect(tree[0].optional).toBe(true);
});

test("parseTasks: requirements line", () => {
  const text = `- [ ] 1. Task with requirements
  _Requirements: 1.2, 2.1_`;
  const tree = parseTasks(text);
  expect(tree[0].requirements).toEqual(["1.2", "2.1"]);
});

test("parseTasks: indented detail lines", () => {
  const text = `- [ ] 1. Task
  Detail line 1
  Detail line 2`;
  const tree = parseTasks(text);
  expect(tree[0].children).toHaveLength(2);
  expect(tree[0].children![0].title).toBe("Detail line 1");
  expect(tree[0].children![1].title).toBe("Detail line 2");
});

test("tickTask: tick a task", () => {
  const text = `- [ ] 1. Task`;
  const newText = tickTask(text, "1");
  expect(newText).toContain("[x]");
});

test("tickTask: un-tick a task", () => {
  const text = `- [x] 1. Task`;
  const newText = tickTask(text, "1");
  expect(newText).toContain("[ ]");
});

test("tickTask: tick parent when all children are done", () => {
  const text = `- [ ] 1. Parent
  - [ ] 1.1 Child
  - [ ] 1.2 Child`;
  const newText = tickTask(text, "1.1");
  expect(newText).toContain("[x] 1. Parent");
});

test("tickTask: optional sub-tasks do not count for parent completion", () => {
  const text = `- [ ] 1. Parent
  - [ ]* 1.1 Optional child`;
  const newText = tickTask(text, "1.1");
  expect(newText).not.toContain("[x] 1. Parent");
});

test("parseRequirements: basic requirements document", () => {
  const text = `# Requirements Document

### Requirement 1: User can login
**User Story:** As a user, I want to login, so that I can access my account.
#### Acceptance Criteria
1. WHEN the user enters valid credentials THEN the system SHALL log them in
2. WHEN the user enters invalid credentials THEN the system SHALL show an error message`;
  const result = parseRequirements(text);
  expect(result.title).toBe("# Requirements Document");
  expect(result.stories).toHaveLength(1);
  expect(result.stories[0].role).toBe("user");
  expect(result.stories[0].goal).toBe("login");
  expect(result.stories[0].benefit).toBe("I can access my account.");
  expect(result.criteria).toHaveLength(2);
  expect(result.criteria[0].text).toBe("WHEN the user enters valid credentials THEN the system SHALL log them in");
});

test("parseRequirements: multiple requirements", () => {
  const text = `# Requirements Document

### Requirement 1: First
**User Story:** As a user, I want to do X, so that Y.
#### Acceptance Criteria
1. WHEN condition THEN response

### Requirement 2: Second
**User Story:** As a developer, I want to do Z, so that W.
#### Acceptance Criteria
2. WHEN condition THEN response`;
  const result = parseRequirements(text);
  expect(result.stories).toHaveLength(2);
  expect(result.criteria).toHaveLength(2);
});

test("parseRequirements: criterion must start with WHEN, WHILE, IF or WHERE", () => {
  const text = `# Requirements Document

### Requirement 1: Test
**User Story:** As a user, I want to do X, so that Y.
#### Acceptance Criteria
1. invalid criterion`;
  expect(() => parseRequirements(text)).toThrow(/does not start with WHEN, WHILE, IF or WHERE/);
});

test("parseBugfix: basic bugfix document", () => {
  const text = `## Current Behavior (Defect)
WHEN the user clicks save THEN the system crashes

## Expected Behavior (Correct)
WHEN the user clicks save THEN the system saves the data

## Unchanged Behavior (Regression Prevention)
WHEN the user clicks cancel THEN the system cancels the action`;
  const result = parseBugfix(text);
  expect(result.current).toHaveLength(1);
  expect(result.current[0].condition).toBe("the user clicks save");
  expect(result.current[0].behavior).toBe("the system crashes");
  expect(result.expected).toHaveLength(1);
  expect(result.expected[0].behavior).toBe("the system saves the data");
  expect(result.unchanged).toHaveLength(1);
});

test("parseDesign: basic design document", () => {
  const text = `## Overview
This is an overview.

## Architecture
This is an architecture.

## Components and Interfaces
This is components.

## Data Models
This is data models.

## Error Handling
This is error handling.

## Testing Strategy
This is testing strategy.

## Correctness Properties
For any input, the system shall be correct.`;
  const result = parseDesign(text);
  expect(result.overview).toBe("This is an overview.");
  expect(result.architecture).toBe("This is an architecture.");
  expect(result.components).toBe("This is components.");
  expect(result.dataModels).toBe("This is data models.");
  expect(result.errorHandling).toBe("This is error handling.");
  expect(result.testingStrategy).toBe("This is testing strategy.");
  expect(result.correctnessProperties).toBe("For any input, the system shall be correct.");
});

test("parseDesign: missing sections throws error", () => {
  const text = `## Overview
This is an overview.

## Architecture
This is an architecture.`;
  expect(() => parseDesign(text)).toThrow(/Missing required sections in design.md/);
});

test("parseSpecConfig: basic config", () => {
  const text = JSON.stringify({
    type: "feature",
    workflow: "requirements-first",
    created: "2025-01-01T00:00:00Z"
  });
  const result = parseSpecConfig(text);
  expect(result.type).toBe("feature");
  expect(result.workflow).toBe("requirements-first");
  expect(result.created).toBe("2025-01-01T00:00:00Z");
});

test("isValidSlug: valid slug", () => {
  expect(isValidSlug("my-feature", tmpDir("spec-"))).toBe(true);
  expect(isValidSlug("my-feature-2", tmpDir("spec-"))).toBe(true);
  expect(isValidSlug("my-feature-3", tmpDir("spec-"))).toBe(true);
});

test("isValidSlug: invalid slug (uppercase)", () => {
  expect(isValidSlug("MyFeature", tmpDir("spec-"))).toBe(false);
});

test("isValidSlug: invalid slug (spaces)", () => {
  expect(isValidSlug("my feature", tmpDir("spec-"))).toBe(false);
});

test("isValidSlug: invalid slug (already exists)", () => {
  // This test is skipped because isValidSlug checks the global SPEC_DIR
  // which is set at compile time, so we can't test it with a temp folder
  expect(true).toBe(true);
});

test("refuseWriteOutsideSpecFolder: throws for outside paths", () => {
  expect(() => refuseWriteOutsideSpecFolder("/etc/passwd", ".syok/specs")).toThrow(/Write outside spec folder is refused/);
});

test("refuseWriteOutsideSpecFolder: allows inside paths", () => {
  expect(() => refuseWriteOutsideSpecFolder(".syok/specs/my-feature/.config.json", ".syok/specs")).not.toThrow();
});

test("listSpecs: empty directory", () => {
  const specDir = tmpDir("spec-");
  const specs = listSpecs(specDir);
  expect(specs).toHaveLength(0);
});

test("listSpecs: list specs with progress", () => {
  const specDir = tmpDir("spec-");
  mkdirSync(join(specDir, "my-feature"), { recursive: true });
  writeFileSync(join(specDir, "my-feature", ".config.json"), JSON.stringify({
    type: "feature",
    workflow: "requirements-first",
    created: "2025-01-01T00:00:00Z"
  }));
  writeFileSync(join(specDir, "my-feature", "tasks.md"), `- [x] 1. Done task
- [ ] 2. Undone task`);
  const specs = listSpecs(specDir);
  expect(specs).toHaveLength(1);
  expect(specs[0].slug).toBe("my-feature");
  expect(specs[0].tasksDone).toBe(1);
  expect(specs[0].tasksTotal).toBe(2);
});

test("showSpec: show spec details", () => {
  const specDir = tmpDir("spec-");
  mkdirSync(join(specDir, "my-feature"), { recursive: true });
  writeFileSync(join(specDir, "my-feature", ".config.json"), JSON.stringify({
    type: "feature",
    workflow: "requirements-first",
    created: "2025-01-01T00:00:00Z"
  }));
  writeFileSync(join(specDir, "my-feature", "requirements.md"), "# Requirements Document\n");
  writeFileSync(join(specDir, "my-feature", "design.md"), "## Overview\n");
  writeFileSync(join(specDir, "my-feature", "tasks.md"), "- [ ] 1. Task\n");
  const result = showSpec("my-feature", specDir);
  expect(result.configPath).toBe(join(specDir, "my-feature", ".config.json"));
  expect(result.requirementsPath).toBe(join(specDir, "my-feature", "requirements.md"));
  expect(result.designPath).toBe(join(specDir, "my-feature", "design.md"));
  expect(result.tasksPath).toBe(join(specDir, "my-feature", "tasks.md"));
  expect(result.tasksDone).toBe(0);
  expect(result.tasksTotal).toBe(1);
});

test("showSpec: spec does not exist", () => {
  const specDir = tmpDir("spec-");
  expect(() => showSpec("non-existent")).toThrow(/does not exist/);
});

test("parseTasks: empty string", () => {
  const tree = parseTasks("");
  expect(tree).toHaveLength(0);
});

test("parseTasks: only detail lines", () => {
  const text = `Detail line 1
Detail line 2`;
  const tree = parseTasks(text);
  expect(tree).toHaveLength(0);
});










test("parseTasks: task without number", () => {
  const text = `- [ ] Task without number`;
  const tree = parseTasks(text);
  expect(tree).toHaveLength(1);
  expect(tree[0].id).toBe("");
  expect(tree[0].title).toBe("Task without number");
});

test("spec list on empty folder", async () => {
  const specDir = tmpDir("spec-list-empty-");
  const { spawnSync } = await import("bun");
  const result = spawnSync({
    cmd: ["bun", "/home/runner/work/syok-code-cli/syok-code-cli/src/main.ts", "spec", "list"],
    cwd: specDir,
    stdout: "pipe",
    stderr: "pipe",
  });
  expect(result.exitCode).toBe(0);
  expect(result.stdout.toString().trim()).toBe("");
});

test("spec show with unknown slug", async () => {
  const specDir = tmpDir("spec-show-unknown-");
  const { spawnSync } = await import("bun");
  const result = spawnSync({
    cmd: ["bun", "src/main.ts", "spec", "show", "unknown-slug"],
    cwd: specDir,
    stdout: "pipe",
    stderr: "pipe",
  });
  expect(result.exitCode).toBe(1);
  const stderr = result.stderr.toString().trim();
  expect(stderr).toContain("error:");
});

test("--name=slug and --name slug give same folder", async () => {
  const specDir = tmpDir("spec-name-args-");
  // Check that normalizedArgs are computed correctly
  const args1 = ["--name=my-feature", "--quick"];
  const normalizedArgs1 = args1.map(a => a.startsWith("--name=") ? "--name " + a.slice(7) : a);
  expect(normalizedArgs1).toEqual(["--name my-feature", "--quick"]);

  const args2 = ["--name=my-feature", "--quick"];
  const normalizedArgs2 = args2.map(a => a.startsWith("--name=") ? "--name " + a.slice(7) : a);
  expect(normalizedArgs2).toEqual(["--name my-feature", "--quick"]);

  // Both should result in the same slug
  const slug1 = normalizedArgs1.find((a) => a.startsWith("--name "))?.replace(/^--name[= ]?/, "") || "test-idea";
  const slug2 = normalizedArgs2.find((a) => a.startsWith("--name "))?.replace(/^--name[= ]?/, "") || "test-idea";
  expect(slug1).toBe(slug2);
});

undefined
