import { mkdirSync, readFileSync, writeFileSync, readdirSync, existsSync, openSync, writeSync, fsyncSync, closeSync, renameSync, rmSync } from "node:fs";
import { join } from "node:path";
import type { Msg } from "./agent.ts";
import { loadTodos, type TodoItem } from "./todo.ts";
import { SECRET_LIKE } from "./perm.ts";

/** A saved chat, so work can continue tomorrow (syok --continue, /resume). Stored in <project>/.syok/sessions. */
export interface Session { id: string; model: string; mode: string; updated: string; title: string; messages: Msg[]; /** The AI's todo list for this chat, if it kept one. */ todos?: TodoItem[]; /** Set while a task is running, so it is still there after a crash: what the task had done so far. */ open?: OpenRun }
/** What a task that has not finished had done when the chat was saved: files changed, commands run. */
export interface OpenRun { files: string[]; commands: string[] }
const dirOf = (root: string) => join(root, ".syok", "sessions");
export function newSessionId(): string { return new Date().toISOString().replace(/\D/g, "").slice(0, 14) + "-" + Math.random().toString(36).slice(2, 6); }
export function titleOf(messages: Msg[]): string {
  const u = messages.find((m) => m.role === "user");
  const t = typeof u?.content === "string" ? u.content : Array.isArray(u?.content) ? String(u.content.find((p: any) => p.type === "text")?.text || "") : "";
  return t.replace(/^Task:\s*/, "").replace(/\s+/g, " ").replace(/\s*The project is in the current folder\.?$/, "").trim().slice(0, 70) || "(empty)";
}
const KEY = "(?<![A-Za-z0-9])" + SECRET_LIKE.source;
const hideKeys = (v: any): any => {
  if (typeof v === "string") {
    if (v.startsWith("data:")) return v; // a picture
    let t = v.replace(/-----BEGIN [A-Z ]*PRIVATE KEY-----[\s\S]*?-----END [A-Z ]*PRIVATE KEY-----/g, "[hidden]").replace(new RegExp(KEY, "g"), "[hidden]");
    const own = (process.env.SYOK_API_KEY || "").trim(); if (own.length >= 16) t = t.split(own).join("[hidden]");
    return t;
  }
  return Array.isArray(v) ? v.map(hideKeys) : v && typeof v === "object" ? Object.fromEntries(Object.entries(v).map(([k, x]) => [k, hideKeys(x)])) : v;
};
/** Write a file so that it is always whole: a new file beside it, forced to the disk, then put in its place. A crash, a full disk or a
 *  power cut in the middle leaves the old file as it was. Only you can read it. */
export function writeWhole(file: string, text: string): void {
  const tmp = `${file}.${process.pid}.tmp`;
  try {
    const fd = openSync(tmp, "w", 0o600); try { writeSync(fd, text); fsyncSync(fd); } finally { closeSync(fd); }
    for (let i = 0; ; i++) { try { renameSync(tmp, file); return; } catch (e: any) { if (i >= 4 || !["EPERM", "EACCES", "EBUSY"].includes(e?.code)) throw e; Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 20 * (i + 1)); } } // Windows: another program may be reading it just now
  } catch (e) { try { rmSync(tmp, { force: true }); } catch {} throw e; }
}
/** Save a chat. Called after every step of a task (with `open`), so a crash loses at most the step it happened in. Anything that looks like
 *  a key is left out of the file. */
export function saveSession(root: string, s: { id: string; model: string; mode: string; messages: Msg[]; title?: string; todos?: TodoItem[]; open?: OpenRun }): Session {
  const full: Session = { ...s, title: s.title || titleOf(s.messages), updated: new Date().toISOString() };
  if (!full.todos?.length) delete full.todos;
  if (!full.open) delete full.open;
  mkdirSync(dirOf(root), { recursive: true });
  writeWhole(join(dirOf(root), s.id + ".json"), JSON.stringify(hideKeys(full)));
  return full;
}
const CUT_CALL = "[No result: the program stopped before this call's result was saved. It may have run, partly or fully. Look at the current state of the files before you do it again.]";
/** Make a chat that was cut off in the middle fit to be sent again: every tool call gets an answer (AI services refuse a chat with an open
 *  call), an answer without its call is dropped, and an unanswered request is closed. A whole chat comes back unchanged. */
