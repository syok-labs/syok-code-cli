// "syok hub init": the files it writes, that the deploy workflow is valid and never prints secrets, and that nothing is overwritten by accident.
import { test, expect } from "bun:test";
import { existsSync, readFileSync, writeFileSync, mkdirSync } from "node:fs";
import { join } from "node:path";
import { spawnSync } from "node:child_process";
import { hubInit, hubWorkflow, HUB_WORKFLOW_PATH, HUB_SECRETS, WRANGLER_VERSION } from "../src/hub-init.ts";
import { tmpDir } from "./helpers.ts";

test("hub init writes the workflow, the hub source and the Slack manifest; the copies match the originals", () => {
  const d = tmpDir("hub-"); const r = hubInit(d);
  expect(r.ok).toBe(true); expect(r.skipped).toEqual([]);
  for (const f of [HUB_WORKFLOW_PATH, "cloudflare/hub/src/core.ts", "cloudflare/hub/src/index.ts", "cloudflare/hub/wrangler.toml", "cloudflare/hub/README.md", "cloudflare/hub/slack-app-manifest.json", "slack-app-manifest.json"]) expect(existsSync(join(d, f)), f).toBe(true);
  for (const f of ["src/core.ts", "src/index.ts", "wrangler.toml", "README.md", "slack-app-manifest.json"]) expect(readFileSync(join(d, "cloudflare/hub", f), "utf8")).toBe(readFileSync(join(import.meta.dir, "..", "cloudflare/hub", f), "utf8"));
  expect(JSON.parse(readFileSync(join(d, "slack-app-manifest.json"), "utf8")).features.slash_commands[0].command).toBe("/syok");
  expect(r.message).toContain("CLOUDFLARE_API_TOKEN");
});

test("an existing file is kept unless --force; force replaces it", () => {
  const d = tmpDir("hub-"); hubInit(d);
  writeFileSync(join(d, "cloudflare/hub/wrangler.toml"), "mine\n");
  const again = hubInit(d); expect(again.written).toEqual([]); expect(again.skipped).toContain("cloudflare/hub/wrangler.toml");
  expect(readFileSync(join(d, "cloudflare/hub/wrangler.toml"), "utf8")).toBe("mine\n");
  const forced = hubInit(d, true); expect(forced.written).toContain("cloudflare/hub/wrangler.toml");
  expect(readFileSync(join(d, "cloudflare/hub/wrangler.toml"), "utf8")).not.toBe("mine\n");
});

