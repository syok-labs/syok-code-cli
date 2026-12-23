(function () {
var root = document.documentElement;
var KEY = "syok-code-theme";
function saved() { try { return localStorage.getItem(KEY); } catch (e) { return null; } }
function systemLight() { return !!(window.matchMedia && window.matchMedia("(prefers-color-scheme: light)").matches); }
function current() { return root.getAttribute("data-theme") || (systemLight() ? "light" : "dark"); }
var s = saved();
if (s === "light" || s === "dark") root.setAttribute("data-theme", s);
root.classList.add("js");

document.addEventListener("DOMContentLoaded", function () {
var t = document.getElementById("theme");
if (t) t.addEventListener("click", function () {
var next = current() === "light" ? "dark" : "light";
root.setAttribute("data-theme", next);
try { localStorage.setItem(KEY, next); } catch (e) {}
});

var sidebarToggle = document.getElementById("sidebar-toggle");
if (sidebarToggle) sidebarToggle.addEventListener("click", function () {
var sidebar = document.querySelector(".app-sidebar");
if (sidebar) { var isOpen = sidebar.classList.toggle("open"); sidebarToggle.setAttribute("aria-expanded", String(isOpen)); }
});

var rightPanelToggle = document.getElementById("right-panel-toggle");
if (rightPanelToggle) rightPanelToggle.addEventListener("click", function () {
var panel = document.getElementById("right-panel");
if (panel) {
var isOpen = panel.classList.toggle("open");
rightPanelToggle.setAttribute("aria-expanded", isOpen);
}
});

var tabBtns = document.querySelectorAll(".panel-tabs [role=tab]");
tabBtns.forEach(function (btn) {
btn.addEventListener("click", function () {
tabBtns.forEach(function (b) {
var on = b === btn;
b.setAttribute("aria-selected", on ? "true" : "false");
b.tabIndex = on ? 0 : -1;
var p = document.getElementById(b.getAttribute("aria-controls"));
if (p) p.hidden = !on;
});
});
});

var newSession = document.getElementById("new-session");
if (newSession) newSession.addEventListener("click", function () {
window.open("https://github.com/syok-labs/syok-code-cli/issues/new", "_blank", "noopener");
});

var refreshBtn = document.getElementById("refresh-session");
if (refreshBtn) refreshBtn.addEventListener("click", function () { fetchSessions(); });

var copyBtn = document.getElementById("copy-link");
if (copyBtn) copyBtn.addEventListener("click", function () {
if (!currentUrl || !navigator.clipboard) return;
navigator.clipboard.writeText(currentUrl).catch(function () {});
});

fetchSessions();
});

function fetchSessions() {
var list = document.getElementById("session-list");
if (!list) return;
list.innerHTML = '<div class="session-loading">Loading sessions...</div>';

fetch("https://api.github.com/repos/syok-labs/syok-code-cli/issues?state=all&per_page=30")
.then(function (res) {
if (res.status === 403 || res.status === 429) {
list.innerHTML = '<div class="session-error">Rate limited. GitHub API has a 60 requests per hour limit. Try again later.</div>';
return null;
}
if (!res.ok) throw new Error("Failed to fetch sessions");
return res.json();
})
.then(function (issues) {
if (!issues) return;
list.innerHTML = "";
issues.forEach(function (issue) {
var item = document.createElement("div");
item.className = "session-item";
item.setAttribute("role", "button");
item.setAttribute("tabindex", "0");
var statusClass = issue.state === "open" ? "needs-input" : "done";
var statusText = issue.state === "open" ? "Needs input" : "Done";
var timeAgo = formatTimeAgo(issue.updated_at);
var chip = '<span class="session-chip">' + "syok-code-cli" + "</span>";
item.innerHTML = '<div class="session-title">' + escapeHtml(issue.title) + "</div>" +
'<div class="session-time">' + timeAgo + "</div>" +
'<div class="session-subtitle">' + chip + "</div>" +
'<span class="session-status ' + statusClass + '">' + statusText + "</span>";
item.addEventListener("click", function () { loadSession(issue); });
item.addEventListener("keydown", function (e) { if (e.key === "Enter") loadSession(issue); });
list.appendChild(item);
});
})
.catch(function (err) {
list.innerHTML = '<div class="session-error">Failed to load sessions: ' + escapeHtml(err.message) + "</div>";
});
}

var currentUrl = "";
function loadSession(issue) {
currentUrl = issue.html_url || "";
var title = document.getElementById("session-title");
var transcript = document.getElementById("transcript");
if (!title || !transcript) return;

title.textContent = issue.title;
transcript.innerHTML = '<div class="session-loading">Loading transcript...</div>';

fetch(issue.comments_url)
.then(function (res) {
if (!res.ok) throw new Error("Failed to fetch comments");
return res.json();
})
.then(function (comments) {
transcript.innerHTML = "";
comments.forEach(function (comment) {
var row = document.createElement("div");
row.className = "tool-row";
var isTool = comment.body.match(/^(Ran command|Created PR|Error|Warning):/i);
if (isTool) {
row.classList.add("tool-" + (isTool[1].trim().toLowerCase()));
}
row.innerHTML = '<div class="tool-icon"><svg viewBox="0 0 24 24" width="20" height="20" aria-hidden="true"><path d="M12 2C6.48 2 2 6.48 2 12s4.48 10 10 10 10-4.48 10-10S17.52 2 12 2zm-2 15l-5-5 1.41-1.41L10 14.17l7.59-7.59L19 8l-9 9z" fill="currentColor"/></svg></div>' +
'<div class="tool-content"><div class="tool-title">' + escapeHtml(isTool ? isTool[1].trim() : "Comment") + "</div>" +
'<div class="tool-desc">' + escapeHtml(comment.body.replace(/\n/g, "<br>")) + "</div></div>";
transcript.appendChild(row);
});
})
.catch(function (err) {
transcript.innerHTML = '<div class="session-error">Failed to load transcript: ' + escapeHtml(err.message) + "</div>";
});
}

var composerInput = document.getElementById("composer-input");
var sendBtn = document.querySelector(".send");
if (composerInput && sendBtn) {
composerInput.addEventListener("keydown", function (e) {
if (e.key === "Enter" && !e.shiftKey) {
e.preventDefault();
sendBtn.click();
}
});
sendBtn.addEventListener("click", function () {
var text = composerInput.value.trim();
if (!text) return;
var url = "https://github.com/syok-labs/syok-code-cli/issues/new?title=Please do this task...&body=" + encodeURIComponent(text);
window.open(url, "_blank");
composerInput.value = "";
});
}

function formatTimeAgo(dateStr) {
var date = new Date(dateStr);
var now = new Date();
var diff = Math.floor((now - date) / 1000);
if (diff < 60) return "just now";
if (diff < 3600) return Math.floor(diff / 60) + "m ago";
if (diff < 86400) return Math.floor(diff / 3600) + "h ago";
if (diff < 604800) return Math.floor(diff / 86400) + "d ago";
return date.toLocaleDateString();
}

function escapeHtml(str) {
var div = document.createElement("div");
div.textContent = str;
return div.innerHTML;
}
})();
