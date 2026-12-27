// "syok computer": your Syok Bot may send commands to this computer. They come from the internet, so:
//   - nothing runs unless this command is open in a terminal, and every command is shown exactly and asked first;
//   - the usual blocked commands, permission rules, .syokignore, hooks, policy and confinement apply;
//   - a command runs once at most, never when old, in one folder, with a time limit and an output limit;
//   - the address must be your own https Syok address, and redirects are never followed.
// What the server sends is data: no AI is called here.
import { createHash } from "node:crypto";
import { mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join, parse, resolve } from "node:path";
import { createInterface } from "node:readline";
import { readConfig, writeConfig, applyDefaults, terminalIO, type Defaults } from "./setup.ts";
import { allowCommand, type Settings } from "./perm.ts";
import { loadIgnore, commandTouchesIgnored } from "./ignore.ts";
import { runHooks } from "./hooks.ts";
import { spawnCommand, killTree, cleanEnv } from "./shell.ts";
import { commandTimeout } from "./tools.ts";
import { loadSettings, keyOf } from "./trust.ts";

export const EXPIRY_MS = 10 * 60_000;
const POLL_MS = 5_000, OUTPUT_MAX = 20_000, COMMAND_MAX = 4000, BATCH_MAX = 20, SEEN_MAX = 500;
const KEY_OK = /^sdk_[a-f0-9]{64}$/;
const TAKE_PATH = /^\/v1\/bot\/pc\/([a-z0-9]{6,20})\/take$/;
// Characters that can make a command look different from what it is: control, invisible, direction and odd-space characters.
const HIDDEN = /[^\P{Cc}\n\t]|[^\P{Zs} ]|[\p{Cf}\p{Zl}\p{Zp}\p{Default_Ignorable_Code_Point}]/u;
const visible = (s: string) => s.replace(new RegExp(HIDDEN.source, "gu"), (ch) => `\\u{${ch.codePointAt(0)!.toString(16)}}`);

export interface Computer { address: string; key: string }
type Say = (text: string) => void;
export interface Ran { code: number | null; output: string; cut: boolean; timedOut: boolean }

/** "" when the address is the take address on your own https Syok address. */
export function addressProblemForTake(address: string, base: string): string {
  if (!base) return "Sign in to Syok first (syok login), so this address can be checked against yours.";
  let a: URL, b: URL;
  try { a = new URL(address); b = new URL(base); } catch { return "That is not an address. Copy the whole address, starting with https://."; }
  if (a.protocol !== "https:") return "The address must start with https://.";
  if (a.origin !== b.origin) return `That address is not your Syok address (${b.origin}).`;
  if (a.username || a.password || a.search || a.hash || a.href !== address || !TAKE_PATH.test(a.pathname)) return "That is not a computer address. It ends in /v1/bot/pc/<name>/take.";
  return "";
}
function saved(home: string): Computer | null {
  const c = readConfig(home).computer as Partial<Computer> | undefined;
  return c && typeof c.address === "string" && typeof c.key === "string" && KEY_OK.test(c.key) ? { address: c.address, key: c.key } : null;
}

export async function connect(o: { home: string; address: string; base: string; say: Say; askSecret: (q: string) => Promise<string>; fetchImpl?: typeof fetch }): Promise<boolean> {
  const bad = addressProblemForTake(o.address, o.base); if (bad) { o.say(bad); return false; }
  const key = (await o.askSecret("Paste the computer key from Syok (it stays hidden), then press Enter: ")).trim();
  if (!KEY_OK.test(key)) { o.say("That is not a computer key. It starts with sdk_ and is shown once, when you link the computer in Syok."); return false; }
  try { // without the key: asking with it would take the waiting commands
    const r = await (o.fetchImpl ?? fetch)(o.address, { method: "POST", redirect: "manual", signal: AbortSignal.timeout(20_000) });
    const j: any = await r.json().catch(() => null);
    if (!r.ok || !Array.isArray(j?.commands)) { o.say(`The address did not answer as expected (${r.status}). Nothing was saved.`); return false; }
  } catch { o.say("Could not reach that address. Nothing was saved."); return false; }
  writeConfig(o.home, { ...readConfig(o.home), computer: { address: o.address, key } });
  o.say("Saved on this computer, readable by you alone. Syok does not say whether a key is right, so check that you pasted the newest one.\nNothing runs until you start it:  syok computer start");
  return true;
}
const lockFile = (home: string) => join(home, ".syok", "computer.lock");
function runningPid(home: string): number {
  try { const pid = Number(readFileSync(lockFile(home), "utf8")); if (pid > 0) { process.kill(pid, 0); return pid; } } catch (e: any) { if (e?.code === "EPERM") return 1; }
  return 0;
}
export function status(o: { home: string; base: string; say: Say }): void {
  const c = saved(o.home);
  if (!c) { o.say("This computer is not connected. In Syok, link a computer, then run:  syok computer connect <address>"); return; }
  const bad = addressProblemForTake(c.address, o.base);
  o.say(`Connected with:  ${c.address}\n${bad ? "Not usable: " + bad : runningPid(o.home) ? "Running now in another window." : "Not running. Start it with:  syok computer start"}`);
}
export function disconnect(o: { home: string; say: Say }): void {
  const cfg = readConfig(o.home);
  if (!cfg.computer) { o.say("This computer is not connected."); return; }
  delete cfg.computer; writeConfig(o.home, cfg);
  o.say("Disconnected: the key is removed from this computer. To switch the key off everywhere, remove the computer in Syok.");
}

