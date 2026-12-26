/*
 * Library - translations.
 *
 * The texts of each language are in etc/lang/<code>.js (en-GB, pt-PT). Each file maps the
 * English text used in the code to the text shown on screen. Correct them in
 * Settings → Translation, or by editing those files.
 *
 *   T("Save")                         -> "Guardar"
 *   T("Delete {n} book(s)?", {n: 3})  -> "Apagar 3 livro(s)?"
 */
(function () {
  const cfg = window.APP_CONFIG || {};
  const data = window.APP_I18N = window.APP_I18N || {};
  const KEY = "library.lang";
  const NAMES = { "pt-PT": "Português", "en-GB": "English" };

  let lang = cfg.language || "pt-PT";
  try { lang = localStorage.getItem(KEY) || lang; } catch (e) { /* ignore */ }
  if (!data[lang]) lang = data["en-GB"] ? "en-GB" : Object.keys(data)[0] || "en-GB";
  document.documentElement.lang = lang.slice(0, 2);
  cfg.locale = lang;   // dates and numbers follow the language

  function T(s, vars) {
    const dict = data[lang] && data[lang].texts;
    let out = (dict && dict[s]) || s;
    if (vars) out = out.replace(/\{(\w+)\}/g, (m, k) => (k in vars ? vars[k] : m));
    return out;
  }

  // translate the fixed texts of a part of the page (text nodes and title/placeholder);
  // never used on book data, only on the page's own layout
  function translate(root) {
    const dict = data[lang] && data[lang].texts;
    if (!dict || !root) return;
    const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT, {
      acceptNode(n) {
        const p = n.parentElement;
        if (!p || p.closest("script,style,[data-no-t]")) return NodeFilter.FILTER_REJECT;
        return n.nodeValue.trim() ? NodeFilter.FILTER_ACCEPT : NodeFilter.FILTER_SKIP;
      }
    });
    const nodes = [];
    while (walker.nextNode()) nodes.push(walker.currentNode);
    for (const n of nodes) {
      const raw = n.nodeValue, key = raw.trim();
      if (dict[key]) n.nodeValue = raw.replace(key, dict[key]);
    }
    const els = root.querySelectorAll ? root.querySelectorAll("[title],[placeholder],[aria-label]") : [];
    for (const el of [root, ...els]) {
      if (!el.getAttribute || el.closest("[data-no-t]")) continue;
      for (const a of ["title", "placeholder", "aria-label"]) {
        const v = el.getAttribute(a);
        if (v && dict[v.trim()]) el.setAttribute(a, dict[v.trim()]);
      }
    }
  }

  function setLang(code) {
    try { localStorage.setItem(KEY, code); } catch (e) { /* ignore */ }
    location.reload();
  }

  window.T = T;
  window.I18N = {
    get lang() { return lang; },
    languages: () => Object.keys(data),
    name: code => (data[code] && data[code].name) || NAMES[code] || code,
    setLang, translate, data
  };

  // the page's title and its fixed texts, as soon as the page is parsed
  document.addEventListener("DOMContentLoaded", () => {
    // "Library · Collection": the first part is the name of the application (etc/config.js appName)
    const app = (window.APP_CONFIG && window.APP_CONFIG.appName) || "";
    document.title = document.title.split(" · ").map((p, i) => i === 0 && app ? T(app) : T(p)).join(" · ") + (window.GABO_VERSION ? ` · v${window.GABO_VERSION}` : "");
    translate(document.body);
  });
})();
