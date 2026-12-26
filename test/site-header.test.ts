// Syok Code's page with the header every Syok tool shares, and on a self-hosted copy without it.
// A small stand-in for the browser: no network, no AI, no DOM library.
import { test, expect } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";

const rd = (f: string) => readFileSync(join(import.meta.dir, "..", "site", f), "utf8");
const APP = rd("app.js"), ADAPTER = rd("header-adapter.js"), HTML = rd("app.html"), CSS = rd("app.css"), SW = rd("sw.js");

class El {
  children: El[] = []; attrs: Record<string, string> = {}; on: Record<string, Function[]> = {}; names = new Set<string>();
  value = ""; checked = false; hidden = false; open = false; textContent = ""; className = ""; type = ""; id = ""; offsetWidth = 280; focused = 0; html = "";
  classList = {
    add: (c: string) => { this.names.add(c); }, remove: (c: string) => { this.names.delete(c); }, contains: (c: string) => this.names.has(c),
    toggle: (c: string, on?: boolean) => { const v = on === undefined ? !this.names.has(c) : on; if (v) this.names.add(c); else this.names.delete(c); return v; },
  };
  get options() { return this.children; }
  set innerHTML(v: string) { this.html = v; this.children = []; }
  get innerHTML() { return this.html; }
  appendChild(c: El) { this.children.push(c); return c; }
  setAttribute(k: string, v: string) { this.attrs[k] = v; }
  getAttribute(k: string) { return k in this.attrs ? this.attrs[k] : null; }
  removeAttribute(k: string) { delete this.attrs[k]; }
  addEventListener(t: string, f: Function) { (this.on[t] ||= []).push(f); }
  fire(t: string, e: any = {}) { for (const f of this.on[t] || []) f(e); }
  querySelector() { return new El(); }
  contains(x: El) { return x === this; }
  focus() { this.focused++; }
  showModal() { this.open = true; }
}

const ISSUES = [{ number: 7, title: "First task", state: "open", updated_at: "2026-12-01T00:00:00Z" }, { number: 8, title: "Second task", state: "open", updated_at: "2026-12-01T00:00:00Z" }];
const wait = () => new Promise((r) => setTimeout(r, 5));

async function page(opts: { narrow?: boolean; store?: Record<string, string> } = {}) {
  const ids: Record<string, El> = {}, store: Record<string, string> = { ...(opts.store || {}) };
  const get = (id: string) => (ids[id] ||= new El());
  const doc = Object.assign(new El(), { readyState: "complete", documentElement: new El(), body: new El(), getElementById: get, createElement: () => new El(), querySelectorAll: () => [] as El[] });
  doc.querySelector = () => new El();
  const past: any[] = [null]; let at = 0;
  const history = {
    get state() { return past[at]; },
    pushState(s: any, _: string, url?: string) { expect(url).toBeUndefined(); past.splice(++at, past.length, s); },
    replaceState(s: any, _: string, url?: string) { expect(url).toBeUndefined(); past[at] = s; },
  };
  const win: any = new El();
  win.history = history; win.matchMedia = (q: string) => ({ matches: q.includes("max-width") ? !!opts.narrow : false }); win.navigator = { standalone: true };
  const localStorage = { getItem: (k: string) => store[k] ?? null, setItem: (k: string, v: string) => { store[k] = v; }, removeItem: (k: string) => { delete store[k]; } };
  const fetch = async (url: string) => {
    const d = /\/issues\?/.test(url) ? ISSUES : /comments/.test(url) ? [] : /runs/.test(url) ? { workflow_runs: [] } : null;
    return { status: d ? 200 : 404, ok: !!d, headers: { get: () => null }, json: async () => d };
  };
  new Function("module", "document", "window", "localStorage", "history", "location", "navigator", "fetch", "setInterval", "clearInterval", APP)(undefined, doc, win, localStorage, history, { protocol: "http:", hostname: "x" }, {}, fetch, () => 1, () => {});
  await wait();
  const P = win.SyokCodePage;
  const go = async (n: number) => { at += n; win.fire("popstate", { state: past[at] }); await wait(); };
  return { P, get, doc, store, past, go, where: () => P.path().map((x: any) => x.t).join(" / ") };
}

