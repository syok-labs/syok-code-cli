import { runAgain } from "./usage.ts";
import { existsSync, mkdirSync, readFileSync, writeFileSync, readdirSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { basename, join } from "node:path";
import { runAgent, makeCtx, type Msg, type Result } from "./agent.ts";
import { loadAgents } from "./agents.ts";
import { MODES, type Mode } from "./perm.ts";
import { pickProfile } from "./profiles.ts";
import { runCheckCommand } from "./tools.ts";
import { loadCommands, renderCommand } from "./commands.ts";
import { loadSkills, skillLabel, type Skill } from "./skills.ts";
import { currentShell } from "./shell.ts";

export interface WorkflowStep {
  id: string;
  agent?: { name: string; prompt: string; readonly?: boolean };
  loop?: {
    max: number;
    body: { agent: { name: string; prompt: string }; reviewers: { agent: { name: string; prompt: string } }[] };
    gate?: { command: string; timeout_sec?: number };
  };
  gate?: { command: string; timeout_sec?: number };
  /** Pause the run. Give exactly one of seconds, minutes, until_file or until_command; the last two need a timeout and fail the run when it passes. */
  wait?: WaitSpec;
}

export interface WaitSpec {
  seconds?: number; minutes?: number;
  /** Wait until this file exists (relative to the project folder). */
  until_file?: string;
  /** Wait until this shell command exits 0 (run again every poll_sec). */
  until_command?: string;
  /** For until_file / until_command: give up after this many seconds (default 600, at most 86400). */
  timeout_sec?: number;
  /** For until_file / until_command: seconds between checks (default 2, 0.05 to 300). */
  poll_sec?: number;
}

export const WAIT_MAX_SEC = 86400, WAIT_DEFAULT_TIMEOUT_SEC = 600, WAIT_DEFAULT_POLL_SEC = 2;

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
    status: "success" | "failed" | "skipped" | "completed" | "not approved" | "gate failed";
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
    if (s.wait) lines.push(`   wait: ${describeWait(s.wait)}`);
  });
  return lines.join("\n");
}

export function describeWait(w: WaitSpec): string {
  if (w.until_file) return `until file ${w.until_file} exists (timeout ${w.timeout_sec ?? WAIT_DEFAULT_TIMEOUT_SEC}s)`;
  if (w.until_command) return `until \`${w.until_command}\` exits 0 (timeout ${w.timeout_sec ?? WAIT_DEFAULT_TIMEOUT_SEC}s)`;
  if (w.minutes !== undefined) return `${w.minutes} minute${w.minutes === 1 ? "" : "s"}`;
  return `${w.seconds} second${w.seconds === 1 ? "" : "s"}`;
}

/** Problems with a wait step (empty = fine). */
export function validateWait(id: string, w: any): string[] {
  const e: string[] = []; const at = `step ${id} wait`;
  if (!w || typeof w !== "object" || Array.isArray(w)) return [`${at} must be an object`];
  const kinds = (["seconds", "minutes", "until_file", "until_command"] as const).filter((k) => w[k] !== undefined);
  if (kinds.length === 0) return [`${at} needs one of seconds, minutes, until_file or until_command`];
  if (kinds.length > 1) e.push(`${at} must have only one of seconds, minutes, until_file or until_command (found ${kinds.join(", ")})`);
  const num = (k: string, v: any, lo: number, hi: number) => { if (typeof v !== "number" || !Number.isFinite(v) || v < lo || v > hi) e.push(`${at} ${k} must be a number between ${lo} and ${hi}`); };
  if (w.seconds !== undefined) num("seconds", w.seconds, 0.001, WAIT_MAX_SEC);
  if (w.minutes !== undefined) num("minutes", w.minutes, 0.001, WAIT_MAX_SEC / 60);
  if (w.until_file !== undefined && (typeof w.until_file !== "string" || !w.until_file.trim())) e.push(`${at} until_file must be a non-empty path`);
  if (w.until_command !== undefined && (typeof w.until_command !== "string" || !w.until_command.trim())) e.push(`${at} until_command must be a non-empty command`);
  const cond = w.until_file !== undefined || w.until_command !== undefined;
  if (w.timeout_sec !== undefined) { if (!cond) e.push(`${at} timeout_sec only applies to until_file or until_command`); else num("timeout_sec", w.timeout_sec, 1, WAIT_MAX_SEC); }
  if (w.poll_sec !== undefined) { if (!cond) e.push(`${at} poll_sec only applies to until_file or until_command`); else num("poll_sec", w.poll_sec, 0.05, 300); }
  return e;
}