/** Runs one command in the folder. Output is cut at the limit; the command and all it started end with it. */
export function runShell(command: string, cwd: string, secs: number, signal: AbortSignal): Promise<Ran> {
  return new Promise((done) => {
    if (signal.aborted) return done({ code: null, output: "", cut: false, timedOut: false });
    const p = spawnCommand(command, cwd, cleanEnv(), ["ignore", "pipe", "pipe"]);
    let output = "", cut = false, timedOut = false, over = false;
    const add = (d: unknown) => { const s = String(d), room = OUTPUT_MAX - output.length; output += s.slice(0, room); if (s.length > room) cut = true; };
    p.stdout?.on("data", add); p.stderr?.on("data", add);
    const stop = () => killTree(p);
    const timer = setTimeout(() => { timedOut = true; stop(); }, secs * 1000);
    signal.addEventListener("abort", stop); process.on("exit", stop);
    const end = (code: number | null) => {
      if (over) return; over = true; clearTimeout(timer); signal.removeEventListener("abort", stop); process.off("exit", stop);
      p.stdout?.destroy(); p.stderr?.destroy();
      // Printed to your terminal, so colour codes and other control characters are taken out.
      done({ code, cut, timedOut, output: output.replace(/\x1b(\[[0-?]*[ -\/]*[@-~]|\][^\x07\x1b]*(\x07|\x1b\\)?)/g, "").replace(/[^\P{Cc}\n\t]/gu, "") });
    };
    p.once("error", () => end(1));
    p.once("exit", (code) => { stop(); const t = setTimeout(() => end(code), 500); p.once("close", () => { clearTimeout(t); end(code); }); });
  });
}

/** Questions in the terminal. Only a line typed after the question counts as its answer. */
export function lineAsker(input: NodeJS.ReadStream, output: NodeJS.WriteStream, onStop: () => void) {
  const terminal = !!input.isTTY;
  const rl = createInterface({ input, output, terminal });
  rl.setPrompt("");
  let waiting: ((s: string) => void) | null = null, closed = false;
  const answer = (s: string) => { const w = waiting; waiting = null; w?.(s); };
  rl.on("line", answer); rl.on("SIGINT", onStop);
  rl.on("close", () => { answer(""); if (!closed) onStop(); });
  return {
    ask(question: string, signal: AbortSignal): Promise<string> {
      if (signal.aborted) return Promise.resolve("");
      if (terminal) { rl.write(null as any, { ctrl: true, name: "e" }); rl.write(null as any, { ctrl: true, name: "u" }); } // drop a half-typed line
      output.write(question);
      return new Promise((done) => {
        const stop = () => answer("");
        waiting = (s) => { signal.removeEventListener("abort", stop); done(s); };
        signal.addEventListener("abort", stop);
      });
    },
    close() { closed = true; rl.close(); },
  };
}

export interface ServeOpts {
  home: string; root: string; base: string; settings: Settings; say: Say; signal: AbortSignal;
  ask: (question: string, signal: AbortSignal) => Promise<string>;
  fetchImpl?: typeof fetch; now?: () => number; sleep?: (ms: number) => Promise<void>; timeoutSec?: number;
  run?: typeof runShell;
}
export async function serve(o: ServeOpts): Promise<{ ok: boolean }> {
  const c = saved(o.home);
  if (!c) { o.say("This computer is not connected. Run:  syok computer connect <address>"); return { ok: false }; }
  const bad = addressProblemForTake(c.address, o.base); if (bad) { o.say(bad); return { ok: false }; }
  const root = keyOf(o.root);
  if (root === parse(root).root || root === keyOf(homedir())) { o.say("Choose one project folder, not your whole home folder or disk:  syok computer start --cwd <folder>"); return { ok: false }; }
  // One at a time: two would each run a command that was handed out twice.
  mkdirSync(join(o.home, ".syok"), { recursive: true });
  if (runningPid(o.home)) { o.say("It is already running in another window."); return { ok: false }; }
  rmSync(lockFile(o.home), { force: true });
  try { writeFileSync(lockFile(o.home), String(process.pid), { flag: "wx", mode: 0o600 }); } catch { o.say("It is already running in another window."); return { ok: false }; }
  try { return await loop(o, c, root); } finally { rmSync(lockFile(o.home), { force: true }); }
}

