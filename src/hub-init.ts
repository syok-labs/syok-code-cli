// "syok hub init": copies the Syok hub (a small Cloudflare Worker) into the user's repository together with a GitHub Actions
// workflow that deploys it. No server of ours is involved: the deploy runs in the user's own GitHub Actions with the user's own
// Cloudflare token. Secrets are only ever read from GitHub secrets into environment variables; nothing here prints them.
import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
// Embedded as text so the copy works from the compiled program too (no need to find the source folder).
import coreTs from "../cloudflare/hub/src/core.ts" with { type: "text" };
import indexTs from "../cloudflare/hub/src/index.ts" with { type: "text" };
import wranglerToml from "../cloudflare/hub/wrangler.toml" with { type: "text" };
import hubReadme from "../cloudflare/hub/README.md" with { type: "text" };
import manifestJson from "../cloudflare/hub/slack-app-manifest.json" with { type: "text" };

export const HUB_WORKFLOW_PATH = ".github/workflows/syok-hub-deploy.yml";
export const HUB_DIR = "cloudflare/hub";
/** The one wrangler version the deploy uses (pinned, so a new release cannot change a deploy by surprise). */
export const WRANGLER_VERSION = "4.20.0";
/** GitHub secret name -> Worker secret name. GitHub forbids secret names that start with GITHUB_, hence GITHUB_TOKEN_FOR_HUB. */
export const HUB_SECRETS: ReadonlyArray<{ github: string; worker: string; required: boolean }> = [
  { github: "SLACK_SIGNING_SECRET", worker: "SLACK_SIGNING_SECRET", required: true },
  { github: "GITHUB_TOKEN_FOR_HUB", worker: "GITHUB_TOKEN", required: true },
  { github: "ALLOWED_SLACK_USERS", worker: "ALLOWED_SLACK_USERS", required: true },
  { github: "ALLOWED_CHANNELS", worker: "ALLOWED_CHANNELS", required: false },
  { github: "SLACK_TEAM_ID", worker: "SLACK_TEAM_ID", required: false },
  { github: "SLACK_BOT_TOKEN", worker: "SLACK_BOT_TOKEN", required: false },
  { github: "HOOK_SECRET", worker: "HOOK_SECRET", required: false },
];
const KV_TITLE = "syok-hub-SEEN";

export function hubWorkflow(): string {
  const envLines = HUB_SECRETS.map((s) => `          S_${s.worker}: §{{ secrets.${s.github} }}`).join("\n");
  const putLines = HUB_SECRETS.map((s) => `          put ${s.worker} "\${S_${s.worker}:-}" ${s.required ? "required" : "optional"}`).join("\n");
  const reqLines = HUB_SECRETS.filter((s) => s.required).map((s) => `          [ -n "\${S_${s.worker}:-}" ] || { echo "::error::Missing GitHub secret ${s.github} (see cloudflare/hub/README.md); nothing was deployed"; missing=1; }`).join("\n");
  const yml = `name: Syok hub deploy
# Deploys the Syok hub (cloudflare/hub) to YOUR Cloudflare account, from YOUR GitHub Actions. Written by: syok hub init
# Needs two repository secrets: CLOUDFLARE_API_TOKEN (Workers Scripts: Edit, Workers KV Storage: Edit) and CLOUDFLARE_ACCOUNT_ID.
# Without them this workflow does nothing and says so. Worker secrets come from GitHub secrets and are never printed.
on:
  workflow_dispatch:
  push:
    branches: [main, master]
    paths:
      - "cloudflare/hub/**"
      - ".github/workflows/syok-hub-deploy.yml"
permissions:
  contents: read
concurrency:
  group: syok-hub-deploy
  cancel-in-progress: false
jobs:
  deploy:
    runs-on: ubuntu-latest
    timeout-minutes: 15
    env:
      CLOUDFLARE_API_TOKEN: §{{ secrets.CLOUDFLARE_API_TOKEN }}
      CLOUDFLARE_ACCOUNT_ID: §{{ secrets.CLOUDFLARE_ACCOUNT_ID }}
      WRANGLER_SEND_METRICS: "false"
    steps:
      - name: Check the two Cloudflare secrets exist
        id: gate
        run: |
          if [ -z "$CLOUDFLARE_API_TOKEN" ] || [ -z "$CLOUDFLARE_ACCOUNT_ID" ]; then
            echo "ready=false" >> "$GITHUB_OUTPUT"
            echo "::notice::Nothing deployed: add the repository secrets CLOUDFLARE_API_TOKEN and CLOUDFLARE_ACCOUNT_ID (Settings, Secrets and variables, Actions), then run this workflow again."
          else
            echo "ready=true" >> "$GITHUB_OUTPUT"
          fi
      - uses: actions/checkout@v4
        if: steps.gate.outputs.ready == 'true'
      - uses: actions/setup-node@v4
        if: steps.gate.outputs.ready == 'true'
        with:
          node-version: "20"
      - name: Create the KV store if missing, deploy, set the Worker secrets
        if: steps.gate.outputs.ready == 'true'
        env:
          HUB_REPOS: §{{ vars.SYOK_HUB_REPOS || github.repository }}
${envLines}
        run: |
          set -euo pipefail
          missing=0
${reqLines}
          [ "$missing" = 0 ] || exit 1
          cd ${HUB_DIR}
          API="https://api.cloudflare.com/client/v4/accounts/$CLOUDFLARE_ACCOUNT_ID/storage/kv/namespaces"
          cf() { curl -sS -K <(printf 'header = "Authorization: Bearer %s"\\n' "$CLOUDFLARE_API_TOKEN") "$@"; }
          find_id() { cf "$API?per_page=100" | node -e 'let s="";process.stdin.on("data",d=>s+=d).on("end",()=>{const j=JSON.parse(s);if(!j.success){console.error("Cloudflare refused the KV lookup");process.exit(1)}const f=j.result.find(x=>x.title==="${KV_TITLE}");console.log(f?f.id:"")})'; }
          KV_ID="$(find_id)"
          if [ -z "$KV_ID" ]; then
            cf -X POST -H "Content-Type: application/json" --data '{"title":"${KV_TITLE}"}' "$API" > /dev/null
            KV_ID="$(find_id)"
          fi
          [ -n "$KV_ID" ] || { echo "::error::Could not find or create the KV store ${KV_TITLE}"; exit 1; }
          cp wrangler.toml wrangler.deploy.toml
          printf '\\n[[kv_namespaces]]\\nbinding = "SEEN"\\nid = "%s"\\n' "$KV_ID" >> wrangler.deploy.toml
          W="npx --yes wrangler@${WRANGLER_VERSION}"
          $W deploy -c wrangler.deploy.toml --var "GITHUB_REPOS:$HUB_REPOS"
          put() { # name value required|optional : the value goes in through stdin, never on a command line or into the log
            if [ -z "$2" ]; then
              if [ "$3" = required ]; then echo "::error::Missing GitHub secret for $1 (see cloudflare/hub/README.md)"; missing=1; fi
              return 0
            fi
            printf %s "$2" | $W secret put "$1" -c wrangler.deploy.toml > /dev/null
            echo "Set Worker secret $1"
          }
${putLines}
          rm -f wrangler.deploy.toml
          [ "$missing" = 0 ] || exit 1
`;
  return yml.split("§{{").join("${{");
}

