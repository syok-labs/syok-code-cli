/* Syok Code web app: what the job said on an issue, and the pull request for a branch it pushed.
 * Loaded before app.js. No network of its own: app.js hands over its json() (see prs below). */
(function () {
var MINE_KEY = "syok-code-mine"; // tasks started in this browser ("owner/name#number")
var MARK = "<!-- syok-code -->"; // the end of every comment the job writes

// ---------- what the job said in its comment (pure) ----------
function lastMatch(re, text) { var m, last = null; while ((m = re.exec(text))) last = m; return last; }
function validBranch(b) { return /^[A-Za-z0-9._\/-]{1,200}$/.test(b) && b.indexOf("..") < 0; }
function jobResult(body) {
var text = String(body || "").replace(/\r\n/g, "\n").split(MARK).join("").trim();
// The job's sentence comes after the AI's words, so the last one counts.
var m = lastMatch(/^I (?:(pushed) the changes to the branch `([^`\n]+)`, but could not open the pull request|opened a (?:draft )?pull request[^:\n]* with the changes: (\S+)|(committed) the changes to this pull request)/gm, text);
var branch = m && m[1] && validBranch(m[2]) ? m[2] : "";
var url = m && m[3] ? /^https:\/\/github\.com\/([A-Za-z0-9._-]+\/[A-Za-z0-9._-]+)\/pull\/(\d+)/.exec(m[3]) : null;
var lead = text.split("\n\n")[0], state = "answered";
if (/^(\*\*Not finished\*\*|Stopped(:| after ))/.test(lead) || /^\*\*NOT DONE:\*\*/m.test(text)) state = "unfinished";
else if (/^\*\*Project check failing\*\*/.test(lead) || /^\*\*The project check is still failing\*\*/m.test(text)) state = "tests";
else if (branch) state = "pushed";
else if (m && !m[1]) state = "pr";
else if (/^I (could not (finish|start|check out)|did not continue|made changes but could not save them)/m.test(text)) state = /reached its daily limit/.test(text) ? "limit" : "error";
return { state: state, branch: branch, pr: url ? { repo: url[1], number: Number(url[2]), url: url[0] } : null };
}
// Anyone can comment on a public repository: only the job's own account is believed.
function isBot(c) { return !!(c && c.user && c.user.login === "github-actions[bot]" && c.user.type === "Bot"); }
// The job's result in one comment, or null when the comment is not the job's.
function commentResult(c) {
if (!isBot(c)) return null;
var r = jobResult(c.body);
return String(c.body).indexOf(MARK) >= 0 || r.state !== "answered" ? r : null;
}
// Comments of the whole repository, newest first: the newest result of each issue.
function newestResults(comments) {
var out = {};
(Array.isArray(comments) ? comments : []).forEach(function (c) {
var m = /\/issues\/(\d+)$/.exec(String(c.issue_url)), r = m && commentResult(c);
if (r && !out[m[1]]) out[m[1]] = r;
});
return out;
}
function issueBadge(runStatus, result, issueState) {
if (runStatus === "queued") return { cls: "queued", text: "Queued" };
if (runStatus === "running") return { cls: "running", text: "Running" };
var said = result && {
pushed: { cls: "success", text: "Ready for review" },
pr: { cls: "success", text: "Succeeded" },
unfinished: { cls: "needs-input", text: "Not finished" },
tests: { cls: "needs-input", text: "Tests failing" },
limit: { cls: "needs-input", text: "Daily limit" },
error: { cls: "failed", text: "Failed" }
}[result.state];
if (said) return said;
if (runStatus === "failed") return { cls: "failed", text: "Failed" };
if (runStatus === "success") return { cls: "success", text: "Succeeded" };
return issueState === "open" ? { cls: "needs-input", text: "Open" } : { cls: "done", text: "Done" };
}
function compareUrl(repo, branch) { return "https://github.com/" + repo + "/compare/" + branch.split("/").map(encodeURIComponent).join("/") + "?expand=1"; }
// The pull request's text: the job's summary without the run log, code blocks, hidden notes and what follows "I pushed".
function prBody(comment, number) {
var t = String(comment || "").replace(/\r\n/g, "\n");
var cut = lastMatch(/^I pushed the changes to the branch `/gm, t);
if (cut) t = t.slice(0, cut.index);
t = t.replace(/<!--[\s\S]*?(-->|$)/g, "").replace(/<details[\s\S]*?(<\/details>|$)/gi, "").replace(/```[\s\S]*?(```|$)/g, "").replace(/\n{3,}/g, "\n\n").trim();
return t.slice(0, 3000) + "\n\nCloses #" + number + ".";
}

