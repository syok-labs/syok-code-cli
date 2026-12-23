var API = "https://api.github.com";
var DEFAULT_REPO = "syok-labs/syok-code-cli";
var TOKEN_KEY = "syok-code-gh-token";
var REPO_KEY = "syok-code-repo";
var WORKFLOW = ".github/workflows/syok.yml";
var TRIGGER = "@syok";

// ---------- pure functions (tested without a page) ----------
function escapeHtml(s) {
return String(s == null ? "" : s).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;").replace(/'/g, "&#39;");
}
function linkify(esc) {
return esc.replace(/\[([^\]\n]+)\]\((https:\/\/[^\s)]+)\)|(https:\/\/[^\s<]+)/g, function (m, label, url, bare) {
var u = url || bare, tail = "";
if (bare) { var t = /[.,;:!?]+$/.exec(u); if (t) { tail = t[0]; u = u.slice(0, -tail.length); } }
return '<a href="' + u + '" target="_blank" rel="noopener noreferrer">' + (label || u) + "</a>" + tail;
});
}
function inlineMd(esc) {
return esc.split(/`([^`\n]+)`/).map(function (p, i) { return i % 2 ? "<code>" + p + "</code>" : linkify(p).replace(/\n/g, "<br>"); }).join("");
}
function renderBody(text) {
var esc = escapeHtml(String(text || "").replace(/\r\n/g, "\n"));
var out = "", last = 0, re = /```[^\n`]*\n?([\s\S]*?)```/g, m;
while ((m = re.exec(esc))) {
out += inlineMd(esc.slice(last, m.index)) + "<pre><code>" + m[1] + "</code></pre>";
last = re.lastIndex;
}
return out + inlineMd(esc.slice(last));
}
function parseRepo(s) {
var t = String(s || "").trim().replace(/^https:\/\/github\.com\//i, "").replace(/\.git$/i, "").replace(/\/+$/, "");
var m = /^([A-Za-z0-9._-]+)\/([A-Za-z0-9._-]+)$/.exec(t);
return m && !/^\.+$/.test(m[1]) && !/^\.+$/.test(m[2]) ? m[1] + "/" + m[2] : null;
}
function buildIssueBody(task) { return TRIGGER + " " + String(task || "").trim(); }
function buildIssueTitle(task) { return String(task || "").trim().replace(/\s+/g, " ").slice(0, 70); }
function statusFromRun(run) {
if (!run) return "";
if (run.status === "completed") {
if (run.conclusion === "success") return "success";
if (run.conclusion === "skipped" || run.conclusion === "neutral") return "skipped";
return "failed";
}
return run.status === "in_progress" ? "running" : "queued";
}
function formatTimeAgo(dateStr, nowMs) {
var diff = Math.floor(((nowMs || Date.now()) - new Date(dateStr).getTime()) / 1000);
if (diff < 60) return "just now";
if (diff < 3600) return Math.floor(diff / 60) + "m ago";
if (diff < 86400) return Math.floor(diff / 3600) + "h ago";
if (diff < 604800) return Math.floor(diff / 86400) + "d ago";
return new Date(dateStr).toISOString().slice(0, 10);
}
function parseLinkHeader(h) {
var out = {};
String(h || "").split(",").forEach(function (p) {
var m = /<([^>]+)>\s*;\s*rel="([^"]+)"/.exec(p);
if (m) out[m[2]] = m[1];
});
return out;
}
function rateMessage(status, remaining, reset, hasToken) {
if (status !== 403 && status !== 429) return "";
if (status === 403 && String(remaining) !== "0") return "";
var when = reset ? " It resets at " + new Date(Number(reset) * 1000).toISOString().slice(11, 16) + " UTC." : "";
return "GitHub says you made too many requests (60 per hour without a token, 5000 with one)." + when + (hasToken ? "" : " Add a token in Settings for the higher limit.");
}
function findPr(text) {
var m = /https:\/\/github\.com\/([A-Za-z0-9._-]+\/[A-Za-z0-9._-]+)\/pull\/(\d+)/.exec(String(text || ""));
return m ? { repo: m[1], number: Number(m[2]), url: m[0] } : null;
}
function editorLink(repo, n) { return "ide?repo=" + repo + "&pr=" + n; }
function matchRun(runs, issue) {
for (var i = 0; i < (runs || []).length; i++) {
var r = runs[i];
if ((r.event === "issues" || r.event === "issue_comment") && r.display_title === issue.title) return r;
}
return null;
}
function decodeB64(b) {
try { return decodeURIComponent(escape(atob(String(b).replace(/\s/g, "")))); } catch (e) { return ""; }
}
function describeSettings(text) {
var o = {};
try { o = JSON.parse(text) || {}; } catch (e) { return { error: true, hooks: [], mcp: [] }; }
var hooks = [], mcp = [];
if (o.hooks && typeof o.hooks === "object") Object.keys(o.hooks).forEach(function (ev) {
(Array.isArray(o.hooks[ev]) ? o.hooks[ev] : []).forEach(function (h) { hooks.push(ev + ": " + ((h && h.match) ? h.match + " -> " : "") + String((h && h.command) || "")); });
});
if (o.mcpServers && typeof o.mcpServers === "object") Object.keys(o.mcpServers).forEach(function (k) {
var s = o.mcpServers[k] || {};
mcp.push(k + (s.command ? ": " + s.command : s.url ? ": " + s.url : ""));
});
return { error: false, hooks: hooks, mcp: mcp };
}

