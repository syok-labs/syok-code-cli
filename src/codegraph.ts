// CodeGraph for Syok Code (Syok Bot plan v5, Phase 20a: C1, P13, P14, P16, P17). CodeGraph (npm @colbymchenry/codegraph,
// MIT) keeps a local code index (SQLite in <project>/.codegraph) that the AI reads over MCP. Optional, offered by "syok setup",
// installed only after a yes, removable with "syok codegraph remove".
//  - Telemetry off: the install switches it off ("codegraph telemetry off") and the tool server runs with --no-telemetry,
//    CODEGRAPH_TELEMETRY=0 and DO_NOT_TRACK=1.
//  - No network while it serves (Linux): started inside its own empty network (unshare -rn), so any host fails. The allowed
//    hosts are: none while serving; registry.npmjs.org for the install only. Where that cannot be done, setup says so first.
//  - Never a stale index: Syok Code stamps each index with the CodeGraph version that built it and rebuilds it when the version
//    changes; if it cannot rebuild, CodeGraph is off for that session and the screen says why.
//  - Local disk only: a project on a network folder (NFS, SMB, SSHFS...) is refused with the reason (SQLite locks break there).
//  - Every change to the setup ends with "Restart needed" (tools load when Syok Code starts).
import { existsSync, mkdirSync, readFileSync, writeFileSync, renameSync } from "node:fs";
import { join, resolve } from "node:path";
import { spawnSync } from "node:child_process";
import type { Config, SetupIO } from "./setup.ts";
import type { McpCfg } from "./mcp.ts";

export const PACKAGE = "@colbymchenry/codegraph";
export const SERVER = "codegraph";
export const ALLOWED_HOSTS = { serve: [] as string[], install: ["registry.npmjs.org"] };
export const RESTART_NEEDED = "Restart needed: close Syok Code (and the editor add-on) and start it again to use this change.";
export type Entry = McpCfg;
export type Runner = (exe: string, args: string[], o?: { cwd?: string }) => { code: number; out: string };
export interface CgDeps { run: Runner; home: string; platform: string; mounts?: () => string; canUnshare?: () => boolean }

export const realRunner: Runner = (exe, args, o = {}) => {
  const r = spawnSync(exe, args, { cwd: o.cwd, encoding: "utf8", timeout: 600_000, shell: process.platform === "win32" });
  return { code: r.status ?? 1, out: String(r.stdout || "") + String(r.stderr || "") };
};
export const unshareWorks = (): boolean => { try { return spawnSync("unshare", ["-rn", "true"], { timeout: 5000 }).status === 0; } catch { return false; } };
export const readMounts = (platform = process.platform): string => {
  try { if (platform === "linux") return readFileSync("/proc/mounts", "utf8"); if (platform === "darwin") return String(spawnSync("mount", [], { encoding: "utf8" }).stdout || ""); } catch {}
  return "";
};
export function realDeps(home: string, platform = process.platform): CgDeps { return { run: realRunner, home, platform, mounts: () => readMounts(platform), canUnshare: unshareWorks }; }

/** The tool server entry Syok Code writes. On Linux with unshare it starts with no network at all. */
export function entry(platform: string, noNetwork: boolean): Entry {
  const env = { CODEGRAPH_TELEMETRY: "0", DO_NOT_TRACK: "1", SYOK_CODEGRAPH: "1" };
  const cg = ["serve", "--mcp", "--no-telemetry"];
  if (platform === "linux" && noNetwork) return { command: "unshare", args: ["-rn", "codegraph", ...cg], env };
  return { command: "codegraph", args: cg, env };
}
export const isOurs = (e: unknown): boolean => !!e && typeof e === "object" && (e as Entry).env?.SYOK_CODEGRAPH === "1";
export function addEntry(cfg: Config, platform: string, noNetwork: boolean): Config {
  return { ...cfg, mcpServers: { ...(cfg.mcpServers ?? {}), [SERVER]: entry(platform, noNetwork) } };
}

