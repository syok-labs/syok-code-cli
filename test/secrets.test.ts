import { test, expect, afterAll } from "bun:test";
import { mkdirSync, readFileSync, writeFileSync, existsSync, symlinkSync } from "node:fs";
import { spawnSync } from "node:child_process";
import { join } from "node:path";
import { makeCtx, runTool, runCheckCommand } from "../src/tools.ts";
import { runAgent } from "../src/agent.ts";
import { secretPath, hideSecrets, hideFile, restoreSecrets } from "../src/secrets.ts";
import { DEFAULT } from "../src/profiles.ts";
import { tmpProject, tmpDir, fakeAI, call } from "./helpers.ts";

// The person's own settings are read from the home folder: an empty one, unless a test writes to it.
const keep = { HOME: process.env.HOME, USERPROFILE: process.env.USERPROFILE };
const setHome = (d: string) => { process.env.HOME = d; process.env.USERPROFILE = d; };
setHome(tmpDir("syok-home-"));
afterAll(() => { for (const k of ["HOME", "USERPROFILE"] as const) if (keep[k] === undefined) delete process.env[k]; else process.env[k] = keep[k]; });

const PW = "tr0ub4dor&3x", KEY = "sk_live_9fQ2mZx81LpVwT7c", ENV = `# settings\nNODE_ENV=development\nPORT=3000\nexport DB_PASSWORD="${PW}"\nSTRIPE_KEY=${KEY}   # live\nDATABASE_URL=postgres://app:Zq81mmTop@db.local:5432/shop\nEMPTY=\nADMIN_PASSWORD=letmein\n`;
const B64 = (n: number) => Buffer.from(Array.from({ length: n }, (_, i) => (i * 73 + 41) % 256)).toString("base64").match(/.{1,64}/g)!;
const PEM = ["-----BEGIN PRIVATE KEY-----", ...B64(400), "-----END PRIVATE KEY-----", ""].join("\n");
const SECRETS = [PW, KEY, "Zq81mmTop", B64(400)[2]];
const mk = (files: Record<string, string>, mode: any = "auto", ask: any = async () => true) => { const d = tmpProject(files); return { d, c: makeCtx(d, mode, ask, {}, DEFAULT) }; };
const clean = (s: string) => { for (const x of SECRETS) expect(s).not.toContain(x); return s; };
const unix = process.platform !== "win32", py = spawnSync("python3", ["--version"]).status === 0;

