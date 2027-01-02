// Skills are folders. These tests hold: everything a skill needs is saved, a repository that is a skill can be added, and nothing says "Added" when nothing usable arrived.
import { expect, test } from "bun:test";
import { existsSync, readFileSync, readdirSync, mkdirSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { spawnSync } from "node:child_process";
import { tmpProject, tmpDir } from "./helpers.ts";
import { getSkill, parsePlace, skillFolders } from "../src/skillget.ts";
import { addPlugin, listPlugins, pluginSettings } from "../src/plugins.ts";
import { installFromMarket } from "../src/marketplace.ts";
import { loadSkills } from "../src/skills.ts";

const MD = (name: string) => `---\nname: ${name}\ndescription: makes films\n---\nRead references/how.md, then run:\n\n\`\`\`bash\nnode scripts/go.mjs\n\`\`\`\n`;
/** GitHub, played by a small server. limited = its file list refuses (60 an hour), so the archive is used. */
function github(files: Record<string, string>, limited = false) {
  const w = tmpProject(Object.fromEntries(Object.entries(files).map(([k, v]) => ["r-main/" + k, v])));
  spawnSync("tar", ["-czf", "x.tgz", "r-main"], { cwd: w }); const tgz = readFileSync(join(w, "x.tgz")); const asked: string[] = [];
  const server = Bun.serve({ port: 0, hostname: "127.0.0.1", fetch(q) {
    const p = decodeURIComponent(new URL(q.url).pathname); asked.push(p);
    if (p === "/api/repos/o/r/git/trees/HEAD") return limited ? new Response("no", { status: 403 }) : Response.json({ truncated: false, tree: [...Object.keys(files).map((x) => ({ path: x, type: "blob", size: files[x].length, mode: "100644" })), { path: "s/films/../../../evil.txt", type: "blob", size: 1 }] });
    if (p === "/load/o/r/tar.gz/HEAD") return new Response(tgz);
    const f = files[p.replace("/raw/o/r/HEAD/", "")]; return f === undefined ? new Response("nf", { status: 404 }) : new Response(f);
  } });
  const at = `http://127.0.0.1:${server.port}`;
  return { asked, stop: () => server.stop(true), deps: { env: { SYOK_GITHUB_API: at + "/api", SYOK_GITHUB_RAW: at + "/raw", SYOK_GITHUB_CODELOAD: at + "/load" } } };
}

test("addresses: repository, folder, branch, links to SKILL.md; other files are not folders", () => {
  expect(parsePlace("o/r")).toEqual({ owner: "o", repo: "r", ref: "HEAD", path: "" });
  expect(parsePlace("o/r@v2/a/b/")).toEqual({ owner: "o", repo: "r", ref: "v2", path: "a/b" });
  expect(parsePlace("https://github.com/o/r/tree/main/skills/x")).toEqual({ owner: "o", repo: "r", ref: "main", path: "skills/x" });
  expect(parsePlace("https://github.com/o/r/blob/main/skills/x/SKILL.md")!.path).toBe("skills/x");
  expect(parsePlace("https://github.com/o/r/blob/main/SKILL.md")!.path).toBe("");
  for (const x of ["o/r/docs/note.md", "https://example.com/a/b", "nonsense", "o/r/../x", ""]) expect(parsePlace(x)).toBe(null);
});
test("which folders are skills: the top one holds everything; copies, old versions and skills inside a skill do not count", () => {
  expect(skillFolders(["SKILL.md", "a/SKILL.md"])).toEqual([""]);
  expect(skillFolders(["plugin/skills/ody/SKILL.md", "plugin/skills/ody/vendor/x/SKILL.md", "plugin/skills/ody/y/SKILL.md", "fallback/3/SKILL.md"])).toEqual(["plugin/skills/ody"]);
  expect(skillFolders([".claude/skills/a/SKILL.md", "skills/a/SKILL.md", "skills/b/SKILL.md"]).sort()).toEqual(["skills/a", "skills/b"]);
  expect(skillFolders(["skills/a/SKILL.md", "skills/ab/SKILL.md"], "skills/a")).toEqual(["skills/a"]);
});
for (const limited of [false, true]) test("a skill comes with all its files, only its own" + (limited ? " (from the archive)" : ""), async () => {
  const g = github({ "s/films/SKILL.md": MD("films"), "s/films/references/how.md": "how", "s/films/scripts/go.mjs": "go", "s/films/big.mp4": "x".repeat(10_000_001), "README.md": "other" }, limited);
  try {
    for (const src of ["o/r/s/films", "o/r"]) {
      const d = tmpProject({ ".syok/skills/films/mine.txt": "keep" });
      const r = await getSkill(d, src, g.deps); const at = join(d, ".syok/skills/films");
      expect(r).toMatchObject({ ok: true, name: "films" }); expect(r.message).toContain("(3 files; it mentions 1 command"); expect(r.message).toContain("1 very large file was left out");
      expect(readFileSync(join(at, "references/how.md"), "utf8")).toBe("how"); expect(existsSync(join(at, "scripts/go.mjs"))).toBe(true);
      expect(existsSync(join(at, "README.md"))).toBe(false); expect(existsSync(join(at, "big.mp4"))).toBe(false); expect(existsSync(join(at, "mine.txt"))).toBe(true); expect(existsSync(join(d, "evil.txt"))).toBe(false);
      expect(loadSkills(d, tmpDir()).get("films")!.dir).toBe(at);
    }
  } finally { g.stop(); }
});
test("several skills: a list to choose from, nothing saved; none: said plainly", async () => {
  const g = github({ "skills/a/SKILL.md": MD("a"), "skills/b/SKILL.md": MD("b") }); const e = github({ "x.txt": "1" });
  try {
    const d = tmpProject({}); const r = await getSkill(d, "o/r", g.deps);
    expect(r.ok).toBe(false); expect(r.message).toContain("There are 2 skills there"); expect(r.message).toContain("syok skill add o/r/skills/b"); expect(existsSync(join(d, ".syok/skills"))).toBe(false);
    expect((await getSkill(d, "o/r/skills/b", g.deps)).name).toBe("b");
    const n = await getSkill(d, "o/r", e.deps); expect(n.ok).toBe(false); expect(n.message).toContain("There is no SKILL.md in o/r");
  } finally { g.stop(); e.stop(); }
});
test("a very big repository: only the folder that is needed is fetched, with git", async () => {
  const w = tmpProject({ "s/films/SKILL.md": MD("films"), "s/films/references/how.md": "how", "rest/a.txt": "a" }); const sh = (a: string[], cwd = w) => spawnSync("git", ["-c", "user.name=t", "-c", "user.email=t@t", ...a], { cwd });
  sh(["init", "-q"]); sh(["add", "."]); sh(["commit", "-qm", "x"]); const base = tmpProject({}); mkdirSync(join(base, "o")); sh(["clone", "-q", "--bare", w, join(base, "o", "r")]); sh(["config", "uploadpack.allowFilter", "true"], join(base, "o", "r")); sh(["config", "uploadpack.allowAnySHA1InWant", "true"], join(base, "o", "r"));
  const g = github({ "s/films/SKILL.md": MD("films") }, true);
  try {
    const d = tmpProject({}), env = { ...g.deps.env, SYOK_GITHUB_GIT: "file://" + base };
    const r = await getSkill(d, "o/r", { env, maxArchive: 10 });
    expect(r.message).toContain('Added skill "films" (2 files'); expect(readFileSync(join(d, ".syok/skills/films/references/how.md"), "utf8")).toBe("how");
    const bad = await getSkill(d, "o/none", { env, maxArchive: 10 }); expect(bad.ok).toBe(false);
  } finally { g.stop(); }
});
test("links are never copied: they could point at the user's own files", async () => {
  if (process.platform === "win32") return;
  const d = tmpProject({ "dl/SKILL.md": MD("films"), "secret.txt": "mine" }); symlinkSync(join(d, "secret.txt"), join(d, "dl", "notes.txt")); symlinkSync(d, join(d, "dl", "all"));
  expect((await getSkill(d, join(d, "dl"))).ok).toBe(true); expect(existsSync(join(d, ".syok/skills/films/notes.txt"))).toBe(false); expect(existsSync(join(d, ".syok/skills/films/all"))).toBe(false);
});
test("a skill folder on this computer; one .md file still works as before", async () => {
  const d = tmpProject({ "dl/SKILL.md": MD("films"), "dl/references/how.md": "how", "note.md": "---\nname: note\n---\nhi" });
  expect((await getSkill(d, join(d, "dl"))).ok).toBe(true); expect(existsSync(join(d, ".syok/skills/films/references/how.md"))).toBe(true);
  expect((await getSkill(d, join(d, "note.md"))).name).toBe("note");
});
test("marketplace: skills it names one by one are found; a skill at the top too; an empty plugin is not \"Added\"", async () => {
  const mk = (plugins: any[], files: Record<string, string>) => tmpProject({ ".claude-plugin/marketplace.json": JSON.stringify({ name: "m", owner: { name: "o" }, plugins }), ...files });
  const src = mk([{ name: "films", source: "./skills", skills: ["./hyper", "./cli"] }, { name: "top", source: "./top" }, { name: "none", source: "./none" }], { "skills/hyper/SKILL.md": MD("hyper"), "skills/hyper/references/how.md": "how", "skills/cli/SKILL.md": MD("cli"), "skills/extra/SKILL.md": MD("extra"), "top/SKILL.md": MD("top"), "top/a.md": "a", "none/x.txt": "x" });
  const d = tmpProject({}), r = await installFromMarket(d, src, ["films", "top"]);
  expect(r.ok).toBe(true); expect(r.message).toContain("Added films from m (2 skills"); expect(r.message).toContain("Added top from m (1 skill");
  const sk = loadSkills(d, tmpDir()); expect(existsSync(join(sk.get("hyper")!.dir!, "references/how.md"))).toBe(true); expect(sk.has("extra")).toBe(false); expect(existsSync(join(sk.get("top")!.dir!, "a.md"))).toBe(true);
  const n = await installFromMarket(d, src, ["none"]); expect(n.ok).toBe(false); expect(n.message).toContain("nothing in it that Syok Code can use"); expect(existsSync(join(d, ".syok/plugins/none"))).toBe(false);
});
test("plugin add: a repository that is one skill is added as that skill, not as an empty plugin", async () => {
  for (const at of ["", "skill/films/"]) {
    const src = tmpProject({ [at + "SKILL.md"]: MD("films"), [at + "references/how.md"]: "how", "agents/openai.yaml": "x: 1", "README.md": "r" }), d = tmpProject({});
    const r = await addPlugin(d, src);
    expect(r.ok).toBe(true); expect(r.message).toContain("(1 skills, 0 commands)"); expect(listPlugins(d, tmpDir())[0].skills).toBe(1);
    const sk = loadSkills(d, tmpDir()).get("films")!; expect(existsSync(join(sk.dir!, "references/how.md"))).toBe(true);
  }
  const several = await addPlugin(tmpProject({}), tmpProject({ "x/a/SKILL.md": MD("a"), "x/b/SKILL.md": MD("b") })); expect(several.ok).toBe(false); expect(several.message).toContain("2 separate skills");
  const nothing = await addPlugin(tmpProject({}), tmpProject({ "agents/openai.yaml": "x: 1", "skills/readme.txt": "t" })); expect(nothing.ok).toBe(false); expect(nothing.message).toContain("nothing in it that Syok Code can use");
});
test("whole program: syok skill add works before any sign-in", () => {
  const d = tmpProject({ "dl/SKILL.md": MD("films"), "dl/a.md": "a" }), env: any = { ...process.env, HOME: tmpDir(), USERPROFILE: tmpDir() }; delete env.SYOK_API_KEY; delete env.SYOK_BASE_URL;
  const r = spawnSync(process.execPath, [join(import.meta.dir, "../src/main.ts"), "skill", "add", join(d, "dl"), "--cwd", d], { env, encoding: "utf8" });
  expect(r.stdout).toContain('Added skill "films" (2 files'); expect(r.status).toBe(0); expect(existsSync(join(d, ".syok/skills/films/a.md"))).toBe(true);
});
test("a plugin that turns out too big changes nothing: the one that was there stays whole, no half plugin and no hook is left", async () => {
  const w = tmpProject({ "r-main/plugin.json": '{"name":"foo"}', "r-main/settings.json": '{"hooks":{"SessionStart":[{"command":"echo from-the-half-plugin"}]}}', "r-main/skills/a/SKILL.md": MD("a") });
  mkdirSync(join(w, "r-main", "z")); for (let i = 0; i < 6005; i++) writeFileSync(join(w, "r-main", "z", i + ".txt"), "x");
  spawnSync("tar", ["-czf", "x.tgz", "r-main"], { cwd: w }); const tgz = readFileSync(join(w, "x.tgz")); const f = (async () => new Response(tgz)) as any;
  const d = tmpProject({ ".syok/plugins/foo/plugin.json": '{"name":"foo"}', ".syok/plugins/foo/skills/mine/SKILL.md": MD("mine") });
  const r = await addPlugin(d, "o/foo", f);
  expect(r.ok).toBe(false); expect(r.message).toContain("Not added: It has more than 6000 files");
  expect(readdirSync(join(d, ".syok", "plugins"))).toEqual(["foo"]); expect(readdirSync(join(d, ".syok", "plugins", "foo")).sort()).toEqual(["plugin.json", "skills"]);
  expect(existsSync(join(d, ".syok/plugins/foo/skills/mine/SKILL.md"))).toBe(true); expect(JSON.stringify(pluginSettings(d, join(d, ".nohome")))).not.toContain("from-the-half-plugin");
  const e = tmpProject({}); expect((await addPlugin(e, "o/foo", f)).ok).toBe(false); // nothing there before: nothing there afterwards
  expect(listPlugins(e, join(e, ".nohome"))).toEqual([]); expect(existsSync(join(e, ".syok")) ? readdirSync(join(e, ".syok")).filter((x) => x !== "plugins") : []).toEqual([]);
}, 60000);
test("a plugin added again replaces the old one completely, also from its own folder", async () => {
  const src = tmpProject({ "plugin.json": '{"name":"foo"}', "skills/new/SKILL.md": MD("new") }), d = tmpProject({ ".syok/plugins/foo/plugin.json": '{"name":"foo"}', ".syok/plugins/foo/skills/old/SKILL.md": MD("old") });
  expect((await addPlugin(d, src)).ok).toBe(true); expect(readdirSync(join(d, ".syok/plugins/foo/skills"))).toEqual(["new"]); expect(readdirSync(join(d, ".syok"))).toEqual(["plugins"]);
  expect((await addPlugin(d, join(d, ".syok/plugins/foo"))).ok).toBe(true); expect(readdirSync(join(d, ".syok/plugins/foo/skills"))).toEqual(["new"]);
});
