/** Shell completion for the syok command: one table of commands, four script generators (bash, zsh, fish, PowerShell) and the
 *  dynamic part ("syok __complete <words...>"). Light on purpose: only node:fs/os/path, no network, nothing is written. */
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";

export type ArgKind = "model" | "skill" | "session" | "plugin" | "file" | "shell";
export interface Cmd { sub: string[]; flags: string[]; arg?: ArgKind }

export const SHELLS = ["bash", "zsh", "fish", "powershell"] as const;
export const MODEL_PRESETS = ["syok-coder", "syok-auto", "syok-glm"];
export const MODES = ["ask", "accept-edits", "plan", "auto"];
export const EFFORTS = ["low", "medium", "high", "max"];
export const OUTPUT_FORMATS = ["text", "json", "stream-json"];

/** Flags that work on the plain chat/run and everywhere else. */
export const GLOBAL_FLAGS = ["--cwd", "--model", "--mode", "--profile", "--max-steps", "--stop-by", "--effort", "--stats-file", "--workers", "--allow-workflow-edits", "--general", "--timeout", "--max-timeout", "--no-stream", "--json", "--output-format", "--stream-json", "--no-web", "--no-checks", "--no-memory", "--confine", "--no-confine", "--confine-no-network", "--sandbox", "--trust", "--continue", "--resume", "--voice", "--stay", "--help", "--version"];

const C = (sub: string[] = [], flags: string[] = [], arg?: ArgKind): Cmd => ({ sub, flags, arg });
/** Every top-level command. A test compares this with the help text in main.ts, so a new command cannot be forgotten. */
export const COMMANDS: Record<string, Cmd> = {
  acp: C(), gen: C([], ["--lang", "--out"]), translate: C([], ["--to"], "file"), debug: C(), explain: C([], [], "file"), test: C([], [], "file"),
  skills: C(), skill: C(["add"], [], "skill"), steering: C(["init"]),
  run: C([], ["--on", "--gpu", "--image", "--timeout", "--cpu", "--memory", "--out", "--no-upload", "--detach", "--codespace"]),
  remote: C(["logs", "stop"], ["--tail"]), trust: C([], ["--revoke", "--list"]), policy: C(["check"], ["--json"], "file"),
  usage: C([], ["--days", "--all", "--by", "--json"]), "gitlab-ci": C([], ["--force", "--minutes", "--file"]),
  "github-action": C([], ["--force", "--minutes"]), hub: C(["init"], ["--force", "--with-action"]),
  schedule: C(["add", "list", "remove", "run"], ["--prompt", "--cron", "--hourly", "--daily", "--weekly", "--yes"]),
  workflow: C(["list", "show", "validate", "run", "init"], ["--force"]),
  login: C([], ["--no-browser"]), logout: C(), setup: C([], ["--show", "--reset"]), guidance: C([], ["--save"]),
  computer: C(["status", "connect", "start", "disconnect"]),
  codegraph: C(["add", "remove", "status"]), mcp: C(["login", "logout"], ["--no-browser"]),
  memory: C(["sync", "forget", "clear"]), tabs: C(), lang: C(), doctor: C(),
  spec: C(["bug", "list", "show", "run", "props", "analyze"], ["--name", "--design-first", "--quick", "--force", "--task", "--all", "--dry-run", "--check", "--strict", "--ai"]),
  version: C(), update: C(), jobs: C(), logs: C([], ["--tail"]), stop: C(), bridge: C(), pair: C(), unpair: C(),
  sessions: C(), agents: C(), commands: C(),
  plugin: C(["browse", "find", "add", "list", "remove", "hooks"], ["--with-hooks"], "plugin"),
  review: C([], ["--comment"]), cloud: C(), pr: C(), confine: C(["undo"]), sandbox: C(["start", "status", "stop"]),
  completion: C([...SHELLS], [], "shell"),
};
// Which flags take a value, and what the values are ("model" and "profile" are looked up in this project).
const FLAG_VALUES: Record<string, string[] | "model" | "profile" | "session" | "file"> = {
  "--mode": MODES, "--effort": EFFORTS, "--output-format": OUTPUT_FORMATS, "--model": "model", "--profile": "profile", "--resume": "session",
  "--cwd": "file", "--stats-file": "file", "--out": "file", "--file": "file", "--gpu": ["T4", "L4", "A10", "A100"], "--by": ["day", "model", "project"],
};

