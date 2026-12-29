import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { commandCount, commandOriginals, forgetCommands, putBack } from "./snapshot.ts";
import type { Ctx } from "./tools.ts";

/** A checkpoint is the state of every file Syok has touched, taken at the start of one of your messages. */
export interface Checkpoint { n: number; label: string; at: string; files: Map<string, string | null>; msgLen: number; /** How many file changes by commands there were by then (snapshot.ts). */ cmds?: number }
const now = (c: Ctx, rel: string) => { try { return readFileSync(resolve(c.root, rel), "utf8"); } catch { return null; } };
export function takeCheckpoint(c: Ctx, list: Checkpoint[], label: string, msgLen: number): Checkpoint {
  const files = new Map<string, string | null>();
  for (const rel of new Set([...c.snapshots.keys(), ...c.touched])) files.set(rel, now(c, rel));
  const n = (list.length ? list[list.length - 1].n : 0) + 1;
  const cp: Checkpoint = { n, label: label.replace(/\s+/g, " ").trim().slice(0, 60) || "(no label)", at: new Date().toISOString(), files, msgLen, cmds: commandCount(c) };
  list.push(cp); return cp;
}
export function describeCheckpoints(list: Checkpoint[]): string {
  if (!list.length) return "No checkpoints yet. One is saved automatically before each of your messages (or use /checkpoint name).";
  return list.map((c) => "  " + c.n + ". " + c.label + "   (" + c.at.slice(11, 19) + ", " + c.files.size + " files tracked)").join("\n");
}
/** Put every file back the way it was at checkpoint n and forget that checkpoint and the later ones. Returns the files that changed and how long the chat was then. */
export function rewindTo(c: Ctx, list: Checkpoint[], n: number): { restored: string[]; msgLen: number } | null {
  const idx = list.findIndex((x) => x.n === n); if (idx < 0) return null;
  const cp = list[idx]; const want = new Map<string, any>();
  for (const [rel, orig] of c.snapshots) want.set(rel, { text: cp.files.has(rel) ? cp.files.get(rel)! : orig });
  // What commands changed since then. A file the edit tools changed first is already right; one a command changed first goes back to before that command.
  for (const x of commandOriginals(c, cp.cmds || 0)) if (!x.edited) { if (!cp.files.has(x.rel)) want.set(x.rel, { was: x.before }); c.snapshots.delete(x.rel); }
  const restored = putBack(c, want); forgetCommands(c, cp.cmds || 0);
  list.length = idx;
  return { restored, msgLen: cp.msgLen };
}
