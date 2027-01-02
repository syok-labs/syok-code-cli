#!/usr/bin/env bun
import "./start-clean-run.ts"; // first: nothing below may read a setting that a project folder put there
import { createInterface } from "node:readline/promises";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { VERSION } from "./version.ts";
import { join, resolve } from "node:path";
import { runAgent, askModel, size, type Msg , emptyUsage, mergeUsage, describeUsage, estimateCost, money, costReport, type Result } from "./agent.ts";
import { setProjectCaps, withTask, moneyStop, moneyWords, todayLine } from "./usage.ts";
import { makeCtx, undoAll } from "./tools.ts";
import { diffView } from "./readfirst.ts";
import { colorize } from "./diff.ts";
import { startMcp } from "./mcp.ts";
import { buildTask, KINDS, type Kind } from "./tasks.ts";
import { READONLY, syncSandbox } from "./tools.ts";
import { pickProfile } from "./profiles.ts";
import { MODES, type Mode, type AskMore, SECRET_LIKE, forgetChatYes } from "./perm.ts";
import { loadSkills, preview, buildSkillTask, uniqueSkills, skillLabel, type Skill } from "./skills.ts";
import { currentShell } from "./shell.ts";
import { newSessionId, saveSession, loadSession, describeSessions, healMessages, describeOpen, CARRY_ON, type OpenRun } from "./session.ts";
import { markRunning, clearRunning, chatSessionsCommand, describeAll } from "./sessions-view.ts";
import { takeCheckpoint, rewindTo, describeCheckpoints, type Checkpoint } from "./checkpoint.ts";
import { undoNote } from "./snapshot.ts";
import { loadCommands, renderCommand, describeCommands } from "./commands.ts";
import { getSkill } from "./skillget.ts";
import { addPlugin, removePlugin, listPlugins, describePlugins, pluginSettings } from "./plugins.ts";
import { extractImages } from "./image.ts";
import { summarizeHistory } from "./compactor.ts";
import { proofLines, proofMarkdown, ProofLog, type Proof } from "./proof.ts";
import { idleCompactor, idleCompactOn, idleMinChars } from "./idle-compact.ts";
import { reviewTask, openPr, realRun } from "./pr.ts";
import { sandboxCall, sandboxExec, sandboxPut } from "./sandbox.ts";
import { runJobRunner, describeJobs, jobLog, stopJob, listJobs } from "./jobs.ts";
import { selfUpdate, sha256 } from "./update.ts";
import { cleanupParallel } from "./parallel.ts";
import { renderTodos } from "./todo.ts";
import { loadSteering, listSteering, initSteering } from "./steering.ts";
import { addSchedule, listSchedules, removeSchedule, runSchedule, validateScheduleName, parseShortcut } from "./schedule.ts";
import { policyStop } from "./policy.ts";
import { loadWorkflows, describeWorkflows, outlineWorkflow, validateWorkflow, runWorkflow, initWorkflow } from "./workflow.ts";

const SPEC_DIR = ".syok/specs";

// A failure that reaches the top (a refused AI call, a dropped connection) ends in one plain line and exit code 1: never a page of
// minified source, a stack trace or Bun's crash notes (seen live on a Syok Bot computer, 4 Dec 2026). SYOK_DEBUG=1 keeps the stack.
const plainFail = (e: any) => { if (streamOpen && !streamDone) { try { emit({ type: "result", text: "", stats: null, exit: 1 }); } catch {} streamDone = true; } _plainFail(e); };
const _plainFail = (e: any) => { if (process.env.SYOK_DEBUG === "1") console.error(e); else console.error("error: " + String(e?.message ?? e).split("\n")[0] + noteOnExit()); process.exit(1); };
let noteOnExit = (): string => ""; // set once a task runs: what it had changed, and how to carry on
process.on("uncaughtException", plainFail);
process.on("unhandledRejection", plainFail);

