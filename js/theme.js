/* Library - apply the saved colour theme before the page draws (avoids a flash). */
(function () {
  var t = (window.APP_CONFIG && window.APP_CONFIG.theme) || "dark";
  try { t = localStorage.getItem("library.theme") || t; } catch (e) { /* ignore */ }
  document.documentElement.dataset.theme = t;
})();
