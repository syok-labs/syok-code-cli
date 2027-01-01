// Edits that differ only by curly quotes and the like; waiting for the internet; AGENT=1 for commands.
import { test, expect, afterEach } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { runAgent, retryTiming, isOffline } from "../src/agent.ts";
import { makeCtx, runTool } from "../src/tools.ts";
import { spawnCommand } from "../src/shell.ts";
import { DEFAULT } from "../src/profiles.ts";
import { keepMarks, plain } from "../src/samewords.ts";
import { call, fakeAI, tmpProject } from "./helpers.ts";

const mk = (files: Record<string, string>, mode: any, ask: any, prof = DEFAULT) => { const d = tmpProject(files); return { d, c: makeCtx(d, mode, ask, {}, prof) }; };

const timing = { ...retryTiming }; afterEach(() => { Object.assign(retryTiming, timing); });
const edit = async (text: string, old_text: string, new_text: string, more: object = {}, profile = DEFAULT) => { const { d, c } = mk({ "a.md": text }, "auto", async () => true, profile); const said = await runTool(c, "edit_file", { path: "a.md", old_text, new_text, ...more }); return { said, text: readFileSync(join(d, "a.md"), "utf8") }; };

test("straight marks find the curly ones, and unchanged parts keep them", async () => {
  expect((await edit("Say \u201Chi\u201D \u2014 it\u2019s fine.\nEnd\n", "Say \"hi\" - it's fine.", "Say \"hi\" - it's great.")).text).toBe("Say \u201Chi\u201D \u2014 it\u2019s great.\nEnd\n");
  expect((await edit("one\n\u201Ctwo\u201D\nthree\n", "one\n\"two\"\nthree", "ONE\n\"two\"\nnew\nTHREE")).text).toBe("ONE\n\u201Ctwo\u201D\nnew\nTHREE\n");
  expect((await edit("a = 'x'\n", "a = \u2018x\u2019", "a = 'y'")).text).toBe("a = 'y'\n");
});
test("together with another indentation", async () => { expect((await edit("  - \u201Cone\u201D\n    more\nx\n", "- \"one\"\n  more", "- \"one\"\n  less")).text).toBe("  - \u201Cone\u201D\n    less\nx\n"); });
test("an exact copy is taken as written; two places are refused, or all changed with replace_all; it can be turned off", async () => {
  expect((await edit("\u201Ca\u201D\n", "\u201Ca\u201D", "\"a\"")).text).toBe("\"a\"\n");
  const two = "\u201Cx y\u201D 1\n\u201Ex y\u201F 1\n"; const r = await edit(two, "\"x y\" 1", "\"x y\" 2"); expect(r.said).toContain("not found"); expect(r.text).toBe(two);
  expect((await edit(two, "\"x y\" 1", "\"x y\" 2", { replace_all: true })).text).toBe("\u201Cx y\u201D 2\n\u201Ex y\u201F 2\n");
  expect((await edit("\u201Ca\u201D\n", "\"a\"", "b", {}, { ...DEFAULT, fuzzyEdit: false })).said).toContain("not found");
});
test("an edit that worked before still does exactly the same: marks changed on purpose, only the indentation differs", async () => { const r = await edit("def f():\n    a = \u201Cx\u201D\n    return a\n", "a = \u201Cx\u201D\nreturn a", "a = \"x\"\nreturn a"); expect(r.text).toBe("def f():\n    a = \"x\"\n    return a\n"); });
test("a whole line and a part of another line with the same words: refused", async () => { const t = "x \u201Ca b\u201D y\n\u201Ca b\u201D\n", r = await edit(t, "\"a b\"", "q"); expect(r.text).toBe(t); expect(r.said).toContain("not found"); });
test("only the marks would change, but they were not copied: said, not called an edit", async () => { const r = await edit("\u201Ca\u201D\n", "\"a\"", "\"a\""); expect(r.said).toMatch(/^Error: nothing was changed/); });
test("other blanks at the line end do not mix the quotes", async () => { expect((await edit("one \u201Cx\u201D  \ntwo\n", "one \"x\"\ntwo", "one \"y\"\ntwo")).text).toContain("two"); expect(keepMarks("say \u201Cx\u201D \r", "say \"y\"")).toBe("say \u201Cy\u201D"); });
test("says when the new text is there already", async () => { expect((await edit("logger.info('orders', 'made');\n", "log('made in the old way');", "logger.info('orders', 'made');")).said).toContain("in the file already"); });
test("keepMarks changes only what the edit changed", () => { const was = "\u201Ca\u201D b \u2014 c"; expect(keepMarks(was, "\"a\" B - c")).toBe("\u201Ca\u201D B \u2014 c"); expect(plain(was)).toHaveLength(was.length); });