test("path and history: each session is a step, Back and Forward return to it, the address never changes", async () => {
  const p = await page();
  expect(p.where()).toBe("syok-code-cli / Select a session");
  p.get("session-list").children[0].fire("click"); await wait();
  p.get("session-list").children[1].fire("click"); await wait();
  expect(p.where()).toBe("syok-code-cli / Second task");
  await p.go(-1); expect(p.where()).toBe("syok-code-cli / First task");
  await p.go(-1); expect(p.where()).toBe("syok-code-cli / Select a session");
  await p.go(1); expect(p.where()).toBe("syok-code-cli / First task");
  p.get("new-session").fire("click");
  expect(p.where()).toBe("syok-code-cli / Select a session");
  expect(p.get("composer-input").focused).toBe(1);
  p.get("repo-input").value = "a/other"; p.get("repo-use").fire("click"); await wait();
  expect(p.where()).toBe("other / Select a session");
  await p.go(-1); expect(p.where()).toBe("syok-code-cli / Select a session");
  p.P.path()[0].run(); expect(p.get("repo-select").focused).toBe(1);
});

test("left pane: hidden completely and back on a wide screen, and remembered", async () => {
  const p = await page();
  expect(p.P.pane.open()).toBe(true); expect(p.P.pane.width()).toBe(280);
  p.P.pane.toggle();
  expect(p.P.pane.open()).toBe(false); expect(p.doc.documentElement.names.has("pane-off")).toBe(true); expect(p.store["syok-code-pane"]).toBe("0");
  const again = await page({ store: p.store });
  expect(again.P.pane.open()).toBe(false);
  again.P.pane.toggle();
  expect(again.P.pane.open()).toBe(true); expect(again.store["syok-code-pane"]).toBe("1");
  expect(CSS).toMatch(/html\.pane-off \.app-sidebar\{display:none\}/);
  expect(CSS).toMatch(/html\.pane-off \.app-wrap\{grid-template-columns:minmax\(0,1fr\)\}/);
});

test("left pane on a phone: a drawer that a tap outside closes", async () => {
  const p = await page({ narrow: true });
  expect(p.P.pane.open()).toBe(false);
  p.P.pane.toggle(); expect(p.P.pane.open()).toBe(true); expect(p.get("pane-scrim").hidden).toBe(false);
  p.get("pane-scrim").fire("click");
  expect(p.P.pane.open()).toBe(false); expect(p.get("pane-scrim").hidden).toBe(true);
  expect(p.store["syok-code-pane"]).toBeUndefined();
});

test("search, unsent text, and Settings with the appearance choice", async () => {
  const p = await page();
  const names = () => p.P.search().map((x: any) => x.t);
  for (const n of ["New session", "Settings", "First task", "Second task"]) expect(names()).toContain(n);
  expect(p.P.search().some((x: any) => x.s === "Repository")).toBe(true);
  expect(p.P.busy()).toBe(false); p.get("composer-input").value = "  half typed"; expect(p.P.busy()).toBe(true);
  p.P.search().find((x: any) => x.t === "Settings").run(); expect(p.get("settings").open).toBe(true);
  expect(p.P.theme()).toBe("dark");
});

test("without the shared header the account row opens a menu that holds Settings only", async () => {
  const p = await page();
  p.get("account-menu").hidden = true;
  p.get("account-btn").fire("click"); expect(p.get("account-menu").hidden).toBe(false);
  p.get("open-settings").fire("click"); expect(p.get("account-menu").hidden).toBe(true); expect(p.get("settings").open).toBe(true);
  const menu = HTML.slice(HTML.indexOf('id="account-menu"'), HTML.indexOf("</div>", HTML.indexOf('id="account-menu"')));
  expect((menu.match(/<button/g) || []).length).toBe(1);
  expect(menu).toContain(">Settings</button>");
});

