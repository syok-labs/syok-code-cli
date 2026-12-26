(function () {
  var root = document.documentElement;
  var KEY = "syok-code-theme";
  function saved() { try { return localStorage.getItem(KEY); } catch (e) { return null; } }
  function store(v) { try { if (v) localStorage.setItem(KEY, v); else localStorage.removeItem(KEY); } catch (e) {} }
  function apply(m) {
    if (m === "light" || m === "dark") root.setAttribute("data-theme", m); else root.removeAttribute("data-theme");
    document.querySelectorAll("[data-theme-set]").forEach(function (b) {
      b.setAttribute("aria-pressed", String(b.getAttribute("data-theme-set") === (m === "light" || m === "dark" ? m : "system")));
    });
  }
  var s = saved();
  if (s === "light" || s === "dark") root.setAttribute("data-theme", s);
  root.classList.add("js");

  document.addEventListener("DOMContentLoaded", function () {
    apply(s);
    document.querySelectorAll("[data-theme-set]").forEach(function (b) {
      b.addEventListener("click", function () {
        var m = b.getAttribute("data-theme-set");
        store(m === "system" ? null : m);
        apply(m);
      });
    });

    // Top bar: mobile menu and dropdowns
    var bar = document.querySelector(".bar"), mb = document.getElementById("menu-btn");
    if (mb && bar) mb.addEventListener("click", function () {
      var o = bar.classList.toggle("open");
      mb.setAttribute("aria-expanded", String(o));
    });
    document.querySelectorAll(".dd > button").forEach(function (b) {
      b.addEventListener("click", function () {
        var li = b.parentNode, o = !li.classList.contains("open");
        closeMenus();
        li.classList.toggle("open", o);
        b.setAttribute("aria-expanded", String(o));
      });
    });
    function closeMenus() {
      document.querySelectorAll(".dd.open").forEach(function (d) { d.classList.remove("open"); d.querySelector("button").setAttribute("aria-expanded", "false"); });
    }
    function closeAll() {
      closeMenus();
      if (bar && mb) { bar.classList.remove("open"); mb.setAttribute("aria-expanded", "false"); }
    }
    document.addEventListener("click", function (e) {
      if (!e.target.closest(".bar") || e.target.closest(".menu a")) closeAll();
    });
    document.addEventListener("keydown", function (e) { if (e.key === "Escape") closeAll(); });

    // Plans pop-up: reads the plans from the pricing page, so there is one place with prices.
    document.querySelectorAll("a[data-plans]").forEach(function (a) {
      a.addEventListener("click", function (e) {
        if (e.ctrlKey || e.metaKey || e.shiftKey || e.button || document.getElementById("plans") || !window.HTMLDialogElement) return;
        e.preventDefault();
        fetch(a.href).then(function (r) { if (!r.ok) throw 0; return r.text(); }).then(function (t) {
          var p = new DOMParser().parseFromString(t, "text/html").getElementById("plans");
          if (!p) throw 0;
          var d = document.createElement("dialog");
          d.className = "pop"; d.setAttribute("aria-labelledby", "pop-t");
          d.innerHTML = '<div class="pop-h"><h2 id="pop-t">Syok plans</h2><button class="ib" type="button" aria-label="Close">&#10005;</button></div>';
          d.appendChild(document.importNode(p, true));
          d.insertAdjacentHTML("beforeend", '<a class="more" href="/syok-code/pricing">See the full pricing page &gt;</a>');
          d.addEventListener("click", function (ev) { if (ev.target === d || ev.target.closest(".pop-h button")) d.close(); });
          d.addEventListener("close", function () { d.remove(); a.focus(); });
          document.body.appendChild(d); d.showModal();
        }).catch(function () { location.href = a.href; });
      });
    });

    // Copy buttons
    document.querySelectorAll("[data-copy]").forEach(function (b) {
      var label = b.textContent;
      b.addEventListener("click", function () {
        var done = function (msg) { b.textContent = msg; setTimeout(function () { b.textContent = label; }, 1600); };
        if (navigator.clipboard && navigator.clipboard.writeText) navigator.clipboard.writeText(b.getAttribute("data-copy")).then(function () { done("Copied"); }, function () { done("Select it"); });
        else done("Select it");
      });
    });

    // Tabs: with JavaScript off, every panel stays visible.
    document.querySelectorAll('[role="tablist"]').forEach(function (list) {
      var tabs = Array.prototype.slice.call(list.querySelectorAll('[role="tab"]'));
      list.hidden = false;
      function show(i, focus) {
        tabs.forEach(function (tab, j) {
          var on = i === j;
          tab.setAttribute("aria-selected", on ? "true" : "false");
          tab.tabIndex = on ? 0 : -1;
          var p = document.getElementById(tab.getAttribute("aria-controls"));
          if (p) p.classList.toggle("off", !on);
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
  });
})();
