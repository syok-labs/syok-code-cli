#!/usr/bin/env bun
import { VERSION } from "./version.ts";
import { runAgent, makeCtx, undoAll, askModel, type Msg, emptyUsage, mergeUsage, describeUsage, type Result } from "./agent.ts";
import { sessionDiff } from "./tools.ts";
import { colorize } from "./diff.ts";
import { startMcp } from "./mcp.ts";
import { buildTask, KINDS, type Kind } from "./tasks.ts";
import { READONLY, syncSandbox } from "./tools.ts";
import { pickProfile } from "./profiles.ts";
import { MODES, type Mode, allowEdit, allowCommand, type Settings, Asker } from "./perm.ts";
import { loadSkills, addSkill, preview, buildSkillTask, uniqueSkills, skillLabel, type Skill } from "./skills.ts";
import { currentShell } from "./shell.ts";
import { newSessionId, saveSession, loadSession, describeSessions } from "./session.ts";
import { takeCheckpoint, rewindTo, describeCheckpoints, type Checkpoint } from "./checkpoint.ts";
import { loadCommands, renderCommand, describeCommands } from "./commands.ts";
import { addPlugin, removePlugin, listPlugins, describePlugins, pluginSettings } from "./plugins.ts";
import { extractImages } from "./image.ts";
import { summarizeHistory } from "./compactor.ts";
import { reviewTask, openPr, realRun } from "./pr.ts";
import { sandboxCall, sandboxExec, sandboxPut } from "./sandbox.ts";
import { runJobRunner, describeJobs, jobLog, stopJob } from "./jobs.ts";
import { selfUpdate, sha256 } from "./update.ts";
import { cleanupParallel } from "./parallel.ts";
import { renderTodos } from "./todo.ts";
import { existsSync, readFileSync, writeFileSync, mkdirSync, readdirSync, statSync, realpathSync } from "node:fs";
import { homedir } from "node:os";
import { join, resolve, relative, sep } from "node:path";
import { createInterface } from "node:readline/promises";

// ACP (Agent Client Protocol) server on stdio.
// Transport: newline-delimited JSON-RPC 2.0 on stdin/stdout, UTF-8, one message per line, no embedded newlines.
// STDOUT carries ONLY protocol messages: nothing else may ever be printed there (no banners, no console.log from other code;
// route every log to stderr, and make sure the existing output code used by the normal chat cannot write to stdout in this mode).
// Camel-case keys, snake_case discriminator values, absolute file paths.

// The client's capabilities (fs, terminal) are ignored in this first version: Syok Code reads and writes files itself.
// Say so in a comment.

interface ACPRequest {
  jsonrpc: "2.0";
  id?: number | string | null;
  method: string;
  params?: any;
}

interface ACPResponse {
  jsonrpc: "2.0";
  id?: number | string | null;
  result?: any;
  error?: {
    code: number;
    message: string;
    data?: any;
  };
}

interface ACPNotification {
  jsonrpc: "2.0";
  method: string;
  params?: any;
}

interface ContentBlock {
  type: "text" | "resource_link" | "resource";
  text?: string;
  uri?: string;
  data?: any;
}

interface SessionParams {
  cwd: string;
  mcpServers?: Array<{ name: string; command: string; args?: string[]; env?: Array<{ name: string; value: string }> }>;
}

interface PromptParams {
  sessionId: string;
  prompt: ContentBlock[];
}

interface ToolCall {
  toolCallId: string;
  title: string;
  kind: string;
  status: "pending" | "in_progress" | "completed" | "failed";
  content?: Array<{ type: "content"; content: { type: "text"; text: string } }>;
}

interface PermissionOptions {
  optionId: string;
  name: string;
  kind: "allow_once" | "allow_always" | "reject_once";
}

interface PermissionRequestParams {
  sessionId: string;
  toolCall: ToolCall;
  options: PermissionOptions[];
}

interface PermissionResult {
  outcome: { outcome: "selected"; optionId: string } | { outcome: "cancelled" };
}

interface SessionUpdate {
  sessionUpdate: {
    agent_message_chunk?: { type: "text"; text: string };
    tool_call?: ToolCall;
    tool_call_update?: { toolCallId: string; status: "in_progress" | "completed" | "failed" };
  };
}

interface SessionUpdateNotification {
  sessionId: string;
  update: SessionUpdate;
}

interface SessionCancelNotification {
  sessionId: string;
}

type ACPMessage = ACPRequest | ACPResponse | ACPNotification | SessionUpdateNotification | SessionCancelNotification;