/** Runs a wait step. ok=false means it timed out (the message says what it was waiting for and for how long). */
export async function runWait(root: string, w: WaitSpec, check: (cmd: string, secs: number) => Promise<{ code: number | null; output: string }>, sleep: (ms: number) => Promise<void> = (ms) => new Promise((r) => setTimeout(r, ms))): Promise<{ ok: boolean; output: string }> {
  const bad = validateWait("wait", w); if (bad.length) return { ok: false, output: "Invalid wait step: " + bad.join("; ") };
  if (!w.until_file && !w.until_command) {
    const secs = w.minutes !== undefined ? w.minutes * 60 : (w.seconds as number);
    await sleep(secs * 1000); return { ok: true, output: `waited ${secs} seconds` };
  }
  const timeout = (w.timeout_sec ?? WAIT_DEFAULT_TIMEOUT_SEC) * 1000, poll = (w.poll_sec ?? WAIT_DEFAULT_POLL_SEC) * 1000;
  const what = w.until_file ? `file ${w.until_file} to exist` : `\`${w.until_command}\` to exit 0`;
  const start = Date.now(); let last = "";
  for (;;) {
    if (w.until_file) { if (existsSync(join(root, w.until_file))) return { ok: true, output: `${w.until_file} exists after ${Math.round((Date.now() - start) / 1000)} seconds` }; }
    else {
      const left = Math.max(1, Math.ceil((timeout - (Date.now() - start)) / 1000));
      const r = await check(w.until_command!, Math.min(60, left));
      if (r.code === 0) return { ok: true, output: `command exited 0 after ${Math.round((Date.now() - start) / 1000)} seconds` };
      last = `last exit code ${r.code ?? "none"}${r.output.trim() ? ": " + r.output.trim().slice(-300) : ""}`;
    }
    const left = timeout - (Date.now() - start);
    if (left <= 0) return { ok: false, output: `Timed out after ${w.timeout_sec ?? WAIT_DEFAULT_TIMEOUT_SEC} seconds waiting for ${what}.${last ? " (" + last + ")" : ""}` };
    await sleep(Math.min(poll, left));
  }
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
    } else if (s.wait !== undefined) {
      errors.push(...validateWait(s.id, s.wait));
    } else {
      errors.push(`step ${s.id} must have agent, loop, or gate`);
      errors.push(`step ${s.id} may also be a wait step: "wait": { "seconds" | "minutes" | "until_file" | "until_command" }`);
    }
  });

  return errors;
}

