// The web app page with an engine another host supplies (window.SYOK_CODE_ENGINE), and without one.
// A small stand-in for the browser: no network, no AI, no DOM library.
import { test, expect } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";

const rd = (f: string) => readFileSync(join(import.meta.dir, "..", "site", f), "utf8");
const APP = rd("app.js"), ADAPTER = rd("header-adapter.js");

class El {
  children: El[] = []; attrs: Record<string, string> = {}; on: Record<string, Function[]> = {}; names = new Set<string>();
  value = ""; checked = false; hidden = false; open = false; textContent = ""; className = ""; type = ""; id = ""; offsetWidth = 280; focused = 0; html = ""; tabIndex = 0; src = ""; async = true;
  onload?: () => void; onerror?: () => void;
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
  dispatchEvent(e: any) { this.fire(e.type, e); return true; }
  fire(t: string, e: any = {}) { for (const f of this.on[t] || []) f(e); }
  querySelector() { return new El(); }
  contains(x: El) { return x === this; }
  focus() { this.focused++; }
  showModal() { this.open = true; }
}

const wait = () => new Promise((r) => setTimeout(r, 5));
const GITHUB_ONLY = ["composer-input", "repo-select", "repo-use", "repo-input", "new-session", "refresh-session", "copy-link", "token-save", "token-forget"];

function page(opts: { engine?: string; store?: Record<string, string> } = {}) {
  const ids: Record<string, El> = {}, store: Record<string, string> = { "syok-code-gh-token": "t", ...(opts.store || {}) };
  const get = (id: string) => (ids[id] ||= new El());
  const head = new El(), send = new El(), tabs: El[] = [], calls: string[] = [], timers: { f: Function; ms: number; off: boolean }[] = [];
  const doc = Object.assign(new El(), { readyState: "complete", documentElement: new El(), head, body: new El(), getElementById: get, createElement: () => new El() }) as any;
  doc.querySelector = (q: string) => (q === ".send" ? send : new El());
  doc.querySelectorAll = (q: string) => (q.includes("role=tab") ? tabs : []);
  const win: any = new El();
  win.Event = class { constructor(public type: string) {} };
  win.history = { state: null, pushState() {}, replaceState() {} };
  win.matchMedia = () => ({ matches: false }); win.navigator = { standalone: true };
  if (opts.engine) win.SYOK_CODE_ENGINE = opts.engine;
  let announced = 0; win.addEventListener("syok-code-page", () => announced++);
  const localStorage = { getItem: (k: string) => store[k] ?? null, setItem: (k: string, v: string) => { store[k] = v; }, removeItem: (k: string) => { delete store[k]; } };
  const fetch = async (url: string) => { calls.push(url); return { status: 404, ok: false, headers: { get: () => null }, json: async () => null }; };
  const later = (f: Function, ms: number) => timers.push({ f, ms, off: false });
  const cancel = (n: number) => { if (timers[n - 1]) timers[n - 1].off = true; };
  new Function("module", "document", "window", "localStorage", "history", "location", "navigator", "fetch", "setInterval", "clearInterval", "setTimeout", "clearTimeout", APP)(undefined, doc, win, localStorage, win.history, { protocol: "http:", hostname: "x" }, {}, fetch, () => 1, () => {}, later, cancel);
  const tag = head.children[0] as El;
  const elapse = () => timers.forEach((t) => { if (!t.off) { t.off = true; t.f(); } });
  const attached = () => GITHUB_ONLY.filter((id) => Object.keys(get(id).on).length).concat(Object.keys(send.on).length ? [".send"] : [], win.on.popstate ? ["popstate"] : []);
  const addTab = (panel: string, selected = false) => { const b = new El(); b.setAttribute("aria-controls", panel); b.setAttribute("aria-selected", String(selected)); tabs.push(b); get(panel).hidden = !selected; return b; };
  const press = (b: El) => get("right-panel").fire("click", { target: { closest: (q: string) => (q === ".panel-tabs [role=tab]" ? b : null) } });
  return { win, get, doc, head, tag, calls, timers, elapse, attached, addTab, press, announced: () => announced };
}