// Global state
const sessions = new Map<string, {
  cwd: string;
  mode: Mode;
  settings: Settings;
  profile: any;
  history: Msg[];
  stopped: boolean;
  cancelled: boolean;
  ask: Asker;
  mcpServers: Map<string, any>;
  currentToolCallId: string | null;
  currentToolCallKind: string | null;
  toolCalls: Array<{ id: string; name: string; args: any; status: "pending" | "in_progress" | "completed" | "failed"; result?: string }>;
}>();

function sendResponse(id: number | string | null, result: any): void {
  const line = JSON.stringify({ jsonrpc: "2.0", id, result });
    console.error(`[ACP] sendResponse: ${line}`);
  process.stdout.write(line + "\n");
}

function sendError(id: number | string | null, code: number, message: string, data?: any): void {
  const line = JSON.stringify({ jsonrpc: "2.0", id, error: { code, message, data } });
  process.stdout.write(line + "\n");
}

function sendNotification(method: string, params?: any): void {
  const line = JSON.stringify({ jsonrpc: "2.0", method, params });
  process.stdout.write(line + "\n");
}

function sendSessionUpdate(sessionId: string, update: SessionUpdate): void {
  const line = JSON.stringify({ jsonrpc: "2.0", method: "session/update", params: { sessionId, update } });
  process.stdout.write(line + "\n");
}

function sendSessionCancel(sessionId: string): void {
  const line = JSON.stringify({ jsonrpc: "2.0", method: "session/cancel", params: { sessionId } });
  process.stdout.write(line + "\n");
}

function sendSessionRequestPermission(sessionId: string, toolCall: ToolCall, options: PermissionOptions[]): void {
  const line = JSON.stringify({ jsonrpc: "2.0", method: "session/request_permission", params: { sessionId, toolCall, options } });
  process.stdout.write(line + "\n");
}

async function readLine(): Promise<string | null> {
  const reader = process.stdin[Symbol.asyncIterator]();
  const decoder = new TextDecoder();
  let line = "";
  try {
    while (true) {
      const { done, value } = await reader.next();
        if (done) {
          console.error(`[ACP] readLine: reader.next() returned done=true`);
          return null;
      }
        line += decoder.decode(value, { stream: true });
        const newline = line.indexOf("\n");
        if (newline !== -1) {
          const result = line.slice(0, newline);
          console.error(`[ACP] readLine: returning "${result}"`);
          return result;
        }
    }
    } catch (e) {
      console.error(`[ACP] readLine: caught error: ${e}`);
    return null;
  }
}

// Listen for stdin close event to exit the server
process.stdin.on("close", () => {
  console.error(`[ACP] stdin closed, exiting`);
  process.exit(0);
});

// Also listen for stdin error event
process.stdin.on("error", (err) => {
  console.error(`[ACP] stdin error: ${err}`);
  process.exit(1);
});

function isAbsolute(p: string): boolean {
  return p.startsWith("/") || p.match(/^[A-Za-z]:/);
}

function mapToolCallKind(name: string): Kind {
  if (name === "read_file" || name === "list_files" || name === "outline" || name === "peek_file") return "read";
  if (name === "find_files" || name === "search" || name === "find_symbol") return "search";
  if (name === "write_file" || name === "edit_file") return "edit";
  if (name === "run_command" || name === "bg_start" || name === "pty_start" || name === "job_start") return "execute";
  if (name === "web_search" || name === "web_fetch") return "fetch";
  return "other";
}

async function handleInitialize(id: number | string | null, params: any): Promise<void> {
    console.error(`[ACP] handleInitialize called with id=${id}`);
  const result = {
    protocolVersion: 1,
    agentCapabilities: {
      loadSession: false,
      promptCapabilities: {
        image: false,
        audio: false,
        embeddedContext: true,
      },
      mcpCapabilities: {
        http: false,
        sse: false,
      },
    },
    agentInfo: {
      name: "syok-code",
      title: "Syok Code",
      version: VERSION,
    },
    authMethods: [],
  };
  sendResponse(id, result);
}

async function handleAuthenticate(id: number | string | null, params: any): Promise<void> {
  sendResponse(id, {});
}

