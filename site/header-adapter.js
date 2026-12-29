/* Syok Code and the header every Syok tool shares (/syok-header.js).
 * That file exists only on Syok's own site. A copy of this page that runs anywhere else keeps its own top bar,
 * and nothing here asks for the file there. */
(function () {
  var own = /(^|\.)(syok-ai\.com|pages\.dev)$/.test(location.hostname);
  // another host may supply its own engine for this page (app.js loads it and falls back if it cannot run)
  if (own) window.SYOK_CODE_ENGINE = window.SYOK_CODE_ENGINE || "/app/code-kiro.js";
  var wanted = window.SYOK_HEADER_URL || (own ? "/syok-header.js" : "");
  if (!wanted) return;
  var root = document.documentElement;
  root.classList.add("syh-wait"); // at once, so the old top bar never flashes
  var loaded = false, done = false;
  function fail() { root.classList.remove("syh-wait"); }
  setTimeout(fail, 7000); // a very slow header or engine must never leave the page empty; a late header still mounts
  function mount() {
    var page = window.SyokCodePage;
    if (done || !loaded || !page) return;
    done = true;
    try {
      var opts = {
        tool: "code", name: "Code",
        theme: page.theme, path: page.path, pane: page.pane, busy: page.busy, search: page.search,
        // the header's own names are used on its own elements, so this page's colours are passed under other names
        vars: { bg: "var(--h-bg)", side: "var(--h-side)", tx: "var(--h-tx)", mu: "var(--h-mu)", ln: "var(--h-ln)", l2: "var(--h-ln)", bt: "var(--h-bt)", btx: "var(--h-btx)" },
        // what the old top bar and the footer linked to
        help: [
          { label: "Web app guide", href: "/syok-code/docs/surfaces/web-app" },
          { label: "Syok Code home", href: "/syok-code/" },
          { label: "GitHub", href: "https://github.com/syok-labs/syok-code-cli" },
          { label: "Terms", href: "/terms-of-service" },
          { label: "Privacy", href: "/privacy-policy" },
          { label: "Acceptable use", href: "/acceptable-use" }
        ]
      };
      if (page.bridge) opts.bridge = page.bridge; // set by an engine that has its own
      page.handle = window.SyokHeader.mount(opts);
      root.classList.remove("syh-wait");
    } catch (e) { fail(); }
  }
  var tag = document.createElement("script");
  tag.src = wanted;
  tag.onload = function () { loaded = true; mount(); };
  tag.onerror = fail;
  document.head.appendChild(tag);
  window.addEventListener("syok-code-page", mount);
})();
