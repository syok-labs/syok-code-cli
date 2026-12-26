// The web app and a job that pushed its branch but could not open the pull request. A small stand-in for the browser: no network, no AI, no DOM library.
import { test, expect } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";

const rd = (f: string) => readFileSync(join(import.meta.dir, "..", "site", f), "utf8");
const APP = rd("app.js"), JOBS = rd("app-jobs.js");
const A = (() => { const m: any = { exports: {} }; new Function("module", "window", JOBS)(m, {}); return m.exports; })();

const BRANCH = "syok/issue-7-first-task-ab12";
const BOT = { login: "github-actions[bot]", type: "Bot" };
const pushedText = (branch = BRANCH, lead = "") => `${lead}Changed the value.\n\nI pushed the changes to the branch \`${branch}\`, but could not open the pull request. Allow it under Settings, Actions, General, "Allow GitHub Actions to create and approve pull requests".\nOpen it yourself: https://github.com/me/app/compare/${branch}?expand=1\n\n_3 AI calls_\n<details><summary>Run log</summary>\n\n\`\`\`json\n{}\n\`\`\`\n</details>\n\n\`\`\`\nnot permitted (createPullRequest)\n\`\`\`\n\n<!-- syok-code -->`;
const note = (body: string, user: any = BOT) => ({ body, user, created_at: "2026-12-01T00:00:00Z", issue_url: "https://api.github.com/repos/me/app/issues/7" });

