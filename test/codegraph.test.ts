// Syok Bot plan v5, Phase 20a: the CodeGraph option in Syok Code. Fixed tests (verbatim):
//  C1  `syok setup` offers CodeGraph, installs it only after a yes, and can remove it cleanly.
//  P13 Stale index: a version change rebuilds the index; an old index never answers silently.
//  P14 Tools missing until restart: after any config change the screen says "restart needed".
//  P16 Locked database on network folders: index lives on local disk only; network paths refused with a reason.
//  P17 Telemetry surprise: telemetry off by default; outbound hosts match the allowlist (T22-T24 method).
// (C2 and P15, the token measurement and the claim gate: test/codegraph-c2.test.ts.)
// Written before src/codegraph.ts. Never loosen; if a test fails, change the method.
import { test, expect } from "bun:test";
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { spawnSync } from "node:child_process";
import * as CG from "../src/codegraph.ts";
import { runSetup, readConfig, type SetupIO } from "../src/setup.ts";

function scripted(answers: string[]) {
  const shown: string[] = []; let i = 0;
  const io: SetupIO = { async ask(q) { shown.push(q); return i < answers.length ? answers[i++] : ""; }, say: (t) => { shown.push(t); }, ended: () => i >= answers.length };
  return { io, text: () => shown.join("\n") };
}
/** A fake computer: records every command; `codegraph --version` answers `ver.v`. */
function fakeRun(ver = { v: "1.4.0" }, fail: string[] = []) {
  const calls: string[] = [];
  const run: CG.Runner = (exe, args) => {
    const line = [exe, ...args].join(" "); calls.push(line);
    if (fail.some((f) => line.startsWith(f))) return { code: 1, out: "failed" };
    if (line === "codegraph --version") return { code: 0, out: ver.v + "\n" };
    return { code: 0, out: "" };
  };
  return { run, calls };
}
const ADDR = "https://syok-ai-router-personal-abc.workers.dev/v1";
const home = () => mkdtempSync(join(tmpdir(), "syok-cg-home-"));
const proj = () => { const p = mkdtempSync(join(tmpdir(), "syok-cg-proj-")); writeFileSync(join(p, "a.ts"), "export const a = 1;\n"); return p; };
const deps = (h: string, r = fakeRun(), extra: Partial<CG.CgDeps> = {}): CG.CgDeps => ({ run: r.run, home: h, platform: "linux", mounts: () => "/dev/sda1 / ext4 rw 0 0\n", canUnshare: () => true, ...extra });

// ---------------- C1 ----------------
test("C1 setup offers CodeGraph; a no (or no answer) installs nothing and writes nothing", async () => {
  for (const a of ["n", ""]) {
    const h = home(); const r = fakeRun(); const s = scripted([ADDR, "", "", "", "", "", "", "", "", "", a]);
    await runSetup({ home: h, root: proj(), io: s.io, platform: "linux", env: {}, codegraph: deps(h, r) });
    expect(s.text()).toMatch(/CodeGraph/);
    expect(r.calls.filter((c) => !c.startsWith("codegraph --version"))).toEqual([]);
    expect(readConfig(h).mcpServers?.codegraph).toBeUndefined();
  }
});
test("C1 a yes installs it (npm, the MIT package), switches its telemetry off, and adds it as a tool server", async () => {
  const h = home(); const r = fakeRun(); const s = scripted([ADDR, "", "", "", "", "", "", "", "", "", "y"]);
  await runSetup({ home: h, root: proj(), io: s.io, platform: "linux", env: {}, codegraph: deps(h, r) });
  expect(r.calls).toContain("npm install -g @colbymchenry/codegraph");
  expect(r.calls).toContain("codegraph telemetry off");
  const e = readConfig(h).mcpServers?.codegraph as CG.Entry;
  expect(e).toBeDefined(); expect(e.env?.SYOK_CODEGRAPH).toBe("1");
});
test("C1 an install that fails adds nothing and says so", async () => {
  const h = home(); const r = fakeRun({ v: "1.4.0" }, ["npm install"]); const s = scripted([ADDR, "", "", "", "", "", "", "", "", "", "y"]);
  await runSetup({ home: h, root: proj(), io: s.io, platform: "linux", env: {}, codegraph: deps(h, r) });
  expect(readConfig(h).mcpServers?.codegraph).toBeUndefined();
  expect(s.text()).toMatch(/could not install CodeGraph/i);
});
test("C1 it can be removed cleanly: the tool server, every index Syok Code made, and the program", async () => {
  const h = home(); const r = fakeRun(); const p1 = proj(), p2 = proj();
  let cfg = CG.addEntry({ base: "x" }, "linux", true);
  for (const p of [p1, p2]) expect(CG.prepareIndex(p, deps(h, r)).ok).toBe(true);
  const out = CG.removeCodeGraph(cfg, deps(h, r));
  cfg = out.cfg;
  expect(cfg.mcpServers?.codegraph).toBeUndefined(); expect(cfg.base).toBe("x");
  for (const p of [p1, p2]) expect(r.calls).toContain(`codegraph uninit ${p}`);
  expect(r.calls).toContain("npm uninstall -g @colbymchenry/codegraph");
  expect(out.left).toEqual([]);
  expect(CG.indexedProjects(h)).toEqual([]);
});
test("C1 a server named codegraph that Syok Code did not add is never removed", () => {
  const h = home(); const r = fakeRun();
  const mine = { base: "x", mcpServers: { codegraph: { command: "my-own-codegraph", args: [] } } };
  const out = CG.removeCodeGraph(mine, deps(h, r));
  expect(out.cfg.mcpServers?.codegraph).toEqual({ command: "my-own-codegraph", args: [] });
  expect(r.calls).toEqual([]); expect(out.left.join(" ")).toMatch(/not added by Syok Code/);
});

