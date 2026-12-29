// The browser editor's own GitHub token box (site/ide.*): a fake page, no network, no AI.
import { test, expect } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";

const DIR = join(import.meta.dir, "..", "site");
const rd = (f: string) => readFileSync(join(DIR, f), "utf8");
const ide = require(join(DIR, "ide.js"));
const KEY = "syok-code-gh-token", GOOD = "github_pat_" + "Ab1_".repeat(8);
const tick = () => new Promise((r) => setTimeout(r, 0));

// Elements start with the hidden state that ide.html gives them.
function page(opts: { saved?: string; search?: string; status?: (auth: string) => number } = {}) {
  const html = rd("ide.html"), els = new Map<string, any>(), store = new Map<string, string>(), calls: any[] = [], logs: any[] = [];
  if (opts.saved) store.set(KEY, opts.saved);
  const el = (id = ""): any => {
    const on: any = {}, attrs: any = {};
    const e: any = {
      value: "", textContent: "", innerHTML: "", className: "", checked: false, disabled: false, readOnly: false,
      hidden: new RegExp(`id="${id}"[^>]*\\shidden[\\s>/]`).test(html), dataset: {}, style: {}, children: [],
      classList: { add() {}, toggle() {} }, focus() {}, select() {}, click() {}, scrollIntoView() {},
      setAttribute(k: string, v: any) { attrs[k] = String(v); }, getAttribute: (k: string) => attrs[k] ?? null, removeAttribute() {},
      appendChild(c: any) { e.children.push(c); return c; },
      addEventListener(t: string, f: any) { on[t] = f; },
      fire(t: string, ev: any = {}) { on[t]?.({ preventDefault() {}, ...ev }); },
    };
    Object.defineProperty(e, "firstChild", { get: () => e.children[0] || (e.children[0] = el()) });
    return e;
  };
  const $ = (id: string) => els.get(id) || els.set(id, el(id)).get(id);
  const file = { type: "file", size: 2, sha: "f1", content: btoa("hi") };
  const fetch = (url: string, o: any) => {
    calls.push({ url, o });
    const status = opts.status?.(o.headers.Authorization || "") ?? 200;
    const data = /\/contents\//.test(url) ? file : /\/git\/trees\//.test(url) ? { tree: [{ path: "a.txt", type: "blob" }] } : { default_branch: "main" };
    return Promise.resolve({ ok: status === 200, status, headers: { get: () => null }, text: () => Promise.resolve(JSON.stringify(data)) });
  };
  const g = globalThis as any, names = ["document", "window", "localStorage", "location", "history", "fetch", "console"];
  const old = names.map((n) => Object.getOwnPropertyDescriptor(g, n));
  const log = (...a: any[]) => logs.push(a);
  const set: any = {
    document: { documentElement: el(), getElementById: $, createElement: () => el(), createDocumentFragment: () => el(), addEventListener() {} },
    window: { addEventListener() {} },
    localStorage: { getItem: (k: string) => store.get(k) ?? null, setItem: (k: string, v: string) => store.set(k, v), removeItem: (k: string) => store.delete(k) },
    location: { search: opts.search ?? "?repo=a/b&path=a.txt" }, history: { replaceState: (_s: any, _t: string, u: string) => logs.push([u]) },
    fetch, console: { log, error: log, warn: log, info: log, debug: log },
  };
  // The page reads these globals while it runs, so they stay until done() puts the real ones back.
  for (const n of names) Object.defineProperty(g, n, { value: set[n], configurable: true, writable: true });
  const done = () => names.forEach((n, i) => (old[i] ? Object.defineProperty(g, n, old[i]!) : delete g[n]));
  ide.initIde();
  const settle = async () => { for (let i = 0; i < 20; i++) await tick(); };
  const save = async (v: string) => { $("tok-btn").fire("click"); $("tok-in").value = v; $("tok-form").fire("submit"); await settle(); };
  // everything the page showed, logged or put in an address
  const shown = () => JSON.stringify([...els.values()].map((e) => [e.textContent, e.innerHTML, e.value, e.children.map((c: any) => c.textContent)])) + JSON.stringify(logs) + calls.map((c) => c.url).join(" ");
  return { $, store, calls, save, settle, shown, done };
}
const run = async (opts: Parameters<typeof page>[0], body: (p: ReturnType<typeof page>) => Promise<void>) => {
  const p = page(opts);
  try {
    await p.settle();
    await body(p);
    for (const c of p.calls) expect(c.url).toStartWith("https://api.github.com/");
  } finally { p.done(); }
};

