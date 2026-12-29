// Rules files (AGENTS.md, SYOK.md, CLAUDE.md, steering) really reach the AI: long ones are not cut without a word, and the rules and the
// request are there word for word after the chat was shortened and when a saved chat is opened again (projectRules in src/agent.ts).
import { test, expect } from "bun:test";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { tmpProject, tmpDir, fakeAI, call } from "./helpers.ts";
import * as A from "../src/agent.ts";
import { makeCtx } from "../src/tools.ts";
import { DEFAULT } from "../src/profiles.ts";

const lines = (n: number, w = "Keep this style rule in mind at all times.") => Array.from({ length: n }, (_, i) => `- ${i + 1}: ${w}`).join("\n");
const go = (d: string, ai: any, extra: any = {}) => A.runAgent({ root: d, task: "do it", base: "http://x", key: "k", model: "m", mode: "auto", fetchImpl: ai.f, ...extra });
const say = (content: string) => ({ role: "assistant", content });
const profile = { ...DEFAULT, nudgeTests: false };
const sys = (req: any) => String(req.messages[0].content);
const P = (d: string, room?: number) => (A as any).projectRules(d, tmpDir("home-"), undefined, undefined, undefined, room);

test("a rule at character 7,000 of AGENTS.md reaches the AI", async () => {
  const d = tmpProject({ "AGENTS.md": lines(170) + "\nNEVER TOUCH billing/.\n" }); const log: string[] = [];
  const ai = fakeAI([say("ok")]); await go(d, ai, { log: (s: string) => log.push(s) });
  expect(sys(ai.seen[0])).toContain("NEVER TOUCH billing/."); expect(log.filter((l) => l.startsWith("(rules:"))).toEqual([]);
});
test("a file that does not fit: the person is told what is left out, the AI is told where to read on", async () => {
  const d = tmpProject({ "AGENTS.md": "# Style\n" + lines(1500) + "\n## Billing\nNEVER TOUCH billing/.\n## Deploys\nask first\n", "CLAUDE.md": "Use tabs." }); const log: string[] = [];
  const ai = fakeAI([say("ok")]); const r: any = await go(d, ai, { log: (s: string) => log.push(s) });
  const note = log.find((l) => l.startsWith("(rules:"))!; expect(note).toMatch(/AGENTS\.md is too long to fit: the AI was given [\d,]+ of its [\d,]+ characters/); expect(note).toContain('"Billing", "Deploys"');
  expect(r.rulesCut.length).toBe(1);
  const s = sys(ai.seen[0]); expect(s).toContain("Use tabs."); // the long file does not push the short one out
  const at = +/read_file path "AGENTS\.md" start_line (\d+)/.exec(s)![1]; expect(s).toContain(`- ${at - 2}: `); expect(s).not.toContain(`- ${at - 1}: `); // line 1 is the heading, so line N holds rule N-1
});
test("many files share the room; none is dropped in silence", () => {
  const big = (w: string) => lines(400, w); const d = tmpProject({ "SYOK.md": big("one"), "AGENTS.md": big("two"), "CLAUDE.md": big("three three three"), ".syok/steering/z.md": "Z RULE" });
  const r = P(d, 6000); for (const w of [": one", ": two", ": three", "Z RULE"]) expect(r.text).toContain(w);
  expect(r.notes.map((n: string) => n.split(" ")[0])).toEqual(["SYOK.md", "AGENTS.md", "CLAUDE.md"]); expect(r.text.length).toBeLessThan(8000);
  expect((A as any).rulesRoom({ compactAtChars: 40_000 })).toBe(14_000); expect((A as any).rulesRoom(DEFAULT)).toBe(40_000);
});
test("a long file named inside a steering file is said to be cut", () => {
  const d = tmpProject({ "docs/api.md": "x".repeat(30_000), ".syok/steering/a.md": "See #[[file:docs/api.md]]" });
  expect(P(d, 100_000).notes).toEqual(["docs/api.md (named in .syok/steering/a.md) is long: the AI was given the first 20,000 of its 30,000 characters."]);
});

test("a chat opened again gets the rules of today, not the old ones; an unchanged rules file changes nothing", async () => {
  const d = tmpProject({ "AGENTS.md": "Rule: tabs." }); const one = fakeAI([say("ok")]); const r1 = await go(d, one);
  writeFileSync(join(d, "AGENTS.md"), "Rule: spaces.");
  const two = fakeAI([say("ok")]); const r2 = await go(d, two, { history: r1.messages }); // a new program: no ctx is kept
  expect(sys(two.seen[0])).toContain("Rule: spaces."); expect(sys(two.seen[0])).not.toContain("Rule: tabs.");
  const three = fakeAI([say("ok")]); await go(d, three, { history: r2.messages }); expect(sys(three.seen[0])).toBe(sys(two.seen[0]));
});
test("a rules file changed during a chat counts from the next request on, and only that part changes", async () => {
  const d = tmpProject({ "AGENTS.md": "Rule: tabs." }); const ctx = makeCtx(d, "auto", async () => true, {}, profile);
  const a = fakeAI([say("ok")]); const r1 = await go(d, a, { ctx }); const b = fakeAI([say("ok")]); const r2 = await go(d, b, { ctx, history: r1.messages }); expect(sys(b.seen[0])).toBe(sys(a.seen[0]));
  writeFileSync(join(d, "AGENTS.md"), "Rule: spaces."); const c = fakeAI([say("ok")]); await go(d, c, { ctx, history: r2.messages });
  expect(sys(c.seen[0])).toBe(sys(a.seen[0]).replace("Rule: tabs.", "Rule: spaces."));
});
test("an empty chat is a new chat: it gets the instructions and the rules", async () => {
  const d = tmpProject({ "AGENTS.md": "Rule: tabs." }); const ai = fakeAI([say("ok")]); await go(d, ai, { history: [] });
  expect(ai.seen[0].messages[0].role).toBe("system"); expect(sys(ai.seen[0])).toContain("Rule: tabs.");
});