// ---------------- P13 ----------------
test("P13 the first use builds the index; the same version uses it as it is", () => {
  const h = home(); const r = fakeRun(); const p = proj();
  expect(CG.prepareIndex(p, deps(h, r))).toMatchObject({ ok: true, rebuilt: true });
  const n = r.calls.length;
  expect(CG.prepareIndex(p, deps(h, r))).toMatchObject({ ok: true, rebuilt: false });
  expect(r.calls.slice(n).filter((c) => c.startsWith("codegraph index") || c.startsWith("codegraph init"))).toEqual([]);
});
test("P13 a new CodeGraph version rebuilds the index before it answers", () => {
  const h = home(); const ver = { v: "1.4.0" }; const r = fakeRun(ver); const p = proj();
  CG.prepareIndex(p, deps(h, r)); ver.v = "1.5.0"; const n = r.calls.length;
  const res = CG.prepareIndex(p, deps(h, r));
  expect(res).toMatchObject({ ok: true, rebuilt: true }); expect(res.message).toMatch(/1\.4\.0.*1\.5\.0|rebuilt/i);
  expect(r.calls.slice(n)).toContain(`codegraph index ${p}`);
});
test("P13 an old index that cannot be rebuilt never answers: CodeGraph is off for the session, and it says so", () => {
  const h = home(); const ver = { v: "1.4.0" }; const p = proj();
  CG.prepareIndex(p, deps(h, fakeRun(ver)));
  ver.v = "2.0.0"; const r = fakeRun(ver, ["codegraph index"]);
  const res = CG.prepareIndex(p, deps(h, r));
  expect(res.ok).toBe(false); expect(res.message).toMatch(/out of date/i); expect(res.message).toMatch(/off/i);
  const servers: Record<string, unknown> = { codegraph: CG.entry("linux", true), other: { command: "x" } };
  const kept = CG.gateServers(servers, p, deps(h, r), () => {});
  expect(Object.keys(kept)).toEqual(["other"]);
});
test("P13 an index of unknown age (made outside Syok Code, no stamp) is rebuilt too", () => {
  const h = home(); const r = fakeRun(); const p = proj(); mkdirSync(join(p, ".codegraph")); writeFileSync(join(p, ".codegraph", "codegraph.db"), "old");
  expect(CG.prepareIndex(p, deps(h, r))).toMatchObject({ ok: true, rebuilt: true });
});

// ---------------- P14 ----------------
test("P14 after any config change the screen says restart needed: setup, add, remove", async () => {
  const h = home(); const s = scripted([ADDR, "", "", "", "", "", "", "", "", "", "n"]);
  await runSetup({ home: h, root: proj(), io: s.io, platform: "linux", env: {}, codegraph: deps(h) });
  expect(s.text()).toMatch(/restart needed/i);
  const s2 = scripted(["y"]); const a = await CG.offerCodeGraph(s2.io, {}, deps(h));
  expect(a.changed).toBe(true); expect(s2.text()).toMatch(/restart needed/i);
  const rm = CG.removeCodeGraph(a.cfg, deps(h)); expect(rm.said.join("\n")).toMatch(/restart needed/i);
  expect(CG.RESTART_NEEDED).toMatch(/^Restart needed/);
});

