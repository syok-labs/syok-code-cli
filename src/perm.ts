// Permission rules: what the agent may do without asking.
import { clampTo, modeFloor } from "./policy.ts";
import { evaluate, commandGlob, type RuleSet } from "./rules.ts";
import { forcedPush, irreversible, type Danger } from "./danger.ts";
export { irreversible } from "./danger.ts";
import { plainParts, wordsOf, writesByOption } from "./cmdscan.ts";
import { secretPath } from "./secrets.ts";
export type Mode = "ask" | "accept-edits" | "plan" | "auto";
export const MODES: Mode[] = ["ask", "accept-edits", "plan", "auto"];
export const PROTECTED = [/(^|\/)\.git\//, /(^|\/)\.github\/workflows\//i,/(^|\/)\.env($|\.)/, /(^|\/)(id_rsa|id_ed25519)/, /\.(pem|key|p12|pfx)$/i, /(^|\/)\.syok\/(permissions|trusted)\.json$/];
export const SECRET_LIKE = /(ghp_[A-Za-z0-9]{20,}|github_pat_[A-Za-z0-9_]{20,}|sk-[A-Za-z0-9_-]{20,}|syk_[A-Za-z0-9]{20,}|AKIA[0-9A-Z]{16}|-----BEGIN [A-Z ]*PRIVATE KEY-----)/;
// Commands that are never run, in any mode.
export const DENY: Array<{ test(cmd: string): boolean }> = [
  { test: (c) => forcedPush(c) }, // every way to write a forced push: --force, -uf, +main, --mirror (see danger.ts)
  /\bsudo\b/, /\brm\s+(-[a-z]*[rf][a-z]*\s+)+(\/|~|\$HOME|\*)(\s|$)/i, /\bmkfs\b/, /\bdd\s+if=/, /:\(\)\s*\{/,
  /\b(curl|wget)\b[^|;]*\|\s*(sudo\s+)?(ba|z)?sh\b/, /\bgit\s+push\b[^;&|]*(--force(?!-if-includes)|\s-f\b)/, /\bchmod\s+-R\s+777\s+\//,
  />\s*\/dev\/(sd|nvme)/, /\b(shutdown|reboot|halt)\b/, /\bgit\s+remote\s+(add|set-url)\b/,
  // Windows (PowerShell and Command Prompt)
  /\bRemove-Item\b[^;&|\n]*-Recurse[^;&|\n]*([A-Za-z]:\\?(\s|$|['"])|\\\*|~|\$env:(USERPROFILE|HOMEPATH|SystemRoot|windir)|\$HOME)/i,
  /\bRemove-Item\b[^;&|\n]*\s[A-Za-z]:\\?(\s|$)[^;&|\n]*-Recurse/i,
  /\b(rd|rmdir)\s+\/s\b[^;&|\n]*\b[A-Za-z]:\\?(\s|$)/i, /\bdel\s+(\/[a-z]\s+)*[A-Za-z]:\\/i,
  /\bFormat-Volume\b/i, /\bformat\s+[A-Za-z]:/i, /\b(Stop-Computer|Restart-Computer)\b/i, /\bSet-ExecutionPolicy\b/i,
  /\b(iwr|irm|Invoke-WebRequest|Invoke-RestMethod|curl|wget)\b[^|;\n]*\|\s*(iex|Invoke-Expression)\b/i,
  /\b(iex|Invoke-Expression)\b[^;\n]*\b(DownloadString|iwr|irm|Invoke-WebRequest)\b/i,
  /\breg\s+(add|delete)\s+"?HK(LM|EY_LOCAL_MACHINE)/i, /\bnet\s+user\b/i, /\bbcdedit\b/i,
];
// Read-only Windows commands (PowerShell and Command Prompt).
export const SAFE_WIN = [/^(Get-ChildItem|Get-Content|Get-Location|Get-Item|Select-String|Test-Path|Write-Output|Write-Host|dir|type|where)(?=\s|$)/i];
// Commands treated as safe (tests, builds, read-only inspection): run without asking in every mode.
export const SAFE = [
  /^(ls|pwd|cat|head|tail|wc|echo|grep|rg|find|git (status|diff|log|show|branch)|which|node -v|python3? --version)(?=\s|$)/,
  /^(npm|pnpm|yarn|bun) (test|run (test|build|lint|check|typecheck|type-check))\b/, /^(npx |bunx )?(tsc|eslint|prettier --check)\b/,
  /^(pytest|python3? -m (pytest|unittest)|go (test|vet)|cargo (test|build|check)|node --test|make (test|check|build))\b/,
];
export interface Settings { allow?: string[]; deny?: string[];
  /** The permission rules of .syok/permissions.json (yours and the project's), set when the settings are loaded (see rules.ts). */
  rules?: RuleSet;
  /** Hold the AI's commands inside the project folder (Linux, Mac): true, or "no-network" to cut the network too. */
  confine?: boolean | "no-network";
  /** Memory across chats (short notes the AI saves and reads back; kept in ~/.syok/memory on this computer): false switches it off. */
  memory?: boolean;
  /** Language helpers (exact definitions, uses and compiler errors): false switches them off; or name your own per language,
   *  for example { "python": { "command": "pylsp" } }. Syok Code never downloads one by itself. See "syok lang". */
  lsp?: false | Record<string, { command: string; args?: string[] } | false>;
  /** Parallel editing: how many workers may change the project at the same time, each in its own copy (default 2, at most 8). 0 or false switches it off. */
  parallel_workers?: number | boolean;
  /** Reasoning effort: low, medium, high or max. Unset sends nothing. The --effort flag and SYOK_EFFORT win over this. */
  effort?: string;
  /** The usage history in ~/.syok/usage (token counts per AI call, never the text): false switches it off. */
  usage_log?: boolean;
  /** Summarize a very long chat that sits idle (interactive chat only): off unless true. */
  idle_compact?: boolean;
  /** Skills the AI may open by itself (it is shown their names and descriptions): false switches that off; /<skill> still works. */
  skills?: boolean;
  /** Custom helpers (.syok/agents and the files of other tools): false switches them off. */
  agents?: boolean;
  /** run_command: default seconds (120) and the most the AI may ask for (600). Hard ceiling 24 hours. */
  timeout_sec?: number; max_timeout_sec?: number;
  /** Web tools (web_search, web_fetch): false switches them off. allow_hosts: sites that may be read without asking (sub-domains included). */
  web?: boolean; allow_hosts?: string[];
  /** Checks after edits: false switches off the syntax check after each edit and the project check before finishing. check_command: your own project check (for example "npm run typecheck"). */
  checks?: boolean; check_command?: string;
  /** Money caps in US dollars (estimates): for one request, and for one day on this computer. A project's can only lower your own. */
  max_task_usd?: number; max_day_usd?: number;
  /** Optional prices in US dollars per million tokens, by a piece of the model or provider name, to show an estimated cost: { "gpt-5": { "in": 1.25, "out": 10 } } */
  prices?: Record<string, { in?: number; out?: number }>;
  /** General terminal mode: not only programming. */
  general?: boolean; hooks?: Record<string, Array<{ match?: string; command: string; timeout_sec?: number }>>; mcpServers?: Record<string, { command?: string; args?: string[]; env?: Record<string, string>; url?: string; headers?: Record<string, string> }> }
/** The mode after the organization's floor (managed settings, see policy.ts): never looser than the floor. Every check below goes through it, so a mode set anywhere else cannot get round the policy. */
export function clampMode(mode: Mode): Mode { return clampTo(mode, modeFloor()) as Mode; }
/** `forChat`: the question may also be answered "yes for this chat". Who asks passes it on; an asker that does not know it ignores it. */
export interface AskMore { forChat?: { label: string; allow(): void } }
export type Asker = (what: string, detail: string, more?: AskMore) => Promise<boolean>;
export function isProtected(rel: string): boolean { return PROTECTED.some((r) => r.test(rel.replace(/\\/g, "/"))); }
// Workflow files (.github/workflows/*.yml|yaml) are protected unless YOU allow them: allow_workflow_edits in your own
// ~/.syok/config.json (syok setup), or --allow-workflow-edits for one run. A project's .syok/settings.json cannot do it.
export const WORKFLOW_FILE = /(^|\/)\.github\/workflows\/[^/]+\.ya?ml$/i;
export const WORKFLOW_WARNING = "WARNING: this file controls what runs in your GitHub Actions and can read your repository secrets.";
export interface WorkflowEdits { /** allow_workflow_edits: true in your own ~/.syok/config.json */ config?: boolean; /** --allow-workflow-edits on the command line for this run */ flag?: boolean; /** the cloud @syok job (GitHub Actions): never */ cloud?: boolean }
/** null when rel is not a workflow file; otherwise whether the edit may happen and whether the user must be asked. */
export function workflowRule(mode: Mode, w: WorkflowEdits | undefined, rel: string): { ok: false; why: string } | { ok: true; ask: boolean } | null {
  if (!WORKFLOW_FILE.test(rel.replace(/\\/g, "/"))) return null;
  if (w?.cloud) return { ok: false, why: "Workflow files are never changed by the cloud @syok job." };
  if (!w?.config && !w?.flag) return { ok: false, why: "Workflow files decide what runs in GitHub Actions. Only the user can allow edits: allow_workflow_edits in their own ~/.syok/config.json (syok setup), or --allow-workflow-edits for one run." };
  if (mode === "plan") return { ok: false, why: "Plan mode: nothing changes until the user approves the plan." };
  if (mode === "auto") return w.flag ? { ok: true, ask: false } : { ok: false, why: "In auto mode nobody is asked, so workflow edits need --allow-workflow-edits on the command line for this run; the saved setting alone is not enough." };
  return { ok: true, ask: true };
}
/** "" when rel may be edited (allowEdit still decides about asking), otherwise the error for the AI. */
export function editBlocked(mode: Mode, w: WorkflowEdits | undefined, rel: string): string {
  const r = workflowRule(mode, w, rel);
  if (r) return r.ok ? "" : `Error: ${rel} is protected and cannot be changed. ${r.why}`;
  return isProtected(rel) ? `Error: ${rel} is protected and cannot be changed.` : "";
}
/** "deny": never runs. "safe": only reads, tests or builds, so nobody is asked. "other": the user decides.
 *  A command is safe only when every part of it is one of the commands above AND it cannot do more than those words say: a single &,
 *  $( ), backticks, grouping, a redirect into a file, or an option that writes or runs something (find -delete, git branch -D) makes it "other". */
export function checkCommand(cmd: string, s: Settings = {}, platform: string = process.platform): "deny" | "safe" | "other" {
  const c = cmd.trim();
  if (DENY.some((r) => r.test(c)) || (platform !== process.platform && forcedPush(c, platform === "win32")) || (s.deny || []).some((p) => c.includes(p))) return "deny";
  const parts = plainParts(c, platform === "win32");
  const mine = (p: string) => (s.allow || []).some((a) => p.startsWith(a));
  const ok = (p: string) => mine(p) || ((SAFE.some((r) => r.test(p)) || SAFE_WIN.some((r) => r.test(p))) && !writesByOption(wordsOf(p)));
  return parts?.length && parts.every(ok) && !irreversible(c, platform).length ? "safe" : "other";
}
/** Starts the question about a command that cannot be undone. A question with this text is asked even when a rule would skip it. */
export const UNDO_WARNING = "WARNING: this cannot be undone, not even with /undo.";
/** The commands in this line that cannot be undone and that YOUR OWN rules (~/.syok/permissions.json, "allow") do not name. A project's rule,
 *  a blanket rule ("run_command", "run_command:git *") and the "allow" list of a settings.json do not count. */
export function undoStops(cmd: string, s: Settings = {}, platform: string = process.platform): Danger[] {
  const mine = (s.rules?.allow || []).filter((r) => r.source === "user" && r.pattern && r.tool.split("|").some((t) => /^(Bash|run_command|bg_start|job_start|pty_start)$/.test(t)));
  return irreversible(cmd, platform).filter((d) => !mine.some((r) => (r.pattern!.split(/[*?]/)[0].trim() + " ").startsWith(d.name + " ") && commandGlob(r.pattern!).test(d.command)));
}
export const undoQuestion = (d: Danger[]) => `${UNDO_WARNING} It would remove ${[...new Set(d.map((x) => x.what))].join(", and ")}.`;
export const undoRefusal = (d: Danger[]) => `${d.map((x) => "`" + x.command.slice(0, 120) + "`").join(" and ")} cannot be undone (it would remove ${[...new Set(d.map((x) => x.what))].join(", and ")}), so Syok Code does not run it by itself in auto mode. Do not look for another way to do the same thing: tell the user. They can run it in their own terminal, or allow it by adding ${d.map((x) => `"run_command:${x.name}*"`).join(", ")} to "allow" in their own ~/.syok/permissions.json.`;
export async function allowEdit(mode: Mode, ask: Asker, rel: string, preview: string, w?: WorkflowEdits) {
  mode = clampMode(mode);
  if (mode === "plan") return false;
  const r = workflowRule(mode, w, rel); // asked every time in ask and accept-edits, with the warning above the diff
  if (r) return r.ok && (!r.ask || ask("edit " + rel, WORKFLOW_WARNING + "\n" + preview));
  return mode === "ask" ? ask("edit " + rel, preview) : true;
}
// "Yes for this chat": kept in memory only, never written to disk, forgotten when another chat is opened.
const chatYes = new Set<string>();
export function forgetChatYes(): void { chatYes.clear(); }
/** Programs that only start something else, run text as code, or remove files: a yes for one of their lines would cover far more than it shows. */
const NEVER_CHAT = /^(sh|bash|zsh|dash|ksh|fish|cmd|powershell|pwsh|eval|source|\.|exec|sudo|doas|su|env|xargs|parallel|nohup|timeout|time|nice|setsid|stdbuf|watch|ssh|command|builtin|start|iex|invoke-expression|rm|del|erase|rd|rmdir|unlink|shred|remove-item|ri|busybox|toybox|docker|podman|nerdctl|kubectl|oc|chroot|flock|strace|ltrace|gdb|script|expect|at|batch|wsl|runas|unshare|nsenter|firejail|bwrap|systemd-run|tmux|screen|osascript|find|awk|gawk|mawk|sed)(\.exe|\.cmd|\.bat)?$/i;
/** Second words that start another program or run text ("npm exec", "poetry run", "deno eval"), or change what later commands do ("git config"). */
const NEVER_SECOND = /^(exec|exec:.*|run|run-script|rum|urn|dlx|x|eval|e|shell|sh|tool|tools|with|do|start|config|set|c|bisect|submodule|filter-branch|filter-repo|rebase|difftool|mergetool|reset|checkout|restore|switch|clean|alias)$/i;
/** The one exception: a script the project names itself ("npm run lint"). The script's name is then part of the yes. */
const SCRIPTS = /^(npm|pnpm|yarn)(\.cmd|\.exe)?$/i;
/** The program and the word after it, when "yes for this chat" may be offered for this command; null for every case where it may not:
 *  cannot be undone, a forced push, workflow or secrets files, a compound or redirected command, and options that hide what runs. */
export function chatKey(cmd: string, platform: string = process.platform): { key: string; label: string } | null {
  const c = cmd.trim(), win = platform === "win32";
  if (!c || /[\n\r]/.test(c) || forcedPush(c, win) || irreversible(c, platform).length) return null;
  const bare = c.replace(/'[^']*'|"(?:\\.|[^"\\])*"/g, "q"); // what is outside quotes
  if (/[;&|<>`(){}]|\$\(/.test(bare)) return null;
  const parts = plainParts(c, win); if (parts?.length !== 1) return null;
  const words = wordsOf(parts[0]), [prog, first] = words;
  if (!prog || prog.live || first?.live || /=/.test(prog.text) || NEVER_CHAT.test(prog.text.split(/[\\/]/).pop()!) || first?.text.startsWith("-") || writesByOption(words)) return null;
  const all = c.replace(/["'\\]/g, "").replace(/\*|\?|\[|\]/g, "");
  if (/\.github([\/]+workflows|\b)/i.test(c.replace(/\\/g, "/")) || /\.git\/|\.syok[\\/]/i.test(c) || [c, all].some((t) => t.split(/[\s=:<>,]+/).some((x) => x && secretPath(x.replace(/^["']|["']$/g, ""))))) return null;
  const name = prog.text.split(/[\\/]/).pop()!, script = SCRIPTS.test(name) && /^run(-script)?$/.test(first?.text ?? "") ? words[2] : undefined;
  if (script) { // options of npm itself ("--script-shell") may start something else; what follows " -- " goes to the script
    const end = words.findIndex((w) => w.text === "--"), own = words.slice(2, end < 0 ? undefined : end);
    if (script.live || !/^[\w:.@/-]+$/.test(script.text) || own.some((w) => w.live || w.text.startsWith("-"))) return null;
    return { key: JSON.stringify([prog.text, first!.text, script.text]), label: `${prog.text} ${first!.text} ${script.text}` };
  }
  if (first && NEVER_SECOND.test(first.text)) return null;
  const key = JSON.stringify([prog.text, first?.text ?? ""]);
  return { key, label: first ? `${prog.text} ${first.text} …` : prog.text };
}
/** `approved`: the user has just said yes to this very command, with the warning in front of them. */
export async function allowCommand(mode: Mode, ask: Asker, cmd: string, s: Settings, approved = false) {
  mode = clampMode(mode);
  const k = checkCommand(cmd, s);
  if (evaluate(s.rules, "run_command", { command: cmd }, ".").decision === "deny") return { ok: false, why: "That command is blocked by a permission rule in .syok/permissions.json." };
  if (k === "deny") return { ok: false, why: "That command is blocked by Syok Code's safety rules." };
  if (mode === "plan") return k === "safe" ? { ok: true, why: "" } : { ok: false, why: "Plan mode: only read-only commands run. Finish with your plan; the user approves it before anything changes." };
  const gone = approved ? [] : undoStops(cmd, s);
  if (gone.length && mode === "auto") return { ok: false, why: undoRefusal(gone) };
  if (gone.length) return (await ask("run command", undoQuestion(gone) + "\n" + cmd)) ? { ok: true, why: "" } : { ok: false, why: "The user did not allow this command." };
  if (mode === "auto" || k === "safe") return { ok: true, why: "" };
  // an organization that wants every command asked, or a rule that says "ask" for this one, is not answered once for all
  const chat = modeFloor() === "ask" || evaluate(s.rules, "run_command", { command: cmd }, ".").decision === "ask" ? null : chatKey(cmd);
  if (chat && chatYes.has(chat.key)) return { ok: true, why: "" };
  return (await ask("run command", cmd, chat ? { forChat: { label: chat.label, allow: () => { chatYes.add(chat.key); } } } : undefined)) ? { ok: true, why: "" } : { ok: false, why: "The user did not allow this command." };
}
