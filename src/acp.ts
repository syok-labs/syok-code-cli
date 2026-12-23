import { VERSION } from "./version.ts";
import { runAgent, makeCtx, type Msg } from "./agent.ts";
import { pickProfile } from "./profiles.ts";
import { MODES, type Mode, allowEdit, allowCommand, type Settings, type Asker } from "./perm.ts";
import { newSessionId } from "./session.ts";
import type { Kind } from "./tasks.ts";

// ACP (Agent Client Protocol) server on stdio.
// Transport: newline-delimited JSON-RPC 2.0 on stdin/stdout, UTF-8, one message per line, no embedded newlines.
// STDOUT carries ONLY protocol messages: nothing else may ever be printed there (no banners, no console.log from other code;
// route every log to stderr, and make sure the existing output code used by the normal chat cannot write to stdout in this mode).
// Camel-case keys, snake_case discriminator values, absolute file paths.

// The client's capabilities (fs, terminal) are ignored in this first version: Syok Code reads and writes files itself.
// This first version is read-only in practice: a session starts in "ask" mode and no permission question is sent to the editor yet,
// so an edit or a command that needs a yes is refused. Reads, searches and answers work.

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
  abort?: AbortController;
  ask: Asker;
  mcpServers: Map<string, any>;
  streamed?: boolean;
  currentToolCallId: string | null;
  currentToolCallKind: string | null;
  toolCalls: Array<{ id: string; name: string; args: any; status: "pending" | "in_progress" | "completed" | "failed"; result?: string }>;
}>();

// Questions the agent asked the editor (session/request_permission, only for permission rules that say "ask"), waiting for the answer.
const pendingPerms = new Map<string, { sessionId: string; done: (ok: boolean) => void }>();
let permSeq = 0;
/** Asks the editor. Resolves true only when the editor answers "allow once"; any other answer, an error, a cancel or the end of the connection is a no. */
function askEditor(sessionId: string, what: string, detail: string): Promise<boolean> {
  const rid = "perm-" + ++permSeq;
  return new Promise<boolean>((done) => {
    pendingPerms.set(rid, { sessionId, done });
    const toolCall = { toolCallId: rid, title: what, kind: "execute", status: "pending", content: [{ type: "content", content: { type: "text", text: detail.slice(0, 800) } }] };
    process.stdout.write(JSON.stringify({ jsonrpc: "2.0", id: rid, method: "session/request_permission", params: { sessionId, toolCall, options: [{ optionId: "allow-once", name: "Allow once", kind: "allow_once" }, { optionId: "reject-once", name: "Reject", kind: "reject_once" }] } }) + "\n");
  });
}
function answerPerm(message: any): boolean {
  const e = pendingPerms.get(String(message?.id)); if (!e) return false;
  pendingPerms.delete(String(message.id));
  const o = message.result?.outcome; e.done(!message.error && o?.outcome === "selected" && o.optionId === "allow-once");
  return true;
}
function dropPerms(sessionId?: string): void { for (const [k, e] of [...pendingPerms]) if (!sessionId || e.sessionId === sessionId) { pendingPerms.delete(k); e.done(false); } }

