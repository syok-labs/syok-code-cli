import { describe, it, expect, beforeEach, afterEach } from "bun:test";
import { tmpDir, tmpProject, fakeAI, call } from "./helpers.ts";
import { loadWorkflows, validateWorkflow, outlineWorkflow, fillTemplates, initWorkflow, runWorkflow } from "../src/workflow.ts";
import { readFileSync, writeFileSync, mkdirSync, existsSync, rmSync } from "node:fs";
import { join } from "node:path";
import { spawnSync } from "node:child_process";

describe("workflow", () => {
  let root: string;

  beforeEach(() => {
    root = tmpDir();
  });

  afterEach(() => {
    rmSync(root, { recursive: true, force: true });
  });

  describe("loadWorkflows", () => {
    it("returns empty map when no workflows exist", () => {
      const map = loadWorkflows(root);
      expect(map.size).toBe(0);
    });

    it("loads a workflow from the project folder", () => {
      const dir = join(root, ".syok/workflows");
      mkdirSync(dir, { recursive: true });
      const w = {
        name: "test",
        description: "a test workflow",
        steps: [
          { id: "step1", agent: { name: "worker", prompt: "do something" } },
        ],
      };
      writeFileSync(join(dir, "test.json"), JSON.stringify(w));
      const map = loadWorkflows(root);
      expect(map.has("test")).toBe(true);
      expect(map.get("test")?.name).toBe("test");
    });

    it("loads a workflow from the home folder when project has none", () => {
      const home = tmpDir();
      const dir = join(home, ".syok/workflows");
      mkdirSync(dir, { recursive: true });
      const w = {
        name: "home-test",
        description: "a home workflow",
        steps: [
          { id: "step1", agent: { name: "worker", prompt: "do something" } },
        ],
      };
      writeFileSync(join(dir, "home-test.json"), JSON.stringify(w));
      const map = loadWorkflows(root, home);
      expect(map.has("home-test")).toBe(true);
      rmSync(home, { recursive: true, force: true });
    });

    it("project workflow wins over home workflow with same name", () => {
      const home = tmpDir();
      const dir = join(root, ".syok/workflows");
      const homeDir = join(home, ".syok/workflows");
      mkdirSync(dir, { recursive: true });
      mkdirSync(homeDir, { recursive: true });
      const w1 = {
        name: "same",
        description: "home",
        steps: [
          { id: "step1", agent: { name: "worker", prompt: "home" } },
        ],
      };
      const w2 = {
        name: "same",
        description: "project",
        steps: [
          { id: "step1", agent: { name: "worker", prompt: "project" } },
        ],
      };
      writeFileSync(join(dir, "same.json"), JSON.stringify(w2));
      writeFileSync(join(homeDir, "same.json"), JSON.stringify(w1));
      const map = loadWorkflows(root, home);
      expect(map.get("same")?.description).toBe("project");
      rmSync(home, { recursive: true, force: true });
    });
  });

  describe("validateWorkflow", () => {
    it("validates a good workflow", () => {
      const w = {
        name: "good",
        description: "a good workflow",
        steps: [
          { id: "step1", agent: { name: "worker", prompt: "do something" } },
          { id: "step2", loop: { max: 2, body: { agent: { name: "worker", prompt: "do it" }, reviewers: [{ agent: { name: "reviewer", prompt: "check it" } }] } } },
          { id: "step3", gate: { command: "npm test" } },
        ],
      };
      const errors = validateWorkflow("good", w);
      expect(errors).toEqual([]);
    });

    it("rejects missing name", () => {
      const w = { description: "no name", steps: [] };
      const errors = validateWorkflow("test", w);
      expect(errors).toContain("workflow name is missing");
    });

    it("rejects missing description", () => {
      const w = { name: "test", steps: [] };
      const errors = validateWorkflow("test", w);
      expect(errors).toContain("workflow description is missing");
    });

    it("rejects missing steps", () => {
      const w = { name: "test", description: "test" };
      const errors = validateWorkflow("test", w);
      expect(errors).toContain("steps must be an array");
    });

    it("rejects empty steps", () => {
      const w = { name: "test", description: "test", steps: [] };
      const errors = validateWorkflow("test", w);
      expect(errors).toContain("at least one step is required");
    });

    it("rejects missing step id", () => {
      const w = { name: "test", description: "test", steps: [{ agent: { name: "worker", prompt: "do" } }] };
      const errors = validateWorkflow("test", w);
      expect(errors).toContain("step 1 has no id");
    });

    it("rejects duplicate step id", () => {
      const w = {
        name: "test",
        description: "test",
        steps: [
          { id: "same", agent: { name: "worker", prompt: "do" } },
          { id: "same", agent: { name: "worker", prompt: "do" } },
        ],
      };
      const errors = validateWorkflow("test", w);
      expect(errors).toContain("duplicate step id: same");
    });

    it("rejects agent without name", () => {
      const w = { name: "test", description: "test", steps: [{ id: "step1", agent: { prompt: "do" } }] };
      const errors = validateWorkflow("test", w);
      expect(errors).toContain("step step1 agent has no name");
    });

    it("rejects agent without prompt", () => {
      const w = { name: "test", description: "test", steps: [{ id: "step1", agent: { name: "worker" } }] };
      const errors = validateWorkflow("test", w);
      expect(errors).toContain("step step1 agent has no prompt");
    });

    it("rejects loop without body agent", () => {
      const w = { name: "test", description: "test", steps: [{ id: "step1", loop: { max: 2, reviewers: [] } }] };
      const errors = validateWorkflow("test", w);
      expect(errors).toContain("step step1 loop has no body agent");
    });

    it("rejects loop body agent without name", () => {
      const w = { name: "test", description: "test", steps: [{ id: "step1", loop: { max: 2, body: { agent: { prompt: "do" }, reviewers: [] } } }] };
      const errors = validateWorkflow("test", w);
      expect(errors).toContain("step step1 loop body agent has no name");
    });

    it("rejects loop body agent without prompt", () => {
      const w = { name: "test", description: "test", steps: [{ id: "step1", loop: { max: 2, body: { agent: { name: "worker" }, reviewers: [] } } }] };
      const errors = validateWorkflow("test", w);
      expect(errors).toContain("step step1 loop body agent has no prompt");
    });

    it("rejects loop reviewers that are not an array", () => {
      const w = { name: "test", description: "test", steps: [{ id: "step1", loop: { max: 2, body: { agent: { name: "worker", prompt: "do" }, reviewers: "not an array" } } }] };
      const errors = validateWorkflow("test", w);
      expect(errors).toContain("step step1 loop reviewers must be an array");
    });

    it("rejects loop with no reviewers", () => {
      const w = { name: "test", description: "test", steps: [{ id: "step1", loop: { max: 2, body: { agent: { name: "worker", prompt: "do" }, reviewers: [] } } }] };
      const errors = validateWorkflow("test", w);
      expect(errors).toContain("step step1 loop must have at least one reviewer");
    });

    it("rejects loop with more than 4 reviewers", () => {
      const w = {
        name: "test",
        description: "test",
        steps: [{
          id: "step1",
          loop: {
            max: 2,
            body: {
              agent: { name: "worker", prompt: "do" },
              reviewers: [
                { agent: { name: "r1", prompt: "check" } },
                { agent: { name: "r2", prompt: "check" } },
                { agent: { name: "r3", prompt: "check" } },
                { agent: { name: "r4", prompt: "check" } },
                { agent: { name: "r5", prompt: "check" } },
              ],
            },
          },
        }],
      };
      const errors = validateWorkflow("test", w);
      expect(errors).toContain("step step1 loop has more than 4 reviewers (max 4)");
    });

    it("rejects loop reviewer without agent name", () => {
      const w = {
        name: "test",
        description: "test",
        steps: [{
          id: "step1",
          loop: {
            max: 2,
            body: {
              agent: { name: "worker", prompt: "do" },
              reviewers: [{ agent: { prompt: "check" } }],
            },
          },
        }],
      };
      const errors = validateWorkflow("test", w);
      expect(errors).toContain("step step1 loop reviewer 0 has no agent name");
    });

    it("rejects loop reviewer without prompt", () => {
      const w = {
        name: "test",
        description: "test",
        steps: [{
          id: "step1",
          loop: {
            max: 2,
            body: {
              agent: { name: "worker", prompt: "do" },
              reviewers: [{ agent: { name: "reviewer" } }],
            },
          },
        }],
      };
      const errors = validateWorkflow("test", w);
      expect(errors).toContain("step step1 loop reviewer 0 has no prompt");
    });

    it("rejects loop max outside 1-5", () => {
      const w = { name: "test", description: "test", steps: [{ id: "step1", loop: { max: 0, body: { agent: { name: "worker", prompt: "do" }, reviewers: [{ agent: { name: "reviewer", prompt: "check" } }] } } }] };
      const errors = validateWorkflow("test", w);
      expect(errors).toContain("step step1 loop max must be between 1 and 5");
    });

    it("rejects gate without command", () => {
      const w = { name: "test", description: "test", steps: [{ id: "step1", gate: {} }] };
      const errors = validateWorkflow("test", w);
      expect(errors).toContain("step step1 gate has no command");
    });

    it("rejects step without agent, loop, or gate", () => {
      const w = { name: "test", description: "test", steps: [{ id: "step1" }] };
      const errors = validateWorkflow("test", w);
      expect(errors).toContain("step step1 must have agent, loop, or gate");
    });
  });

  describe("outlineWorkflow", () => {
    it("prints a numbered outline", () => {
      const w = {
        name: "test",
        description: "a test workflow",
        steps: [
          { id: "plan", agent: { name: "worker", prompt: "plan" } },
          { id: "build", loop: { max: 2, body: { agent: { name: "worker", prompt: "build" }, reviewers: [{ agent: { name: "reviewer", prompt: "review" } }] } } },
          { id: "check", gate: { command: "npm test" } },
        ],
      };
      const out = outlineWorkflow(w);
      expect(out).toContain("Workflow: test");
      expect(out).toContain("a test workflow");
      expect(out).toContain("1. plan");
      expect(out).toContain("2. build");
      expect(out).toContain("3. check");
      expect(out).toContain("agent: worker");
      expect(out).toContain("loop: max 2 passes");
      expect(out).toContain("gate: npm test");
    });
  });

  describe("fillTemplates", () => {
    it("replaces {{task}}", () => {
      const step = { agent: { prompt: "Do {{task}}" } };
      const outputs: Record<string, string> = {};
      const filled = fillTemplates(step, "my task", outputs);
      expect(filled).toBe("Do my task");
    });

    it("replaces {{steps.<id>.output}}", () => {
      const step = { agent: { prompt: "Use {{steps.plan.output}}" } };
      const outputs: Record<string, string> = { plan: "the plan" };
      const filled = fillTemplates(step, "my task", outputs);
      expect(filled).toBe("Use the plan");
    });

    it("truncates output to 8000 characters", () => {
      const long = "x".repeat(10000);
      const step = { agent: { prompt: "Use {{steps.plan.output}}" } };
      const outputs: Record<string, string> = { plan: long };
      const filled = fillTemplates(step, "my task", outputs);
      // The prompt "Use " + the output, so we expect at most 8000 characters for the output part
      const outputPart = filled.slice(5); // after "Use "
      expect(outputPart.length).toBeLessThanOrEqual(8000);
      expect(outputPart).toContain("x");
    });

    it("replaces {{loop.notes}}", () => {
      const step = { loop: { body: { agent: { prompt: "Notes: {{loop.notes}}" } } } };
      const outputs: Record<string, string> = {};
      const filled = fillTemplates(step, "my task", outputs);
      expect(filled).toBe("Notes: ");
    });

    it("handles missing template names as errors (validate catches them)", () => {
      const step = { agent: { prompt: "Use {{missing}}" } };
      const outputs: Record<string, string> = {};
      const filled = fillTemplates(step, "my task", outputs);
      expect(filled).toBe("Use {{missing}}");
    });
  });

  describe("initWorkflow", () => {
    it("creates a starter workflow file", () => {
      initWorkflow(root, "feature-pipeline", "a feature pipeline");
      const file = join(root, ".syok/workflows/feature-pipeline.json");
      expect(existsSync(file)).toBe(true);
      const w = JSON.parse(readFileSync(file, "utf8"));
      expect(w.name).toBe("feature-pipeline");
      expect(w.description).toBe("a feature pipeline");
      expect(w.steps.length).toBe(3);
      expect(w.steps[0].id).toBe("plan");
      expect(w.steps[1].id).toBe("build");
      expect(w.steps[2].id).toBe("check");
    });

    it("does not overwrite existing workflow", () => {
      const dir = join(root, ".syok/workflows");
      mkdirSync(dir, { recursive: true });
      const file = join(dir, "feature-pipeline.json");
      writeFileSync(file, JSON.stringify({ name: "old", description: "old", steps: [] }));
      initWorkflow(root, "feature-pipeline", "a feature pipeline");
      const w = JSON.parse(readFileSync(file, "utf8"));
      expect(w.name).toBe("old");
    });
  });

  describe("runWorkflow (with fake fetchImpl)", () => {
    let root: string;
    let fakeFetch: any;
    let fakeAI: any;

    beforeEach(() => {
      root = tmpDir();
      fakeFetch = async (url: string, init?: RequestInit) => {
        if (url.includes("/v1/chat/completions")) {
          const body = JSON.parse(init?.body as string);
          const messages = body.messages;
          const lastMsg = messages[messages.length - 1];
          const content = lastMsg.content;
          if (content.includes("APPROVED")) {
            return new Response(JSON.stringify({ choices: [{ message: { content: "APPROVED" } }] }), { status: 200 });
          } else {
            return new Response(JSON.stringify({ choices: [{ message: { content: "Not approved yet." } }] }), { status: 200 });
          }
        }
        return new Response("Not found", { status: 404 });
      };
      fakeAI = {
        runAgent: async (opts: any) => {
          const prompt = opts.task;
          if (prompt.includes("APPROVED")) {
            return { summary: "APPROVED", messages: [], touched: [], stopped: "finished", steps: 0, tokens: 0, usage: { input_tokens: 0, output_tokens: 0, cache_read: 0, cache_write: 0 }, ranTests: false, commands: 0, declined: 0, routes: [], check: undefined };
          } else {
            return { summary: "Not approved yet.", messages: [], touched: [], stopped: "finished", steps: 0, tokens: 0, usage: { input_tokens: 0, output_tokens: 0, cache_read: 0, cache_write: 0 }, ranTests: false, commands: 0, declined: 0, routes: [], check: undefined };
          }
        },
      };
    });

    afterEach(() => {
      rmSync(root, { recursive: true, force: true });
    });

    it("runs a one step workflow", async () => {
      const dir = join(root, ".syok/workflows");
      mkdirSync(dir, { recursive: true });
      const w = {
        name: "test",
        description: "a test workflow",
        steps: [
          { id: "step1", agent: { name: "worker", prompt: "Do {{task}}" } },
        ],
      };
      writeFileSync(join(dir, "test.json"), JSON.stringify(w));
      const result = await runWorkflow({
        root,
        name: "test",
        task: "my task",
        base: "https://example.com",
        key: "test-key",
        model: "test-model",
        mode: "ask",
        settings: {},
        profile: {},
        ask: async (q, d) => d || "",
        log: (s) => {},
        fetchImpl: fakeFetch,
      });
      expect(result.status).toBe("completed");
    });

    it("fills templates {{task}} and {{steps.<id>.output}}", async () => {
      const dir = join(root, ".syok/workflows");
      mkdirSync(dir, { recursive: true });
      const w = {
        name: "test",
        description: "a test workflow",
        steps: [
          { id: "plan", agent: { name: "worker", prompt: "Plan: {{task}}" } },
          { id: "build", agent: { name: "worker", prompt: "Build: {{steps.plan.output}}" } },
        ],
      };
      writeFileSync(join(dir, "test.json"), JSON.stringify(w));
      const result = await runWorkflow({
        root,
        name: "test",
        task: "my task",
        base: "https://example.com",
        key: "test-key",
        model: "test-model",
        mode: "ask",
        settings: {},
        profile: {},
        ask: async (q, d) => d || "",
        log: (s) => {},
        fetchImpl: fakeFetch,
      });
      expect(result.status).toBe("completed");
    });

    it("a loop that gets APPROVED on pass 2 stops", async () => {
      const dir = join(root, ".syok/workflows");
      mkdirSync(dir, { recursive: true });
      let passCount = 0;
      fakeFetch = async (url: string, init?: RequestInit) => {
        if (url.includes("/v1/chat/completions")) {
          const body = JSON.parse(init?.body as string);
          const messages = body.messages;
          const lastMsg = messages[messages.length - 1];
          const content = lastMsg.content;
          passCount++;
          if (passCount === 1) {
            return new Response(JSON.stringify({ choices: [{ message: { content: "Not approved yet.\n" } }] }), { status: 200 });
          } else {
            return new Response(JSON.stringify({ choices: [{ message: { content: "APPROVED\n" } }] }), { status: 200 });
          }
        }
        return new Response("Not found", { status: 404 });
      };
      const w = {
        name: "test",
        description: "a test workflow",
        steps: [
          {
            id: "build",
            loop: {
              max: 3,
              body: { agent: { name: "worker", prompt: "Build {{loop.notes}}" }, reviewers: [{ agent: { name: "reviewer", prompt: "Review" } }] },
            },
          },
        ],
      };
      writeFileSync(join(dir, "test.json"), JSON.stringify(w));
      const result = await runWorkflow({
        root,
        name: "test",
        task: "my task",
        base: "https://example.com",
        key: "test-key",
        model: "test-model",
        mode: "ask",
        settings: {},
        profile: {},
        ask: async (q, d) => d || "",
        log: (s) => {},
        fetchImpl: fakeFetch,
      });
      expect(result.status).toBe("completed");
      expect(passCount).toBe(2);
    });

    it("a loop that never gets approved ends not approved", async () => {
      const dir = join(root, ".syok/workflows");
      mkdirSync(dir, { recursive: true });
      fakeFetch = async (url: string, init?: RequestInit) => {
        if (url.includes("/v1/chat/completions")) {
          return new Response(JSON.stringify({ choices: [{ message: { content: "Not approved yet." } }] }), { status: 200 });
        }
        return new Response("Not found", { status: 404 });
      };
      const w = {
        name: "test",
        description: "a test workflow",
        steps: [
          {
            id: "build",
            loop: {
              max: 2,
              body: { agent: { name: "worker", prompt: "Build" }, reviewers: [{ agent: { name: "reviewer", prompt: "Review" } }] },
            },
          },
        ],
      };
      writeFileSync(join(dir, "test.json"), JSON.stringify(w));
      const result = await runWorkflow({
        root,
        name: "test",
        task: "my task",
        base: "https://example.com",
        key: "test-key",
        model: "test-model",
        mode: "ask",
        settings: {},
        profile: {},
        ask: async (q, d) => d || "",
        log: (s) => {},
        fetchImpl: fakeFetch,
      });
      expect(result.status).toBe("not approved");
    });

    it("a failing gate ends gate failed", async () => {
      const dir = join(root, ".syok/workflows");
      mkdirSync(dir, { recursive: true });
      const w = {
        name: "test",
        description: "a test workflow",
        steps: [
          { id: "check", gate: { command: "exit 1" } },
        ],
      };
      writeFileSync(join(dir, "test.json"), JSON.stringify(w));
      const result = await runWorkflow({
        root,
        name: "test",
        task: "my task",
        base: "https://example.com",
        key: "test-key",
        model: "test-model",
        mode: "ask",
        settings: {},
        profile: {},
        ask: async (q, d) => d || "",
        log: (s) => {},
        fetchImpl: fakeFetch,
      });
      expect(result.status).toBe("gate failed");
    });

    it("validate catches a missing prompt", async () => {
      const dir = join(root, ".syok/workflows");
      mkdirSync(dir, { recursive: true });
      const w = {
        name: "test",
        description: "a test workflow",
        steps: [
          { id: "step1", agent: { name: "worker" } },
        ],
      };
      writeFileSync(join(dir, "test.json"), JSON.stringify(w));
      const errors = validateWorkflow("test", w);
      expect(errors).toContain("step step1 agent has no prompt");
    });

    it("validate catches a duplicate id", async () => {
      const dir = join(root, ".syok/workflows");
      mkdirSync(dir, { recursive: true });
      const w = {
        name: "test",
        description: "a test workflow",
        steps: [
          { id: "same", agent: { name: "worker", prompt: "do" } },
          { id: "same", agent: { name: "worker", prompt: "do" } },
        ],
      };
      writeFileSync(join(dir, "test.json"), JSON.stringify(w));
      const errors = validateWorkflow("test", w);
      expect(errors).toContain("duplicate step id: same");
    });

    it("validate catches loop max 6", async () => {
      const dir = join(root, ".syok/workflows");
      mkdirSync(dir, { recursive: true });
      const w = {
        name: "test",
        description: "a test workflow",
        steps: [
          {
            id: "build",
            loop: {
              max: 6,
              body: { agent: { name: "worker", prompt: "build" }, reviewers: [{ agent: { name: "reviewer", prompt: "review" } }] },
            },
          },
        ],
      };
      writeFileSync(join(dir, "test.json"), JSON.stringify(w));
      const errors = validateWorkflow("test", w);
      expect(errors).toContain("step build loop max must be between 1 and 5");
    });

    it("validate catches 5 reviewers", async () => {
      const dir = join(root, ".syok/workflows");
      mkdirSync(dir, { recursive: true });
      const w = {
        name: "test",
        description: "a test workflow",
        steps: [
          {
            id: "build",
            loop: {
              max: 2,
              body: { agent: { name: "worker", prompt: "build" }, reviewers: [{ agent: { name: "reviewer", prompt: "review" } }, { agent: { name: "reviewer", prompt: "review" } }, { agent: { name: "reviewer", prompt: "review" } }, { agent: { name: "reviewer", prompt: "review" } }, { agent: { name: "reviewer", prompt: "review" } }] },
            },
          },
        ],
      };
      writeFileSync(join(dir, "test.json"), JSON.stringify(w));
      const errors = validateWorkflow("test", w);
      expect(errors).toContain("step build loop has more than 4 reviewers (max 4)");
    });

    it("project file beats home file", async () => {
      const home = tmpDir();
      const homeDir = join(home, ".syok/workflows");
      mkdirSync(homeDir, { recursive: true });
      const homeW = {
        name: "same",
        description: "home",
        steps: [
          { id: "step1", agent: { name: "worker", prompt: "home" } },
        ],
      };
      writeFileSync(join(homeDir, "same.json"), JSON.stringify(homeW));
      const dir = join(root, ".syok/workflows");
      mkdirSync(dir, { recursive: true });
      const projectW = {
        name: "same",
        description: "project",
        steps: [
          { id: "step1", agent: { name: "worker", prompt: "project" } },
        ],
      };
      writeFileSync(join(dir, "same.json"), JSON.stringify(projectW));
      const map = loadWorkflows(root, home);
      expect(map.get("same")?.description).toBe("project");
      rmSync(home, { recursive: true, force: true });
    });
  });

  describe("workflow command (integration)", () => {
    it("validate of a broken file exits 1", () => {
      const root = tmpProject({});
      const dir = join(root, ".syok/workflows");
      mkdirSync(dir, { recursive: true });
      const w = {
        name: "broken",
        description: "a broken workflow",
        steps: [
          { id: "step1", agent: { name: "worker" } },
        ],
      };
      writeFileSync(join(dir, "broken.json"), JSON.stringify(w));
      const result = spawnSync("bun", ["src/main.ts", "workflow", "validate", "broken"], {
        cwd: root,
        env: { ...process.env, SYOK_API_KEY: "fake" },
      });
      expect(result.status).toBe(1);
      rmSync(root, { recursive: true, force: true });
    });

    it("run of an unknown name exits 1", () => {
      const root = tmpProject({});
      const result = spawnSync("bun", ["src/main.ts", "workflow", "run", "unknown", "do something"], {
        cwd: root,
        env: { ...process.env, SYOK_API_KEY: "fake" },
      });
      expect(result.status).toBe(1);
      rmSync(root, { recursive: true, force: true });
    });
  });
});
