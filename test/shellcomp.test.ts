import { describe, expect, test, afterAll, beforeAll } from "bun:test";
import { mkdtempSync, mkdirSync, writeFileSync, rmSync, readFileSync, chmodSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { COMMANDS, bashScript, zshScript, fishScript, pwshScript, candidates } from "../src/shellcomp.ts";

const REPO = resolve(import.meta.dir, "..");
const MAIN = join(REPO, "src", "main.ts");
const tmp = mkdtempSync(join(tmpdir(), "syok-comp-"));
const proj = join(tmp, "proj"), home = join(tmp, "home"), bin = join(tmp, "bin");
beforeAll(() => {
  mkdirSync(join(proj, ".syok", "skills", "alpha-skill"), { recursive: true });
  writeFileSync(join(proj, ".syok", "skills", "alpha-skill", "SKILL.md"), "---\nname: alpha-skill\n---\nDo it.\n");
  writeFileSync(join(proj, ".syok", "skills", "beta-note.md"), "Do that.\n");
  mkdirSync(join(home, ".syok", "skills", "home-skill"), { recursive: true });
  writeFileSync(join(home, ".syok", "skills", "home-skill", "SKILL.md"), "Hi.\n");
  mkdirSync(join(proj, ".syok", "sessions"), { recursive: true });
  writeFileSync(join(proj, ".syok", "sessions", "20260101000000-aaaa.json"), "{}");
  writeFileSync(join(proj, ".syok", "sessions", "20260102000000-bbbb.json"), "{}");
  mkdirSync(join(proj, ".syok", "plugins", "my-plug"), { recursive: true });
  writeFileSync(join(proj, "profiles.json"), JSON.stringify({ "tight-memory": {}, "quick-edits": {} }));
  writeFileSync(join(proj, ".syok", "settings.json"), JSON.stringify({ model: "my-own-model" }));
  mkdirSync(bin, { recursive: true });
  writeFileSync(join(bin, "syok"), `#!/bin/sh\nSYOK_COMPLETE_CWD="${proj}" HOME="${home}" exec bun ${MAIN} "$@"\n`);
  chmodSync(join(bin, "syok"), 0o755);
});
afterAll(() => rmSync(tmp, { recursive: true, force: true }));

const helpText = (): string => { const src = readFileSync(MAIN, "utf8"); const m = src.match(/const HELP = `([\s\S]*?)`;\n/); expect(m).not.toBeNull(); return m![1]; };
const run = (args: string[], extraEnv: Record<string, string> = {}) => Bun.spawnSync(["bun", MAIN, ...args], { cwd: proj, env: { ...process.env, HOME: home, ...extraEnv } });
const has = (sh: string) => Bun.spawnSync(["sh", "-c", `command -v ${sh}`]).exitCode === 0;

describe("drift guard", () => {
  test("every top-level command in the help text is in COMMANDS", () => {
    const first = [...helpText().matchAll(/^ {2,4}syok ([a-z][a-z0-9-]*)/gm)].map((m) => m[1]);
    expect(first.length).toBeGreaterThan(30);
    const missing = [...new Set(first)].filter((c) => !(c in COMMANDS));
    expect(missing).toEqual([]);
  });
  test("every COMMANDS entry is a real command named in the help text", () => {
    const h = helpText();
    const fake = Object.keys(COMMANDS).filter((c) => !new RegExp(`syok ${c}(?![a-z0-9-])`).test(h));
    expect(fake).toEqual([]);
  });
});

describe("scripts", () => {
  const all: Record<string, string> = { bash: bashScript(), zsh: zshScript(), fish: fishScript(), pwsh: pwshScript() };
  test("non-empty and mention every command", () => {
    for (const [name, s] of Object.entries(all)) {
      expect(s.length).toBeGreaterThan(100);
      for (const c of Object.keys(COMMANDS)) expect(`${name}:${s.includes(c)}`).toBe(`${name}:true`);
    }
  });
  const syntax = (shell: string, file: string, ext: string, args: (f: string) => string[]) => {
    const f = join(tmp, file + ext); writeFileSync(f, all[file === "ps" ? "pwsh" : file]);
    const r = Bun.spawnSync(args(f)); return { ok: r.exitCode === 0, err: r.stderr.toString() };
  };
  test("bash -n", () => { const r = syntax("bash", "bash", ".sh", (f) => ["bash", "-n", f]); expect(r.err).toBe(""); expect(r.ok).toBe(true); });
  test.skipIf(!has("zsh"))("zsh -n", () => { const r = syntax("zsh", "zsh", ".zsh", (f) => ["zsh", "-n", f]); expect(r.err).toBe(""); expect(r.ok).toBe(true); });
  test.skipIf(!has("fish"))("fish --no-execute", () => { const r = syntax("fish", "fish", ".fish", (f) => ["fish", "--no-execute", f]); expect(r.err).toBe(""); expect(r.ok).toBe(true); });
  test.skipIf(!has("pwsh"))("powershell parses", () => {
    const f = join(tmp, "s.ps1"); writeFileSync(f, all.pwsh);
    const r = Bun.spawnSync(["pwsh", "-NoProfile", "-Command", `$e=$null;[void][System.Management.Automation.Language.Parser]::ParseFile('${f}',[ref]$null,[ref]$e); if($e.Count){$e|Out-String|Write-Error; exit 1}`]);
    expect(r.exitCode).toBe(0);
    // PowerShell itself needs 0.3 to 4.5 seconds to start on GitHub's machines (measured in 6 runs, 24 Dec 2026) and twice took
    // more than the usual 5: this test waits for a cold start. What it checks is unchanged: the script parses, exit code 0.
  }, 30_000);
});

describe("real bash completion", () => {
  const complete = (line: string, cword: number) => {
    const f = join(tmp, "comp.sh"); writeFileSync(f, bashScript());
    const words = line.split(" ").map((w) => `'${w}'`).join(" ");
    const script = `export PATH="${bin}:$PATH"; source "${f}"; COMP_WORDS=(${words}); COMP_CWORD=${cword}; _syok_complete; printf '%s\\n' "\${COMPREPLY[@]}"`;
    const r = Bun.spawnSync(["bash", "-c", script]); expect(r.exitCode).toBe(0);
    return r.stdout.toString().split("\n").filter(Boolean);
  };
  test("syok ski -> skill, skills", () => { expect(complete("syok ski", 1).sort()).toEqual(["skill", "skills"]); });
  test("syok skill <space> -> add and the skill names", () => {
    const r = complete("syok skill ", 2);
    expect(r).toContain("add"); expect(r).toContain("alpha-skill"); expect(r).toContain("beta-note"); expect(r).toContain("home-skill");
  });
});

describe("__complete", () => {
  test("model, profile, mode values", () => {
    expect(candidates(["--model", ""], proj)).toEqual(["syok-coder", "syok-auto", "syok-glm", "my-own-model"]);
    expect(candidates(["--model", "my"], proj)).toEqual(["my-own-model"]);
    expect(candidates(["--profile", ""], proj)).toEqual(["tight-memory", "quick-edits"]);
    expect(candidates(["--mode", "a"], proj).sort()).toEqual(["accept-edits", "ask", "auto"]);
  });
  test("skill, session, plugin names", () => {
    expect(candidates(["skill", ""], proj, home).sort()).toEqual(["add", "alpha-skill", "beta-note", "home-skill"]);
    expect(candidates(["--resume", ""], proj)).toEqual(["20260102000000-bbbb", "20260101000000-aaaa"]);
    expect(candidates(["plugin", "remove", ""], proj, home)).toEqual(["my-plug"]);
    expect(candidates(["completion", ""], proj)).toEqual(["bash", "zsh", "fish", "powershell"]);
    expect(candidates(["plugin", "list", ""], proj)).toEqual([]);
  });
  test("the real command prints one per line and writes nothing", () => {
    const r = run(["__complete", "--resume", ""], { SYOK_COMPLETE_CWD: proj });
    expect(r.exitCode).toBe(0);
    expect(r.stdout.toString()).toBe("20260102000000-bbbb\n20260101000000-aaaa\n");
    expect(r.stderr.toString()).toBe("");
  });
  test("a missing project folder gives nothing and no error", () => {
    expect(candidates(["--resume", ""], join(tmp, "nope"))).toEqual([]);
    expect(candidates(["--profile", ""], join(tmp, "nope"))).toEqual([]);
  });
});

describe("syok completion", () => {
  test("unknown shell exits 2", () => { const r = run(["completion", "nope"]); expect(r.exitCode).toBe(2); expect(r.stdout.toString()).toBe(""); });
  test("no shell shows how to turn it on", () => { const r = run(["completion"]); expect(r.exitCode).toBe(0); expect(r.stdout.toString()).toContain("source <(syok completion bash)"); });
  test("stdout is only the script", () => {
    for (const [sh, gen] of [["bash", bashScript], ["zsh", zshScript], ["fish", fishScript], ["powershell", pwshScript]] as const) {
      const r = run(["completion", sh]); expect(r.exitCode).toBe(0); expect(r.stdout.toString()).toBe(gen());
    }
  });
});