// ---------- the pull request for a pushed branch ----------
function mineList() { try { var l = JSON.parse(localStorage.getItem(MINE_KEY) || "[]"); return Array.isArray(l) ? l : []; } catch (e) { return []; } }
function add(box, tag, cls, text, href) {
var e = document.createElement(tag); e.className = cls; e.textContent = text;
if (href) { e.href = href; if (/^https:/.test(href)) { e.target = "_blank"; e.rel = "noopener noreferrer"; } }
box.appendChild(e); return e;
}
// net: { json, getToken, repo (the chosen repository, now), editorLink }, all from app.js.
function prs(net) {
var jobs = {}; // pull requests made on this page, by repository and branch
function buttons(box, found) {
add(box, "a", "btn ghost small", "Open pull request", found.url);
add(box, "a", "btn primary small", "Open in editor", net.editorLink(found.repo, found.number));
}
// The only place a pull request is made: in the chosen repository, from a branch of that same repository.
function create(repo, issue, branch, comment, draft) {
var base = "/repos/" + repo;
function existing() {
return net.json(base + "/pulls?state=all&head=" + encodeURIComponent(repo.split("/")[0] + ":" + branch)).then(function (list) {
return (Array.isArray(list) ? list : []).filter(function (p) {
var h = p.head || {};
return h.ref === branch && !!h.repo && String(h.repo.full_name).toLowerCase() === repo.toLowerCase();
})[0];
});
}
return existing().then(function (old) {
if (old) return old;
return net.json(base).then(function (info) {
if (repo !== net.repo()) throw new Error("The repository was changed, so no pull request was opened");
var pr = { title: issue.title, head: branch, base: info.default_branch, body: prBody(comment, issue.number), draft: draft };
return net.json(base + "/pulls", { method: "POST", body: JSON.stringify(pr) }).catch(function (e) {
if (e.status !== 422) throw e;
return existing().then(function (p) { if (p) return p; throw e; }); // someone else was first
});
});
}).then(function (p) { var n = Number(p.number); return { repo: repo, number: n, url: "https://github.com/" + repo + "/pull/" + n }; });
}
return {
// The last comment that pushed a branch without a pull request; newest: nothing from the job came after it.
waiting: function (comments) {
var waiting = null, newest = null;
comments.forEach(function (c) { var r = commentResult(c); if (!r) return; newest = c; if (r.branch) waiting = { comment: c, result: r }; });
if (waiting) waiting.newest = waiting.comment === newest;
return waiting;
},
// A link in the job's own comment to another repository gets no buttons.
foreign: function (c, found, repo) { return isBot(c) && found.repo.toLowerCase() !== repo.toLowerCase(); },
started: function (repo, n) { try { localStorage.setItem(MINE_KEY, JSON.stringify(mineList().concat(repo + "#" + n).slice(-50))); } catch (e) {} },
reset: function () { jobs = {}; },
// Opens by itself only for a task started here, finished, with nothing from the job after it.
box: function (repo, issue, waiting) {
var branch = waiting.result.branch, st = waiting.result.state, key = repo + " " + branch;
var box = document.createElement("div"); box.className = "tool-actions";
if (!net.getToken()) { add(box, "a", "btn primary small", "Open pull request on GitHub", compareUrl(repo, branch)); return box; }
var btn = add(box, "button", "btn primary small", "Create pull request"), note = add(box, "p", "note", "");
btn.type = "button";
function show() {
btn.disabled = true; note.textContent = "Opening the pull request...";
jobs[key].then(function (found) {
box.innerHTML = ""; buttons(box, found);
add(box, "p", "note", "Pull request #" + found.number + " opened.");
}, function (e) {
btn.disabled = false;
note.textContent = (e.status === 403 || e.status === 404 ? 'Your token may not open pull requests here. It needs "Pull requests: Read and write"' : e.message) + ". You can also open it yourself: ";
add(note, "a", "", "compare page on GitHub", compareUrl(repo, branch));
});
}
function start() { jobs[key] = create(repo, issue, branch, waiting.comment.body, st !== "pushed"); show(); }
btn.addEventListener("click", start);
if (jobs[key]) show();
else if (waiting.newest && st === "pushed" && branch.indexOf("syok/issue-" + issue.number + "-") === 0 && mineList().indexOf(repo + "#" + issue.number) >= 0) start();
return box;
}
};
}

var lib = { jobResult: jobResult, commentResult: commentResult, newestResults: newestResults, issueBadge: issueBadge, compareUrl: compareUrl, prBody: prBody, prs: prs };
if (typeof window !== "undefined") window.SyokJobs = lib;
if (typeof module !== "undefined") module.exports = lib;
})();