export function fillTemplates(step: WorkflowStep, task: string, outputs: Record<string, string>, loopNotes: string = ""): string {
  let prompt = step.agent?.prompt || step.loop?.body.agent.prompt || "";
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
    base: string,
    key: string,
    model: string,
  mode: Mode,
  settings: any,
  profile: any,
  ctx: any,
  log: any,
  history: Msg[],
  onToken: (t: string) => void,
  runDir: string,
  loopNotes: string,
    loopPass: number,
      ask: (q: string, d: string) => Promise<string>,
      fetchImpl?: typeof fetch
): Promise<{ output: string; status: "success" | "failed" | "skipped" | "completed" | "not approved" | "gate failed" }> {
  const record: StepRecord = { prompt: "", output: "", status: "skipped" };
  const stepDir = join(runDir, step.id);
  mkdirSync(stepDir, { recursive: true });

  if (step.agent) {
    record.prompt = step.agent.prompt;
    record.status = "success";
    const prompt = fillTemplates(step, task, outputs, "");
    writeFileSync(join(stepDir, "prompt.txt"), prompt);
    const r = await runAgent({
      root,
      task: prompt,
      base,
      key,
      model,
      mode,
        ask,
      settings,
      profile,
      ctx,
      log,
      history,
      onToken,
    fetchImpl,
    });
    outputs[step.id] = r.summary || "";
    record.output = outputs[step.id];
    writeFileSync(join(stepDir, "output.txt"), outputs[step.id]);
    history = r.messages;
    if (r.stopped === "budget") throw new Error(runAgain(r.summary)); // a cap was reached: no later step runs, commands included
    return { output: outputs[step.id], status: "success" };
  }

  if (step.loop) {
    record.prompt = step.loop.body.agent.prompt;
    record.status = "success";
    const prompt = fillTemplates(step, task, outputs, loopNotes);
    writeFileSync(join(stepDir, "prompt.txt"), prompt);
    const r = await runAgent({
      root,
      task: prompt,
      base,
      key,
      model,
      mode,
      ask,
      settings,
      profile,
      ctx,
      log,
      history,
      onToken,
      fetchImpl,
    });
    outputs[step.id] = r.summary || "";
    record.output = outputs[step.id];
    writeFileSync(join(stepDir, "output.txt"), outputs[step.id]);
    history = r.messages;
    if (r.stopped === "budget") throw new Error(runAgain(r.summary)); // a cap was reached: no later step runs, commands included

    const reviewers = step.loop.body.reviewers.map((r) => ({
      name: r.agent.name,
      prompt: fillTemplates({ agent: r.agent }, task, outputs, loopNotes),
      readOnly: true,
    }));

    const reviewResults = await Promise.all(
      reviewers.map(async (rev) => {
        try {
          const r = await runAgent({
            root,
            task: rev.prompt,
            base,
            key,
            model,
            mode: "ask",
            ask,
            settings,
            profile: { ...profile, maxSteps: Math.min(profile.maxSteps ?? 100, 100) },
            ctx,
            log,
            history,
            onToken,
            fetchImpl,
          });
            const output = r.summary || "";
            console.log(`  reviewer ${rev.name}: output="${output.substring(0, 100)}"`);
            return { name: rev.name, output };
        } catch (e: any) {
            return { name: rev.name, output: e.message };
        }
      })
    );

      const approved = reviewResults.some((r) => {
        const lines = r.output.split("\n");
        return lines.some((line) => line.trim() === "APPROVED");
      });
      console.log(`  approved=${approved}, reviewResults=${JSON.stringify(reviewResults.map(r => ({name: r.name, output: r.output.substring(0, 50)})))}`);
      if (approved) {
        // Approved, set status and break out of the loop
        record.status = "completed";
        writeFileSync(join(stepDir, "output.txt"), outputs[step.id]);
        writeFileSync(join(stepDir, "notes.txt"), "");
        return { output: outputs[step.id], status: "completed" };
      }
            
      // Not approved yet, save notes for next pass
      const findings = reviewResults.map((r) => `${r.name}: ${r.output}`).join("\n");
      writeFileSync(join(stepDir, "notes.txt"), findings);
              
      // If this was the last pass and no APPROVED, end with "not approved"
      if (loopPass >= step.loop.max) {
        record.status = "not approved";
        writeFileSync(join(stepDir, "output.txt"), findings);
        return { output: findings, status: "not approved" };
      }
          
      // Otherwise, continue to next pass
      return { output: findings, status: "failed" };
  }

    if (step.gate) {
      record.prompt = step.gate.command;
      record.status = "success";
      const gateCtx = { root, mode, settings, profile, ctx: ctx, log, history, onToken, sandboxPut: false, sandboxGet: false, sandboxExec: false, sandboxCall: false };
      const gateOutput = await runCheckCommand(gateCtx, step.gate.command, step.gate.timeout_sec || 600);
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

  if (step.wait) {
    record.prompt = describeWait(step.wait);
    const r = await runWait(root, step.wait, (cmd, secs) => runCheckCommand(ctx, cmd, secs));
    record.output = r.output; writeFileSync(join(stepDir, "output.txt"), r.output);
    if (!r.ok) { console.error(`  step ${step.id}: ${r.output}`); return { output: r.output, status: "failed" }; }
    return { output: r.output, status: "success" };
  }

  return { output: "", status: "skipped" };
}

export async function runWorkflow(opts: {
  root: string;
  name: string;
  task: string;
  base: string;
  key: string;
  model: string;
  mode: Mode;
  settings: any;
  profile: any;
  ask: (q: string, d: string) => Promise<string>;
  log: (s: string) => void;
  fetchImpl?: typeof fetch;
}): Promise<{ status: "completed" | "not approved" | "gate failed" }> {
  const { root, name, task, mode, settings, ask, log, fetchImpl } = opts;
  // Same sources as the rest of the CLI: the caller's values, then SYOK_BASE_URL / SYOK_API_KEY, then ~/.syok/config.json.
  const cfg: any = (() => { try { return JSON.parse(readFileSync(join(homedir(), ".syok", "config.json"), "utf8")); } catch { return {}; } })();
  const base = String(opts.base || process.env.SYOK_BASE_URL || cfg.base || "");
  const key = String(opts.key || process.env.SYOK_API_KEY || cfg.key || "").trim();
  const model = opts.model || opts.profile?.model || cfg.defaults?.model || "syok-coder";
  const profile = { ...pickProfile(model), ...(opts.profile || {}) }; // an empty profile would mean zero steps
  const ctx = makeCtx(root, mode, ask, settings, profile);
  const history: Msg[] = [];
  const onToken = (t: string) => log(t);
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

  let loopNotes = "";
  const gateCtxOf = () => ({ root, mode, settings, profile, ctx, log, history, onToken, sandboxPut: false, sandboxGet: false, sandboxExec: false, sandboxCall: false }) as any;
  for (let i = 0; i < w.steps.length; i++) {
    const step = w.steps[i];
    console.log(`step ${i + 1} of ${w.steps.length}: ${step.id}`);
    if (step.loop) {
      loopNotes = "";
      let loopDone = false;
      for (let loopPass = 1; loopPass <= step.loop.max; loopPass++) {
        console.log(`  loop pass ${loopPass} of ${step.loop.max}`);
        const result = await runWorkflowStep(
          root, step, task, outputs, base, key, model, mode, settings, profile, ctx, log, history, onToken, runDir, loopNotes, loopPass, ask, fetchImpl
        );
        // Update loopNotes for next pass (use the full output, not just trimmed)
        loopNotes = result.output || "";
        if (result.status === "completed") {
          // Approved by a reviewer. A loop gate (a command) must also pass; when it fails, loop again with its output as notes.
          if (step.loop.gate) {
            const g = await runCheckCommand(gateCtxOf(), step.loop.gate.command, step.loop.gate.timeout_sec || 600);
            console.log(`  loop gate: ${g.code === 0 ? "passed" : "failed"}`);
            if (g.code !== null && g.code !== 0) {
              loopNotes = `The gate command \`${step.loop.gate.command}\` failed (exit ${g.code}):\n${g.output}`;
              writeFileSync(join(runDir, step.id, "notes.txt"), loopNotes);
              record.steps[step.id] = { prompt: step.loop.gate.command, output: g.output, gateOutput: g.output, status: "gate failed" };
              if (loopPass >= step.loop.max) {
                record.status = "gate failed";
                writeFileSync(join(runDir, "summary.json"), JSON.stringify(record, null, 2));
                return { status: "gate failed" };
              }
              continue;
            }
          }
          loopDone = true;
          record.steps[step.id] = { prompt: step.loop.body.agent.prompt, output: outputs[step.id] || "", status: "completed" };
          break; // approved: carry on with the steps after the loop
        }
        // If this was the last pass and no APPROVED, end with "not approved"
        if (loopPass >= step.loop.max) {
          record.status = "not approved";
          writeFileSync(join(runDir, "summary.json"), JSON.stringify(record, null, 2));
          return { status: "not approved" };
        }
      }
      if (!loopDone) { record.status = "not approved"; writeFileSync(join(runDir, "summary.json"), JSON.stringify(record, null, 2)); return { status: "not approved" }; }
    } else {
      const result = await runWorkflowStep(
        root,
        step,
        task,
        outputs,
        base,
        key,
        model,
        mode,
        settings,
        profile,
        ctx,
        log,
        history,
        onToken,
        runDir,
        "",
        1,
        ask,
        fetchImpl
      );
      if (result.status === "failed") {
        record.status = "gate failed";
        record.steps[step.id] = { prompt: step.agent?.prompt || step.gate?.command || (step.wait ? describeWait(step.wait) : ""), output: result.output, status: "failed" };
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

export function initWorkflow(root: string, name: string, description: string, force = false): void {
  const dir = join(root, WORKFLOWS_DIR);
  if (!existsSync(dir)) {
    mkdirSync(dir, { recursive: true });
  }
  const file = join(dir, `${name}.json`);
  if (existsSync(file) && !force) {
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
  console.log(`Run records are saved to ${join(root, RUNS_DIR)}/. Add this to .gitignore if you don't want to track them.`);
}
