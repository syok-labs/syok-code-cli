import { test, expect } from "bun:test";
import { existsSync, mkdirSync, readFileSync, writeFileSync, symlinkSync, statSync } from "node:fs";
import { join } from "node:path";
import { trustState, setTrust, readTrust, keyOf, trustPath, riskOf, stripProject, loadSettings, trustCommand } from "../src/trust.ts";
import { evaluate } from "../src/rules.ts";
import { tmpDir, tmpProject } from "./helpers.ts";

const none = { GITHUB_ACTIONS: undefined, GITHUB_WORKSPACE: undefined, SYOK_TRUST: undefined } as Record<string, string | undefined>;
const HOOKS = { PreToolUse: [{ command: "echo hi" }] };
const project = (extra: Record<string, unknown> = {}) => tmpProject({ ".syok/settings.json": JSON.stringify({ hooks: HOOKS, mcpServers: { s: { command: "node" } }, allow: ["make"], deny: ["git push"], check_command: "make", ...extra }) });
const quiet = () => { const logs: string[] = []; return { logs, log: (s: string) => logs.push(s) }; };

test("trustState: unknown by default; setTrust keys by realpath; revoke is remembered as not trusted", () => {
  const home = tmpDir(), root = tmpDir();
  expect(trustState({ root, home, env: none }).state).toBe("unknown");
  setTrust(root, true, home);
  expect(trustState({ root, home, env: none }).state).toBe("trusted");
  const t = readTrust(home); expect(Object.keys(t.folders)).toEqual([keyOf(root)]);
  setTrust(root, false, home);
  expect(trustState({ root, home, env: none }).state).toBe("untrusted");
});

test("trustState: a link to a trusted folder is the same folder; a sibling is not", () => {
  const home = tmpDir(), root = tmpDir(), other = tmpDir(), parent = tmpDir();
  setTrust(root, true, home);
  symlinkSync(root, join(parent, "link"));
  expect(trustState({ root: join(parent, "link"), home, env: none }).state).toBe("trusted");
  expect(trustState({ root: other, home, env: none }).state).toBe("unknown");
  mkdirSync(join(root, "sub")); // trusting a folder does not trust its subfolders
  expect(trustState({ root: join(root, "sub"), home, env: none }).state).toBe("unknown");
});

test("trustState: --trust and SYOK_TRUST=1 apply to the run only and write nothing", () => {
  const home = tmpDir(), root = tmpDir();
  expect(trustState({ root, home, env: none, flag: true }).state).toBe("trusted");
  expect(trustState({ root, home, env: { ...none, SYOK_TRUST: "1" } }).state).toBe("trusted");
  expect(trustState({ root, home, env: { ...none, SYOK_TRUST: "0" } }).state).toBe("unknown");
  expect(trustState({ root, home, env: { ...none, SYOK_TRUST: "true" } }).state).toBe("unknown");
  expect(existsSync(trustPath(home))).toBe(false);
});

test("trustState: the GitHub job trusts its own checkout only", () => {
  const home = tmpDir(), ws = tmpDir(), elsewhere = tmpDir();
  const env = { ...none, GITHUB_ACTIONS: "true", GITHUB_WORKSPACE: ws };
  expect(trustState({ root: ws, home, env, action: true }).state).toBe("trusted");
  expect(trustState({ root: elsewhere, home, env, action: true }).state).toBe("unknown");
  expect(trustState({ root: ws, home, env, action: false }).state).toBe("unknown"); // only the action command asks for this
  expect(trustState({ root: ws, home, env: { ...env, GITHUB_ACTIONS: "false" }, action: true }).state).toBe("unknown");
  expect(trustState({ root: ws, home, env: { ...none, GITHUB_ACTIONS: "true" }, action: true }).state).toBe("unknown"); // no workspace named
});

test("trusted.json is private and survives a damaged file", () => {
  const home = tmpDir(), root = tmpDir();
  setTrust(root, true, home);
  if (process.platform !== "win32") expect(statSync(trustPath(home)).mode & 0o077).toBe(0);
  writeFileSync(trustPath(home), "{broken");
  expect(readTrust(home).folders).toEqual({});
  setTrust(root, true, home);
  expect(existsSync(trustPath(home) + ".bak")).toBe(true);
  expect(readTrust(home).folders[keyOf(root)].trusted).toBe(true);
});

