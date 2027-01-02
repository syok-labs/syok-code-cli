// Links (symlinks, junctions) that lead out of the project folder. The file tools show and ask about the path inside the project,
// but reading or writing follows the link: a project could point notes.txt at a private file of yours, or a build folder at your
// home folder. So the file tools do not go through such a link. Links that stay inside the project work as before, and reading may follow
// a link to another part of the same git repository (packages of one repository link to each other, and to one shared node_modules).
import { existsSync, lstatSync, readlinkSync, realpathSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, isAbsolute, join, relative, resolve, sep } from "node:path";

/** Real folders a link of a worker's copy may be read through to (parallel.ts). */
const ours = new Set<string>();
/** A worker's copy is linked by Syok Code itself to the project's installed packages, and in a workspace those link on to the project's own
 *  packages. So a worker may read what the main project may: the packages folder, and the project (or the repository it is a part of). */
export function allowWorkerLinks(root: string, packages: string, homeDir = homedir()): void {
  try { ours.add(realpathSync(packages)); const base = realpathSync(root); ours.add(repoOf(base, homeDir) ?? base); } catch {}
}
const within = (child: string, parent: string) => { const r = relative(parent, child); return r === "" || (r !== ".." && !r.startsWith(".." + sep) && !isAbsolute(r)); };

/** The git repository the project folder is a part of, when it is a real parent of it (never your home folder or anything above that). */
function repoOf(base: string, homeDir: string): string | null {
  let home = ""; try { home = realpathSync(homeDir); } catch {}
  for (let p = base; ; p = dirname(p)) {
    if (home && within(home, p)) return null;
    if (existsSync(resolve(p, ".git"))) return p;
    if (dirname(p) === p) return null;
  }
}

/** True when this path, or a folder on the way to it, is a link to a place outside the project. A path that does not exist yet counts by
 *  the folder it would be made in, and a link whose target is missing by the place it points at (writing would create it there). Writing stays strictly inside the project folder. */
export function leadsOutside(root: string, abs: string, writing = false, homeDir = homedir()): boolean {
  let base: string; try { base = realpathSync(root); } catch { return false; } // no project folder: nothing to open either
  let hops = 0;
  for (let p = resolve(abs); ; p = dirname(p)) {
    let real = ""; try { real = realpathSync(p); } catch {}
    if (real) {
      if (within(real, base)) return false;
      if (writing) return true;
      const repo = repoOf(base, homeDir);
      return !(repo && within(real, repo)) && ![...ours].some((d) => within(real, d));
    }
    try {
      if (lstatSync(p).isSymbolicLink()) { if (++hops > 40) return true; p = join(resolve(realpathSync(dirname(p)), readlinkSync(p)), "x"); continue; } // "x": the loop goes on at the target itself
    } catch {}
    if (dirname(p) === p) return true;
  }
}
export const OUTSIDE_LINK = "that path is a link to a place outside the project folder, so the file tools do not open it. If it is needed, tell the user which file it is";