function arg(n: string, d = "") { const i = process.argv.indexOf(n); return i >= 0 && process.argv[i + 1] ? process.argv[i + 1] : d; }
const has = (n: string) => process.argv.includes(n);
const OUT_FORMAT = arg("--output-format", "text");
if (!["text", "json", "stream-json"].includes(OUT_FORMAT)) { console.error(`Unknown --output-format "${OUT_FORMAT}". Use text, json or stream-json.`); process.exit(2); }
const JSON_OUT = has("--json") || OUT_FORMAT === "json";
// stream-json: one JSON object per line on stdout while the run happens; every human line goes to stderr instead.
const STREAM = has("--stream-json") || OUT_FORMAT === "stream-json";
const emitRaw = process.stdout.write.bind(process.stdout);
if (STREAM) { console.log = (...a: any[]) => console.error(...a); }
let streamOpen = false, streamDone = false;
const redactStream = (v: any): any => { const key = process.env.SYOK_API_KEY || ""; const f = (s: string) => { let t = s.replace(new RegExp(SECRET_LIKE.source, "g"), "[redacted]"); if (key.length >= 8) t = t.split(key).join("[redacted]"); return t; }; const walk = (x: any): any => typeof x === "string" ? f(x) : Array.isArray(x) ? x.map(walk) : x && typeof x === "object" ? Object.fromEntries(Object.entries(x).map(([k, y]) => [k, walk(y)])) : x; return walk(v); };
const emit = (o: any) => { if (STREAM && !streamDone) emitRaw(JSON.stringify(redactStream(o)) + "\n"); };
function readJson(p: string) { try { return JSON.parse(readFileSync(p, "utf8")); } catch { return {}; } }
// A project's money caps count for every command, trusted folder or not: they can only lower your own.
setProjectCaps(readJson(join(resolve(arg("--cwd", process.cwd())), ".syok", "settings.json")));
const HELP = `Syok Code (command line)
First time? Run: syok login   (signs in through your browser: nothing to copy or paste), then syok setup for your everyday choices
Usage:
  syok                       chat in the current folder
  syok acp                   run as an ACP agent (stdio JSON-RPC)
  syok -p "fix the failing test"   run one task and print the result
  syok -p "task" --stay            run one task, then stay in the chat
Coding modes (work in 30+ languages, and check their own work):
  syok gen "a function that checks a palindrome" --lang python [--out file]   plain words -> working code
  syok translate utils.py --to go                 same behaviour in another language (new file beside the old one)
  syok debug ["what is wrong"]                    reproduce, find the cause, fix, prove it
  syok explain <file>                             plain-language explanation (read-only)
  syok test <file>                                write and run tests for a file
Skills (instruction files the AI follows, including commands it runs itself):
  syok skills                                  list your skills (.syok/skills, .claude/skills and ~/.syok/skills)
  syok skill add <github-link|owner/repo/path|file>   save a skill into this project
  syok skill <name> "what you want"            run a skill: it shows its commands first, and you still approve each one (or use --mode auto)
Steering files (markdown files that give the AI lasting knowledge about a project):
  syok steering                                list all steering files (scope, inclusion mode, size)
  syok steering init                           ask the AI to write three short files from what it sees in the project: product.md, tech.md, structure.md in .syok/steering (never overwrite an existing file; improve it instead)
Web (the AI can look things up; in ask mode you approve the first search and each new site):
  --no-web                                     switch web_search and web_fetch off   (or "web": false in .syok/settings.json)
  "allow_hosts": ["python.org"]                in .syok/settings.json: sites that may be read without asking
  EXA_API_KEY=...                              optional: your own Exa key for a more reliable search
Heavy jobs on a rented cloud computer (your own Modal account; billed to you per second while it is on):
  syok run --on modal -- python train.py       send this folder, run the command there, show its output live, switch the computer off
     --gpu T4|L4|A10|A100   --image python:3.12-slim   --timeout 60 (minutes, at most 1440)   --cpu 4   --memory 8192 (MB)
     --out results          bring the folder "results" back into this project when it ends
     --no-upload            do not send this folder      --detach   leave it running and come back later
     (being tested, not switched on yet: --on codespace --codespace <name> runs it on your own GitHub Codespace)
  syok remote                                  list detached runs
  syok remote logs <n> [--tail 200]            see the output of a detached run
  syok remote stop <n>                         bring back results and switch its computer off
Checks after edits (on by default):
  every edit is followed by a fast syntax check of that file; before finishing, the project's own check runs once
  (the "typecheck", "check" or "lint" script in package.json, cargo check, or go vet) and failures go back to the AI to fix
  --no-checks                                  switch both off   (or "checks": false in .syok/settings.json)
  "check_command": "npm run typecheck"         in .syok/settings.json: your own project check
Usage: after each task you see tokens in and out and which provider answered; /usage shows the session total.
  syok trust [folder] [--revoke|--list]       trust (or stop trusting) a project folder so its hooks, tool servers and allow rules load; --trust trusts it for one run
  syok policy check <file>                     check a managed-settings file: prints each problem, exit code 2 if any
  syok policy [--json]                         your organization's managed settings in force on this computer, and where they come from
  syok usage [--days 30|--all] [--by day|model|project] [--json]   everything used before, kept on this computer (token counts only)
  "prices": { "gpt-5": { "in": 1.25, "out": 10 } }   in .syok/settings.json: US dollars per million tokens, for a cost estimate
  "max_task_usd": 0.5, "max_day_usd": 5   in ~/.syok/config.json: stop before the next AI call once the estimate reaches this (a project can only lower them)
GitLab: the same, from GitLab CI (pipeline variable SYOK_TASK, or a merge request note forwarded with SYOK_NOTE):
  syok gitlab-ci [--force] [--minutes N] [--file F]   write .gitlab-ci.yml (or F) with the "syok" job and show the variables to add
GitHub: let people write "@syok <what to do>" in issues and pull requests (runs in GitHub Actions, on your Syok key):
  syok github-action [--force] [--minutes N]   write .github/workflows/syok.yml into this project and show the two secrets to add
                                               (N = how long a job may run, 10 to 350 minutes; default 30)
  syok hub init [--force] [--with-action]     copy the chat/web hub and a deploy workflow into this project (always-on agent)
    syok schedule add <name> --prompt "text" (--cron "0 9 * * 1" | --hourly | --daily 09:00 | --weekly mon 09:00)   add a scheduled task
    syok schedule list                                            list all scheduled tasks
    syok schedule remove <name> [--yes]                          remove a scheduled task
    syok schedule run <name>                                     run a scheduled task now
Workflows: multi-step runs with review loops and a gate (syok workflow):
  syok workflow list                           list all workflows
  syok workflow show <name>                    show the steps of a workflow
  syok workflow validate <name>                check a workflow JSON file
  syok workflow run <name> "task text"         run a workflow with the given task
  syok workflow init <name> "description"      create a starter workflow file
  A step is an agent, a loop, a gate (command) or a wait: {"id":"w","wait":{"seconds":30}} | {"minutes":2} | {"until_file":"out.txt","timeout_sec":300} | {"until_command":"curl -sf localhost:3000","timeout_sec":120}
Checking your setup:
  syok login                                   sign in through your browser (works on remote computers too); syok logout removes the sign-in here
  syok setup                                   a few questions, asked once: address, key, how much it asks, model, web, confinement, checks, parallel workers, memory, workflow edits
  syok setup --show | --reset                  see your saved choices | forget them (address and key stay)
  syok computer connect                        link this computer to your Syok Bot: open the link shown, press Allow; syok computer shows the state, disconnect forgets it
  syok computer start [--cwd folder]           links it if needed, then while open: show each command your Bot sends and ask before running it (--timeout seconds; Ctrl+C stops)
  syok guidance [--save]                       the Syok Bot guidance file (names, limits, always-ask rules); --save writes syok-bot-guidance.md here
  syok codegraph add | remove | status         optional local code index (CodeGraph): add it, remove it with its indexes, or see if it is on
  syok mcp                                     list the hosted tool servers of this project and whether you are signed in
  syok mcp login <name> | logout <name>        sign in to a hosted tool server through your browser | forget the pass (--no-browser: only print the address)
  syok memory sync                             copy the notes to and from your private git repository ("memorySyncRepo" in ~/.syok/settings.json); newest file wins, secrets are skipped
  syok tabs                                    several chats in one plain terminal: list, open by number, new, close
  syok --voice                                 speak your message (needs sox/arecord/ffmpeg and whisper.cpp or whisper; nothing is uploaded); in chat: /voice
  syok memory | memory forget p2 | memory clear   the notes kept between chats: show them, remove one, remove all (in chat: /memory). --no-memory switches it off for one run
  syok lang                                    language helpers for this project: which are found, and the one line that installs a missing one
  syok doctor                                  check the address, the key, a real AI answer and the programs Syok Code uses
  syok completion <bash|zsh|fish|powershell>   print the tab-completion script for your shell (run it with no shell to see how to turn it on)
Spec-driven development (spec mode):
  syok spec "idea" [--name slug] [--design-first] [--quick] [--force]   create a feature spec (requirements, design, tasks)
  syok spec bug "description" [--name slug] [--quick]                  create a bugfix spec (bugfix, design, tasks)
  syok spec list                                                list all specs with progress
  syok spec show <slug>                                          show paths and task progress for a spec
  syok spec run <slug> [--task 1.2 | --all]                        run a task through the AI
                                                                 (--all: tasks with "depends: 1.1, 2" run in waves, a wave in parallel; --dry-run prints the plan)
  syok spec props <slug> [--check]                               write property tests from design.md; --check lists the properties without a test
  syok spec analyze <slug> [--ai]                                 analyze spec for problems
Updating:
  syok --version                               show which version this is (also: syok version, syok -V)
  syok update                                  get the newest Syok Code (checked before it replaces anything)
Saved jobs (long scripts that keep running after you exit; the AI starts them with job_start):
  syok jobs                                    list them          syok logs <n> [--tail 4000]   read the end of the log
  syok stop <n>                                stop one           (files live in .syok/jobs/<n>/)
Codespace link (lets the Syok website run commands in your own GitHub Codespace):
  syok bridge                                  start the small command server (a Codespace from the Syok template does this by itself)
  syok pair <code>                             link this Codespace to your Syok account with the one-time code shown in Syok
  syok unpair                                  make a new secret, so the old link stops working
Chats, plans and checkpoints:
  syok --continue | --resume [number|id]   pick up a saved chat (every chat is saved in .syok/sessions); syok sessions lists them
  --mode plan           planning only: it explores and writes a plan, and nothing changes until you approve
  In chat: /plan <task>  /compact [focus]  /todo  /resume [n]  /sessions [n|new|close n]  /voice  /checkpoint [name]  /checkpoints  /rewind [n]  /init  /image <file> <question>  (or write @shot.png in a message)
Your own helpers (custom agents):
  .syok/agents/<name>.md   a helper with its own instructions and tools ("tools: read, search" makes it read-only); syok agents lists them
  files made for Claude Code (.claude/agents) and GitHub Copilot (.github/agents/*.agent.md) are used as they are
Your own commands and plugins:
  .syok/commands/<name>.md becomes /<name> ($ARGUMENTS = what you type after it); syok commands lists them
  syok plugin browse [word]                    the Syok plugin list, with the ones that fit this project first and why
  syok plugin find "what you need"             say it in your own words; the AI picks from the list
  syok plugin add <name>                       install one from the list (checked against its reviewed fingerprint)
  syok plugin add <owner/repo|folder> | list | remove <name>      bundles of skills, commands and hooks
  syok plugin add <owner/repo>                 a Claude Code plugin marketplace (for example terrylica/cc-skills): lists its plugins
  syok plugin add <owner/repo> <name> [...]    installs those plugins from it (add @tag to pin a version; --with-hooks to switch hooks on)
  syok plugin hooks <name> on|off              switch a plugin's hooks and tool servers on or off
GitHub:
  syok review <pull request number or link> [--comment]   read-only review of a pull request (needs the gh program)
  syok cloud "what to do next"                              hand your work to GitHub's cloud: pushes it to a branch, opens a draft pull request and starts the @syok job there (asks first; in chat: /cloud <what to do>)
  syok pr "title"                                          commit your changes to a branch, push it and open a pull request (asks first)
Confinement: every command the AI runs is held inside the project folder by the operating system.
  Linux and Mac: ON by default. Commands may read the computer but write only in the project and the temporary folder; folders with keys
    (.ssh, .aws...) cannot be read, and a command cannot find your keys by looking at other running programs.
    --no-confine switches it off for one run (for example for Docker); "syok setup" changes your everyday choice.
    --confine-no-network   also no network.   Linux needs the program bubblewrap; Mac uses the built-in sandbox-exec.
    If it cannot work on this computer, Syok Code says so once and carries on; with --confine it stops instead.
  Windows: --confine gives write protection: commands can change files only in the project. They can still read other files.
    It marks the project folder for this; "syok confine undo" removes the mark. Inside WSL you get the full Linux kind.
Isolation: dangerous commands are always blocked. For real isolation use the Daytona sandbox:  syok sandbox start owner/repo | status | stop   then add --sandbox
  With --sandbox, commands run in the sandbox's copy of your GitHub repository and every file the AI edits is copied there too.
  The sandbox starts from what is on GitHub, so push your own uncommitted changes first if the commands need them.
Scripts and CI: syok -p "task" --json   or pipe the task in:  echo "task" | syok -p -
Options:
  --cwd <folder>        project folder (default: current folder)
  --model <name>        model or preset (default: syok-coder; syok-auto = general routing)
  --mode <ask|accept-edits|plan|auto>   ask = ask before edits and commands (default; answer "a" to allow that command for this chat)
                        accept-edits = edit freely, ask before other commands
                        auto = run everything except blocked commands
  --profile <name>      tuning profile from profiles.json
  --max-steps <n>       stop after n steps
  --stop-by <time>      stop on its own at this time (seconds since 1970; or set SYOK_STOP_BY), keeping the work so far:
                        a job in GitHub Actions uses it to hand over before the runner's time limit
  --effort <level>      how hard the AI thinks: low, medium, high or max (also SYOK_EFFORT, or "effort" in settings; unset sends nothing)
  --stats-file <path>   write the run log (tool calls, refused re-reads, compactions, failed edits, test runs, end reason) there as JSON
  --workers <n>         parallel editing: how many workers may change the project at once, each in its own copy (default 2, at most 8, 0 = off).
                        Needs a git project. You are asked before they start; their changes are joined into your folder and /undo takes them back.
                        "parallel_workers": 3 in .syok/settings.json makes it the default
  --allow-workflow-edits   for this run, let the AI edit .github/workflows/*.yml: asked before each edit (with a warning),
                        or without asking in --mode auto. Ignored inside GitHub Actions. "syok setup" can switch on the asking kind for good
  --general             general terminal mode: not only programming (scripts, data, system tasks, automation)
  --timeout <sec>       default time limit for one command (default 120)
  --max-timeout <sec>   the most one command may run (default 600, up to 86400); longer work belongs in a saved job
  --no-stream           wait for the full answer instead of showing it as it is written
  --json                print the result as JSON (for tests and scripts)
  --output-format <text|json|stream-json>   text is the default; json = --json; stream-json (or --stream-json) prints one JSON event per line
                        while the run happens (start, text, tool_call, tool_result, proof, result); all human text goes to stderr
Setup: run "syok setup". (Or set SYOK_BASE_URL, the Base URL from Syok, Home, API Keys, and SYOK_API_KEY, a syk_ key made on that page;
or put {"base":"...","key":"..."} in ~/.syok/config.json.)
In chat: /skills  /skill <name> <task>  (or /<name> <task>)  /gen /translate /debug /explain /test (same as above)  /diff (every change so far, risky files first)  /undo  /mode <m>  /model <m>  /effort [level]  /jobs  /usage (tokens and providers this session)  /help  /exit
Extras (in <project>/.syok/settings.json):
  "hooks": { "PreToolUse": [{"match":"edit_file|write_file","command":"./check.sh"}], "PostToolUse": [...], "Stop": [{"command":"npm test"}], "FileSaved": [{"match":"edit_file|write_file","type":"prompt","prompt":"Review {{path}}"}] }
      your command gets the event as JSON on its input; exit code 2 blocks the action (or sends the message back to the AI for Stop)
  "mcpServers": { "name": { "command": "node", "args": ["server.js"] } }   local tool servers (MCP over stdio)
  "mcpServers": { "name": { "url": "https://tools.example.com/mcp", "headers": { "Authorization": "Bearer \${MY_KEY}" } } }   hosted tool servers (MCP over HTTP); \${MY_KEY} is read from your environment
  "mcpServers" can also go in ~/.syok/config.json: your own tool servers, in every project (a project's server with the same name wins)
  "allow": ["npm run"], "deny": ["curl"]    command prefixes to always allow / block
The AI can also delegate to helper agents (read-only explorers run in parallel) and run background jobs (dev servers).`;
if (["--version", "-V", "version"].includes(process.argv[2] ?? "")) { console.log("Syok Code " + VERSION); process.exit(0); }
if (has("--help") || has("-h")) { console.log(HELP); process.exit(0); }
if (process.argv[2] === "__complete") { const SC = await import("./shellcomp.ts"); console.log(SC.candidates(process.argv.slice(3), resolve(process.env.SYOK_COMPLETE_CWD || process.cwd())).join("\n")); process.exit(0); } // hidden: the completion scripts call this
if (process.argv[2] === "completion") {
  const SC = await import("./shellcomp.ts"); const shell = process.argv[3] ?? ""; const script = SC.scriptFor(shell);
  if (script) { process.stdout.write(script); process.exit(0); }
  if (shell) { console.error(`Unknown shell "${shell}". Use bash, zsh, fish or powershell.\n${SC.INSTALL_HELP}`); process.exit(2); }
  console.log(SC.INSTALL_HELP); process.exit(0);
}
if (process.argv[2] === "skill" && process.argv[3] === "add") {
  // Adding a skill only copies files: no address, key or sign-in is needed for it. Your organization's policy counts as everywhere.
  { const P = await import("./policy.ts"); const bad = P.fatalText() || P.keySourceProblem(); if (bad) { console.error(bad); process.exit(2); } }
  const r = await getSkill(resolve(arg("--cwd", process.cwd())), process.argv.slice(4).filter((x, i, all) => !x.startsWith("--") && all[i - 1] !== "--cwd")[0] || "");
  console.log(r.message); process.exit(r.ok ? 0 : 2);
}
if (["plugin", "plugins", "sessions", "tabs", "commands"].includes(process.argv[2] ?? "")) {
  const here = resolve(arg("--cwd", process.cwd())); const sub0 = process.argv[2]; const a = process.argv.slice(3).filter((x, i, all) => !x.startsWith("--") && !["--cwd", "--model"].includes(all[i - 1] ?? ""));
  if (sub0 === "sessions") console.log(describeAll(here));
  else if (sub0 === "tabs") await (await import("./sessions-view.ts")).tabsCommand(here, { exec: process.execPath, script: process.argv[1] || "" });
  else if (sub0 === "commands") console.log(describeCommands(loadCommands(here)));
  else if (a[0] === "browse" || a[0] === "find") {
    // The curated list on syok-ai.com: matched to this project (browse), or to what you say you need (find).
    const L = await import("./plugin-list.ts");
    try {
      const { index, note } = await L.loadIndex(); const facts = L.projectFacts(here), inst = L.installedVersions(here);
      if (a[0] === "browse") console.log(L.describeBrowse(L.rank(index, facts, inst, a.slice(1).join(" ")), a.slice(1).join(" "), note));
      else {
        const need = a.slice(1).join(" ").trim(); if (!need) { console.error('Say what you need, in your own words:  syok plugin find "write tests for my code"'); process.exit(2); }
        const S = await import("./setup.ts"); const c = S.readConfig(); const b = process.env.SYOK_BASE_URL || String(c.base || ""), k = (process.env.SYOK_API_KEY || String(c.key || "")).trim();
        const { askModel } = await import("./agent.ts");
        const r = await L.findPlugins(index, need, facts, b && k ? { ask: (p) => askModel(b, k, arg("--model", S.cleanDefaults(c.defaults).model || "syok-coder"), p) } : {});
        console.log(L.describeFind(index, need, r, inst) + (note ? "\n" + note : ""));
      }
    } catch (e: any) { console.error(e.message); process.exit(1); }
  }
  else if (a[0] === "add" && (await import("./policy.ts")).pluginAddProblem(a[1] || "")) { console.log("Plugin " + (await import("./policy.ts")).pluginAddProblem(a[1] || "")); process.exit(2); } // managed settings: allowed plugin sources
  else if (a[0] === "add" && /^[a-z0-9][a-z0-9-]*$/.test(a[1] || "") && !existsSync(resolve(a[1]))) {
    // A plain name: from the curated list. (owner/repo and folders go the other way, below.)
    const L = await import("./plugin-list.ts");
    const r = await L.installFromList(here, a[1], { confirm: process.stdin.isTTY ? async (q) => { const rl2 = (await import("node:readline")).createInterface({ input: process.stdin, output: process.stdout }); const ans = await new Promise<string>((ok) => rl2.question(q + " [y/N] ", ok)); rl2.close(); return /^y(es)?$/i.test(ans.trim()); } : undefined });
    console.log(r.message); process.exit(r.ok ? 0 : 2);
  }
  else if (a[0] === "add") {
    // A Claude Code marketplace (.claude-plugin/marketplace.json): list it, or install the named plugins from it.
    // Anything else is one plugin (a GitHub repository or a folder).
    const M = await import("./marketplace.ts");
    const confirm = process.stdin.isTTY ? async (q: string) => { const rl2 = (await import("node:readline")).createInterface({ input: process.stdin, output: process.stdout }); const ans = await new Promise<string>((ok) => rl2.question(q + " [y/N] ", ok)); rl2.close(); return /^y(es)?$/i.test(ans.trim()); } : undefined;
    const deps = { confirm, withHooks: has("--with-hooks") };
    const w = M.parseWhere(a[1] || "", here);
    if (w && (w.where.kind === "github" || existsSync(join(w.where.dir, ".claude-plugin", "marketplace.json")))) {
      const r = await M.installFromMarket(here, a[1], a.slice(2), deps);
      if (!r.notMarket) { console.log(r.message); process.exit(r.ok ? 0 : 2); }
    }
    const r = await addPlugin(here, (a[1] || "").replace(/@[\w./-]+$/, ""));
    let msg = r.message;
    if (r.ok && r.claude && r.name) {
      try { msg = "Added plugin " + r.name + await M.adoptClaudePlugin(join(here, ".syok", "plugins", r.name), { name: r.name, from: a[1] }, deps, a[1]); }
      catch (e: any) { removePlugin(here, r.name); console.log("Not added: " + String(e?.message || e) + "."); process.exit(2); }
    }
    console.log(msg); process.exit(r.ok ? 0 : 2);
  }
  else if (a[0] === "hooks") { const M = await import("./marketplace.ts"); console.log(M.switchHooks(here, a[1] || "", (a[2] || "").toLowerCase() !== "off")); }
  else if (a[0] === "remove") console.log(removePlugin(here, a[1] || "") ? "Removed." : "No such plugin in this project.");
  else console.log(describePlugins(listPlugins(here), (await import("./plugins.ts")).blockedPlugins(here)));
  process.exit(0);
}
if (["bridge", "pair", "unpair"].includes(process.argv[2] ?? "")) {
  // The bridge needs no API key: it only serves commands to a caller that holds its secret.
  const { bridgeCommand } = await import("./bridge.ts");
  process.exit(await bridgeCommand(process.argv.slice(2), { base: process.env.SYOK_BASE_URL || readJson(join(homedir(), ".syok", "config.json")).base || "" }));
}
if (process.argv[2] === "__jobrun") { process.exit(await runJobRunner(process.argv[3] || "")); } // internal: the runner of a saved job
if (process.argv[2] === "update") {
  // Needs no API key. Replaces the installed one-file program after checking the download.
  const self = process.argv[1] || ""; let current = ""; try { current = sha256(readFileSync(self)); } catch {}
  const r = await selfUpdate({ self, current }); (r.ok ? console.log : console.error)(r.message);
  const SC = await import("./start-clean.ts"); if (SC.oldWindowsLauncher(self)) console.log(SC.WINDOWS_AGAIN);
  process.exit(r.ok ? 0 : 1);
}
if (process.argv[2] === "run" || process.argv[2] === "remote") {
  // Remote runs need no Syok key: they use your own cloud account (Modal) straight from this computer.
  const { remoteCommand } = await import("./remote-cli.ts");
  process.exit(await remoteCommand(process.argv.slice(2)));
}
if (["jobs", "logs", "stop"].includes(process.argv[2] ?? "")) {
  // Saved jobs need no API key: they are just files in <project>/.syok/jobs.
  const here = resolve(arg("--cwd", process.cwd())); const sub1 = process.argv[2]; const rest = process.argv.slice(3).filter((x, i, all) => !x.startsWith("--") && !["--cwd", "--tail"].includes(all[i - 1] ?? ""));
  if (sub1 === "jobs") console.log(describeJobs(here));
  else if (!rest[0] || !/^\d+$/.test(rest[0])) { console.error("Use: syok " + sub1 + " <job number>   (syok jobs lists them)"); process.exit(2); }
  else if (sub1 === "logs") { const t = +arg("--tail", "4000") || 4000; console.log(jobLog(here, +rest[0], t)); }
  else console.log(stopJob(here, +rest[0]));
  process.exit(0);
}
const cfg = readJson(join(homedir(), ".syok", "config.json"));
const base = process.env.SYOK_BASE_URL || cfg.base || "", key = String(process.env.SYOK_API_KEY || cfg.key || "").trim(); // a key saved with its line break still works
const { cleanDefaults, applyDefaults } = await import("./setup.ts");
const mine = cleanDefaults(cfg.defaults); // your personal choices from "syok setup"
if (process.argv[2] === "login") {
  // Browser sign-in: no address or key to copy. Works on remote computers too (a Codespace, a server over SSH).
  const { login } = await import("./login.ts");
  const r = await login({ say: (t) => console.log(t), home: homedir() });
  console.log("\n" + r.message);
  if (!r.ok) process.exit(1);
  if (process.env.SYOK_BASE_URL || process.env.SYOK_API_KEY) console.log("Note: SYOK_BASE_URL / SYOK_API_KEY are set on this computer and are used instead of what was just saved, until you remove them.");
  console.log("Next: syok doctor checks that it all works; syok setup saves your everyday choices (it keeps this sign-in).");
  process.exit(0);
}
if (process.argv[2] === "logout") {
  const S = await import("./setup.ts"); const c = S.readConfig(homedir());
  if (!c.key && !c.base) { console.log("Not signed in on this computer."); process.exit(0); }
  delete c.key; delete c.base; delete c.computer; S.writeConfig(homedir(), c);
  console.log("Signed out: the address and the key are removed from this computer. To switch the key off everywhere, revoke it in Syok, Home, API Keys.");
  process.exit(0);
}
if (process.argv[2] === "computer") { // commands your Syok Bot sends to this computer, each one asked (src/computer.ts)
  const { computerCommand } = await import("./computer.ts");
  process.exit(await computerCommand(process.argv.slice(2), { home: homedir(), base, defaults: mine }));
}
if (process.argv[2] === "guidance") { // Y16: the Syok Bot guidance file (same text as the Download in Syok Bot settings)
  const r = await (await import("./guidance.ts")).getGuidance({ saveDir: has("--save") ? resolve(arg("--cwd", process.cwd())) : undefined });
  if (!r.ok) { console.error(r.message); process.exit(1); }
  if (r.file) console.log(r.message); else process.stdout.write(r.text); process.exit(0);
}
if (process.argv[2] === "codegraph") { // Phase 20a: syok codegraph add | remove | status
  const CG = await import("./codegraph.ts"); const S = await import("./setup.ts"); const d = CG.realDeps(homedir()); const cfg = S.readConfig();
  const what = process.argv[3] || "status";
  if (what === "add") { const io = S.terminalIO(); const r = await CG.offerCodeGraph(io, cfg, d); io.close(); if (r.changed) S.writeConfig(homedir(), r.cfg); process.exit(0); }
  if (what === "remove") { const r = CG.removeCodeGraph(cfg, d); if (r.cfg !== cfg) S.writeConfig(homedir(), r.cfg); console.log(r.said.join("\n") || r.left.join("\n")); process.exit(r.left.length ? 1 : 0); }
  console.log(CG.isOurs(cfg.mcpServers?.[CG.SERVER]) ? "CodeGraph is on. Indexed projects: " + (CG.indexedProjects(homedir()).join(", ") || "none yet") : "CodeGraph is off. Add it: syok codegraph add"); process.exit(0);
}
if (process.argv[2] === "setup") {
  // A few questions, asked once. Needs no key: giving one is part of it.
  const S = await import("./setup.ts"); const sroot = resolve(arg("--cwd", process.cwd()));
  if (has("--show")) { console.log(S.describeDefaults(S.readConfig())); process.exit(0); }
  if (has("--reset")) { console.log(S.resetDefaults() ? "Your saved choices are forgotten. The address and the key stay." : "There were no saved choices."); process.exit(0); }
  const { planConfine, probeConfine } = await import("./confine.ts"); const { projectCheck, hasProgram } = await import("./checks.ts"); const { writeWorkflow, WORKFLOW_PATH } = await import("./action.ts");
  let onGithub = false; try { onGithub = /github\.com[:\/]/.test(readFileSync(join(sroot, ".git", "config"), "utf8")); } catch {}
  const requireWin = process.platform === "win32" ? await import("./confine-win.ts") : null;
  const io = S.terminalIO();
  const r = await S.runSetup({
    root: sroot, io, hasProgram, projectCheck: projectCheck(sroot, readJson(join(sroot, ".syok", "settings.json")))?.command || "",
    probe: (network) => { // tried in a throwaway folder, so it also works when setup is run from your home folder
      const scratch = mkdtempSync(join(homedir(), ".syok-setup-try-")); try { const plan = planConfine({ root: scratch, network }); const p = "problem" in plan ? plan.problem : probeConfine(plan); if (process.platform === "win32") { try { (requireWin as any)?.undoWindows?.(scratch, homedir()); } catch {} } return p; } finally { try { rmSync(scratch, { recursive: true, force: true }); } catch {} }
    },
    canAddJob: onGithub && !existsSync(join(sroot, WORKFLOW_PATH)), addJob: () => writeWorkflow(sroot, false),
    login: async (say) => (await import("./login.ts")).login({ say, home: homedir(), save: false }),
    // Phase 20a: the optional CodeGraph offer, in a code project (a git folder) or when it is already on (to keep or remove it).
    codegraph: existsSync(join(sroot, ".git")) || (await import("./codegraph.ts")).isOurs(S.readConfig().mcpServers?.codegraph) ? (await import("./codegraph.ts")).realDeps(homedir()) : undefined,
  });
  io.close();
  for (const n of r.notes) console.log("\nNote: " + n);
  const b2 = process.env.SYOK_BASE_URL || String(r.config.base || ""), k2 = process.env.SYOK_API_KEY || String(r.config.key || ""); // as saved: the doctor names blank space around it
  if (!b2 || !k2) { console.log("\nNot checked yet: the address or the key is still missing. Run syok setup again when you have them."); process.exit(1); }
  console.log("\nChecking that it works...\n");
  const { doctor, describeDoctor } = await import("./doctor.ts");
  const dr = await doctor({ base: b2, key: k2, root: sroot, model: String(r.config.defaults?.model || "syok-coder"), self: process.argv[1] || "" });
  console.log(describeDoctor(dr)); console.log(dr.ok ? "\nReady. Start with: syok" : "\nSaved, but something above needs fixing first. After fixing it, run: syok doctor");
  process.exit(dr.ok ? 0 : 1);
}
if (process.argv[2] === "github-action") {
  // Writes the workflow file that lets people write "@syok ..." in issues and pull requests. Needs no key.
  const { writeWorkflow, parseMinutes } = await import("./action.ts"); const aroot = resolve(arg("--cwd", process.cwd()));
  const mi = process.argv.indexOf("--minutes"); const mn = parseMinutes(mi >= 0 ? process.argv[mi + 1] ?? "" : undefined);
  if ("error" in mn) { console.error(mn.error); process.exit(2); }
  const r = writeWorkflow(aroot, has("--force"), mn.minutes); (r.ok ? console.log : console.error)(r.message); process.exit(r.ok ? 0 : 2);
}
if (process.argv[2] === "hub") {
  // "syok hub init": copies the hub and its deploy workflow into this project (see docs-new/hosted/always-on-agent.md).
  if (process.argv[3] !== "init") { console.error("Usage: syok hub init [--force] [--with-action] [--cwd DIR]"); process.exit(2); }
  const { hubInit } = await import("./hub-init.ts"); const r = hubInit(resolve(arg("--cwd", process.cwd())), has("--force"), has("--with-action")); console.log(r.message); process.exit(r.ok ? 0 : 2);
}
if (process.argv[2] === "gitlab-ci") {
  // Writes a .gitlab-ci.yml job (or, inside GitLab CI, works out the task from the pipeline variables). Needs no key.
  const { gitlabCiMain } = await import("./gitlab.ts");
  process.exit(gitlabCiMain(process.argv.slice(3), { root: resolve(arg("--cwd", process.cwd())), env: process.env, out: (x) => console.log(x), err: (x) => console.error(x) }));
}
if (process.argv[2] === "schedule") {
  const { addSchedule, listSchedules, removeSchedule, runSchedule, confirmationText } = await import("./schedule.ts");
  const sub = process.argv[3];
  if (!sub) { console.log("Usage: syok schedule add|list|remove|run <args>"); process.exit(1); }
  if (sub === "add") {
    const name = arg("--name", process.argv[4]);
    const prompt = arg("--prompt", process.argv[5]);
    const cron: string[] = [];
    if (has("--hourly")) cron.push(...parseShortcut("--hourly"));
    if (has("--daily")) {
      const daily = arg("--daily");
      if (daily) cron.push(...parseShortcut(`--daily ${daily}`));
    }
    if (has("--weekly")) {
      const i = process.argv.indexOf("--weekly");
      if (i >= 0 && i + 2 < process.argv.length) {
        const day = process.argv[i + 1];
        const time = process.argv[i + 2];
        cron.push(...parseShortcut(`--weekly ${day} ${time}`));
      }
    }
    if (has("--cron")) {
      const i = process.argv.indexOf("--cron");
      if (i >= 0 && i + 1 < process.argv.length) {
        const cronArg = process.argv[i + 1];
        cron.push(...parseShortcut(`--cron ${cronArg.replace(/^(["'])(.*)\1$/, "$2")}`));
      }
    }
    if (!name) { console.log("Usage: syok schedule add <name> --prompt \"text\" (--cron \"...\" | --hourly | --daily HH:MM | --weekly day HH:MM)"); process.exit(1); }
    if (!prompt) { console.log("Usage: syok schedule add <name> --prompt \"text\" (--cron \"...\" | --hourly | --daily HH:MM | --weekly day HH:MM)"); process.exit(1); }
    if (cron.length === 0) { console.log("At least one timetable flag is required: --cron, --hourly, --daily, or --weekly."); process.exit(1); }
    const r = addSchedule(name, prompt, cron, has("--force"));
    (r.ok ? console.log : console.error)(r.message); process.exit(r.ok ? 0 : 1);
  }
  if (sub === "list") {
    const r = listSchedules(); (r.ok ? console.log : console.error)(r.message); process.exit(r.ok ? 0 : 1);
  }
  if (sub === "remove") {
    const name = process.argv[4];
    if (!name) { console.log("Usage: syok schedule remove <name> [--yes]"); process.exit(1); }
    if (!has("--yes") && process.stdin.isTTY && confirmationText(name)) {
      const rl2 = createInterface({ input: process.stdin, output: process.stdout });
      const a = (await rl2.question(confirmationText(name))).trim().toLowerCase(); rl2.close();
      if (a !== "y" && a !== "yes") { console.log("Cancelled."); process.exit(1); }
      const r2 = removeSchedule(name, true); (r2.ok ? console.log : console.error)(r2.message); process.exit(r2.ok ? 0 : 1);
    }
    const r = removeSchedule(name, has("--yes"));
    (r.ok ? console.log : console.error)(r.message); process.exit(r.ok ? 0 : 1);
  }
  if (sub === "run") {
    const name = process.argv[4];
    if (!name) { console.log("Usage: syok schedule run <name>"); process.exit(1); }
    const r = runSchedule(name);
    (r.ok ? console.log : console.error)(r.message); process.exit(r.ok ? 0 : 1);
  }
  console.log("Usage: syok schedule add|list|remove|run <args>"); process.exit(1);
}
if (process.argv[2] === "trust") process.exit(await (await import("./trust.ts")).trustCommand(process.argv.slice(3), resolve(arg("--cwd", process.cwd())))); // syok trust [--revoke|--list]
if (process.argv[2] === "action") {
  // Runs inside GitHub Actions (see: syok github-action). A missing key is answered with a comment, so it is handled in there.
  const { runAction, resultLine } = await import("./action.ts"); const aroot = resolve(arg("--cwd", process.cwd()));
  const { actionOptions } = await import("./action.ts");
  const aopt = actionOptions({ settings: readJson(join(aroot, ".syok", "settings.json")), flagModel: arg("--model", ""), flagMaxSteps: arg("--max-steps", ""), log: (x) => console.log(x) });
  const m = aopt.model;
  const followUpM = aopt.followUpModel; // a follow-up job in a chain (2nd or later) uses this model when set
  const stopBy = stopByOf(arg("--stop-by", "") || process.env.SYOK_STOP_BY || "");
  console.log(`(Model: ${m}${followUpM ? " (follow-up jobs: " + followUpM + ")" : ""}; step limit: ${aopt.maxSteps ?? "default"}${aopt.testWorkflow ? "; test workflow: " + aopt.testWorkflow : ""}${aopt.autoContinue ? "; follow-up jobs: up to " + aopt.autoContinue : ""}${aopt.maxCostUsd ? "; cost cap: about $" + aopt.maxCostUsd : ""}${stopBy ? "; stops by " + new Date(stopBy).toISOString() : ""})`);
  // In GitHub's cloud the keys of the job sit in the environment of this program and of the shell that started it. Removing
  // them from the AI's commands is not enough: a command could read them from the list of running programs. So the commands
  // are confined whenever this machine allows it (the workflow file installs what that needs).
  const aforced = (await import("./policy.ts")).confineForced(); // managed settings: required confinement; --no-confine is ignored and a machine that cannot confine stops
  if (!has("--no-confine") || aforced) {
    const { planConfine, probeConfine, setConfine } = await import("./confine.ts");
    const plan = planConfine({ root: aroot, ...(aforced === "no-network" ? { network: false } : {}) }); const problem = "problem" in plan ? plan.problem : probeConfine(plan);
    if (problem && aforced) { console.error("Your organization's policy requires confined commands, and that is not possible here: " + problem); process.exit(2); }
    if (problem) console.log("(Commands are NOT confined on this machine: " + problem.split("\n")[0].slice(0, 200) + " Keys are still removed from the commands' own environment.)");
    else { setConfine(plan as any); console.log(process.platform === "linux" ? "(Commands run confined: they cannot write outside the project or see other programs and their keys.)" : "(Commands run confined: they cannot write outside the project or read folders that hold keys.)"); }
  }
  const st0 = await (await import("./trust.ts")).loadSettings({ root: aroot, action: true, headless: true }); // read once for the job's shared cost cap
  const aiBudget = aopt.maxAiCalls ? { limit: aopt.maxAiCalls, used: 0 } : undefined; // one shared counter for the whole job, helpers included
  const costCap = aopt.maxCostUsd ? { limit: aopt.maxCostUsd, prices: st0.prices, warned: false } : undefined; // one shared money estimate for the whole job, helpers included
  const agentFn = async (task: string, o: { readOnly: boolean; followUp?: boolean; completion?: any; costLimit?: number }) => {
      const st = await (await import("./trust.ts")).loadSettings({ root: aroot, action: true, headless: true, log: () => {} }); const pf = pickProfile(m, undefined, {}); if (aopt.maxSteps) pf.maxSteps = aopt.maxSteps;
      const c = makeCtx(aroot, "auto", async () => false, st, pf);
      c.workflowEdits = { cloud: true }; // the cloud @syok job never edits workflow files, whatever the flags or settings
      c.web = { base, key, exaKey: process.env.EXA_API_KEY || undefined, state: {} };
      if (o.readOnly) c.allowed = READONLY;
      if (aiBudget) c.aiBudget = aiBudget;
      if (costCap) c.costCap = o.costLimit !== undefined && o.costLimit < costCap.limit ? { ...costCap, limit: o.costLimit } : costCap; // a chained job may spend only what is left of the whole chain's cap
      const res = await runAgent({ root: aroot, task, base, key, model: o.followUp && followUpM ? followUpM : m, mode: "auto", settings: st, profile: pf, ctx: c, log: (x) => console.log(x), deadline: stopBy || undefined, jobCheck: !o.readOnly, completion: o.completion, message: task });
      c.bg.stopAll(); c.pty?.stopAll();
      const open = (res.todos || []).filter((x: any) => x.status !== "done").map((x: any) => x.id + ". " + x.text).join("; ");
      if (res.stats) console.log("Run log: " + JSON.stringify(res.stats));
      // The recorded facts go with the AI's words into the comment and the pull request: a warning first, the plain record after.
      const record = proofMarkdown(res.proof); if (record) console.log(proofLines(res.proof).join("\n"));
      return { proof: res.proof, summary: !record ? res.summary : res.proof?.warning ? record + "\n\n" + res.summary : res.summary + "\n\n" + record, stopped: res.stopped, steps: res.steps, touched: res.touched, usageLine: describeUsage(res.usage, st.prices), check: res.check, stats: res.stats, todos: open, completion: res.completion, costUsd: costCap ? estimateCost(res.usage, st.prices) : undefined };
  };
  const taskFile = arg("--task-file", "");
  if (taskFile) {
    // A scheduled task (syok schedule): its prompt is the committed file .syok/schedules/<name>.md. Nothing is pushed or opened here.
    const f = resolve(aroot, taskFile), dir = resolve(aroot, ".syok", "schedules");
    if (!f.startsWith(dir + "/") || !f.endsWith(".md") || !existsSync(f)) { console.error("--task-file must be an existing .md file in .syok/schedules."); process.exit(2); }
    const prompt = readFileSync(f, "utf8").trim().slice(0, 10000);
    if (!prompt) { console.error("The scheduled task's prompt file is empty."); process.exit(2); }
    const out = await agentFn(prompt, { readOnly: false });
    console.log(out.summary || "(no summary)"); console.log("Result: " + (out.stopped || "finished"));
    process.exit(out.stopped === "finished" || out.stopped === "answered" ? 0 : 1);
  }
  const r = await runAction({
    options: { testWorkflow: aopt.testWorkflow, autoContinue: aopt.autoContinue, approveTests: aopt.approveTests, maxAiCalls: aopt.maxAiCalls, maxCostUsd: aopt.maxCostUsd }, run: realRun, log: (x) => console.log(x), env: { ...process.env, SYOK_BASE_URL: base, SYOK_API_KEY: key }, root: aroot,
    agent: agentFn,
  });
  console.log(resultLine(r)); process.exit(r.code);
}
if (process.argv[2] === "acp") {
  // ACP (Agent Client Protocol) server on stdio.
  const { runACP } = await import("./acp.ts");
  await runACP();
  process.exit(0);
}
if (process.argv[2] === "policy" && process.argv[3] === "check") {
  // A linter for a managed-settings file: prints every problem, exit 2 if any, 0 if clean. Needs no key and ignores the active policy.
  const file = process.argv[4] || ""; if (!file || file.startsWith("--")) { console.error("Usage: syok policy check <file>"); process.exit(2); }
  let text = ""; try { text = readFileSync(resolve(file), "utf8"); } catch (e: any) { console.error(`Cannot read ${file}: ${String(e?.code || e?.message || e)}`); process.exit(2); }
  const probs = (await import("./policy.ts")).lintPolicy(text, file);
  if (probs.length) { for (const x of probs) console.log("PROBLEM: " + x); console.log(`${probs.length} problem${probs.length === 1 ? "" : "s"} found in ${file}.`); process.exit(2); }
  console.log(`${file}: no problems found.`); process.exit(0);
}
if (process.argv[2] === "policy") {
  // The managed settings in force (see docs/enterprise/managed-settings.md). Needs no Syok key.
  const P = await import("./policy.ts"); const proot = resolve(arg("--cwd", process.cwd())); const pp = P.activePolicy();
  const sp = readJson(join(proot, ".syok", "settings.json")).prices || cfg.prices;
  if (has("--json")) console.log(JSON.stringify(P.policyJson(pp, { settingsPrices: sp }), null, 2));
  else console.log(P.describePolicy(pp, { blockedPlugins: (await import("./plugins.ts")).blockedPlugins(proot), settingsPrices: sp }));
  process.exit(pp.fatal.length ? 2 : 0);
}
if (process.argv[2] === "usage") {
  // The usage history: what Syok Code used, by day, by who really answered and by project. Read from ~/.syok/usage.
  const U = await import("./usage.ts"); const uroot = resolve(arg("--cwd", process.cwd()));
  const days = has("--all") ? 0 : Math.max(1, Math.floor(+arg("--days", "30")) || 30);
  const by = arg("--by", "") as any; if (by && !["day", "model", "project"].includes(by)) { console.error('--by takes day, model or project'); process.exit(2); }
  const lines = U.readUsage({ days }); const prices = readJson(join(uroot, ".syok", "settings.json")).prices || cfg.prices;
  if (has("--json")) console.log(JSON.stringify({ days, dir: U.usageDir(), calls: lines.length, by_day: U.groupBy(lines, "day"), by_model: U.groupBy(lines, "model"), by_project: U.groupBy(lines, "project"), cost: U.costOf(lines, prices), estimate: ((m) => m && { usd: m.usd ?? null, unknown_calls: m.unknown })(U.historyMoney(lines, prices)) }, null, 2));
  else console.log(U.describeHistory(lines, { days, by: by || undefined, prices, dir: U.usageDir() }));
  process.exit(0);
}
if (process.argv[2] === "mcp") {
  // Signing in to hosted tool servers through the browser. Needs no Syok key.
  const A = await import("./mcp-auth.ts"); const mroot = resolve(arg("--cwd", process.cwd()));
  const { withOwnServers } = await import("./setup.ts");
  const mTrust = (await import("./trust.ts")).trustState({ root: mroot, flag: has("--trust") }); // signing in contacts the server: a folder that is not trusted may not name which one
  const projectServers = readJson(join(mroot, ".syok", "settings.json")).mcpServers;
  let servers = withOwnServers(projectServers, cfg.mcpServers).servers as Record<string, any>;
  if (process.argv[3] === "login" && mTrust.state !== "trusted") {
    servers = withOwnServers(undefined, cfg.mcpServers).servers as Record<string, any>;
    if (Object.keys(projectServers || {}).length) console.error(`(This folder's own tool servers are left out of sign-in: the folder is not trusted (${mTrust.why}). Run "syok trust" here, or add --trust for this run.)`);
  }
  const sub = process.argv[3], name = process.argv[4];
  if (sub !== "login" && sub !== "logout") { console.log(A.describeLogins(servers)); process.exit(0); }
  if (!name || name.startsWith("--") || !servers[name]) { console.error(name && !name.startsWith("--") ? `There is no tool server named ${name} in this project's .syok/settings.json or your ~/.syok/config.json.` : `Say which server: syok mcp ${sub} <name>`); console.error(A.describeLogins(servers)); process.exit(2); }
  if (sub === "logout") { console.log(A.logout(name, servers[name])); process.exit(0); }
  const { secretOf } = await import("./mcp.ts");
  const r = await A.login(name, { url: servers[name].url, oauth: servers[name].oauth ? { ...servers[name].oauth, client_secret: secretOf(servers[name]) } : undefined }, { log: (t) => console.log(t), openUrl: has("--no-browser") ? () => {} : undefined });
  console.log(r.message); process.exit(r.ok ? 0 : 1);
}
if (process.argv[2] === "confine") {
  // Windows only: confinement marks the project folder so that confined commands may write in it. "undo" removes the mark.
  const croot = resolve(arg("--cwd", process.cwd()));
  if (process.platform !== "win32") { console.log("On Linux and Mac, confinement leaves no mark on your folders, so there is nothing to undo. It is on by default; --no-confine switches it off for one run, and syok setup changes your everyday choice."); process.exit(0); }
  const W = await import("./confine-win.ts");
  if (process.argv[3] === "undo") { const r = W.undoWindows(croot, homedir()); console.log(r.message); process.exit(r.ok ? 0 : 1); }
  const marked = W.markedFolders(homedir());
  console.log(marked.length ? "Folders that confinement has marked so confined commands may write in them:\n" + marked.map((m) => "  " + m).join("\n") + "\nRemove the mark from this folder: syok confine undo" : "Confinement has marked no folder on this computer. Use it with: syok --confine");
  process.exit(0);
}
if (process.argv[2] === "memory") {
  // The notes Syok Code keeps between chats: show them, remove one, remove all. Needs no key.
  const M = await import("./memory.ts"); const mroot = resolve(arg("--cwd", process.cwd()));
  const words = process.argv.slice(3).filter((w, i, all) => !w.startsWith("--") && all[i - 1] !== "--cwd");
  if (words[0] === "sync") { const MS = await import("./memory-sync.ts"); const r = await MS.memorySync(M.memoryDir(), MS.readSyncRepo()); (r.ok ? console.log : console.error)(r.message); process.exit(r.ok ? 0 : 1); }
  console.log(M.memoryCommand(M.memoryDir(), mroot, words, readJson(join(mroot, ".syok", "settings.json")).memory !== false && cleanDefaults(cfg.defaults).memory !== false)); process.exit(0);
}
if (process.argv[2] === "lang") {
  // Which languages this project uses and whether a language helper is found for each. Needs no key.
  const { describeLangs } = await import("./lsp.ts"); const lroot = resolve(arg("--cwd", process.cwd()));
  console.log(describeLangs(lroot, readJson(join(lroot, ".syok", "settings.json")).lsp)); process.exit(0);
}
if (process.argv[2] === "agents") {
  // Lists the custom helpers found for this project. Needs no key.
  const { loadAgents, describeAgents } = await import("./agents.ts");
  console.log(describeAgents(loadAgents(resolve(arg("--cwd", process.cwd()))))); process.exit(0);
}
if (process.argv[2] === "doctor") {
  // A health check. It runs with a missing address or key too, because finding that is its job.
  const { doctor, describeDoctor } = await import("./doctor.ts");
  const r = await doctor({ base, key: String(process.env.SYOK_API_KEY || cfg.key || ""), root: resolve(arg("--cwd", process.cwd())), model: arg("--model", mine.model || "syok-coder"), self: process.argv[1] || "" });
  console.log(JSON_OUT ? JSON.stringify(r) : describeDoctor(r)); process.exit(r.ok ? 0 : 1);
}
if (process.argv[2] === "spec") {
  const { runSpecIdea, runSpecBug, runSpecRun, runSpecAnalyze, runSpecProps, listSpecs, showSpec } = await import("./spec.ts");
  const sub = process.argv[3];
  const args = process.argv.slice(4);
  
  // Accept both "--name slug" and "--name=slug"
  const normalizedArgs: string[] = [];
  for (let k = 0; k < args.length; k++) {
    if (args[k] === "--name" && k + 1 < args.length) { normalizedArgs.push("--name=" + args[k + 1]); k++; } else normalizedArgs.push(args[k]);
  }
  
    try {
      if (sub === "bug") {
        await runSpecBug(args[0] || "", normalizedArgs, resolve(arg("--cwd", process.cwd())), base, key);
      } else if (sub === "list") {
        const specs = listSpecs(join(resolve(arg("--cwd", process.cwd())), SPEC_DIR));
        for (const spec of specs) {
          console.log(`${spec.slug} (${spec.type}) ${spec.tasksDone}/${spec.tasksTotal} tasks`);
        }
      } else if (sub === "show") {
        const slug = args[0];
        if (!slug) {
          console.error("Usage: syok spec show <slug>");
          process.exit(1);
        }
        const info = showSpec(slug, join(resolve(arg("--cwd", process.cwd())), SPEC_DIR));
        console.log(`Spec: ${slug}`);
        console.log(`Type: ${info.config.type}`);
        console.log(`Workflow: ${info.config.workflow}`);
        console.log(`Tasks: ${info.tasksDone}/${info.tasksTotal}`);
        console.log(`Requirements: ${info.requirementsPath}`);
        console.log(`Design: ${info.designPath}`);
        console.log(`Tasks: ${info.tasksPath}`);
      } else if (sub === "run") {
        const slug = args[0];
        if (!slug) {
          console.error("Usage: syok spec run <slug> [--task 1.2 | --all]");
          process.exit(1);
        }
        await runSpecRun(slug, normalizedArgs, resolve(arg("--cwd", process.cwd())), base, key);
      } else if (sub === "props") {
        const slug = args[0];
        if (!slug) {
          console.error("Usage: syok spec props <slug> [--check [--strict]]");
          process.exit(1);
        }
        await runSpecProps(slug, normalizedArgs, resolve(arg("--cwd", process.cwd())), base, key);
      } else if (sub === "analyze") {
        const slug = args[0];
        if (!slug) {
          console.error("Usage: syok spec analyze <slug> [--ai]");
          process.exit(1);
        }
        await runSpecAnalyze(slug, normalizedArgs, resolve(arg("--cwd", process.cwd())), base, key);
      } else if (sub) {
        await runSpecIdea(sub, normalizedArgs, resolve(arg("--cwd", process.cwd())), base, key);
      } else {
        console.error("Usage: syok spec <idea|bug|list|show|run|props|analyze> ...");
        process.exit(1);
      }
      process.exit(0);
    } catch (e: any) {
      console.error("error: " + String(e?.message ?? e).split("\n")[0]);
      process.exit(1);
    }
}
{ // managed settings (your organization's policy): a broken policy stops work; the key may have to come from the environment
  const P = await import("./policy.ts"); const bad = P.fatalText() || P.keySourceProblem();
  if (bad) { console.error(bad); process.exit(2); }
  if (P.policyActive() && !JSON_OUT) console.error("(Managed by your organization's policy; it can only make Syok Code stricter. See it with: syok policy)");
}
if (!base || !key) { console.error("Syok Code has no address or key yet. Run: syok login   (signs in through your browser), or syok setup   (a few questions, asked once). To see what is missing: syok doctor"); process.exit(2); }
const root = resolve(arg("--cwd", process.cwd()));
let model = arg("--model", mine.model || "syok-coder"), mode = arg("--mode", mine.mode || "ask") as Mode;
if (!MODES.includes(mode)) { console.error("Unknown mode. Use one of: " + MODES.join(", ")); process.exit(2); }
{ const em = (await import("./policy.ts")).enforceMode(mode); if (em.note) console.error("(" + em.note + ")"); mode = em.mode as Mode; } // managed settings: the loosest mode allowed
const table = existsSync(join(root, "profiles.json")) ? readJson(join(root, "profiles.json")) : {};
const settings = applyDefaults(await (await import("./trust.ts")).loadSettings({ root, flag: has("--trust"), headless: !process.stdin.isTTY || !!arg("-p") || !!arg("--task-file") }), mine);
{ // your own tool servers from ~/.syok/config.json, in every project (a project's server with the same name wins)
  const own = (await import("./setup.ts")).withOwnServers(settings.mcpServers, cfg.mcpServers);
  if (Object.keys(own.servers).length > 0) { settings.mcpServers = own.servers; for (const n of own.notes) console.error(`(${n})`); }
}
{ // reasoning effort: --effort flag, then SYOK_EFFORT, then "effort" in settings (yours or the project's). The result is kept in SYOK_EFFORT so every request, helpers included, uses it.
  const { resolveEffort } = await import("./effort.ts");
  const eff = resolveEffort({ flag: arg("--effort", ""), env: process.env.SYOK_EFFORT, setting: settings.effort });
  if (eff.invalid.some((b) => b.from === "flag")) { console.error(`Unknown --effort "${arg("--effort", "")}". Use low, medium, high or max.`); process.exit(2); }
  for (const b of eff.invalid) console.error(`Ignoring effort "${b.value}" from ${b.from === "flag" ? "--effort" : b.from === "env" ? "SYOK_EFFORT" : "settings"}: use low, medium, high or max.`);
  if (eff.effort) process.env.SYOK_EFFORT = eff.effort; else delete process.env.SYOK_EFFORT;
}
if (has("--general")) settings.general = true;
if (arg("--timeout")) settings.timeout_sec = +arg("--timeout");
if (arg("--max-timeout")) settings.max_timeout_sec = +arg("--max-timeout");
const profile = pickProfile(model, arg("--profile") || undefined, table);
if (arg("--max-steps")) profile.maxSteps = +arg("--max-steps");
const rl = process.stdin.isTTY ? createInterface({ input: process.stdin, output: process.stdout }) : null;
const ask = async (what: string, detail: string, more?: AskMore) => {
  if (!rl) return false;
  const chat = more?.forChat;
  const a = (await rl.question(`\nAllow ${what}?\n${process.stdout.isTTY ? colorize(detail.slice(0, 1800)) : detail.slice(0, 1800)}\n${chat ? `(a = yes for this chat: do not ask again for "${chat.label}")\n[y/N/a] ` : "[y/N] "}`)).trim().toLowerCase();
  if (chat && a === "a") { chat.allow(); return true; }
  return a === "y" || a === "yes";
};
const log = (s: string) => { if (!JSON_OUT) console.log(s); };
const ctx = makeCtx(root, mode, ask, settings, profile);
ctx.notify = (s) => { if (!JSON_OUT) console.error("(" + s + ")"); }; // e.g. what undo cannot cover here: for the person, not the AI
// Workflow-file edits: only from your own config or this run's flag (never the project's settings, never in GitHub Actions).
ctx.workflowEdits = (await import("./setup.ts")).workflowEdits(mine, { flag: has("--allow-workflow-edits"), env: process.env });
if (ctx.workflowEdits.flag && ctx.workflowEdits.cloud) console.error("(--allow-workflow-edits is ignored inside GitHub Actions: workflow files stay protected there.)");
if (settings.mcpServers) settings.mcpServers = (await import("./codegraph.ts")).gateServers(settings.mcpServers, root, (await import("./codegraph.ts")).realDeps(homedir()), (s) => console.error(s)) as typeof settings.mcpServers; // P13, P16
  
