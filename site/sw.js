/* Syok Code service worker. Caches the app shell so the last page shows offline. */
var CACHE = "syok-code-v3";
var SHELL = ["app", "app.css", "app.js", "app-jobs.js", "header-adapter.js", "base.css", "base.js", "icon.svg", "manifest.webmanifest"];
var LATER = ["ide.html", "ide.css", "ide.js"];

self.addEventListener("install", function (e) {
  e.waitUntil(caches.open(CACHE).then(function (c) {
    return c.addAll(SHELL).then(function () {
      try {
        // These files may not exist yet: add one by one so a missing file never breaks install.
        return Promise.all(LATER.map(function (u) { return c.add(u).catch(function () {}); }));
      } catch (err) { return null; }
    });
  }).then(function () { return self.skipWaiting(); }));
});

self.addEventListener("activate", function (e) {
  e.waitUntil(caches.keys().then(function (keys) {
    return Promise.all(keys.filter(function (k) { return k !== CACHE; }).map(function (k) { return caches.delete(k); }));
  }).then(function () { return self.clients.claim(); }));
});

self.addEventListener("fetch", function (e) {
  var req = e.request;
  if (req.method !== "GET") return;
  var url = new URL(req.url);
  // Other addresses (for example the GitHub API) are never touched: they go straight to the network.
  if (url.origin !== self.location.origin) return;
  // Only Syok Code's own files are saved. The shared header and the account bridge live outside /syok-code/
  // and always come straight from the network.
  if (url.pathname.indexOf("/syok-code/") !== 0) return;

  if (req.mode === "navigate") {
    e.respondWith(fetch(req).then(function (res) {
      var copy = res.clone();
      caches.open(CACHE).then(function (c) { c.put(req, copy); });
      return res;
    }).catch(function () {
      return caches.match(req).then(function (hit) { return hit || caches.match("app"); });
    }));
    return;
  }

  // Newest file first, saved copy only when offline: a page never meets an older style or script file.
  e.respondWith(fetch(req).then(function (res) {
    if (res && res.ok) {
      var copy = res.clone();
      caches.open(CACHE).then(function (c) { c.put(req, copy); });
    }
    return res;
  }).catch(function () {
    return caches.match(req).then(function (hit) { return hit || Response.error(); });
  }));
});
