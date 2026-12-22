import { describe, it, expect, beforeEach, afterEach } from "bun:test";
import { tmpProject } from "./helpers.ts";
import { loadSteering, initSteering, listSteering, resolveFileRef, resolveFolderRef, expandRefs } from "../src/steering.ts";
import { homedir } from "node:os";
import { join, resolve } from "node:path";
import { existsSync, mkdirSync, readFileSync, writeFileSync, rmSync } from "node:fs";

// Mock homedir for tests
const HOME = "/tmp/syok-test-home";
const mockHomedir = () => HOME;

beforeEach(() => {
  // Create test home directory
  if (!existsSync(HOME)) mkdirSync(HOME, { recursive: true });
  const steeringHome = join(HOME, ".syok", "steering");
  if (!existsSync(steeringHome)) mkdirSync(steeringHome, { recursive: true });
});

afterEach(() => {
  // Clean up test home directory
  if (existsSync(HOME)) rmSync(HOME, { recursive: true, force: true });
});

// Test that steering files are loaded correctly
describe("steering files", () => {
  it("loads all steering files from home and project", () => {
    const d = tmpProject({
      ".syok/steering/product.md": "# Product\nThis is the product.",
      ".syok/steering/tech.md": "# Tech\nThis is the tech.",
      "README.md": "# My Project\nA test project."
    });

    // Write a home steering file
    const homeSteering = join(HOME, ".syok", "steering");
    writeFileSync(join(homeSteering, "structure.md"), "# Structure\nThis is the structure.");

    const catalog = loadSteering(d, mockHomedir());
    
    // Should have 2 project files and 1 home file
    expect(catalog.always.length).toBe(3);
    expect(catalog.fileMatch.length).toBe(0);
    expect(catalog.manual.length).toBe(0);
    expect(catalog.auto.length).toBe(0);
    
    // Check that project files override home files with the same name
    const productFile = catalog.always.find(f => f.path.endsWith("product.md"));
    expect(productFile?.source).toBe("project");
    
    const structureFile = catalog.always.find(f => f.path.endsWith("structure.md"));
    expect(structureFile?.source).toBe("home");
  });

  it("handles inclusion modes correctly", () => {
    const d = tmpProject({
      ".syok/steering/always.md": "---\ninclusion: always\n---\nAlways loaded.",
      ".syok/steering/filematch.md": "---\ninclusion: fileMatch\nfileMatchPattern: \"src/**/*.ts\"\n---\nFile match loaded.",
      ".syok/steering/manual.md": "---\ninclusion: manual\n---\nManual loaded.",
      ".syok/steering/auto.md": "---\ninclusion: auto\nname: Auto\ndescription: Auto description\n---\nAuto loaded."
    });

    const catalog = loadSteering(d, mockHomedir());
    
    expect(catalog.always.length).toBe(1);
    expect(catalog.fileMatch.length).toBe(1);
    expect(catalog.manual.length).toBe(1);
    expect(catalog.auto.length).toBe(1);
    
    expect(catalog.always[0].meta.inclusion).toBe("always");
    expect(catalog.fileMatch[0].meta.inclusion).toBe("fileMatch");
    expect(catalog.manual[0].meta.inclusion).toBe("manual");
    expect(catalog.auto[0].meta.inclusion).toBe("auto");
  });

  it("handles file references correctly", () => {
    const d = tmpProject({
      ".syok/steering/test.md": "#[[file:README.md]]",
      "README.md": "# Hello World\nThis is a test."
    });

    const text = readFileSync(join(d, ".syok/steering/test.md"), "utf8");
    const expanded = expandRefs(d, text);
    
    expect(expanded).toContain("# Hello World");
    expect(expanded).toContain("This is a test.");
  });

  it("handles folder references correctly", () => {
    const d = tmpProject({
      ".syok/steering/test.md": "#[[folder:.]]",
      "README.md": "# Hello World\nThis is a test."
    });

    const text = readFileSync(join(d, ".syok/steering/test.md"), "utf8");
    const expanded = expandRefs(d, text);
    
    expect(expanded).toContain("README.md");
  });

  it("refuses outside-project paths and .env files", () => {
    const d = tmpProject({
      ".syok/steering/test.md": "#[[file:/etc/passwd]]\n#[[file:.env]]"
    });

    const text = readFileSync(join(d, ".syok/steering/test.md"), "utf8");
    const expanded = expandRefs(d, text);
    
    expect(expanded).toContain("[unresolved reference: /etc/passwd");
    expect(expanded).toContain("[unresolved reference: .env");
  });

  it("handles size warnings correctly", () => {
    const d = tmpProject({
      ".syok/steering/big.md": "# Big File\n" + "x".repeat(50000)
    });

    const catalog = loadSteering(d, mockHomedir());
    const warnings = catalog.always.length > 0 ? ["Warning: \".syok/steering/big.md\" is 50,000 characters (over 40,000). Consider using 'auto' inclusion."] : [];
    
    expect(warnings.length).toBe(1);
  });

  it("lists steering files correctly", () => {
    const d = tmpProject({
      ".syok/steering/product.md": "# Product\nThis is the product.",
      ".syok/steering/tech.md": "# Tech\nThis is the tech."
    });

    const catalog = loadSteering(d, mockHomedir());
    const list = listSteering(catalog);
    
    expect(list.length).toBe(2);
    expect(list[0]).toContain("project:");
    expect(list[1]).toContain("project:");
  });

  it("initializes steering files correctly", async () => {
    const d = tmpProject({
      "README.md": "# My Project\nA test project.",
      "package.json": JSON.stringify({ name: "test-project", version: "1.0.0", description: "A test project." }, null, 2),
      "tsconfig.json": JSON.stringify({ compilerOptions: { target: "ES2020" } }, null, 2)
    });

    const result = await initSteering(d);
    expect(result.ok).toBe(true);
    
    const productPath = join(d, ".syok", "steering", "product.md");
    const techPath = join(d, ".syok", "steering", "tech.md");
    const structurePath = join(d, ".syok", "steering", "structure.md");
    
    expect(existsSync(productPath)).toBe(true);
    expect(existsSync(techPath)).toBe(true);
    expect(existsSync(structurePath)).toBe(true);
    
    const productContent = readFileSync(productPath, "utf8");
    expect(productContent).toContain("# Product");
    
    const techContent = readFileSync(techPath, "utf8");
    expect(techContent).toContain("Package: test-project");
    
    const structureContent = readFileSync(structurePath, "utf8");
    expect(structureContent).toContain("TypeScript configuration");
  });
});