const readJson = (p: string): any => { try { return JSON.parse(readFileSync(p, "utf8")); } catch { return {}; } };
const names = (d: string): string[] => { try { return readdirSync(d); } catch { return []; } };
const isDir = (p: string) => { try { return statSync(p).isDirectory(); } catch { return false; } };

/** Model names: the built-in presets plus the model written in this project's settings, if any. */
export function modelNames(cwd: string): string[] {
  const s = readJson(join(cwd, ".syok", "settings.json"));
  return [...new Set([...MODEL_PRESETS, ...(typeof s.model === "string" && s.model ? [s.model] : [])])];
}
/** Tuning profile names: the keys of profiles.json in the project folder. */
export function profileNames(cwd: string): string[] { const t = readJson(join(cwd, "profiles.json")); return t && typeof t === "object" && !Array.isArray(t) ? Object.keys(t) : []; }
/** Skill names found in the project and home skill folders (a folder with SKILL.md, or a .md file), and in installed plugins. */
export function skillNames(cwd: string, home = homedir()): string[] {
  const out = new Set<string>();
  const scan = (dir: string) => {
    for (const n of names(dir).sort()) {
      const p = join(dir, n);
      if (isDir(p)) { if (existsSync(join(p, "SKILL.md"))) out.add(n); } else if (/\.md$/i.test(n)) out.add(n.replace(/\.md$/i, ""));
    }
  };
  for (const base of [cwd, home]) { scan(join(base, ".syok", "skills")); scan(join(base, ".claude", "skills")); }
  return [...out];
}
/** Saved chat ids, newest first (the file names in .syok/sessions). */
export function sessionIds(cwd: string): string[] { return names(join(cwd, ".syok", "sessions")).filter((f) => f.endsWith(".json")).map((f) => f.slice(0, -5)).sort().reverse(); }
/** Installed plugin names (project and home). */
export function pluginNames(cwd: string, home = homedir()): string[] {
  const out = new Set<string>();
  for (const base of [cwd, home]) { const d = join(base, ".syok", "plugins"); for (const n of names(d)) if (isDir(join(d, n))) out.add(n); }
  return [...out];
}

/** The words typed after "syok" (the last one is the one being completed, "" when the cursor follows a space) -> matching candidates. */
export function candidates(words: string[], cwd: string, home = homedir()): string[] {
  const w = words.map((x) => (x === "__empty__" ? "" : x));
  if (!w.length) w.push("");
  const cur = w[w.length - 1], prev = w.length > 1 ? w[w.length - 2] : "";
  const pick = (list: string[]) => [...new Set(list)].filter((x) => x.startsWith(cur));
  const fv = FLAG_VALUES[prev];
  if (fv) return fv === "file" ? [] : pick(fv === "model" ? modelNames(cwd) : fv === "profile" ? profileNames(cwd) : fv === "session" ? sessionIds(cwd) : fv);
  const before = w.slice(0, -1);
  // The command is the first word that is not a flag or a flag's value.
  let ci = -1;
  for (let i = 0; i < before.length; i++) { if (before[i].startsWith("-")) { if (FLAG_VALUES[before[i]]) i++; continue; } ci = i; break; }
  if (ci < 0) return cur.startsWith("-") ? pick(GLOBAL_FLAGS) : pick(Object.keys(COMMANDS));
  const cmd = COMMANDS[before[ci]];
  if (!cmd) return cur.startsWith("-") ? pick(GLOBAL_FLAGS) : [];
  if (cur.startsWith("-")) return pick([...cmd.flags, ...GLOBAL_FLAGS]);
  const pos = before.length - ci - 1; // 0 = first word after the command
  const name = before[ci];
  if (pos === 0) return pick([...cmd.sub.filter((s) => !s.startsWith("-")), ...(name === "skill" ? skillNames(cwd, home) : [])]);
  const sub = before[ci + 1];
  if (name === "plugin" && ["remove", "hooks"].includes(sub) && pos === 1) return pick(pluginNames(cwd, home));
  if (name === "skill" && sub !== "add" && pos === 1) return [];
  return [];
}