// Top-level workflow commands (run before the interactive loop)
if (process.argv[2] === "workflow") {
  const cmd = process.argv[3];
  const args = process.argv.slice(4);
  if (cmd === "list") {
    const workflows = loadWorkflows(root);
    console.log(describeWorkflows(Array.from(workflows.values())));
    process.exit(0);
  } else if (cmd === "show" && args[0]) {
    const workflows = loadWorkflows(root);
    const w = workflows.get(args[0]);
    if (!w) {
      console.error(`Workflow "${args[0]}" not found.`);
      process.exit(1);
    } else {
      console.log(outlineWorkflow(w));
    }
    process.exit(0);
  } else if (cmd === "validate" && args[0]) {
    const workflows = loadWorkflows(root);
    const w = workflows.get(args[0]);
    if (!w) {
      console.error(`Workflow "${args[0]}" not found.`);
      process.exit(1);
    } else {
      const errors = validateWorkflow(args[0], w);
      if (errors.length === 0) {
        console.log("Workflow is valid.");
      } else {
        console.error("Workflow validation errors:");
        errors.forEach((e) => console.error(`  ${e}`));
        process.exit(1);
      }
    }
    process.exit(0);
  } else if (cmd === "run" && args[0]) {
    const task = args.slice(1).join(" ");
    if (!task) {
      console.log("Usage: syok workflow run <name> \"task text\"");
      process.exit(1);
    }
    const workflows = loadWorkflows(root);
    const w = workflows.get(args[0]);
    if (!w) {
      console.error(`Workflow "${args[0]}" not found.`);
      process.exit(1);
    }
    const errors = validateWorkflow(args[0], w);
    if (errors.length > 0) {
      console.error("Workflow validation errors:");
      errors.forEach((e) => console.error(`  ${e}`));
      process.exit(1);
    }
    let result;
    try {
      // one money count for all the steps of the workflow
      result = await withTask(settings, () => runWorkflow({
        root,
        name: args[0],
        task,
        base: base,
        key: key,
        model: model,
        mode,
        settings,
        profile,
        ask,
        log,
        fetchImpl: fetch,
      }));
    } catch (err) {
      console.error(err instanceof Error ? err.message : String(err));
      process.exit(1);
    }
    if (result.status === "completed") {
      console.log("Workflow completed successfully.");
    } else if (result.status === "not approved") {
      console.log("Workflow did not get approval after max passes.");
    } else {
      console.log("Workflow failed at a gate.");
    }
    process.exit(result.status === "completed" ? 0 : 1);
  } else if (cmd === "init" && args[0] && args[1]) {
    const rest = args.slice(1).filter((x) => x !== "--force");
    if (rest.length === 0) { console.log("Usage: syok workflow init <name> \"description\" [--force]"); process.exit(1); }
    initWorkflow(root, args[0], rest.join(" "), has("--force"));
    process.exit(0);
  } else {
    console.log("Usage: syok workflow list | show <name> | validate <name> | run <name> \"task\" | init <name> \"description\"");
    process.exit(1);
  }
}
if (settings.mcpServers) ctx.mcp = await startMcp(settings.mcpServers, root, (s) => console.error(s));
const cleanup = () => { ctx.bg.stopAll(); ctx.pty?.stopAll(); ctx.mcp.forEach((x) => x.stop()); ctx.lsp?.stopAll(); cleanupParallel(); };
process.on("exit", cleanup); const stopNow = (code: number) => { const n = noteOnExit(); if (n) console.error("\nStopped." + n); cleanup(); process.exit(code); };
process.on("SIGINT", () => stopNow(130)); process.on("SIGTERM", () => stopNow(143));
rl?.on("SIGINT", () => stopNow(130)); // in a terminal the input line gets Ctrl-C, not this program
const onToken = STREAM ? (s: string) => { if (s.trim()) emit({ type: "text", text: s }); } : !JSON_OUT && !has("--no-stream") ? (s: string) => process.stdout.write(s) : undefined;
const onText = STREAM ? (s: string) => { if (s.trim()) emit({ type: "text", text: s }); } : undefined;
const calledIds = new Set<string>();
const onToolCall = STREAM ? (id: string, name: string, args: any, status: string, result?: string) => {
  if (status === "in_progress") { calledIds.add(id); emit({ type: "tool_call", id, name, input: args }); }
  else if (status === "completed" || status === "failed") { if (!calledIds.has(id)) { calledIds.add(id); emit({ type: "tool_call", id, name, input: args }); } emit({ type: "tool_result", id, ok: status === "completed", preview: String(result ?? "").slice(0, 500) }); }
} : undefined;
ctx.web = { base, key, exaKey: process.env.EXA_API_KEY || undefined, state: {} };
if (has("--no-web")) settings.web = false;
if (has("--no-memory")) settings.memory = false;
if (arg("--workers")) settings.parallel_workers = Math.floor(+arg("--workers")) || 0;
if (has("--no-checks")) settings.checks = false;
// What this whole session used (every task, skill and helper added up); shown by /usage and after each task.
const sessionUsage = emptyUsage();
let lastSummary = ""; // what the last task ended with: sent along by /cloud as notes
/** What Syok itself recorded about the tests and builds, under the AI's answer (proof.ts). A warning stands out in a terminal. */
function proofText(p?: Proof): string { return proofLines(p).map((l) => (process.stdout.isTTY && !STREAM && /^(WARNING|LOOK AT)/.test(l) ? "\x1b[1;33m" + l + "\x1b[0m" : l) + "\n").join(""); }
function report(r: Result, extra = ""): string {
  mergeUsage(sessionUsage, r.usage);
  const chk = r.check ? (r.check.passed === true ? `; project check passed (${r.check.command})` : r.check.passed === false ? `; PROJECT CHECK STILL FAILING (${r.check.command})` : `; project check not run (${r.check.command})`) : "";
  return `${proofText(r.proof)}(${r.steps} steps, files changed: ${r.touched.join(", ") || "none"}${extra}${chk})\n(${describeUsage(r.usage, settings.prices)})${savedNote(r)}`;
}
/** After a stop at a money cap: say that the chat can be picked up. */
const savedNote = (r: { capped?: boolean }) => (r.capped && !saveFailed ? "\nThis chat is saved." : "");
/** stream-json's "cost": only when there is something to say (a price, or the server said it has none). */
function costField(u: Result["usage"]) { const m = money(u, settings.prices); return m.server || m.usd !== undefined ? { cost: costReport(u, settings.prices) } : {}; }
/** ", about $0.04" for the runs that print no usage line; "" when the server gave no price. Also counts them for /usage. */
function spentNote(r: Result): string { mergeUsage(sessionUsage, r.usage); const m = money(r.usage, settings.prices); return m.usd !== undefined || m.server ? ", " + moneyWords(m.usd, m.unknown) : ""; }
{
  // Hold the AI's commands inside the project folder.
  //  - Asked for (a flag, or "confine" in your settings): if it cannot be done on this computer, stop. Never run unconfined silently.
  //  - Not asked for: on Linux and Mac it is on anyway, unless you answered "off" in syok setup or add --no-confine.
  //    If it cannot be done then, say so once and carry on. On Windows it is never on by itself, because it marks the project folder.
  const forced = (await import("./policy.ts")).confineForced(); // managed settings: confinement your organization requires; --no-confine cannot switch it off
  if (forced && settings.confine !== "no-network") settings.confine = forced;
  if (forced && has("--no-confine") && !JSON_OUT) console.error("(--no-confine is ignored: your organization's policy requires confined commands.)");
  const asked = has("--confine") || has("--confine-no-network") || !!settings.confine;
  const byDefault = !asked && mine.confine !== false && (process.platform === "linux" || process.platform === "darwin");
  if ((!has("--no-confine") || forced) && (asked || byDefault)) {
    const { planConfine, probeConfine, setConfine, describeConfine } = await import("./confine.ts");
    const plan = planConfine({ root, network: !(has("--confine-no-network") || settings.confine === "no-network") });
    const problem = "problem" in plan ? plan.problem : probeConfine(plan);
    if (problem && asked) { console.error(problem + (has("--confine") || has("--confine-no-network") ? "" : "\nConfinement is on in your settings. To run without it this once, add --no-confine.")); process.exit(2); }
    if (problem) { if (!JSON_OUT) console.error("(Commands are NOT confined here: " + problem.split("\n")[0].replace(/^--confine /, "confinement ").slice(0, 220) + " More: syok doctor. To stop this notice: answer \"off\" in syok setup, or add --no-confine.)"); }
    else { setConfine(plan as any); if (!JSON_OUT) console.error(describeConfine(plan as any) + (byDefault ? " (On by default; --no-confine switches it off for one run.)" : "")); }
  }
}
if (has("--sandbox")) { ctx.sandbox = (cmd, secs) => sandboxExec({ base, key }, cmd, secs); ctx.sandboxPut = (rel, content) => sandboxPut({ base, key }, rel, content); }
const resumeRef = has("--resume") ? (arg("--resume").startsWith("-") ? "" : arg("--resume")) : "";
const resumed = has("--continue") || has("--resume") ? loadSession(root, resumeRef || undefined) : null;
if ((has("--continue") || has("--resume")) && !resumed) { console.error("No saved chat to continue. Chats are saved in .syok/sessions."); process.exit(2); }
let sessionId = resumed?.id || newSessionId();
// The usage history ("syok usage"): one line per AI call with token counts only. Off with "usage_log": false or SYOK_USAGE_LOG=0.
{ const U = await import("./usage.ts"); U.setUsageContext({ session: sessionId, project: root, on: settings.usage_log !== false && cfg.usage_log !== false && (cfg.defaults || {}).usage_log !== false }); }
if (resumed && !has("--model") && resumed.model) model = resumed.model;
let history: Msg[] | undefined = resumed ? healMessages(resumed.messages) : undefined;
ctx.todos = resumed?.todos; // the AI's todo list comes back with the chat
const cps: Checkpoint[] = [];
let openRun: OpenRun | undefined; // the task that is running now, once it has done a step
let saveFailed = false;
let cutOff: OpenRun | undefined = resumed?.open, carried: OpenRun | undefined; // a task that was cut off and can be carried on; the one being carried on now
const persist = () => { if (history?.length) { try { saveSession(root, { id: sessionId, model, mode, messages: history, todos: ctx.todos, open: openRun || cutOff }); markRunning(root, sessionId); saveFailed = false; } catch (e: any) { if (!saveFailed) console.error("(Could not save this chat: " + (e?.message || e) + ")"); saveFailed = true; } } };
/** Every step of a task is saved as it happens (session.ts), so nothing is lost when the AI service or this program stops in the middle. */
const onStep = (m: Msg[], done: OpenRun) => { history = [...m]; openRun = done; persist(); };
const finished = (r: Result) => { history = r.messages; lastSummary = r.summary || lastSummary; openRun = cutOff = carried = undefined; persist(); };
/** A task that stopped in the middle: what it had changed, and how to go on. "" when it had not done anything yet. */
function stoppedNote(chat: boolean): string {
  if (!openRun) return ""; const o = openRun, m = history || [];
  return "\nThe task is not finished. What it had done before it stopped:\n" + describeOpen(o, m) + (saveFailed ? "\nThis chat could NOT be saved on the disk." : `\nThe chat is saved. To carry on from here: ${chat ? "type continue (or later: syok --continue). /undo puts the edited files back" : "syok --continue"}.`);
}
noteOnExit = () => stoppedNote(false);
/** The chat goes on after such a stop: "continue" picks the task up again. */
const failed = (e: any) => { console.log("Error: " + (e?.message || e) + stoppedNote(true)); if (history) history = healMessages(history); cutOff = openRun || carried || cutOff; openRun = carried = undefined; };
/** The files of the cut-off task count as changed by the run that carries it on (checks and the proof line look at them). */
const openNote = (s?: { open?: OpenRun; messages: Msg[] } | null) => s?.open ? "\nIts last task was cut off before it finished. It had done this:\n" + describeOpen(s.open, s.messages) + "\nType continue to carry on with it." : "";
const carryOn = () => { if (!cutOff) return CARRY_ON; for (const f of cutOff.files) ctx.touched.add(f); (ctx.proof ??= new ProofLog(ctx.root)).carry.push(...cutOff.files); carried = cutOff; cutOff = undefined; return CARRY_ON; };
process.on("exit", () => clearRunning(root, sessionId));
const INIT_TASK = "Explore this project and create SYOK.md in the project root for future sessions: what the project is, how to build and test it (exact commands), the folder layout, code style rules you can see, and anything easy to get wrong. Keep it under 60 lines and do not invent facts. If SYOK.md already exists, improve it instead.";
async function turn(text: string) {
  if (cutOff && /^(please )?(continue|carry on|go on|resume)[.!]?$/i.test(text.trim())) text = carryOn();
  const im = extractImages(root, text); im.notes.forEach((n) => console.log("(" + n + ")"));
  takeCheckpoint(ctx, cps, text, history?.length || 0);
  try {
    const r = await runAgent({ root, task: im.text, images: im.images, base, key, model, mode, ask, settings, profile, ctx, log, history, onToken, onStep, message: text });
    finished(r);
    console.log("\n" + r.summary + "\n" + report(r));
  } catch (e: any) { failed(e); }
}
async function readStdin(): Promise<string> { const ch: Buffer[] = []; for await (const c of process.stdin) ch.push(c as Buffer); return Buffer.concat(ch).toString("utf8").trim(); }
const VALUE_FLAGS = new Set(["--lang", "--to", "--out", "--cwd", "--model", "--mode", "--profile", "--max-steps", "-p", "--task-file", "--stop-by", "--stats-file", "--output-format", "--effort"]);
function words(s: string) { return (s.match(/"[^"]*"|'[^']*'|\S+/g) || []).map((w) => w.replace(/^(['"])(.*)\1$/, "$2")); }
function modeTask(kind: Kind, toks: string[]) {
  const pos: string[] = []; const f: Record<string, string> = {};
  for (let i = 0; i < toks.length; i++) { if (VALUE_FLAGS.has(toks[i])) { f[toks[i]] = toks[++i] || ""; } else if (!toks[i].startsWith("--")) pos.push(toks[i]); }
  const a = kind === "gen" || kind === "debug" ? { text: pos.join(" "), lang: f["--lang"], out: f["--out"] }
    : { file: pos[0], text: pos.slice(1).join(" ") || (kind === "explain" ? pos.join(" ") : ""), to: f["--to"] || pos[1], lang: f["--lang"], out: f["--out"] };
  if (kind === "explain" && pos.length > 1) { a.file = existsSync(join(root, pos[0])) ? pos[0] : undefined; a.text = a.file ? "" : pos.join(" "); }
  return buildTask(kind, a);
}
const positional = (toks: string[]) => { const pos: string[] = []; for (let i = 0; i < toks.length; i++) { if (VALUE_FLAGS.has(toks[i])) i++; else if (!toks[i].startsWith("--")) pos.push(toks[i]); } return pos; };
function listSkills() {
  const m = loadSkills(root);
  if (!m.size) return "No skills yet. Add one:  syok skill add <github link to a SKILL.md>\nSkills live in .syok/skills/<name>/SKILL.md (Claude-style .claude/skills work too).";
  return uniqueSkills(m).map((s) => `  ${skillLabel(m, s)}${s.plugin ? "  (plugin " + s.plugin + ")" : ""}${s.needsRun ? "  [runs commands]" : ""}${s.source === "home" ? "  (yours, all projects)" : ""}${s.modelInvocable ? "" : "  [only when you start it]"} - ${s.description}`).join("\n") + "\nStart one with /<name> <what you want>. The AI also opens a fitting skill by itself (switch off with \"skills\": false in .syok/settings.json).";
}
async function runSkill(sk: Skill, request: string, hist?: Msg[]) {
  if (!JSON_OUT) console.log(preview(sk) + `\n(commands run in ${currentShell().label})\n`);
  const saved = ctx.settings;
  if (sk.allowed.length && mode !== "auto" && await ask("this skill to run these commands without asking each time (this run only): " + sk.allowed.join(", "), preview(sk))) ctx.settings = { ...saved, allow: [...(saved.allow || []), ...sk.allowed] };
  try { return await runAgent({ root, task: buildSkillTask(sk, request, root), base, key, model, mode, ask, settings: ctx.settings, profile, ctx, log, history: hist, onToken, onStep, mustRun: sk.needsRun, message: request }); }
  finally { ctx.settings = saved; }
}
function skillReport(sk: Skill, r: Result) {
  const parts = [`${r.steps} steps`, `commands run: ${r.commands}`, ...(r.declined ? [`not allowed: ${r.declined}`] : []), `files changed: ${r.touched.join(", ") || "none"}`];
  const warn = sk.needsRun && !r.commands && !r.declined ? "\nWARNING: this skill needs commands, but the AI ran none, so the skill did not do its job. Try again, or pick a stronger model with --model." : "";
  return `${proofText(r.proof)}(${parts.join(", ")}${spentNote(r)})${warn}${savedNote(r)}`;
}
if (process.argv[2] === "sandbox") {
  const a = process.argv.slice(3).filter((x) => !x.startsWith("--")); const act = a[0] || "status";
  if (!["start", "stop", "status"].includes(act)) { console.error("Use: syok sandbox start owner/repo | status | stop"); process.exit(2); }
  const r = await sandboxCall({ base, key }, act, act === "start" ? { repo: a[1] } : {});
  console.log(r.ok ? JSON.stringify(r.data).slice(0, 800) : "The sandbox said HTTP " + r.status + ": " + JSON.stringify(r.data).slice(0, 300));
  process.exit(r.ok ? 0 : 1);
}
if (process.argv[2] === "review") {
  const ref = process.argv.slice(3).find((x) => !x.startsWith("--")) || "";
  if (!ref) { console.error("Use: syok review <pull request number or link> [--comment]"); process.exit(2); }
  const t = reviewTask(ref, realRun, root);
  if (t.error) { console.error(t.error); process.exit(2); }
  ctx.allowed = READONLY;
  const r = await runAgent({ root, task: t.task!, base, key, model, mode: "ask", ask, settings, profile, ctx, log, onToken, message: ref });
  console.log("\n" + r.summary);
  if (has("--comment") && r.summary && (mode === "auto" || await ask("post this review as a comment on the pull request", r.summary))) { const c = realRun("gh", ["pr", "comment", ref, "--body", r.summary], root); console.log(c.code ? "Could not post the comment: " + c.out.slice(0, 200) : "Comment posted."); }
  rl?.close(); process.exit(r.stopped === "finished" || r.stopped === "answered" ? 0 : 1);
}
if (process.argv[2] === "cloud") {
  const { sendToCloud } = await import("./cloud.ts");
  const task = process.argv.slice(3).filter((x, i, all) => !x.startsWith("--") && !VALUE_FLAGS.has(all[i - 1] ?? "")).join(" ").trim();
  const r = await sendToCloud({ task, run: realRun, cwd: root, approve: mode === "auto" ? async () => true : ask });
  (r.ok ? console.log : console.error)(r.message); rl?.close(); process.exit(r.ok ? 0 : 1);
}
if (process.argv[2] === "pr") {
  const title = process.argv.slice(3).filter((x) => !x.startsWith("--")).join(" ").trim() || "Changes from Syok Code";
  const r = await openPr(title, realRun, root, mode === "auto" ? async () => true : ask);
  console.log(r.message); rl?.close(); process.exit(r.ok ? 0 : 1);
}
if (process.argv[2] === "skills" || process.argv[2] === "skill") {
  const pos = positional(process.argv.slice(3));
  if (process.argv[2] === "skills" || !pos.length || pos[0] === "list") { console.log(listSkills()); process.exit(0); }
  if (pos[0] === "add") { const r = await getSkill(root, pos[1] || ""); console.log(r.message); process.exit(r.ok ? 0 : 2); }
  const sk = loadSkills(root).get(pos[0].toLowerCase());
  if (!sk) { console.error(`No skill named "${pos[0]}". Your skills:\n` + listSkills()); process.exit(2); }
  const r = await runSkill(sk, pos.slice(1).join(" "));
  if (JSON_OUT) console.log(JSON.stringify({ summary: r.summary, steps: r.steps, tokens: r.tokens, touched: r.touched, stopped: r.stopped, commands: r.commands, declined: r.declined, ...(r.proof ? { proof: r.proof } : {}) }));
  else console.log("\n" + r.summary + "\n" + skillReport(sk, r));
  rl?.close(); process.exit(r.stopped === "finished" || r.stopped === "answered" ? 0 : 1);
}
const sub = process.argv[2] as Kind;
let prompt = arg("-p"), readOnlyRun = false;
// --task-file: the task is read from a file (and the file removed). Used by the editor extension so that no character of the task passes through a shell.
const taskFile = arg("--task-file");
if (taskFile) {
  try { prompt = readFileSync(taskFile, "utf8").trim(); } catch (e: any) { console.error("Could not read the task file " + taskFile + ": " + e.message); process.exit(2); }
  try { rmSync(taskFile, { force: true }); } catch {}
  if (!prompt) { console.error("The task file is empty."); process.exit(2); }
}
// --stay: after the task, stay in the chat instead of exiting (needs a terminal).
const stay = has("--stay") && !!rl && !JSON_OUT;
if (KINDS.includes(sub)) {
  const b = modeTask(sub, process.argv.slice(3));
  if (b.error) { console.error(b.error); process.exit(2); }
  prompt = b.task; readOnlyRun = b.readOnly;
}
if (prompt === "-" || (!prompt && !rl && !KINDS.includes(sub) && !has("--voice"))) prompt = await readStdin();
if (!prompt && !rl && cutOff && (process.argv[2] || "").startsWith("-")) prompt = CARRY_ON; // syok --continue without a terminal: the cut-off task goes on
if (cutOff && !JSON_OUT) console.error("The last task of this chat was cut off before it finished. It had done this:\n" + describeOpen(cutOff, resumed!.messages));
{ // a one-off task may be one of your own commands, exactly as in the chat:  syok -p "/commit"
  const m = /^\/([\w-]+)(?:\s+([\s\S]*))?$/.exec((prompt || "").trim()); const own = m ? loadCommands(root).get(m[1].toLowerCase()) : undefined;
  if (m && own) prompt = renderCommand(own, (m[2] || "").trim());
}
if (prompt) {
  if (cutOff) { const t = carryOn(); if (/^(please )?(continue|carry on|go on|resume)[.!]?$/i.test(prompt.trim())) prompt = t; }
  if (readOnlyRun) ctx.allowed = READONLY;
  const im = extractImages(root, prompt); im.notes.forEach((n) => console.error("(" + n + ")"));
  const stopBy = stopByOf(arg("--stop-by", "") || process.env.SYOK_STOP_BY || "");
  if (STREAM) { streamOpen = true; emit({ type: "start", model, cwd: root, version: VERSION }); }
  const r = await runAgent({ root, task: im.text, images: im.images, base, key, model, mode, ask, settings, profile, ctx, log, history, onToken, onText, onToolCall, onStep, deadline: stopBy || undefined, message: prompt });
  if (r.stats) {
    const sf = arg("--stats-file", ""); if (sf) { try { writeFileSync(resolve(sf), JSON.stringify(r.stats, null, 2) + "\n"); } catch (e: any) { console.error("Could not write the run log to " + sf + ": " + e.message); } }
    const { writeJobSummary } = await import("./action.ts"); writeJobSummary(process.env, r.stats);
  }
  finished(r);
  if (STREAM) { const code = r.stopped === "finished" || r.stopped === "answered" ? 0 : 1; if (r.proof) emit({ type: "proof", ...r.proof }); emit({ type: "result", text: r.summary, stats: r.stats ?? null, exit: code, ...costField(r.usage) }); streamDone = true; }
  else if (JSON_OUT) { for (const n of r.rulesCut || []) console.error("(rules: " + n + ")"); console.log(JSON.stringify({ summary: r.summary, session: sessionId, steps: r.steps, tokens: r.tokens, touched: r.touched, stopped: r.stopped, ranTests: r.ranTests, commands: r.commands, declined: r.declined, usage: r.usage, check: r.check ?? null, todos: ctx.todos || [], stats: r.stats ?? null, ...(r.proof ? { proof: r.proof } : {}) })); }
  else console.log("\n" + r.summary + "\n" + report(r));
  if (!stay) { rl?.close(); process.exit(r.stopped === "finished" || r.stopped === "answered" ? 0 : 1); }
  ctx.allowed = undefined;
}
// Steering command (must be before the "No task given" check)
if (process.argv[2] === "steering") {
  const sub = process.argv[3];
  if (sub === "init") {
    try {
      const result = await initSteering(root);
      if (!result.ok) {
        console.error("error: " + result.message);
        process.exit(1);
      }
      const catalog = loadSteering(root);
      const names = ["product", "tech", "structure"];
      const existing = names.filter((name) => {
        const path = join(root, ".syok", "steering", `${name}.md`);
        return existsSync(path) && readFileSync(path, "utf8").trim();
      });
      if (existing.length === names.length) {
        console.log("All steering files already exist. Nothing to do.");
      } else {
        const task = `Write ${names.filter((n) => !existing.includes(n)).join(", ")} steering files in .syok/steering from what you see in the project. Never overwrite an existing file; improve it instead.`;
        const r = await runAgent({ root, task, base, key, model, mode: "ask", ask, settings, profile, ctx, log, history, onToken, message: task });
        history = r.messages;
        console.log(r.summary);
      }
    } catch (e: any) {
      console.error("error: " + e.message);
      process.exit(1);
    }
  } else {
    try {
      const catalog = loadSteering(root);
      const list = listSteering(catalog);
      if (list.length === 0) {
        console.log("No steering files yet. Run: syok steering init");
      } else {
        console.log(list.join("\n"));
      }
    } catch (e: any) {
      console.error("error: " + e.message);
      process.exit(1);
    }
    process.exit(0);
  }
}
if (has("--voice") && !rl) { const V = await import("./voice.ts"); const st = V.voiceSetup(process.env, String((settings as any).voiceModel || "")); console.error(st.problems.length ? V.describeSetup(st) : "Voice input needs a terminal: run syok --voice in one."); process.exit(2); }
if (!rl) { console.error("No task given. Use -p \"task\" or run in a terminal."); process.exit(2); }
console.log(`Syok Code in ${root}  (mode: ${mode}, model: ${model}). Type /help.`);
if (resumed) { console.log("Continuing chat: " + resumed.title); markRunning(root, sessionId); }
if (cutOff && !["n", "no"].includes((await rl.question("Carry on with that task now? [Y/n] ")).trim().toLowerCase())) await turn("continue");
if (has("--voice")) { const V = await import("./voice.ts"); const vs = settings as any; const t = await V.voiceMessage(V.ttyIO(rl), { seconds: vs.voiceSeconds, model: vs.voiceModel, lang: vs.voiceLanguage }); if (t) await turn(t); }
// Idle compaction (idle-compact.ts): only here, in the chat that waits for a person. One-off runs have left by now.
const idle = !JSON_OUT && !STREAM && idleCompactOn(settings, cfg) ? idleCompactor({
  minChars: idleMinChars(profile),
  request: () => { const r = ctx.chatRequest; return r && r.model === model ? { at: r.at, ttlSec: pickProfile(model, arg("--profile") || undefined, table).cacheTtlSec } : undefined; }, // after /model the new model has no warm cache
  messages: () => history, chars: () => size(history || []),
  pending: () => !!rl.line || [...ctx.bg.jobs.values()].some((j) => j.code === null) || !!ctx.pty?.running() || listJobs(root).some((j) => j.state === "running"),
  summarize: async (m, signal) => policyStop({ model, calls: 0, cost: () => 0, settingsPrices: settings.prices }) ? { messages: m, removed: 0 }
    : summarizeHistory(m, (p) => askModel(base, key, model, p, fetch, signal), { todos: ctx.todos, task: ctx.chatRequest?.task }),
  apply: (m) => { history = m; ctx.idleCompactions = (ctx.idleCompactions || 0) + 1; persist(); console.log("\n(idle: the earlier conversation was summarized)"); rl.prompt(true); },
  debug: (s) => { if (process.env.SYOK_DEBUG === "1") console.error(s); },
}) : undefined;
if (idle) process.stdin.on("keypress", () => idle.cancel()); // the person is back
for (;;) {
  idle?.arm();
  const line = (await rl.question("\n> ")).trim();
  idle?.cancel();
  if (!line) continue;
  if (line === "/exit" || line === "/quit") break;
  if (line === "/help") { console.log(HELP); continue; }
  const slash = /^\/(gen|translate|debug|explain|test)\b\s*(.*)$/.exec(line);
  if (slash) {
    const b = modeTask(slash[1] as Kind, words(slash[2]));
    if (b.error) { console.log(b.error); continue; }
    ctx.allowed = b.readOnly ? READONLY : undefined;
    try { const r = await runAgent({ root, task: b.task, base, key, model, mode, ask, settings, profile, ctx, log, history, onToken, onStep, message: line }); finished(r); console.log("\n" + r.summary + `\n${proofText(r.proof)}(${r.steps} steps, files changed: ${r.touched.join(", ") || "none"}${spentNote(r)})${savedNote(r)}`); }
    catch (e: any) { failed(e); } finally { ctx.allowed = undefined; }
    continue;
  }
  if (line === "/cloud" || line.startsWith("/cloud ")) {
    const { sendToCloud } = await import("./cloud.ts");
    const r = await sendToCloud({ task: line.slice(6).trim(), notes: lastSummary, run: realRun, cwd: root, approve: ask });
    console.log(r.message); continue;
  }
  if (line === "/memory" || line.startsWith("/memory ")) { const M = await import("./memory.ts"); console.log(M.memoryCommand(M.memoryDir(), root, line.split(/\s+/).slice(1), settings.memory !== false)); continue; }
  if (line === "/agents") { const { describeAgents } = await import("./agents.ts"); console.log(describeAgents(ctx.agents || [])); continue; }
  if (line === "/diff") { const d = diffView(ctx); console.log(d ? colorize(d) : "No changes yet."); continue; }
  if (line === "/jobs") { console.log(ctx.bg.list() + "\nSaved jobs (keep running after you exit):\n" + describeJobs(root)); continue; }
  if (line === "/todo" || line === "/todos") { console.log(ctx.todos?.length ? renderTodos(ctx.todos) : "No todo list in this chat yet. The AI makes one for long tasks with several steps."); continue; }
  if (line === "/sessions" || line.startsWith("/sessions ")) {
    const r = chatSessionsCommand(root, line.split(/\s+/).slice(1), sessionId);
    if (r.switchTo || r.fresh) { forgetChatYes(); persist(); clearRunning(root, sessionId); sessionId = r.switchTo?.id || newSessionId(); ctx.chatRequest = undefined; history = r.switchTo && healMessages(r.switchTo.messages); cutOff = r.switchTo?.open; ctx.rulesText = undefined; ctx.rulesNamed = undefined; ctx.todos = r.switchTo?.todos; (await import("./usage.ts")).setUsageContext({ session: sessionId }); if (r.switchTo?.model) model = r.switchTo.model; if (r.switchTo) markRunning(root, sessionId); }
    console.log(r.text + openNote(r.switchTo)); continue;
  }
  if (line === "/voice" || line.startsWith("/voice ")) {
    const V = await import("./voice.ts"); const vs = settings as any;
    if (line.slice(6).trim() === "check") console.log(V.describeSetup(V.voiceSetup(process.env, String(vs.voiceModel || ""))));
    else { const t = await V.voiceMessage(V.ttyIO(rl), { seconds: vs.voiceSeconds, model: vs.voiceModel, lang: vs.voiceLanguage }); if (t) await turn(t); }
    continue;
  }
  if (line === "/resume" || line.startsWith("/resume ")) {
    const ref = line.slice(7).trim();
    if (!ref) { console.log(describeSessions(root) + "\nType /resume <number> to open one."); continue; }
    const s2 = loadSession(root, ref);
    if (!s2) { console.log("No such chat."); continue; }
    forgetChatYes(); history = healMessages(s2.messages); cutOff = s2.open; ctx.rulesText = undefined; ctx.rulesNamed = undefined; sessionId = s2.id; ctx.todos = s2.todos; ctx.chatRequest = undefined; (await import("./usage.ts")).setUsageContext({ session: sessionId }); if (s2.model) model = s2.model; console.log("Continuing: " + s2.title + openNote(s2)); continue;
  }
  if (line === "/plugins") { console.log(describePlugins(listPlugins(root), (await import("./plugins.ts")).blockedPlugins(root))); continue; }
  if (line === "/commands") { console.log(describeCommands(loadCommands(root))); continue; }
  if (line === "/checkpoints") { console.log(describeCheckpoints(cps)); continue; }
  if (line === "/checkpoint" || line.startsWith("/checkpoint ")) { const c = takeCheckpoint(ctx, cps, line.slice(11).trim() || "manual", history?.length || 0); console.log("Checkpoint " + c.n + " saved."); continue; }
  if (line === "/rewind" || line.startsWith("/rewind ")) {
    const n = +line.slice(7).trim() || (cps.length ? cps[cps.length - 1].n : 0);
    const rw = rewindTo(ctx, cps, n);
    if (!rw) { console.log("No checkpoint " + n + ".\n" + describeCheckpoints(cps)); continue; }
    history = history && rw.msgLen > 0 ? history.slice(0, rw.msgLen) : undefined; persist();
    if (rw.restored.length && ctx.sandboxPut) console.log([...new Set(await syncSandbox(ctx, rw.restored))].join("\n"));
    console.log("Rewound to checkpoint " + n + ". " + (rw.restored.length ? "Restored: " + rw.restored.join(", ") : "No files needed restoring.")); { const n2 = undoNote(ctx); if (n2) console.log(n2); } continue;
  }
  if (line === "/compact" || line.startsWith("/compact ")) {
    if (!history || history.length < 8) { console.log("The chat is still short; nothing to compact."); continue; }
    try { const sm2 = await summarizeHistory(history, (p) => askModel(base, key, model, p), { focus: line.slice(8).trim(), todos: ctx.todos }); history = sm2.messages; persist(); console.log(sm2.removed ? "Summarized " + sm2.removed + " older messages." : "Nothing to summarize yet."); } catch (e: any) { console.log("Error: " + e.message); }
    continue;
  }
  if (line === "/plan" || line.startsWith("/plan ")) {
    const t = line.slice(5).trim(); if (!t) { console.log("Use: /plan <what you want done>"); continue; }
    const before = ctx.mode; ctx.mode = "plan";
    try { await withTask(settings, async () => { // planning and carrying out are one task for the money cap
      takeCheckpoint(ctx, cps, "plan: " + t, history?.length || 0);
      const r1 = await runAgent({ root, task: t, base, key, model, mode: "plan", ask, settings, profile, ctx, log, history, onToken, onStep, message: line }); finished(r1);
      console.log("\n" + r1.summary); const spent1 = spentNote(r1); if (spent1) console.log(`(planning${spent1})`);
      if (r1.capped) { console.log("This chat is saved."); ctx.mode = before; return; }
      ctx.mode = before === "plan" ? "accept-edits" : before;
      if (await ask("carry out this plan (changes allowed in mode " + ctx.mode + ")", "")) {
        mode = ctx.mode;
        const r2 = await runAgent({ root, task: "The user approved your plan. Carry it out now, then run the checks.", base, key, model, mode, ask, settings, profile, ctx, log, history, onToken, onStep, message: line }); finished(r2);
        console.log("\n" + r2.summary + "\n" + proofText(r2.proof) + "(" + r2.steps + " steps, files changed: " + (r2.touched.join(", ") || "none") + spentNote(r2) + ")" + savedNote(r2));
      } else ctx.mode = before;
    }); } catch (e: any) { ctx.mode = before; failed(e); }
    continue;
  }
  const cm = /^\/([\w:-]+)(?=\s|$)\s*(.*)$/.exec(line);
  const custom = cm ? loadCommands(root).get(cm[1].toLowerCase()) : undefined;
  if (cm && (cm[1] === "init" || cm[1] === "image" || custom)) { await turn(cm[1] === "init" ? INIT_TASK : cm[1] === "image" ? cm[2] : renderCommand(custom!, cm[2])); continue; }
  if (line === "/effort" || line.startsWith("/effort ")) { const E = await import("./effort.ts"); const r = E.effortCommand(E.effortFromEnv(), line.slice(7)); if (r.set) process.env.SYOK_EFFORT = r.set; else if (r.set === null) delete process.env.SYOK_EFFORT; console.log(r.text); continue; }
  if (line === "/usage" || line === "/cost") { const day = todayLine(); console.log("This session so far: " + describeUsage(sessionUsage, settings.prices) + (process.env.SYOK_EFFORT ? " | effort: " + process.env.SYOK_EFFORT : "") + (day ? "\n" + day : "") + (settings.prices || money(sessionUsage).server ? "" : "\n(No money amount: the server has given no price. Add \"prices\" to .syok/settings.json to get an estimate.)")); continue; }
  if (line === "/workflow" || line.startsWith("/workflow ")) {
    const args = line.slice(9).trim().split(/\s+/);
    const cmd = args[0] || "list";
    if (cmd === "list") {
      const workflows = loadWorkflows(root);
      const list = Array.from(workflows.values());
      console.log(describeWorkflows(list));
    } else if (cmd === "show" && args[1]) {
      const workflows = loadWorkflows(root);
      const w = workflows.get(args[1]);
      if (!w) {
        console.error(`Workflow "${args[1]}" not found.`);
      } else {
        console.log(outlineWorkflow(w));
      }
    } else if (cmd === "validate" && args[1]) {
      const workflows = loadWorkflows(root);
      const w = workflows.get(args[1]);
      if (!w) {
        console.error(`Workflow "${args[1]}" not found.`);
        continue;
      } else {
        const errors = validateWorkflow(args[1], w);
        if (errors.length === 0) {
          console.log("Workflow is valid.");
        } else {
          console.error("Workflow validation errors:");
          errors.forEach((e) => console.error(`  ${e}`));
          continue;
        }
      }
    } else if (cmd === "run" && args[1]) {
      const task = args.slice(2).join(" ");
      if (!task) {
        console.log("Usage: /workflow run <name> \"task text\"");
        continue;
      }
      const workflows = loadWorkflows(root);
      const w = workflows.get(args[1]);
      if (!w) {
        console.error(`Workflow "${args[1]}" not found.`);
        continue;
      }
      const errors = validateWorkflow(args[1], w);
      if (errors.length > 0) {
        console.error("Workflow validation errors:");
        errors.forEach((e) => console.error(`  ${e}`));
        continue;
      }
      try {
        const result = await withTask(settings, () => runWorkflow({
          root,
          name: args[1],
          task,
          base,
          key,
          model,
          mode,
          settings,
          profile,
          ask,
          log,
        }));
        if (result.status === "completed") {
          console.log("Workflow completed successfully.");
        } else if (result.status === "not approved") {
          console.log("Workflow did not get approval after max passes.");
        } else {
          console.log("Workflow failed at a gate.");
        }
      } catch (e: any) {
        console.error("error: " + String(e?.message ?? e).split("\n")[0]);
        process.exit(1);
      }
    } else if (cmd === "init" && args[1] && args[2]) {
      initWorkflow(root, args[1], args.slice(2).join(" "));
    } else {
      console.log("Usage: /workflow list | show <name> | validate <name> | run <name> \"task\" | init <name> \"description\"");
    }
    continue;
  }
  if (line === "/undo") { const d = undoAll(ctx); console.log(d.length ? "Restored: " + d.join(", ") : "Nothing to undo."); { const n = undoNote(ctx); if (n) console.log(n); } if (d.length && ctx.sandboxPut) console.log([...new Set(await syncSandbox(ctx, d))].join("\n")); continue; }
  if (line === "/mode" || line.startsWith("/mode ")) { const w = line.slice(5).trim() as Mode; const nm = w || MODES[(MODES.indexOf(mode) + 1) % MODES.length]; if (!MODES.includes(nm)) { console.log("Modes: " + MODES.join(", ")); continue; } const em = (await import("./policy.ts")).enforceMode(nm); if (em.note) console.log(em.note); mode = em.mode as Mode; ctx.mode = mode; console.log("Mode: " + mode); continue; }
  if (line.startsWith("/model ")) { const nm = line.slice(7).trim(), mp = (await import("./policy.ts")).modelProblem(nm); if (mp) { console.log("Not changed: " + mp); continue; } model = nm; console.log("Model: " + model); continue; } // managed settings: a model the policy does not allow is refused here, not at the next step
  const sm = /^\/skills?(?=\s|$)\s*(.*)$/.exec(line), sx = /^\/([\w:-]+)(?=\s|$)\s*(.*)$/.exec(line);
  const toks = sm ? words(sm[1]) : [];
  if (sm && (!toks.length || toks[0] === "list")) { console.log(listSkills()); continue; }
  if (sm && toks[0] === "add") { console.log((await getSkill(root, toks[1] || "")).message); continue; }
  if (sm && toks[0] === "steering") {
    if (toks[1] === "init") {
      const result = await initSteering(root);
      if (!result.ok) {
        console.error("error: " + result.message);
        process.exit(1);
      }
      const catalog = loadSteering(root);
      const names = ["product", "tech", "structure"];
      const existing = names.filter((name) => {
        const path = join(root, ".syok", "steering", `${name}.md`);
        return existsSync(path) && readFileSync(path, "utf8").trim();
      });
      if (existing.length === names.length) {
        console.log("All steering files already exist. Nothing to do.");
      } else {
        const task = `Write ${names.filter((n) => !existing.includes(n)).join(", ")} steering files in .syok/steering from what you see in the project. Never overwrite an existing file; improve it instead.`;
        const r = await runAgent({ root, task, base, key, model, mode: "ask", ask, settings, profile, ctx, log, history, onToken, message: line });
        history = r.messages;
        console.log(r.summary);
      }
      continue;
    }
    const catalog = loadSteering(root);
    const list = listSteering(catalog);
    if (list.length === 0) {
      console.log("No steering files yet. Run: syok steering init");
    } else {
      console.log(list.join("\n"));
    }
    continue;
  }
  const skName = sm ? toks[0] : sx ? sx[1] : "", skRest = sm ? toks.slice(1).join(" ") : sx ? sx[2] : "";
  const found = skName ? loadSkills(root).get(skName.toLowerCase()) : undefined;
  if (sm && !found) { console.log(`No skill named "${skName}". Your skills:\n` + listSkills()); continue; }
  if (found) {
    try { const r = await runSkill(found, skRest, history); finished(r); console.log("\n" + r.summary + "\n" + skillReport(found, r)); } catch (e: any) { failed(e); }
    continue;
  }
  const sc = /^\/schedule(?=\s|$)\s*(.*)$/.exec(line);
  if (sc) {
    const sToks = words(sc[1]);
    if (sToks.length === 0) { console.log("Usage: syok schedule add|list|remove|run <name> [--force]"); continue; }
    const sub = sToks[0];
    if (sub === "add") {
      if (sToks.length < 3) { console.log("Usage: syok schedule add <name> --prompt \"text\" (--cron \"0 9 * * 1\" | --hourly | --daily HH:MM | --weekly day HH:MM)"); continue; }
      const name = sToks[1];
      let prompt = "";
      const cron: string[] = [];
      let i = 2;
      let bad = false;
      while (i < sToks.length) {
        const tok = sToks[i];
        if (tok === "--prompt") {
          if (i + 1 >= sToks.length) { console.log("Usage: syok schedule add <name> --prompt \"text\" (--cron \"0 9 * * 1\" | --hourly | --daily HH:MM | --weekly day HH:MM)"); bad = true; break; }
          prompt = sToks[i + 1];
          i += 2;
        } else if (tok === "--hourly") {
          cron.push(...parseShortcut("--hourly"));
          i++;
        } else if (tok === "--daily") {
          if (i + 1 >= sToks.length) { console.log("Usage: syok schedule add <name> --prompt \"text\" (--cron \"0 9 * * 1\" | --hourly | --daily HH:MM | --weekly day HH:MM)"); bad = true; break; }
          cron.push(...parseShortcut(`--daily ${sToks[i + 1]}`));
          i += 2;
        } else if (tok === "--weekly") {
          if (i + 2 >= sToks.length) { console.log("Usage: syok schedule add <name> --prompt \"text\" (--cron \"0 9 * * 1\" | --hourly | --daily HH:MM | --weekly day HH:MM)"); bad = true; break; }
          cron.push(...parseShortcut(`--weekly ${sToks[i + 1]} ${sToks[i + 2]}`));
          i += 3;
        } else if (tok === "--cron") {
          if (i + 1 >= sToks.length) { console.log("Usage: syok schedule add <name> --prompt \"text\" (--cron \"0 9 * * 1\" | --hourly | --daily HH:MM | --weekly day HH:MM)"); bad = true; break; }
          let cronArg = sToks[i + 1];
          // If the cron argument is quoted, join all remaining tokens until the closing quote
          if (cronArg.startsWith('"') || cronArg.startsWith("'")) {
            const quote = cronArg[0];
            let rest = cronArg.slice(1);
            while (i + 1 < sToks.length) {
              const nextTok = sToks[i + 1];
              if (nextTok.endsWith(quote)) {
                rest += " " + nextTok.slice(0, -1);
                i++;
                break;
              }
              rest += " " + nextTok;
              i++;
            }
            cronArg = rest;
          }
          cron.push(...parseShortcut(`--cron ${cronArg.replace(/^(["'])(.*)\1$/, "$2")}`));
          i += 2;
        } else {
          console.log("Usage: syok schedule add <name> --prompt \"text\" (--cron \"0 9 * * 1\" | --hourly | --daily HH:MM | --weekly day HH:MM)"); bad = true; break;
        }
      }
      if (bad) continue;
      if (!prompt) { console.log("Usage: syok schedule add <name> --prompt \"text\" (--cron \"0 9 * * 1\" | --hourly | --daily HH:MM | --weekly day HH:MM)"); continue; }
      if (cron.length === 0) { console.log("At least one timetable flag is required: --cron, --hourly, --daily, or --weekly."); continue; }
      try {
        const r = addSchedule(name, prompt, cron, false, process.cwd());
        console.log(r.message);
      } catch (e: any) {
        console.error("error: " + String(e?.message ?? e).split("\n")[0]);
      }
      continue;
    }
    if (sub === "list") {
      const r = listSchedules(process.cwd());
      console.log(r.message);
      continue;
    }
    if (sub === "remove") {
      if (sToks.length < 2) { console.log("Usage: syok schedule remove <name> [--yes]"); continue; }
      const name = sToks[1];
      const yes = sToks.includes("--yes");
      const r = removeSchedule(name, yes, process.cwd());
      console.log(r.message);
      continue;
    }
    if (sub === "run") {
      if (sToks.length < 2) { console.log("Usage: syok schedule run <name>"); continue; }
      const name = sToks[1];
      const r = runSchedule(name, process.cwd());
      console.log(r.message);
      continue;
    }
    console.log("Usage: syok schedule add|list|remove|run <name> [--force]");
    continue;
  }
  await turn(line);
}
rl.close();

/** --stop-by / SYOK_STOP_BY: seconds since 1970 (as "date +%s" prints), or a date and time; 0 when unset or not understood. */
function stopByOf(v: string): number {
  const t = v.trim(); if (!t) return 0;
  if (/^\d{9,11}$/.test(t)) return +t * 1000;
  const d = Date.parse(t); if (Number.isFinite(d)) return d;
  console.error("(Ignored the stop time " + JSON.stringify(t.slice(0, 40)) + ": use seconds since 1970, like date +%s prints.)"); return 0;
}