const gone = (code = "ENOTFOUND") => Object.assign(new TypeError("getaddrinfo " + code + " x.test"), { code });
const quick = () => Object.assign(retryTiming, { offlineFirstMs: 1, offlineMostMs: 2 });
/** The scripted AI, but the calls with these numbers fail as if the internet were away. */
const dropping = (n: number[], code?: string) => { const ai = fakeAI([call("list_files", {}), { role: "assistant", content: "ok" }]); let i = 0; return { ai, calls: () => i, f: (async (u: any, o: any) => { i++; if (o?.signal?.aborted) throw o.signal.reason; if (n.includes(i)) throw gone(code); return ai.f(u, o); }) as any as typeof fetch }; };
const host = (n: string) => "https://" + n + ".example.test";
test("the internet drops in the middle: it waits, says so once, and goes on", async () => {
  quick(); const x = dropping([2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12]), notes: string[] = []; const r = await runAgent({ root: tmpProject({ a: "1" }), task: "t", base: host("one"), key: "k", fetchImpl: x.f, log: (s) => notes.push(s) });
  expect(r.stopped).toBe("answered"); expect(x.calls()).toBe(13); expect(notes.filter((s) => /No internet connection/.test(s))).toHaveLength(1);
});
test("an address that never answered is not waited for", async () => { quick(); const x = dropping([1, 2, 3, 4, 5, 6, 7, 8]); await expect(runAgent({ root: tmpProject({}), task: "t", base: host("typo"), key: "k", fetchImpl: x.f })).rejects.toThrow(/ENOTFOUND/); expect(x.calls()).toBe(6); }, 60_000);
test("it gives up after the longest time", async () => { quick(); retryTiming.offlineAllMs = 0; const x = dropping([2, 3, 4, 5, 6, 7, 8, 9]); await expect(runAgent({ root: tmpProject({}), task: "t", base: host("long"), key: "k", fetchImpl: x.f })).rejects.toThrow(/ENOTFOUND/); expect(x.calls()).toBe(7); }, 60_000);
test("in an automatic run it waits 5 minutes at most", async () => { quick(); retryTiming.offlineCiMs = 0; const was = process.env.CI; process.env.CI = "true"; try { const x = dropping([2, 3, 4, 5, 6, 7, 8, 9]); await expect(runAgent({ root: tmpProject({}), task: "t", base: host("ci"), key: "k", fetchImpl: x.f })).rejects.toThrow(/ENOTFOUND/); expect(x.calls()).toBe(7); } finally { if (was === undefined) delete process.env.CI; else process.env.CI = was; } }, 60_000);
test("Stop works while it waits", async () => { retryTiming.offlineFirstMs = 60_000; const x = dropping([2, 3]), stop = new AbortController(); setTimeout(() => stop.abort(), 300); const t = Date.now(); await runAgent({ root: tmpProject({}), task: "t", base: host("stop"), key: "k", fetchImpl: x.f, signal: stop.signal }).catch(() => null); expect(Date.now() - t).toBeLessThan(10_000); }, 20_000);
test("what counts as no internet", async () => {
  for (const c of ["ENOTFOUND", "EAI_AGAIN", "ENETUNREACH", "EHOSTUNREACH", "ENETDOWN"]) expect(isOffline(gone(c))).toBe(true); expect(isOffline(Object.assign(new Error("x"), { code: "ECONNREFUSED" }))).toBe(false); expect(isOffline(new Error("bad certificate"))).toBe(false); expect(isOffline(null)).toBe(false);
});
test("commands get AGENT=1, never over the person's own value, and it can be turned off", async () => {
  const run = (env: any) => new Promise<string>((ok) => { let s = ""; const p = spawnCommand(process.platform === "win32" ? "node -p process.env.AGENT" : 'echo "[$AGENT]"', process.cwd(), { PATH: process.env.PATH, ...env }, ["ignore", "pipe", "pipe"]); p.stdout!.on("data", (d) => (s += d)); p.on("close", () => ok(s.trim())); });
  expect(await run({})).toContain("1"); expect(await run({ AGENT: "mine" })).toContain("mine"); expect(await run({ SYOK_AGENT_ENV: "0" })).not.toContain("1");
});