// What a page that runs on GitHub looks like, whichever way it got there.
async function asToday(p: ReturnType<typeof page>) {
  await wait();
  expect(p.attached()).toEqual([...GITHUB_ONLY, ".send", "popstate"]);
  expect(p.calls.length).toBeGreaterThan(0);
  for (const u of p.calls) expect(u.startsWith("https://api.github.com/")).toBe(true);
  expect(p.announced()).toBe(1);
  expect(p.win.SyokCodePage.path().map((x: any) => x.t)).toEqual(["syok-code-cli", "Select a session"]);
}

// An engine that takes over; it keeps what the page handed it.
function engine(p: ReturnType<typeof page>, wanted = true) {
  const got: any[] = [];
  p.win.SyokCodeEngine = { wanted: () => wanted, start: (h: any) => got.push(h) };
  p.tag.onload!();
  return got;
}

test("no engine set: nothing extra is loaded and the page runs as before", async () => {
  const p = page();
  expect(p.head.children.length).toBe(0); expect(p.timers.length).toBe(0);
  await asToday(p);
});

test("an engine is asked for once, and until it answers the page does nothing on GitHub", async () => {
  const p = page({ engine: "/e.js" });
  await wait();
  expect(p.head.children.length).toBe(1);
  expect([p.tag.src, p.tag.async]).toEqual(["/e.js", false]);
  expect(p.timers.map((t) => t.ms)).toEqual([6000]);
  expect(p.calls).toEqual([]); expect(p.attached()).toEqual([]); expect(p.announced()).toBe(0);
  expect(p.get("transcript").html).toBe(""); expect(p.get("session-list").html).toBe("");
});

test("the engine takes over: GitHub is never called and none of its listeners are attached", async () => {
  const p = page({ engine: "/e.js" });
  const got = engine(p);
  p.elapse(); p.tag.onerror!(); p.tag.onload!(); await wait();
  expect(got.length).toBe(1);
  const h = got[0];
  expect(Object.keys(h).sort()).toEqual(["$", "announce", "chrome", "closeDrawer", "narrow", "openSettings", "page", "paneOpen", "setPane", "theme"]);
  expect(h.$("composer-input")).toBe(p.get("composer-input"));
  expect(h.page.theme()).toBe("dark"); expect(h.page.pane.open()).toBe(true);
  expect(h.narrow()).toBe(false); expect(h.paneOpen()).toBe(true);
  h.setPane(false); expect(p.doc.documentElement.names.has("pane-off")).toBe(true);
  for (const k of ["path", "busy", "search", "bridge"]) expect(h.page[k]).toBeUndefined();
  expect(p.announced()).toBe(0);
  h.announce(); h.announce();
  expect(p.announced()).toBe(1); expect(p.win.SyokCodePage).toBe(h.page);
  p.win.fire("popstate", { state: { sc: 1, repo: "a/b", n: 1 } });
  p.get("settings").open = false; h.openSettings(); await wait();
  expect(p.calls).toEqual([]); expect(p.attached()).toEqual([]);
});

test("not wanted, no engine in the file, a broken wanted(), a load error or a broken start: the page runs as before", async () => {
  const cases: ((p: ReturnType<typeof page>) => void)[] = [
    (p) => { expect(engine(p, false)).toEqual([]); },
    (p) => p.tag.onload!(),
    (p) => { p.win.SyokCodeEngine = { wanted: () => { throw new Error("x"); }, start() {} }; p.tag.onload!(); },
    (p) => p.tag.onerror!(),
    (p) => { p.win.SyokCodeEngine = { wanted: () => true, start: () => { throw new Error("x"); } }; p.tag.onload!(); },
  ];
  for (const run of cases) {
    const p = page({ engine: "/e.js" });
    run(p); p.elapse(); p.tag.onerror!();
    await asToday(p);
  }
});

test("after 6 seconds the page runs as before, and an engine that arrives late is ignored", async () => {
  const p = page({ engine: "/e.js" });
  p.elapse();
  const got = engine(p);
  expect(got).toEqual([]);
  await asToday(p);
});

