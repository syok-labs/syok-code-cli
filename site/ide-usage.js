/* Syok Code's editor on Syok's own site: the time a signed-in person spends here counts as time in Syok Code (/syok-header.js).
 * It draws nothing and sends only the tool's name and seconds. A copy of this page that runs anywhere else asks for nothing. */
(function () {
  var wanted = window.SYOK_HEADER_URL || (/(^|\.)(syok-ai\.com|pages\.dev)$/.test(location.hostname) ? "/syok-header.js" : "");
  if (!wanted) return;
  var tag = document.createElement("script");
  tag.src = wanted;
  tag.onload = function () { if (window.SyokHeader && window.SyokHeader.track) window.SyokHeader.track("code"); };
  document.head.appendChild(tag);
})();
