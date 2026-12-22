import { existsSync, mkdirSync, readFileSync, writeFileSync, readdirSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { basename, join } from "node:path";
import { runAgent, makeCtx, askModel, type Msg, type Result } from "./agent.ts";
import { loadAgents } from "./agents.ts";
import { MODES, type Mode } from "./perm.ts";
import { pickProfile } from "./profiles.ts";
import { runCheckCommand } from "./tools.ts";
import { bg_start, bg_stop, bg_output } from "./tools.ts";
import { loadCommands, renderCommand } from "./commands.ts";
import { loadSkills, skillLabel, type Skill } from "./skills.ts";
import { currentShell } from "./shell.ts";
import { newSessionId, saveSession, loadSession, describeSessions } from "./session.ts";
import { takeCheckpoint, rewindTo, describeCheckpoints, type Checkpoint } from "./checkpoint.ts";
import { extractImages } from "./image.ts";
import { summarizeHistory } from "./compactor.ts";
import { reviewTask, openPr, realRun } from "./pr.ts";
import { sandboxCall, sandboxExec, sandboxPut } from "./sandbox.ts";
import { runJobRunner, describeJobs, jobLog, stopJob } from "./jobs.ts";
import { selfUpdate, sha256 } from "./update.ts";
import { cleanupParallel } from "./parallel.ts";
import { renderTodos } from "./todo.ts";

export interface WorkflowStep {
  id: string;
  agent?: { name: string; prompt: string; readonly?: boolean };
  loop?: {
    max: number;
    body: { agent: { name: string; prompt: string }; reviewers: { agent: { name: string; prompt: string } }[] };
    gate?: { command: string; timeout_sec?: number };
  };
  gate?: { command: string; timeout_sec?: number };
}

export interface Workflow {
  name: string;
  description: string;
  steps: WorkflowStep[];
}

export interface RunRecord {
  timestamp: number;
  workflow: string;
  task: string;
  steps: Record<string, StepRecord>;
  status: "completed" | "not approved" | "gate failed";
}

export interface StepRecord {
  prompt: string;
  output: string;
  gateOutput?: string;
  status: "success" | "failed" | "skipped";
}

const WORKFLOWS_DIR = ".syok/workflows";
const RUNS_DIR = ".syok/workflows/runs";

export function loadWorkflows(root: string, home = homedir()): Map<string, Workflow> {
  const map = new Map<string, Workflow>();
  const places: [string, string, RegExp][] = [
    [join(root, WORKFLOWS_DIR), "project", /\.json$/i],
    [join(home, ".syok/workflows"), "home folder", /\.json$/i],
  ];
  for (const [dir, from, re] of places) {
    let names: string[] = [];
    try { names = readdirSync(dir).sort(); } catch { continue; }
    for (const f of names) {
      if (!re.test(f)) continue;
      const file = join(dir, f);
      try {
        if (!statSync(file).isFile() || statSync(file).size > 100_000) continue;
        const w = JSON.parse(readFileSync(file, "utf8")) as Workflow;
        if (!w.name || !w.steps || !Array.isArray(w.steps)) continue;
        if (!map.has(w.name)) {
          map.set(w.name, w);
        }
      } catch (e) {
        console.error(`Failed to load workflow from ${file}:`, e);
      }
    }
  }
  return map;
}

export function describeWorkflows(list: Workflow[]): string {
  if (!list.length) return "No workflows defined yet. Create one as .syok/workflows/<name>.json.";
  return list.map((w) => `  ${w.name}  ${w.description || "(no description)"}`).join("\n");
}

export function outlineWorkflow(w: Workflow): string {
  const lines: string[] = [];
  lines.push(`Workflow: ${w.name}`);
  lines.push(w.description || "");
  lines.push("");
  w.steps.forEach((s, i) => {
    lines.push(`${i + 1}. ${s.id}`);
    if (s.agent) {
      lines.push(`   agent: ${s.agent.name}${s.agent.readonly ? " (read-only)" : ""}`);
    }
    if (s.loop) {
      lines.push(`   loop: max ${s.loop.max} passes`);
      lines.push(`   body: ${s.loop.body.agent.name}`);
      lines.push(`   reviewers: ${s.loop.body.reviewers.map((r) => r.agent.name).join(", ")}`);
      if (s.loop.gate) {
        lines.push(`   gate: ${s.loop.gate.command}`);
      }
    }
    if (s.gate) {
      lines.push(`   gate: ${s.gate.command}`);
    }
  });
  return lines.join("\n");
}

export function validateWorkflow(name: string, w: Workflow): string[] {
  const errors: string[] = [];
  if (!name) errors.push("workflow name is required");
  if (!w.name) errors.push("workflow name is missing");
  if (!w.description) errors.push("workflow description is missing");
  if (!w.steps || !Array.isArray(w.steps)) {
    errors.push("steps must be an array");
    return errors;
  }
  if (w.steps.length === 0) errors.push("at least one step is required");

  const stepIds = new Set<string>();
  w.steps.forEach((s, i) => {
    if (!s.id) errors.push(`step ${i + 1} has no id`);
    if (stepIds.has(s.id)) errors.push(`duplicate step id: ${s.id}`);
    stepIds.add(s.id);

    if (s.agent) {
      if (!s.agent.name) errors.push(`step ${s.id} agent has no name`);
      if (!s.agent.prompt) errors.push(`step ${s.id} agent has no prompt`);
    } else if (s.loop) {
      if (!s.loop.body || !s.loop.body.agent) errors.push(`step ${s.id} loop has no body agent`);
      if (s.loop.body && s.loop.body.agent) {
        if (!s.loop.body.agent.name) errors.push(`step ${s.id} loop body agent has no name`);
        if (!s.loop.body.agent.prompt) errors.push(`step ${s.id} loop body agent has no prompt`);
      }
      if (s.loop.body && s.loop.body.reviewers) {
        if (!Array.isArray(s.loop.body.reviewers)) errors.push(`step ${s.id} loop reviewers must be an array`);
        if (s.loop.body.reviewers.length === 0) errors.push(`step ${s.id} loop must have at least one reviewer`);
        if (s.loop.body.reviewers.length > 4) errors.push(`step ${s.id} loop has more than 4 reviewers (max 4)`);
        if (Array.isArray(s.loop.body.reviewers)) {
          s.loop.body.reviewers.forEach((r, ri) => {
            if (!r.agent || !r.agent.name) errors.push(`step ${s.id} loop reviewer ${ri} has no agent name`);
            if (!r.agent.prompt) errors.push(`step ${s.id} loop reviewer ${ri} has no prompt`);
          });
        }
      }
      if (s.loop.max < 1 || s.loop.max > 5) errors.push(`step ${s.id} loop max must be between 1 and 5`);
      if (s.loop.gate) {
        if (!s.loop.gate.command) errors.push(`step ${s.id} loop gate has no command`);
      }
    } else if (s.gate) {
      if (!s.gate.command) errors.push(`step ${s.id} gate has no command`);
    } else {
      errors.push(`step ${s.id} must have agent, loop, or gate`);
    }
  });

  return errors;
}

export function fillTemplates(step: WorkflowStep, task: string, outputs: Record<string, string>): string {
  let prompt = step.agent?.prompt || step.loop?.body.agent.prompt || "";
  const loopNotes = step.loop?.notes || "";
  prompt = prompt.replace(/\{\{task\}\}/g, task);
  prompt = prompt.replace(/\{\{steps\.(\w+)\.output\}\}/g, (_, id) => {
    const out = outputs[id];
    return out ? out.slice(0, 8000) : "";
  });
  prompt = prompt.replace(/\{\{loop\.notes\}\}/g, loopNotes);
  return prompt;
}

export async function runWorkflowStep(
  root: string,
  step: WorkflowStep,
  task: string,
  outputs: Record<string, string>,
  mode: Mode,
  settings: any,
  profile: any,
  ctx: any,
  log: any,
  history: Msg[],
  onToken: (t: string) => void,
  runDir: string,
  loopNotes: string,
  loopPass: number
): Promise<{ output: string; status: "success" | "failed" | "skipped" }> {
  const record: StepRecord = { prompt: "", output: "", status: "skipped" };
  const stepDir = join(runDir, step.id);
  mkdirSync(stepDir, { recursive: true });

  if (step.agent) {
    record.prompt = step.agent.prompt;
    record.status = "success";
    const prompt = fillTemplates(step, task, outputs);
    writeFileSync(join(stepDir, "prompt.txt"), prompt);
    const r = await runAgent({
      root,
      task: prompt,
      base: settings.base,
      key: settings.key,
      model: settings.model,
      mode,
      ask: async (q, d) => {
        if (mode === "ask") {
          console.log(`Ask: ${q}`);
          const ans = await askModel(settings.base, settings.key, settings.model, q, d);
          return ans;
        }
        return d || "";
      },
      settings,
      profile,
      ctx,
      log,
      history,
      onToken,
    });
    outputs[step.id] = r.summary || r.output || "";
    record.output = outputs[step.id];
    writeFileSync(join(stepDir, "output.txt"), outputs[step.id]);
    history = r.messages;
    return { output: outputs[step.id], status: "success" };
  }

  if (step.loop) {
    record.prompt = step.loop.body.agent.prompt;
    record.status = "success";
    const prompt = fillTemplates(step, task, outputs);
    writeFileSync(join(stepDir, "prompt.txt"), prompt);
    const r = await runAgent({
      root,
      task: prompt,
      base: settings.base,
      key: settings.key,
      model: settings.model,
      mode,
      ask: async (q, d) => {
        if (mode === "ask") {
          console.log(`Ask: ${q}`);
          const ans = await askModel(settings.base, settings.key, settings.model, q, d);
          return ans;
        }
        return d || "";
      },
      settings,
      profile,
      ctx,
      log,
      history,
      onToken,
    });
    outputs[step.id] = r.summary || r.output || "";
    record.output = outputs[step.id];
    writeFileSync(join(stepDir, "output.txt"), outputs[step.id]);
    history = r.messages;

    const reviewers = step.loop.body.reviewers.map((r) => ({
      name: r.agent.name,
      prompt: fillTemplates({ agent: r.agent }, task, outputs),
      readOnly: true,
    }));

    const reviewResults = await Promise.all(
      reviewers.map(async (rev) => {
        try {
          const r = await runAgent({
            root,
            task: rev.prompt,
            base: settings.base,
            key: settings.key,
            model: settings.model,
            mode: "ask",
            ask: async (q, d) => {
              const ans = await askModel(settings.base, settings.key, settings.model, q, d);
              return ans;
            },
            settings,
            profile,
            ctx,
            log,
            history,
            onToken,
          });
          return { name: rev.name, output: r.summary || r.output || "", approved: r.output.trim().endsWith("APPROVED") };
        } catch (e: any) {
          return { name: rev.name, output: e.message, approved: false };
        }
      })
    );

    const approved = reviewResults.every((r) => r.approved);
    if (!approved) {
      const findings = reviewResults.filter((r) => !r.approved).map((r) => `${r.name}: ${r.output}`).join("\n");
      step.loop.notes = findings;
      writeFileSync(join(stepDir, "notes.txt"), findings);
      if (loopPass >= step.loop.max) {
        record.status = "failed";
        record.output = findings;
        writeFileSync(join(stepDir, "output.txt"), findings);
        return { output: findings, status: "failed" };
      }
    } else {
      step.loop.notes = "";
      writeFileSync(join(stepDir, "notes.txt"), "");
    }

    if (step.loop.gate) {
      const ctx = { root, mode, settings, profile, ctx: ctx, log, history, onToken, sandboxPut: false, sandboxGet: false, sandboxExec: false, sandboxCall: false };
      const gateOutput = await runCheckCommand(ctx, step.loop.gate.command, step.loop.gate.timeout_sec || 600);
      if (gateOutput.code !== null && gateOutput.code !== 0) {
        record.status = "failed";
        record.output = gateOutput.output;
        writeFileSync(join(stepDir, "output.txt"), record.output);
        return { output: record.output, status: "failed" };
      }
    }

    return { output: outputs[step.id], status: "success" };
  }

  if (step.gate) {
    record.prompt = step.gate.command;
    record.status = "success";
    const ctx = { root, mode, settings, profile, ctx: ctx, log, history, onToken, sandboxPut: false, sandboxGet: false, sandboxExec: false, sandboxCall: false };
    const gateOutput = await runCheckCommand(ctx, step.gate.command, step.gate.timeout_sec || 600);
    if (gateOutput.code !== null && gateOutput.code !== 0) {
      record.status = "failed";
      record.output = gateOutput.output;
      writeFileSync(join(stepDir, "output.txt"), record.output);
      return { output: record.output, status: "failed" };
    }
    record.output = gateOutput.output;
    writeFileSync(join(stepDir, "output.txt"), record.output);
    return { output: record.output, status: "success" };
  }

  return { output: "", status: "skipped" };
}

export async function runWorkflow(
  root: string,
  name: string,
  task: string,
  mode: Mode,
  settings: any,
  profile: any,
  ctx: any,
  log: any,
  history: Msg[],
  onToken: (t: string) => void
): Promise<{ status: "completed" | "not approved" | "gate failed" }> {
  const workflows = loadWorkflows(root);
  const w = workflows.get(name);
  if (!w) {
    console.error(`Workflow "${name}" not found.`);
    return { status: "gate failed" };
  }

  const errors = validateWorkflow(name, w);
  if (errors.length > 0) {
    console.error("Workflow validation errors:");
    errors.forEach((e) => console.error(`  ${e}`));
    return { status: "gate failed" };
  }

  const timestamp = Date.now();
  const runDir = join(root, RUNS_DIR, `${timestamp}-${name}`);
  mkdirSync(runDir, { recursive: true });

  const outputs: Record<string, string> = {};
  const record: RunRecord = { timestamp, workflow: name, task, steps: {}, status: "completed" };

  for (let i = 0; i < w.steps.length; i++) {
    const step = w.steps[i];
    console.log(`step ${i + 1} of ${w.steps.length}: ${step.id}`);
    if (step.loop) {
      for (let pass = 1; pass <= step.loop.max; pass++) {
        console.log(`  loop pass ${pass} of ${step.loop.max}`);
        const result = await runWorkflowStep(
          root,
          step,
          task,
          outputs,
          mode,
          settings,
          profile,
          ctx,
          log,
          history,
          onToken,
          runDir,
          step.loop.notes || "",
          pass
        );
        if (result.status === "failed") {
          record.status = "not approved";
          record.steps[step.id] = { prompt: step.loop.body.agent.prompt, output: result.output, status: "failed" };
          writeFileSync(join(runDir, "summary.json"), JSON.stringify(record, null, 2));
          return { status: "not approved" };
        }
      }
    } else {
      const result = await runWorkflowStep(
        root,
        step,
        task,
        outputs,
        mode,
        settings,
        profile,
        ctx,
        log,
        history,
        onToken,
        runDir,
        "",
        1
      );
      if (result.status === "failed") {
        record.status = "gate failed";
        record.steps[step.id] = { prompt: step.agent?.prompt || step.gate?.command || "", output: result.output, status: "failed" };
        writeFileSync(join(runDir, "summary.json"), JSON.stringify(record, null, 2));
        return { status: "gate failed" };
      }
    }
  }

  record.status = "completed";
  writeFileSync(join(runDir, "summary.json"), JSON.stringify(record, null, 2));
  console.log("completed");
  return { status: "completed" };
}

export function initWorkflow(root: string, name: string, description: string): void {
  const dir = join(root, WORKFLOWS_DIR);
  if (!existsSync(dir)) {
    mkdirSync(dir, { recursive: true });
  }
  const file = join(dir, `${name}.json`);
  if (existsSync(file)) {
    console.log(`Workflow "${name}" already exists. Use --force to overwrite.`);
    return;
  }
  const w: Workflow = {
    name,
    description,
    steps: [
      {
        id: "plan",
        agent: { name: "worker", prompt: "Write a plan for: {{task}}" },
      },
      {
        id: "build",
        loop: {
          max: 2,
          body: {
            agent: { name: "worker", prompt: "Implement the plan.\n{{steps.plan.output}}\nReviewer notes so far:\n{{loop.notes}}" },
            reviewers: [
              { agent: { name: "reviewer", prompt: "Review the changes for correctness." } },
              { agent: { name: "reviewer", prompt: "Review the changes for security problems." } },
            ],
          },
        },
      },
      {
        id: "check",
        gate: { command: "npm test", timeout_sec: 600 },
      },
    ],
  };
  writeFileSync(file, JSON.stringify(w, null, 2));
  console.log(`Created workflow "${name}" at ${file}`);
}