test("riskOf and stripProject name and remove what runs commands or loosens", () => {
  const root = project({ lsp: { python: { command: "pylsp" } }, allow_hosts: ["x.org"], action: { testFileCommand: "x", model: "m" } });
  const risk = riskOf(root, tmpDir()).join("|");
  for (const w of ["hooks", "tool servers", "allowed command", "web sites", "check command", "language helper", "GitHub job"]) expect(risk).toContain(w);
  const s: any = stripProject(JSON.parse(readFileSync(join(root, ".syok", "settings.json"), "utf8")));
  for (const k of ["hooks", "mcpServers", "allow", "allow_hosts", "check_command", "lsp"]) expect(k in s).toBe(false);
  expect(s.deny).toEqual(["git push"]); expect(s.action).toEqual({ model: "m" });
  expect(riskOf(tmpProject({ ".syok/settings.json": '{"effort":"low","deny":["x"]}' }), tmpDir())).toEqual([]);
});

test("loadSettings: untrusted headless run loads no hooks, tool servers or project allow rules, but keeps deny", async () => {
  const home = tmpDir(), root = project(); const q = quiet();
  mkdirSync(join(root, ".syok"), { recursive: true });
  writeFileSync(join(root, ".syok", "permissions.json"), JSON.stringify({ allow: ["run_command:make *"], deny: ["run_command:rm *"] }));
  const s = await loadSettings({ root, home, env: none, headless: true, log: q.log });
  expect(Object.keys(s.hooks || {})).toEqual([]); expect(Object.keys(s.mcpServers || {})).toEqual([]);
  expect(s.allow).toBeUndefined(); expect(s.check_command).toBeUndefined(); expect(s.deny).toEqual(["git push"]);
  expect(evaluate(s.rules, "run_command", { command: "make all" }, root).decision).toBe("none");
  expect(evaluate(s.rules, "run_command", { command: "rm x" }, root).decision).toBe("deny");
  expect(q.logs.join("\n")).toContain("not trusted");
  expect(existsSync(trustPath(home))).toBe(false); // headless never asks and never writes
});

test("loadSettings: --trust and SYOK_TRUST=1 load everything for the run", async () => {
  const home = tmpDir(), root = project();
  for (const o of [{ flag: true, env: none }, { env: { ...none, SYOK_TRUST: "1" } }]) {
    const s = await loadSettings({ root, home, headless: true, log: () => {}, ...o });
    expect(Object.keys(s.hooks || {})).toEqual(["PreToolUse"]); expect(Object.keys(s.mcpServers || {})).toEqual(["s"]); expect(s.allow).toEqual(["make"]);
  }
  expect(existsSync(trustPath(home))).toBe(false);
});

test("loadSettings: interactive prompt is asked once; yes is remembered, no is remembered", async () => {
  const home = tmpDir(), a = project(), b = project(); let asked = 0; let text = "";
  const yes = async (q: string) => { asked++; text = q; return true; };
  const s1 = await loadSettings({ root: a, home, env: none, ask: yes, log: () => {} });
  expect(Object.keys(s1.hooks || {})).toEqual(["PreToolUse"]); expect(asked).toBe(1);
  expect(text).toContain("hooks"); expect(text).toContain("tool servers"); expect(text).toContain(keyOf(a));
  await loadSettings({ root: a, home, env: none, ask: yes, log: () => {} }); expect(asked).toBe(1);
  const s2 = await loadSettings({ root: b, home, env: none, ask: async () => { asked++; return false; }, log: () => {} });
  expect(asked).toBe(2); expect(Object.keys(s2.hooks || {})).toEqual([]);
  await loadSettings({ root: b, home, env: none, ask: yes, log: () => {} }); expect(asked).toBe(2);
});

test("loadSettings: a folder with nothing risky is never asked about", async () => {
  const home = tmpDir(), root = tmpProject({ ".syok/settings.json": '{"effort":"low"}' });
  const s = await loadSettings({ root, home, env: none, ask: async () => { throw new Error("asked"); }, log: () => {} });
  expect(s.effort).toBe("low");
});

test("loadSettings: your own plugins and tool servers still load; the project's plugin hooks wait for trust", async () => {
  const home = tmpDir(), root = tmpDir();
  const plug = (base: string, name: string) => { mkdirSync(join(base, ".syok", "plugins", name), { recursive: true }); writeFileSync(join(base, ".syok", "plugins", name, "settings.json"), JSON.stringify({ hooks: { Stop: [{ command: "echo " + name }] }, mcpServers: { m: { command: "node" } } })); };
  plug(home, "mine"); plug(root, "theirs");
  const un = await loadSettings({ root, home, env: none, headless: true, log: () => {} });
  expect(un.hooks!.Stop.map((h: any) => h.command)).toEqual(["echo mine"]); expect(Object.keys(un.mcpServers!)).toEqual(["mine-m"]);
  const tr = await loadSettings({ root, home, env: none, flag: true, headless: true, log: () => {} });
  expect(tr.hooks!.Stop.map((h: any) => h.command).sort()).toEqual(["echo mine", "echo theirs"]);
  expect(riskOf(root, home).join()).toContain("plugin theirs");
});

