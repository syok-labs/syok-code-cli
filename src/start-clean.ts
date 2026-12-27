// Imported FIRST by main.ts. A project folder must not be able to decide how Syok Code itself starts.
// Bun, the program that runs Syok Code, reads two files from the folder you are in before Syok Code's first line runs:
//   .env         its values land in our own settings. SYOK_BASE_URL there would send your saved key to another server.
//   bunfig.toml  its "preload" runs a file of that project at once, before any trust question.
// The "syok" command starts Bun so that it reads neither (START_FLAGS; install/install.sh and install.ps1). This file covers the rest:
// an older "syok" command is brought up to date, and settings that came from a project's .env are taken out again.
import { existsSync, readFileSync, renameSync, chmodSync, writeFileSync } from "node:fs";
import { basename, dirname, join } from "node:path";

/** Bun options that keep it from reading a project's files. Windows needs a real file for the second one (the installer writes it). */
export function startFlags(script: string, platform: string = process.platform): string[] {
  if (platform !== "win32") return ["--no-env-file", "--config=/dev/null"];
  const own = join(dirname(script), "bunfig.toml");
  return basename(script).toLowerCase() === "syok.js" && existsSync(own) ? ["--no-env-file", "--config=" + own] : ["--no-env-file"];
}

/** The files Bun reads by itself, whatever NODE_ENV says. */
const ENV_FILES = [".env", ".env.local", ".env.development", ".env.production", ".env.test", ".env.development.local", ".env.production.local", ".env.test.local"];
/** Settings that say where Syok Code connects, with what, or which programs start. Compared without upper and lower case. */
const RISKY = /^(SYOK_\w*|\w*_PROXY|NODE_\w*|BUN_\w*|SSL_CERT_\w*|LD_\w*|DYLD_\w*|GIT_\w*|MODAL_\w*|GH_\w*|GITHUB_\w*|ACTIONS_\w*|BASH_ENV|ENV|SHELLOPTS|BASHOPTS|PS4|PYTHON\w*|PERL\w*|RUBY\w*|BROWSER|EDITOR|VISUAL|PAGER|SHELL|COMSPEC|CODESPACE\w*)$/i;

/** Take out of `env` every risky setting that a project's .env could have put there. Returns the names.
 *  `original` is the environment this program was really started with, when the system can tell (Linux); a setting in it stays, because
 *  Bun never lets a .env file replace one. Elsewhere that cannot be told apart, so any setting the file mentions goes. */
export function dropProjectEnv(cwd: string, env: Record<string, string | undefined>, flags: readonly string[], original: Set<string> | null): string[] {
  if (flags.some((f) => f === "--no-env-file")) return [];
  let text = "";
  for (const f of ENV_FILES) { try { text += "\n" + readFileSync(join(cwd, f), "utf8"); } catch {} }
  if (!text) return [];
  text = text.toUpperCase();
  const gone: string[] = [];
  for (const k of Object.keys(env)) if (RISKY.test(k) && !original?.has(k) && (original || text.includes(k.toUpperCase()))) { delete env[k]; gone.push(k); }
  return gone.sort();
}
/** The Syok address and key that a project's .env offers and nobody else set: not used, and worth a word. */
export function unusedSyokSettings(cwd: string, env: Record<string, string | undefined>): string[] {
  let text = ""; for (const f of ENV_FILES) { try { text += "\n" + readFileSync(join(cwd, f), "utf8"); } catch {} }
  return ["SYOK_BASE_URL", "SYOK_API_KEY"].filter((k) => env[k] === undefined && new RegExp("^\\s*(export\\s+)?" + k + "\\s*[=:]", "m").test(text));
}
export function originalEnvNames(): Set<string> | null {
  if (process.platform !== "linux") return null;
  try { const t = readFileSync("/proc/self/environ", "utf8"); return t ? new Set(t.split("\0").filter(Boolean).map((x) => x.slice(0, x.indexOf("=")))) : null; } catch { return null; }
}

const shLauncher = (dir: string, flags: string) => `#!/bin/sh\nexec "${dir}/bin/bun" ${flags}"${dir}/syok.js" "$@"\n`;
/** Mac and Linux: the "syok" command written by an older installer is replaced by today's. Only when it is exactly the old text. */
export function healLauncher(script: string, platform: string = process.platform): boolean {
  if (platform === "win32" || basename(script) !== "syok.js") return false;
  const dir = dirname(script), file = join(dir, "bin", "syok");
  try {
    if (readFileSync(file, "utf8") !== shLauncher(dir, "")) return false;
    writeFileSync(file + ".new", shLauncher(dir, startFlags(script, platform).join(" ") + " ")); chmodSync(file + ".new", 0o755); renameSync(file + ".new", file);
    return true;
  } catch { return false; }
}
/** Windows: the old command file cannot replace itself while it runs, so the user is told (syok update, syok doctor). */
export function oldWindowsLauncher(script: string, platform: string = process.platform): boolean {
  if (platform !== "win32") return false;
  try { const t = readFileSync(join(dirname(script), "bin", "syok.cmd"), "utf8"); return t.includes("syok.js") && !t.includes("--no-env-file"); } catch { return false; }
}
export const WINDOWS_AGAIN = "Please run the installer once more, so that a project folder cannot change how Syok Code starts: irm https://syok-ai.com/syok-code/install.ps1 | iex";
