// Steering files: markdown files that give the AI lasting knowledge about a project.
// Looked for in: <project>/.syok/steering/**/*.md and ~/.syok/steering/*.md.
// A project file and a home file clash: project text wins.
import { existsSync, readdirSync, readFileSync, statSync, mkdirSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { basename, dirname, join, resolve, relative } from "node:path";
import { splitFront } from "./skills.ts";
import { hideFile, kindOnDisk } from "./secrets.ts";

export { splitFront };

export interface SteeringFile {
  path: string;
  source: "project" | "home";
  meta: Record<string, string>;
  body: string;
  size: number;
}

export interface SteeringCatalog {
  always: SteeringFile[];
  fileMatch: SteeringFile[];
  manual: SteeringFile[];
  auto: SteeringFile[];
}

const ALWAYS_LIMIT = 40_000;
const ALWAYS_TOTAL_LIMIT = 100_000;

/** Load all steering files from home and project. Project files override home files with the same name. */
export function loadSteering(root: string, home = homedir()): SteeringCatalog {
  const homeDir = join(home, ".syok", "steering");
  const projectDir = join(root, ".syok", "steering");
  const homeFiles = loadSteeringDir(homeDir, "home");
  const projectFiles = loadSteeringDir(projectDir, "project");
  // Project files override home files with the same name (relative to steering folder)
  const merged = new Map<string, SteeringFile>();
  for (const f of homeFiles) merged.set(relative(homeDir, f.path), f);
  for (const f of projectFiles) merged.set(relative(projectDir, f.path), f);
  const all = Array.from(merged.values());

  const always: SteeringFile[] = [];
  const fileMatch: SteeringFile[] = [];
  const manual: SteeringFile[] = [];
  const auto: SteeringFile[] = [];

  for (const f of all) {
    const mode = (f.meta.inclusion || "always").toLowerCase();
    if (mode === "always") always.push(f);
    else if (mode === "filematch") fileMatch.push(f);
    else if (mode === "manual") manual.push(f);
    else if (mode === "auto") auto.push(f);
  }

  return { always, fileMatch, manual, auto };
}

/** Load all .md files from a steering directory, recursively up to maxDepth. */
function loadSteeringDir(dir: string, source: "project" | "home", maxDepth = 4): SteeringFile[] {
  if (!existsSync(dir)) return [];
  const files: SteeringFile[] = [];
  try {
    for (const name of readdirSync(dir)) {
      if (name.startsWith(".")) continue;
      const path = join(dir, name);
      try {
        const stat = statSync(path);
        if (stat.isDirectory()) {
          if (maxDepth > 0) {
            files.push(...loadSteeringDir(path, source, maxDepth - 1));
          }
        } else if (name.endsWith(".md")) {
          const text = readFileSync(path, "utf8");
          const { meta, body } = splitFront(text);
          files.push({ path, source, meta, body, size: text.length });
        }
      } catch {
        // Skip unreadable files
      }
    }
  } catch {
    // Skip unreadable directories
  }
  return files;
}

/** Resolve a file reference #[[file:...]] to the file's text, or [unresolved reference: ...] if it cannot be read. */
export function resolveFileRef(root: string, ref: string, maxChars = 20_000): string {
  const path = resolve(root, ref);
  // Refuse absolute paths outside the project folder
  const projectRoot = resolve(root);
  const resolvedPath = resolve(path);
  const sep = path.includes("\\") ? "\\" : "/";
  if (resolvedPath === projectRoot || resolvedPath.startsWith(projectRoot + sep)) {
    // Path is inside the project folder
  } else {
    return `[unresolved reference: ${ref} (outside project)]`;
  }
  // Refuse .env files, key files, and anything under .git
  if (path.includes("/.env") || path.includes("\\.env") || path.includes("/.git") || path.includes("\\.git")) {
    return `[unresolved reference: ${ref} (refused: .env or .git)]`;
  }
  const base = basename(path);
  if (base.endsWith(".pem") || base.endsWith(".key")) {
    return `[unresolved reference: ${ref} (refused: .pem or .key file)]`;
  }
  if (!existsSync(path) || !statSync(path).isFile()) {
    return `[unresolved reference: ${ref} (not a file)]`;
  }
  if (kindOnDisk(path)) return `[unresolved reference: ${ref} (refused: it holds passwords or keys)]`; // also through a link with a harmless name
  return hideFile(root, path, readFileSync(path, "utf8")).slice(0, maxChars);
}

/** Resolve a folder reference #[[folder:...]] to a one-level listing of names, or [unresolved reference: ...] if it cannot be read. */
export function resolveFolderRef(root: string, ref: string): string {
  const path = resolve(root, ref);
  if (!existsSync(path) || !statSync(path).isDirectory()) {
    return `[unresolved reference: ${ref} (not a directory)]`;
  }
  try {
    const names = readdirSync(path).filter((n) => !n.startsWith("."));
    return names.join("\n");
  } catch {
    return `[unresolved reference: ${ref} (unreadable)]`;
  }
}

/** Expand all #[[file:...]] and #[[folder:...]] references in steering text. */
export function expandRefs(root: string, text: string): string {
  let expanded = text;
  const fileRef = /\[\[\s*file\s*:\s*([^\]]+)\s*\]\]/gi;
  let m: RegExpExecArray | null;
  let count = 0;
  while ((m = fileRef.exec(expanded)) !== null && count < 50) {
    const ref = m[1];
    expanded = expanded.replace(m[0], resolveFileRef(root, ref));
    count++;
  }
  const folderRef = /\[\[\s*folder\s*:\s*([^\]]+)\s*\]\]/gi;
  while ((m = folderRef.exec(expanded)) !== null && count < 50) {
    const ref = m[1];
    expanded = expanded.replace(m[0], resolveFolderRef(root, ref));
    count++;
  }
  return expanded;
}