function adapter(hostname: string, url?: string) {
  const root = new El(), head = new El(), win: any = new El();
  if (url) win.SYOK_HEADER_URL = url;
  new Function("window", "location", "document", ADAPTER)(win, { hostname }, { documentElement: root, head, createElement: () => new El() });
  return { root, win, tag: head.children[0] as any };
}

test("the shared header is asked for on Syok's site only", () => {
  for (const h of ["syok-ai.com", "www.syok-ai.com", "syok-ai.pages.dev"]) {
    const a = adapter(h);
    expect(a.tag.src).toBe("/syok-header.js"); expect(a.root.names.has("syh-wait")).toBe(true);
  }
  for (const h of ["localhost", "example.com", "notsyok-ai.com", "syok-ai.com.example.org"]) {
    const a = adapter(h);
    expect(a.tag).toBeUndefined(); expect(a.root.names.has("syh-wait")).toBe(false);
  }
});

test("header mounts once, with Code's own name, pane, path and links; the old bar returns if it cannot load", () => {
  const a = adapter("localhost", "/h.js");
  const seen: any[] = [], handle = {};
  a.win.SyokHeader = { mount: (o: any) => { seen.push(o); return handle; } };
  a.tag.onload(); expect(seen.length).toBe(0); // the page is not ready yet
  const pg: any = { theme: () => "dark", path: () => [], pane: {}, busy: () => false, search: () => [] };
  a.win.SyokCodePage = pg; a.win.fire("syok-code-page"); a.win.fire("syok-code-page");
  expect(seen.length).toBe(1);
  const o = seen[0];
  expect([o.tool, o.name]).toEqual(["code", "Code"]);
  expect(o.bridge).toBeUndefined();
  for (const k of ["theme", "path", "pane", "busy", "search"]) expect(o[k]).toBe(pg[k]);
  expect(o.help.map((l: any) => l.href)).toEqual(["/syok-code/docs/surfaces/web-app", "/syok-code/", "https://github.com/syok-labs/syok-code-cli", "/terms-of-service", "/privacy-policy", "/acceptable-use"]);
  expect(pg.handle).toBe(handle); expect(a.root.names.has("syh-wait")).toBe(false);
  const b = adapter("syok-ai.com"); b.tag.onerror(); expect(b.root.names.has("syh-wait")).toBe(false);
});

test("no settings or dark mode button in a bar; Settings holds the token steps, appearance and install", () => {
  const nav = HTML.slice(HTML.indexOf('<header class="nav">'), HTML.indexOf("</header>"));
  expect(nav).not.toMatch(/open-settings|id="theme"|install/);
  const dlg = HTML.slice(HTML.indexOf('<dialog id="settings"'), HTML.indexOf("</dialog>"));
  for (const s of ['class="dlg-x"', "personal-access-tokens", "Only select repositories", "Pull requests read and write", 'id="token-save"', "Appearance", 'id="install-slot"']) expect(dlg).toContain(s);
  expect(CSS).toContain("html.syh-wait header.nav,html.syh-on header.nav");
});

test("sw.js leaves the shared header and the account bridge to the network", () => {
  const on: Record<string, Function> = {};
  const self = { addEventListener: (t: string, f: Function) => { on[t] = f; }, location: { origin: "https://syok-ai.com" } };
  const caches = { open: async () => ({ put: async () => {} }), match: async () => undefined };
  new Function("self", "caches", "fetch", "URL", SW)(self, caches, async () => ({ ok: false, clone: () => ({}) }), URL);
  const taken = (path: string) => { let t = false; on.fetch({ request: { method: "GET", mode: "no-cors", url: "https://syok-ai.com" + path }, respondWith: () => { t = true; } }); return t; };
  for (const p of ["/syok-header.js", "/syok-remake/bridge.js", "/app/scope.js?v=3"]) expect(taken(p)).toBe(false);
  for (const p of ["/syok-code/app.js", "/syok-code/header-adapter.js"]) expect(taken(p)).toBe(true);
});
