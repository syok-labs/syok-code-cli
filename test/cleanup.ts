// Loaded before every test file (bunfig.toml: [test] preload). When a test file ends, the temporary folders it made through
// tmpProject or tmpDir (test/helpers.ts) are removed.
import { afterAll } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { removeTmpDirs } from "./helpers.ts";
afterAll(() => { removeTmpDirs(); });
// Snapshots taken by commands in the tests go to a temporary folder, never to the home folder of whoever runs the tests.
const made = !process.env.SYOK_SNAPSHOT_DIR;
if (made) process.env.SYOK_SNAPSHOT_DIR = join(mkdtempSync(join(tmpdir(), "syok-snapshots-")), "s");
afterAll(() => { if (made) { try { rmSync(dirname(process.env.SYOK_SNAPSHOT_DIR!), { recursive: true, force: true }); } catch {} } });
