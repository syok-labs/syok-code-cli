// Starting a local tool server on Windows whose program is a .cmd or .bat wrapper (issue #88): winLaunch decides how to
// spawn it, and on Windows itself a real .cmd server is started through startMcp and used.
import { test, expect } from "bun:test";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { winLaunch, startMcp } from "../src/mcp.ts";
import { tmpDir } from "./helpers.ts";

const noWhere = (_n: string, _e: any) => { throw new Error("where must not be called"); };
const fakeWhere = (hits: string[]) => (_name: string, _e: any) => hits;

test("a .cmd on PATH is run through the Command Prompt, with ComSpec from the env", () => {
  const r = winLaunch("ba", ["a", "b c"], { ComSpec: "C:\\w\\cmd.exe" }, fakeWhere(["C:\\x\\ba.cmd"]));
  expect(r).toEqual({ exe: "C:\\w\\cmd.exe", args: ["/d", "/s", "/c", "\"\"C:\\x\\ba.cmd\" \"a\" \"b c\"\""], verbatim: true });
});

test("a .cmd without ComSpec falls back to SystemRoot, then to C:\\Windows", () => {
  const hits = ["C:\\x\\ba.cmd"];
  expect(winLaunch("ba", [], { SystemRoot: "C:\\SR" }, fakeWhere(hits))).toEqual({ exe: "C:\\SR\\System32\\cmd.exe", args: ["/d", "/s", "/c", "\"\"C:\\x\\ba.cmd\"\""], verbatim: true });
  expect(winLaunch("ba", [], {}, fakeWhere(hits))).toEqual({ exe: "C:\\Windows\\System32\\cmd.exe", args: ["/d", "/s", "/c", "\"\"C:\\x\\ba.cmd\"\""], verbatim: true });
});

test("the first hit with a runnable extension wins; an .exe is spawned as it is", () => {
  expect(winLaunch("ba", ["x"], {}, fakeWhere(["C:\\x\\ba", "C:\\x\\ba.exe"]))).toEqual({ exe: "C:\\x\\ba.exe", args: ["x"], verbatim: false });
  expect(winLaunch("node", [], {}, fakeWhere(["C:\\n\\node.exe"]))).toEqual({ exe: "C:\\n\\node.exe", args: [], verbatim: false });
  expect(winLaunch("npx", ["-y", "t"], {}, fakeWhere(["C:\\n\\npx.cmd", "C:\\n\\npx.exe"]))).toEqual({ exe: "C:\\Windows\\System32\\cmd.exe", args: ["/d", "/s", "/c", "\"\"C:\\n\\npx.cmd\" \"-y\" \"t\"\""], verbatim: true });
});

test("a name that is not on PATH is an error", () => {
  expect(winLaunch("ba", [], {}, fakeWhere([]))).toEqual({ error: "its program ba was not found on PATH" });
  expect(winLaunch("ba", [], {}, fakeWhere(["C:\\x\\ba.txt"]))).toEqual({ error: "its program ba was not found on PATH" });
});

test("a command with a slash or backslash is a path: no lookup, today's behaviour unless it is a .cmd/.bat", () => {
  expect(winLaunch("C:\\x\\ba.cmd", ["a"], { ComSpec: "C:\\w\\cmd.exe" }, noWhere)).toEqual({ exe: "C:\\w\\cmd.exe", args: ["/d", "/s", "/c", "\"\"C:\\x\\ba.cmd\" \"a\"\""], verbatim: true });
  expect(winLaunch("C:/x/ba.cmd", [], { ComSpec: "C:\\w\\cmd.exe" }, noWhere)).toEqual({ exe: "C:\\w\\cmd.exe", args: ["/d", "/s", "/c", "\"\"C:/x/ba.cmd\"\""], verbatim: true });
  expect(winLaunch("C:\\x\\ba.exe", ["a"], {}, noWhere)).toEqual({ exe: "C:\\x\\ba.exe", args: ["a"], verbatim: false });
  expect(winLaunch("C:\\x\\weird", ["a"], {}, noWhere)).toEqual({ exe: "C:\\x\\weird", args: ["a"], verbatim: false });
  expect(winLaunch("C:\\x\\ba.txt", [], {}, noWhere)).toEqual({ exe: "C:\\x\\ba.txt", args: [], verbatim: false });
});

