import { describe, it, expect, beforeAll, afterAll } from "bun:test";
import { tmpProject } from "./helpers.ts";
import { spawnSync } from "node:child_process";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { mkdtempSync, rmSync } from "node:fs";

// This test runs the real syok steering command in a temporary folder.
// It builds the CLI bundle first, then runs it with bun.
describe("steering command E2E", () => {
  let bundle: string;
  let bundleDir: string;

  beforeAll(() => {
    bundleDir = mkdtempSync(join(tmpdir(), "syok-steering-"));
    bundle = join(bundleDir, "syok-steering.js");
    const r = spawnSync("bun", ["build", "src/main.ts", "--target=bun", "--minify", "--outfile", bundle], { encoding: "utf8" });
    if (r.status !== 0) throw new Error(r.stderr);
  });

  afterAll(() => {
    try { rmSync(bundleDir, { recursive: true, force: true }); } catch {}
  });

  it("lists steering files on an empty folder", () => {
    const d = tmpProject({
      "src/main.ts": "console.log('hello');"
    });

    // Run the built bundle with 'steering' command
    const r = spawnSync("bun", [bundle, "steering", "--no-confine"], {
      cwd: d,
      env: { ...process.env, HOME: d, SYOK_API_KEY: "test-key", SYOK_BASE_URL: "http://localhost:1" },
      encoding: "utf8"
    });

    console.log("stdout:", r.stdout);
    console.log("stderr:", r.stderr);
    console.log("status:", r.status);

    // The command should succeed and list no files
    expect(r.status).toBe(0);
    expect(r.stdout).toContain("No steering files yet. Run: syok steering init");
  });

  it("lists steering files when two files exist", () => {
    const d = tmpProject({
      ".syok/steering/product.md": "# Product\nThis is the product.",
      ".syok/steering/tech.md": "# Tech\nThis is the tech.",
      "src/main.ts": "console.log('hello');"
    });

    // Run the built bundle with 'steering' command
    const r = spawnSync("bun", [bundle, "steering", "--no-confine"], {
      cwd: d,
      env: { ...process.env, HOME: d, SYOK_API_KEY: "test-key", SYOK_BASE_URL: "http://localhost:1" },
      encoding: "utf8"
    });

    console.log("stdout:", r.stdout);
    console.log("stderr:", r.stderr);
    console.log("status:", r.status);

    // The command should succeed and list the files
    expect(r.status).toBe(0);
    expect(r.stdout).toContain("product.md");
    expect(r.stdout).toContain("tech.md");
  });
});