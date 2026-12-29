// Loaded before every test file (bunfig.toml: [test] preload). When a test file ends, the temporary folders it made through
// tmpProject or tmpDir (test/helpers.ts) are removed.
import { afterAll } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { removeTmpDirs } from "./helpers.ts";
afterAll(() => { removeTmpDirs(); });
// Snapshots taken by commands in the tests go to a temporary folder, never to the home folder of whoever runs the tests.
if (!process.env.SYOK_SNAPSHOT_DIR) {
  const dir = (process.env.SYOK_SNAPSHOT_DIR = mkdtempSync(join(tmpdir(), "syok-snapshots-")));
  process.on("exit", () => { try { rmSync(dir, { recursive: true, force: true }); } catch {} });
}
