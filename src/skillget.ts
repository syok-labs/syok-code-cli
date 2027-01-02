// Adding a skill with everything it needs. A skill is a folder: SKILL.md plus the guides, scripts and pictures it points to.
// Saving only SKILL.md (as older versions did) leaves the AI with an instruction to read files that are not there.
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, cpSync, lstatSync } from "node:fs";
import { basename, join, resolve } from "node:path";
import { tmpdir } from "node:os";
import { addSkill, parseSkill } from "./skills.ts";
import { copyPlain, fetchFolder, getArchive, listNames, type Fetched, type MarketDeps } from "./marketplace.ts";

interface Place { owner: string; repo: string; ref: string; path: string }
/** A GitHub folder, repository or SKILL.md. null = something else (a single .md file, another address). */
export function parsePlace(src: string): Place | null {
  const s = src.trim().replace(/[?#].*$/, "").replace(/\/+$/, "");
  const strip = (p: string) => p.replace(/(^|\/)SKILL\.md$/i, "").replace(/\/+$/, "");
  let m = /^https?:\/\/github\.com\/([\w.-]+)\/([\w.-]+?)(?:\.git)?(?:\/(?:tree|blob)\/([^/]+)(?:\/(.+))?)?$/.exec(s);
  if (!m) m = /^([\w.-]+)\/([\w.-]+?)(?:\.git)?(?:@([\w.-]+))?(?:\/(.+))?$/.exec(s);
  if (!m) return null;
  const path = strip(m[4] || "");
  if (/\.md$/i.test(path) || path.split("/").includes("..")) return null;
  return { owner: m[1], repo: m[2], ref: m[3] || "HEAD", path };
}

const ASIDE = /(^|\/)(node_modules|vendor|fallback|fixtures|tests?|\.git)(\/|$)/i;
/** The folders that are skills, from a list of file names. A skill inside another skill belongs to that one; copies of the same skill count once. */
export function skillFolders(names: string[], under = ""): string[] {
  const pre = under ? under + "/" : "";
  const all = names.filter((n) => n.startsWith(pre) && /(^|\/)SKILL\.md$/.test(n)).map((n) => n.replace(/\/?SKILL\.md$/, "")).sort((a, b) => a.split("/").length - b.split("/").length || a.localeCompare(b));
  if (all.includes(under)) return [under];
  const out: string[] = [];
  for (const f of all) {
    if (ASIDE.test(f.slice(pre.length)) || out.some((x) => f.startsWith(x + "/"))) continue;
    const same = out.findIndex((x) => basename(x) === basename(f));
    if (same < 0) out.push(f); else if (out[same].startsWith(".") && !f.startsWith(".")) out[same] = f;
  }
  return out;
}
/** The same for a folder on this computer. */
export function localSkillFolders(dir: string): string[] {
  const names: string[] = [];
  const walk = (d: string, rel: string, deep: number) => { for (const n of readdirSync(d)) { const st = lstatSync(join(d, n)); if (st.isSymbolicLink()) continue; if (st.isDirectory()) { if (deep < 5 && n !== ".git" && n !== "node_modules") walk(join(d, n), rel + n + "/", deep + 1); } else if (n === "SKILL.md") names.push(rel + n); } };
  walk(dir, "", 0);
  return skillFolders(names);
}

function save(root: string, folder: string, fallback: string, got: Fetched): { ok: boolean; message: string; name?: string } {
  const text = readFileSync(join(folder, "SKILL.md"), "utf8");
  if (text.length > 200_000) return { ok: false, message: "That file is too big to be a skill (over 200 KB)." };
  if (!text.trim()) return { ok: false, message: "That file is empty." };
  const sk = parseSkill(text, fallback), dir = join(root, ".syok", "skills", sk.name);
  // Written over what is there, never deleting: the folder may hold something the user made.
  mkdirSync(dir, { recursive: true }); cpSync(folder, dir, { recursive: true });
  const n = sk.commands.length;
  return { ok: true, name: sk.name, message: `Added skill "${sk.name}" (${got.files} file${got.files === 1 ? "" : "s"}${n ? `; it mentions ${n} command${n === 1 ? "" : "s"}; you will see them before it runs` : ""}).${got.skipped ? `\n${got.skipped} very large file${got.skipped === 1 ? " was" : "s were"} left out (over 10 MB each: films or models).` : ""}` };
}

/** Add a skill from GitHub (a repository, a folder, a link) or from this computer, with all its files. */
export async function getSkill(root: string, src: string, deps: MarketDeps = {}): Promise<{ ok: boolean; message: string; name?: string }> {
  const s = src.trim(), local = resolve(s);
  if (s && existsSync(local) && statSync(local).isDirectory()) {
    const found = localSkillFolders(local);
    if (found.length !== 1) return { ok: false, message: found.length ? choose(found, (f) => join(s, f)) : "There is no SKILL.md in that folder." };
    const tmp = mkdtempSync(join(tmpdir(), "syok-skill-"));
    try { const from = join(local, found[0]); const got = copyPlain(from, tmp); return save(root, tmp, basename(from), got); } catch (e: any) { return { ok: false, message: String(e?.message || e) }; } finally { rmSync(tmp, { recursive: true, force: true }); }
  }
  const p = s && existsSync(local) ? null : parsePlace(s);
  if (!p) return addSkill(root, src, deps.fetchImpl ?? fetch);
  const d = { fetchImpl: deps.fetchImpl ?? fetch, env: deps.env ?? process.env };
  const raw = (d.env.SYOK_GITHUB_RAW || "https://raw.githubusercontent.com").replace(/\/+$/, "");
  const tmp = mkdtempSync(join(tmpdir(), "syok-skill-"));
  let arch: Awaited<ReturnType<typeof getArchive>> | null = null;
  try {
    let path = p.path;
    const direct = await d.fetchImpl(`${raw}/${p.owner}/${p.repo}/${p.ref}/${[...path.split("/").filter(Boolean), "SKILL.md"].map(encodeURIComponent).join("/")}`, { headers: { "user-agent": "syok-code" } });
    if (!direct.ok) {
      if (direct.status !== 404) return { ok: false, message: `Could not download it (${direct.status}). Check the address: ${src}` };
      let names = await listNames(p.owner, p.repo, p.ref, deps);
      if (!names) { arch = await getArchive(p.owner, p.repo, p.ref, deps); names = arch.names; }
      const found = skillFolders(names, path);
      if (!found.length) return { ok: false, message: `There is no SKILL.md in ${p.owner}/${p.repo}${path ? "/" + path : ""}, so there is no skill to add (404).` };
      if (found.length > 1) return { ok: false, message: choose(found, (f) => `${p.owner}/${p.repo}${p.ref === "HEAD" ? "" : "@" + p.ref}/${f}`) };
      path = found[0];
    }
    const got = arch ? copyPlain(arch.folder(path), tmp) : await fetchFolder(p.owner, p.repo, p.ref, path, tmp, deps);
    return save(root, tmp, path ? basename(path) : p.repo, got);
  } catch (e: any) { return { ok: false, message: "Could not download it: " + (e?.message || e) }; }
  finally { arch?.done(); rmSync(tmp, { recursive: true, force: true }); }
}
function choose(found: string[], full: (f: string) => string): string {
  return `There are ${found.length} skills there. Add the one you want:\n` + found.slice(0, 40).map((f) => "  syok skill add " + full(f)).join("\n") + (found.length > 40 ? `\n  ...and ${found.length - 40} more` : "");
}