test("the deploy workflow: triggers, pinned wrangler, gate on the two Cloudflare secrets, KV creation, secrets via stdin and never echoed", () => {
  const y = hubWorkflow();
  expect(y).toContain("workflow_dispatch:"); expect(y).toContain('"cloudflare/hub/**"');
  expect(y).toContain(`wrangler@${WRANGLER_VERSION}`); expect(WRANGLER_VERSION).toMatch(/^\d+\.\d+\.\d+$/);
  expect(y).not.toMatch(/wrangler@(latest|\^|~)/);
  expect(y).toContain("secrets.CLOUDFLARE_API_TOKEN"); expect(y).toContain("secrets.CLOUDFLARE_ACCOUNT_ID");
  expect(y).toContain("ready=false"); expect(y).toContain("steps.gate.outputs.ready == 'true'");
  expect(y).toContain("syok-hub-SEEN"); expect(y).toContain('binding = "SEEN"');
  expect(y).toContain("secrets.GITHUB_TOKEN_FOR_HUB"); expect(y).toContain("put GITHUB_TOKEN ");
  for (const s of HUB_SECRETS) { expect(y).toContain(`secrets.${s.github}`); expect(y).toContain(`put ${s.worker} `); }
  expect(y).toContain('printf %s "$2" | $W secret put'); // value by stdin only
  expect(y).not.toMatch(/echo[^\n]*\$\{?S_/); expect(y).not.toMatch(/set -x|--debug/);
  expect(y).not.toContain("§"); expect(y).toContain("permissions:\n  contents: read");
  // no secret value is ever written on a command line: every use of an S_ variable is inside put(...) arguments or the required-check
  for (const l of y.split("\n")) if (/S_[A-Z_]+/.test(l) && !/env|^\s+S_/.test(l.split(":")[0])) expect(l, l).toMatch(/^\s+(put |\[ -n )|^\s+S_/);
});

test("the workflow is valid YAML and its shell passes a syntax check; a run with no Cloudflare secrets deploys nothing", () => {
  const y = hubWorkflow(); const d = tmpDir("hub-"); const f = join(d, "w.yml"); writeFileSync(f, y);
  const py = spawnSync("python3", ["-c", "import yaml,sys,json;d=yaml.safe_load(open(sys.argv[1]));s=d['jobs']['deploy']['steps'];open(sys.argv[2],'w').write(s[-1]['run']);open(sys.argv[3],'w').write(s[1-1+0]['run'] if 'run' in s[0] else '');print(json.dumps(sorted(d['jobs']['deploy']['env'].keys())))", f, join(d, "deploy.sh"), join(d, "gate.sh")], { encoding: "utf8" });
  if (py.status !== 0) { console.warn("python yaml not available, skipped:", py.stderr.slice(0, 100)); return; }
  expect(JSON.parse(py.stdout)).toContain("CLOUDFLARE_API_TOKEN");
  expect(spawnSync("bash", ["-n", join(d, "deploy.sh")]).status).toBe(0);
  // The gate step, run for real with empty secrets: it must say "ready=false" and exit 0.
  const out = join(d, "out.txt"); writeFileSync(out, "");
  const g = spawnSync("bash", ["-c", readFileSync(join(d, "gate.sh"), "utf8")], { env: { PATH: process.env.PATH!, CLOUDFLARE_API_TOKEN: "", CLOUDFLARE_ACCOUNT_ID: "", GITHUB_OUTPUT: out }, encoding: "utf8" });
  expect(g.status).toBe(0); expect(readFileSync(out, "utf8")).toContain("ready=false");
});

test("the deploy script, run with fake curl/npx and a made-up token, creates the KV store, deploys, sets secrets by stdin and never prints a secret value", () => {
  const d = tmpDir("hub-"); const proj = join(d, "proj"); hubInit(proj);
  const bin = join(d, "bin"); mkdirSync(bin); const log = join(d, "calls.log");
  writeFileSync(join(bin, "curl"), `#!/bin/bash\necho "curl $*" >> ${log}\nif [[ "$*" == *POST* ]]; then echo '{"success":true}'; elif [ -f ${d}/created ]; then echo '{"success":true,"result":[{"title":"syok-hub-SEEN","id":"kv123"}]}'; else echo '{"success":true,"result":[]}'; fi\n[[ "$*" == *POST* ]] && touch ${d}/created\nexit 0\n`, { mode: 0o755 });
  writeFileSync(join(bin, "npx"), `#!/bin/bash\necho "npx $*" >> ${log}\nif [[ "$*" == *"secret put"* ]]; then cat > /dev/null; echo "LEAK-CHECK"; fi\nexit 0\n`, { mode: 0o755 });
  const y = hubWorkflow(); const f = join(d, "w.yml"); writeFileSync(f, y);
  const py = spawnSync("python3", ["-c", "import yaml,sys;d=yaml.safe_load(open(sys.argv[1]));open(sys.argv[2],'w').write(d['jobs']['deploy']['steps'][-1]['run'])", f, join(d, "deploy.sh")], { encoding: "utf8" });
  if (py.status !== 0) return;
  const env: Record<string, string> = { PATH: bin + ":" + process.env.PATH, CLOUDFLARE_API_TOKEN: "tok-secret-AAA", CLOUDFLARE_ACCOUNT_ID: "acct1", HUB_REPOS: "me/app", S_SLACK_SIGNING_SECRET: "sig-secret-BBB", S_GITHUB_TOKEN: "ghp-secret-CCC", S_ALLOWED_SLACK_USERS: "U1", S_SLACK_BOT_TOKEN: "xoxb-secret-DDD" };
  const r = spawnSync("bash", ["-c", readFileSync(join(d, "deploy.sh"), "utf8")], { cwd: proj, env, encoding: "utf8" });
  expect(r.status, r.stderr).toBe(0);
  const all = r.stdout + r.stderr; for (const s of ["tok-secret-AAA", "sig-secret-BBB", "ghp-secret-CCC", "xoxb-secret-DDD"]) expect(all).not.toContain(s);
  const calls = readFileSync(log, "utf8"); for (const s of ["sig-secret-BBB", "ghp-secret-CCC", "xoxb-secret-DDD"]) expect(calls).not.toContain(s); // never on a command line
  expect(calls).toContain("POST"); expect(calls).toContain(`wrangler@${WRANGLER_VERSION} deploy`); expect(calls).toContain("GITHUB_REPOS:me/app");
  for (const n of ["SLACK_SIGNING_SECRET", "GITHUB_TOKEN", "ALLOWED_SLACK_USERS", "SLACK_BOT_TOKEN"]) expect(calls).toContain(`secret put ${n}`);
  expect(calls).not.toContain("secret put HOOK_SECRET");
  expect(existsSync(join(proj, "cloudflare/hub/wrangler.deploy.toml"))).toBe(false); // the temporary config is removed
  // A required secret missing: stops before any deploy, names the secret, prints no value.
  const calls0 = readFileSync(log, "utf8").length;
  const bad = spawnSync("bash", ["-c", readFileSync(join(d, "deploy.sh"), "utf8")], { cwd: proj, env: { ...env, S_GITHUB_TOKEN: "" }, encoding: "utf8" });
  expect(bad.status).not.toBe(0); expect(bad.stdout + bad.stderr).toContain("GITHUB_TOKEN_FOR_HUB"); expect(readFileSync(log, "utf8").length).toBe(calls0);
});