export interface HubInitResult { ok: boolean; written: string[]; skipped: string[]; message: string }
/** Writes the hub source, the deploy workflow and the Slack manifest into root. An existing file is kept unless force is set. */
export function hubInit(root: string, force = false): HubInitResult {
  const files: Array<[string, string]> = [
    [HUB_WORKFLOW_PATH, hubWorkflow()],
    [`${HUB_DIR}/src/core.ts`, coreTs], [`${HUB_DIR}/src/index.ts`, indexTs], [`${HUB_DIR}/wrangler.toml`, wranglerToml],
    [`${HUB_DIR}/README.md`, hubReadme], [`${HUB_DIR}/slack-app-manifest.json`, manifestJson], ["slack-app-manifest.json", manifestJson],
  ];
  const written: string[] = [], skipped: string[] = [];
  for (const [rel, text] of files) {
    const f = join(root, rel);
    if (existsSync(f) && !force) { skipped.push(rel); continue; }
    mkdirSync(dirname(f), { recursive: true }); writeFileSync(f, text); written.push(rel);
  }
  const lines = [written.length ? "Wrote:\n" + written.map((x) => "  " + x).join("\n") : "Nothing new to write.", ...(skipped.length ? ["Kept (already there; use --force to replace):\n" + skipped.map((x) => "  " + x).join("\n")] : []), "",
    "Next, in your repository on GitHub (Settings > Secrets and variables > Actions):",
    "  1. Add CLOUDFLARE_API_TOKEN (permissions: Workers Scripts Edit, Workers KV Storage Edit) and CLOUDFLARE_ACCOUNT_ID.",
    "  2. Add these secrets: " + HUB_SECRETS.filter((s) => s.required).map((s) => s.github).join(", ") + ". Optional: " + HUB_SECRETS.filter((s) => !s.required).map((s) => s.github).join(", ") + ".",
    "  3. Optional repository variable SYOK_HUB_REPOS: comma list of owner/name the hub may open issues in (default: this repository).",
    "  4. Commit and push, then run the workflow \"Syok hub deploy\" (Actions tab). It prints the Worker address on the deploy line.",
    "  5. Create the Slack app from slack-app-manifest.json (replace both YOUR-WORKER.workers.dev with that address).",
    "Also needed once: the @syok workflow (syok github-action --minutes 350) and its SYOK_BASE_URL and SYOK_API_KEY secrets. No secret is ever written to a file."];
  return { ok: true, written, skipped, message: lines.join("\n") };
}
