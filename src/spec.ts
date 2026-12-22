#!/usr/bin/env bun
import { existsSync, mkdirSync, readFileSync, writeFileSync, readdirSync } from "node:fs";
import { homedir } from "node:os";
import { basename, join, resolve } from "node:path";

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
}

export type TaskTree = Task[];

export function isValidSlug(slug: string): boolean {
  return SLUG_REGEX.test(slug) && !existsSync(join(SPEC_DIR, slug));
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
        currentTask.children.push({ id: "", title: line.trim(), done: false, optional: false });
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
  const prefix = "  ".repeat(indent);
  const checkbox = task.done ? "[x]" : "[ ]";
  const optional = task.optional ? "*" : "";
  const reqs = task.requirements && task.requirements.length > 0 ? `  _Requirements: ${task.requirements.join(", ")}_` : "";
  return `${prefix}- ${checkbox}${optional} ${task.id ? task.id + "." : ""} ${task.title}${reqs ? "\n" + reqs : ""}`;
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

export function showSpec(slug: string, specDir: string = SPEC_DIR): { configPath: string; requirementsPath: string; designPath: string; tasksPath: string; tasksDone: number; tasksTotal: number } {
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
  return { configPath, requirementsPath, designPath, tasksPath, tasksDone, tasksTotal };
}

export function tickTaskInFile(tasksPath: string, id: string): string {
  const text = readFileSync(tasksPath, "utf8");
  const newText = tickTask(text, id);
  writeFileSync(tasksPath, newText);
  return newText;
}

export function refuseWriteOutsideSpecFolder(filePath: string): void {
  if (!filePath.startsWith(SPEC_DIR)) {
    throw new Error(`Write outside spec folder is refused: ${filePath}`);
  }
}

export function runSpec(args: string[]): void {
  const quick = args.includes("--quick");
  const force = args.includes("--force");
  const designFirst = args.includes("--design-first");
  const nameArg = args.find((a) => a.startsWith("--name="));
  const slug = nameArg ? nameArg.slice(7) : null;

  if (args.length === 0) {
    console.error("Usage: syok spec \"idea\" [--name slug] [--design-first] [--quick] [--force]");
    process.exit(1);
  }

  const idea = args[0];
  const type = "feature";
  const workflow = designFirst ? "design-first" : "requirements-first";
  const created = new Date().toISOString().split("T")[0];

  if (slug && !isValidSlug(slug)) {
    console.error(`Invalid slug: ${slug}. Use lowercase letters, digits and dashes.`);
    process.exit(1);
  }

  if (slug && existsSync(join(SPEC_DIR, slug))) {
    if (!force) {
      console.error(`Spec "${slug}" already exists. Use --force to overwrite.`);
      process.exit(1);
    }
  }

  const specDir = slug ? join(SPEC_DIR, slug) : join(SPEC_DIR, slugify(idea));
  mkdirSync(specDir, { recursive: true });

  const config = { type, workflow, created };
  writeFileSync(join(specDir, ".config.json"), renderSpecConfig(config));

  if (quick) {
    writeRequirements(specDir, idea, workflow);
    writeDesign(specDir, workflow);
    writeTasks(specDir, workflow);
    return;
  }

  writeRequirements(specDir, idea, workflow);
  if (!ask("Continue to design? [y/N]")) {
    console.log("Spec creation stopped at requirements.");
    return;
  }
  writeDesign(specDir, workflow);
  if (!ask("Continue to tasks? [y/N]")) {
    console.log("Spec creation stopped at design.");
    return;
  }
  writeTasks(specDir, workflow);
}

export function runBugSpec(args: string[]): void {
  const quick = args.includes("--quick");
  const force = args.includes("--force");
  const nameArg = args.find((a) => a.startsWith("--name="));
  const slug = nameArg ? nameArg.slice(7) : null;

  if (args.length === 0) {
    console.error("Usage: syok spec bug \"description\" [--name slug] [--quick]");
    process.exit(1);
  }

  const description = args[0];
  const type = "bugfix";
  const workflow = "requirements-first"; // Bugfix specs always use requirements-first
  const created = new Date().toISOString().split("T")[0];

  if (slug && !isValidSlug(slug)) {
    console.error(`Invalid slug: ${slug}. Use lowercase letters, digits and dashes.`);
    process.exit(1);
  }

  if (slug && existsSync(join(SPEC_DIR, slug))) {
    if (!force) {
      console.error(`Spec "${slug}" already exists. Use --force to overwrite.`);
      process.exit(1);
    }
  }

  const specDir = slug ? join(SPEC_DIR, slug) : join(SPEC_DIR, slugify(description));
  mkdirSync(specDir, { recursive: true });

  const config = { type, workflow, created };
  writeFileSync(join(specDir, ".config.json"), renderSpecConfig(config));

  if (quick) {
    writeBugfix(specDir, description);
    writeDesign(specDir, workflow);
    writeTasks(specDir, workflow);
    return;
  }

  writeBugfix(specDir, description);
  if (!ask("Continue to design? [y/N]")) {
    console.log("Bugfix spec creation stopped at bugfix.md.");
    return;
  }
  writeDesign(specDir, workflow);
  if (!ask("Continue to tasks? [y/N]")) {
    console.log("Bugfix spec creation stopped at design.md.");
    return;
  }
  writeTasks(specDir, workflow);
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

async function ask(prompt: string): Promise<boolean> {
  const readline = await import("node:readline/promises");
  const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
  const answer = await rl.question(prompt);
  rl.close();
  return answer.toLowerCase().startsWith("y");
}