test("a .cmd cannot be given a quote, percent, bang, CR or LF", () => {
  const where = fakeWhere(["C:\\x\\ba.cmd"]);
  const bad: [string, string][] = [["\"", "\""], ["%", "%"], ["!", "!"], ["\r", "CR"], ["\n", "LF"]];
  for (const [c, shown] of bad) {
    const r = winLaunch("ba", ["a" + c + "b"], {}, where) as { error: string };
    expect(r.error).toBe(`on Windows a .cmd or .bat program cannot safely be given the character ${shown} (in a${c}b); point "command" at the program's .exe instead`);
  }
  // the same character in the program's own path is refused too
  const r = winLaunch("ba", [], {}, (n: string) => { expect(n).toBe("ba"); return ["C:\\x\\b%a.cmd"]; }) as { error: string };
  expect(r.error).toBe(`on Windows a .cmd or .bat program cannot safely be given the character % (in C:\\x\\b%a.cmd); point "command" at the program's .exe instead`);
});

test("spaces and & in an argument are quoted, not refused", () => {
  const r = winLaunch("ba", ["hello world", "a&b"], { ComSpec: "C:\\w\\cmd.exe" }, fakeWhere(["C:\\x\\ba.cmd"]));
  expect(r).toEqual({ exe: "C:\\w\\cmd.exe", args: ["/d", "/s", "/c", "\"\"C:\\x\\ba.cmd\" \"hello world\" \"a&b\"\""], verbatim: true });
});

// The real thing: only on Windows, where a .cmd wrapper really is how tools land on PATH.
test.skipIf(process.platform !== "win32")("startMcp starts a .cmd tool server and its tools work", async () => {
  const dir = tmpDir("syok-mcp-cmd-");
  // A small stdio MCP server, run by node; fakesrv.cmd is the wrapper a Windows installer would put on PATH.
  writeFileSync(join(dir, "fakesrv.cjs"), `
    const rl = require("readline").createInterface({ input: process.stdin });
    rl.on("line", (l) => {
      const m = JSON.parse(l); if (m.id === undefined) return;
      const send = (r) => console.log(JSON.stringify({ jsonrpc: "2.0", id: m.id, ...r }));
      if (m.method === "initialize") send({ result: { protocolVersion: "2024-11-05", capabilities: { tools: {} }, serverInfo: { name: "fake", version: "1" } } });
      else if (m.method === "tools/list") send({ result: { tools: [
        { name: "echo", description: "echo text back", inputSchema: { type: "object", properties: { text: { type: "string" } } } },
        { name: "argv", description: "report its own argv", inputSchema: { type: "object", properties: {} } },
      ] } });
      else if (m.method === "tools/call" && m.params.name === "argv") send({ result: { content: [{ type: "text", text: JSON.stringify(process.argv.slice(2)) }] } });
      else if (m.method === "tools/call") send({ result: { content: [{ type: "text", text: "echo:" + m.params.arguments.text }] } });
      else send({ error: { message: "unknown method" } });
    });`);
  writeFileSync(join(dir, "fakesrv.cmd"), '@"%SYOK_TEST_NODE%" "%~dp0fakesrv.cjs" %*\r\n');
  const logs: string[] = [];
  const servers = await startMcp({ fakesrv: { command: "fakesrv", args: ["hello world", "a&b"], env: { PATH: dir + ";" + process.env.PATH, SYOK_TEST_NODE: process.execPath } } }, dir, (s) => logs.push(s));
  try {
    expect(servers.length).toBe(1);
    expect(servers[0].tools.map((t: any) => t.name).sort()).toEqual(["argv", "echo"]);
    expect(logs[0]).toBe("(tool server fakesrv: 2 tools)");
    expect(await servers[0].call("echo", { text: "hi" })).toBe("echo:hi");
    const argv = JSON.parse(await servers[0].call("argv", {}));
    expect(argv).toEqual(["hello world", "a&b"]);
  } finally { for (const s of servers) s.stop(); }
});
