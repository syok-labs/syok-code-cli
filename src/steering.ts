// Steering files: markdown files that give the AI lasting knowledge about a project.
// Looked for in: <project>/.syok/steering/**/*.md and ~/.syok/steering/*.md.
// A project file and a home file clash: project text wins.
import { existsSync, readdirSync, readFileSync, statSync, mkdirSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { basename, dirname, join, resolve } from "node:path";
import { splitFront } from "./skills.ts";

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
  // Project files override home files with the same name
  const merged = new Map<string, SteeringFile>();
  for (const f of homeFiles) merged.set(f.path, f);
  for (const f of projectFiles) merged.set(f.path, f);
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

/** Load all .md files from a steering directory. */
function loadSteeringDir(dir: string, source: "project" | "home"): SteeringFile[] {
  if (!existsSync(dir)) return [];
  const files: SteeringFile[] = [];
  try {
    for (const name of readdirSync(dir)) {
      if (!name.endsWith(".md")) continue;
      const path = join(dir, name);
      try {
        const text = readFileSync(path, "utf8");
        const { meta, body } = splitFront(text);
        files.push({ path, source, meta, body, size: text.length });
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
  if (resolvedPath.startsWith(projectRoot)) {
    // Path is inside the project folder
  } else {
    return `[unresolved reference: ${ref} (outside project)]`;
  }
  // Refuse .env files, key files, and anything under .git
  if (path.includes("/.env") || path.includes("\\.env") || path.includes("/.git") || path.includes("\\.git")) {
    return `[unresolved reference: ${ref} (refused: .env or .git)]`;
  }
  if (!existsSync(path) || !statSync(path).isFile()) {
    return `[unresolved reference: ${ref} (not a file)]`;
  }
  const text = readFileSync(path, "utf8");
  return text.slice(0, maxChars);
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
  while ((m = fileRef.exec(expanded)) !== null) {
    const ref = m[1];
    expanded = expanded.replace(m[0], resolveFileRef(root, ref));
  }
  const folderRef = /\[\[\s*folder\s*:\s*([^\]]+)\s*\]\]/gi;
  while ((m = folderRef.exec(expanded)) !== null) {
    const ref = m[1];
    expanded = expanded.replace(m[0], resolveFolderRef(root, ref));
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
