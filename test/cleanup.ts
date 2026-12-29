// Loaded before every test file (bunfig.toml: [test] preload). When the tests end, the temporary folders they made through
// tmpProject or tmpDir (test/helpers.ts) and the snapshots of their commands are removed. There can be more than a thousand,
// which takes longer than a test hook may run, so a small process of its own does it after the tests.
import { afterAll } from "bun:test";
import { spawn } from "node:child_process";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { takeTmpDirs } from "./helpers.ts";
// Snapshots taken by commands in the tests go to a temporary folder, never to the home folder of whoever runs the tests.
const made = !process.env.SYOK_SNAPSHOT_DIR;
if (made) process.env.SYOK_SNAPSHOT_DIR = join(mkdtempSync(join(tmpdir(), "syok-snapshots-")), "s");
afterAll(() => {
  const dirs = [...takeTmpDirs(), ...(made ? [dirname(process.env.SYOK_SNAPSHOT_DIR!)] : [])];
  if (!dirs.length) return;
  const own = mkdtempSync(join(tmpdir(), "syok-clean-")), list = join(own, "list.json");
  writeFileSync(list, JSON.stringify([...dirs, own]));
  const code = "const f=require('node:fs');for(const d of JSON.parse(f.readFileSync(process.argv[1],'utf8'))){try{f.rmSync(d,{recursive:true,force:true})}catch{}}";
  spawn(process.execPath, ["-e", code, list], { detached: true, stdio: "ignore", cwd: tmpdir() }).unref();
});
