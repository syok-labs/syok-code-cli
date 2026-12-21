// Your own tool servers in ~/.syok/config.json: laid under a project's, the project's win on the same name.
import { test, expect } from "bun:test";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { spawn } from "node:child_process";
import { tmpProject } from "./helpers.ts";
import { withOwnServers } from "../src/setup.ts";

const local = { command: "node", args: ["server.js"] };
const hosted = { url: "https://tools.example.com/mcp" };

test("own only: your servers come through, project empty", () => {
  expect(withOwnServers(undefined, { mine: hosted })).toEqual({ servers: { mine: hosted }, notes: [] });
  expect(withOwnServers({}, { mine: hosted })).toEqual({ servers: { mine: hosted }, notes: [] });
});

test("project only: nothing added, no notes", () => {
  expect(withOwnServers({ proj: local }, undefined)).toEqual({ servers: { proj: local }, notes: [] });
  expect(withOwnServers({ proj: local }, {})).toEqual({ servers: { proj: local }, notes: [] });
});

test("both, different names: own first in key order", () => {
  const r = withOwnServers({ proj: local }, { mine: hosted });
  expect(r).toEqual({ servers: { mine: hosted, proj: local }, notes: [] });
  expect(Object.keys(r.servers)).toEqual(["mine", "proj"]);
});

test("same name: the project's server wins, one note", () => {
  expect(withOwnServers({ same: local }, { same: hosted })).toEqual({ servers: { same: local }, notes: [`tool server same: this project's settings replace your own`] });
});

test("own that is not an object: ignored, with a note only when present", () => {
  expect(withOwnServers({ proj: local }, null)).toEqual({ servers: { proj: local }, notes: [`your own "mcpServers" in ~/.syok/config.json is not an object; ignored`] });
  expect(withOwnServers({ proj: local }, [hosted])).toEqual({ servers: { proj: local }, notes: [`your own "mcpServers" in ~/.syok/config.json is not an object; ignored`] });
  expect(withOwnServers({ proj: local }, "x")).toEqual({ servers: { proj: local }, notes: [`your own "mcpServers" in ~/.syok/config.json is not an object; ignored`] });
  expect(withOwnServers(undefined, undefined)).toEqual({ servers: {}, notes: [] });
});

test("an own entry that is not an object is skipped, with a note", () => {
  expect(withOwnServers({ proj: local }, { mine: hosted, bad: "x" })).toEqual({
    servers: { mine: hosted, proj: local }, notes: [`your own tool server bad is not an object; ignored`],
  });
});

test("pure: new objects, arguments unchanged", () => {
  const project = { proj: { ...local } }; const own = { mine: { ...hosted } };
  const snapshotP = JSON.stringify(project), snapshotO = JSON.stringify(own);
  const r = withOwnServers(project, own);
  r.servers.proj.command = "changed"; r.servers.mine.url = "https://changed.example.com";
  expect(JSON.stringify(project)).toBe(snapshotP); expect(JSON.stringify(own)).toBe(snapshotO);
  expect(project.proj.command).toBe("node"); expect(own.mine.url).toBe("https://tools.example.com/mcp");
});

// ---- the whole program ----
const main = join(import.meta.dir, "..", "src", "main.ts");
test("whole program: a hosted server in your own config is listed by syok mcp (needs no Syok key)", async () => {
  const home = tmpProject({}); mkdirSync(join(home, ".syok"), { recursive: true });
  writeFileSync(join(home, ".syok", "config.json"), JSON.stringify({ mcpServers: { mine: { url: "https://tools.example.com/mcp" } } }));
  const proj = tmpProject({});
  const env: any = { ...process.env, HOME: home, USERPROFILE: home }; delete env.SYOK_BASE_URL; delete env.SYOK_API_KEY;
  const r = await new Promise<{ code: number | null; out: string; err: string }>((res) => {
    const p = spawn("bun", [main, "mcp", "--cwd", proj], { cwd: proj, env, stdio: ["ignore", "pipe", "pipe"] });
    let out = "", err = ""; p.stdout.on("data", (d) => (out += d)); p.stderr.on("data", (d) => (err += d));
    p.on("close", (code) => res({ code, out, err }));
  });
  expect(r.code).toBe(0); expect(r.out).toContain("mine"); expect(r.out).toContain("tools.example.com");
}, 60000);
