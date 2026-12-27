// A simple multi-session view for a plain terminal: "syok sessions", "syok tabs" and "/sessions" in a chat.
// No screen-drawing library: it prints a numbered list and reads short commands (a number to switch, new, close N, quit).
// Built on src/session.ts (saved chats in <project>/.syok/sessions). A chat that is open right now has a small marker
// file "<id>.run" beside its saved chat holding the process number; the marker counts only while that process is alive.
import { existsSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { spawnSync } from "node:child_process";
import { selfArgs } from "./jobs.ts";
import { listSessions, loadSession, newSessionId, type Session } from "./session.ts";

const dirOf = (root: string) => join(root, ".syok", "sessions");
const runFile = (root: string, id: string) => join(dirOf(root), id + ".run");
const SAFE_ID = /^[0-9]{14}-[a-z0-9]{1,8}$/;
export const alive = (pid: number): boolean => { if (!Number.isInteger(pid) || pid <= 0) return false; try { process.kill(pid, 0); return true; } catch (e: any) { return e?.code === "EPERM"; } };

export function markRunning(root: string, id: string, pid = process.pid) { if (!SAFE_ID.test(id)) return; try { mkdirSync(dirOf(root), { recursive: true }); writeFileSync(runFile(root, id), JSON.stringify({ pid, at: new Date().toISOString() })); } catch {} }
export function clearRunning(root: string, id: string, pid = process.pid) { try { const j = JSON.parse(readFileSync(runFile(root, id), "utf8")); if (j.pid === pid) rmSync(runFile(root, id), { force: true }); } catch {} }
/** When a process started (ms since 1970), or 0 when this computer cannot tell (then the process is trusted as the owner). */
export function startedAtMs(pid: number): number {
  try {
    if (process.platform === "linux") {
      const st = readFileSync(`/proc/${pid}/stat`, "utf8"); const f = st.slice(st.lastIndexOf(")") + 2).split(" "); const ticks = Number(f[19]);
      const bt = /^btime (\d+)/m.exec(readFileSync("/proc/stat", "utf8")); if (!bt || !Number.isFinite(ticks)) return 0;
      return (Number(bt[1]) + ticks / 100) * 1000; // 100 ticks a second on every Linux Syok Code runs on
    }
    if (process.platform !== "win32") { const r = spawnSync("ps", ["-o", "lstart=", "-p", String(pid)], { encoding: "utf8", timeout: 2000 }); const t = Date.parse((r.stdout || "").trim()); return Number.isFinite(t) ? t : 0; }
  } catch {}
  return 0;
}
/** The process number of a chat that is open right now, or 0. A marker whose process is gone, or whose process number now belongs to
 *  a program that started after the marker was written (the number was reused after a crash or SIGKILL), is stale: it is removed. */
export function runningPid(root: string, id: string): number {
  let j: any; try { j = JSON.parse(readFileSync(runFile(root, id), "utf8")); } catch { return 0; }
  let ok = alive(j.pid);
  if (ok) { const at = Date.parse(String(j.at || "")), started = startedAtMs(j.pid); if (Number.isFinite(at) && started && started > at + 5000) ok = false; }
  if (!ok) { try { rmSync(runFile(root, id), { force: true }); } catch {} return 0; }
  return j.pid;
}

export interface Row { n: number; id: string; title: string; updated: string; count: number; model: string; pid: number; mine: boolean }
/** Every saved chat (newest first) and every chat that is open but not saved yet, with who has it open. */
export function rowsOf(root: string, ownId = "", ownPid = process.pid): Row[] {
  const rows: Row[] = listSessions(root).map((s, i) => { const pid = runningPid(root, s.id); return { n: i + 1, id: s.id, title: s.title, updated: s.updated, count: s.count, model: s.model, pid, mine: !!pid && pid === ownPid && s.id === ownId }; });
  let k = rows.length;
  try { for (const f of readdirSync(dirOf(root))) { const m = /^(.+)\.run$/.exec(f); if (!m || rows.some((r) => r.id === m[1]) || !SAFE_ID.test(m[1])) continue; const pid = runningPid(root, m[1]); if (pid) rows.push({ n: ++k, id: m[1], title: "(not saved yet)", updated: "", count: 0, model: "", pid, mine: pid === ownPid && m[1] === ownId }); } } catch {}
  return rows;
}
export function renderRows(rows: Row[]): string {
  if (!rows.length) return "No saved chats yet. Every chat is saved automatically in .syok/sessions.";
  return rows.map((r) => `${r.mine ? "*" : " "} ${String(r.n).padStart(2)}. ${r.pid ? (r.mine ? "[this chat]  " : `[running pid ${r.pid}]  `) : ""}${r.title}   (${r.updated.slice(0, 16).replace("T", " ") || "now"}, ${r.count} messages, id ${r.id})`).join("\n");
}
export function describeAll(root: string, ownId = "", ownPid = process.pid): string { return renderRows(rowsOf(root, ownId, ownPid)); }

/** Deletes a saved chat. Refused while another process has it open. */
export function closeSession(root: string, n: number, ownId = "", ownPid = process.pid): { ok: boolean; message: string } {
  const r = rowsOf(root, ownId, ownPid).find((x) => x.n === n); if (!r) return { ok: false, message: `There is no chat number ${n}.` };
  if (r.pid && !r.mine) return { ok: false, message: `Chat ${n} is open in another terminal (pid ${r.pid}). Close it there first.` };
  if (r.mine) return { ok: false, message: "That is the chat you are in. Leave it first (/exit), or switch to another." };
  if (!SAFE_ID.test(r.id)) return { ok: false, message: "That chat's name is not one Syok made, so it is left alone." };
  rmSync(join(dirOf(root), r.id + ".json"), { force: true }); rmSync(runFile(root, r.id), { force: true });
  return { ok: true, message: `Closed and removed chat ${n}: ${r.title}` };
}

/** "/sessions" inside a chat. switchTo: continue that chat; fresh: start a new empty one. */
export function chatSessionsCommand(root: string, words: string[], ownId: string, ownPid = process.pid): { text: string; switchTo?: Session; fresh?: boolean } {
  const [verb, arg] = words;
  if (!verb || verb === "list") return { text: describeAll(root, ownId, ownPid) + "\n\nSwitch: /sessions 2     New chat: /sessions new     Remove one: /sessions close 3" };
  if (verb === "new") return { text: "Started a new chat.", fresh: true };
  if (verb === "close") { const n = Number(arg); return { text: Number.isInteger(n) && n > 0 ? closeSession(root, n, ownId, ownPid).message : "Say which: /sessions close 3" }; }
  const n = Number(verb === "switch" ? arg : verb);
  if (!Number.isInteger(n) || n < 1) return { text: "Use: /sessions   |   /sessions 2   |   /sessions new   |   /sessions close 3" };
  const r = rowsOf(root, ownId, ownPid).find((x) => x.n === n); if (!r) return { text: `There is no chat number ${n}.` };
  if (r.mine) return { text: "You are already in that chat." };
  if (r.pid) return { text: `Chat ${n} is open in another terminal (pid ${r.pid}). Switch to it there.` };
  const s = loadSession(root, r.id); return s ? { text: "Continuing: " + s.title, switchTo: s } : { text: "That chat could not be read." };
}

export interface TabsIO { readLine: (prompt: string) => Promise<string | null>; print: (s: string) => void; /** Opens a chat in this terminal and returns when it ends. */ openChat: (id: string | null) => Promise<void> }
/** "syok tabs": a list you can act on. A number opens that chat, "new" starts one, "close N" removes one, "q" leaves. */
export async function tabsLoop(root: string, io: TabsIO): Promise<void> {
  for (;;) {
    io.print("\nSyok chats in " + root + "\n" + describeAll(root) + "\n\nType a number to open it, new, close N, r (refresh), or q.");
    const line = await io.readLine("tabs> "); if (line === null) return;
    const [verb, arg] = line.trim().split(/\s+/); const v = (verb || "").toLowerCase();
    if (!v || v === "r" || v === "list") continue;
    if (v === "q" || v === "quit" || v === "exit") return;
    if (v === "new" || v === "n") { await io.openChat(null); continue; }
    if (v === "close" || v === "c") { const n = Number(arg); io.print(Number.isInteger(n) && n > 0 ? closeSession(root, n).message : "Say which: close 3"); continue; }
    const n = Number(v === "open" || v === "switch" ? arg : v);
    if (!Number.isInteger(n) || n < 1) { io.print("Not understood. Use a number, new, close N, r or q."); continue; }
    const r = rowsOf(root).find((x) => x.n === n); if (!r) { io.print(`There is no chat number ${n}.`); continue; }
    if (r.pid) { io.print(`Chat ${n} is open in another terminal (pid ${r.pid}).`); continue; }
    await io.openChat(r.id);
  }
}
void existsSync; void newSessionId;

/** "syok tabs" on a real terminal (or piped lines). A chosen chat opens as a normal "syok --resume <id>" in this terminal; leaving it returns here. */
export async function tabsCommand(root: string, self: { exec: string; script: string }, spawnChat?: (args: string[]) => void): Promise<void> {
  const { createInterface } = await import("node:readline"); const { spawnSync } = await import("node:child_process");
  const rl = createInterface({ input: process.stdin, terminal: false }); const queue: string[] = []; let ended = false; let wake: (() => void) | null = null;
  rl.on("line", (l) => { queue.push(l); wake?.(); }); rl.on("close", () => { ended = true; wake?.(); });
  const readLine = async (p: string) => { if (process.stdin.isTTY || !queue.length) process.stdout.write(p); while (!queue.length && !ended) await new Promise<void>((ok) => { wake = ok; }); wake = null; return queue.length ? queue.shift()! : null; };
  const run = spawnChat || ((args: string[]) => { rl.pause(); spawnSync(self.exec, [...selfArgs(self.script), ...args], { stdio: "inherit" }); rl.resume(); });
  await tabsLoop(root, { readLine, print: (s) => console.log(s), openChat: async (id) => { run([...(id ? ["--resume", id] : []), "--cwd", root]); } });
  rl.close();
}