test("Settings, the left pane, the right panel, its tabs and the account menu work both ways", async () => {
  for (const withEngine of [true, false]) {
    const p = page(withEngine ? { engine: "/e.js" } : {});
    if (withEngine) engine(p);
    await wait();
    p.get("account-menu").hidden = true;
    p.get("account-btn").fire("click"); expect(p.get("account-menu").hidden).toBe(false);
    p.get("open-settings").fire("click"); expect(p.get("settings").open).toBe(true); expect(p.get("account-menu").hidden).toBe(true);
    p.get("sidebar-toggle").fire("click"); expect(p.doc.documentElement.names.has("pane-off")).toBe(true);
    p.get("right-panel-toggle").fire("click"); expect(p.get("right-panel").names.has("open")).toBe(true);
    p.get("right-panel-close").fire("click"); expect(p.get("right-panel").names.has("open")).toBe(false);
    // tabs added after the page started are picked up
    const first = p.addTab("panel-spec", true), added = p.addTab("panel-new");
    p.press(added);
    expect([added.attrs["aria-selected"], added.tabIndex, p.get("panel-new").hidden]).toEqual(["true", 0, false]);
    expect([first.attrs["aria-selected"], first.tabIndex, p.get("panel-spec").hidden]).toEqual(["false", -1, true]);
    p.get("right-panel").fire("click", { target: { closest: () => null } });
    expect(added.attrs["aria-selected"]).toBe("true");
  }
});

test("with the shared header, the account menu is the header's, with an engine too", async () => {
  const p = page({ engine: "/e.js" });
  const h = engine(p)[0];
  const shown: any[] = [];
  h.page.handle = { bridge: async () => {}, account: () => ({ inn: true }), menu: (_: El, items: any[]) => shown.push(items), popup() {}, signOut() {}, refresh() {} };
  p.get("account-btn").fire("click"); await wait();
  expect(shown[0].map((x: any) => x.label || x)).toEqual(["Settings", "Get help", 0, "Log out of Syok"]);
  shown[0][0].run(); expect(p.get("settings").open).toBe(true);
  expect(p.calls).toEqual([]);
});

function adapter(hostname: string, win: any = new El()) {
  const root = new El(), head = new El();
  new Function("window", "location", "document", ADAPTER)(win, { hostname }, { documentElement: root, head, createElement: () => new El() });
  return { win, tag: head.children[0] as any };
}

test("the engine address is set on the same hosts as the shared header, and one already set is kept", () => {
  for (const h of ["syok-ai.com", "www.syok-ai.com", "syok-ai.pages.dev"]) expect(adapter(h).win.SYOK_CODE_ENGINE).toBe("/app/code-kiro.js");
  for (const h of ["localhost", "example.com", "notsyok-ai.com"]) expect(adapter(h).win.SYOK_CODE_ENGINE).toBeUndefined();
  const own: any = new El(); own.SYOK_HEADER_URL = "/h.js";
  expect(adapter("localhost", own).win.SYOK_CODE_ENGINE).toBeUndefined();
  const set: any = new El(); set.SYOK_CODE_ENGINE = "/other.js";
  expect(adapter("syok-ai.com", set).win.SYOK_CODE_ENGINE).toBe("/other.js");
});

test("the header is given the page's bridge when there is one", () => {
  const a = adapter("syok-ai.com");
  const seen: any[] = [], bridge = () => {};
  a.win.SyokHeader = { mount: (o: any) => { seen.push(o); return {}; } };
  a.win.SyokCodePage = { bridge };
  a.tag.onload();
  expect(seen[0].bridge).toBe(bridge);
});

test("while the page waits, its placeholder text is hidden; the refresh arrow has a whole drawing", async () => {
  const css = await Bun.file(new URL("../site/app.css", import.meta.url)).text();
  const html = await Bun.file(new URL("../site/app.html", import.meta.url)).text();
  expect(css).toContain("html.syh-wait .app-wrap>*>*{visibility:hidden}");
  expect(html).toContain("c1.66 0 3.14.69 4.22 1.78L13 11h7");
});

test("waiting for the shared header ends by itself, so the page is never left empty", async () => {
  const js = await Bun.file(new URL("../site/header-adapter.js", import.meta.url)).text();
  expect(js).toContain("setTimeout(fail, 7000)");
});
