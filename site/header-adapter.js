/* Syok Code and the header every Syok tool shares (/syok-header.js).
 * That file exists only on Syok's own site. A copy of this page that runs anywhere else keeps its own top bar,
 * and nothing here asks for the file there. */
(function () {
  var wanted = window.SYOK_HEADER_URL || (/(^|\.)(syok-ai\.com|pages\.dev)$/.test(location.hostname) ? "/syok-header.js" : "");
  if (!wanted) return;
  var root = document.documentElement;
  root.classList.add("syh-wait"); // at once, so the old top bar never flashes
  var loaded = false, done = false;
  function fail() { root.classList.remove("syh-wait"); }
  function mount() {
    var page = window.SyokCodePage;
    if (done || !loaded || !page) return;
    done = true;
    try {
      page.handle = window.SyokHeader.mount({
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
      });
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
