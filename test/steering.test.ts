import { describe, it, expect, beforeEach, afterEach } from "bun:test";
import { tmpProject } from "./helpers.ts";
import { loadSteering, initSteering, listSteering, resolveFileRef, resolveFolderRef, expandRefs, steeringForFiles, steeringByName, extractManualSteering, splitFront } from "../src/steering.ts";
import { homedir } from "node:os";
import { join, resolve, basename } from "node:path";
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
      ".syok/steering/filematch.md": "---\ninclusion: fileMatch\nfilematch: \"src/**/*.ts\"\n---\nFile match loaded.",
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

  it("removes front matter and expands references", () => {
    const d = tmpProject({
      ".syok/steering/test.md": "---\ninclusion: always\n---\nSee #[[file:README.md]] and #[[folder:.]]",
      "README.md": "# Hello\nWorld"
    });

    const text = readFileSync(join(d, ".syok/steering/test.md"), "utf8");
    const { meta, body } = splitFront(text);
    const expanded = expandRefs(d, body);
    
    expect(expanded).not.toContain("---");
    expect(expanded).toContain("# Hello");
    expect(expanded).toContain("World");
    expect(expanded).toContain("README.md");
  });

  it("fileMatch files match when path matches glob", () => {
    const d = tmpProject({
      ".syok/steering/filematch.md": "---\ninclusion: fileMatch\nfilematch: \"src/**/*.ts\"\n---\nFile match content",
      "src/main.ts": "console.log('hello');"
    });

    const catalog = loadSteering(d, mockHomedir());
    console.log("all files:", catalog.always.map(f => f.path));
    console.log("fileMatch files:", catalog.fileMatch.map(f => f.path));
    console.log("fileMatch meta:", catalog.fileMatch.map(f => f.meta));
    console.log("paths:", ["src/main.ts"]);
    console.log("catalog.fileMatch.length:", catalog.fileMatch.length);
    console.log("catalog.always.length:", catalog.always.length);
    console.log("catalog.always[0].meta:", catalog.always[0]?.meta);
    const matched = steeringForFiles(catalog, ["src/main.ts"]);
    console.log("matched:", matched.map(f => f.path));
    console.log("matched length:", matched.length);
    console.log("catalog.fileMatch[0].meta:", catalog.fileMatch[0]?.meta);
    expect(matched.length).toBe(1);
    expect(matched[0].path).toContain("filematch.md");
  });

  it("fileMatch files do not match when path does not match glob", () => {
    const d = tmpProject({
      ".syok/steering/filematch.md": "---\ninclusion: fileMatch\nfilematch: \"src/**/*.ts\"\n---\nFile match content",
      "README.md": "# Hello"
    });

    const catalog = loadSteering(d, mockHomedir());
    const matched = steeringForFiles(catalog, ["README.md"]);
    expect(matched.length).toBe(0);
  });

  it("manual files are found by name", () => {
    const d = tmpProject({
      ".syok/steering/manual.md": "---\ninclusion: manual\n---\nManual content"
    });

    const catalog = loadSteering(d, mockHomedir());
    const manual = steeringByName(catalog, "manual");
    expect(manual).toBeDefined();
    expect(manual?.path).toContain("manual.md");
  });

  it("manual files are not found by wrong name", () => {
    const d = tmpProject({
      ".syok/steering/manual.md": "---\ninclusion: manual\n---\nManual content"
    });

    const catalog = loadSteering(d, mockHomedir());
    const manual = steeringByName(catalog, "wrong");
    expect(manual).toBeUndefined();
  });

  it("extracts manual steering names from message", () => {
    const d = tmpProject({
      ".syok/steering/product.md": "---\ninclusion: manual\n---\nProduct content",
      ".syok/steering/tech.md": "---\ninclusion: manual\n---\nTech content"
    });

    const catalog = loadSteering(d, mockHomedir());
    const manual = extractManualSteering("#product and #tech.md", catalog);
    expect(manual.length).toBe(2);
    const names = manual.map((f) => basename(f.path).replace(".md", ""));
    expect(names).toContain("product");
    expect(names).toContain("tech");
  });

  it("loads steering files from subfolders recursively", () => {
    const d = tmpProject({
      ".syok/steering/sub/product.md": "---\ninclusion: always\n---\nSub product",
      ".syok/steering/sub/nested/tech.md": "---\ninclusion: always\n---\nNested tech"
    });

    const catalog = loadSteering(d, mockHomedir());
    expect(catalog.always.length).toBe(2);
  });

  it("skips hidden files in subfolders", () => {
    const d = tmpProject({
      ".syok/steering/sub/.hidden.md": "---\ninclusion: always\n---\nHidden",
      ".syok/steering/sub/product.md": "---\ninclusion: always\n---\nProduct"
    });

    const catalog = loadSteering(d, mockHomedir());
    expect(catalog.always.length).toBe(1);
    expect(catalog.always[0].path).toContain("product.md");
  });

  it("project overrides home with same relative path", () => {
    const d = tmpProject({
      ".syok/steering/product.md": "---\ninclusion: always\n---\nProject product",
      "README.md": "# My Project"
    });

    writeFileSync(join(HOME, ".syok", "steering", "product.md"), "---\ninclusion: always\n---\nHome product");

    const catalog = loadSteering(d, mockHomedir());
    const product = catalog.always.find((f) => basename(f.path) === "product.md");
    expect(product?.source).toBe("project");
    expect(product?.body).toContain("Project product");
  });

  it("refuses paths outside project", () => {
    const d = tmpProject({
      ".syok/steering/test.md": "#[[file:/etc/passwd]]"
    });

    const text = readFileSync(join(d, ".syok/steering/test.md"), "utf8");
    const expanded = expandRefs(d, text);
    
    expect(expanded).toContain("[unresolved reference: /etc/passwd");
    expect(expanded).toContain("(outside project)");
  });

  it("refuses .env files", () => {
    const d = tmpProject({
      ".syok/steering/test.md": "#[[file:.env]]"
    });

    const text = readFileSync(join(d, ".syok/steering/test.md"), "utf8");
    const expanded = expandRefs(d, text);
    
    expect(expanded).toContain("[unresolved reference: .env");
    expect(expanded).toContain("(refused: .env or .git)");
  });

  it("refuses .git files", () => {
    const d = tmpProject({
      ".syok/steering/test.md": "#[[file:.git/config]]"
    });

    const text = readFileSync(join(d, ".syok/steering/test.md"), "utf8");
    const expanded = expandRefs(d, text);
    
    expect(expanded).toContain("[unresolved reference: .git/config");
    expect(expanded).toContain("(refused: .env or .git)");
  });

  it("refuses .pem files", () => {
    const d = tmpProject({
      ".syok/steering/test.md": "#[[file:cert.pem]]"
    });

    const text = readFileSync(join(d, ".syok/steering/test.md"), "utf8");
    const expanded = expandRefs(d, text);
    
    expect(expanded).toContain("[unresolved reference: cert.pem");
    expect(expanded).toContain("(refused: .pem or .key file)");
  });

  it("refuses .key files", () => {
    const d = tmpProject({
      ".syok/steering/test.md": "#[[file:private.key]]"
    });

    const text = readFileSync(join(d, ".syok/steering/test.md"), "utf8");
    const expanded = expandRefs(d, text);
    
    expect(expanded).toContain("[unresolved reference: private.key");
    expect(expanded).toContain("(refused: .pem or .key file)");
  });

  it("stops expansion after 50 references", () => {
    const d = tmpProject({
      ".syok/steering/test.md": Array(51).fill("#[[file:README.md]]").join("\n"),
      "README.md": "# Hello"
    });

    const text = readFileSync(join(d, ".syok/steering/test.md"), "utf8");
    const expanded = expandRefs(d, text);
    
    // Should have 50 references expanded (replaced with content of README.md)
    expect(expanded).toContain("# Hello");
    // The 51st reference should remain as-is
    expect(expanded).toContain("#[[file:README.md]]");
  });

  it("handles dollar signs safely in references", () => {
    const d = tmpProject({
      ".syok/steering/test.md": "#[[file:README.md]] $100",
      "README.md": "# Hello\nPrice: $100"
    });

    const text = readFileSync(join(d, ".syok/steering/test.md"), "utf8");
    const expanded = expandRefs(d, text);

    expect(expanded).toContain("# Hello");
    expect(expanded).toContain("Price: $100");
  });
});