export function healMessages(messages: Msg[]): Msg[] {
  const out: Msg[] = [];
  for (let i = 0; i < messages.length; ) {
    const m = messages[i++];
    if (m.role === "tool") continue; // its call is gone
    out.push(m);
    if (m.role !== "assistant" || !m.tool_calls?.length) continue;
    const want = new Set(m.tool_calls.map((t: any) => t.id)), notes: Msg[] = [];
    for (; i < messages.length && (messages[i].role === "tool" || messages[i].role === "system"); i++) { const x = messages[i]; if (x.role === "system") notes.push(x); else if (want.delete(x.tool_call_id)) out.push(x); }
    for (const t of m.tool_calls) if (want.has(t.id)) out.push({ role: "tool", tool_call_id: t.id, name: t.function?.name, content: CUT_CALL });
    out.push(...notes);
  }
  if (out.at(-1)?.role === "user") out.push({ role: "assistant", content: "(I was cut off here before I could answer.)" });
  return out;
}
/** Files an unanswered edit call at the end of a chat was about to write. */
function halfDone(messages: Msg[]): string[] {
  const at = messages.findLastIndex((m) => m.role === "assistant" && !!m.tool_calls?.length); if (at < 0) return [];
  const answered = new Set(messages.slice(at + 1).map((m) => m.tool_call_id)); const out: string[] = [];
  for (const t of messages[at].tool_calls!) if (!answered.has(t.id) && ["edit_file", "write_file"].includes(t.function?.name)) { try { const p = JSON.parse(t.function.arguments).path; if (p) out.push(String(p)); } catch {} }
  return out;
}
const list = (a: string[], n: number) => a.slice(0, n).join(", ") + (a.length > n ? ` and ${a.length - n} more` : "");
/** What a task that stopped in the middle had done, for people: one line each. */
export function describeOpen(o: OpenRun, messages: Msg[] = []): string {
  const maybe = halfDone(messages).filter((f) => !o.files.includes(f));
  return [`  files changed: ${o.files.length ? list(o.files, 30) : "none"}`, ...(maybe.length ? [`  being written when it stopped (look at it): ${list(maybe, 10)}`] : []),
    ...(o.commands.length ? [`  commands run (${o.commands.length}; they may have changed other files): ${list(o.commands.slice(-5), 5)}`] : [])].join("\n");
}
/** The request sent when a cut-off task is carried on. */
export const CARRY_ON = "Your last run was cut off before it finished (the program or the AI service stopped). Carry on with the same request from where you stopped. First look at the current state of the files you were changing, then do what is left. Do not start over.";
export function listSessions(root: string): Array<Omit<Session, "messages"> & { count: number }> {
  const d = dirOf(root); if (!existsSync(d)) return [];
  const out: any[] = [];
  for (const f of readdirSync(d)) {
    if (!f.endsWith(".json")) continue;
    try { const j = JSON.parse(readFileSync(join(d, f), "utf8")); out.push({ id: j.id, model: j.model, mode: j.mode, updated: j.updated, title: j.title, count: (j.messages || []).length }); } catch {}
  }
  return out.sort((a, b) => (a.updated < b.updated ? 1 : -1));
}
/** ref: nothing or "last" = newest; a small number = position in the list (1 = newest); otherwise an id or the start of one. */
export function loadSession(root: string, ref?: string): Session | null {
  const all = listSessions(root); if (!all.length) return null;
  let hit;
  if (!ref || ref === "last") hit = all[0];
  else if (/^\d{1,3}$/.test(ref)) hit = all[+ref - 1];
  else hit = all.find((s) => s.id === ref) || all.find((s) => s.id.startsWith(ref));
  if (!hit) return null;
  try { const s = JSON.parse(readFileSync(join(dirOf(root), hit.id + ".json"), "utf8")); s.todos = loadTodos(s.todos); if (!s.todos) delete s.todos;
    const o = s.open; if (o && Array.isArray(o.files) && Array.isArray(o.commands)) s.open = { files: o.files.map(String), commands: o.commands.map(String) }; else delete s.open;
    return s; } catch { return null; }
}
export function describeSessions(root: string): string {
  const all = listSessions(root);
  if (!all.length) return "No saved chats yet. Every chat is saved automatically in .syok/sessions.";
  return all.slice(0, 20).map((s, i) => "  " + (i + 1) + ". " + s.title + "   (" + s.updated.slice(0, 16).replace("T", " ") + ", " + s.count + " messages, id " + s.id + ")").join("\n");
}