async function handleSessionNew(id: number | string | null, params: SessionParams): Promise<void> {
  if (!isAbsolute(params.cwd)) {
    sendError(id, -32602, "cwd must be an absolute path");
    return;
  }

  const sessionId = newSessionId();
  const settings: Settings = {};
  const profile = pickProfile();
  const mode = "ask" as Mode;

  // Load MCP servers from params
  const mcpServers = new Map<string, any>();
  if (params.mcpServers) {
    for (const server of params.mcpServers) {
      mcpServers.set(server.name, { command: server.command, args: server.args || [], env: server.env || {} });
    }
  }

  sessions.set(sessionId, {
    cwd: params.cwd,
    mode,
    settings,
    profile,
    history: [],
    stopped: false,
    cancelled: false,
    ask: async (_what: string, _detail: string) => false,
    mcpServers,
    toolCalls: [],
  });

  sendResponse(id, { sessionId });
}

async function handleSessionPrompt(id: number | string | null, params: PromptParams): Promise<void> {
  const session = sessions.get(params.sessionId);
  if (!session) {
    sendError(id, -32602, `Unknown session: ${params.sessionId}`);
    return;
  }

  if (session.cancelled) {
    sendResponse(id, { stopReason: "cancelled" });
    return;
  }

  // Build prompt from content blocks
  let promptText = "";
  for (const block of params.prompt) {
    if (block.type === "text") {
      promptText += block.text + "\n";
    } else if (block.type === "resource_link") {
      promptText += `[Resource link: ${block.uri}]\n`;
    } else if (block.type === "resource") {
      promptText += `[Resource: ${block.uri}]\n${block.text || ""}\n`;
    }
  }

  // Run agent
  const root = session.cwd;
  const base = "";
  const key = "";
  const model = session.profile.model;
  const ask = session.ask;
  const settings = session.settings;
  const profile = session.profile;
  const ctx = makeCtx(root, settings, profile, session.mcpServers);
  const log = (_msg: string) => {};
  const onToken = (text: string) => {
    // Send agent_message_chunk for each token chunk
    sendSessionUpdate(params.sessionId, {
      sessionUpdate: {
        agent_message_chunk: { type: "text", text },
      },
    });
  };

  // Track tool calls for session/update notifications
  const toolCallStart = (id: string, name: string) => {
    session.currentToolCallId = id;
    session.currentToolCallKind = mapToolCallKind(name);
    session.toolCalls.push({ id, name, args: {}, status: "pending", result: undefined });
    sendSessionUpdate(params.sessionId, {
      sessionUpdate: {
        tool_call: {
          toolCallId: id,
          title: name,
          kind: session.currentToolCallKind,
          status: "pending",
        },
      },
    });
  };

  const toolCallUpdate = (id: string, status: "in_progress" | "completed" | "failed", result?: string) => {
    const tc = session.toolCalls.find((t) => t.id === id);
    if (tc) {
      tc.status = status;
      if (result !== undefined) tc.result = result;
    }
    sendSessionUpdate(params.sessionId, {
      sessionUpdate: {
        tool_call_update: { toolCallId: id, status, result },
      },
    });
  };

  // Monkey-patch runAgent to call our hooks
  const originalRunAgent = runAgent;
  const wrappedRunAgent = async (opts: any) => {
    const result = await originalRunAgent({
      ...opts,
      onToken,
      onToolCall: (toolCallId: string, name: string, args: any, status: "pending" | "in_progress" | "completed" | "failed", result?: string) => {
        if (status === "pending") {
          toolCallStart(toolCallId, name);
        } else if (status === "in_progress") {
          toolCallUpdate(toolCallId, "in_progress");
        } else if (status === "completed") {
          toolCallUpdate(toolCallId, "completed", result);
        } else if (status === "failed") {
          toolCallUpdate(toolCallId, "failed", result);
        }
      },
    });
    // After the run, send a final tool_call if there was one
    if (result.routes.length > 0) {
      const lastRoute = result.routes[result.routes.length - 1];
      const tc = session.toolCalls.find((t) => t.id === lastRoute.id);
      sendSessionUpdate(params.sessionId, {
        sessionUpdate: {
          tool_call: {
            toolCallId: lastRoute.id || "unknown",
            title: lastRoute.name || "unknown",
            kind: mapToolCallKind(lastRoute.name || "unknown"),
            status: "completed",
            content: [{ type: "content", content: { type: "text", text: tc?.result || result.summary.slice(0, 2000) } }],
          },
        },
      });
    }
    return result;
  };

  const result = await wrappedRunAgent({
    root,
    task: promptText,
    base,
    key,
    model,
    mode: session.mode,
    ask,
    settings,
    profile,
    ctx,
    log,
    history: session.history,
    onToken,
  });

  session.history = result.messages;
  session.stopped = true;

  // Send final session/update with tool_call status
  const toolCall = result.routes.length > 0 ? result.routes[result.routes.length - 1] : null;
  if (toolCall) {
    const kind = mapToolCallKind(toolCall.name);
    sendSessionUpdate(params.sessionId, {
      sessionUpdate: {
        tool_call: {
          toolCallId: toolCall.id,
          title: toolCall.name,
          kind,
          status: "completed",
          content: [{ type: "content", content: { type: "text", text: result.summary.slice(0, 2000) } }],
        },
      },
    });
  }

  sendResponse(id, { stopReason: "end_turn" });
}