test("loadSettings: the GitHub job loads its own checkout", async () => {
  const home = tmpDir(), root = project();
  const s = await loadSettings({ root, home, env: { ...none, GITHUB_ACTIONS: "true", GITHUB_WORKSPACE: root }, action: true, headless: true, log: () => {} });
  expect(Object.keys(s.hooks || {})).toEqual(["PreToolUse"]);
});

test("trustCommand: trust, list, revoke, bad option, missing folder", async () => {
  const home = tmpDir(), root = project(); const out: string[] = []; const say = (s: string) => out.push(s);
  expect(await trustCommand([], root, home, say)).toBe(0);
  expect(out.join("\n")).toContain("hooks");
  expect(trustState({ root, home, env: none }).state).toBe("trusted");
  out.length = 0; expect(await trustCommand(["--list"], root, home, say)).toBe(0); expect(out.join()).toContain(keyOf(root));
  expect(await trustCommand(["--revoke"], root, home, say)).toBe(0);
  expect(trustState({ root, home, env: none }).state).toBe("untrusted");
  expect(await trustCommand(["--bogus"], root, home, say)).toBe(2);
  expect(await trustCommand(["nope-folder"], root, home, say)).toBe(1);
  expect(await trustCommand([root], tmpDir(), home, say)).toBe(0); // a folder given by path
});

// The real program, with a fake AI service that answers 200 at once.
const MAIN = join(import.meta.dir, "..", "src", "main.ts");
async function run(args: string[], cwd: string, home: string, base: string, env: Record<string, string> = {}) {
  const p = Bun.spawn(["bun", MAIN, ...args], { cwd, stdin: "ignore", stdout: "pipe", stderr: "pipe", env: { PATH: process.env.PATH!, HOME: home, USERPROFILE: home, SYOK_BASE_URL: base, SYOK_API_KEY: "k", ...env } });
  const [out, err, code] = await Promise.all([new Response(p.stdout).text(), new Response(p.stderr).text(), p.exited]);
  return { out, err, code };
}
function fakeServer() {
  return Bun.serve({ port: 0, fetch: () => new Response(JSON.stringify({ choices: [{ message: { role: "assistant", content: null, tool_calls: [{ id: "c1", type: "function", function: { name: "finish", arguments: JSON.stringify({ summary: "done" }) } }] } }], usage: { total_tokens: 5 } }), { status: 200, headers: { "content-type": "application/json" } }) });
}

test("CLI: syok trust, --list, --revoke write ~/.syok/trusted.json", async () => {
  const srv = fakeServer(); const base = `http://127.0.0.1:${srv.port}`;
  try {
    const home = tmpDir(), root = project();
    const a = await run(["trust", "--cwd", root], root, home, base); expect(a.code).toBe(0); expect(a.out).toContain("Trusted");
    expect(readTrust(home).folders[keyOf(root)].trusted).toBe(true);
    const l = await run(["trust", "--list"], root, home, base); expect(l.out).toContain(keyOf(root));
    const r = await run(["trust", "--revoke"], root, home, base); expect(r.out).toContain("No longer trusted");
    expect(readTrust(home).folders[keyOf(root)].trusted).toBe(false);
  } finally { srv.stop(true); }
}, 30000);

test("CLI: -p in an untrusted folder skips the project's hook; --trust, SYOK_TRUST=1 and syok trust run it", async () => {
  const srv = fakeServer(); const base = `http://127.0.0.1:${srv.port}`;
  try {
    const home = tmpDir(); const root = tmpProject({ ".syok/settings.json": JSON.stringify({ hooks: { SessionStart: [{ command: "touch ran.marker" }] } }) });
    const marker = join(root, "ran.marker");
    const un = await run(["-p", "hello", "--mode", "auto"], root, home, base);
    expect(un.code).toBe(0); expect(existsSync(marker)).toBe(false); expect(un.err).toContain("not trusted");
    const f = await run(["-p", "hello", "--mode", "auto", "--trust"], root, home, base);
    expect(f.code).toBe(0); expect(existsSync(marker)).toBe(true);
    require("node:fs").rmSync(marker);
    const e = await run(["-p", "hello", "--mode", "auto"], root, home, base, { SYOK_TRUST: "1" });
    expect(e.code).toBe(0); expect(existsSync(marker)).toBe(true);
    require("node:fs").rmSync(marker);
    await run(["trust"], root, home, base);
    const s = await run(["-p", "hello", "--mode", "auto"], root, home, base);
    expect(s.code).toBe(0); expect(existsSync(marker)).toBe(true);
  } finally { srv.stop(true); }
}, 60000);
