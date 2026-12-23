import { test, expect, beforeAll, afterAll, setDefaultTimeout } from "bun:test";
import { readFileSync, existsSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { tmpProject } from "./helpers.ts";
import { parseCorrectnessProperties, detectPropsTarget } from "../src/spec.ts";

setDefaultTimeout(60000);
// Fake AI: answers with whatever REPLY holds, and keeps the requests it saw.
let server: ReturnType<typeof Bun.serve>; let reply = ""; let status = 200; const seen: string[] = [];
beforeAll(() => { server = Bun.serve({ port: 0, async fetch(req) { const b: any = await req.json(); seen.push(JSON.stringify(b.messages)); if (status !== 200) return new Response("down", { status }); return Response.json({ choices: [{ message: { role: "assistant", content: reply } }], usage: { total_tokens: 1 } }); } }); });
afterAll(() => server.stop(true));

const DESIGN = (props: string) => `## Overview\no\n## Architecture\na\n## Components and Interfaces\nc\n## Data Models\nd\n## Error Handling\ne\n## Testing Strategy\nt\n## Correctness Properties\n${props}`;
const KIRO = `### Property 1: Round trip
*For any* string s, decode(encode(s)) equals s.
**Validates: Requirements 1.2**

### Property 2: Sorted output
*For any* list, sort(list) is ordered.
`;
function project(design: string, extra: Record<string, string> = {}) {
  return tmpProject({ ".syok/specs/s/design.md": design, ".syok/specs/s/requirements.md": "r", ".syok/specs/s/tasks.md": "- [ ] 1. Task one\n", ".syok/specs/s/.config.json": JSON.stringify({ type: "feature", workflow: "requirements-first" }), ...extra });
}
async function run(dir: string, args: string[]) {
  const p = Bun.spawn({ cmd: ["bun", "run", join(import.meta.dir, "../src/main.ts"), "spec", "props", "s", "--cwd", dir, ...args], env: { ...process.env, SYOK_BASE_URL: `http://127.0.0.1:${server.port}`, SYOK_API_KEY: "syk_test" }, stdin: "ignore", stdout: "pipe", stderr: "pipe" });
  const code = await p.exited; return { code, out: await new Response(p.stdout).text(), err: await new Response(p.stderr).text() };
}
const block = (code: string) => "Here is the file:\n```ts\n" + code + "\n```\n";

test("parseCorrectnessProperties: Kiro headings, bullets, numbered list and plain paragraph", () => {
  const k = parseCorrectnessProperties(DESIGN(KIRO));
  expect(k.map((p) => p.id)).toEqual(["P1", "P2"]); expect(k[0].title).toBe("Round trip"); expect(k[0].text).toContain("decode(encode(s))");
  expect(parseCorrectnessProperties(DESIGN("- Adding twice is the same as once\n- Output is never empty\n")).map((p) => p.id)).toEqual(["P1", "P2"]);
  expect(parseCorrectnessProperties(DESIGN("1. First rule\n2. Second rule\n")).length).toBe(2);
  expect(parseCorrectnessProperties(DESIGN("For any input, the system SHALL create valid files.\n")).length).toBe(1);
  expect(parseCorrectnessProperties(DESIGN("- **Property 4: Odd number**\n  text\n- **Property 7: Other**\n")).map((p) => p.id)).toEqual(["P4", "P7"]);
  expect(parseCorrectnessProperties("## Overview\nx\n")).toEqual([]);
  expect(parseCorrectnessProperties(DESIGN("- only one\n## Later\n- not a property\n")).length).toBe(1);
});

test("detectPropsTarget: test folder, language and fast-check", () => {
  const ts = project(DESIGN(KIRO), { "package.json": JSON.stringify({ devDependencies: { "fast-check": "^3" } }), "tsconfig.json": "{}", "test/a.test.ts": "" });
  const t = detectPropsTarget(ts); expect(t.dir).toBe("test"); expect(t.fastCheck).toBe(true); expect(t.file("my-spec", 1)).toBe("spec-my-spec-props.test.ts");
  const py = detectPropsTarget(project(DESIGN(KIRO), { "pyproject.toml": "" })); expect(py.dir).toBe("tests"); expect(py.fastCheck).toBe(false); expect(py.file("my-spec", 1)).toBe("test_spec_my_spec_props.py"); expect(py.comment).toBe("#");
  expect(detectPropsTarget(project(DESIGN(KIRO), { "package.json": "{}", "tests/x.js": "" })).dir).toBe("tests");
});

test("--check lists the properties without a test and calls no AI", async () => {
  const d = project(DESIGN(KIRO), { "package.json": "{}", "test/old.test.ts": "// spec-property: s P1\n" });
  seen.length = 0; const r = await run(d, ["--check"]);
  expect(r.code).toBe(0); expect(r.out).toContain("P1  covered  test/old.test.ts"); expect(r.out).toContain("P2  MISSING  Sorted output"); expect(r.out).toContain("1 of 2 properties have no test.");
  expect(seen.length).toBe(0); expect(readdirSync(join(d, "test"))).toEqual(["old.test.ts"]);
  const all = project(DESIGN(KIRO), { "test/x.test.ts": "// spec-property: s P1\n// spec-property: s P2\n" });
  expect((await run(all, ["--check"])).out).toContain("Every property has a test.");
});

test("props writes the missing tests under the test folder (plain loops without fast-check)", async () => {
  const d = project(DESIGN(KIRO), { "package.json": "{}", "tsconfig.json": "{}", "test/old.test.ts": "// spec-property: s P1\n" });
  reply = block("// spec-property: s P2\nimport { test } from \"bun:test\";\ntest(\"sorted\", () => { for (let i = 0; i < 100; i++) {} });"); seen.length = 0;
  const r = await run(d, []);
  expect(r.code).toBe(0); expect(r.out).toContain("Wrote test/spec-s-props.test.ts with tests for: P2.");
  expect(readFileSync(join(d, "test/spec-s-props.test.ts"), "utf8")).toContain("spec-property: s P2");
  const sent = seen.join(""); expect(sent).toContain("plain loop"); expect(sent).not.toContain("fc.assert"); expect(sent).toContain("### P2"); expect(sent).not.toContain("### P1\\n");
  expect((await run(d, ["--check"])).out).toContain("Every property has a test.");
});

test("props with fast-check available asks for fast-check, and never overwrites an earlier file", async () => {
  const d = project(DESIGN(KIRO), { "package.json": JSON.stringify({ devDependencies: { "fast-check": "^3" } }), "tsconfig.json": "{}", "test/spec-s-props.test.ts": "// mine\n" });
  reply = block("// spec-property: s P1\n// spec-property: s P2\nimport fc from \"fast-check\";"); seen.length = 0;
  const r = await run(d, []);
  expect(r.code).toBe(0); expect(r.out).toContain("Wrote test/spec-s-props-2.test.ts with tests for: P1, P2."); expect(seen.join("")).toContain("fc.assert");
  expect(readFileSync(join(d, "test/spec-s-props.test.ts"), "utf8")).toBe("// mine\n");
});

test("props: reply without code block, without markers, or AI failure writes nothing and exits 1", async () => {
  const d = project(DESIGN(KIRO), { "package.json": "{}" });
  reply = "I cannot do that."; let r = await run(d, []); expect(r.code).toBe(1); expect(r.err).toContain("did not return a test file");
  reply = block("test('x', () => {})"); r = await run(d, []); expect(r.code).toBe(1); expect(r.err).toContain("no spec-property markers");
  reply = ""; status = 500; r = await run(d, []); status = 200; expect(r.code).toBe(1);
  expect(existsSync(join(d, "test"))).toBe(false);
}, 90000);

test("props: unknown spec, no properties", async () => {
  const d = project(DESIGN(""), { "package.json": "{}" });
  const r = await run(d, ["--check"]); expect(r.code).toBe(1); expect(r.err).toContain("no properties under");
  const p = Bun.spawn({ cmd: ["bun", "run", join(import.meta.dir, "../src/main.ts"), "spec", "props", "zzz", "--cwd", d, "--check"], stdout: "pipe", stderr: "pipe", stdin: "ignore" });
  expect(await p.exited).toBe(1); expect(await new Response(p.stderr).text()).toContain('Spec "zzz" does not exist');
});