// ---------------- P16 ----------------
test("P16 a project on a network folder is refused with a reason; a local disk is fine", () => {
  const mounts = "/dev/sda1 / ext4 rw 0 0\nserver:/export /mnt/nfs nfs4 rw 0 0\n//nas/share /mnt/smb cifs rw 0 0\nsshfs#me@h: /mnt/ssh fuse.sshfs rw 0 0\n";
  expect(CG.networkReason("/home/me/p", "linux", mounts)).toBe("");
  expect(CG.networkReason("/mnt/nfs/p", "linux", mounts)).toMatch(/network.*nfs4/);
  expect(CG.networkReason("/mnt/smb/p", "linux", mounts)).toMatch(/cifs/);
  expect(CG.networkReason("/mnt/ssh/p", "linux", mounts)).toMatch(/sshfs/);
  expect(CG.networkReason("\\\\nas\\share\\p", "win32", "")).toMatch(/network/);
  expect(CG.networkReason("/Volumes/nas/p", "darwin", "//me@nas/share on /Volumes/nas (smbfs, nodev)\n/dev/disk1 on / (apfs, local)\n")).toMatch(/smbfs/);
  const h = home(); const r = fakeRun();
  const res = CG.prepareIndex("/mnt/nfs/p", deps(h, r, { mounts: () => mounts }));
  expect(res.ok).toBe(false); expect(res.message).toMatch(/network/); expect(res.message).toMatch(/local disk/);
  expect(r.calls.filter((c) => c.startsWith("codegraph init") || c.startsWith("codegraph index"))).toEqual([]);
});
test("P16 the index lives inside the project on its own disk; CODEGRAPH_DIR pointing elsewhere is not used", () => {
  const e = CG.entry("linux", true);
  expect(e.env?.CODEGRAPH_DIR).toBeUndefined();
  expect(CG.indexDir("/home/me/p")).toBe(join("/home/me/p", ".codegraph"));
});

// ---------------- P17 ----------------
test("P17 telemetry is off by default: the tool server entry and the install both switch it off", () => {
  for (const pf of ["linux", "darwin", "win32"]) {
    const e = CG.entry(pf, pf === "linux");
    expect(e.env?.CODEGRAPH_TELEMETRY).toBe("0"); expect(e.env?.DO_NOT_TRACK).toBe("1");
    expect(e.args).toContain("--no-telemetry");
  }
  expect(CG.ALLOWED_HOSTS.serve).toEqual([]);
  expect(CG.ALLOWED_HOSTS.install).toEqual(["registry.npmjs.org"]);
});
test("P17 (T22 method, real on this computer) the server is started with no network: a host not on the (empty) list fails on HTTP and HTTPS, and another port too", () => {
  const ok = spawnSync("unshare", ["-rn", "true"]).status === 0;
  if (!ok) { console.log("unshare -rn is not available here: the live part of P17 is not run"); return; }
  const e = CG.entry("linux", true);
  const dir = mkdtempSync(join(tmpdir(), "syok-cg-net-"));
  const probe = join(dir, "probe.cjs");
  writeFileSync(probe, `const net=require("net");let left=3,res=[];const t=(h,p)=>{const s=net.connect({host:h,port:p,timeout:3000});const d=(r)=>{res.push(h+":"+p+"="+r);s.destroy();if(--left===0){console.log(res.join(" "))}};s.on("connect",()=>d("open"));s.on("error",()=>d("blocked"));s.on("timeout",()=>d("blocked"))};t("example.com",80);t("example.com",443);t("1.1.1.1",8443);`);
  // the exact wrapper Syok Code uses, around a stand-in for the codegraph program
  const i = e.args!.indexOf("codegraph"); const argv = [...e.args!.slice(0, i), process.execPath, probe];
  const r = spawnSync(e.command!, argv, { encoding: "utf8", timeout: 20000 });
  expect(r.stdout).toContain("example.com:80=blocked"); expect(r.stdout).toContain("example.com:443=blocked"); expect(r.stdout).toContain("1.1.1.1:8443=blocked");
  expect(r.stdout).not.toContain("open");
});
test("P17 where the network cannot be held (no unshare, Windows), setup says so plainly before the yes", async () => {
  const h = home(); const s = scripted(["n"]);
  await CG.offerCodeGraph(s.io, {}, deps(h, fakeRun(), { platform: "win32", canUnshare: () => false }));
  expect(s.text()).toMatch(/cannot block CodeGraph's network on this computer/i);
  expect(CG.entry("win32", false).command).toBe("codegraph");
});