async function handleSessionCancel(params: SessionCancelNotification): Promise<void> {
  const session = sessions.get(params.sessionId);
  if (session) {
    session.cancelled = true;
    session.stopped = true;
  }
}

async function handleSessionRequestPermission(id: number | string | null, params: PermissionRequestParams): Promise<void> {
  const session = sessions.get(params.sessionId);
  if (!session) {
    sendError(id, -32602, `Unknown session: ${params.sessionId}`);
    return;
  }

  const toolCall = params.toolCall;
  const rel = toolCall.title === "edit_file" || toolCall.title === "write_file" ? toolCall.title : "";
  const cmd = toolCall.title === "run_command" ? toolCall.title : "";

  // Check if edit is blocked
    if (rel) {
      const editOk = await allowEdit(session.mode, session.ask, rel, "", undefined);
      if (editOk === false) {
        sendResponse(id, { outcome: { outcome: "cancelled" } });
      return;
    }
  }

    // Check if command is blocked
    if (cmd) {
      const cmdOk = await allowCommand(session.mode, session.ask, cmd, session.settings);
      if (cmdOk.ok === false) {
        sendResponse(id, { outcome: { outcome: "cancelled" } });
        return;
      }
    }

    // Ask the client
    sendSessionRequestPermission(params.sessionId, toolCall, params.options);

    // Wait for response
    const line = await readLine();
    if (!line) {
      sendError(id, -32602, "Permission request response not received");
      return;
    }

    try {
      const response: ACPResponse = JSON.parse(line);
      if (response.error) {
        sendError(id, response.error.code, response.error.message);
        return;
      }

      const outcome = response.result?.outcome;
      if (outcome?.outcome === "selected") {
        const optionId = outcome.optionId;
        if (optionId === "allow-once" || optionId === "allow-always" || optionId === "reject-once") {
          // Allow once: run the tool
          sendResponse(id, { outcome });
          return;
        }
      }

      sendError(id, -32602, "Invalid permission outcome");
    } catch (e) {
      sendError(id, -32602, `Failed to parse permission response: ${e}`);
    }
}

async function handleUnknownMethod(id: number | string | null, method: string): Promise<void> {
  sendError(id, -32601, `Method not found: ${method}`);
}

export async function runACP(): Promise<void> {
  const args = process.argv.slice(2);
  const modeArg = args.find((a) => a.startsWith("--mode="));
  const mode = modeArg ? modeArg.slice(7) as Mode : "ask";

  if (!MODES.includes(mode)) {
    console.error(`Error: Invalid mode: ${mode}`);
    process.exit(1);
  }

    console.error(`[ACP] Starting in mode: ${mode}`);

  // Read JSON-RPC messages from stdin
    let requestCount = 0;
  while (true) {
    const line = await readLine();
      if (line === null) {
        console.error(`[ACP] stdin closed, exiting`);
        break;
    }

      requestCount++;
      console.error(`[ACP] Received request #${requestCount}: ${line.slice(0, 100)}...`);

      let id: number | string | null = null;
      try {
        const message: ACPMessage = JSON.parse(line);
        id = message.id;

        if ("method" in message && "params" in message) {
          const { method, params } = message;

          switch (method) {
            case "initialize":
              await handleInitialize(id, params);
              break;
            case "authenticate":
              await handleAuthenticate(id, params);
              break;
            case "session/new":
              await handleSessionNew(id, params as SessionParams);
              break;
            case "session/prompt":
              await handleSessionPrompt(id, params as PromptParams);
              break;
            case "session/cancel":
              handleSessionCancel(message as SessionCancelNotification);
              break;
            case "session/request_permission":
              await handleSessionRequestPermission(id, params as PermissionRequestParams);
              break;
            default:
              await handleUnknownMethod(id, method);
              break;
          }
        } else if ("id" in message && "error" in message) {
          // Error response from client
          // Ignore
        }
      } catch (e) {
        // Invalid JSON: send error response
        console.error(`[ACP] Error parsing JSON: ${e}`);
        if (id !== null) {
          sendError(id, -32602, `Invalid JSON: ${e}`);
        }
      }
  }
}
  
