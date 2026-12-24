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

## Chat entrances: Discord, Telegram, Teams, GitLab
Each entrance is **off** (its address answers `404`) until you set its first secret. Each is **default deny**: with an empty allow-list nobody can start a job. Set secrets with `wrangler secret put NAME`, or, if you used `syok hub init`, add them as GitHub repository secrets with the same name (the deploy workflow copies them to the Worker).

| Chat | Address on your Worker | Secrets that turn it on | Who may use it |
|---|---|---|---|
| Discord | `POST /discord/interactions` | `DISCORD_PUBLIC_KEY` | `ALLOWED_DISCORD_USERS` (Discord user IDs) |
| Telegram | `POST /telegram/webhook` | `TELEGRAM_WEBHOOK_SECRET` | `ALLOWED_TELEGRAM_USERS` (numeric user IDs) |
| Teams | `POST /teams/webhook` | `TEAMS_SECURITY_TOKEN` | `ALLOWED_TEAMS_USERS` (Teams or Entra user IDs) |
| GitLab | `POST /gitlab` | `GITLAB_WEBHOOK_TOKEN` | `ALLOWED_GITLAB_USERS` (user ID **or** username) |

Every request is checked before any work: Discord by its Ed25519 signature, Telegram and GitLab by a secret header, Teams by its HMAC signature. The secret compare never stops at the first wrong character.

### The job answers in the same chat
The hub only starts the job. When the job ends, **the job itself** posts a short answer ("Finished" or "Not finished", a summary and the link) back to the chat that asked, and only to that chat. The hub writes where to answer into the issue as a hidden marker; the job reads it. Secrets live in GitHub (Settings > Secrets and variables > Actions) and are only read from the job's environment. They are never printed.

| Chat | Repository secret (job) | Optional repository variable | What to do |
|---|---|---|---|
| Discord | `DISCORD_BOT_TOKEN` | `DISCORD_CHANNELS` (comma list of channel IDs the job may answer in) | Discord developer portal > your app > Bot > Reset Token. Invite the bot to the channel with "Send Messages". |
| Telegram | `TELEGRAM_BOT_TOKEN` | `TELEGRAM_CHATS` (comma list of chat IDs) | The token @BotFather gave you. |
| Teams | `TEAMS_WEBHOOK_URL` | `TEAMS_CONVERSATION_ID` (**required**) | In the Teams channel: Workflows > "Post to a channel when a webhook request is received", copy the address. Set `TEAMS_CONVERSATION_ID` to that channel's conversation ID (the `conversation.id` Teams sends; it looks like `19:...@thread.v2`). A webhook address posts into one channel, so the job answers only when the asking conversation is this one. |

Without these secrets the job still works and answers on GitHub only.

### GitLab, step by step
1. Pick a long random secret. Add it to the hub as `GITLAB_WEBHOOK_TOKEN`.
2. Add `ALLOWED_GITLAB_USERS`: comma list of the GitLab user IDs or usernames who may use it (for example `alice,501`). Empty = nobody.
3. In GitLab: your project > Settings > Webhooks > Add new webhook.
   - URL: `https://<your worker address>/gitlab`
   - **Secret token: the same value as `GITLAB_WEBHOOK_TOKEN`** (this is the one thing you must set; GitLab sends it in the `X-Gitlab-Token` header).
   - Tick only **Comments**. Click Add webhook.
4. In any issue or merge request, write a comment that starts with `/syok` or `@syok`, for example `/syok fix the typo in README`. The hub opens a GitHub issue in the first repository of `GITHUB_REPOS` (or the one you name first, like `/syok owner/name fix it`) and the `@syok` workflow does the work.
Nothing is posted back to GitLab. Edited comments and GitLab's own system notes are ignored.

### Duplicates
Chats sometimes send the same message twice. With the `SEEN` KV store (the deploy workflow creates it), each message starts one job. Without it, Teams repeats are still ignored from memory, but that memory belongs to one running copy of the Worker and is lost on a restart; Discord, Telegram and GitLab repeats are not caught without `SEEN`.

## `syok hub init`: the quick way
`syok hub init` copies the hub and a deploy workflow into your repository. No server of ours is involved: the deploy runs in your own GitHub Actions with your own Cloudflare token.
1. In your repository folder run `syok hub init --with-action`. It writes `cloudflare/hub/**`, `.github/workflows/syok-hub-deploy.yml`, `slack-app-manifest.json` and, because of `--with-action`, also `.github/workflows/syok.yml` (the `@syok` workflow, the same file `syok github-action` writes). Without `--with-action` the `@syok` workflow is not written. Files that already exist are kept; add `--force` to replace them.
2. In GitHub: Settings > Secrets and variables > Actions > New repository secret. Add `CLOUDFLARE_API_TOKEN` (permissions Workers Scripts: Edit and Workers KV Storage: Edit) and `CLOUDFLARE_ACCOUNT_ID`.
3. Add `SLACK_SIGNING_SECRET`, `GITHUB_TOKEN_FOR_HUB` and `ALLOWED_SLACK_USERS` (required). Add any chat secrets from the tables above (all optional).
4. Add `SYOK_BASE_URL` and `SYOK_API_KEY` (from Syok, Work, API Keys) for the `@syok` job.
5. Commit and push. In the Actions tab, run "Syok hub deploy". The log shows your Worker address.
6. Open the Worker address in a browser: it says "Syok hub is running". Then connect the chat you want using the tables above.

## One money cap for a whole chain of jobs
If `action.maxCostUsd` is set in `.syok/settings.json` and a job runs out of time and continues itself (`action.autoContinue`), the cap counts the **whole chain**, not each job. Each follow-up carries the amount spent so far in its note (`[syok-spent:…]`), may spend only what is left, and no further follow-up starts once the total reaches the cap.
