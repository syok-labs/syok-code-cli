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

    // Copy buttons
    document.querySelectorAll("[data-copy]").forEach(function (b) {
      b.addEventListener("click", function () {
        var text = b.getAttribute("data-copy");
        var done = function (msg) { b.textContent = msg; setTimeout(function () { b.textContent = "Copy"; }, 1600); };
        if (navigator.clipboard && navigator.clipboard.writeText) navigator.clipboard.writeText(text).then(function () { done("Copied"); }, function () { done("Select it"); });
        else done("Select it");
      });
    });

    // Tabs: with JavaScript off, every panel stays visible.
    var list = document.querySelector('[role="tablist"]');
    if (!list) return;
    var tabs = Array.prototype.slice.call(list.querySelectorAll('[role="tab"]'));
    list.hidden = false;
    function show(i, focus) {
      tabs.forEach(function (tab, j) {
        var on = i === j;
        tab.setAttribute("aria-selected", on ? "true" : "false");
        tab.tabIndex = on ? 0 : -1;
        var p = document.getElementById(tab.getAttribute("aria-controls"));
        if (p) p.hidden = !on;
      });
      if (focus) tabs[i].focus();
    }
    tabs.forEach(function (tab, i) {
      tab.addEventListener("click", function () { show(i, false); });
      tab.addEventListener("keydown", function (e) {
        var k = e.key, n = tabs.length;
        if (k === "ArrowRight" || k === "ArrowDown") { e.preventDefault(); show((i + 1) % n, true); }
        else if (k === "ArrowLeft" || k === "ArrowUp") { e.preventDefault(); show((i + n - 1) % n, true); }
        else if (k === "Home") { e.preventDefault(); show(0, true); }
        else if (k === "End") { e.preventDefault(); show(n - 1, true); }
      });
    });
    show(0, false);
  });
})();