/** Check steering files for size warnings. Returns an array of warning messages. */
export function checkSizeWarnings(catalog: SteeringCatalog): string[] {
  const warnings: string[] = [];
  const always = catalog.always;
  if (always.length === 0) return warnings;
  const totalSize = always.reduce((sum, f) => sum + f.size, 0);
  if (totalSize > ALWAYS_TOTAL_LIMIT) {
    warnings.push(`Warning: All always-files together are ${totalSize.toLocaleString()} characters (over ${ALWAYS_TOTAL_LIMIT.toLocaleString()}). Consider using 'auto' inclusion for some files.`);
  } else {
    for (const f of always) {
      if (f.size > ALWAYS_LIMIT) {
        warnings.push(`Warning: "${f.path}" is ${f.size.toLocaleString()} characters (over ${ALWAYS_LIMIT.toLocaleString()}). Consider using 'auto' inclusion.`);
      }
    }
  }
  return warnings;
}

/** List all steering files with their scope, inclusion mode, and size. */
export function listSteering(catalog: SteeringCatalog): string[] {
  const lines: string[] = [];
  const all = [...catalog.always, ...catalog.fileMatch, ...catalog.manual, ...catalog.auto];
  for (const f of all.sort((a, b) => a.path.localeCompare(b.path))) {
    const mode = (f.meta.inclusion || "always").toLowerCase();
    lines.push(`${f.source}: ${f.path} (${mode}, ${f.size.toLocaleString()} chars)`);
  }
  return lines;
}

/** Return fileMatch steering files whose glob matches any of the given paths. */
export function steeringForFiles(catalog: SteeringCatalog, paths: string[]): SteeringFile[] {
  const fileMatch = catalog.fileMatch.filter((f) => {
    const patterns = (f.meta.filematch || "").split(",").map((p) => p.trim());
      return patterns.some((pattern) => paths.some((path) => globMatch(pattern, path)));
  });
  return fileMatch;
}

/** Simple glob matcher: * matches any characters except /, ** matches any sequence */
function globMatch(pattern: string, path: string): boolean {
  let r = "";
  for (let i = 0; i < pattern.length; i++) {
    const ch = pattern[i];
    if (ch === "*") {
      if (pattern[i + 1] === "*") {
        r += ".*";
        i++;
        if (pattern[i + 1] === "/") i++;
      } else {
        r += "[^/]*";
      }
    } else if (ch === "?") {
      r += "[^/]";
    } else {
      r += ch.replace(/[.+^${}()|[\]\\]/g, "\\$&");
    }
  }
  const regex = new RegExp("^" + r + "$");
  const matches = regex.test(path);
  return matches;
}