/* ---------- which projects Syok Code indexed (so remove can clean them) ---------- */
const listFile = (home: string) => join(home, ".syok", "codegraph.json");
export function indexedProjects(home: string): string[] {
  try { const j = JSON.parse(readFileSync(listFile(home), "utf8")); return Array.isArray(j.projects) ? j.projects.filter((x: unknown) => typeof x === "string") : []; } catch { return []; }
}
function saveProjects(home: string, ps: string[]) {
  mkdirSync(join(home, ".syok"), { recursive: true });
  const tmp = listFile(home) + `.${process.pid}.tmp`; writeFileSync(tmp, JSON.stringify({ projects: [...new Set(ps)] }, null, 2) + "\n"); renameSync(tmp, listFile(home));
}

/* ---------- P16: local disk only ---------- */
const NET_FS = /^(nfs|nfs4|cifs|smb|smbfs|smb3|afpfs|webdav|davfs|fuse\.sshfs|sshfs|9p|afs|glusterfs|fuse\.glusterfs|ceph|fuse\.ceph|fuse\.rclone|lustre|gpfs|ncpfs|fuse\.s3fs)$/i;
/** "" when the folder is on a local disk; otherwise the reason in words. */
export function networkReason(path: string, platform: string, mountsText: string): string {
  const why = (fs: string) => `This project is on a network folder (${fs}). CodeGraph keeps its index database next to the project, and a database on a network folder can lock or break. Move the project to a local disk to use CodeGraph.`;
  if (platform === "win32") { if (/^(\\\\|\/\/)/.test(path)) return why("a \\\\server\\share address"); return ""; }
  const p = resolve(path);
  let best = "", fs = "";
  for (const line of mountsText.split("\n")) {
    let mnt = "", type = "";
    const lm = platform === "darwin" ? /^.+ on (.+) \(([^,)]+)/.exec(line) : /^\S+\s+(\S+)\s+(\S+)/.exec(line);
    if (!lm) continue; mnt = lm[1].replace(/\\040/g, " "); type = lm[2];
    if ((p === mnt || p.startsWith(mnt.endsWith("/") ? mnt : mnt + "/")) && mnt.length >= best.length) { best = mnt; fs = type; }
  }
  return fs && NET_FS.test(fs) ? why(fs) : "";
}
export const indexDir = (root: string) => join(root, ".codegraph");

/* ---------- P13: never a stale index ---------- */
const stampFile = (root: string) => join(indexDir(root), "syok-stamp.json");
function version(d: CgDeps): string { const r = d.run("codegraph", ["--version"]); return r.code === 0 ? r.out.trim().split(/\s+/).pop() || "" : ""; }
export interface Prep { ok: boolean; rebuilt: boolean; message: string }
export function prepareIndex(root: string, d: CgDeps): Prep {
  const net = networkReason(root, d.platform, d.mounts ? d.mounts() : "");
  if (net) return { ok: false, rebuilt: false, message: `CodeGraph is off for this session. ${net}` };
  const v = version(d);
  if (!v) return { ok: false, rebuilt: false, message: "CodeGraph is off for this session: the codegraph program did not answer. Run syok codegraph add to install it again." };
  let built = "";
  try { built = String(JSON.parse(readFileSync(stampFile(root), "utf8")).version || ""); } catch {}
  if (built === v) return { ok: true, rebuilt: false, message: "" };
  const r = existsSync(indexDir(root)) ? d.run("codegraph", ["index", root], { cwd: root }) : d.run("codegraph", ["init", root], { cwd: root });
  if (r.code !== 0) return { ok: false, rebuilt: false, message: `CodeGraph is off for this session: its index is out of date${built ? ` (made by ${built}, the program is now ${v})` : ""} and could not be rebuilt. Nothing it says is used. Try: codegraph index` };
  mkdirSync(indexDir(root), { recursive: true });
  writeFileSync(stampFile(root), JSON.stringify({ version: v, at: new Date().toISOString() }) + "\n");
  saveProjects(d.home, [...indexedProjects(d.home), resolve(root)]);
  return { ok: true, rebuilt: true, message: built ? `CodeGraph index rebuilt (made by ${built}, the program is now ${v}).` : "CodeGraph index built for this project." };
}
/** Before the tool servers start: our CodeGraph entry starts only with a fresh index; otherwise it is left out, with the reason. */
export function gateServers(servers: Record<string, unknown>, root: string, d: CgDeps, say: (s: string) => void): Record<string, unknown> {
  const out = { ...servers };
  for (const [name, e] of Object.entries(servers)) if (isOurs(e)) {
    const p = prepareIndex(root, d);
    if (p.message) say(p.message);
    if (!p.ok) delete out[name];
  }
  return out;
}

