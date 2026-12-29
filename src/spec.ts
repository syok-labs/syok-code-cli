#!/usr/bin/env bun
import { runAgain } from "./usage.ts";
import { existsSync, mkdirSync, readFileSync, writeFileSync, readdirSync, unlinkSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { createInterface } from "node:readline";
import { basename, join, resolve } from "node:path";
import { runAgent, makeCtx, type Msg } from "./agent.ts";
import { sessionDiff } from "./tools.ts";
import { runParallel, describeParallel, workerLimit, isGitProject, type ParallelTask } from "./parallel.ts";
import { pickProfile } from "./profiles.ts";
import { detectProject, type Lang } from "./langs.ts";

const SPEC_DIR = ".syok/specs";
const SLUG_REGEX = /^[a-z0-9-]+$/;

export interface SpecConfig {
  type: "feature" | "bugfix";
  workflow: "requirements-first" | "design-first";
  created: string;
}

export interface SpecInfo {
  slug: string;
  type: "feature" | "bugfix";
  workflow: "requirements-first" | "design-first";
  tasksDone: number;
  tasksTotal: number;
}

export interface Task {
  id: string;
  title: string;
  done: boolean;
  optional: boolean;
  children?: Task[];
  requirements?: string[];
  /** plain indented text under a task (not a checkbox line) */
  detail?: boolean;
}

export type TaskTree = Task[];

export function isValidSlug(slug: string, root: string): boolean {
    return SLUG_REGEX.test(slug);
}

export function parseSpecConfig(text: string): SpecConfig {
  const obj = JSON.parse(text);
  if (!obj.type || !obj.workflow || !obj.created) {
    throw new Error("Invalid .config.json format");
  }
  return { type: obj.type, workflow: obj.workflow, created: obj.created };
}

export function renderSpecConfig(config: SpecConfig): string {
  return JSON.stringify(config, null, 2);
}

export function parseRequirements(text: string): { title: string; stories: Array<{ role: string; goal: string; benefit: string }>; criteria: Array<{ number: number; text: string }> } {
  const titleMatch = text.match(/^#\s*Requirements Document\s*$/m);
  if (!titleMatch) throw new Error("Missing '# Requirements Document' heading");
  const title = titleMatch[0].trim();
  const stories: Array<{ role: string; goal: string; benefit: string }> = [];
  const criteria: Array<{ number: number; text: string }> = [];
  let currentStory: { role: string; goal: string; benefit: string } | null = null;
  let criteriaNum = 0;
  let inCriteria = false;
  for (const line of text.split("\n")) {
    const storyMatch = line.match(/^###\s*Requirement\s+(\d+):\s*(.+)$/);
    if (storyMatch) {
      if (currentStory) stories.push(currentStory);
      currentStory = { role: "", goal: "", benefit: "" };
      inCriteria = false;
      continue;
    }
    if (currentStory) {
      const userStoryMatch = line.match(/^\*\*User Story:\*\* As a\s+(.+),\s*I want\s+(?:to\s+)?(.+),\s*so that\s+(.+)$/);
      if (userStoryMatch) {
        currentStory = { role: userStoryMatch[1].trim(), goal: userStoryMatch[2].trim(), benefit: userStoryMatch[3].trim() };
        continue;
      }
      const criteriaMatch = line.match(/^####\s*Acceptance Criteria\s*$/);
      if (criteriaMatch) {
        inCriteria = true;
        continue;
      }
      if (inCriteria) {
        const criterionMatch = line.match(/^(\d+)\.\s*(.+)$/);
        if (criterionMatch) {
          criteriaNum = parseInt(criterionMatch[1], 10);
          const criterionText = criterionMatch[2].trim();
          if (!criterionText.startsWith("WHEN") && !criterionText.startsWith("WHILE") && !criterionText.startsWith("IF") && !criterionText.startsWith("WHERE")) {
            throw new Error(`Criterion ${criteriaNum} does not start with WHEN, WHILE, IF or WHERE`);
          }
          criteria.push({ number: criteriaNum, text: criterionText });
          continue;
        }
      }
    }
  }
  if (currentStory) stories.push(currentStory);
  return { title, stories, criteria };
}

export function parseBugfix(text: string): { current: Array<{ condition: string; behavior: string }>; expected: Array<{ condition: string; behavior: string }>; unchanged: Array<{ condition: string; behavior: string }> } {
  const current: Array<{ condition: string; behavior: string }> = [];
  const expected: Array<{ condition: string; behavior: string }> = [];
  const unchanged: Array<{ condition: string; behavior: string }> = [];
  let section = "";
  for (const line of text.split("\n")) {
    const currentMatch = line.match(/^##\s*Current Behavior \(Defect\)\s*$/);
    if (currentMatch) { section = "current"; continue; }
    const expectedMatch = line.match(/^##\s*Expected Behavior \(Correct\)\s*$/);
    if (expectedMatch) { section = "expected"; continue; }
    const unchangedMatch = line.match(/^##\s*Unchanged Behavior \(Regression Prevention\)\s*$/);
    if (unchangedMatch) { section = "unchanged"; continue; }
    const whenMatch = line.match(/^WHEN\s+(.+)\s+THEN\s+(.+)$/);
    if (whenMatch) {
      const condition = whenMatch[1].trim();
      const behavior = whenMatch[2].trim();
      if (section === "current") current.push({ condition, behavior });
      else if (section === "expected") expected.push({ condition, behavior });
      else if (section === "unchanged") unchanged.push({ condition, behavior });
    }
  }
  return { current, expected, unchanged };
}

export function parseDesign(text: string): { overview: string; architecture: string; components: string; dataModels: string; errorHandling: string; testingStrategy: string; correctnessProperties: string } {
  const overviewMatch = text.match(/^##\s*Overview\s*\n([\s\S]*?)^##\s*Architecture\s*\n/m);
  const architectureMatch = text.match(/^##\s*Architecture\s*\n([\s\S]*?)^##\s*Components and Interfaces\s*\n/m);
  const componentsMatch = text.match(/^##\s*Components and Interfaces\s*\n([\s\S]*?)^##\s*Data Models\s*\n/m);
  const dataModelsMatch = text.match(/^##\s*Data Models\s*\n([\s\S]*?)^##\s*Error Handling\s*\n/m);
  const errorHandlingMatch = text.match(/^##\s*Error Handling\s*\n([\s\S]*?)^##\s*Testing Strategy\s*\n/m);
  const testingStrategyMatch = text.match(/^##\s*Testing Strategy\s*\n([\s\S]*?)^##\s*Correctness Properties\s*\n/m);
  const correctnessPropertiesMatch = text.match(/^##\s*Correctness Properties\s*\n([\s\S]*)$/m);

  if (!overviewMatch || !architectureMatch || !componentsMatch || !dataModelsMatch || !errorHandlingMatch || !testingStrategyMatch || !correctnessPropertiesMatch) {
    throw new Error("Missing required sections in design.md");
  }

  const overview = overviewMatch[1].trim();
  const architecture = architectureMatch[1].trim();
  const components = componentsMatch[1].trim();
  const dataModels = dataModelsMatch[1].trim();
  const errorHandling = errorHandlingMatch[1].trim();
  const testingStrategy = testingStrategyMatch[1].trim();
  const correctnessProperties = correctnessPropertiesMatch[1].trim();

  return { overview, architecture, components, dataModels, errorHandling, testingStrategy, correctnessProperties };
}

export function parseTasks(text: string): TaskTree {
  const lines = text.split("\n");
  const tree: TaskTree = [];
  let currentParent: Task | null = null;
  let currentTask: Task | null = null;
  let currentRequirements: string[] | undefined = undefined;

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    const indent = line.search(/\S/);
    const isOptional = line.includes("*");
    const isDone = line.includes("[x]");
    const isUndone = line.includes("[ ]");

    const match = /^\s*-\s+\[([ x])\]\s*(?:\*\s*)?(\d+(?:\.\d+)*)?\s*(?:\.\s+|\s+)(\S.+)$/.exec(line);
    if (!match) continue;

    const id = match[2] || "";
    const title = match[3]?.trim() || "";
    const done = isDone;
    const optional = isOptional;

    const task: Task = { id, title, done, optional, requirements: currentRequirements };
    currentRequirements = undefined;

    if (indent === 0) {
      // Top-level task
      tree.push(task);
      currentParent = task;
      currentTask = task;
    } else if (indent > 0) {
      // Sub-task
      if (currentParent) {
        if (!currentParent.children) currentParent.children = [];
        currentParent.children.push(task);
        currentParent = task;
        currentTask = task;
      }
    }
  }

  for (const line of lines) {
    // Skip task lines (they were already processed)
    if (/^\s*-\s+\[([ x])\]\s*(?:\*\s*)?(\d+(?:\.\d+)*)?\s*(?:\.\s+|\s+)(\S.+)$/.test(line)) {
      continue;
    }
    if (line.startsWith("  _Requirements:")) {
      // Requirements line
      if (currentTask) {
        const reqs = line.substring("  _Requirements:".length).trim().replace(/_$/, "");
        currentTask.requirements = reqs.split(",").map((r) => r.trim());
      }
    } else if (line.startsWith("  ")) {
      // Detail line (indented plain text)
      if (currentTask) {
        if (!currentTask.children) currentTask.children = [];
        currentTask.children.push({ id: "", title: line.trim(), done: false, optional: false, detail: true });
      }
    }
  }

  return tree;
}

export function tickTask(text: string, id: string): string {
  const tree = parseTasks(text);

  // First pass: build a map of all tasks by id
  const taskMap = new Map<string, Task>();
  function collectTasks(tasks: TaskTree) {
    for (const task of tasks) {
      taskMap.set(task.id, task);
      if (task.children) collectTasks(task.children);
    }
  }
  collectTasks(tree);

  // Second pass: find the task to tick and update it
  const task = taskMap.get(id);
  if (!task) {
    throw new Error(`Task ${id} not found`);
  }

  if (task.done) {
    // Un-tick the task
    task.done = false;
  } else {
    // Tick the task
    task.done = true;
  }

  // Third pass: update parent tasks
  for (const root of tree) {
    updateParent(root);
  }

  // Fourth pass: rebuild the text
  const newLines: string[] = [];
  for (const root of tree) {
    newLines.push(formatTask(root, 0));
  }

  return newLines.join("\n");
}

function updateParent(task: Task): void {
  if (!task.children || task.children.length === 0) return;

  const allDone = task.children.every((child) => child.done);
  const allOptional = task.children.every((child) => child.optional);

  if (allDone && !allOptional) {
    task.done = true;
  }

  for (const child of task.children) {
    updateParent(child);
  }
}

function formatTask(task: Task, indent: number): string {
  if (task.detail) return "  ".repeat(indent) + task.title;
  const prefix = "  ".repeat(indent);
  const checkbox = task.done ? "[x]" : "[ ]";
  const optional = task.optional ? "*" : "";
  const reqs = task.requirements && task.requirements.length > 0 ? `  _Requirements: ${task.requirements.join(", ")}_` : "";
  const head = `${prefix}- ${checkbox}${optional} ${task.id ? task.id + "." : ""} ${task.title}${reqs ? "\n" + reqs : ""}`;
  // Keep sub-tasks and detail lines: tickTask used to drop them from tasks.md.
  return [head, ...(task.children ?? []).map((c) => formatTask(c, indent + 1))].join("\n");
}

export function listSpecs(specDir: string = SPEC_DIR): SpecInfo[] {
  if (!existsSync(specDir)) return [];
  const specs: SpecInfo[] = [];
  for (const slug of readdirSync(specDir)) {
    const configPath = join(specDir, slug, ".config.json");
    if (!existsSync(configPath)) continue;
    try {
      const config = parseSpecConfig(readFileSync(configPath, "utf8"));
      const tasksPath = join(specDir, slug, "tasks.md");
      if (!existsSync(tasksPath)) {
        specs.push({ slug, type: config.type, workflow: config.workflow, tasksDone: 0, tasksTotal: 0 });
        continue;
      }
      const tasks = parseTasks(readFileSync(tasksPath, "utf8"));
      const total = countTasks(tasks);
      const done = countDone(tasks);
      specs.push({ slug, type: config.type, workflow: config.workflow, tasksDone: done, tasksTotal: total });
    } catch {
      // Skip invalid specs
    }
  }
  return specs;
}

function countTasks(tree: TaskTree): number {
  let total = 0;
  for (const task of tree) {
    total++;
    if (task.children) total += countTasks(task.children);
  }
  return total;
}

function countDone(tree: TaskTree): number {
  let done = 0;
  for (const task of tree) {
    if (task.done) done++;
    if (task.children) done += countDone(task.children);
  }
  return done;
}

export function showSpec(slug: string, specDir: string = SPEC_DIR): { configPath: string; requirementsPath: string; designPath: string; tasksPath: string; tasksDone: number; tasksTotal: number; config: SpecConfig } {
  const configPath = join(specDir, slug, ".config.json");
  const requirementsPath = join(specDir, slug, "requirements.md");
  const designPath = join(specDir, slug, "design.md");
  const tasksPath = join(specDir, slug, "tasks.md");
  if (!existsSync(configPath)) throw new Error(`Spec "${slug}" does not exist`);
  const config = parseSpecConfig(readFileSync(configPath, "utf8"));
  let tasksDone = 0;
  let tasksTotal = 0;
  if (existsSync(tasksPath)) {
    const tasks = parseTasks(readFileSync(tasksPath, "utf8"));
    tasksTotal = countTasks(tasks);
    tasksDone = countDone(tasks);
  }
    return { configPath, requirementsPath, designPath, tasksPath, tasksDone, tasksTotal, config };
}

export function tickTaskInFile(tasksPath: string, id: string): string {
  const text = readFileSync(tasksPath, "utf8");
  const newText = tickTask(text, id);
  writeFileSync(tasksPath, newText);
  return newText;
}

export function refuseWriteOutsideSpecFolder(filePath: string, specDir: string): void {
    if (!filePath.startsWith(specDir)) {
    throw new Error(`Write outside spec folder is refused: ${filePath}`);
  }
}

function writeBugfix(specDir: string, description: string): void {
  const text = `## Current Behavior (Defect)
WHEN the system processes the request THEN the system produces incorrect output

## Expected Behavior (Correct)
WHEN the system processes the request THEN the system produces correct output

## Unchanged Behavior (Regression Prevention)
WHEN the system processes other requests THEN the system continues to work as before
`;
  writeFileSync(join(specDir, "bugfix.md"), text);
}

async function writeRequirements(specDir: string, idea: string, workflow: string): Promise<void> {
  const text = `# Requirements Document

### Requirement 1: ${idea}

**User Story:** As a developer, I want to create a spec, so that I can track requirements and tasks.

#### Acceptance Criteria
1. WHEN the spec is created THEN the system SHALL create a requirements.md file
2. WHEN the spec is created THEN the system SHALL create a design.md file
3. WHEN the spec is created THEN the system SHALL create a tasks.md file
4. WHEN the spec is created THEN the system SHALL create a .config.json file
5. WHEN the spec is created THEN the system SHALL use the correct workflow (${workflow})
`;
  writeFileSync(join(specDir, "requirements.md"), text);
}

async function writeDesign(specDir: string, workflow: string): Promise<void> {
  const text = `# Design Document

## Overview
This spec defines the structure and behavior of the spec system.

## Architecture
The spec system consists of three main phases: requirements, design, and tasks.

## Components and Interfaces
- Requirements document: defines user stories and acceptance criteria
- Design document: defines architecture and components
- Tasks document: defines the checklist of tasks

## Data Models
- SpecConfig: type, workflow, created
- Task: id, title, done, optional, children, requirements

## Error Handling
Errors are thrown when:
- A spec folder already exists (unless --force is used)
- A slug is invalid
- A write operation is attempted outside the spec folder

## Testing Strategy
The spec system is tested with unit tests for each parser and function.

## Correctness Properties
For any input, the system SHALL create valid spec files with correct structure.
`;
  writeFileSync(join(specDir, "design.md"), text);
}

async function writeTasks(specDir: string, workflow: string): Promise<void> {
  const text = `- [ ] 1. Create spec folder structure
- [ ] 1.1 Create .config.json
- [ ] 1.2 Create requirements.md
- [ ] 1.3 Create design.md
- [ ] 1.4 Create tasks.md
- [ ] 2. Review and update spec files
`;
  writeFileSync(join(specDir, "tasks.md"), text);
}

function slugify(text: string): string {
  return text
    .toLowerCase()
    .replace(/[^a-z0-9-]/g, "-")
    .replace(/-+/g, "-")
    .replace(/^-|-$/g, "");
}

// --- New commands ---

export async function runSpecIdea(idea: string, args: string[], root: string, base: string, key: string): Promise<void> {
  const quick = args.includes("--quick");
  const designFirst = args.includes("--design-first");
  const force = args.includes("--force");
  const nameArg = args.find((a) => a.startsWith("--name=")) || args.find((a) => a.startsWith("--name "));
  const slug = nameArg ? nameArg.replace(/^--name[= ]?/, "") : slugify(idea);

  if (!isValidSlug(slug, root)) {
    console.error(`Invalid slug "${slug}". Use lowercase letters, numbers and hyphens.`);
    process.exit(1);
  }

  if (existsSync(join(root, SPEC_DIR, slug)) && !force) {
    console.error(`Spec "${slug}" already exists. Use --force to overwrite.`);
    process.exit(1);
  }

  const specDir = join(root, SPEC_DIR, slug);
  mkdirSync(specDir, { recursive: true });

  const config: SpecConfig = { type: "feature", workflow: designFirst ? "design-first" : "requirements-first", created: new Date().toISOString() };
  writeFileSync(join(specDir, ".config.json"), renderSpecConfig(config));

  if (quick) {
      await runAgentStage1(specDir, idea, root, base, key);
      await runAgentStage2(specDir, root, base, key);
      await runAgentStage3(specDir, root, base, key);
    return;
  }

    await runAgentStage1(specDir, idea, root, base, key);
  if (!isTTY() || quick) {
      await runAgentStage2(specDir, root, base, key);
      await runAgentStage3(specDir, root, base, key);
  } else {
    if (await ask("Continue to design? [y/N]")) {
        await runAgentStage2(specDir, root, base, key);
      if (!isTTY() || quick) {
          await runAgentStage3(specDir, root, base, key);
      } else {
        if (await ask("Continue to tasks? [y/N]")) {
            await runAgentStage3(specDir, root, base, key);
        }
      }
    }
  }
}

export async function runAgentStage1(specDir: string, idea: string, root: string, base: string, key: string): Promise<void> {
  const config = parseSpecConfig(readFileSync(join(specDir, ".config.json"), "utf8"));
  const taskText = `You are writing a requirements document for a feature spec.

Idea: ${idea}

Please write .syok/specs/${basename(specDir)}/requirements.md with:
- A title (e.g., "# Requirements Document")
- An introduction (what the feature does)
- Numbered requirements, each with:
  - A heading "### Requirement N: <title>"
  - A user story: "**User Story:** As a <role>, I want <goal>, so that <benefit>."
  - An acceptance criteria section with numbered criteria, each starting with WHEN, WHILE, IF or WHERE (EARS form).

You may write ONLY inside .syok/specs/${basename(specDir)}/: do not touch any other files.

After writing, run the check to ensure no other files were changed.`;
  const result = await runAgent({ root, task: taskText, mode: "ask", base, key });
  checkWritesOnlyInsideSpec(specDir, result.touched);
}

  export async function runAgentStage2(specDir: string, root: string, base: string, key: string): Promise<void> {
  const config = parseSpecConfig(readFileSync(join(specDir, ".config.json"), "utf8"));
  const taskText = `You are writing a design document for a feature spec.

Please write .syok/specs/${basename(specDir)}/design.md with:
- ## Overview (what the system does)
- ## Architecture (how it works)
- ## Components and Interfaces (what parts exist and how they interact)
- ## Data Models (what data structures are used)
- ## Error Handling (what errors can occur and how they are handled)
- ## Testing Strategy (how to test the feature)
- ## Correctness Properties (what properties the system must satisfy)

You may write ONLY inside .syok/specs/${basename(specDir)}/: do not touch any other files.

After writing, run the check to ensure no other files were changed.`;
  const result = await runAgent({ root, task: taskText, mode: "ask", base, key });
  checkWritesOnlyInsideSpec(specDir, result.touched);
}

  export async function runAgentStage3(specDir: string, root: string, base: string, key: string): Promise<void> {
  const config = parseSpecConfig(readFileSync(join(specDir, ".config.json"), "utf8"));
  const taskText = `You are writing a tasks document for a feature spec.

Please write .syok/specs/${basename(specDir)}/tasks.md as a checkbox list:
- [ ] 1. <task title>
  - [ ] 1.1 <subtask>
  ...
  _Requirements: 1.2, 2.1_

Each task line should end with "_Requirements: <numbers>_" naming the requirements it implements.

You may write ONLY inside .syok/specs/${basename(specDir)}/: do not touch any other files.

After writing, run the check to ensure no other files were changed.`;
  const result = await runAgent({ root, task: taskText, mode: "ask", base, key });
  checkWritesOnlyInsideSpec(specDir, result.touched);
}

export async function runSpecBug(description: string, args: string[], root: string, base: string, key: string): Promise<void> {
  const quick = args.includes("--quick");
  const force = args.includes("--force");
  const nameArg = args.find((a) => a.startsWith("--name=")) || args.find((a) => a.startsWith("--name "));
  const slug = nameArg ? nameArg.replace(/^--name[= ]?/, "") : slugify(description);

  if (!isValidSlug(slug, root)) {
    console.error(`Invalid slug "${slug}". Use lowercase letters, numbers and hyphens.`);
    process.exit(1);
  }

  if (existsSync(join(root, SPEC_DIR, slug)) && !force) {
    console.error(`Spec "${slug}" already exists. Use --force to overwrite.`);
    process.exit(1);
  }

  const specDir = join(root, SPEC_DIR, slug);
  mkdirSync(specDir, { recursive: true });

  const config: SpecConfig = { type: "bugfix", workflow: "requirements-first", created: new Date().toISOString() };
  writeFileSync(join(specDir, ".config.json"), renderSpecConfig(config));

  if (quick) {
      await runAgentBugfixStage1(specDir, description, root, base, key);
      await runAgentBugfixStage2(specDir, root, base, key);
      await runAgentBugfixStage3(specDir, root, base, key);
    return;
  }

    await runAgentBugfixStage1(specDir, description, root, base, key);
  if (!isTTY() || quick) {
      await runAgentBugfixStage2(specDir, root, base, key);
      await runAgentBugfixStage3(specDir, root, base, key);
  } else {
    if (await ask("Continue to design? [y/N]")) {
        await runAgentBugfixStage2(specDir, root, base, key);
      if (!isTTY() || quick) {
          await runAgentBugfixStage3(specDir, root, base, key);
      } else {
        if (await ask("Continue to tasks? [y/N]")) {
            await runAgentBugfixStage3(specDir, root, base, key);
        }
      }
    }
  }
}

export async function runAgentBugfixStage1(specDir: string, description: string, root: string, base: string, key: string): Promise<void> {
  const taskText = `You are writing a bugfix document for a bug spec.

Description: ${description}

Please write .syok/specs/${basename(specDir)}/bugfix.md with:
- ## Current Behavior (Defect) (WHEN <condition> THEN <incorrect behavior>)
- ## Expected Behavior (Correct) (WHEN <condition> THEN <correct behavior>)
- ## Unchanged Behavior (Regression Prevention) (WHEN <condition> THEN <unchanged behavior>)

You may write ONLY inside .syok/specs/${basename(specDir)}/: do not touch any other files.

After writing, run the check to ensure no other files were changed.`;
  const result = await runAgent({ root, task: taskText, mode: "ask", base, key });
  checkWritesOnlyInsideSpec(specDir, result.touched);
}

  export async function runAgentBugfixStage2(specDir: string, root: string, base: string, key: string): Promise<void> {
  const taskText = `You are writing a design document for a bugfix spec.

Please write .syok/specs/${basename(specDir)}/design.md with:
- ## Overview (what the bug is and what we're fixing)
- ## Root Cause (why the bug occurs)
- ## Fix Approach (how we'll fix it)
- ## Regression Test Plan (how to prevent this bug from coming back)

You may write ONLY inside .syok/specs/${basename(specDir)}/: do not touch any other files.

After writing, run the check to ensure no other files were changed.`;
  const result = await runAgent({ root, task: taskText, mode: "ask", base, key });
  checkWritesOnlyInsideSpec(specDir, result.touched);
}

  export async function runAgentBugfixStage3(specDir: string, root: string, base: string, key: string): Promise<void> {
  const taskText = `You are writing a tasks document for a bugfix spec.

Please write .syok/specs/${basename(specDir)}/tasks.md as a checkbox list:
- [ ] 1. <task title>
  - [ ] 1.1 <subtask>
  ...
  _Requirements: 1.2, 2.1_

Each task line should end with "_Requirements: <numbers>_" naming the requirements it implements.

You may write ONLY inside .syok/specs/${basename(specDir)}/: do not touch any other files.

After writing, run the check to ensure no other files were changed.`;
  const result = await runAgent({ root, task: taskText, mode: "ask", base, key });
  checkWritesOnlyInsideSpec(specDir, result.touched);
}

/** The permission mode of the workers of `spec run`. An explicit --mode always wins; --all (unattended workers) defaults to accept-edits, a single task to ask. */
export function specRunMode(args: string[], all: boolean): "ask" | "accept-edits" | "plan" | "auto" {
  const m = flagValue(args, "--mode");
  if (m === "ask" || m === "accept-edits" || m === "plan" || m === "auto") return m;
  return all ? "accept-edits" : "ask";
}

export async function runSpecRun(slug: string, args: string[], root: string, base: string, key: string): Promise<void> {
  const taskArg = parseTaskArg(args);
  const all = args.includes("--all");

    const specDir = join(root, SPEC_DIR, slug);
  if (!existsSync(specDir)) {
    console.error(`Spec "${slug}" does not exist.`);
    process.exit(1);
  }

  const tasksText = readFileSync(join(specDir, "tasks.md"), "utf8");
  const tasks = parseTasks(tasksText);

  if (all) {
    // Tasks that name what they wait for ("depends: 1.1, 2") run in waves; without any, the old one-after-another run stays.
    if (args.includes("--waves") || (!args.includes("--sequential") && hasDependencies(tasksText))) {
      await runSpecWaves(slug, args, root, base, key);
      return;
    }
    for (const task of tasks) {
      if (task.done) continue;
        await runOneTask(task, slug, root, base, key, specRunMode(args, true));
    }
  } else {
    const taskId = taskArg ?? tasks[0]?.id;
    if (!taskId) {
      console.error("No task specified and no tasks available.");
      process.exit(1);
    }
    const task = findTask(tasks, taskId);
    if (!task) {
      console.error(`Task "${taskId}" not found.`);
      process.exit(1);
    }
      await runOneTask(task, slug, root, base, key, specRunMode(args, false));
  }
}

function specTaskPrompt(task: Task, requirementsText: string, designText: string, tasksText: string, extra = ""): string {
  return `You are implementing a task for a spec.

Task: ${task.title}
Requirements: ${task.requirements?.join(", ") || "none"}

Requirements document:
${requirementsText}

Design document:
${designText}

Tasks document:
${tasksText}

Please implement this task. You may write files anywhere in the project, but make sure to update the tasks.md file to mark this task as complete when done.${extra}`;
}

/** A task is done only when the AI finished it: not when a money cap, the step limit or a time limit stopped it. */
const reallyDone = (stopped: string) => stopped === "finished" || stopped === "answered";
const notDone = (title: string, r: { stopped: string; summary: string }) => r.stopped === "error" ? `Task "${title}" failed.` : `Task "${title}" is not finished, so it is not ticked. ${runAgain(r.summary)}`;

export async function runOneTask(task: Task, slug: string, root: string, base: string, key: string, mode: "ask" | "accept-edits" | "plan" | "auto" = "ask"): Promise<void> {
    const specDir = join(root, SPEC_DIR, slug);
  const requirementsPath = join(specDir, "requirements.md");
  const designPath = join(specDir, "design.md");
  const tasksPath = join(specDir, "tasks.md");

  const requirementsText = existsSync(requirementsPath) ? readFileSync(requirementsPath, "utf8") : "";
  const designText = existsSync(designPath) ? readFileSync(designPath, "utf8") : "";
  const tasksText = existsSync(tasksPath) ? readFileSync(tasksPath, "utf8") : "";

  const taskText = specTaskPrompt(task, requirementsText, designText, tasksText);
  const result = await runAgent({ root, task: taskText, mode, base, key });

  if (reallyDone(result.stopped)) {
    // Mark done only: never reopen a task that is already done (tickTask toggles).
    const fresh = existsSync(tasksPath) ? readFileSync(tasksPath, "utf8") : tasksText;
    const current = findTask(parseTasks(fresh), task.id);
    if (!current?.done) writeFileSync(tasksPath, tickTask(fresh, task.id));
  } else {
    console.error(notDone(task.title, result));
    process.exit(1);
  }
}

export async function runSpecAnalyze(slug: string, args: string[], root: string, base: string, key: string): Promise<void> {
  const ai = args.includes("--ai");

    const specDir = join(root, SPEC_DIR, slug);
  if (!existsSync(specDir)) {
    console.error(`Spec "${slug}" does not exist.`);
    process.exit(1);
  }

  const requirementsPath = join(specDir, "requirements.md");
  const designPath = join(specDir, "design.md");
  const tasksPath = join(specDir, "tasks.md");

  const requirementsText = existsSync(requirementsPath) ? readFileSync(requirementsPath, "utf8") : "";
  const designText = existsSync(designPath) ? readFileSync(designPath, "utf8") : "";
  const tasksText = existsSync(tasksPath) ? readFileSync(tasksPath, "utf8") : "";

  // Plain code checks
  const problems: string[] = [];

  if (!requirementsText) {
    problems.push("No requirements.md file found.");
  } else {
    try {
      const req = parseRequirements(requirementsText);
      const reqNums = new Set(req.criteria.map((c) => String(c.number)));
      const tasks = parseTasks(tasksText);
      for (const task of tasks) {
        if (task.requirements) {
          for (const reqNum of task.requirements) {
            if (!reqNums.has(reqNum)) {
              problems.push(`Task "${task.title}" references requirement "${reqNum}" which does not exist.`);
            }
          }
        }
      }
    } catch (e) {
      problems.push(`Failed to parse requirements.md: ${e}`);
    }
  }

  if (!tasksText) {
    problems.push("No tasks.md file found.");
  } else {
    try {
      const tasks = parseTasks(tasksText);
      for (const task of tasks) {
        if (task.requirements) {
          for (const reqNum of task.requirements) {
            if (!/^\d+(\.\d+)?$/.test(reqNum)) {
              problems.push(`Task "${task.title}" has invalid requirement number "${reqNum}".`);
            }
          }
        }
      }
    } catch (e) {
      problems.push(`Failed to parse tasks.md: ${e}`);
    }
  }

  if (problems.length > 0) {
    console.log("Problems found:");
    for (const problem of problems) {
      console.log(`  - ${problem}`);
    }
  } else {
    console.log("No problems found.");
  }

  if (ai) {
    const taskText = `You are analyzing a spec for problems.

Requirements document:
${requirementsText}

Design document:
${designText}

Tasks document:
${tasksText}

Please review the spec and identify any additional problems not caught by the automated checks. Report any issues you find.`;
    const result = await runAgent({ root, task: taskText, mode: "ask", base, key });
    console.log("\nAI analysis:");
    console.log(result.summary);
  }
}

function isTTY(): boolean {
  return !!process.stdin.isTTY;
}

export async function ask(question: string): Promise<boolean> {
  const rl = createInterface({ input: process.stdin, output: process.stdout });
  try {
    const answer: string = await new Promise((res) => {
      rl.once("close", () => res(""));
      rl.question(question + " ", res);
    });
    return /^\s*(y|yes)\s*$/i.test(answer);
  } finally {
    rl.close();
  }
}

/** Accepts `--task=2` and `--task 2`. Returns undefined if absent. */
export function parseTaskArg(args: string[]): string | undefined {
  for (let i = 0; i < args.length; i++) {
    const a = args[i];
    if (a.startsWith("--task=")) return a.slice("--task=".length);
    if (a === "--task") {
      const next = args[i + 1];
      return next && !next.startsWith("--") ? next : undefined;
    }
  }
  return undefined;
}

export function findTask(tasks: TaskTree, id: string): Task | undefined {
  for (const t of tasks) {
    if (t.id === id) return t;
    const sub = t.children ? findTask(t.children, id) : undefined;
    if (sub) return sub;
  }
  return undefined;
}

function checkWritesOnlyInsideSpec(specDir: string, touched: string[]): void {
  const specBase = resolve(specDir);
  for (const file of touched) {
    const abs = resolve(file);
    if (!abs.startsWith(specBase)) {
      console.error(`File "${file}" was written outside the spec folder. Aborting.`);
      process.exit(1);
    }
  }
}



// ---------------------------------------------------------------------------------------------------------------------
// Task waves: tasks.md may say what a task waits for ("depends: 1.1, 2", on the task line or on an indented line under
// it). Tasks that wait for nothing unfinished form wave 1, the ones that wait only for wave 1 form wave 2, and so on.
// The tasks of one wave run side by side, each in its own copy of the project; their results are joined before the next wave.
// ---------------------------------------------------------------------------------------------------------------------
const TASK_LINE = /^(\s*)-\s+\[([ xX])\]\s*(?:\*\s*)?(\d+(?:\.\d+)*)?\s*(?:\.\s+|\s+)(\S.*)$/;
const DEPENDS_INLINE = /\(?\bdepends(?:\s+on)?\s*:\s*([^)_]*)\)?/i;
const DEPENDS_LINE = /^\s*[_*]?\s*depends(?:\s+on)?\s*:\s*(.*?)\s*[_*]?\s*$/i;

export interface WaveTask { id: string; title: string; done: boolean; deps: string[] }
export interface WavePlan { waves: WaveTask[][]; unnumbered: number }
interface TaskLine { id: string; title: string; done: boolean; indent: number; line: number; parent?: string; deps: string[]; optional: boolean; children: string[] }

function splitDepends(owner: string, raw: string): string[] {
  const out: string[] = [];
  for (const part of raw.split(/[,;\s]+/)) {
    const id = part.trim().replace(/^task$/i, "").replace(/\.+$/, "");
    if (!id) continue;
    if (!/^\d+(\.\d+)*$/.test(id)) throw new Error(`Task ${owner} has a bad depends entry "${part.trim()}". Use task numbers, for example: depends: 1.1, 2`);
    if (!out.includes(id)) out.push(id);
  }
  return out;
}
function readTaskLines(text: string): { tasks: TaskLine[]; unnumbered: number } {
  const lines = text.split("\n"); const tasks: TaskLine[] = []; const stack: TaskLine[] = []; let unnumbered = 0; let last: TaskLine | undefined;
  for (let i = 0; i < lines.length; i++) {
    const m = TASK_LINE.exec(lines[i].replace(/\r$/, ""));
    if (!m) {
      const d = last && DEPENDS_LINE.exec(lines[i]);
      if (last && d && /^\s/.test(lines[i])) last.deps.push(...splitDepends(last.id, d[1]).filter((x) => !last!.deps.includes(x)));
      continue;
    }
    const indent = m[1].length; const id = m[3] || ""; const optional = /\]\s*\*/.test(lines[i]);
    const t: TaskLine = { id, title: m[4].trim(), done: m[2] !== " ", indent, line: i, deps: [], optional, children: [] };
    while (stack.length && stack[stack.length - 1].indent >= indent) stack.pop();
    if (id) { const inl = DEPENDS_INLINE.exec(t.title); if (inl) { t.deps = splitDepends(id, inl[1]); t.title = t.title.replace(DEPENDS_INLINE, "").replace(/\s+$/, "").trim() || t.title; } }
    const parent = stack[stack.length - 1]; if (parent && parent.id && id) { t.parent = parent.id; parent.children.push(id); }
    stack.push(t); last = t;
    if (!id) { unnumbered++; last = undefined; continue; }
    tasks.push(t);
  }
  return { tasks, unnumbered };
}
/** True when any task of tasks.md names something it waits for. */
export function hasDependencies(text: string): boolean {
  try { return readTaskLines(text).tasks.some((t) => t.deps.length > 0); } catch { return true; } // a bad entry is reported by the wave planner
}
/** The waves (topological layers) of the unfinished tasks. Only tasks without sub-tasks are run; a task that waits for a parent waits for all of its sub-tasks. */
export function planWaves(text: string): WavePlan {
  const { tasks, unnumbered } = readTaskLines(text);
  const byId = new Map<string, TaskLine>();
  for (const t of tasks) { if (byId.has(t.id)) throw new Error(`Task number ${t.id} appears twice in tasks.md. Give every task its own number.`); byId.set(t.id, t); }
  const leavesOf = (id: string): string[] => { const t = byId.get(id)!; return t.children.length ? t.children.flatMap(leavesOf) : [id]; };
  for (const t of tasks) for (const d of t.deps) if (!byId.has(d)) throw new Error(`Task ${t.id} depends on ${d}, but there is no task ${d} in tasks.md.`);
  const todo = tasks.filter((t) => !t.children.length && !t.done);
  const need = new Map<string, Set<string>>();
  for (const t of todo) {
    const set = new Set<string>();
    // A task also waits for what its parents wait for.
    for (let p: TaskLine | undefined = t; p; p = p.parent ? byId.get(p.parent) : undefined) for (const d of p.deps) for (const l of leavesOf(d)) if (!byId.get(l)!.done) set.add(l);
    need.set(t.id, set);
  }
  const waves: WaveTask[][] = []; const left = new Set(todo.map((t) => t.id));
  while (left.size) {
    const ready = todo.filter((t) => left.has(t.id) && [...need.get(t.id)!].every((d) => !left.has(d)));
    if (!ready.length) throw new Error("Dependency cycle in tasks.md: " + findCycle(need, left).join(" -> "));
    waves.push(ready.map((t) => ({ id: t.id, title: t.title, done: false, deps: [...need.get(t.id)!] })));
    for (const t of ready) left.delete(t.id);
  }
  return { waves, unnumbered };
}
function findCycle(need: Map<string, Set<string>>, left: Set<string>): string[] {
  const seen = new Set<string>(); const path: string[] = [];
  const visit = (id: string): string[] | null => {
    const at = path.indexOf(id); if (at >= 0) return [...path.slice(at), id];
    if (seen.has(id)) return null; seen.add(id); path.push(id);
    for (const d of need.get(id) || []) if (left.has(d)) { const c = visit(d); if (c) return c; }
    path.pop(); return null;
  };
  for (const id of left) { const c = visit(id); if (c) return c; }
  return [...left];
}
/** The plan in words, printed before anything runs. */
export function describeWaves(slug: string, plan: WavePlan): string {
  const n = plan.waves.reduce((a, w) => a + w.length, 0);
  const L = [`Wave plan for ${slug}: ${n} task${n === 1 ? "" : "s"} in ${plan.waves.length} wave${plan.waves.length === 1 ? "" : "s"}`];
  plan.waves.forEach((w, i) => L.push(`  Wave ${i + 1} (${w.length > 1 ? "in parallel, " + w.length : "1"} task${w.length === 1 ? "" : "s"}): ` + w.map((t) => `${t.id} ${t.title}` + (t.deps.length ? ` [after ${t.deps.join(", ")}]` : "")).join("; ")));
  if (plan.unnumbered) L.push(`  (${plan.unnumbered} task${plan.unnumbered === 1 ? " has" : "s have"} no number and cannot be run in waves; they are skipped.)`);
  return L.join("\n");
}
/** Ticks one task (and a parent whose sub-tasks are all done) by changing only the checkbox. Never reopens, never rewrites other lines. */
export function markTaskDone(text: string, id: string): string {
  const { tasks } = readTaskLines(text); const byId = new Map(tasks.map((t) => [t.id, t])); const lines = text.split("\n");
  const tick = (t: TaskLine) => { lines[t.line] = lines[t.line].replace(/\[ \]/, "[x]"); t.done = true; };
  const t = byId.get(id); if (!t) throw new Error(`Task ${id} not found`);
  if (!t.done) tick(t);
  for (let p = t.parent ? byId.get(t.parent) : undefined; p; p = p.parent ? byId.get(p.parent) : undefined) {
    const kids = p.children.map((c) => byId.get(c)!);
    if (!p.done && kids.every((k) => k.done) && !kids.every((k) => k.optional)) tick(p); else break;
  }
  return lines.join("\n");
}
/** `--name value` or `--name=value`; undefined when absent. */
function flagValue(args: string[], name: string): string | undefined {
  for (let i = 0; i < args.length; i++) {
    if (args[i].startsWith(name + "=")) return args[i].slice(name.length + 1);
    if (args[i] === name) { const v = args[i + 1]; return v && !v.startsWith("--") ? v : undefined; }
  }
  return undefined;
}
function readSettingsFile(root: string): Record<string, unknown> { try { return JSON.parse(readFileSync(join(root, ".syok", "settings.json"), "utf8")) || {}; } catch { return {}; } }
const WAVE_NOTE = "\n\nYou are one of several workers running at the same time, each in its own copy of the project. Do only this task. Do NOT edit tasks.md: the program ticks finished tasks itself. Other tasks are done by other workers.";

export async function runSpecWaves(slug: string, args: string[], root: string, base: string, key: string): Promise<void> {
  const specDir = join(root, SPEC_DIR, slug); const tasksPath = join(specDir, "tasks.md");
  let plan: WavePlan;
  try { plan = planWaves(readFileSync(tasksPath, "utf8")); } catch (e: any) { console.error(String(e?.message ?? e)); process.exit(1); }
  console.log(describeWaves(slug, plan));
  if (!plan.waves.length) { console.log("Nothing to run: every task is done."); return; }
  if (args.includes("--dry-run")) return;
  const mode = specRunMode(args, true);
  const settings: Record<string, any> = readSettingsFile(root);
  const w = flagValue(args, "--workers"); if (w !== undefined) settings.parallel_workers = Math.floor(+w) || 0;
  const limit = workerLimit(settings); const git = isGitProject(root);
  const model = "syok-coder"; const profile = pickProfile(model);
  const read = (f: string) => { const p = join(specDir, f); return existsSync(p) ? readFileSync(p, "utf8") : ""; };
  const tick = (id: string) => writeFileSync(tasksPath, markTaskDone(readFileSync(tasksPath, "utf8"), id));
  const fail = (m: string): never => { console.error(m); process.exit(1); };
  for (let wi = 0; wi < plan.waves.length; wi++) {
    const wave = plan.waves[wi]; const label = `Wave ${wi + 1}/${plan.waves.length}`;
    const mk = (t: WaveTask, extra: string) => { const now = read("tasks.md"); return specTaskPrompt({ id: t.id, title: t.title, done: false, optional: false, requirements: findTask(parseTasks(now), t.id)?.requirements }, read("requirements.md"), read("design.md"), now, extra); };
    if (wave.length === 1 || limit < 2 || !git) {
      if (wave.length > 1) console.log(`${label}: running ${wave.length} tasks one after another (${!git ? "this folder is not a git repository" : "parallel_workers is below 2"}).`);
      for (const t of wave) {
        console.log(`${label}: task ${t.id} ${t.title}`);
        const r = await runAgent({ root, task: mk(t, ""), mode, base, key });
        if (!reallyDone(r.stopped)) fail(notDone(t.title, r));
        tick(t.id);
      }
      continue;
    }
    console.log(`${label}: running ${wave.length} tasks in parallel (up to ${Math.min(limit, wave.length)} at once), each in its own copy.`);
    const ctx = makeCtx(root, mode, async () => false, settings, profile);
    const tasks: ParallelTask[] = wave.map((t) => ({ name: "t" + t.id.replace(/\./g, "-"), task: mk(t, WAVE_NOTE) }));
    const res = await runParallel({ ctx, tasks, limit, log: (s) => console.log("  " + s), runWorker: async (copy, t) => {
      const child = makeCtx(copy, mode, async () => false, settings, profile); child.depth = 1;
      try {
        const r = await runAgent({ root: copy, task: t.task, base, key, model, mode, settings, profile, ctx: child });
        if (!reallyDone(r.stopped)) throw new Error(r.stopped === "error" ? "the worker stopped with an error" : r.summary);
        return { summary: r.summary, steps: r.steps, stopped: r.stopped };
      } finally { child.bg.stopAll(); child.pty?.stopAll(); child.lsp?.stopAll(); }
    } });
    if (!res.ok) fail("Could not run the wave in parallel: " + res.problem);
    // Joined or unchanged tasks are done; anything else stops the run before the next wave could build on it.
    const bad: string[] = [];
    res.outcomes.forEach((o, i) => { if (o.status === "applied" || o.status === "no-changes") tick(wave[i].id); else bad.push(`${wave[i].id} ${wave[i].title}: ${o.status === "conflict" ? "its change overlaps with an earlier task of this wave (" + o.detail + ")" : "failed (" + o.detail + ")"}`); });
    console.log(describeParallel(res).split("\n")[0]);
    if (bad.length) fail(`${label} did not finish. Not done:\n  ` + bad.join("\n  ") + "\nThe tasks that joined are ticked; fix the rest and run the command again.");
  }
  console.log("All waves finished.");
}

// ---------------------------------------------------------------------------------------------------------------------
// Property tests: every property in design.md's "Correctness Properties" gets a test that carries the marker
// "spec-property: <slug> P<n>". `syok spec props <slug>` asks the AI for the missing ones; --check only lists them.
// ---------------------------------------------------------------------------------------------------------------------
export interface SpecProperty { id: string; title: string; text: string }
const PROP_MARK = /^(?:#{3,6}\s*|[-*]\s+|\d+[.)]\s+)?[*_]*\s*Property\s+(\d+)\s*[:.\-–—]?\s*[*_]*\s*(.*)$/i;
export function parseCorrectnessProperties(design: string): SpecProperty[] {
  const head = /^##\s*Correctness Properties\s*$/m.exec(design); if (!head) return [];
  let body = design.slice(head.index + head[0].length).replace(/^\r?\n/, "");
  const next = /^##\s(?!#)/m.exec(body); if (next) body = body.slice(0, next.index);
  const lines = body.split("\n").map((l) => l.replace(/\r$/, "")).filter((l) => !/^\s*<!--.*-->\s*$/.test(l));
  const clean = (s: string) => s.replace(/[*_`#]+/g, "").replace(/\s+/g, " ").trim();
  const make = (id: string, first: string, rest: string[]): SpecProperty => { const text = [first, ...rest].join("\n").trim(); const title = clean(first) || clean(rest.find((r) => r.trim()) || ""); return { id, title: title.slice(0, 160), text }; };
  const groups: Array<{ n?: string; first: string; rest: string[] }> = [];
  if (lines.some((l) => PROP_MARK.test(l))) {
    for (const l of lines) { const m = PROP_MARK.exec(l); if (m) groups.push({ n: m[1], first: m[2], rest: [] }); else if (groups.length) groups[groups.length - 1].rest.push(l); }
  } else if (lines.some((l) => /^(?:[-*]|\d+[.)])\s+\S/.test(l))) {
    for (const l of lines) { const m = /^(?:[-*]|\d+[.)])\s+(\S.*)$/.exec(l); if (m) groups.push({ first: m[1], rest: [] }); else if (groups.length) groups[groups.length - 1].rest.push(l); }
  } else {
    for (const para of body.split(/\n\s*\n/)) { const p = para.trim(); if (p) groups.push({ first: p.split("\n")[0], rest: p.split("\n").slice(1) }); }
  }
  const used = new Set<string>(); const out: SpecProperty[] = [];
  groups.forEach((g, i) => { let id = "P" + (g.n ?? i + 1); while (used.has(id)) id += "b"; used.add(id); out.push(make(id, g.first, g.rest)); });
  return out;
}
export interface PropsTarget { dir: string; lang: Lang | undefined; langName: string; ext: string; fastCheck: boolean; file: (slug: string, n: number) => string; comment: string }
export function detectPropsTarget(root: string): PropsTarget {
  const lang = detectProject(root)[0]; const id = lang?.id || "typescript"; const ext = lang?.ext[0] || "ts";
  const dirs = ["test", "tests", "__tests__", "spec"]; const have = dirs.find((d) => existsSync(join(root, d)));
  const dir = id === "go" ? "." : have || (id === "python" || id === "rust" ? "tests" : "test");
  let fastCheck = false;
  if (id === "typescript" || id === "javascript") {
    try { const pj = JSON.parse(readFileSync(join(root, "package.json"), "utf8")); fastCheck = !!(pj.dependencies?.["fast-check"] || pj.devDependencies?.["fast-check"]); } catch {}
    if (existsSync(join(root, "node_modules", "fast-check"))) fastCheck = true;
  }
  const sfx = (n: number) => (n > 1 ? "-" + n : ""); const us = (n: number) => (n > 1 ? "_" + n : "");
  const file = (slug: string, n: number) => id === "python" ? `test_spec_${slug.replace(/-/g, "_")}_props${us(n)}.py` : id === "rust" ? `spec_${slug.replace(/-/g, "_")}_props${us(n)}.rs` : id === "go" ? `spec_${slug.replace(/-/g, "_")}_props${us(n)}_test.go` : `spec-${slug}-props${sfx(n)}.test.${ext}`;
  return { dir, lang, langName: lang?.name || "TypeScript", ext, fastCheck, file, comment: id === "python" || id === "ruby" || id === "bash" ? "#" : "//" };
}
const SKIP = new Set(["node_modules", ".git", ".venv", "venv", "target", "dist", "build"]);
function* walk(dir: string, depth = 0): Generator<string> {
  if (depth > 6 || !existsSync(dir)) return;
  for (const e of readdirSync(dir, { withFileTypes: true })) { if (SKIP.has(e.name)) continue; const p = join(dir, e.name); if (e.isDirectory()) yield* walk(p, depth + 1); else yield p; }
}
/** Which properties already have a test: the first file under the test folder carrying "spec-property: <slug> <id>". */
export function findPropertyTests(root: string, slug: string, target: PropsTarget, props: SpecProperty[]): Map<string, string> {
  const found = new Map<string, string>(); const re = new RegExp(`spec-property:\\s*${slug.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}\\s+(P\\d+b*)\\b`, "g");
  const base = resolve(root, target.dir);
  for (const f of walk(base)) {
    let text: string; try { if (statSize(f) > 1_000_000) continue; text = readFileSync(f, "utf8"); } catch { continue; }
    for (const m of text.matchAll(re)) if (props.some((p) => p.id === m[1]) && !found.has(m[1])) found.set(m[1], f.slice(resolve(root).length + 1).split("\\").join("/"));
  }
  return found;
}
function statSize(f: string): number { return statSync(f).size; }

/** The requirement numbers a property says it validates ("**Validates: Requirements 1.2, 3**"). */
export const propertyRequirements = (p: SpecProperty): string[] => { const m = /Validates:?\**\s*(?:Requirements?)?\s*([0-9][0-9.,\s]*(?:and\s+[0-9.]+)?)/i.exec(p.text); return m ? (m[1].match(/\d+(?:\.\d+)*/g) || []) : []; };
/** --strict: the properties that must have a real test now. A property counts when a DONE task covers a requirement it validates
 *  (task "1" covers "1.2"), or when it names no requirement at all and some task is done. Returns one line per problem. */
export function strictPropertyProblems(props: SpecProperty[], have: Map<string, string>, tasksText: string): string[] {
  // read straight from the lines: each "_Requirements: ..._" line belongs to the task line above it, whatever its depth
  const tasks: Array<{ done: boolean; reqs: string[] }> = []; let cur: { done: boolean; reqs: string[] } | null = null;
  for (const line of tasksText.split("\n")) {
    const m = /^\s*-\s+\[([ x])\]/.exec(line); if (m) { cur = { done: m[1] === "x", reqs: [] }; tasks.push(cur); continue; }
    const r = /^\s*_Requirements:\s*(.*?)_?\s*$/.exec(line); if (r && cur) cur.reqs.push(...(r[1].match(/\d+(?:\.\d+)*/g) || []));
  }
  const done = tasks.filter((t) => t.done); const out: string[] = [];
  for (const p of props) {
    const reqs = propertyRequirements(p);
    const inDone = done.length > 0 && (reqs.length === 0 || done.some((t) => t.reqs.some((r) => reqs.some((q) => q === r || q.startsWith(r + ".") || r.startsWith(q + ".")))));
    if (!inDone) continue;
    if (!p.text.replace(/\*{0,2}Validates:[^\n]*/gi, "").replace(/[*_`#\s-]+/g, "").trim()) out.push(`${p.id}: the property is empty (no sentence under it in design.md)`);
    if (!have.has(p.id)) out.push(`${p.id}: no test carries "spec-property: <slug> ${p.id}"${reqs.length ? ` although a finished task covers requirement ${reqs.join(", ")}` : " although a task is finished"}`);
  }
  return out;
}

export async function runSpecProps(slug: string, args: string[], root: string, base: string, key: string): Promise<void> {
  const specDir = join(root, SPEC_DIR, slug);
  if (!isValidSlug(slug, root) || !existsSync(specDir)) { console.error(`Spec "${slug}" does not exist.`); process.exit(1); }
  const designPath = join(specDir, "design.md");
  if (!existsSync(designPath)) { console.error(`Spec "${slug}" has no design.md.`); process.exit(1); }
  const design = readFileSync(designPath, "utf8"); const props = parseCorrectnessProperties(design);
  if (!props.length) { console.error(`design.md of "${slug}" has no properties under "## Correctness Properties".`); process.exit(1); }
  const target = detectPropsTarget(root); const have = findPropertyTests(root, slug, target, props);
  const missing = props.filter((p) => !have.has(p.id));
  console.log(`Correctness properties of ${slug}: ${props.length}`);
  for (const p of props) console.log(`  ${p.id}  ${have.has(p.id) ? "covered  " + have.get(p.id) : "MISSING"}  ${p.title}`);
  console.log(missing.length ? `${missing.length} of ${props.length} properties have no test.` : "Every property has a test.");
  if (args.includes("--strict")) {
    if (!args.includes("--check")) { console.error("--strict goes with --check: syok spec props <slug> --check --strict"); process.exit(1); }
    const tp = join(specDir, "tasks.md"); const bad = strictPropertyProblems(props, have, existsSync(tp) ? readFileSync(tp, "utf8") : "");
    if (bad.length) { for (const b of bad) console.log("STRICT: " + b); console.log(`Strict check failed: ${bad.length} problem${bad.length === 1 ? "" : "s"}.`); process.exit(2); }
    console.log("Strict check passed.");
  }
  if (args.includes("--check") || !missing.length) return;

  const n = (() => { let i = 1; while (existsSync(join(root, target.dir, target.file(slug, i)))) i++; return i; })();
  const fileName = target.file(slug, n); const rel = (target.dir === "." ? "" : target.dir + "/") + fileName;
  const style = target.fastCheck
    ? "The project has fast-check: write each property with fc.assert(fc.property(...)) and sensible arbitraries."
    : `Do not add any library: write each property as a plain loop of at least 100 randomized cases in ${target.langName}, using a small seeded random generator, and put the seed and the failing input in the failure message so a failure can be repeated.`;
  const text = `You are writing property-based tests for the spec "${slug}".

Language: ${target.langName}${target.lang?.test ? " (test command: " + target.lang.test + ")" : ""}. The test file will be saved as ${rel}.
${style}

Write one test per property below. Put this exact marker in a ${target.comment} comment right above each test, so the tests can be found again: ${target.comment} spec-property: ${slug} <ID>   (for example: ${target.comment} spec-property: ${slug} ${missing[0].id})
Read the project's real code first (you may only read) and import the real functions; never test a copy. Never weaken a property to make it pass: if the code breaks a property, the test should fail.

Properties to cover:
${missing.map((p) => `### ${p.id}\n${p.text}`).join("\n\n")}

Design document, for context:
${design.slice(0, 20000)}

Reply with ONE fenced code block that holds the whole test file, and nothing that must be saved outside it.`;
  const r = await runAgent({ root, task: text, mode: "plan", base, key });
  if (r.stopped === "error") { console.error("Could not generate the property tests: the AI service failed."); process.exit(1); }
  const blocks = [...r.summary.matchAll(/```[^\n]*\n([\s\S]*?)```/g)].map((m) => m[1]).sort((a, b) => b.length - a.length);
  if (!blocks.length || !blocks[0].trim()) { console.error("The AI did not return a test file in a code block. Nothing was written."); process.exit(1); }
  const code = blocks[0].replace(/\s+$/, "") + "\n";
  const got = missing.filter((p) => new RegExp(`spec-property:\\s*${slug}\\s+${p.id}\\b`).test(code));
  if (!got.length) { console.error("The test file has no spec-property markers, so it could not be matched to the properties. Nothing was written."); process.exit(1); }
  mkdirSync(join(root, target.dir), { recursive: true }); writeFileSync(join(root, target.dir, fileName), code);
  console.log(`Wrote ${rel} with tests for: ${got.map((p) => p.id).join(", ")}.`);
  const lacking = missing.filter((p) => !got.includes(p));
  if (lacking.length) console.log(`Still without a test: ${lacking.map((p) => p.id).join(", ")}. Run the command again.`);
  if (target.lang?.test) console.log(`Run them with: ${target.lang.test}`);
}
