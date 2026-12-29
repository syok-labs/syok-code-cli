/* Syok Code: editor and review page. Talks only to https://api.github.com. */
var API = "https://api.github.com";
var TOKEN_KEY = "syok-code-gh-token";
var MAX_BYTES = 1048576;

function b64ToBytes(b64) {
  var s = atob(String(b64).replace(/\s/g, ""));
  var a = new Uint8Array(s.length);
  for (var i = 0; i < s.length; i++) a[i] = s.charCodeAt(i);
  return a;
}
function b64ToUtf8(b64) { return new TextDecoder("utf-8").decode(b64ToBytes(b64)); }
function utf8ToB64(str) {
  var b = new TextEncoder().encode(String(str)), s = "";
  for (var i = 0; i < b.length; i += 8192) s += String.fromCharCode.apply(null, b.subarray(i, i + 8192));
  return btoa(s);
}
function esc(s) {
  return String(s).replace(/[&<>"']/g, function (c) { return { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]; });
}
function isBinaryLike(text) {
  var t = String(text).slice(0, 8000);
  if (t.indexOf("\u0000") >= 0) return true;
  var bad = 0;
  for (var i = 0; i < t.length; i++) if (t.charCodeAt(i) === 0xfffd) bad++;
  return t.length > 0 && bad / t.length > 0.02;
}
function isNoisePath(p) { return /(^|\/)(node_modules|\.git)(\/|$)/.test(p); }
// entries: [{path, type:"blob"|"tree", sha?, size?}] -> nested tree, folders first.
function buildTree(entries, opts) {
  var hide = !!(opts && opts.hideNoise);
  var root = { name: "", path: "", dir: true, children: [] }, map = new Map();
  map.set("", root);
  function dirNode(p) {
    var n = map.get(p);
    if (n) return n;
    var i = p.lastIndexOf("/");
    var parent = dirNode(i < 0 ? "" : p.slice(0, i));
    n = { name: p.slice(i + 1), path: p, dir: true, children: [] };
    parent.children.push(n); map.set(p, n);
    return n;
  }
  for (var k = 0; k < entries.length; k++) {
    var e = entries[k], p = e.path;
    if (!p || (hide && isNoisePath(p))) continue;
    if (e.type === "tree") { var d = dirNode(p); if (e.sha) d.sha = e.sha; continue; }
    if (e.type !== "blob") continue;
    var j = p.lastIndexOf("/"), par = dirNode(j < 0 ? "" : p.slice(0, j));
    par.children.push({ name: p.slice(j + 1), path: p, dir: false, sha: e.sha, size: e.size });
  }
  (function sort(n) {
    n.children.sort(function (a, b) { return a.dir !== b.dir ? (a.dir ? -1 : 1) : a.name < b.name ? -1 : a.name > b.name ? 1 : 0; });
    n.children.forEach(function (c) { if (c.dir) sort(c); });
  })(root);
  return root;
}
// Unified diff text -> [{header, lines:[{t:"add"|"del"|"ctx"|"meta", text, o, n}]}]
function parsePatch(patch) {
  var hunks = [], cur = null, o = 0, n = 0;
  String(patch || "").split("\n").forEach(function (line) {
    var m = /^@@ -(\d+)(?:,\d+)? \+(\d+)(?:,\d+)? @@/.exec(line);
    if (m) { cur = { header: line, lines: [] }; hunks.push(cur); o = +m[1]; n = +m[2]; return; }
    if (!cur) return;
    var c = line.charAt(0);
    if (c === "\\") cur.lines.push({ t: "meta", text: line, o: 0, n: 0 });
    else if (c === "+") cur.lines.push({ t: "add", text: line.slice(1), o: 0, n: n++ });
    else if (c === "-") cur.lines.push({ t: "del", text: line.slice(1), o: o++, n: 0 });
    else if (c === " ") cur.lines.push({ t: "ctx", text: line.slice(1), o: o++, n: n++ });
  });
  return hunks;
}
function fileLabel(f) {
  return f.previous_filename && f.previous_filename !== f.filename ? f.previous_filename + " \u2192 " + f.filename : f.filename;
}
function newBranchName(d) {
  d = d || new Date();
  function p(x) { return (x < 10 ? "0" : "") + x; }
  return "syok-edit-" + d.getFullYear() + p(d.getMonth() + 1) + p(d.getDate()) + p(d.getHours()) + p(d.getMinutes());
}
function parseQuery(search) {
  var q = { repo: "", owner: "", name: "", ref: "", pr: 0, path: "", error: "" };
  var p = new URLSearchParams(String(search || "").replace(/^\?/, ""));
  var repo = (p.get("repo") || "").trim();
  if (repo) {
    if (/^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/.test(repo)) { q.repo = repo; q.owner = repo.split("/")[0]; q.name = repo.split("/")[1]; }
    else q.error = "That repository name is not valid. Use owner/name.";
  }
  var pr = p.get("pr");
  if (pr) { if (/^\d{1,7}$/.test(pr) && +pr > 0) q.pr = +pr; else q.error = "The pull request number is not valid."; }
  var ref = (p.get("ref") || "").trim();
  if (ref) { if (ref.length <= 200 && !/\.\.|[\u0000-\u001f\s~^:?*\[\\]/.test(ref)) q.ref = ref; else q.error = "That branch name is not valid."; }
  var path = (p.get("path") || "").replace(/^\/+/, "");
  if (path && path.length <= 500 && path.indexOf("..") < 0) q.path = path;
  return q;
}
function isTokenShape(v) { return /^[A-Za-z0-9_]{20,255}$/.test(v); }
function encPath(p) { return String(p).split("/").map(encodeURIComponent).join("/"); }

function initIde() {
  var root = document.documentElement, THEME = "syok-code-theme";
  function $(id) { return document.getElementById(id); }
  try { var sv = localStorage.getItem(THEME); if (sv === "light" || sv === "dark") root.setAttribute("data-theme", sv); } catch (e) {}
  root.classList.add("js");
  $("theme").addEventListener("click", function () {
    var cur = root.getAttribute("data-theme") || (window.matchMedia && window.matchMedia("(prefers-color-scheme: light)").matches ? "light" : "dark");
    var next = cur === "light" ? "dark" : "light";
    root.setAttribute("data-theme", next);
    try { localStorage.setItem(THEME, next); } catch (e) {}
  });

  var token = "";
  try { token = localStorage.getItem(TOKEN_KEY) || ""; } catch (e) {}
  var q = parseQuery(location.search);
  var S = { repo: q.repo, ref: q.ref, def: "", fork: false, entries: [], lazy: false, loaded: new Set(), open: new Set(), tree: null, rows: [], cur: 0, file: null, pr: null };

  function say(t, bad) { var s = $("status"); s.textContent = t || ""; s.className = "status" + (bad ? " bad" : ""); }
  function api(method, path, body) {
    var h = { Accept: "application/vnd.github+json" };
    if (token) h.Authorization = "Bearer " + token;
    var o = { method: method, headers: h };
    if (body) { h["Content-Type"] = "application/json"; o.body = JSON.stringify(body); }
    return fetch(API + path, o).then(function (r) {
      return r.text().then(function (txt) {
        var data = null; try { data = txt ? JSON.parse(txt) : null; } catch (e) {}
        if (r.ok) return data;
        var err = new Error(httpMsg(r, data)); err.status = r.status; throw err;
      });
    }, function () { throw new Error("Could not reach GitHub. Check your internet connection."); });
  }
  function httpMsg(r, data) {
    var m = data && data.message ? String(data.message) : "";
    if (r.status === 401) return "GitHub did not accept your token. Press Change token above and paste a new one.";
    if (r.status === 403 || r.status === 429) {
      if (r.headers.get("x-ratelimit-remaining") === "0") {
        var t = +r.headers.get("x-ratelimit-reset");
        return "GitHub rate limit reached." + (t ? " Try again after " + new Date(t * 1000).toLocaleTimeString() + "." : "") + (token ? "" : " Press Add a GitHub token above to raise the limit.");
      }
      return "GitHub said no (403). " + (token ? "Your token may not have access to this repository." : "This needs a token with access.");
    }
    if (r.status === 404) return "Not found. The name may be wrong, or it is private and needs a token with access.";
    return "GitHub error " + r.status + (m ? ": " + m : "");
  }

  // ---- header and token line
  function ghUrl(path) {
    var u = "https://github.com/" + S.repo;
    return path ? u + "/blob/" + encPath(S.ref) + "/" + encPath(path) : (S.ref ? u + "/tree/" + encPath(S.ref) : u);
  }
  function showHead() {
    $("repo-name").textContent = S.repo;
    $("ref-name").textContent = S.ref ? "@ " + S.ref : "";
    $("gh-open").href = q.pr && !S.fork ? "https://github.com/" + q.repo + "/pull/" + q.pr : ghUrl();
    $("tok-text").textContent = token ? "A GitHub token is saved in this browser." : "You can read public repositories. Editing needs a token.";
    $("tok-btn").textContent = token ? "Change token" : "Add a GitHub token";
  }
  function canEdit() { return !!token && !S.fork; }

  // ---- the editor's own token box
  function tokenForm(open) {
    $("tok-form").hidden = !open; $("tok-btn").setAttribute("aria-expanded", String(open));
    $("tok-in").value = ""; $("tok-out").textContent = "";
    $("tok-forget").hidden = !token;
    (open ? $("tok-in") : $("tok-btn")).focus();
  }
  // Applies a saved or removed token to what is on screen. The text in the editor is not touched.
  function setToken(t) {
    token = t; showHead();
    if (!canEdit()) $("commit-form").hidden = true;
    if (S.file) {
      ta.readOnly = !canEdit(); $("btn-commit").disabled = !canEdit();
      $("file-name").textContent = S.file.path + (canEdit() ? "" : "  (read only)");
    }
    tokenForm(false);
    say(t ? "Token saved in this browser." : "Token removed from this browser.");
    if (S.failed) load(); else if (S.failedPath) openFile(S.failedPath);
  }
  $("tok-btn").addEventListener("click", function () { tokenForm($("tok-form").hidden); });
  $("tok-cancel").addEventListener("click", function () { tokenForm(false); });
  $("tok-form").addEventListener("keydown", function (ev) { if (ev.key === "Escape") tokenForm(false); });
  $("tok-form").addEventListener("submit", function (ev) {
    ev.preventDefault();
    var v = $("tok-in").value.trim();
    if (!v) { $("tok-out").textContent = "Paste a token first."; return; }
    if (!isTokenShape(v)) { $("tok-out").textContent = "That does not look like a GitHub token. Copy only the token itself: letters, numbers and _ with no spaces."; return; }
    try { localStorage.setItem(TOKEN_KEY, v); } catch (e) { $("tok-out").textContent = "This browser would not save it."; return; }
    setToken(v);
  });
  $("tok-forget").addEventListener("click", function () {
    try { localStorage.removeItem(TOKEN_KEY); } catch (e) { $("tok-out").textContent = "This browser would not remove it."; return; }
    setToken("");
  });

  // ---- tree
  function rebuild() {
    S.tree = buildTree(S.entries, { hideNoise: !$("show-noise").checked });
    renderTree();
  }
  function computeRows() {
    var f = $("filter").value.trim().toLowerCase(), out = [], noise = $("show-noise").checked;
    if (f) {
      for (var i = 0; i < S.entries.length && out.length < 3000; i++) {
        var e = S.entries[i];
        if (e.type === "blob" && e.path.toLowerCase().indexOf(f) >= 0 && (noise || !isNoisePath(e.path))) out.push({ n: { path: e.path, name: e.path, dir: false }, d: 0 });
      }
    } else (function walk(n, d) {
      for (var j = 0; j < n.children.length && out.length < 3000; j++) {
        var c = n.children[j]; out.push({ n: c, d: d });
        if (c.dir && S.open.has(c.path)) walk(c, d + 1);
      }
    })(S.tree, 0);
    return out;
  }
  function renderTree() {
    S.rows = computeRows();
    if (S.cur >= S.rows.length) S.cur = Math.max(0, S.rows.length - 1);
    var box = $("tree"); box.textContent = "";
    var frag = document.createDocumentFragment();
    S.rows.forEach(function (r, i) {
      var d = document.createElement("div");
      d.className = "tr" + (i === S.cur ? " cur" : "") + (S.file && S.file.path === r.n.path ? " sel" : "");
      d.id = "ti-" + i; d.setAttribute("role", "treeitem"); d.setAttribute("aria-level", r.d + 1); d.dataset.i = i;
      if (r.n.dir) d.setAttribute("aria-expanded", S.open.has(r.n.path) ? "true" : "false");
      d.style.paddingLeft = 8 + r.d * 14 + "px";
      var ic = document.createElement("span"); ic.className = "ic"; ic.textContent = r.n.dir ? (S.open.has(r.n.path) ? "\u25BE" : "\u25B8") : "\u00B7";
      var nm = document.createElement("span"); nm.textContent = r.n.name;
      d.appendChild(ic); d.appendChild(nm); frag.appendChild(d);
    });
    box.appendChild(frag);
    if (S.rows.length) box.setAttribute("aria-activedescendant", "ti-" + S.cur); else box.removeAttribute("aria-activedescendant");
    if (!S.rows.length) { var em = document.createElement("div"); em.className = "note"; em.textContent = "No files to show."; box.appendChild(em); }
    var cd = $("ti-" + S.cur); if (cd && cd.scrollIntoView) cd.scrollIntoView({ block: "nearest" });
  }
  function activate(i) {
    var r = S.rows[i]; if (!r) return;
    S.cur = i;
    if (r.n.dir) {
      if (S.open.has(r.n.path)) S.open.delete(r.n.path); else { S.open.add(r.n.path); if (S.lazy) loadDir(r.n); }
      renderTree();
    } else openFile(r.n.path);
  }
  function loadDir(n) {
    if (!n.sha || S.loaded.has(n.path)) return;
    S.loaded.add(n.path); say("Loading folder " + n.path + "...");
    api("GET", "/repos/" + S.repo + "/git/trees/" + encodeURIComponent(n.sha)).then(function (t) {
      (t.tree || []).forEach(function (e) { S.entries.push({ path: n.path + "/" + e.path, type: e.type, sha: e.sha, size: e.size }); });
      say(""); rebuild();
    }, function (e) { S.loaded.delete(n.path); say(e.message, true); });
  }
  function loadTree(lazy) {
    say("Loading files...");
    var url = "/repos/" + S.repo + "/git/trees/" + encPath(S.ref) + (lazy ? "" : "?recursive=1");
    return api("GET", url).then(function (t) {
      S.entries = (t.tree || []).map(function (e) { return { path: e.path, type: e.type, sha: e.sha, size: e.size }; });
      S.lazy = !!lazy;
      var note = $("tree-note");
      if (t.truncated && !lazy) {
        note.hidden = false; note.textContent = "This repository is very large, so the list is cut short. ";
        var b = document.createElement("button"); b.type = "button"; b.className = "btn ghost sm"; b.textContent = "Load folder by folder";
        b.addEventListener("click", function () { S.open.clear(); S.loaded.clear(); loadTree(true); });
        note.appendChild(b);
      } else if (lazy) { note.hidden = false; note.textContent = "Folder by folder mode: open a folder to load it."; }
      else note.hidden = true;
      say(""); rebuild();
    }, function (e) { S.failed = true; say(e.message, true); });
  }
  $("tree").addEventListener("click", function (ev) {
    var el = ev.target.closest ? ev.target.closest(".tr") : null;
    if (el) { $("tree").focus(); activate(+el.dataset.i); }
  });
  $("tree").addEventListener("keydown", function (ev) {
    var r = S.rows[S.cur], k = ev.key, hit = true;
    if (k === "ArrowDown") S.cur = Math.min(S.rows.length - 1, S.cur + 1);
    else if (k === "ArrowUp") S.cur = Math.max(0, S.cur - 1);
    else if (k === "Home") S.cur = 0;
    else if (k === "End") S.cur = Math.max(0, S.rows.length - 1);
    else if (k === "ArrowRight" && r && r.n.dir && !S.open.has(r.n.path)) { activate(S.cur); return ev.preventDefault(); }
    else if (k === "ArrowLeft" && r && r.n.dir && S.open.has(r.n.path)) { activate(S.cur); return ev.preventDefault(); }
    else if (k === "Enter" || k === " ") { activate(S.cur); return ev.preventDefault(); }
    else hit = false;
    if (hit) { ev.preventDefault(); renderTree(); }
  });
  $("filter").addEventListener("input", function () { S.cur = 0; renderTree(); });
  $("show-noise").addEventListener("change", rebuild);

  // ---- editor
  var ta = $("ta");
  function dirty() { return !!S.file && ta.value !== S.file.orig; }
  function updateGutter() {
    var n = 1, v = ta.value, i = -1;
    while ((i = v.indexOf("\n", i + 1)) >= 0) n++;
    if (S.gutN !== n) { var s = new Array(n); for (var k = 0; k < n; k++) s[k] = k + 1; $("gutter").textContent = s.join("\n"); S.gutN = n; }
    $("gutter").scrollTop = ta.scrollTop;
    $("dirty").hidden = !dirty();
  }
  ta.addEventListener("input", updateGutter);
  ta.addEventListener("scroll", function () { $("gutter").scrollTop = ta.scrollTop; });
  ta.addEventListener("keydown", function (ev) {
    if (ev.key === "Tab" && !ev.ctrlKey && !ev.metaKey && !ev.altKey) {
      ev.preventDefault();
      var a = ta.selectionStart, b = ta.selectionEnd;
      ta.value = ta.value.slice(0, a) + "  " + ta.value.slice(b);
      ta.selectionStart = ta.selectionEnd = a + 2; updateGutter();
    }
  });
  $("wrap").addEventListener("change", function () {
    var on = $("wrap").checked; $("ed").classList.toggle("wrapped", on); ta.setAttribute("wrap", on ? "soft" : "off");
  });
  function showMsg(html) { var m = $("msgbox"); m.hidden = false; m.innerHTML = html; $("ed").hidden = true; $("btn-commit").disabled = true; }
  function openFile(path) {
    if (dirty() && !confirm("You have unsaved changes in this file. Discard them?")) return;
    $("commit-form").hidden = true; selectTab("edit");
    S.file = null; S.failedPath = ""; $("file-name").textContent = path; $("dirty").hidden = true; say("Opening " + path + "...");
    var other = '<p><a href="' + esc(ghUrl(path)) + '" target="_blank" rel="noopener">Open on GitHub</a></p>';
    history.replaceState(null, "", "?" + new URLSearchParams(Object.assign({ repo: q.repo }, q.pr ? { pr: q.pr } : { ref: S.ref }, { path: path })).toString());
    api("GET", "/repos/" + S.repo + "/contents/" + encPath(path) + "?ref=" + encodeURIComponent(S.ref)).then(function (d) {
      say("");
      if (Array.isArray(d) || !d || d.type !== "file") return showMsg("<p>This is a folder, not a file.</p>");
      if (d.size > MAX_BYTES) return showMsg("<p>This file is bigger than 1 MB, so it cannot be opened here.</p>" + other);
      var text = b64ToUtf8(d.content || "");
      if (isBinaryLike(text)) return showMsg("<p>This looks like a binary file (not text), so it cannot be edited here.</p>" + other);
      $("msgbox").hidden = true; $("ed").hidden = false;
      S.file = { path: path, sha: d.sha, orig: text }; ta.value = text; ta.readOnly = !canEdit(); S.gutN = 0; updateGutter();
      $("file-name").textContent = path + (canEdit() ? "" : "  (read only)");
      $("btn-commit").disabled = !canEdit(); renderTree();
    }, function (e) { S.failedPath = path; showMsg('<p class="err"></p>'); $("msgbox").firstChild.textContent = e.message; say("", false); });
  }

  // find
  function findNext(dir) {
    var term = $("find-in").value, v = ta.value;
    if (!term) { $("find-count").textContent = ""; return; }
    var lv = v.toLowerCase(), lt = term.toLowerCase(), cnt = 0, i = -1;
    while ((i = lv.indexOf(lt, i + 1)) >= 0) cnt++;
    $("find-count").textContent = cnt + (cnt === 1 ? " match" : " matches");
    if (!cnt) return;
    var at = dir < 0 ? lv.lastIndexOf(lt, Math.max(0, ta.selectionStart - 1)) : lv.indexOf(lt, ta.selectionEnd);
    if (at < 0 || (dir < 0 && at >= ta.selectionStart && cnt > 0 && ta.selectionStart === 0)) at = dir < 0 ? lv.lastIndexOf(lt) : lv.indexOf(lt);
    ta.focus(); ta.setSelectionRange(at, at + term.length);
    var line = v.slice(0, at).split("\n").length - 1;
    ta.scrollTop = Math.max(0, line * 20 - ta.clientHeight / 2);
    $("gutter").scrollTop = ta.scrollTop;
  }
  function openFind() { $("findbar").hidden = false; $("find-in").focus(); $("find-in").select(); }
  $("btn-find").addEventListener("click", openFind);
  $("find-close").addEventListener("click", function () { $("findbar").hidden = true; ta.focus(); });
  $("find-in").addEventListener("keydown", function (ev) {
    if (ev.key === "Enter") { ev.preventDefault(); findNext(ev.shiftKey ? -1 : 1); }
    else if (ev.key === "Escape") $("find-close").click();
  });
  document.addEventListener("keydown", function (ev) {
    var mod = ev.ctrlKey || ev.metaKey, k = (ev.key || "").toLowerCase();
    if (mod && k === "f" && S.file) { ev.preventDefault(); openFind(); }
    else if (mod && k === "s") { ev.preventDefault(); if (S.file && canEdit()) openCommit(); }
  });
  window.addEventListener("beforeunload", function (ev) { if (dirty()) { ev.preventDefault(); ev.returnValue = ""; } });

  // ---- commit
  function openCommit() {
    if (!S.file || !canEdit()) return;
    if (!dirty()) { say("Nothing changed in this file yet."); return; }
    var f = $("commit-form"); f.hidden = false;
    $("cm-msg").value = "Edit " + S.file.path + " in browser"; $("cm-branch").value = newBranchName();
    var isDef = S.ref === S.def, dc = $("cm-direct");
    dc.checked = false; dc.disabled = isDef;
    $("cm-direct-t").textContent = isDef ? "Commit straight to " + S.ref + " (not allowed: this is the default branch)" : "Commit straight to " + S.ref + " instead of a new branch";
    $("cm-branch").disabled = false; $("cm-out").textContent = ""; $("cm-go").disabled = false; $("cm-msg").focus();
  }
  $("btn-commit").addEventListener("click", openCommit);
  $("cm-cancel").addEventListener("click", function () { $("commit-form").hidden = true; });
  $("cm-direct").addEventListener("change", function () { $("cm-branch").disabled = $("cm-direct").checked; });
  function outLink(text, url, label) {
    var o = $("cm-out"); o.textContent = text + " ";
    var a = document.createElement("a"); a.href = url; a.target = "_blank"; a.rel = "noopener"; a.textContent = label; o.appendChild(a); return o;
  }
  $("commit-form").addEventListener("submit", function (ev) {
    ev.preventDefault();
    var msg = $("cm-msg").value.trim(), direct = $("cm-direct").checked, branch = direct ? S.ref : $("cm-branch").value.trim();
    var out = $("cm-out"), file = S.file, text = ta.value;
    if (!msg) { out.textContent = "Please write a message."; return; }
    if (!direct && !/^[A-Za-z0-9._\/-]{1,100}$/.test(branch)) { out.textContent = "Branch name: use letters, numbers, . _ - and / only."; return; }
    if (direct && S.ref === S.def) { out.textContent = "Committing straight to the default branch is not allowed here."; return; }
    $("cm-go").disabled = true; out.textContent = "Committing...";
    var base = direct ? Promise.resolve() : api("GET", "/repos/" + S.repo + "/git/ref/heads/" + encPath(S.ref)).then(function (r) {
      return api("POST", "/repos/" + S.repo + "/git/refs", { ref: "refs/heads/" + branch, sha: r.object.sha });
    });
    base.then(function () {
      return api("PUT", "/repos/" + S.repo + "/contents/" + encPath(file.path), { message: msg, content: utf8ToB64(text), sha: file.sha, branch: branch });
    }).then(function (r) {
      file.sha = r.content.sha; file.orig = text; updateGutter();
      var from = S.ref; if (!direct) { S.ref = branch; showHead(); }
      var o = outLink("Done.", r.commit.html_url, "View the commit");
      if (!direct) {
        var pr = document.createElement("a"); pr.className = "btn primary sm"; pr.target = "_blank"; pr.rel = "noopener"; pr.textContent = "Open pull request";
        pr.href = "https://github.com/" + S.repo + "/compare/" + encPath(S.def || from) + "..." + encPath(branch) + "?expand=1";
        o.appendChild(document.createElement("br")); o.appendChild(pr);
      }
      $("cm-go").disabled = false;
    }).catch(function (e) {
      $("cm-go").disabled = false;
      if (e.status === 409 || e.status === 422) {
        out.textContent = "GitHub refused this (the file or branch changed, or the branch name is taken). Reload the page to get the latest version. Your text is still in the editor. ";
        var b = document.createElement("button"); b.type = "button"; b.className = "btn ghost sm"; b.textContent = "Copy my text";
        b.addEventListener("click", function () { if (navigator.clipboard) navigator.clipboard.writeText(ta.value).then(function () { b.textContent = "Copied"; }, function () { ta.select(); }); else ta.select(); });
        out.appendChild(b);
      } else out.textContent = e.message;
    });
  });

  // ---- tabs and PR review
  function selectTab(w) {
    var edit = w === "edit";
    $("tab-edit").setAttribute("aria-selected", edit); $("tab-diff").setAttribute("aria-selected", !edit);
    $("pane-edit").hidden = !edit; $("pane-diff").hidden = edit;
  }
  $("tab-edit").addEventListener("click", function () { selectTab("edit"); });
  $("tab-diff").addEventListener("click", function () { selectTab("diff"); });
  function chip(t, cls) { var c = document.createElement("span"); c.className = "chip " + (cls || ""); c.textContent = t; $("chips").appendChild(c); }
  function pagedFiles(n, page, acc) {
    return api("GET", "/repos/" + q.repo + "/pulls/" + n + "/files?per_page=100&page=" + page).then(function (r) {
      acc = acc.concat(r);
      return r.length === 100 && page < 30 ? pagedFiles(n, page + 1, acc) : acc;
    });
  }
  function renderPatch(f) {
    if (!f.patch) return '<p class="note">No text changes to show (binary, renamed only, or too large). Use Open on GitHub.</p>';
    var html = "";
    parsePatch(f.patch).forEach(function (h) {
      html += '<div class="dl h"><span class="n"></span><span class="n"></span><span class="t">' + esc(h.header) + "</span></div>";
      h.lines.forEach(function (l) {
        var c = l.t === "add" ? "a" : l.t === "del" ? "d" : l.t === "meta" ? "m" : "";
        var sign = l.t === "add" ? "+" : l.t === "del" ? "-" : l.t === "meta" ? "" : " ";
        html += '<div class="dl ' + c + '"><span class="n">' + (l.o || "") + '</span><span class="n">' + (l.n || "") + '</span><span class="t">' + esc(sign + l.text) + "</span></div>";
      });
    });
    return html;
  }
  function renderDiff(pr, files) {
    var box = $("diff"); box.textContent = "";
    var head = document.createElement("div"); head.className = "pr-head";
    var h = document.createElement("h2"); h.textContent = "#" + pr.number + " " + pr.title; head.appendChild(h);
    var p = document.createElement("p"); p.className = "mu";
    p.textContent = files.length + " changed file" + (files.length === 1 ? "" : "s") + ", from " + pr.head.ref + " into " + pr.base.ref + ".";
    head.appendChild(p);
    if (S.fork) { var fp = document.createElement("p"); fp.className = "err"; fp.textContent = "This pull request comes from a fork, so it is read only here."; head.appendChild(fp); }
    box.appendChild(head);
    files.forEach(function (f) {
      var d = document.createElement("details"); d.className = "df";
      d.innerHTML = '<summary><span class="fn">' + esc(fileLabel(f)) + '</span><span class="chip">' + esc(f.status) + '</span><span class="add">+' + (f.additions | 0) + '</span><span class="del">-' + (f.deletions | 0) + "</span></summary>";
      var done = false;
      d.addEventListener("toggle", function () {
        if (!d.open || done) return; done = true;
        var b = document.createElement("div"); b.className = "dbody"; b.innerHTML = renderPatch(f); d.appendChild(b);
        var a = document.createElement("div"); a.className = "dact";
        if (f.status !== "removed") {
          var bt = document.createElement("button"); bt.type = "button"; bt.className = "btn ghost sm"; bt.textContent = "Open this file in the editor";
          bt.addEventListener("click", function () { openFile(f.filename); }); a.appendChild(bt);
        }
        var g = document.createElement("a"); g.className = "btn ghost sm"; g.target = "_blank"; g.rel = "noopener"; g.textContent = "Open on GitHub"; g.href = f.blob_url && /^https:\/\/github\.com\//.test(f.blob_url) ? f.blob_url : pr.html_url + "/files";
        a.appendChild(g); d.appendChild(a);
      });
      box.appendChild(d);
    });
  }
  function loadPr() {
    say("Loading pull request..."); $("chips").textContent = "";
    api("GET", "/repos/" + q.repo + "/pulls/" + q.pr).then(function (pr) {
      S.pr = pr;
      var hr = pr.head.repo;
      S.fork = !hr || hr.full_name.toLowerCase() !== pr.base.repo.full_name.toLowerCase();
      S.repo = hr ? hr.full_name : q.repo; S.ref = pr.head.ref; S.def = pr.base.repo.default_branch || pr.base.ref;
      q.prUrl = pr.html_url;
      showHead(); $("gh-open").href = /^https:\/\/github\.com\//.test(pr.html_url) ? pr.html_url : "https://github.com/" + q.repo + "/pull/" + q.pr;
      chip(pr.merged ? "merged" : pr.state, pr.state === "open" ? "ok" : "");
      if (pr.draft) chip("draft");
      if (S.fork) chip("fork: read only", "bad");
      $("tab-diff").hidden = false;
      api("GET", "/repos/" + S.repo + "/commits/" + pr.head.sha + "/check-runs?per_page=100").then(function (c) {
        var runs = c.check_runs || [], ok = 0, bad = 0, wait = 0;
        runs.forEach(function (r) {
          if (r.status !== "completed") wait++;
          else if (/^(success|neutral|skipped)$/.test(r.conclusion)) ok++; else bad++;
        });
        if (!runs.length) chip("no checks"); else { if (ok) chip(ok + " passed", "ok"); if (bad) chip(bad + " failed", "bad"); if (wait) chip(wait + " running"); }
      }, function () { chip("checks unavailable"); });
      return Promise.all([pagedFiles(q.pr, 1, []), loadTree(false)]).then(function (r) {
        say(""); renderDiff(pr, r[0]); selectTab("diff");
        if (q.path) openFile(q.path);
      });
    }).catch(function (e) { S.failed = true; say(e.message, true); });
  }

  // ---- start
  if (!q.repo) {
    $("start").hidden = false; $("start-err").textContent = q.error;
    $("start-form").addEventListener("submit", function (ev) {
      ev.preventDefault();
      var v = $("start-repo").value.trim();
      if (!/^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/.test(v)) { $("start-err").textContent = "Use the form owner/name."; return; }
      location.search = "?repo=" + encodeURIComponent(v).replace("%2F", "/");
    });
    return;
  }
  $("ide").hidden = false; showHead();
  if (q.error) { say(q.error, true); return; }
  load();
  // Also run again after a token is saved, when the first try failed (a private repository).
  function load() {
    S.failed = false;
    if (q.pr) { loadPr(); return; }
    api("GET", "/repos/" + S.repo)
      .then(function (r) { S.def = r.default_branch; S.ref = S.ref || r.default_branch; showHead(); return loadTree(false); })
      .then(function () { if (q.path && !S.failed) openFile(q.path); })
      .catch(function (e) { S.failed = true; say(e.message, true); });
  }
}
if (typeof document !== "undefined") document.addEventListener("DOMContentLoaded", initIde);
if (typeof module !== "undefined") module.exports = { b64ToUtf8: b64ToUtf8, utf8ToB64: utf8ToB64, buildTree: buildTree, parsePatch: parsePatch, newBranchName: newBranchName, parseQuery: parseQuery, isBinaryLike: isBinaryLike, fileLabel: fileLabel, esc: esc, isTokenShape: isTokenShape, initIde: initIde };