test("app-jobs.js makes no network call of its own, and the page loads it before app.js", () => {
  expect(JOBS).not.toMatch(/\bfetch\s*\(|XMLHttpRequest|sendBeacon|WebSocket|EventSource|importScripts|console\.|Authorization/);
  expect(JOBS).not.toMatch(/https?:\/\/(?!github\.com)/);
  const h = rd("app.html");
  expect(h.indexOf('src="/syok-code/app-jobs.js"')).toBeGreaterThan(0);
  expect(h.indexOf('src="/syok-code/app-jobs.js"')).toBeLessThan(h.indexOf('src="/syok-code/app.js"'));
});

test("jobResult reads each kind of job comment", () => {
  expect(A.jobResult(pushedText())).toEqual({ state: "pushed", branch: BRANCH, pr: null });
  expect(A.jobResult("Done.\n\nI opened a pull request with the changes: https://github.com/me/app/pull/41\n\n<!-- syok-code -->")).toMatchObject({ state: "pr", branch: "", pr: { repo: "me/app", number: 41 } });
  expect(A.jobResult("x\n\nI committed the changes to this pull request's branch.").state).toBe("pr");
  expect(A.jobResult(pushedText(BRANCH, "**Not finished**: the AI stopped before finishing (stuck). Review carefully; more work is needed.\n\n"))).toMatchObject({ state: "unfinished", branch: BRANCH });
  expect(A.jobResult("Stopped: the time limit for this job is near.").state).toBe("unfinished");
  expect(A.jobResult(pushedText(BRANCH, "**Project check failing**: `npm test` still fails.\n\n"))).toMatchObject({ state: "tests", branch: BRANCH });
  expect(A.jobResult("I could not finish this request: This Syok key reached its daily limit (it resets at midnight UTC).").state).toBe("limit");
  expect(A.jobResult("I could not finish this request: HTTP 500").state).toBe("error");
  expect(A.jobResult("It is in src/a.js.").state).toBe("answered");
  expect(A.jobResult(pushedText("a/../b")).branch).toBe("");
  expect(A.jobResult(pushedText('x"><img>')).branch).toBe("");
});

test("issueBadge", () => {
  const b = (run: string, state: string | null, issue = "open") => A.issueBadge(run, state && { state }, issue).text;
  expect(b("running", "pushed")).toBe("Running"); expect(b("queued", null)).toBe("Queued");
  expect(b("failed", "pushed")).toBe("Ready for review"); expect(b("success", "pr")).toBe("Succeeded");
  expect(b("failed", "unfinished")).toBe("Not finished"); expect(b("success", "tests")).toBe("Tests failing"); expect(b("failed", "limit")).toBe("Daily limit");
  expect(b("", "error")).toBe("Failed"); expect(b("failed", null)).toBe("Failed"); expect(b("", null)).toBe("Open"); expect(b("skipped", null, "closed")).toBe("Done"); expect(b("success", "answered")).toBe("Succeeded");
});

class El {
  children: El[] = []; attrs: Record<string, string> = {}; on: Record<string, Function[]> = {}; found: Record<string, El> = {};
  value = ""; checked = false; hidden = false; open = false; disabled = false; className = ""; type = ""; id = ""; href = ""; text = ""; html = "";
  constructor(public tag = "div") {}
  classList = { add() {}, remove() {}, contains: () => false, toggle: () => false };
  get options() { return this.children; }
  set textContent(v: string) { this.text = v; this.children = []; }
  get textContent() { return this.text; }
  set innerHTML(v: string) { this.html = v; this.children = []; }
  get innerHTML() { return this.html; }
  appendChild(c: El) { this.children.push(c); return c; }
  setAttribute(k: string, v: string) { this.attrs[k] = v; }
  getAttribute(k: string) { return k in this.attrs ? this.attrs[k] : null; }
  removeAttribute(k: string) { delete this.attrs[k]; }
  addEventListener(t: string, f: Function) { (this.on[t] ||= []).push(f); }
  fire(t: string, e: any = {}) { for (const f of this.on[t] || []) f(e); }
  querySelector(s: string) { if (!this.found[s]) this.appendChild((this.found[s] = new El())); return this.found[s]; }
  contains() { return false; }
  focus() {}
  showModal() { this.open = true; }
  all(): El[] { return [this, ...this.children.flatMap((c) => c.all())]; }
}

const ISSUE = { number: 7, title: "First task", state: "open", updated_at: "2026-12-01T00:00:00Z", created_at: "2026-12-01T00:00:00Z", body: "@syok do it", user: { login: "owner" }, html_url: "https://github.com/me/app/issues/7" };
const wait = () => new Promise((r) => setTimeout(r, 10));
const MINE = JSON.stringify(["me/app#7"]);

async function page(o: { token?: boolean; mine?: boolean; comments?: any[]; existing?: any[]; post?: number; feed?: number } = {}) {
  const ids: Record<string, El> = {}, comments = o.comments ?? [note(pushedText())];
  const store: Record<string, string> = { "syok-code-repo": "me/app", ...(o.token === false ? {} : { "syok-code-gh-token": "t" }), ...(o.mine ? { "syok-code-mine": MINE } : {}) };
  const get = (id: string) => (ids[id] ||= new El());
  const doc: any = Object.assign(new El(), { readyState: "complete", documentElement: new El(), body: new El(), getElementById: get, createElement: (t: string) => new El(t), querySelectorAll: () => [] });
  const win: any = new El(); win.matchMedia = () => ({ matches: false }); win.navigator = { standalone: true };
  const localStorage = { getItem: (k: string) => store[k] ?? null, setItem: (k: string, v: string) => { store[k] = v; }, removeItem: (k: string) => { delete store[k]; } };
  const calls: Array<{ method: string; path: string; body?: any }> = [];
  const made: any[] = [...(o.existing || [])];
  const fetch = async (url: string, init: any = {}) => {
    const path = url.replace("https://api.github.com", ""), method = init.method || "GET";
    calls.push({ method, path, body: init.body && JSON.parse(init.body) });
    let status = 200, d: any = [];
    if (/\/issues\/comments\?/.test(path)) { status = o.feed || 200; d = [...comments].reverse(); }
    else if (/\/issues\?/.test(path)) d = [ISSUE];
    else if (/\/issues\/7\/comments/.test(path)) d = comments;
    else if (/\/runs/.test(path)) d = { workflow_runs: [{ event: "issues", display_title: ISSUE.title, status: "completed", conclusion: "failure" }] };
    else if (/\/pulls\?/.test(path)) d = made;
    else if (/\/pulls$/.test(path)) { status = o.post || 201; d = { number: 55, head: { ref: init.body && JSON.parse(init.body).head, repo: { full_name: "me/app" } } }; if (status === 201) made.push(d); }
    else if (path === "/repos/me/app") d = { default_branch: "trunk" };
    else if (path === "/repos/me/app/issues" && method === "POST") d = ISSUE;
    else if (/\/contents\/\.github/.test(path)) d = {};
    else status = 404;
    return { status, ok: status < 300, headers: { get: () => null }, json: async () => d };
  };
  new Function("document", "window", "localStorage", JOBS)(doc, win, localStorage); // the page loads it first
  new Function("module", "document", "window", "localStorage", "history", "location", "navigator", "fetch", "setInterval", "clearInterval", APP)(undefined, doc, win, localStorage, undefined, { protocol: "http:", hostname: "x" }, {}, fetch, () => 1, () => {});
  await wait();
  const open = async () => { get("session-list").children[0].fire("click"); await wait(); };
  const els = () => get("transcript").all();
  const texts = () => els().map((e) => e.textContent).join("\n");
  const button = () => els().find((e) => e.textContent === "Create pull request");
  const posts = () => calls.filter((c) => c.method === "POST" && /\/pulls$/.test(c.path));
  const badge = () => get("session-list").children[0].innerHTML;
  return { get, store, calls, open, els, texts, button, posts, badge };
}

test("the list says Ready for review, with one comments call for the whole repository", async () => {
  const p = await page();
  expect(p.badge()).toContain('<span class="session-status success">Ready for review</span>');
  expect(p.calls.filter((c) => c.path === "/repos/me/app/issues/comments?per_page=100&sort=created&direction=desc")).toHaveLength(1);
});

test("when the comments call fails the list is as before", async () => {
  expect((await page({ feed: 500 })).badge()).toContain(">Failed</span>");
});

test("a task started here gets its pull request opened by itself, once", async () => {
  const p = await page({ mine: true });
  await p.open(); await p.open();
  expect(p.posts()).toHaveLength(1);
  expect(p.posts()[0].body).toEqual({ title: "First task", head: BRANCH, base: "trunk", body: "Changed the value.\n\nCloses #7.", draft: false });
  expect(p.calls.some((c) => c.path === "/repos/me/app/pulls?state=all&head=" + encodeURIComponent("me:" + BRANCH))).toBe(true);
  expect(p.texts()).toContain("Pull request #55 opened.");
  expect(p.els().some((e) => e.textContent === "Open in editor" && e.href === "ide?repo=me/app&pr=55")).toBe(true);
  expect(p.els().some((e) => e.textContent === "Open pull request" && e.href === "https://github.com/me/app/pull/55")).toBe(true);
});

test("sending a task records it as started here", async () => {
  const p = await page({ comments: [] });
  p.get("composer-input").value = "do it";
  p.get("composer-input").fire("keydown", { key: "Enter", preventDefault() {} }); await wait();
  expect(JSON.parse(p.store["syok-code-mine"])).toEqual(["me/app#7"]);
});

test("someone else's task only gets the button; pressing it opens the pull request", async () => {
  const p = await page();
  await p.open();
  expect(p.posts()).toHaveLength(0);
  p.button()!.fire("click"); await wait();
  expect(p.posts()).toHaveLength(1);
  expect(p.texts()).toContain("Pull request #55 opened.");
});

test("unfinished work or failing tests: never by itself, and a draft when asked", async () => {
  for (const lead of ["**Not finished**: the AI stopped.\n\n", "**Project check failing**: `npm test` still fails.\n\n"]) {
    const p = await page({ mine: true, comments: [note(pushedText(BRANCH, lead))] });
    await p.open();
    expect(p.posts()).toHaveLength(0);
    p.button()!.fire("click"); await wait();
    expect(p.posts()[0].body.draft).toBe(true);
  }
});

test("an existing pull request is used instead of a second one", async () => {
  const p = await page({ mine: true, existing: [{ number: 12, head: { ref: BRANCH, repo: { full_name: "me/app" } } }] });
  await p.open();
  expect(p.posts()).toHaveLength(0);
  expect(p.texts()).toContain("Pull request #12 opened.");
});

test("a token without the permission: plain words and the compare link, no retry by itself", async () => {
  const p = await page({ mine: true, post: 403 });
  await p.open(); await p.open();
  expect(p.posts()).toHaveLength(1);
  expect(p.texts()).toContain('"Pull requests: Read and write"');
  expect(p.els().some((e) => e.href === "https://github.com/me/app/compare/" + BRANCH + "?expand=1")).toBe(true);
  expect(p.button()!.disabled).toBe(false);
});

test("without a token: a link to the compare page", async () => {
  const p = await page({ token: false, mine: true });
  await p.open();
  const a = p.els().find((e) => e.textContent === "Open pull request on GitHub")!;
  expect(a.href).toBe("https://github.com/me/app/compare/" + BRANCH + "?expand=1");
  expect(p.button()).toBeUndefined(); expect(p.posts()).toHaveLength(0);
});

test("the compare address is encoded part by part and the summary is cut at 3000 characters", async () => {
  const long = note(pushedText("syok/issue-7-a_b").replace("Changed the value.", "y".repeat(4000)));
  expect((await page({ token: false, comments: [long] }).then(async (p) => (await p.open(), p))).els().some((e) => e.href === "https://github.com/me/app/compare/syok/issue-7-a_b?expand=1")).toBe(true);
  const p = await page({ mine: true, comments: [long] });
  await p.open();
  expect(p.posts()[0].body.body).toBe("y".repeat(3000) + "\n\nCloses #7.");
});

test("only the last pushed comment gets the button", async () => {
  const p = await page({ comments: [note(pushedText("syok/issue-7-old-1111")), note(pushedText())] });
  await p.open();
  expect(p.els().filter((e) => e.textContent === "Create pull request")).toHaveLength(1);
  p.button()!.fire("click"); await wait();
  expect(p.posts()[0].body.head).toBe(BRANCH);
});

test("a comment by anyone else with a made-up branch: no button, no request", async () => {
  for (const user of [{ login: "stranger", type: "User" }, { login: "github-actions[bot]", type: "User" }, { login: "other[bot]", type: "Bot" }]) {
    const p = await page({ mine: true, comments: [note(pushedText("syok/issue-7-evil"), user)] });
    await p.open();
    expect(p.button()).toBeUndefined();
    expect(p.calls.some((c) => c.path.includes("/pulls"))).toBe(false);
    expect(p.badge()).toContain(">Failed</span>");
  }
});

test("the task list asks for 100 entries (pull requests share it), and long code lines do not push the conversation sideways", () => {
  expect(readFileSync(join(import.meta.dir, "../site/app.js"), "utf8")).toContain('"/issues?state=all&per_page=100"');
  expect(readFileSync(join(import.meta.dir, "../site/app.css"), "utf8")).toContain(".tool-content{flex:1;min-width:0}");
});