test("token shape", () => {
  for (const ok of [GOOD, "ghp_" + "a".repeat(36), "0123456789abcdef".repeat(2) + "01234567"]) expect(ide.isTokenShape(ok), ok).toBe(true);
  for (const bad of ["", "abc", "ghp_ " + "a".repeat(30), "https://github.com/settings/tokens", "Bearer " + GOOD, "a".repeat(300)]) expect(ide.isTokenShape(bad), bad).toBe(false);
});

test("saving keeps the open text, allows editing, and never shows the token", async () => {
  await run({}, async (p) => {
    expect(p.$("ta").value).toBe("hi");
    expect(p.$("ta").readOnly).toBe(true);
    expect(p.$("tok-btn").textContent).toBe("Add a GitHub token");
    const before = p.calls.length;
    p.$("ta").value = "my edit";
    await p.save("  " + GOOD + " ");
    expect(p.store.get(KEY)).toBe(GOOD);
    expect(p.$("ta").value).toBe("my edit");
    expect(p.$("ta").readOnly).toBe(false);
    expect(p.$("btn-commit").disabled).toBe(false);
    expect(p.$("file-name").textContent).toBe("a.txt");
    expect(p.$("tok-form").hidden).toBe(true);
    expect(p.$("tok-in").value).toBe("");
    expect(p.$("tok-btn").textContent).toBe("Change token");
    expect(p.$("status").textContent).toBe("Token saved in this browser.");
    expect(p.calls.length).toBe(before);
    expect(p.shown()).not.toContain(GOOD);
  });
});

test("wrong shape is refused and nothing is saved", async () => {
  await run({}, async (p) => {
    await p.save("not a token");
    expect(p.$("tok-out").textContent).toContain("does not look like a GitHub token");
    expect(p.$("tok-form").hidden).toBe(false);
    await p.save("");
    expect(p.$("tok-out").textContent).toBe("Paste a token first.");
    expect(p.store.has(KEY)).toBe(false);
    expect(p.$("ta").readOnly).toBe(true);
  });
});

test("forgetting removes it and keeps unsaved text, read only", async () => {
  await run({ saved: GOOD }, async (p) => {
    expect(p.$("ta").readOnly).toBe(false);
    p.$("ta").value = "unsaved";
    p.$("tok-btn").fire("click");
    expect(p.$("tok-forget").hidden).toBe(false);
    p.$("tok-forget").fire("click");
    expect(p.store.has(KEY)).toBe(false);
    expect(p.$("ta").value).toBe("unsaved");
    expect(p.$("ta").readOnly).toBe(true);
    expect(p.$("btn-commit").disabled).toBe(true);
    expect(p.$("status").textContent).toBe("Token removed from this browser.");
    expect(p.shown()).not.toContain(GOOD);
  });
});

test("a repository that needs a token loads once one is saved", async () => {
  await run({ status: (auth) => (auth ? 200 : 404) }, async (p) => {
    expect(p.$("status").textContent).toContain("needs a token with access");
    await p.save(GOOD);
    expect(p.$("ta").value).toBe("hi");
    expect(p.$("ta").readOnly).toBe(false);
    expect(p.calls.at(-1).o.headers.Authorization).toBe("Bearer " + GOOD);
  });
});

test("messages point to the control on this page", async () => {
  await run({ saved: GOOD, status: () => 401 }, async (p) => {
    expect(p.$("status").textContent).toContain("Press Change token above");
  });
  for (const f of ["ide.js", "ide.html"]) expect(rd(f), f).not.toMatch(/app page|\/syok-code\/app">app/);
  const h = rd("ide.html");
  expect(h).toMatch(/<input id="tok-in" type="password" autocomplete="off"/);
  expect(h).toContain('<label for="tok-in">');
  expect(h).toContain('href="https://github.com/settings/personal-access-tokens"');
  for (const f of ["editors.html", "downloads.html"]) expect(rd(f), f).toContain("add a GitHub token in the editor itself");
});
