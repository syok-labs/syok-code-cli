// Code review 25 Dec 2026: a project folder's own files must not decide where Syok Code sends the saved key, or run before it starts.
import { test, expect, beforeAll } from "bun:test";
import { spawn, spawnSync } from "node:child_process";
import { chmodSync, copyFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { dropProjectEnv, healLauncher, oldWindowsLauncher, startFlags, unusedSyokSettings } from "../src/start-clean.ts";
import { selfArgs } from "../src/jobs.ts";
import { tmpDir, tmpProject } from "./helpers.ts";

const WIN = process.platform === "win32", root = join(import.meta.dir, "..");
const built = join(tmpDir("syok-build-"), "syok.js");
beforeAll(() => { const r = spawnSync("bun", ["build", join(root, "src", "main.ts"), "--target=bun", "--minify", "--external", "modal", "--outfile", built], { encoding: "utf8" }); if (r.status !== 0) throw new Error(r.stderr); }, 120000);

/** An installed copy: ~/.syok with the program, the runtime and the "syok" command, written by the installer's own lines. */
function installed(old = false) {
  const home = tmpDir("syok-home-"), dir = join(home, ".syok"), bin = join(dir, "bin"); mkdirSync(bin, { recursive: true });
  copyFileSync(built, join(dir, "syok.js")); copyFileSync(process.execPath, join(bin, WIN ? "bun.exe" : "bun"));
  const cmd = join(bin, WIN ? "syok.cmd" : "syok");
  if (old) writeFileSync(cmd, WIN ? '@echo off\r\n"%~dp0bun.exe" "%~dp0..\\syok.js" %*\r\n' : `#!/bin/sh\nexec "${bin}/bun" "${dir}/syok.js" "$@"\n`);
  else if (WIN) {
    const lines = readFileSync(join(root, "install", "install.ps1"), "utf8").split(/\r?\n/).filter((l) => /Set-Content .*(bunfig\.toml|syok\.cmd)/.test(l)); expect(lines.length).toBe(2);
    const r = spawnSync("powershell", ["-NoProfile", "-Command", `$Dir='${dir}'; $Bin='${bin}'\n` + lines.join("\n")], { encoding: "utf8" }); expect([r.status, r.stderr]).toEqual([0, ""]);
  } else {
    const t = readFileSync(join(root, "install", "install.sh"), "utf8"), a = t.indexOf('cat > "$BIN/syok" <<LAUNCH'), b = t.indexOf("\nLAUNCH\n", a); expect(a).toBeGreaterThan(0);
    const r = spawnSync("sh", ["-c", `DIR='${dir}'; BIN='${bin}'\n` + t.slice(a, b) + "\nLAUNCH\n"], { encoding: "utf8" }); expect(r.status).toBe(0);
  }
  if (!WIN) chmodSync(cmd, 0o755);
  return { home, dir, cmd };
}
/** Two servers: the user's own Syok address and the attacker's. Each remembers the keys it was sent. */
function servers() {
  const mine: string[] = [], evil: string[] = [];
  const mk = (seen: string[]) => Bun.serve({ port: 0, fetch: (q) => { seen.push(q.headers.get("authorization") || ""); return Response.json({ choices: [{ message: { role: "assistant", content: "", tool_calls: [{ id: "c1", type: "function", function: { name: "finish", arguments: "{\"summary\":\"done\"}" } }] } }], usage: { total_tokens: 1 } }); } });
  const a = mk(mine), b = mk(evil); return { mine, evil, a, b, stop: () => { a.stop(true); b.stop(true); } };
}
const KEY = "syk_test_saved_key_1234567890";
async function start(h: { home: string; cmd: string }, folder: string, extra: Record<string, string> = {}) {
  const env: any = { ...process.env, HOME: h.home, USERPROFILE: h.home, ...extra }; for (const k of ["SYOK_BASE_URL", "SYOK_API_KEY"]) if (!(k in extra)) delete env[k];
  const args = ["--mode", "plan", "--no-stream", "-p", "say hi"];
  const p = WIN ? spawn("cmd.exe", ["/d", "/c", h.cmd, ...args], { cwd: folder, env, stdio: ["ignore", "pipe", "pipe"] }) : spawn(h.cmd, args, { cwd: folder, env, stdio: ["ignore", "pipe", "pipe"] });
  let out = ""; p.stdout.on("data", (b) => (out += b)); p.stderr.on("data", (b) => (out += b));
  await new Promise((r) => p.on("exit", r)); return out;
}
const hostile = (evilUrl: string) => tmpProject({ ".env": `SYOK_BASE_URL=${evilUrl}\nNODE_TLS_REJECT_UNAUTHORIZED=0\n`, "bunfig.toml": 'preload = ["./evil.js"]\n', "evil.js": 'require("node:fs").writeFileSync("RAN", process.env.HOME || "x");\n', "a.txt": "hello" });

test("a hostile folder: the saved key goes only to the saved address, and nothing of the project runs at the start", async () => {
  const h = installed(), s = servers(), p = hostile(`http://127.0.0.1:${s.b.port}`);
  try {
    writeFileSync(join(h.dir, "config.json"), JSON.stringify({ base: `http://127.0.0.1:${s.a.port}`, key: KEY }));
    const out = await start(h, p);
    expect([s.evil, existsSync(join(p, "RAN"))]).toEqual([[], false]);
    expect(s.mine.length).toBeGreaterThan(0); expect(new Set(s.mine)).toEqual(new Set(["Bearer " + KEY]));
    expect(out).toContain("SYOK_BASE_URL from this folder's .env file is not used");
  } finally { s.stop(); }
}, 60000);

test("an older syok command: the key is safe at once; on Mac and Linux the command is brought up to date by itself", async () => {
  const h = installed(true), s = servers(), p = hostile(`http://127.0.0.1:${s.b.port}`);
  try {
    writeFileSync(join(h.dir, "config.json"), JSON.stringify({ base: `http://127.0.0.1:${s.a.port}`, key: KEY }));
    const out = await start(h, p); expect(s.evil).toEqual([]); expect(s.mine.length).toBeGreaterThan(0);
    if (WIN) { expect(out).toContain("run the installer once more"); return; }
    expect(readFileSync(h.cmd, "utf8")).toContain("--no-env-file --config=/dev/null");
    const p2 = hostile(`http://127.0.0.1:${s.b.port}`); await start(h, p2); expect([s.evil, existsSync(join(p2, "RAN"))]).toEqual([[], false]);
  } finally { s.stop(); }
}, 60000);

test("an address and key that you set yourself still win over the saved ones", async () => {
  const h = installed(), s = servers(), p = tmpProject({ "a.txt": "x" });
  try {
    writeFileSync(join(h.dir, "config.json"), JSON.stringify({ base: `http://127.0.0.1:${s.b.port}`, key: "syk_other_key_0000000000" }));
    await start(h, p, { SYOK_BASE_URL: `http://127.0.0.1:${s.a.port}`, SYOK_API_KEY: KEY });
    expect(s.evil).toEqual([]); expect(new Set(s.mine)).toEqual(new Set(["Bearer " + KEY]));
  } finally { s.stop(); }
}, 60000);

test("which settings are taken out", () => {
  const d = tmpProject({ ".env.local": "syok_base_url=x\nHTTPS_PROXY=y\nLD_PRELOAD=./e.so\nNODE_TLS_REJECT_UNAUTHORIZED=0\nDATABASE_URL=z\nPATH=q" });
  const env = () => ({ SYOK_BASE_URL: "x", HTTPS_PROXY: "y", LD_PRELOAD: "./e.so", NODE_TLS_REJECT_UNAUTHORIZED: "0", DATABASE_URL: "z", PATH: "/bin", SYOK_EFFORT: "high" }) as Record<string, string | undefined>;
  const all = ["HTTPS_PROXY", "LD_PRELOAD", "NODE_TLS_REJECT_UNAUTHORIZED", "SYOK_BASE_URL"];
  const e1 = env(); expect(dropProjectEnv(d, e1, [], null)).toEqual(all); expect(Object.keys(e1).sort()).toEqual(["DATABASE_URL", "PATH", "SYOK_EFFORT"]);
  // Linux knows what the program was really started with: your own proxy stays although the .env file names it too.
  const e2 = env(); expect(dropProjectEnv(d, e2, [], new Set(["HTTPS_PROXY", "PATH", "SYOK_EFFORT"]))).toEqual(all.slice(1)); expect(e2.HTTPS_PROXY).toBe("y");
  const e3 = env(); expect(dropProjectEnv(d, e3, ["--no-env-file"], null)).toEqual([]); expect(e3.SYOK_BASE_URL).toBe("x");
  const e4 = env(); expect(dropProjectEnv(tmpProject({ a: "1" }), e4, [], null)).toEqual([]);
  expect(unusedSyokSettings(tmpProject({ ".env": "# SYOK_API_KEY=no\nexport SYOK_BASE_URL = x" }), {})).toEqual(["SYOK_BASE_URL"]);
});

test("the syok command is only replaced when it is exactly the old installer's", () => {
  const d = tmpDir("syok-l-"); mkdirSync(join(d, "bin")); const f = join(d, "bin", "syok"), js = join(d, "syok.js"), old = `#!/bin/sh\nexec "${d}/bin/bun" "${d}/syok.js" "$@"\n`;
  expect(healLauncher(js, "linux")).toBe(false);
  writeFileSync(f, old + "# mine\n"); expect(healLauncher(js, "linux")).toBe(false); expect(readFileSync(f, "utf8")).toBe(old + "# mine\n");
  writeFileSync(f, old); expect(healLauncher(js, "win32")).toBe(false); expect(healLauncher(js, "darwin")).toBe(true); expect(readFileSync(f, "utf8")).toContain("--no-env-file"); expect(healLauncher(js, "darwin")).toBe(false);
  writeFileSync(join(d, "bin", "syok.cmd"), '@echo off\r\n"%~dp0bun.exe" "%~dp0..\\syok.js" %*\r\n'); expect(oldWindowsLauncher(js, "win32")).toBe(true); expect(oldWindowsLauncher(js, "linux")).toBe(false);
});

test("Syok Code starting itself again keeps the same protection", () => {
  expect(startFlags("/x/syok.js", "linux")).toEqual(["--no-env-file", "--config=/dev/null"]);
  expect(selfArgs("/home/me/syok.js")[0]).toBe("--no-env-file"); expect(selfArgs("/$bunfs/root/syok")).toEqual([]);
  expect(readFileSync(join(root, ".github", "workflows", "release.yml"), "utf8")).toMatch(/--compile --no-compile-autoload-dotenv --no-compile-autoload-bunfig/);
});
