#!/usr/bin/env bun
import { existsSync, mkdirSync, readFileSync, writeFileSync, readdirSync, unlinkSync } from "node:fs";
import { homedir } from "node:os";
import { createInterface } from "node:readline";
import { basename, join, resolve } from "node:path";
import { runAgent, makeCtx, type Msg } from "./agent.ts";
import { sessionDiff } from "./tools.ts";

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
    for (const task of tasks) {
      if (task.done) continue;
        await runOneTask(task, slug, root, base, key);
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
      await runOneTask(task, slug, root, base, key);
  }
}

export async function runOneTask(task: Task, slug: string, root: string, base: string, key: string): Promise<void> {
    const specDir = join(root, SPEC_DIR, slug);
  const requirementsPath = join(specDir, "requirements.md");
  const designPath = join(specDir, "design.md");
  const tasksPath = join(specDir, "tasks.md");

  const requirementsText = existsSync(requirementsPath) ? readFileSync(requirementsPath, "utf8") : "";
  const designText = existsSync(designPath) ? readFileSync(designPath, "utf8") : "";
  const tasksText = existsSync(tasksPath) ? readFileSync(tasksPath, "utf8") : "";

  const taskText = `You are implementing a task for a spec.

Task: ${task.title}
Requirements: ${task.requirements?.join(", ") || "none"}

Requirements document:
${requirementsText}

Design document:
${designText}

Tasks document:
${tasksText}

Please implement this task. You may write files anywhere in the project, but make sure to update the tasks.md file to mark this task as complete when done.`;
  const result = await runAgent({ root, task: taskText, mode: "ask", base, key });

  if (result.stopped !== "error") {
    // Mark done only: never reopen a task that is already done (tickTask toggles).
    const fresh = existsSync(tasksPath) ? readFileSync(tasksPath, "utf8") : tasksText;
    const current = findTask(parseTasks(fresh), task.id);
    if (!current?.done) writeFileSync(tasksPath, tickTask(fresh, task.id));
  } else {
    console.error(`Task "${task.title}" failed.`);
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