const FM = "---\ninclusion: fileMatch\nfileMatch: src/*.ts\n---\nAPI RULE: never rename exports.\n";
const long = (n: number) => Array.from({ length: n }, (_, i) => (i % 2 ? { role: "assistant", content: "answer " + i + " " + "y".repeat(300) } : { role: "user", content: "question " + i + " " + "x".repeat(300) }));
const all = (req: any) => req.messages.map((m: any) => (typeof m.content === "string" ? m.content : "")).join("\n");
test("after a summary: the rules, the notes for the edited files and the request are all there, word for word", async () => {
  const d = tmpProject({ "AGENTS.md": "Rule: tabs.", ".syok/steering/api.md": FM, "src/a.ts": "1" }); const p = { ...profile, compactAtChars: 6000 }; const ctx = makeCtx(d, "auto", async () => true, {}, p);
  const r1 = await go(d, fakeAI([call("write_file", { path: "src/a.ts", content: "2" }), call("finish", { summary: "ok" })]), { ctx, profile: p }); expect(all({ messages: r1.messages })).toContain("API RULE");
  writeFileSync(join(d, "AGENTS.md"), "Rule: spaces.");
  const ai = fakeAI([(q: any) => say(String(q.messages.at(-1).content).startsWith("Summarize") ? "SHORT" : "?"), say("done")]);
  const task = "Rename the button to Save, and nothing else.";
  await go(d, ai, { ctx, profile: p, history: [...r1.messages, ...long(30)], task });
  const q = ai.seen.at(-1); expect(all(q)).toContain("SHORT"); expect(all(q)).toContain(task); expect(sys(q)).toContain("Rule: spaces."); expect(all(q).split("API RULE").length - 1).toBe(1);
});
test("after old steps are folded: the request of this run is still there word for word, once, and is not kept as 'now' for the next one", async () => {
  const d = tmpProject({ "AGENTS.md": "Rule: tabs.", ".syok/steering/api.md": FM, "src/a.ts": "1", ...Object.fromEntries(Array.from({ length: 12 }, (_, i) => [`f${i}.txt`, "t" + i])) });
  const p = { ...profile, maxMessages: 14, keepRecent: 2 }; const ctx = makeCtx(d, "auto", async () => true, {}, p); const task = "Second request: read the files, change nothing in src/b.ts.";
  const r1 = await go(d, fakeAI([say("hello")]), { ctx, profile: p, task: "First request." });
  const ai = fakeAI([call("write_file", { path: "src/a.ts", content: "2" }), ...Array.from({ length: 12 }, (_, i) => call("read_file", { path: `f${i}.txt` })), call("finish", { summary: "ok" })]);
  const r2 = await go(d, ai, { ctx, profile: p, history: r1.messages, task });
  const q = ai.seen.at(-1); expect(q.messages.length).toBeLessThan(20); expect(all(q).split(task).length - 1).toBe(1); expect(all(q)).toContain("First request."); expect(all(q)).toContain("API RULE");
  const last = fakeAI([say("ok")]); await go(d, last, { ctx, profile: { ...p, maxMessages: 180 }, history: r2.messages, task: "Third." }); expect(all(last.seen[0])).not.toContain("working on now");
});
test("rules asked for with #name stay for the whole chat", async () => {
  const d = tmpProject({ ".syok/steering/release.md": "---\ninclusion: manual\n---\nRELEASE RULE" }); const ctx = makeCtx(d, "auto", async () => true, {}, profile);
  const r1 = await go(d, fakeAI([say("ok")]), { ctx }); const b = fakeAI([say("ok")]); const r2 = await go(d, b, { ctx, history: r1.messages, task: "use #release", message: "use #release" }); expect(sys(b.seen[0])).toContain("RELEASE RULE");
  const c = fakeAI([say("ok")]); await go(d, c, { ctx, history: r2.messages.slice(0, 1), task: "more", message: "more" }); expect(sys(c.seen[0])).toContain("RELEASE RULE");
});
test("file notes never stand between a tool call and its answers", async () => {
  const d = tmpProject({ ".syok/steering/api.md": FM, "src/a.ts": "1", "src/b.ts": "1" }); const w = (p: string) => call("write_file", { path: p, content: "2" }).tool_calls[0];
  const ai = fakeAI([{ role: "assistant", content: "", tool_calls: [w("src/a.ts"), w("src/b.ts")] }, call("finish", { summary: "ok" })]); await go(d, ai);
  expect(ai.seen[1].messages.slice(-4).map((m: any) => m.role)).toEqual(["assistant", "tool", "tool", "system"]);
});