function sendResponse(id: number | string | null, result: any): void {
  const line = JSON.stringify({ jsonrpc: "2.0", id, result });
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

// The Agent Client Protocol wants one flat update: { sessionUpdate: "<kind>", ...fields }. The callers below build it nested
// ({ sessionUpdate: { tool_call: {...} } }); this is the one place that turns it into the wire shape.
function sendSessionUpdate(sessionId: string, update: SessionUpdate): void {
  const u: any = update.sessionUpdate; let flat: any;
  if (u.agent_message_chunk) flat = { sessionUpdate: "agent_message_chunk", content: { type: "text", text: u.agent_message_chunk.text } };
  else if (u.tool_call) flat = { sessionUpdate: "tool_call", ...u.tool_call };
  else if (u.tool_call_update) { const { result, ...rest } = u.tool_call_update; flat = { sessionUpdate: "tool_call_update", ...rest, ...(result ? { content: [{ type: "content", content: { type: "text", text: String(result).slice(0, 2000) } }] } : {}) }; }
  else return;
  const line = JSON.stringify({ jsonrpc: "2.0", method: "session/update", params: { sessionId, update: flat } });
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

// One reader and one buffer for the whole run: several lines can arrive in one chunk, and none may be lost.
let stdinIter: AsyncIterator<any> | null = null;
let stdinBuf = "";
const stdinDecoder = new TextDecoder();
async function readLine(): Promise<string | null> {
  stdinIter ??= process.stdin[Symbol.asyncIterator]();
  while (true) {
    const nl = stdinBuf.indexOf("\n");
    if (nl !== -1) { const line = stdinBuf.slice(0, nl).replace(/\r$/, ""); stdinBuf = stdinBuf.slice(nl + 1); if (line.trim() === "") continue; return line; }
    let r: IteratorResult<any>;
    try { r = await stdinIter.next(); } catch { return null; }
    if (r.done) { const rest = stdinBuf.trim(); stdinBuf = ""; return rest || null; }
    stdinBuf += typeof r.value === "string" ? r.value : stdinDecoder.decode(r.value, { stream: true });
  }
}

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
  // Permission rules: deny and ask always count. Allow rules are left out here: this agent asks the editor about edits and commands, and a rule must not widen that.
  { const { loadRules } = await import("./rules.ts"); const { trustState } = await import("./trust.ts"); const lr = loadRules({ root: params.cwd, trustProject: trustState({ root: params.cwd }).state === "trusted" }); settings.rules = { deny: lr.rules.deny, ask: lr.rules.ask, allow: [] }; }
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
    // A permission rule that says "ask" asks the editor; every other question stays a no (this agent never edits or runs a command unasked).
    ask: async (what: string, detail: string) => /\(asked by the permission rule /.test(what) ? askEditor(sessionId, what, detail) : false,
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
    session.cancelled = false; session.stopped = false;
    sendResponse(id, { stopReason: "cancelled" });
    return;
  }
  const abort = new AbortController();
  session.abort = abort;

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
  const cfg = (await import("./setup.ts")).readConfig();
  const base = process.env.SYOK_BASE_URL || String(cfg.base || "");
  const key = String(process.env.SYOK_API_KEY || cfg.key || "").trim();
  const model = session.profile.model;
  const ask = session.ask;
  const settings = session.settings;
  const profile = session.profile;
  const ctx = makeCtx(root, session.mode, ask, settings, profile);
  const log = (_msg: string) => {};
  const onToken = (text: string) => {
    // Send agent_message_chunk for each token chunk
    session.streamed = true;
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

  session.streamed = false;
  const onToolCall = (toolCallId: string, name: string, _args: any, status: "pending" | "in_progress" | "completed" | "failed", result?: string) => {
    if (status === "pending" || !session.toolCalls.some((t) => t.id === toolCallId)) toolCallStart(toolCallId, name);
    if (status !== "pending") toolCallUpdate(toolCallId, status, result);
  };

  let result: Awaited<ReturnType<typeof runAgent>>;
  try {
  result = await runAgent({
    signal: abort.signal,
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
    onToolCall,
  });
  } catch (e) {
    if (session.abort === abort) session.abort = undefined;
    if (abort.signal.aborted || session.cancelled) { session.cancelled = false; session.stopped = false; sendResponse(id, { stopReason: "cancelled" }); return; }
    throw e;
  }
  if (session.abort === abort) session.abort = undefined;
  if (abort.signal.aborted || session.cancelled) { session.cancelled = false; session.stopped = false; sendResponse(id, { stopReason: "cancelled" }); return; }

  session.history = result.messages;
  // The run ends with the AI's own words; if it streamed none (a reply that came in one piece), send them now.
  if (!session.streamed && result.summary) sendSessionUpdate(params.sessionId, { sessionUpdate: { agent_message_chunk: { type: "text", text: result.summary } } });

  sendResponse(id, { stopReason: "end_turn" });
}

async function handleSessionCancel(params: SessionCancelNotification): Promise<void> {
  const session = sessions.get(params.sessionId);
  if (session) {
    session.cancelled = true;
    session.stopped = true;
    dropPerms(params.sessionId);
    session.abort?.abort();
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

  // stdout is protocol-only: any console.log/info/debug from code the agent reaches (spec, workflow, ...) goes to stderr instead.
  const toErr = (...a: any[]) => { console.error(...a); };
  console.log = toErr; console.info = toErr; console.debug = toErr;

  // Read JSON-RPC messages from stdin. A prompt runs in the background so a cancel (or any other request) is read while it runs.
  const running = new Set<Promise<void>>();
  while (true) {
    const line = await readLine();
    if (line === null) break;

    try {
      const message: ACPMessage = JSON.parse(line);

      if ("method" in message && "params" in message) {
        const { method, params, id } = message;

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
            {
              const pid = id ?? null;
              const pr: Promise<void> = handleSessionPrompt(pid, params as PromptParams)
                .catch((e) => { sendError(pid, -32603, `Prompt failed: ${e?.message || e}`); })
                .finally(() => { running.delete(pr); });
              running.add(pr);
            }
            break;
          case "session/cancel":
            await handleSessionCancel(params as SessionCancelNotification);
            break;
          case "session/request_permission":
            await handleSessionRequestPermission(id, params as PermissionRequestParams);
            break;
          default:
            await handleUnknownMethod(id, method);
            break;
        }
      } else if ("id" in message && answerPerm(message)) {
        // the editor's answer to a permission question: handled
      } else if ("id" in message && "error" in message) {
        // Error response from client
        // Ignore
      }
    } catch (e) {
      // Not JSON (or a handler failed): answer with an error, never crash the server.
      let id: number | string | null = null;
      try { const m = JSON.parse(line); if (m && (typeof m.id === "number" || typeof m.id === "string")) id = m.id; } catch {}
      if (id !== null) sendError(id, -32602, `Invalid request: ${e}`); else sendError(null, -32700, "Parse error");
    }
  }
  dropPerms(); // the editor is gone: every open question is a no
  await Promise.allSettled([...running]); // stdin closed: let a prompt in flight answer before the process ends
}
  