/** Return manual steering file by name (without .md). */
export function steeringByName(catalog: SteeringCatalog, name: string): SteeringFile | undefined {
  return catalog.manual.find((f) => basename(f.path) === name + ".md");
}

/** Extract manual steering file names from a message (e.g., "#product" or "#product.md"). */
export function extractManualSteering(message: string, catalog: SteeringCatalog): SteeringFile[] {
  const manual: SteeringFile[] = [];
  const manualNames = new Set<string>();
  // Match #name or #name.md
  const manualRegex = /#([a-zA-Z0-9_-]+)(?:\.md)?/g;
  let match: RegExpExecArray | null;
  while ((match = manualRegex.exec(message)) !== null) {
    const name = match[1];
    manualNames.add(name);
  }
  for (const name of manualNames) {
    const f = steeringByName(catalog, name);
    if (f) manual.push(f);
  }
  return manual;
}

/** List auto steering descriptions (name and description) for the AI to read. */
export function listAutoDescriptions(catalog: SteeringCatalog): string[] {
  const descriptions: string[] = [];
  for (const f of catalog.auto) {
    const desc = f.meta.description || f.path;
    descriptions.push(`${f.path}: ${desc}`);
  }
  return descriptions;
}

/** Initialize steering files from project structure. */
export async function initSteering(root: string): Promise<{ ok: boolean; message: string }> {
  const dir = join(root, ".syok", "steering");
  if (!existsSync(dir)) mkdirSync(dir, { recursive: true });

  const files: Record<string, string> = {};
  const readme = join(root, "README.md");
  const packageJson = join(root, "package.json");
  const tsconfig = join(root, "tsconfig.json");
  const srcDir = join(root, "src");

  // Try to read README.md for product.md
  if (existsSync(readme)) {
    try {
      files.product = readFileSync(readme, "utf8").slice(0, 10_000);
    } catch {}
  }

  // Try to read package.json for tech.md
  if (existsSync(packageJson)) {
    try {
      const pkg = JSON.parse(readFileSync(packageJson, "utf8"));
      files.tech = `Package: ${pkg.name || "unnamed"}\nVersion: ${pkg.version || "unknown"}\n`;
      if (pkg.description) files.tech += `Description: ${pkg.description}\n`;
      if (pkg.main) files.tech += `Main entry: ${pkg.main}\n`;
      if (pkg.scripts) {
        const scripts = Object.entries(pkg.scripts).map(([k, v]) => `  ${k}: ${v}`).join("\n");
        files.tech += `Scripts:\n${scripts}\n`;
      }
      if (pkg.dependencies) files.tech += `Dependencies: ${Object.keys(pkg.dependencies).join(", ")}\n`;
      if (pkg.devDependencies) files.tech += `Dev dependencies: ${Object.keys(pkg.devDependencies).join(", ")}\n`;
    } catch {}
  }

  // Try to read tsconfig.json for structure.md
  if (existsSync(tsconfig)) {
    try {
      const cfg = JSON.parse(readFileSync(tsconfig, "utf8"));
      files.structure = `TypeScript configuration\n`;
      if (cfg.compilerOptions) {
        const opts = Object.entries(cfg.compilerOptions).map(([k, v]) => `  ${k}: ${v}`).join("\n");
        files.structure += `Compiler options:\n${opts}\n`;
      }
      if (cfg.include) files.structure += `Include: ${JSON.stringify(cfg.include)}\n`;
      if (cfg.exclude) files.structure += `Exclude: ${JSON.stringify(cfg.exclude)}\n`;
    } catch {}
  }

  // Try to read src directory for structure.md
  if (existsSync(srcDir)) {
    try {
      const entries = readdirSync(srcDir);
      files.structure = files.structure || `Source directory: ${srcDir}\n`;
      files.structure += `Files:\n${entries.map((e) => `  ${e}`).join("\n")}\n`;
    } catch {}
  }

  // Write files if they don't exist or are empty
  const names = ["product", "tech", "structure"];
  for (const name of names) {
    const path = join(dir, `${name}.md`);
    if (!existsSync(path) || !readFileSync(path, "utf8").trim()) {
      writeFileSync(path, `# ${name.charAt(0).toUpperCase() + name.slice(1)}\n\n${files[name] || ""}`);
    }
  }

  return { ok: true, message: `Created/updated steering files: ${names.join(", ")}` };
}