async function loop(o: ServeOpts, c: Computer, root: string): Promise<{ ok: boolean }> {
  const now = o.now ?? Date.now, f = o.fetchImpl ?? fetch, run = o.run ?? runShell, signal = o.signal;
  const id = TAKE_PATH.exec(new URL(c.address).pathname)![1]!;
  const secs = commandTimeout(o.settings, o.timeoutSec);
  const pause = (ms: number) => new Promise<void>((ok) => {
    let t: ReturnType<typeof setTimeout> | undefined;
    const end = () => { clearTimeout(t); signal.removeEventListener("abort", end); ok(); };
    signal.addEventListener("abort", end);
    if (o.sleep) void o.sleep(ms).then(end); else t = setTimeout(end, ms);
  });
  // What was already received, kept on disk so that a restart cannot run it again.
  const seenFile = join(o.home, ".syok", "computer-seen.json");
  let seen: string[] = []; try { const j = JSON.parse(readFileSync(seenFile, "utf8")); if (Array.isArray(j)) seen = j; } catch {}
  const remember = (h: string) => { seen = [...seen, h].slice(-SEEN_MAX); writeFileSync(seenFile + ".tmp", JSON.stringify(seen), { mode: 0o600 }); renameSync(seenFile + ".tmp", seenFile); };

  o.say(`Waiting for commands. They run in ${root}, one at a time, only when you answer y. Results show here only.\nPress Ctrl+C to stop.`);
  let wait = POLL_MS, ahead = 0; // ahead: the server's clock minus ours
  const old = (at: number) => { const age = now() + ahead - at; return age > EXPIRY_MS || age < -120_000; };

  /** One command. False when it was not run because you stopped. */
  const one = async (item: any): Promise<boolean> => {
    if (typeof item?.cmd !== "string" || !item.cmd.trim() || !Number.isFinite(item?.at)) { o.say("Skipped something that was not a command."); return true; }
    const cmd: string = item.cmd, at: number = item.at;
    const h = createHash("sha256").update(`${id}\n${at}\n${cmd}`).digest("hex");
    if (seen.includes(h)) return true;
    if (signal.aborted) return false;
    remember(h); // before anything else: at most once
    const shown = visible(cmd.slice(0, COMMAND_MAX)).split("\n").map((l) => "  | " + l).join("\n");
    const no = (why: string) => { o.say(`\nNot run. ${why}\n${shown}`); return true; };
    if (old(at)) return no("It is too old, or its time is wrong.");
    if (cmd.length > COMMAND_MAX) return no("It is too long.");
    if (HIDDEN.test(cmd)) return no("It has hidden characters that could make it look different from what it does.");
    const ignored = commandTouchesIgnored(loadIgnore(root), cmd, root);
    if (ignored) return no(`${ignored} is listed in .syokignore.`);
    const rule = await allowCommand("ask", async () => true, cmd, o.settings); // blocked commands, rules and policy only: you are asked below
    if (!rule.ok) return no(rule.why);
    const hooks = o.settings.hooks?.PreToolUse;
    if (hooks?.some((x: any) => x.type === "prompt" && (!x.match || new RegExp("^(" + x.match + ")$").test("run_command")))) return no("A hook here needs the AI to check commands, and no AI is used here.");
    const hook = await runHooks(hooks, "PreToolUse", { tool: "run_command", args: { command: cmd }, cwd: root }, root, "run_command");
    if (hook.block) return no(hook.message);
    if (signal.aborted) return false;
    o.say(`\nYour Syok Bot asks to run this command in ${root} (${cmd.length} characters, ${cmd.split("\n").length} line(s)):\n${shown}`);
    const a = (await o.ask("Run it? [y/N] ", signal)).trim().toLowerCase();
    if (signal.aborted) return false;
    if (a !== "y" && a !== "yes") { o.say("Not run."); return true; }
    if (old(at)) { o.say("Not run. It is too old now."); return true; }
    const r = await run(cmd, root, secs, signal);
    if (r.output) o.say(r.output.replace(/\n$/, ""));
    o.say(signal.aborted ? "(stopped)" : r.timedOut ? `(stopped after ${secs} seconds)` : `(finished, exit code ${r.code ?? "none"})`);
    if (r.cut) o.say(`(only the first ${OUTPUT_MAX} characters of output are shown)`);
    return true;
  };

  while (!signal.aborted) {
    const cur = saved(o.home);
    if (!cur || cur.address !== c.address || cur.key !== c.key) { o.say("Disconnected, or connected again elsewhere. Stopping."); return { ok: true }; }
    let commands: any[] = [], failed = "";
    try {
      const r = await f(c.address, { method: "POST", redirect: "manual", headers: { authorization: "Bearer " + c.key }, signal: AbortSignal.any([signal, AbortSignal.timeout(30_000)]) });
      if (r.status >= 300 && r.status < 500 && r.status !== 429 || r.type === "opaqueredirect") { o.say(`The address refused the request (${r.status}). Stopping.`); return { ok: false }; }
      const j: any = r.ok ? await r.json().catch(() => null) : null;
      if (Array.isArray(j?.commands)) {
        commands = j.commands.slice(0, BATCH_MAX);
        const date = Date.parse(r.headers.get("date") ?? ""); ahead = Number.isFinite(date) ? date - now() : 0;
      } else failed = `Syok did not answer as expected (${r.status})`;
    } catch { failed = "Could not reach Syok"; }
    let left = 0;
    for (const item of commands) if (!(await one(item))) left++;
    if (left) o.say(`\n${left} command${left === 1 ? " was" : "s were"} not run. Syok has already handed ${left === 1 ? "it" : "them"} out, so ask your Bot again if needed.`);
    if (failed && !signal.aborted) { if (wait === POLL_MS) o.say(failed + ". Trying again."); wait = Math.min(60_000, wait * 2); } else wait = POLL_MS;
    if (!signal.aborted) await pause(wait);
  }
  o.say("Stopped.");
  return { ok: true };
}

