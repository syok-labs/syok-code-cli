import { mkdtempSync, writeFileSync, mkdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, dirname } from "node:path";
// Temporary folders made by the tests. test/cleanup.ts (loaded before every test file, see bunfig.toml) removes them when
// the tests end, so test runs no longer leave thousands of folders behind in the temporary folder.
const made: string[] = [];
/** A new empty temporary folder, removed when the tests end. */
export function tmpDir(prefix = "syok-"): string { const d = mkdtempSync(join(tmpdir(), prefix)); made.push(d); return d; }
/** The temporary folders made so far, for test/cleanup.ts to remove (each is given out once). */
export function takeTmpDirs(): string[] { return made.splice(0); }
export function tmpProject(files: Record<string, string>) {
  const d = tmpDir("syok-");
  for (const [p, c] of Object.entries(files)) { mkdirSync(dirname(join(d, p)), { recursive: true }); writeFileSync(join(d, p), c); }
  return d;
}
/** A fake AI service: replays scripted replies and records what it was sent. */
export function fakeAI(script: Array<any | ((req: any) => any)>) {
  const seen: any[] = []; let i = 0;
  const f = (async (_u: any, o: any) => {
    const req = JSON.parse(o.body); seen.push(req);
    const s = script[Math.min(i++, script.length - 1)];
    const msg = typeof s === "function" ? s(req) : s;
    if (msg.__status) return new Response(msg.__body ?? "fail", { status: msg.__status });
    const { __usage, ...message } = msg; // __usage: the usage block of this reply, as a server with price estimates sends it
    return new Response(JSON.stringify({ choices: [{ message }], usage: __usage ?? { total_tokens: 10 } }), { status: 200 });
  }) as unknown as typeof fetch;
  return { f, seen };
}
let n = 0;
export const call = (name: string, args: any) => ({ role: "assistant", content: "", tool_calls: [{ id: "c" + n++, type: "function", function: { name, arguments: JSON.stringify(args) } }] });
/** A fake AI service on a local port, for tests that start the whole program. {__status: 400} answers with that error. */
export function serve(script: any[]) {
  let i = 0; const seen: any[] = [];
  const s = Bun.serve({ port: 0, hostname: "127.0.0.1", fetch: async (req) => { seen.push(await req.json()); const m = script[Math.min(i++, script.length - 1)]; return m.__status ? new Response("down", { status: m.__status }) : new Response(JSON.stringify({ choices: [{ message: m }], usage: { prompt_tokens: 5, completion_tokens: 5, total_tokens: 10 } }), { headers: { "content-type": "application/json" } }); } });
  return { s, seen };
}