// ---- scripts ----
const cmdNames = () => Object.keys(COMMANDS);

export function bashScript(): string {
  return `# bash completion for syok. Turn it on: source <(syok completion bash)   (put that line in ~/.bashrc to keep it)
_syok_complete() {
  local out
  COMPREPLY=()
  out=$(syok __complete "\${COMP_WORDS[@]:1:COMP_CWORD}" 2>/dev/null)
  if [ -n "$out" ]; then
    local IFS=$'\\n'
    COMPREPLY=($out)
  fi
}
# -o default: when nothing is suggested (for example a file name is expected) bash completes file names as usual.
complete -o default -F _syok_complete syok
# commands: ${cmdNames().join(" ")}
`;
}

export function zshScript(): string {
  return `#compdef syok
# zsh completion for syok. Turn it on: source <(syok completion zsh)   (after compinit; put that line in ~/.zshrc to keep it)
# Or save it as a file named _syok in a folder of your fpath: syok completion zsh > ~/.zfunc/_syok
_syok() {
  local out
  local -a list
  out=$(syok __complete "\${(@)words[2,CURRENT]}" 2>/dev/null)
  if [[ -n $out ]]; then
    list=("\${(@f)out}")
    compadd -a list
  else
    _files
  fi
}
if [[ "\${funcstack[1]}" = "_syok" ]]; then _syok "$@"; else compdef _syok syok; fi
# commands: ${cmdNames().join(" ")}
`;
}

export function fishScript(): string {
  const fileCmds = cmdNames().filter((c) => COMMANDS[c].arg === "file");
  return `# fish completion for syok. Turn it on: syok completion fish | source   (or save it: syok completion fish > ~/.config/fish/completions/syok.fish)
function __syok_complete
    set -l t (commandline -opc) (commandline -ct | string collect)
    syok __complete $t[2..-1] 2>/dev/null
end
complete -c syok -f -a '(__syok_complete)'
${fileCmds.map((c) => `complete -c syok -n '__fish_seen_subcommand_from ${c}' -F`).join("\n")}
# commands: ${cmdNames().join(" ")}
`;
}

export function pwshScript(): string {
  return `# PowerShell completion for syok. Turn it on: syok completion powershell | Out-String | Invoke-Expression   (put it in your $PROFILE to keep it)
Register-ArgumentCompleter -Native -CommandName syok -ScriptBlock {
    param($wordToComplete, $commandAst, $cursorPosition)
    $w = @($commandAst.CommandElements | Select-Object -Skip 1 | ForEach-Object { $_.ToString() })
    if ($wordToComplete -eq '') { $w += '__empty__' }
    syok __complete @w 2>$null | ForEach-Object { [System.Management.Automation.CompletionResult]::new($_, $_, 'ParameterValue', $_) }
}
# commands: ${cmdNames().join(" ")}
`;
}

export function scriptFor(shell: string): string | null {
  return shell === "bash" ? bashScript() : shell === "zsh" ? zshScript() : shell === "fish" ? fishScript() : shell === "powershell" || shell === "pwsh" ? pwshScript() : null;
}
export const INSTALL_HELP = `Turn on tab completion for syok (it completes commands, flags, model names, skill names, saved chat ids and plugin names):
  bash:        source <(syok completion bash)                       (add this line to ~/.bashrc)
  zsh:         source <(syok completion zsh)                        (add to ~/.zshrc, after compinit)
               or: syok completion zsh > ~/.zfunc/_syok            (and fpath=(~/.zfunc $fpath) before compinit)
  fish:        syok completion fish | source                        (or save it to ~/.config/fish/completions/syok.fish)
  PowerShell:  syok completion powershell | Out-String | Invoke-Expression   (add to your $PROFILE)`;