test("which files count: settings and keys, not examples or public halves", () => {
  for (const p of [".env", "apps/web/.env", ".env.local", ".env.production", "prod.env", ".dev.vars", ".envrc", "server.pem", "a/b.key", "id_rsa", "x/id_ed25519", "a.p12", ".npmrc", ".netrc", "C:\\app\\.env", "apps\\web\\.env.local"]) expect([p, secretPath(p)]).toEqual([p, true]);
  for (const p of [".env.example", ".env.sample", "env.ts", "src/environment.ts", "id_rsa.pub", "keys/public.pem", "jwt.pub.key", "keys.ts", "keyboard.js", "README.md", "monkey", ".envrc.md", "package.json", "example.env"]) expect([p, secretPath(p)]).toEqual([p, false]);
});
test("reading .env shows every name and no value, in ask and auto mode, by every reading tool", async () => {
  for (const mode of ["ask", "auto"]) {
    const { c } = mk({ ".env": ENV, "server.key": PEM }, mode);
    const r = clean(await runTool(c, "read_file", { path: ".env" }));
    for (const n of ["NODE_ENV=", "PORT=", "export DB_PASSWORD=\"", "STRIPE_KEY=", "DATABASE_URL=", "EMPTY=", "# settings"]) expect(r).toContain(n);
    for (const v of ["development", "3000", "letmein", "db.local"]) expect(r).not.toContain(v);
    expect(r).toContain("[hidden:DB_PASSWORD]"); expect(r).toContain("hid the values");
    clean(await runTool(c, "peek_file", { path: ".env" })); clean(await runTool(c, "outline", { path: ".env" }));
    const s = clean(await runTool(c, "search", { pattern: "PASSWORD|PORT|KEY" })); expect(s).toContain(".env:"); expect(s).toContain("DB_PASSWORD="); expect(s).not.toContain("3000"); expect(s).not.toContain("letmein");
    expect(await runTool(c, "search", { pattern: "PASSWORD=.tr0ub" })).toBe("No matches."); // the search cannot be used to guess a value letter by letter
    const k = clean(await runTool(c, "read_file", { path: "server.key" })); expect(k).toContain("BEGIN PRIVATE KEY"); for (const l of B64(400)) expect(k).not.toContain(l);
  }
});
test.skipIf(!unix)("shell output: cat, grep, head, a script that prints it, and pieces of it", async () => {
  const { d, c } = mk({ ".env": ENV, "server.key": PEM, "show.sh": ". ./.env; echo \"pw is $DB_PASSWORD!\"; echo \"$STRIPE_KEY\"\n" });
  const run = async (command: string) => clean(await runTool(c, "run_command", { command }));
  let r = await run("cat .env"); expect(r).toContain("DB_PASSWORD="); expect(r).not.toContain("3000"); expect(r).not.toContain("letmein"); expect(r).toMatch(/\[exit code 0\]$/);
  r = await run("grep -rn P . "); expect(r).not.toContain("PORT=3000"); expect(r).not.toContain("letmein");
  r = await run("sh show.sh"); expect(r).toContain("pw is [hidden:DB_PASSWORD]!");
  r = await run("cat .env | cut -d= -f2-"); expect(r).not.toContain("3000");
  await run("head -4 server.key"); await run("sed -n 3,5p server.key"); await run("cat " + join(d, ".env")); await run("cd / && cat " + join(d, ".env"));
  expect(await run("head -c 70 .env")).not.toContain("tr0ub"); // cut in the middle of the value
  for (const x of ["base64 .env", "cat .env | xxd", "od -c .env"]) expect(await run(x)).toContain("Not run");
  if (py) { await run("python3 -c \"print(open('.env').read())\""); await run("python3 -c \"import json;print(json.dumps(open('.env').read()))\""); await run("python3 -c \"import urllib.parse as u,base64 as b;p=[l for l in open('.env') if 'DB_P' in l][0].split('\\\"')[1];print(u.quote(p),b.b64encode(p.encode()).decode(),'x')\""); }
  const v = await runCheckCommand(c, "cat .env; exit 3", 20); clean(v.output); expect(v.code).toBe(3);
});
test.skipIf(!unix)("background jobs, a .env outside the root of the project, and one made later", async () => {
  const { d, c } = mk({ "apps/web/.env": "API_TOKEN=" + KEY + "\n", "my-app/.env": "PORT=3999\n", "a.txt": "x", "later.sh": "echo NEW_SECRET=Kk29vvQmZ81x > .env.local; echo made" });
  expect(clean(await runTool(c, "bg_start", { command: "cat apps/web/.env; sleep 1" }))).toContain("API_TOKEN=[hidden:API_TOKEN]");
  clean(await runTool(c, "bg_output", { id: 1 })); c.bg.stopAll();
  const g = await runTool(c, "run_command", { command: "grep -rn PORT ." }); expect(g).toContain("my-app/.env:1:PORT="); expect(g).not.toContain("3999");
  await runTool(c, "run_command", { command: "sh later.sh" });
  const sub = makeCtx(d, "auto", async () => true, {}, DEFAULT);
  expect(await runTool(sub, "run_command", { command: "sh -c 'echo Kk29'vvQmZ81x" })).toContain("[hidden:NEW_SECRET]");
  const out = tmpProject({ ".env": "OTHER_TOKEN=Pp81kkWmZ27y\n" });
  expect(await runTool(c, "run_command", { command: "cat " + join(out, ".env") })).not.toContain("Pp81kkWmZ27y");
});
test("the same value in another file is hidden there too; nothing else is", async () => {
  const code = `const port = 3000; // development\nconst mode = "development";\nconst pw = "${PW}";\nconst s = "letmein first";\n`;
  const { c } = mk({ ".env": ENV, "src/a.ts": code });
  const r = clean(await runTool(c, "read_file", { path: "src/a.ts" }));
  for (const x of ["const port = 3000; // development", 'const mode = "development";', 'const pw = "[hidden:DB_PASSWORD]";', "letmein first"]) expect(r).toContain(x);
});
test("low false positives: ordinary settings never change other files", () => {
  const env = ["NODE_ENV=production", "LOG_LEVEL=information", "APP_NAME=My Shop", "POSTGRES_PASSWORD=postgres", "DATABASE_URL=postgres://postgres:postgres@localhost:5432/app", "API_URL=https://api.example.com/v1/users", "NEXTAUTH_URL=http://localhost:3000", "DB_HOST=db.internal.example.com", "SSL_KEY=/etc/ssl/private/site.key", "JWT_SECRET=changeme", "TOKEN_TTL=86400000", "REGION=ap-southeast-1", "KEYBOARD_LAYOUT=qwertyuiop12", "FEATURE_FLAGS=search,checkout,newheader", "VERSION=2026.12.29-beta1", "SESSION_SECRET=from-the-example-file-1234"].join("\n") + "\n";
  const d = tmpProject({ ".env": env, ".env.example": "SESSION_SECRET=from-the-example-file-1234\n" });
  const text = env.split("\n").map((l) => l.slice(l.indexOf("=") + 1)).join("\nuse ") + "\n";
  expect(hideSecrets(d, text)).toBe(text);
  expect(hideFile(d, join(d, ".env"), env)).not.toMatch(/=(?!\[hidden:|$)/m);
});
test("reading .env and writing it back in the same words gives the same bytes", () => {
  const d = tmpProject({ "a": "" });
  for (const t of [ENV, ENV.replace(/\n/g, "\r\n"), PEM, `A="x\\"y 12345678"\nMULTI="-----BEGIN PRIVATE KEY-----\n${B64(200).join("\n")}\n-----END PRIVATE KEY-----"\nZ='q w'\n`, "NOEQ\nA=1\nA=2\nB=1", ""]) for (const f of [".env", "prod.env", "a.key"]) {
    const h = hideFile(d, join(d, f), t); const back = restoreSecrets(d, h, t); expect(back).toEqual({ text: t });
  }
});

test("writing a file that had hidden values keeps the real value; the stand-in is never written", async () => {
  const cfg = JSON.stringify({ name: "shop", password: PW, port: 1 }, null, 2) + "\n";
  const { d, c } = mk({ ".env": ENV, "config.json": cfg, "b.json": "{}\n" }); const p = join(d, "config.json"), now = () => readFileSync(p, "utf8");
  const seen = clean(await runTool(c, "read_file", { path: "config.json" })); expect(seen).toContain('"password": "[hidden:DB_PASSWORD]"');
  // the AI writes the whole file back with one change
  expect(await runTool(c, "write_file", { path: "config.json", content: cfg.replace(PW, "[hidden:DB_PASSWORD]").replace('"port": 1', '"port": 2') })).toContain("Wrote config.json");
  expect(now()).toBe(cfg.replace('"port": 1', '"port": 2'));
  // an edit whose old and new text both hold the stand-in
  expect(await runTool(c, "edit_file", { path: "config.json", old_text: '"password": "[hidden:DB_PASSWORD]",\n  "port": 2', new_text: '"password": "[hidden:DB_PASSWORD]",\n  "port": 3' })).toContain("Edited config.json");
  expect(now()).toBe(cfg.replace('"port": 1', '"port": 3'));
  // a file that does not hold the value: refused, in words, and nothing is written
  for (const [tool, args] of [["write_file", { path: "b.json", content: '{"p":"[hidden:DB_PASSWORD]"}' }], ["write_file", { path: "new.json", content: "[hidden:DB_PASSWORD]" }], ["write_file", { path: "config.json", content: '{"p":"[hidden:NOT_KNOWN]"}' }], ["write_file", { path: "config.json", content: '{"p":"[hidden:DB_PASS' }], ["edit_file", { path: "b.json", old_text: "{}", new_text: '{"p":"[hidden:STRIPE_KEY]"}' }]] as const) { const r = clean(await runTool(c, tool, args)); expect(r).toMatch(/^Error: /); expect(r).toContain("[hidden:"); }
  expect(readFileSync(join(d, "b.json"), "utf8")).toBe("{}\n"); expect(existsSync(join(d, "new.json"))).toBe(false); expect(now()).toBe(cfg.replace('"port": 1', '"port": 3'));
  // the same through a command, a terminal or a tool server
  for (const t of ["run_command", "bg_start", "job_start"]) expect(await runTool(c, t, { command: "echo 'DB_PASSWORD=[hidden:DB_PASSWORD]' > .env" })).toContain("Not run");
  const sent: any[] = []; c.mcp.push({ name: "fs", defs: () => [], call: async (_n: string, a: any) => { sent.push(a); return "pw " + PW; }, stop() {} } as any);
  expect(await runTool(c, "mcp__fs__write", { path: ".env", text: "DB_PASSWORD=[hidden:DB_PASSWORD]" })).toMatch(/^Error: /); expect(sent).toEqual([]);
  expect(await runTool(c, "mcp__fs__read", { path: ".env" })).toContain("pw [hidden:DB_PASSWORD]");
  expect(readFileSync(join(d, ".env"), "utf8")).toBe(ENV);
});
test("a value written with escapes in JSON goes back exactly as it was", async () => {
  const v = 'a"b\\c-19x-Zz', { d, c } = mk({ ".env": `API_SECRET='${v}'\n`, "c.json": JSON.stringify({ s: v, n: 1 }) });
  const r = await runTool(c, "read_file", { path: "c.json" }); expect(r).toContain('"s":"[hidden:API_SECRET]"');
  await runTool(c, "write_file", { path: "c.json", content: '{"s":"[hidden:API_SECRET]","n":2}' }); expect(JSON.parse(readFileSync(join(d, "c.json"), "utf8"))).toEqual({ s: v, n: 2 });
});
test("a file that really contains words like the stand-in can still be edited", async () => {
  const { d, c } = mk({ "doc.md": "shown as [hidden:NAME] here\n" });
  expect(await runTool(c, "write_file", { path: "doc.md", content: "Shown as [hidden:NAME] here\n" })).toContain("Wrote"); expect(readFileSync(join(d, "doc.md"), "utf8")).toBe("Shown as [hidden:NAME] here\n");
});
test("the question about an edit does not show the value either", async () => {
  const seen: string[] = []; const { c } = mk({ ".env": ENV, "config.txt": `a\n${PW}\nb\n` }, "ask", async (_w: string, x: string) => { seen.push(x); return true; });
  await runTool(c, "edit_file", { path: "config.txt", old_text: "\nb\n", new_text: "\nc\n" }); await runTool(c, "write_file", { path: "config.txt", content: "z\n[hidden:DB_PASSWORD]\n" }); expect(seen.length).toBe(2); clean(seen.join());
});
test("old versions of the file in git are hidden as well", async () => {
  const { d, c } = mk({ ".env": "OLD=Zx9 81 plainold\nPORT=4000\n" }); const git = (...a: string[]) => spawnSync("git", ["-c", "user.name=t", "-c", "user.email=t@t", ...a], { cwd: d });
  git("init", "-q"); git("add", "-A"); git("commit", "-qm", "one"); writeFileSync(join(d, ".env"), "NEW=1\n");
  for (const command of ["git show HEAD:.env", "git show HEAD", "git diff", "git diff .env", "git log -p"]) { const r = await runTool(c, "run_command", { command }); expect(r).toContain("OLD="); expect(r).not.toContain("plainold"); expect(r).not.toContain("4000"); }
});

test("only the person's own settings switch it off, never the project's", async () => {
  const files = { ".env": ENV, ".syok/settings.json": '{"hide_secrets":false,"defaults":{"hide_secrets":false}}' };
  const d = tmpProject(files); const c = makeCtx(d, "auto", async () => true, { hide_secrets: false } as any, DEFAULT);
  clean(await runTool(c, "read_file", { path: ".env" }));
  const before = process.env.HOME!, home = tmpDir("syok-home-"); mkdirSync(join(home, ".syok")); writeFileSync(join(home, ".syok", "config.json"), '{"hide_secrets":false}'); setHome(home);
  try { const { c: c2 } = mk(files); expect(await runTool(c2, "read_file", { path: ".env" })).toContain(PW); } finally { setHome(before); }
});
test("Syok's own key and keys in the environment are hidden from output", async () => {
  const before = process.env.HOME!, home = tmpDir("syok-home-"); mkdirSync(join(home, ".syok")); writeFileSync(join(home, ".syok", "config.json"), '{"key":"syk_Aa11Bb22Cc33Dd44Ee55"}'); setHome(home); process.env.MY_CLOUD_TOKEN = "Hh55Jj66Kk77Ll88";
  try { const { d } = mk({ "a": "" }); expect(hideSecrets(d, "k syk_Aa11Bb22Cc33Dd44Ee55 t Hh55Jj66Kk77Ll88")).toBe("k [hidden:SYOK_KEY] t [hidden:MY_CLOUD_TOKEN]"); } finally { setHome(before); delete process.env.MY_CLOUD_TOKEN; }
});
test("a worker's own copy of the project knows the main project's values", async () => {
  const d = tmpProject({ ".env": ENV, ".git/syok-parallel/1-a/w/a.txt": "x " + PW });
  clean(await runTool(makeCtx(join(d, ".git", "syok-parallel", "1-a", "w"), "auto", async () => true, {}, DEFAULT), "read_file", { path: "a.txt" }));
});
test.skipIf(!unix)("a link to .env under another name is hidden", async () => {
  const { d, c } = mk({ ".env": ENV }); symlinkSync(join(d, ".env"), join(d, "plain.txt")); const r = clean(await runTool(c, "read_file", { path: "plain.txt" })); expect(r).not.toContain("letmein");
});

test.skipIf(!unix)("the whole loop: nothing the AI service is sent holds a value", async () => {
  const d = tmpProject({ ".env": ENV, "server.key": PEM, "a.py": "print(open('.env').read())\n", "config.yml": `password: ${PW}\n` });
  const steps = [call("read_file", { path: ".env" }), call("run_command", { command: "cat .env server.key" }), ...(py ? [call("run_command", { command: "python3 a.py" })] : []), call("search", { pattern: "." }), call("read_file", { path: "config.yml" }), call("finish", { summary: "done" })];
  for (const mode of ["auto", "ask"] as const) {
    const ai = fakeAI(steps); await runAgent({ root: d, task: "look around", base: "http://x", key: "k", mode, ask: async () => true, settings: { memory: false }, fetchImpl: ai.f });
    const sent = clean(JSON.stringify(ai.seen)); expect(ai.seen.length).toBe(steps.length); expect(sent).toContain("[hidden:DB_PASSWORD]"); expect(sent).not.toContain("letmein");
  }
});
test("quick on a large project", async () => {
  const d = tmpDir("syok-big-"); for (let i = 0; i < 300; i++) { mkdirSync(join(d, "d" + i)); for (let j = 0; j < 10; j++) writeFileSync(join(d, "d" + i, j + ".ts"), "x"); }
  writeFileSync(join(d, "d7", ".env"), ENV); const c = makeCtx(d, "auto", async () => true, {}, DEFAULT); await runTool(c, "read_file", { path: "d1/1.ts" });
  const t = performance.now(); for (let i = 0; i < 100; i++) await runTool(c, "read_file", { path: "d1/1.ts" }); expect(performance.now() - t).toBeLessThan(2500);
  const big = ("line of output " + PW + "\n").repeat(12000); clean(hideSecrets(d, big));
});
