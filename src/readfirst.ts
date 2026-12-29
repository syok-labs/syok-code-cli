// "Read first": which changed files are worth a person's attention first, and why, in plain words. Used by /diff, by `syok pr`
// and by the GitHub job's pull request, together with the recorded test result (proof.ts). Plain code, no AI call.
// It is a sorting aid, not a verdict: a word that matches too often only moves a file up, a miss only leaves it in its place.
// Files are never dropped, and inside each group they keep the order they came in.
import { createHash } from "node:crypto";
import { existsSync, lstatSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { unifiedDiff } from "./diff.ts";
import { isTestPath, readTests, type Proof } from "./proof.ts";
import { commandOriginals } from "./snapshot.ts";
import type { Ctx } from "./tools.ts";

/** A changed file. before null: it is new. after null or deleted: it is gone. Contents may be left out when only counts are known. */
export interface Changed { path: string; before?: string | null; after?: string | null; deleted?: boolean; added?: number; removed?: number }

// ---------- why a file ----------
/** Pages, pictures and styles: a word like "login" in their name says nothing about risk. */
const LOOKS = /\.(md|mdx|txt|rst|css|scss|sass|less|svg|png|jpe?g|gif|webp|ico|woff2?|ttf)$/i;
const BY_NAME: Array<[string, RegExp]> = [
  ["build or deploy", /^\.(github\/(workflows|actions)|circleci|husky|buildkite)\/|(^|\/)(\.gitlab-ci\.yml|azure-pipelines\.yml|jenkinsfile|procfile|dockerfile[^/]*|(docker-)?compose[^/]*\.ya?ml|wrangler\.(toml|jsonc?)|vercel\.json|netlify\.toml|fly\.toml)$|\.tf$/i],
  ["secrets", /(^|\/)(\.env[^/]*|\.dev\.vars|\.npmrc|\.netrc|id_(rsa|dsa|ecdsa|ed25519)[^/]*|[^/]*\.(pem|key|p12|pfx|jks|keystore))$/i],
  ["dependencies", /(^|\/)(package(-lock)?\.json|npm-shrinkwrap\.json|yarn\.lock|pnpm-(lock|workspace)\.yaml|bun\.lockb?|requirements[^/]*\.txt|pyproject\.toml|pipfile(\.lock)?|poetry\.lock|uv\.lock|go\.(mod|sum)|cargo\.(toml|lock)|gemfile(\.lock)?|composer\.(json|lock)|pom\.xml|build\.gradle(\.kts)?|[^/]*\.csproj)$/i],
  ["database", /\.(sql|prisma)$/i],
];
/** Matched against the words of the path ("src/LoginForm.tsx" is "src login form tsx"). */
const BY_WORD: Array<[string, RegExp]> = [
  ["sign-in or access", /\b(auth|authn|authz|authenticat\w*|authori[sz]\w*|log ?(in|out)|sign ?(in|up|out)|sessions?|passwords?|passwd|oauth\d?|oidc|sso|saml|jwt|tokens?|permissions?|roles?|rbac|acl|access|mfa|otp|csrf|cookies?|credentials?)\b/],
  ["payments", /\b(pay|payments?|paypal|stripe|billing|invoices?|checkout|refunds?|subscriptions?|pric(e|es|ing)|charges?|payouts?|wallet)\b/],
  ["security", /\b(security|crypto|encrypt\w*|decrypt\w*|secrets?|vault|csp|cors|sanitiz\w*)\b/],
  ["database", /\b(migrations?|migrate|schemas?|database|db)\b/],
  ["build or deploy", /\b(deploy|deployment)\b/],
  ["settings", /\b(config|configuration|settings)\b/],
];
const SETTINGS_FILE = /(^|\/)(\.[\w-]+rc(\.\w+)?|[tj]sconfig[^/]*\.json|[^/]*\.(ya?ml|toml|ini|conf|properties)|\.\w+ignore|_headers|_redirects)$/i;

/** What a test file lost: fewer tests, more skipped ones, fewer checks. */
function weaker(path: string, before: string, after: string): string[] {
  const a = readTests(path, before), b = readTests(path, after); if (!a || !b) return [];
  const out: string[] = [], n = (k: number, w: string) => `${k} fewer ${w}${k === 1 ? "" : "s"}`;
  if (b.skips > a.skips) out.push("skips a test");
  if (b.only > a.only) out.push("runs only some tests");
  if (b.trivial > a.trivial) out.push("a check that is always true");
  if (b.names.length < a.names.length) out.push(n(a.names.length - b.names.length, "test"));
  if (b.asserts < a.asserts) out.push(n(a.asserts - b.asserts, "check"));
  return out;
}
/** Lines added and removed, counted without regard to order. */
function lineCounts(before: string, after: string): { added: number; removed: number } {
  const lines = (s: string) => (s ? s.replace(/\n$/, "").split("\n") : []);
  const have = new Map<string, number>(); for (const l of lines(before)) have.set(l, (have.get(l) || 0) + 1);
  let added = 0; for (const l of lines(after)) { const k = have.get(l) || 0; if (k) have.set(l, k - 1); else added++; }
  let removed = 0; for (const k of have.values()) removed += k;
  return { added, removed };
}
/** Why this file is worth reading first: at most two short reasons, the weightiest first. [] = no reason found. */
export function reasons(f: Changed): string[] {
  const path = f.path.replace(/\\/g, "/"), why: string[] = [];
  const add = (w: string) => { if (!why.includes(w)) why.push(w); };
  const gone = !!f.deleted || f.after === null, looks = LOOKS.test(path), test = !looks && isTestPath(path);
  if (gone) add(test ? "deletes a test" : "deletes the file");
  if (test && !gone && typeof f.before === "string" && typeof f.after === "string") weaker(path, f.before, f.after).forEach(add);
  for (const [w, re] of BY_NAME) if (re.test(path)) add(w);
  if (!test && !looks) {
    const words = path.replace(/([a-z0-9])([A-Z])/g, "$1 $2").toLowerCase().replace(/[^a-z0-9]+/g, " ");
    for (const [w, re] of BY_WORD) if (re.test(words)) add(w);
    if (!why.length && SETTINGS_FILE.test(path)) add("settings");
  }
  if (!gone) {
    const n = f.removed !== undefined ? { added: f.added || 0, removed: f.removed } : typeof f.before === "string" && typeof f.after === "string" ? lineCounts(f.before, f.after) : null;
    if (n && n.removed >= 50 && n.removed > 2 * n.added) add(`removes ${n.removed} lines`);
  }
  return why.slice(0, 2);
}
export function readFirst<T extends Changed>(files: T[]): { first: Array<T & { why: string[] }>; other: Array<T & { why: string[] }> } {
  const all = files.map((f) => ({ ...f, why: reasons(f) }));
  return { first: all.filter((f) => f.why.length), other: all.filter((f) => !f.why.length) };
}

// ---------- /diff ----------
/** A name as it is safe to print in a terminal: no control or direction-changing characters. */
const plain = (s: string) => s.replace(/[\x00-\x1f\x7f-\x9f\u2028-\u202e\u2066-\u2069]/g, "?");
const gitId = (data: Buffer) => createHash("sha1").update(`blob ${data.length}\0`).update(data).digest("hex");
/** Everything changed in this chat, risky files first. "" when nothing changed. Files changed only by commands are named (no line view). */
export function diffView(c: Ctx): string {
  const files: Array<Changed & { diff?: string }> = [];
  const read = (rel: string): string | null => { try { return existsSync(join(c.root, rel)) ? readFileSync(join(c.root, rel), "utf8") : null; } catch { return null; } };
  for (const [rel, before] of c.snapshots) {
    const after = read(rel); if (before === after) continue;
    files.push({ path: rel, before, after, diff: unifiedDiff(before ?? "", after ?? "", plain(rel)) });
  }
  for (const x of commandOriginals(c)) {
    if (c.snapshots.has(x.rel)) continue;
    let now: Buffer | null = null, there = false;
    try { const s = lstatSync(join(c.root, x.rel)); there = true; if (s.isFile()) now = readFileSync(join(c.root, x.rel)); } catch {}
    if (!x.before && !there) continue;
    if (x.before && now && (x.before.data ? x.before.data.equals(now) : x.before.oid === gitId(now))) continue; // put back since
    files.push({ path: x.rel, deleted: !there });
  }
  if (!files.length) return "";
  const { first, other } = readFirst(files);
  const diffs = [...first, ...other].map((f) => f.diff).filter(Boolean).join("\n\n");
  const row = (f: Changed & { why: string[]; diff?: string }) => "  " + plain(f.path) + (f.why.length ? `  [${f.why.join(", ")}]` : "") + (f.diff === undefined ? "  (changed by a command, no line view)" : "");
  const head: string[] = [];
  if (first.length) head.push("Read first (sorted by file name and lines, not a verdict):", ...first.map(row), ...(other.length ? ["Other files:", ...other.map(row)] : []));
  else if (files.some((f) => f.diff === undefined || !f.diff)) head.push("Changed files:", ...other.map(row));
  return [head.join("\n"), diffs].filter(Boolean).join("\n\n");
}

// ---------- the pull request ----------
/** A file name or command for GitHub Markdown: inside code, where nothing is formatted, and with "@name", "#12" and links broken
 * by an invisible character, so nobody is notified and no issue is closed (a squash merge puts this text in a commit message). */
export function mdCode(s: string): string {
  const t = plain(String(s).replace(/\s+/g, " ")).replace(/@(?=[\w-])/g, "@\u200b").replace(/#(?=\d)/g, "#\u200b").replace(/\b(GH)-(?=\d)/gi, "$1-\u200b").replace(/:\/\//g, ":\u200b//");
  const fence = "`".repeat(Math.max(0, ...(t.match(/`+/g) || []).map((x) => x.length)) + 1);
  const pad = t.startsWith("`") || t.endsWith("`") ? " " : "";
  return fence + pad + t + pad + fence;
}
export interface TestRecord { verdict: "passed" | "NOT PASSED" | "not run"; /** What was recorded, in one line. */ detail: string; changes: string[] }
/** The verdict for a pull request, from proof.ts only. Anything that is not a clean pass or a failure counts as not run. */
export function recordOf(p?: Proof): TestRecord {
  if (!p) return { verdict: "not run", detail: "no test run is recorded for these changes", changes: [] };
  const verdict = p.state === "failed" || /, and it was not run again/.test(p.line) ? "NOT PASSED" : p.state === "passed" ? "passed" : "not run";
  return { verdict, detail: p.line, changes: p.testChanges };
}
/** The most files listed in one pull request (GitHub refuses very long texts). The rest are counted. */
const LIST_MAX = 100;
/** "Tests: ..." and "Read first" for a pull request body. record null: leave the test result out. */
export function prSection(record: TestRecord | null, first: Array<{ path: string; why: string[] }>): string {
  const out: string[] = [];
  if (record) {
    out.push(`## Tests: ${record.verdict}`, `Recorded by Syok Code, not written by the AI: ${mdCode(record.detail)}`);
    if (record.changes.length) out.push("", "Look at the tests:", ...record.changes.slice(0, 8).map((x) => "- " + mdCode(x)), ...(record.changes.length > 8 ? [`- and ${record.changes.length - 8} more`] : []));
  }
  if (first.length) {
    if (out.length) out.push("");
    out.push("## Read first", "Sorted by file name and lines, not a verdict.", "", ...first.slice(0, LIST_MAX).map((f) => `- ${mdCode(f.path)}: ${f.why.join(", ")}`));
    if (first.length > LIST_MAX) out.push(`- and ${first.length - LIST_MAX} more files of this kind (see "Files changed")`);
  }
  return out.join("\n");
}

// ---------- the files of a commit range, from git ----------
type Git = (args: string[]) => { code: number; out: string };
/** The files that differ between a commit and HEAD, with counts, and the contents of test files. null: git could not say. */
export function gitChanges(git: Git, from: string): Changed[] | null {
  const names = git(["diff", "--no-renames", "--name-status", "-z", from, "HEAD"]); if (names.code) return null;
  const counts = new Map<string, { added: number; removed: number }>();
  const num = git(["diff", "--no-renames", "--numstat", "-z", from, "HEAD"]);
  if (!num.code) for (const rec of num.out.split("\0")) { const m = /^(\d+)\t(\d+)\t([\s\S]+)$/.exec(rec); if (m) counts.set(m[3], { added: +m[1], removed: +m[2] }); }
  const show = (rev: string, path: string) => { const r = git(["show", `${rev}:${path}`]); return r.code ? undefined : r.out; };
  const out: Changed[] = [], p = names.out.split("\0");
  for (let i = 0; i + 1 < p.length && /^[AMDTUXB]$/.test(p[i]); i += 2) { // anything after the list is a warning from git
    const path = p[i + 1], f: Changed = { path, deleted: p[i] === "D", ...counts.get(path) };
    if (p[i] === "M" && isTestPath(path)) { f.before = show(from, path); f.after = show("HEAD", path); }
    out.push(f);
  }
  return out;
}