// ---------- page ----------
(function () {
if (typeof document === "undefined" || !document.getElementById || !document.getElementById("session-list")) return;
var $ = function (id) { return document.getElementById(id); };
var state = { repo: DEFAULT_REPO, issue: null, runs: [], timer: null };
function getToken() { try { return localStorage.getItem(TOKEN_KEY) || ""; } catch (e) { return ""; } }
function setNote(id, t) { var e = $(id); if (e) e.textContent = t; }

// The only network call in this file. The token goes in the request header, to api.github.com only.
function gh(path, init) {
var url = path.indexOf(API + "/") === 0 ? path : API + path;
var tk = getToken(), opts = init || {};
var headers = { Accept: "application/vnd.github+json", "X-GitHub-Api-Version": "2022-11-28" };
if (tk) headers.Authorization = "Bearer " + tk;
if (opts.body) headers["Content-Type"] = "application/json";
return fetch(url, { method: opts.method || "GET", headers: headers, body: opts.body }).then(function (res) {
var left = res.headers.get("x-ratelimit-remaining");
if (left !== null) setNote("rate", "API calls left: " + left + (tk ? " (of 5000 per hour)" : " (of 60 per hour; add a token for more)"));
var msg = rateMessage(res.status, left, res.headers.get("x-ratelimit-reset"), !!tk);
if (msg) { var e = new Error(msg); e.rate = true; throw e; }
return res;
});
}
function json(path, init) {
return gh(path, init).then(function (res) { if (!res.ok) { var e = new Error("GitHub answered " + res.status); e.status = res.status; throw e; } return res.json(); });
}
function showError(el, err) { el.innerHTML = '<div class="session-error">' + escapeHtml(err.message) + "</div>"; }

function setRepo(r) {
state.repo = r; state.issue = null;
try { localStorage.setItem(REPO_KEY, r); } catch (e) {}
$("composer-repo").textContent = r;
$("repo-input").value = r;
var sel = $("repo-select");
if (![].some.call(sel.options, function (o) { return o.value === r; })) { var op = document.createElement("option"); op.value = r; op.textContent = r; sel.appendChild(op); }
sel.value = r;
$("session-title").textContent = "Select a session";
$("transcript").innerHTML = '<div class="empty-state">Select a session from the sidebar to view its transcript, or type a task below.</div>';
fetchSessions(); loadPanels();
}

function loadRepos() {
var tk = getToken();
$("account-name").textContent = tk ? "Token saved" : "No token";
$("repo-note").textContent = tk ? "Showing your repositories, most recently pushed first." : "Without a token this page is read-only on a public repository.";
if (!tk) return;
var sel = $("repo-select"), names = [];
(function page(url, n) {
return gh(url).then(function (res) {
if (!res.ok) throw new Error("Could not list repositories (" + res.status + "). Check the token.");
var next = parseLinkHeader(res.headers.get("Link")).next;
return res.json().then(function (list) {
list.forEach(function (r) { names.push(r.full_name); });
if (next && n < 3 && next.indexOf(API + "/") === 0) return page(next, n + 1);
if (names.indexOf(state.repo) < 0) names.push(state.repo);
sel.innerHTML = "";
names.forEach(function (nm) { var o = document.createElement("option"); o.value = nm; o.textContent = nm; sel.appendChild(o); });
sel.value = state.repo;
});
}).catch(function (e) { $("repo-note").textContent = e.message; });
})("/user/repos?per_page=100&sort=pushed", 1);
}

function fetchSessions() {
var list = $("session-list");
list.innerHTML = '<div class="session-loading">Loading sessions...</div>';
var repo = state.repo;
Promise.all([
json("/repos/" + repo + "/issues?state=all&per_page=30"),
json("/repos/" + repo + "/actions/workflows/syok.yml/runs?per_page=50").then(function (d) { return d.workflow_runs || []; }, function (e) { if (e.rate) throw e; return []; })
]).then(function (r) {
if (repo !== state.repo) return;
state.runs = r[1];
list.innerHTML = "";
var issues = r[0].filter(function (i) { return !i.pull_request; });
if (!issues.length) list.innerHTML = '<div class="session-loading">No tasks yet in this repository.</div>';
issues.forEach(function (issue) {
var st = statusFromRun(matchRun(state.runs, issue));
var cls = st && st !== "skipped" ? st : issue.state === "open" ? "needs-input" : "done";
var txt = { queued: "Queued", running: "Running", success: "Succeeded", failed: "Failed" }[st] || (issue.state === "open" ? "Open" : "Done");
var item = document.createElement("div");
item.className = "session-item" + (state.issue && state.issue.number === issue.number ? " active" : "");
item.setAttribute("role", "button"); item.setAttribute("tabindex", "0");
item.innerHTML = '<div class="session-title">' + escapeHtml(issue.title) + '</div><div class="session-time">#' + issue.number + " " + escapeHtml(formatTimeAgo(issue.updated_at)) + '</div><span class="session-status ' + cls + '">' + txt + "</span>";
item.addEventListener("click", function () { loadSession(issue); });
item.addEventListener("keydown", function (e) { if (e.key === "Enter") loadSession(issue); });
list.appendChild(item);
});
}).catch(function (err) { showError(list, err); });
}

function loadSession(issue) {
state.issue = issue;
$("session-title").textContent = issue.title;
var tr = $("transcript");
tr.innerHTML = '<div class="session-loading">Loading transcript...</div>';
json("/repos/" + state.repo + "/issues/" + issue.number + "/comments?per_page=100").then(function (comments) {
if (state.issue !== issue) return;
tr.innerHTML = "";
[{ body: issue.body || "", user: issue.user, created_at: issue.created_at }].concat(comments).forEach(function (c, idx) {
var body = c.body || "";
var found = idx ? findPr(body) : null;
var row = document.createElement("div");
row.className = "tool-row" + (/^(Error|Warning):/i.test(body) ? " tool-error" : found ? " tool-pr" : "");
row.innerHTML = '<div class="tool-content"><div class="tool-title">' + escapeHtml((c.user && c.user.login) || "unknown") + " " + escapeHtml(formatTimeAgo(c.created_at)) + '</div><div class="tool-desc">' + renderBody(body) + "</div></div>";
if (found) {
var box = document.createElement("div"); box.className = "tool-actions";
var a = document.createElement("a"); a.className = "btn ghost small"; a.href = found.url; a.target = "_blank"; a.rel = "noopener noreferrer"; a.textContent = "Open pull request";
var b = document.createElement("a"); b.className = "btn primary small"; b.href = editorLink(found.repo, found.number); b.textContent = "Open in editor";
box.appendChild(a); box.appendChild(b); row.querySelector(".tool-content").appendChild(box);
}
tr.appendChild(row);
});
schedule();
}).catch(function (err) { showError(tr, err); });
}

// Every 30 seconds, only while the tab is visible and the chosen task is open.
function schedule() {
if (state.timer) clearInterval(state.timer);
state.timer = setInterval(function () {
if (document.visibilityState !== "visible" || !state.issue || state.issue.state !== "open") return;
var cur = state.issue;
json("/repos/" + state.repo + "/issues/" + cur.number).then(function (fresh) { if (state.issue === cur) { fetchSessions(); loadSession(fresh); } }).catch(function () {});
}, 30000);
}

function send() {
var inp = $("composer-input"), text = inp.value.trim();
if (!text) return;
var note = $("compose-note");
if (!getToken()) {
window.open("https://github.com/" + state.repo + "/issues/new?title=" + encodeURIComponent(buildIssueTitle(text)) + "&body=" + encodeURIComponent(buildIssueBody(text)), "_blank", "noopener");
inp.value = ""; return;
}
note.textContent = "Checking the repository...";
gh("/repos/" + state.repo + "/contents/" + WORKFLOW).then(function (res) {
if (res.status === 404) {
note.innerHTML = 'This repository has no Syok workflow yet. In a terminal inside it run: <div class="compose-cmd"><code>syok github-action</code></div>It writes ' + escapeHtml(WORKFLOW) + ". Then follow the steps it prints and send the task again.";
return null;
}
if (!res.ok) throw new Error("GitHub answered " + res.status);
return json("/repos/" + state.repo + "/issues", { method: "POST", body: JSON.stringify({ title: buildIssueTitle(text), body: buildIssueBody(text) }) }).then(function (iss) {
inp.value = "";
note.innerHTML = 'Started: <a href="' + escapeHtml(iss.html_url) + '" target="_blank" rel="noopener noreferrer">#' + iss.number + "</a>";
fetchSessions(); loadSession(iss);
});
}).catch(function (e) { note.textContent = e.message; });
}

function fill(el, names, what) {
el.innerHTML = "";
if (!names.length) { var p = document.createElement("p"); p.textContent = "None found: " + what + "."; el.appendChild(p); return; }
var ul = document.createElement("ul");
names.forEach(function (n) { var li = document.createElement("li"); li.textContent = n; ul.appendChild(li); });
el.appendChild(ul);
}
function loadPanels() {
var repo = state.repo;
function dir(path, id, what, type) {
var el = $(id); el.innerHTML = "<p>Loading...</p>";
json("/repos/" + repo + "/contents/" + path).then(function (items) {
fill(el, (Array.isArray(items) ? items : []).filter(function (i) { return i.type === type; }).map(function (i) { return i.name; }), what);
}, function (e) { if (e.rate) showError(el, e); else fill(el, [], what); });
}
dir(".syok/specs", "spec-body", "no folders in .syok/specs", "dir");
dir(".syok/steering", "steering-body", "no files in .syok/steering", "file");
json("/repos/" + repo + "/contents/.syok/settings.json").then(function (f) { return describeSettings(decodeB64(f.content)); }, function (e) { if (e.rate) throw e; return null; }).then(function (d) {
fill($("hooks-body"), d ? d.hooks : [], d && d.error ? ".syok/settings.json could not be read" : "no hooks in .syok/settings.json");
fill($("mcp-body"), d ? d.mcp : [], d && d.error ? ".syok/settings.json could not be read" : "no mcpServers in .syok/settings.json");
}).catch(function (e) { showError($("hooks-body"), e); showError($("mcp-body"), e); });
}

function init() {
var sidebarToggle = $("sidebar-toggle");
sidebarToggle.addEventListener("click", function () { var o = document.querySelector(".app-sidebar").classList.toggle("open"); sidebarToggle.setAttribute("aria-expanded", String(o)); });
var rp = $("right-panel-toggle");
rp.addEventListener("click", function () { var o = $("right-panel").classList.toggle("open"); rp.setAttribute("aria-expanded", String(o)); });
var tabs = document.querySelectorAll(".panel-tabs [role=tab]");
tabs.forEach(function (btn) { btn.addEventListener("click", function () { tabs.forEach(function (b) { var on = b === btn; b.setAttribute("aria-selected", on ? "true" : "false"); b.tabIndex = on ? 0 : -1; var p = $(b.getAttribute("aria-controls")); if (p) p.hidden = !on; }); }); });
$("new-session").addEventListener("click", function () { $("composer-input").focus(); });
$("refresh-session").addEventListener("click", function () { fetchSessions(); if (state.issue) loadSession(state.issue); });
$("copy-link").addEventListener("click", function () { if (state.issue && navigator.clipboard) navigator.clipboard.writeText(state.issue.html_url).catch(function () {}); });
var dlg = $("settings");
$("open-settings").addEventListener("click", function () { setNote("token-state", getToken() ? "A token is saved in this browser." : "No token saved in this browser."); $("token-input").value = ""; if (dlg.showModal) dlg.showModal(); else dlg.setAttribute("open", ""); });
$("token-save").addEventListener("click", function () {
var v = $("token-input").value.trim();
if (!v) { setNote("token-state", "Paste a token first."); return; }
try { localStorage.setItem(TOKEN_KEY, v); } catch (e) { setNote("token-state", "This browser would not save it."); return; }
$("token-input").value = ""; setNote("token-state", "Saved in this browser."); loadRepos(); fetchSessions();
});
$("token-forget").addEventListener("click", function () { try { localStorage.removeItem(TOKEN_KEY); } catch (e) {} $("token-input").value = ""; setNote("token-state", "Token removed from this browser."); loadRepos(); });
$("repo-select").addEventListener("change", function () { setRepo($("repo-select").value); });
function useTyped() { var r = parseRepo($("repo-input").value); if (!r) { setNote("repo-note", "Type it as owner/name, for example " + DEFAULT_REPO + "."); return; } setRepo(r); }
$("repo-use").addEventListener("click", useTyped);
$("repo-input").addEventListener("keydown", function (e) { if (e.key === "Enter") useTyped(); });
$("composer-input").addEventListener("keydown", function (e) { if (e.key === "Enter" && !e.shiftKey) { e.preventDefault(); send(); } });
document.querySelector(".send").addEventListener("click", send);
var saved = ""; try { saved = parseRepo(localStorage.getItem(REPO_KEY)) || ""; } catch (e) {}
state.repo = saved || DEFAULT_REPO;
loadRepos(); setRepo(state.repo);
}
if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", init); else init();
/* Paste at the end of the existing IIFE in app.js, before the closing "})();". */
(function () {
  var standalone = (window.matchMedia && window.matchMedia("(display-mode: standalone)").matches) || window.navigator.standalone === true;
  var secure = location.protocol === "https:" || location.hostname === "localhost" || location.hostname === "127.0.0.1";
  if (standalone) return;
  if (secure && "serviceWorker" in navigator) {
    window.addEventListener("load", function () {
      navigator.serviceWorker.register("/syok-code/sw.js", { scope: "/syok-code/" }).catch(function () {});
    });
  }
  function el(tag, id, text) {
    var n = document.createElement(tag);
    if (id) n.id = id;
    n.textContent = text;
    n.hidden = true;
    return n;
  }
  var bar = document.querySelector(".nav-r") || document.body;
  var btn = el("button", "install-app", "Install app");
  btn.type = "button";
  btn.className = "btn";
  bar.insertBefore(btn, bar.firstChild);
  var deferred = null;
  window.addEventListener("beforeinstallprompt", function (ev) {
    ev.preventDefault();
    deferred = ev;
    btn.hidden = false;
  });
  btn.addEventListener("click", function () {
    if (!deferred) return;
    deferred.prompt();
    deferred.userChoice.then(function () { deferred = null; btn.hidden = true; });
  });
  window.addEventListener("appinstalled", function () { btn.hidden = true; });
  var ua = navigator.userAgent || "";
  var ios = /iPad|iPhone|iPod/.test(ua) || (/Macintosh/.test(ua) && navigator.maxTouchPoints > 1);
  var safari = /Safari/.test(ua) && !/CriOS|FxiOS|EdgiOS/.test(ua);
  if (ios && safari) {
    var hint = el("p", "install-hint", "Tap Share, then Add to Home Screen");
    hint.className = "install-hint";
    hint.hidden = false;
    var host = document.querySelector(".main-header") || document.body;
    host.appendChild(hint);
  }
})();

})();

if (typeof module !== "undefined") module.exports = { escapeHtml: escapeHtml, renderBody: renderBody, parseRepo: parseRepo, buildIssueBody: buildIssueBody, buildIssueTitle: buildIssueTitle, statusFromRun: statusFromRun, formatTimeAgo: formatTimeAgo, parseLinkHeader: parseLinkHeader, rateMessage: rateMessage, findPr: findPr, editorLink: editorLink, matchRun: matchRun, describeSettings: describeSettings, decodeB64: decodeB64 };