/** syok computer [status] | connect <address> | start | disconnect. Returns the exit code. */
export async function computerCommand(argv: string[], o: { home: string; base: string; defaults: Defaults }): Promise<number> {
  const say: Say = (t) => console.log(t), { home, base } = o;
  const has = (n: string) => argv.includes(n), val = (n: string) => { const i = argv.indexOf(n); return i >= 0 ? argv[i + 1] || "" : ""; };
  const sub = argv[1] && !argv[1].startsWith("--") ? argv[1] : "status";
  if (argv.some((a) => /sdk_/.test(a))) { console.error("Do not put the key on the command line: it stays in your shell history. Run connect with the address only; it asks for the key."); return 2; }
  if (sub === "status") { status({ home, base, say }); return 0; }
  if (sub === "disconnect") { disconnect({ home, say }); return 0; }
  if (sub !== "connect" && sub !== "start") { console.error("Use: syok computer status | connect <address> | start [--cwd folder] [--timeout seconds] | disconnect"); return 2; }
  const P = await import("./policy.ts");
  const stopped = P.fatalText() || (P.keySourceProblem() && "Your organization's policy does not allow keys saved on this computer.") || (P.toolDisabled("run_command") && "Your organization's policy switches commands off.");
  if (stopped) { console.error(stopped); return 2; }
  if (sub === "connect") {
    const io = terminalIO();
    const ok = await connect({ home, base, address: argv[2] || "", say, askSecret: (q) => io.ask(q, { secret: true }) });
    io.close(); return ok ? 0 : 2;
  }
  if (!process.stdin.isTTY || !process.stdout.isTTY) { console.error("syok computer start needs a terminal you are looking at, so that you can answer each command."); return 2; }
  const root = resolve(val("--cwd") || process.cwd());
  const settings = applyDefaults(await loadSettings({ root, headless: true }), o.defaults);
  // Confinement, as for the AI's commands: on by default on Linux and Mac.
  const forced = P.confineForced();
  if (forced && settings.confine !== "no-network") settings.confine = forced;
  const asked = has("--confine") || has("--confine-no-network") || !!settings.confine;
  const byDefault = o.defaults.confine !== false && (process.platform === "linux" || process.platform === "darwin");
  if ((!has("--no-confine") || forced) && (asked || byDefault)) {
    const C = await import("./confine.ts");
    const plan = C.planConfine({ root, network: !(has("--confine-no-network") || settings.confine === "no-network") });
    const problem = "problem" in plan ? plan.problem : C.probeConfine(plan);
    if (problem && asked) { console.error(problem); return 2; }
    if (problem) say("Commands are NOT confined to the folder on this computer (more: syok doctor). Read each one before you answer y.");
    else { C.setConfine(plan as any); say(C.describeConfine(plan as any)); }
  } else say("Commands are NOT confined to the folder. Read each one before you answer y.");
  const stop = new AbortController();
  const abort = () => { stop.abort(); setTimeout(() => process.exit(130), 2000).unref(); };
  for (const s of ["SIGINT", "SIGTERM", "SIGHUP"] as const) process.on(s, abort);
  const asker = lineAsker(process.stdin, process.stdout, abort);
  const r = await serve({ home, base, root, settings, say, signal: stop.signal, ask: asker.ask, timeoutSec: Number(val("--timeout")) || undefined });
  asker.close();
  return stop.signal.aborted ? 130 : r.ok ? 0 : 2;
}