/* ---------- C1 + P14 + P17: offer, install after a yes, remove ---------- */
export async function offerCodeGraph(io: SetupIO, cfg: Config, d: CgDeps): Promise<{ cfg: Config; changed: boolean }> {
  const ask = async (q: string, def: boolean) => { for (let i = 0; i < 3; i++) { const a = (await io.ask(`${q} ${def ? "[Y/n]" : "[y/N]"} `)).trim().toLowerCase(); if (!a) return def; if (a === "y" || a === "yes") return true; if (a === "n" || a === "no") return false; io.say("Please answer y or n."); if (io.ended?.()) break; } return def; };
  const have = isOurs(cfg.mcpServers?.[SERVER]);
  const noNet = d.platform === "linux" && !!d.canUnshare?.();
  io.say("Optional: CodeGraph, a code index for big projects (free, MIT licence, made by others). It reads your project and keeps");
  io.say("   an index in .codegraph inside it, on this computer; the AI can then look up functions and callers instead of reading");
  io.say("   whole files. Its usage statistics are switched off. Any effect on cost is measured, not promised.");
  io.say(noNet ? "   While it answers, it has no network at all." : "   Syok Code cannot block CodeGraph's network on this computer; only its statistics are switched off.");
  if (have) {
    if (await ask("CodeGraph is on. Keep it?", true)) return { cfg, changed: false };
    const r = removeCodeGraph(cfg, d); r.said.forEach((s) => io.say(s)); return { cfg: r.cfg, changed: true };
  }
  if (!(await ask("Add CodeGraph? It installs with npm.", false))) return { cfg, changed: false };
  const inst = d.run("npm", ["install", "-g", PACKAGE]);
  if (inst.code !== 0) { io.say("Syok Code could not install CodeGraph (npm said: " + inst.out.trim().slice(0, 300) + "). Nothing was changed."); return { cfg, changed: false }; }
  if (d.run("codegraph", ["telemetry", "off"]).code !== 0) io.say("CodeGraph's own statistics switch did not answer; it is still started with statistics off.");
  const next = addEntry(cfg, d.platform, noNet);
  io.say("CodeGraph added. It indexes each project the first time Syok Code starts there.");
  io.say(RESTART_NEEDED);
  return { cfg: next, changed: true };
}
export function removeCodeGraph(cfg: Config, d: CgDeps): { cfg: Config; said: string[]; left: string[] } {
  const said: string[] = [], left: string[] = [];
  const e = cfg.mcpServers?.[SERVER];
  if (e && !isOurs(e)) return { cfg, said: [], left: ["A tool server named codegraph is in your setup but was not added by Syok Code, so it was left as it is."] };
  const servers = { ...(cfg.mcpServers ?? {}) }; delete servers[SERVER];
  const next: Config = { ...cfg, mcpServers: servers }; if (!Object.keys(servers).length) delete next.mcpServers;
  const keep: string[] = [];
  for (const p of indexedProjects(d.home)) {
    if (!existsSync(p)) continue;
    const r = d.run("codegraph", ["uninit", p], { cwd: p });
    if (r.code !== 0) { keep.push(p); left.push(`The index in ${join(p, ".codegraph")} could not be removed; delete that folder by hand.`); }
  }
  saveProjects(d.home, keep);
  const u = d.run("npm", ["uninstall", "-g", PACKAGE]);
  if (u.code !== 0) left.push(`The codegraph program could not be removed; run: npm uninstall -g ${PACKAGE}`);
  said.push("CodeGraph removed from Syok Code" + (left.length ? ", with these left:\n  " + left.join("\n  ") : ", with its indexes and the program."));
  said.push(RESTART_NEEDED);
  return { cfg: next, said, left };
}
