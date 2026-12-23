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

var sidebar = document.getElementById("sidebar");
var toggleSidebar = document.getElementById("toggle-sidebar");
if (toggleSidebar && sidebar) {
toggleSidebar.addEventListener("click", function () {
sidebar.classList.toggle("open");
});
}

var sessionList = document.getElementById("session-list");
var sessionTitle = document.getElementById("session-title");
var transcript = document.getElementById("transcript");
var composer = document.getElementById("composer");
var send = document.getElementById("send");
var refresh = document.getElementById("refresh");
var copyLink = document.getElementById("copy-link");
var newSession = document.getElementById("new-session");

if (send && composer) {
send.addEventListener("click", function () {
var text = composer.value.trim();
if (!text) return;
var url = "https://github.com/syok-labs/syok-code-cli/issues/new?title=@syok Please do this task ...&body=" + encodeURIComponent(text);
window.open(url, "_blank");
composer.value = "";
});
}

if (refresh) {
refresh.addEventListener("click", function () {
if (sessionList) sessionList.innerHTML = '<div class="session-item loading">Loading sessions...</div>';
fetchSessions();
});
}

if (copyLink) {
copyLink.addEventListener("click", function () {
var url = window.location.href;
navigator.clipboard.writeText(url).then(function () {
copyLink.textContent = "Copied";
setTimeout(function () { copyLink.textContent = "🔗"; }, 1600);
}, function () {
copyLink.textContent = "Select it";
setTimeout(function () { copyLink.textContent = "🔗"; }, 1600);
});
});
}

if (newSession) {
newSession.addEventListener("click", function () {
var url = "https://github.com/syok-labs/syok-code-cli/issues/new?title=@syok Please do this task ...&body=";
window.open(url, "_blank");
});
}

fetchSessions();

function fetchSessions() {
fetch("https://api.github.com/repos/syok-labs/syok-code-cli/issues?state=all&per_page=30")
.then(function (res) {
if (res.status === 403 || res.status === 429) {
if (sessionList) sessionList.innerHTML = '<div class="session-item loading">Rate limited. GitHub API has 60 requests per hour. Try again later.</div>';
return null;
}
return res.json();
})
.then(function (issues) {
if (!issues) return;
var html = "";
issues.forEach(function (issue) {
var statusClass = "needs-input";
if (issue.state === "closed") statusClass = "done";
else if (issue.labels.some(function (l) { return l.name === "in-progress"; })) statusClass = "running";

var repoChip = "syok-labs/syok-code-cli";
var timeAgo = "just now";
if (issue.created_at) {
var created = new Date(issue.created_at);
var now = new Date();
var diff = Math.floor((now - created) / 60000);
if (diff < 60) timeAgo = "just now";
else if (diff < 1440) timeAgo = diff < 120 ? "1 hour ago" : Math.floor(diff / 60) + " hours ago";
else timeAgo = Math.floor(diff / 1440) + " days ago";
}

html += '<div class="session-item" data-id="' + issue.number + '" data-state="' + issue.state + '">' +
'<div class="session-title">' + escapeHtml(issue.title) + '</div>' +
'<div class="session-time">' + timeAgo + '</div>' +
'<div class="session-subtitle">' + escapeHtml(issue.body ? issue.body.slice(0, 100) : "") + '</div>' +
'<div class="session-chip">' + repoChip + '</div>' +
'<span class="session-status ' + statusClass + '">' + statusClass.replace(/-/g, " ") + '</span>' +
'</div>';
});
if (sessionList) sessionList.innerHTML = html;

sessionList.querySelectorAll(".session-item").forEach(function (item) {
item.addEventListener("click", function () {
selectSession(item);
});
});
})
.catch(function (err) {
if (sessionList) sessionList.innerHTML = '<div class="session-item loading">Failed to load sessions. Please try again later.</div>';
console.error(err);
});
}

function selectSession(item) {
sessionList.querySelectorAll(".session-item").forEach(function (i) { i.classList.remove("active"); });
item.classList.add("active");
var id = item.getAttribute("data-id");
var state = item.getAttribute("data-state");
sessionTitle.textContent = "Issue #" + id;
if (state === "closed") {
transcript.innerHTML = '<div class="empty-state"><p>Issue closed</p><p>This session is complete.</p></div>';
} else {
transcript.innerHTML = '<div class="empty-state"><p>Loading comments...</p></div>';
fetch("https://api.github.com/repos/syok-labs/syok-code-cli/issues/" + id + "/comments")
.then(function (res) {
if (res.status === 404) {
transcript.innerHTML = '<div class="empty-state"><p>Issue not found</p></div>';
return null;
}
return res.json();
})
.then(function (comments) {
if (!comments) return;
var html = "";
comments.forEach(function (comment) {
var isTool = comment.body.match(/^Ran command|Created PR|Opened PR|Updated PR/i);
if (isTool) {
html += '<div class="tool-row collapsed" data-id="' + comment.id + '">' +
'<div class="tool-row-header">' + escapeHtml(comment.body.split("\n")[0]) + '</div>' +
'<div class="tool-row-content">' + escapeHtml(comment.body) + '</div>' +
'</div>';
} else {
html += '<div class="comment-row">' +
'<div class="comment-author">' + escapeHtml(comment.user.login) + '</div>' +
'<div class="comment-body">' + escapeHtml(comment.body) + '</div>' +
'</div>';
}
});
transcript.innerHTML = html;

transcript.querySelectorAll(".tool-row").forEach(function (row) {
row.addEventListener("click", function () {
row.classList.toggle("collapsed");
});
});
})
.catch(function (err) {
transcript.innerHTML = '<div class="empty-state"><p>Failed to load comments</p></div>';
console.error(err);
});
}
}
});
})();

function escapeHtml(str) {
var div = document.createElement("div");
div.textContent = str;
return div.innerHTML;
}
