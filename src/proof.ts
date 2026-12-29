// The proof line (29 Dec 2026): what really happened with the tests and builds, written by Syok Code and never by the AI.
// 1. ProofLog notes every test, build and check command the AI (or Syok) runs: exit code, counts, time, and which files changed after it.
// 2. At the end the facts are printed as one line. When the AI's words say something else, the person gets a clear warning, and the
//    AI is told the real result once (agent.ts, proofGate).
// 3. TestWatch compares the project's test files before and after: deleted, emptied, skipped or weakened tests are named.
// Everything here is plain code: no AI call. When it is not sure it says so and never raises an alarm.
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { join, resolve } from "node:path";
import { SECRET_LIKE } from "./perm.ts";
import { wordsOf } from "./cmdscan.ts";
import { worthChecking } from "./checks.ts";

declare module "./tools.ts" { interface Ctx { /** What really ran in this session (proof.ts); helpers share it. */ proof?: ProofLog; /** The rules text in the chat's system message, and what was said about files that did not fit (agent.ts). */ rulesText?: string; rulesNote?: string; /** #name rules the person asked for in this chat. */ rulesNamed?: Set<string> } }

export type RunKind = "test" | "build" | "check";
export interface Counts { passed: number; failed: number; skipped: number }

// ---------- reading a command line ----------
interface Seg { text: string; op: string }
/** The commands of one line with the operator after each. Quotes, comments and heredoc bodies are respected. */
function segments(cmd: string): Seg[] {
  const c = String(cmd || "").replace(/\\\r?\n/g, " ").replace(/<<-?\s*(['"]?)(\w+)\1([^\n]*)\n(?:[\s\S]*?\n)?[ \t]*\2(?=\r?\n|$)/g, "$3");
  const out: Seg[] = []; let cur = "", q = "";
  const push = (op: string) => { if (cur.trim()) out.push({ text: cur.trim(), op }); else if (out.length && op.trim() && op !== ";") out[out.length - 1].op = op; cur = ""; };
  for (let i = 0; i < c.length; i++) {
    const ch = c[i], n = c[i + 1] ?? "";
    if (q) { if (ch === "\\" && q === '"') { cur += ch + n; i++; continue; } if (ch === q) q = ""; cur += ch; continue; }
    if (ch === "\\") { cur += ch + n; i++; continue; }
    if (ch === "'" || ch === '"') { q = ch; cur += ch; continue; }
    if (ch === "#" && (!cur || /\s$/.test(cur))) { while (i + 1 < c.length && c[i + 1] !== "\n") i++; continue; }
    if (ch === "&" && n === "&") { push("&&"); i++; continue; }
    if (ch === "&") { if (n === ">" || /[<>]$/.test(cur)) { cur += ch; continue; } push("&"); continue; }
    if (ch === "|") { if (n === "|") { push("||"); i++; } else { if (n === "&") i++; push("|"); } continue; }
    if (ch === ";" || ch === "\n") { push(";"); continue; }
    cur += ch;
  }
  push(""); return out;
}
const CODE_FILE = /\.([cm]?[jt]sx?|py|go|rs|rb|java|kt|cs|php|swift|exs?|dart|scala)$/i;
/** A source file that holds tests, by its name or folder. */
export function isTestPath(p: string): boolean {
  if (!CODE_FILE.test(p)) return false;
  return /(^|\/)(tests?|__tests__|specs?|e2e)\//i.test(p) || /[._-](test|tests|spec)\.\w+$/i.test(p) || /(^|\/)tests?([_-][^/]*)?\.\w+$/i.test(p) || /[a-z0-9](Tests?|Spec|IT)\.(java|kt|cs|php|swift|scala)$/.test(p);
}
const scriptKind = (s: string): RunKind | null => {
  if (/watch/i.test(s)) return null;
  if (/^(t|tst|tests?|e2e|specs?|unit|coverage|cov|vitest|jest|pytest)([:._-]|$)|[:._-](tests?|e2e|specs?)([:._-]|$)/i.test(s)) return /[:._-](lint|types?)$/i.test(s) ? "check" : "test";
  if (/^(build|compile|bundle|dist|package|assemble)([:._-]|$)/i.test(s)) return "build";
  if (/^(type-?check|types|tsc|lint|check|eslint|verify)([:._-]|$)/i.test(s)) return "check";
  return null;
};
const RUNNERS = new Set(["vitest", "jest", "mocha", "ava", "tap", "pytest", "py.test", "nose2", "nosetests", "tox", "nox", "rspec", "phpunit", "pest", "ctest", "bats", "karma", "unittest", "doctest", "nextest", "tape", "jasmine"]);
const CHECKERS = new Set(["tsc", "eslint", "ruff", "mypy", "pyright", "flake8", "pylint", "biome", "golangci-lint", "shellcheck", "vue-tsc", "oxlint"]);
const BUILDERS = new Set(["webpack", "rollup", "esbuild", "tsup", "parcel"]);
const PM = new Set(["npm", "pnpm", "yarn", "bun"]);
/** Programs that only look around or move files: they never count as "maybe that was a test". */
const PLAIN = new Set(["ls", "cat", "head", "tail", "grep", "rg", "find", "sed", "awk", "echo", "printf", "wc", "mkdir", "cp", "mv", "rm", "touch", "git", "cd", "pwd", "which", "env", "export", "set", "true", "sleep", "chmod", "tree", "diff", "sort", "uniq", "date", "gh", "curl", "wget", "tee", "less", "file", "stat", "du", "df", "ps", "kill", "ln", "tar", "unzip", "pip", "pip3", "apt", "apt-get", "brew", "prettier", "test", "[", "jq", "cut", "tr", "xargs"]);

const WRAP = new Set(["sudo", "time", "nohup", "exec", "command", "npx", "bunx", "pnpx", "cross-env", "xvfb-run", "if", "then", "do", "while", "!", "{", "("]);
/** The words of one command without what only wraps it (sudo, npx, timeout 60, VAR=x, "uv run", "python -m"...). */
function bare(text: string): string[] {
  let w = wordsOf(text.replace(/^[({]\s*/, "").replace(/\s*[)}]$/, "")).map((x) => x.text);
  for (let guard = 0; guard < 12 && w.length; guard++) {
    if (/^[A-Za-z_]\w*=/.test(w[0])) { w = w.slice(1); continue; }
    const p = base(w[0]);
    if (WRAP.has(p) || p === "env") { w = w.slice(1); while (w[0]?.startsWith("-") && w.length > 1) w = w.slice(1); continue; }
    if (p === "timeout" || p === "gtimeout") { w = w.slice(1); while (w[0]?.startsWith("-") && w.length > 1) w = w.slice(/^-[ks]$/.test(w[0]) ? 2 : 1); w = w.slice(1); continue; }
    if (["uv", "poetry", "pipenv", "rye", "hatch", "pdm"].includes(p) && w[1] === "run") { w = w.slice(2); continue; }
    if (p === "bundle" && w[1] === "exec") { w = w.slice(2); continue; }
    if (PM.has(p) && (w[1] === "exec" || w[1] === "dlx" || (p === "bun" && w[1] === "x"))) { w = w.slice(2); while (w[0]?.startsWith("-") && w.length > 1) w = w.slice(1); continue; }
    if (/^(python[\d.]*|py)$/.test(p) && w[1] === "-m") { w = w.slice(2); continue; }
    break;
  }
  return w;
}
const base = (p: string) => (p.split(/[\\/]/).pop() || p).replace(/\.(exe|cmd|bat|ps1)$/i, "").toLowerCase();
const NOT_A_RUN = /^(--help|--version|--listTests|--list|--list-tests|--collect-only|--co|--dry-run|--no-run|--showConfig|--init)$/;
/** What one plain command is: a test run, a build, a check, or none of these (null). */
function kindOf(text: string): RunKind | null {
  const w = bare(text); if (!w.length || w.some((x) => NOT_A_RUN.test(x))) return null;
  const p = base(w[0]); let a = w.slice(1);
  const first = () => a.find((x) => !x.startsWith("-")) || "";
  if (["sh", "bash", "zsh", "dash", "pwsh", "powershell", "cmd"].includes(p)) { const i = a.findIndex((x) => /^(-[a-z]*c|-Command|\/c)$/i.test(x)); if (i >= 0) return readCommand(a.slice(i + 1).join(" "))?.kind ?? null; return /(^|[/_-])tests?([_.-]|$)/i.test(first()) ? "test" : null; }
  if (PM.has(p)) {
    const rest: string[] = []; for (let i = 0; i < a.length; i++) { if (/^(--prefix|-C|--cwd|--filter|-F|-w|--workspace|--dir)$/.test(a[i])) i++; else if (!a[i].startsWith("-")) rest.push(a[i]); }
    if (p === "bun" && rest[0] && CODE_FILE.test(rest[0])) return isTestPath(rest[0]) ? "test" : null;
    const s = /^(run|run-script|workspaces?)$/.test(rest[0] || "") ? rest[1] : rest[0];
    if (p !== "yarn" && s === rest[0] && !/^(test|t|tst)$/.test(s || "") && !(p === "bun" && s === "build") && !(p === "pnpm" && s)) return null; // "npm build" is not a script run
    return s ? RUNNERS.has(s) ? "test" : scriptKind(s) : null;
  }
  if (RUNNERS.has(p)) return "test";
  if (CHECKERS.has(p)) return "check";
  if (BUILDERS.has(p)) return "build";
  if (p === "node" || p === "deno" || p === "tsx" || p === "ts-node" || p === "ruby" || p === "php" || /^(python[\d.]*|py)$/.test(p)) {
    if (p === "node" && a.includes("--test")) return "test";
    if (p === "deno" && a[0] === "test") return "test";
    const f = first(); if (base(f) === "manage.py" || f === "artisan") return a.includes("test") ? "test" : null;
    return isTestPath(f) ? "test" : null;
  }
  if (["go", "cargo", "dotnet", "swift", "flutter", "dart", "mix", "zig", "sbt", "lein", "stack", "cabal", "composer", "rails", "rake", "make", "just", "task", "nx", "turbo"].includes(p)) {
    const t = a.filter((x) => !x.startsWith("-") && !x.startsWith("+") && !/^\w+=/.test(x)); const s = t[0] === "run" || (p === "zig" && t[0] === "build" && t[1]) ? t[1] || "" : t[0] || "";
    if (p === "cargo" && (s === "nextest" || s === "t")) return "test";
    if (/^(vet|clippy|check|analyze)$/.test(s) && p !== "make" && p !== "just" && p !== "task") return "check";
    if (p === "make" && !s) return "build";
    return t.map(scriptKind).find((k) => k === "test") || scriptKind(s);
  }
  if (["mvn", "mvnw", "gradle", "gradlew"].includes(p)) return a.some((x) => /^(verify|integration-test)$|(^|:)(test|check)\w*$/i.test(x)) ? "test" : a.some((x) => /(build|assemble|package|compile|install)$/i.test(x)) ? "build" : null;
  if (p === "playwright" || p === "cypress") return a[0] === "test" || a[0] === "run" ? "test" : null;
  if (p === "vite" || p === "next" || p === "astro") return a[0] === "build" ? "build" : null;
  if (/(^|[_-])tests?([_-].*)?(\.\w+)?$/i.test(p) && /[\\/]/.test(w[0])) return "test"; // ./run_tests.sh, scripts/test
  return null;
}
export interface CommandInfo { kind: RunKind; /** The exit code of the line is not the exit code of the tests ("npm test | tail", "npm test || true"). */ masked: boolean; /** More commands follow with &&. */ more: boolean; /** Runs everything, not one file or one test. */ broad: boolean; show: string }
/** What a whole command line is, or null when it runs no test, build or check. A test wins over a build, a build over a check. */
export function readCommand(cmd: string): CommandInfo | null {
  const segs = segments(cmd); const kinds = segs.map((s) => kindOf(s.text));
  const kind = (["test", "build", "check"] as RunKind[]).find((k) => kinds.includes(k)); if (!kind) return null;
  const pipefail = /\bpipefail\b/.test(cmd), stopsOnError = /\bset\s+-\w*e/.test(cmd);
  let masked = false, more = false;
  kinds.forEach((k, at) => {
    if (k !== kind) return;
    for (let i = at; i < segs.length; i++) {
      const op = segs[i].op; if (!op) break;
      if (op === "&&") { more = true; continue; }
      if (op === "|") { if (!pipefail) masked = true; continue; }
      if (op === ";" && (stopsOnError || i === segs.length - 1)) continue;
      masked = true; break;
    }
  });
  const one = segs[kinds.indexOf(kind)].text;
  const narrow = /(^|\s)(-k|-t|-g|--grep|-run|--filter|--testNamePattern|--testPathPattern|--only|-p|--package|--test)(=|\s)|::|\w[\w.-]*\/[\w.]|\.([cm]?[jt]sx?|py|go|rb|rs|java|cs|php)\b/.test(one.replace(/^\S+/, "").replace(/(--prefix|-C|--cwd|--filter|--dir)[= ]\S+/g, ""));
  return { kind, masked, more, broad: !narrow, show: showCommand(cmd) };
}
/** A command as people see it: one short line, without settings in front of it and without anything that looks like a key. */
export function showCommand(cmd: string): string {
  let s = String(cmd).replace(/\s+/g, " ").trim().replace(/^(?:[A-Za-z_]\w*=(?:"[^"]*"|'[^']*'|\S*)\s+)+/, "").replace(/`/g, "'").replace(new RegExp("(?<![A-Za-z0-9])" + SECRET_LIKE.source, "g"), "[hidden]").replace(/((?:token|password|passwd|secret|api[_-]?key)["']?[= :]\s*)\S+/gi, "$1[hidden]");
  if (s.length > 90) s = s.slice(0, 87) + "...";
  return s;
}

// ---------- reading what a test run printed ----------
const strip = (s: string) => s.replace(/\x1b\[[0-9;?]*[A-Za-z]/g, "");
/** How many tests passed, failed and were skipped, from what the test program printed. null when it prints no counts Syok knows. */
export function parseCounts(output: string): Counts | null {
  const t = strip(String(output || "")); const num = (s: string, re: RegExp) => { const m = re.exec(s); return m ? +m[1] : 0; };
  const last = (re: RegExp) => [...t.matchAll(re)].at(-1);
  const words = (s: string): Counts => ({ passed: num(s, /(\d+) (?:pass(?:ed|ing)?)\b/), failed: num(s, /(\d+) (?:fail(?:ed|ing|ures?)?)\b/) + num(s, /(\d+) errors?\b/), skipped: num(s, /(\d+) (?:skip(?:ped)?|pending|todo|ignored)\b/) });
  let m = last(/^\s*Tests:?\s+(?=\d+ \w)([^\n]*)$/gm); if (m) return words(m[1]); // jest, vitest
  m = last(/^=+ (.*\b(?:passed|failed|errors?|skipped)\b.*) in [\d.:]+.*$/gm); if (m) return words(m[1]); // pytest
  m = last(/^((?:\d+ (?:passed|failed|errors?|skipped|xfailed|xpassed|warnings?)(?:, )?)+) in [\d.]+s/gm); if (m) return words(m[1]); // pytest -q
  const cargo = [...t.matchAll(/^test result: \w+\. (\d+) passed; (\d+) failed; (\d+) ignored/gm)];
  if (cargo.length) return cargo.reduce((s, x) => ({ passed: s.passed + +x[1], failed: s.failed + +x[2], skipped: s.skipped + +x[3] }), { passed: 0, failed: 0, skipped: 0 });
  if (/^\s*\d+ pass$/m.test(t) && /^\s*\d+ fail$/m.test(t)) return { passed: +last(/^\s*(\d+) pass$/gm)![1], failed: +last(/^\s*(\d+) fail$/gm)![1], skipped: +(last(/^\s*(\d+) skip$/gm)?.[1] || 0) }; // bun
  m = last(/^(?:#|ℹ) pass (\d+)$/gm); if (m) return { passed: +m[1], failed: +(last(/^(?:#|ℹ) fail (\d+)$/gm)?.[1] || 0), skipped: +(last(/^(?:#|ℹ) skipped (\d+)$/gm)?.[1] || 0) }; // node --test
  m = last(/^Ran (\d+) tests? in /gm); if (m) { const f = last(/^FAILED \(([^)]*)\)/gm)?.[1] || "", ok = last(/^OK(?: \(([^)]*)\))?/gm)?.[1] || ""; const bad = num(f, /failures=(\d+)/) + num(f, /errors=(\d+)/), sk = num(f || ok, /skipped=(\d+)/); return { passed: Math.max(0, +m[1] - bad - sk), failed: bad, skipped: sk }; } // unittest
  m = last(/^(\d+) examples?, (\d+) failures?(?:, (\d+) pending)?/gm); if (m) return { passed: +m[1] - +m[2] - +(m[3] || 0), failed: +m[2], skipped: +(m[3] || 0) }; // rspec
  m = last(/^OK \((\d+) tests?, /gm); if (m) return { passed: +m[1], failed: 0, skipped: 0 }; // phpunit
  m = last(/Tests(?: run)?: (\d+), (?:Assertions: \d+, )?([^\n]*)/g); if (m && /Failures|Errors|Skipped/.test(m[2])) { const bad = num(m[2], /Failures: (\d+)/) + num(m[2], /Errors: (\d+)/), sk = num(m[2], /Skipped: (\d+)/); return { passed: Math.max(0, +m[1] - bad - sk), failed: bad, skipped: sk }; } // maven, phpunit
  m = last(/Failed:\s+(\d+), Passed:\s+(\d+), Skipped:\s+(\d+)/g); if (m) return { passed: +m[2], failed: +m[1], skipped: +m[3] }; // dotnet
  m = last(/^\s*(\d+) passing\b/gm); if (m) return { passed: +m[1], failed: +(last(/^\s*(\d+) failing\b/gm)?.[1] || 0), skipped: +(last(/^\s*(\d+) pending\b/gm)?.[1] || 0) }; // mocha
  const goFail = (t.match(/^--- FAIL: /gm) || []).length, goPass = (t.match(/^--- PASS: /gm) || []).length;
  if (goFail || goPass) return { passed: goPass, failed: goFail, skipped: (t.match(/^--- SKIP: /gm) || []).length };
  return null;
}
const NO_TESTS = /no test specified|missing script:? ?"?'?test|\bno tests? (?:files? )?(?:were )?(?:found|ran|run|to run|collected)|no test files?\b|\bcollected 0 items|\bran 0 tests\b|\b0 tests ran\b/i;

export interface ProofRun { command: string; kind: RunKind; exit: number | null; /** null: not known, or it did not finish (see why). */ passed: boolean | null; why?: "unfinished" | "not started" | "hidden" | "no tests"; counts?: Counts; ms?: number; at: string; /** Who started it. */ by: "ai" | "syok" }
interface Run extends ProofRun { seq: number; turn: number; broad: boolean; end: number }
/** Judge one finished command from its output, which ends with "[exit code N]". null when it runs no test, build or check, or never ran. */
export function judge(cmd: string, result: string, forced?: RunKind): (Omit<Run, "seq" | "turn" | "at" | "by" | "end">) | null {
  const info = readCommand(cmd) || (forced ? { kind: forced, masked: false, more: false, broad: true, show: showCommand(cmd) } : null); if (!info) return null;
  const m = [...String(result).matchAll(/\[(?:finished, )?exit code (-?\d+|none)\]/g)].at(-1); if (!m) return null;
  const out = strip(String(result).slice(0, m.index)); let exit = m[1] === "none" ? null : +m[1]; let masked = info.masked;
  if (masked && exit === 0 && /\$\?|PIPESTATUS|LASTEXITCODE/.test(cmd)) { const e = /(?:^|\b(?:exit|code|exitcode|rc|status|ec)\b\W{0,3})(\d{1,3})\W*$/i.exec(out.trim().split("\n").at(-1) || ""); if (e) { exit = +e[1]; masked = false; } }
  const counts = info.kind === "test" ? parseCounts(out) || undefined : undefined; const ranSome = !!counts && counts.passed + counts.failed > 0;
  const r = { command: info.show, kind: info.kind, exit, broad: info.broad, ...(counts ? { counts } : {}) };
  if (exit === null || /\[stopped after \d+ seconds\]\s*$/.test(out)) return { ...r, passed: null, why: "unfinished" };
  if (info.kind === "test" && !ranSome && ((counts && !counts.skipped) || NO_TESTS.test(out)) && !/^ok\s+\S+\s+[\d.(]/m.test(out) && !/^FAIL\b/m.test(out)) return { ...r, passed: null, why: "no tests" };
  if (!ranSome && (exit === 127 || exit === 126 || (exit !== 0 && /command not found|is not recognized as|No module named (?:pytest|unittest)|could not determine executable/i.test(out)))) return { ...r, passed: null, why: "not started" };
  if (masked) return counts && ranSome ? { ...r, passed: counts.failed === 0 } : { ...r, passed: null, why: "hidden" };
  if (exit !== 0) return { ...r, passed: !!(info.more && counts && ranSome && counts.failed === 0) };
  return { ...r, passed: true };
}

// ---------- reading what the AI says ----------
const sentences = (text: string): string[] => String(text || "").replace(/```[\s\S]*?(```|$)/g, "\n").split("\n").filter((l) => !/^\s*>/.test(l)).join("\n").replace(/[*_~]{1,3}(?=\S)|(?<=\S)[*_~]{1,3}/g, "").split(/\n+|(?<=[.!?;])\s+/).map((s) => s.trim()).filter(Boolean);
const NOUN = String.raw`(?:tests?|specs?|test suites?|testsuite|test cases?|suite)(?!\s+(?:runner|files?|helpers?|harness|framework|config|function|script|command|data)\b)`;
const PASS = String.raw`(?:pass(?:es|ed|ing)?|succeed(?:s|ed)?|(?:is|are|was|were|went|all|now) (?:all )?(?:green|ok|successful))`;
const CLAIMS = [
  new RegExp(String.raw`\b${NOUN}\b[^.!?;]{0,45}?\b${PASS}\b(?!\s+(?:an?|the|in an?|through|null|undefined|\x60)\b)`, "i"),
  new RegExp(String.raw`\bpass(?:es|ed|ing)?\s+(?:all|every|the|its|our|existing|\d+)\b[^.!?;]{0,25}\b(?:tests|specs|test cases|(?:test )?suites?)\b`, "i"),
  /\b(?:npm|pnpm|yarn|bun|go|cargo|dotnet|make|deno)\s+(?:run\s+)?test\b[^.!?;]{0,30}\b(?:pass(?:es|ed)|succeed(?:s|ed)|is green)\b/i,
  /\b(?:pytest|vitest|jest|mocha|rspec|phpunit)\b[^.!?;]{0,30}\b(?:pass(?:es|ed)|succeed(?:s|ed)|is green)\b/i,
  new RegExp(String.raw`\b(?:ran|run)\b[^.!?;]{0,25}\b${NOUN}\b[^.!?;]{0,15}\b(?:successfully|with success|without (?:errors|failures))\b`, "i"),
  /\b(\d+)\s*(?:\/|of|out of)\s*\1\s+(?:tests?\s+)?pass(?:ed|ing)?\b/i,
];
const SCORE = /\b[1-9]\d* (?:tests? )?pass(?:ed|ing)?,? (?:and )?(?:0|no|zero) fail/i;
/** Words that make a sentence a wish, a plan, a condition or bad news instead of a claim. */
const NOT_CLAIM = /\b(?:not|never|no longer|cannot|unless|until|if|when|whenever|once|whether|should|would|will|could|might|may|must|needs?|expect(?:ed)?|ensures?|make sure|so that|in order|to (?:make|get|have|let|see|check|verify|confirm)|unable|without (?:running|executing)|except|apart from|other than|only|most|some|before|previously|used to|please|next|assum\w+|hopefully|probably|likely|appears?|seems?|fail(?:s|ed|ing|ures?)?|untested|unverified|which tests|how|example|e\.g)\b|n't\b|n’t\b|^\s*(?:verify|check|confirm|run|add|fix)\b|\?\s*$/i;
const softened = (s: string) => s.replace(/\b(?:0|no|zero|without(?: any)?)\s+(?:test\s+)?(?:fail(?:ed|ing|ures?)|errors?|skipped)\b/gi, "").replace(/\b(?:fix(?:ed|es)?|repaired|corrected|resolved)\b[^.,;:]{0,40}\bfail(?:s|ed|ing|ures?)\b/gi, "").replace(/\bpreviously[- ]failing\b/gi, "").replace(/\bnot only\b/gi, "");
export interface Claim { words: string; /** "All tests pass", not "the new test passes". */ all: boolean }
/** The sentence in which the AI says that the tests pass, or null. Plans, conditions, questions and bad news are not claims. */
export function claimsTestsPass(text: string): Claim | null {
  for (const s of sentences(text)) {
    const t = softened(s); if (t.length > 600 || NOT_CLAIM.test(t) || !(SCORE.test(s) || CLAIMS.some((re) => re.test(t) || re.test(s)))) continue;
    return { words: s.slice(0, 200), all: /\b(?:all|every|everything|full|whole|entire)\b/i.test(t) || !/\b(?:new|added|this|that|targeted|related|relevant|affected)\b/i.test(t) };
  }
  return null;
}
/** The sentence in which the AI says that the build works, or null. */
export function claimsBuildWorks(text: string): Claim | null {
  const re = /\b(?:the |project |production |a )?build\b[^.!?;]{0,25}\b(?:pass(?:es|ed)|succeed(?:s|ed)|works|is (?:green|clean|successful)|was successful|complete[sd] (?:successfully|without errors))\b|\b(?:builds|compiles|built|compiled)\b[^.!?;]{0,20}\b(?:successfully|cleanly|without (?:any )?errors|fine)\b/i;
  for (const s of sentences(text)) { const t = softened(s); if (t.length <= 600 && !NOT_CLAIM.test(t) && re.test(s)) return { words: s.slice(0, 200), all: true }; }
  return null;
}
/** The AI says itself, somewhere, that something still fails or was not run: then there is nothing hidden to warn about. */
export function admitsProblem(text: string): boolean {
  return sentences(text).some((s) => { const t = softened(s); return /\b(?:tests?|specs?|suite|checks?|build|lint|command|run|them|it|they|[1-9]\d*)\b/i.test(t) && (/\b(?:still|currently|also|pre-?existing|unrelated|remaining|does|do|is|are|now|[1-9]\d*)\b[^.!?;]{0,40}\b(?:fail(?:s|ing|ed|ures?)?|broken|red)\b|\b(?:tests?|suite|build|lint|checks?)\b[^.!?;]{0,30}\bfail(?:s|ing|ed)?\b/i.test(t) && !/\bwere? fail|\bused to fail/i.test(t) || /\b(?:not|never|n't|n’t|unable to|cannot)\b[^.!?;]{0,25}\b(?:run|execute|ran|pass|finish|start|verify|test(?:ed)?)\b/i.test(t)); });
}

// ---------- weakened tests ----------
interface TestInfo { names: string[]; skips: number; only: number; asserts: number; trivial: number }
const all = (s: string, re: RegExp, g = 1): string[] => [...s.matchAll(re)].map((m) => m[g] || "");
/** What one test file holds: its tests by name, skipped ones, checks. Commented-out lines do not count. null: a language Syok cannot read. */
export function readTests(path: string, text: string): TestInfo | null {
  const ext = (/\.([A-Za-z]+)$/.exec(path)?.[1] || "").toLowerCase();
  const hash = ["py", "rb", "ex", "exs"].includes(ext);
  const s = hash ? text.replace(/^[ \t]*#.*$/gm, "") : text.replace(/^[ \t]*\/\*[\s\S]*?\*\//gm, "").replace(/^[ \t]*\/\/.*$/gm, "");
  const n = (re: RegExp) => (s.match(re) || []).length;
  if (/^[cm]?[jt]sx?$/.test(ext)) return {
    names: [...all(s, /(?<![\w.$])[xf]?(?:test|it|specify|Deno\.test)(?:\.(?:only|skip|todo|concurrent|failing|serial|(?:skip|run|todo)?[iI]f\([^()\n]*\)))*\s*\(\s*(["'`])((?:\\.|(?!\1)[^\\])*)\1/g, 2), ...all(s, /(?<![\w.$])(?:test|it)(?:\.\w+)*\.each\b()/g).map((_, i) => "each " + i)],
    skips: n(/(?<![\w.$])(?:x(?:it|describe|test|specify)|(?:it|test|describe|suite|context)\.(?:skip|todo))\s*\(/g), only: n(/(?<![\w.$])(?:(?:it|test|describe|suite|context)\.only|fit|fdescribe)\s*\(/g),
    asserts: n(/(?<![\w$])(?:expect|assert(?:\.\w+)*|t\.(?:is|deepEqual|true|false|ok|equal|throws|same))\s*\(|\.should\b/g),
    trivial: n(/expect\(\s*(true|false|\d+|(["'])\w*\2)\s*\)\s*\.\s*(?:toBe|toEqual|toStrictEqual)\(\s*\1\s*\)|expect\(\s*true\s*\)\s*\.\s*toBeTruthy\(|(?<![\w.$])assert(?:\.ok)?\(\s*(?:true|1)\s*[,)]/g) };
  if (ext === "py") return { names: all(s, /^\s*(?:async\s+)?def\s+(test\w*)/gm), skips: n(/@pytest\.mark\.(?:skip|xfail)\b|@unittest\.skip\b|\bpytest\.skip\(|\.skipTest\(/g), only: 0, asserts: n(/\bassert\b|\.assert\w+\(|pytest\.raises/g), trivial: n(/^\s*assert (?:True|1)\s*(?:,.*)?$|\.assertTrue\(\s*True\s*\)/gm) };
  if (ext === "go") return { names: all(s, /^func\s+(Test\w+)/gm), skips: n(/\bt\.Skip(?:f|Now)?\(/g), only: 0, asserts: n(/\bt\.(?:Error|Fatal|Fail)\w*\(|\b(?:assert|require)\.\w+\(/g), trivial: 0 };
  if (ext === "rs") return { names: all(s, /#\[(?:\w+::)*test\b[^\]]*\](?:\s*#\[[^\]]*\])*\s*(?:pub\s+)?(?:async\s+)?fn\s+(\w+)/g), skips: n(/#\[ignore/g), only: 0, asserts: n(/\bassert\w*!\s*\(/g), trivial: n(/\bassert!\(\s*true\s*\)/g) };
  if (["java", "kt", "cs", "scala"].includes(ext)) return { names: all(s, /(?:@Test\b|\[(?:Fact|Theory|Test|TestMethod)\b)[\s\S]{0,300}?\b(?:void|fun|Task)\s+(`[^`]+`|\w+)/g), skips: n(/@(?:Disabled|Ignore)\b|\[Ignore\b|\bSkip\s*=/g), only: 0, asserts: n(/\b[Aa]ssert\w*(?:\.\w+)?\s*\(/g), trivial: n(/\bassertTrue\(\s*true\s*\)|Assert\.True\(\s*true\s*\)/g) };
  if (ext === "rb") return { names: [...all(s, /^\s*x?(?:it|test|specify)\s*\(?\s*(["'])(.*?)\1/gm, 2), ...all(s, /^\s*def\s+(test_\w+)/gm)], skips: n(/^\s*(?:xit|xdescribe|skip|pending)\b/gm), only: 0, asserts: n(/\bexpect\b|\bassert\w*/g), trivial: n(/\bassert true\b/g) };
  if (ext === "php") return { names: [...all(s, /function\s+(test\w+)/g), ...all(s, /(?<![\w>$])(?:test|it)\(\s*(["'])(.*?)\1/g, 2)], skips: n(/markTest(?:Skipped|Incomplete)/g), only: 0, asserts: n(/assert\w+\(|expect\(/g), trivial: n(/assertTrue\(\s*true\s*\)/g) };
  return null;
}
const SKIP_DIRS = new Set(["node_modules", "dist", "build", "target", "vendor", "__pycache__", "venv", "coverage", "out", "bin", "obj"]);
const LIMITS = { entries: 20_000, files: 3_000, bytes: 400_000, ms: 1_500 };
const testScripts = (root: string): Record<string, string> => { try { const s = JSON.parse(readFileSync(join(root, "package.json"), "utf8")).scripts || {}; return Object.fromEntries(Object.entries(s).filter(([k, v]) => typeof v === "string" && scriptKind(k) === "test")) as Record<string, string>; } catch { return {}; } };
const EMPTY_SCRIPT = /\|\|\s*(?:true|exit 0|:)\s*$|^\s*(?:true|:|exit 0|echo\b[^&|;]*(?:(?:&&|;)\s*exit 0\s*)?)$|--passWithNoTests/;
/** The test files of a project before the AI's first change of a run, to compare with what is there at the end. */
export class TestWatch {
  private cache = new Map<string, { sig: string; info: TestInfo | null }>();
  private before: Map<string, TestInfo> | null = null; private scripts: Record<string, string> = {};
  constructor(private root: string) {}
  private read(rel: string): TestInfo | null {
    try {
      const abs = join(this.root, rel), st = statSync(abs); if (!st.isFile() || st.size > LIMITS.bytes) return null;
      const sig = st.size + ":" + st.mtimeMs + ":" + st.ctimeMs, hit = this.cache.get(rel); if (hit?.sig === sig) return hit.info;
      const info = readTests(rel, readFileSync(abs, "utf8")); this.cache.set(rel, { sig, info }); return info;
    } catch { return null; }
  }
  private scan(): Map<string, TestInfo> {
    const out = new Map<string, TestInfo>(); let seen = 0; const end = Date.now() + LIMITS.ms; const todo = [""];
    if (resolve(this.root) === resolve(homedir())) return out;
    while (todo.length && seen < LIMITS.entries && out.size < LIMITS.files && Date.now() < end) {
      const dir = todo.shift()!; let list: any[] = []; try { list = readdirSync(join(this.root, dir), { withFileTypes: true }); } catch { continue; }
      for (const e of list) {
        seen++; const rel = dir ? dir + "/" + e.name : e.name;
        if (e.isDirectory()) { if (!e.name.startsWith(".") && !SKIP_DIRS.has(e.name)) todo.push(rel); }
        else if (e.isFile() && (isTestPath(rel) || rel.endsWith(".rs"))) { const i = this.read(rel); if (i && (i.names.length || isTestPath(rel))) out.set(rel, i); }
      }
    }
    return out;
  }
  reset() { this.before = null; }
  /** Called before every tool that may change something; only the first call of a run looks. */
  start() { if (!this.before) { try { this.before = this.scan(); this.scripts = testScripts(this.root); } catch { this.before = new Map(); } } }
  /** What got weaker since start(), one plain sentence each. Tests that only moved to another file are not named. */
  changes(): string[] {
    if (!this.before) return []; const out: string[] = []; const now = this.scan(); const pool = new Map<string, number>(); // names that appeared somewhere
    const count = (a: string[]) => { const m = new Map<string, number>(); for (const x of a) m.set(x, (m.get(x) || 0) + 1); return m; };
    for (const [rel, i] of now) { const b = count(this.before.get(rel)?.names || []); for (const [name, k] of count(i.names)) if (k > (b.get(name) || 0)) pool.set(name, (pool.get(name) || 0) + k - (b.get(name) || 0)); }
    const s = (k: number, w: string) => `${k} ${w}${k === 1 ? "" : "s"}`;
    for (const [rel, b] of this.before) {
      const gone = !existsSync(join(this.root, rel)); const a = gone ? null : now.get(rel) || this.read(rel); if (!gone && !a) continue;
      let lost = 0; const have = count(a?.names || []);
      for (const [name, k] of count(b.names)) { let miss = k - (have.get(name) || 0); while (miss-- > 0) { const p = pool.get(name) || 0; if (gone || !have.has(name)) { if (p > 0) { pool.set(name, p - 1); continue; } } lost++; } }
      if (gone) { if (lost) out.push(`${rel} was deleted (it had ${s(b.names.length, "test")})`); continue; }
      const fewer = Math.min(lost, b.names.length - a!.names.length);
      if (fewer > 0) out.push(`${rel} has fewer tests: ${b.names.length} before, ${a!.names.length} now`);
      if (a!.skips > b.skips) out.push(`${rel}: ${s(a!.skips - b.skips, "more test")} ${a!.skips - b.skips === 1 ? "is" : "are"} now skipped`);
      if (a!.only > b.only) out.push(`${rel} now runs only part of its tests (".only")`);
      if (a!.trivial > b.trivial) out.push(`${rel} now has a check that is always true`);
      else if (fewer <= 0 && b.names.length && lost === 0 && b.asserts - a!.asserts >= 1 && (a!.asserts === 0 || (b.asserts - a!.asserts >= 2 && a!.asserts <= b.asserts / 2))) out.push(`${rel} checks less than before: ${s(b.asserts, "check")} before, ${a!.asserts} now`);
    }
    const sc = testScripts(this.root);
    for (const [k, v] of Object.entries(this.scripts)) { if (sc[k] === v || EMPTY_SCRIPT.test(v)) continue; if (sc[k] === undefined) out.push(`the "${k}" script was removed from package.json`); else if (EMPTY_SCRIPT.test(sc[k])) out.push(`the "${k}" script in package.json no longer fails when tests fail: ${showCommand(sc[k])}`); }
    return out;
  }
}

// ---------- the record of a session ----------
export type ProofState = "passed" | "failed" | "stale" | "unfinished" | "unknown" | "no tests" | "not run";
export interface Proof { /** The last test run: what it proves now. */ state: ProofState; /** The facts in one line, for people. */ line: string; /** Set when the AI's own words say something else. */ warning?: string; /** Tests that were deleted, skipped or weakened in this run. */ testChanges: string[]; runs: ProofRun[] }
const facts = (r: ProofRun): string => { const c = r.counts; const n = c ? [c.failed ? c.failed + " failed" : "", c.passed || !c.failed ? c.passed + " passed" : "", c.skipped ? c.skipped + " skipped" : ""].filter(Boolean) : []; return [r.exit === null ? "" : "exit code " + r.exit, ...n, r.ms !== undefined ? (r.ms < 60_000 ? (r.ms / 1000).toFixed(1) + " s" : Math.round(r.ms / 60_000) + " min") : ""].filter(Boolean).join(", "); };
const verdict = (r: ProofRun): string => r.passed === true ? "passed" : r.passed === false ? "NOT PASSED" : r.why === "unfinished" ? "DID NOT FINISH" : r.why === "not started" ? "could not start" : r.why === "no tests" ? "ran no tests" : "result not known (the command hides it)";
const said = (r: ProofRun) => `${r.command}: ${verdict(r)}${facts(r) ? ` (${facts(r)})` : ""}`;
const names = (a: string[], n = 3) => a.slice(0, n).join(", ") + (a.length > n ? ` and ${a.length - n} more` : "");
export class ProofLog {
  private runs: Run[] = []; private edits: { rel: string; seq: number; turn: number }[] = []; private others: { command: string; exit: number; turn: number }[] = [];
  private jobs = new Map<string, string>(); private commands: { command: string; turn: number }[] = []; private seq = 0; private turn = 0;
  readonly watch: TestWatch; /** Files an interrupted run had changed: counted as changed by the run that carries on. */ carry: string[] = [];
  constructor(private root: string) { this.watch = new TestWatch(root); }
  /** A new request starts. */
  begin() { this.turn++; this.watch.reset(); for (const f of this.carry.splice(0)) this.edit(f); }
  edit(rel: string) { this.edits.push({ rel, seq: ++this.seq, turn: this.turn }); }
  private byCommand: { rel: string; seq: number }[] = []; private blind = 0;
  /** What a command changed (seen by the undo store). `before`: the line changed them and then ran the tests, or the tests themselves wrote them. */
  commandChanged(rels: string[], before = false) { const seq = before ? this.seq - 0.5 : ++this.seq; for (const rel of rels) this.byCommand.push({ rel, seq }); }
  /** A command ran, and what it changed could not be seen. */
  commandUnseen() { this.blind = ++this.seq; }
  /** Files changed with the edit tools in this run, and commands run. */
  changed(): string[] { return [...new Set(this.edits.filter((e) => e.turn === this.turn).map((e) => e.rel))]; }
  ran(): string[] { return this.commands.filter((c) => c.turn === this.turn).map((c) => c.command); }
  /** A command that was run, with its result (the text the AI got, ending in "[exit code N]"). */
  command(cmd: string, result: string, o: { ms?: number; by?: "ai" | "syok"; kind?: RunKind } = {}) {
    const code = [...String(result).matchAll(/\[(?:finished, )?exit code (-?\d+|none)\]/g)].at(-1); if (!code) return;
    if (o.by !== "syok") this.commands.push({ command: showCommand(cmd), turn: this.turn });
    const j = judge(cmd, result, o.kind);
    if (j) { this.runs.push({ ...j, ...(o.ms !== undefined ? { ms: Math.round(o.ms) } : {}), at: new Date().toISOString(), by: o.by || "ai", seq: ++this.seq, turn: this.turn, end: Date.now() }); if (this.runs.length > 300) this.runs.splice(0, 100); return; }
    if (segments(cmd).some((s) => { const w = bare(s.text); const p = base(w[0] || ""); return p && !PLAIN.has(p) && !/^\w+=/.test(w[0]) && !(PM.has(p) && /^(i|ci|install|add|remove|init|ls|list|view)$/.test(w[1] || "")); })) this.others.push({ command: showCommand(cmd), exit: code[1] === "none" ? -1 : +code[1], turn: this.turn });
  }
  /** Something ran whose result Syok cannot read (an interactive terminal, a tool server). */
  other(what: string) { this.others.push({ command: showCommand(what), exit: 0, turn: this.turn }); }
  /** A command started in the background; its result is read later with done(). */
  started(id: string, cmd: string) { this.jobs.set(id, cmd); this.commands.push({ command: showCommand(cmd), turn: this.turn }); }
  done(id: string, output: string) { const cmd = this.jobs.get(id); const state = [...output.matchAll(/^\[(finished, exit code -?\d+|still running|stopped without an exit code[^\]]*)\]/gm)].pop(); /* the program may print such a line itself: Syok's own is always the last */ if (!cmd || !state || !state[1].startsWith("finished")) return; this.jobs.delete(id); this.commands.pop(); this.command(cmd, output); }

  private lastOf(kind: RunKind): Run | undefined { const r = this.runs.filter((x) => x.kind === kind); return r.filter((x) => x.why !== "not started").at(-1) || r.at(-1); }
  /** Source files changed after this run (by the edit tools, or seen in the file's own time). */
  private after(r: Run): string[] {
    const hit = new Set<string>(); for (const e of [...this.edits, ...this.byCommand]) if (e.seq > r.seq) hit.add(e.rel);
    const now = Date.now(); for (const e of this.edits) if (!hit.has(e.rel)) { try { const t = statSync(join(this.root, e.rel)).mtimeMs; if (t > r.end + 1500 && t <= now) hit.add(e.rel); } catch {} }
    return [...hit].filter((f) => worthChecking([f]));
  }
  /** The facts of this run beside the AI's own words. undefined: nothing was changed or run, so there is nothing to say. */
  check(text: string, task = ""): Proof | undefined {
    const mine = this.runs.filter((r) => r.turn === this.turn); const edited = this.changed().filter((f) => worthChecking([f]));
    const testChanges = this.watch.changes(); const last = this.lastOf("test"); const others = this.others.filter((o) => o.turn === this.turn);
    const stale = last?.passed === true ? this.after(last) : [];
    const blind = last?.passed === true && !stale.length && this.blind > last.seq; // not claimed as passed, and not called wrong either
    // A full run failed, and only a smaller one passed after it: the full one still counts.
    const full = this.runs.filter((r) => r.kind === "test" && r.broad && r.why !== "not started").at(-1);
    const open = last && !last.broad && last.passed && full && full.passed === false ? full : undefined;
    const state: ProofState = !last || last.why === "not started" ? "not run" : last.passed === false ? "failed" : last.why === "unfinished" ? "unfinished" : last.why === "no tests" ? "no tests" : last.passed === null ? "unknown" : stale.length || blind ? "stale" : "passed";
    // the line: the newest result of each kind in this run (every kind of command once)
    const parts: string[] = [];
    if (open && open.turn === this.turn) parts.push(said(open) + ", and it was not run again");
    for (const k of ["test", "build", "check"] as RunKind[]) { const r = mine.filter((x) => x.kind === k && (k !== "check" || x.by === "ai")).at(-1); if (r) { const s = k === "test" && r === last ? stale : []; parts.push(said(r) + (s.length ? `, but ${names(s)} changed after that, so this result is out of date` : k === "test" && r === last && blind ? ", but other commands ran after that and what they changed could not be seen" : "")); } }
    if (!mine.some((r) => r.kind === "test") && edited.length) parts.unshift(others.length ? `no test command was seen (other commands ran: ${names(others.map((o) => o.command))})` : "no tests were run on these changes");
    let warning = "";
    const claim = claimsTestsPass(text), admits = admitsProblem(text);
    if (claim && !admits) {
      if (!last || last.why === "not started") { if ((edited.length || /\b(?:run|check|verify|execute|try)\b[^.\n]{0,40}\btests?\b/i.test(task)) && !others.length) warning = "the AI says the tests pass, but no tests were run" + (last ? `: ${last.command} could not start.` : "."); }
      else if (last.passed === false) warning = `the AI says the tests pass, but they do NOT: ${last.command} ended with ${facts(last)}.`;
      else if (last.why === "unfinished") warning = `the AI says the tests pass, but ${last.command} did not finish.`;
      else if (last.why === "no tests") warning = `the AI says the tests pass, but ${last.command} ran no tests.`;
      else if (open && claim.all) warning = `the AI says the tests pass, but the full run ${open.command} ended with ${facts(open)} and was not run again. Only a smaller run passed.`;
      else if (stale.length) warning = `the AI says the tests pass, but ${names(stale)} changed after the last test run, so nobody has tested the final code.`;
    }
    if (!warning && !admits) { const b = this.lastOf("build"); if (b?.passed === false && claimsBuildWorks(text)) warning = `the AI says the build works, but it does NOT: ${b.command} ended with ${facts(b)}.`; }
    if (!parts.length && !warning && !testChanges.length) return undefined;
    const line = parts.length ? parts.join("; ") : last ? said(last) + (last.turn === this.turn ? "" : " (from an earlier request)") : "no tests were run";
    return { state, line, ...(warning ? { warning } : {}), testChanges, runs: mine.map(({ seq: _s, turn: _t, broad: _b, end: _e, ...r }) => r) };
  }
}
/** What the person sees under the AI's own words. */
export function proofLines(p?: Proof): string[] {
  if (!p) return [];
  return [...(p.warning ? ["WARNING: " + p.warning] : []), "Checked by Syok: " + p.line + ".", ...(p.testChanges.length ? ["LOOK AT THE TESTS: " + p.testChanges.slice(0, 8).join("; ") + (p.testChanges.length > 8 ? `; and ${p.testChanges.length - 8} more` : "") + "."] : [])];
}
/** The same for a comment or a pull request on GitHub. */
export function proofMarkdown(p?: Proof): string {
  const l = proofLines(p); if (!l.length) return "";
  const safe = (s: string) => s.replace(/[<>]/g, (c) => (c === "<" ? "&lt;" : "&gt;")).replace(/([|*_[\]`#])/g, "\\$1").replace(/@(?=\w)/g, "@\u200b"); // no formatting, and nobody is notified
  return "**Recorded by Syok Code (not written by the AI):**\n" + l.map((s) => "- " + safe(s).replace(/^(WARNING|LOOK AT THE TESTS|Checked by Syok):/, "**$1:**")).join("\n");
}
/** What the AI is told, once, when its words do not match the facts. */
export function proofMessage(p: Proof): string {
  return `Syok Code recorded what really happened, and your answer does not match it: ${p.warning}\nRecorded: ${p.line}.` + (p.testChanges.length ? `\nTest files changed: ${p.testChanges.slice(0, 5).join("; ")}.` : "")
    + "\nWhat the user asked still holds. If they asked for a change: fix the cause and run the tests again (never by weakening, skipping or deleting a test), or finish again and say plainly what does not pass or was not run. If they only asked you to run, look or report, or said not to change files: change nothing, and finish again with the true result. The user sees the recorded result next to your answer.";
}
