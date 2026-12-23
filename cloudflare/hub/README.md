# Syok hub

A very small Cloudflare Worker. You type `/syok fix the login bug` in Slack (or send one signed web request from any tool). The hub checks who you are and opens a GitHub issue that starts with `@syok fix the login bug`. The existing `@syok` GitHub workflow (`.github/workflows/syok.yml`, created by `syok github-action`) then does the work and opens a pull request.

The hub does no coding itself. It runs on Cloudflare's free plan: no containers, no Durable Objects, no npm packages.

## How it stays safe
- **Default deny.** Only Slack user IDs in `ALLOWED_SLACK_USERS` can start a job. If that setting is empty or missing, nobody can. Optional `ALLOWED_CHANNELS` and `SLACK_TEAM_ID` narrow it further.
- **Signature check.** Every request is checked against Slack's signing secret (HMAC-SHA256, constant-time compare, 5-minute window) before anything else happens. Bad or old requests get `401`.
- **Repository list.** Jobs can only go to the repositories in `GITHUB_REPOS`.
- **Small token.** Use a fine-grained GitHub token limited to those repositories with only "Issues: read and write". It cannot read code or change settings.
- **Who the job trusts.** The `@syok` workflow only acts on issues written by an owner, member or collaborator. So the token's owner must be a collaborator on each repository, or the job will skip the issue.
- Secrets are never logged, never sent to Slack, and `GET /` shows no settings.

## Setup (in order)
1. In your repository run `syok github-action`, commit the workflow, and add the `SYOK_BASE_URL` and `SYOK_API_KEY` secrets (see the main README).
2. Create a fine-grained GitHub token (GitHub > Settings > Developer settings > Fine-grained tokens): only your repositories, permission **Issues: Read and write**.
3. Edit `wrangler.toml`: set `GITHUB_REPOS` (first one is the default). Optional: create the dedupe store with `wrangler kv namespace create SEEN` and uncomment the binding.
4. From `cloudflare/hub`: `wrangler deploy`. Note the address it prints (`https://syok-hub.<you>.workers.dev`).
5. Create the Slack app: api.slack.com/apps > Create New App > From a manifest, paste `slack-app-manifest.json`, and replace both `YOUR-WORKER.workers.dev` with your address. Install it to your workspace.
6. Set the secrets, one at a time (`wrangler secret put NAME`): `SLACK_SIGNING_SECRET` (Slack app > Basic Information), `GITHUB_TOKEN`, `ALLOWED_SLACK_USERS` (your Slack member ID, found in your profile > "Copy member ID"). Optional: `ALLOWED_CHANNELS`, `SLACK_TEAM_ID`, `SLACK_BOT_TOKEN` (the `xoxb-` token, lets the hub reply in a thread), `HOOK_SECRET`.
7. In Slack, run `/syok` or mention the app: `@Syok Code acme/other-repo add tests`.

## Test it
- Open the Worker address in a browser: it should say "Syok hub is running".
- Run `/syok say hello in the README` in an allowed channel. You should see "Starting…", then an issue appears in GitHub and the workflow starts.
- Try with a user not on the list: you get "You are not allowed to use Syok here." and no issue.

## Any other tool: `POST /hook`
Set `HOOK_SECRET`. Send JSON `{"task": "...", "repo": "owner/name"}` (repo optional) with headers `x-syok-timestamp` (seconds since 1970) and `x-syok-signature: sha256=<hex>`, where the hex is HMAC-SHA256 of `<timestamp>.<raw body>` with the secret. Answer: `{"ok":true,"issue_url":"..."}`. Without `HOOK_SECRET` this route does not exist (`404`). The secret is the only gate here, so keep it private.

## Limits
- Slack must get an answer within 3 seconds, so the hub answers "Starting…" at once and creates the issue afterwards; if GitHub fails you get a short message in Slack (or, for a slash command without a bot token, on the command's reply link).
- Without the `SEEN` KV store a duplicate Slack delivery could open two issues (retries are already ignored). Without `SLACK_BOT_TOKEN` there are no thread replies for mentions.
- A task is cut at 4,000 characters. If the first word looks like `owner/name` it must be on the list.
- Slack links and formatting in the task are passed through as plain text.
- The hub only starts jobs. The answer comes back to the Slack thread from the job itself: add the bot token (`xoxb-...`) as a repository secret named `SLACK_BOT_TOKEN` (GitHub > Settings > Secrets and variables > Actions). Optional repository **variable** (not secret) `SLACK_CHANNELS` (comma list of channel IDs; Settings > Secrets and variables > Actions > Variables) limits where a job may answer; set it, so an issue written by an outsider cannot point the answer at another channel. Without that secret the job still works and answers on GitHub only.