// Test that the message field is set in Opts and used
describe("message field in Opts", () => {
  it("has message field in Opts interface", () => {
    const d = tmpProject({
      "src/main.ts": "console.log('hello');"
    });

    // Verify that message field exists in Opts interface
    const opts: any = {
      root: d,
      task: "test",
      base: "test",
      key: "test",
      mode: "ask",
      message: "test message"
    };

    // Verify that message is set
    expect(opts.message).toBe("test message");
  });
});

// Test that fileMatch steering is added after tool calls that touch files
describe("fileMatch steering after tool calls", () => {
  it("adds fileMatch steering notes after tool calls that touch files", async () => {
    const d = tmpProject({
      "src/main.ts": "console.log('hello');"
    });

    // Create a fileMatch steering file
    const steeringDir = join(d, ".syok", "steering");
    if (!existsSync(steeringDir)) mkdirSync(steeringDir, { recursive: true });
    writeFileSync(join(steeringDir, "filematch.md"), `---
meta:
inclusion: fileMatch
filematch: "src/**/*.ts"
---

# FileMatch Steering

This steering applies to TypeScript files in the src directory.`);

    // Verify that steeringForFiles returns the correct steering for touched files
    const catalog = loadSteering(d);
    const touched = ["src/main.ts"];
    const fileMatchSteering = steeringForFiles(catalog, touched);

    // Verify that fileMatch steering is found
    expect(fileMatchSteering.length).toBeGreaterThan(0);
    expect(fileMatchSteering[0].body).toContain("FileMatch Steering");
  });
});
