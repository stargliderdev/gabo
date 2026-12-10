/*
 * Library - functions shared by all pages.
 */
window.App = (() => {
  const cfg = window.APP_CONFIG;
  const F = window.APP_FIELDS;

  const PAGES = [
    { href: "index.html",    label: "Collection" },
    { href: "stats.html",    label: "Statistics" },
    { href: "storage.html",  label: "Storage" },
    { href: "tables.html",   label: "Lists" },
    { href: "settings.html", label: "Settings" }
  ];

  /* ---------- theme ---------- */
  const THEME_KEY = "library.theme";
  function getTheme() {
    try { return localStorage.getItem(THEME_KEY) || cfg.theme || "dark"; } catch { return cfg.theme || "dark"; }
  }
  function setTheme(t) {
    document.documentElement.dataset.theme = t;
    try { localStorage.setItem(THEME_KEY, t); } catch { /* ignore */ }
    const b = document.getElementById("themeToggle");
    if (b) {
      b.textContent = t === "light" ? "☾" : "☀";
      b.title = t === "light" ? T("Switch to the dark theme") : T("Switch to the light theme");
    }
  }
  document.documentElement.dataset.theme = getTheme();

  const $ = (sel, root = document) => root.querySelector(sel);
  const $$ = (sel, root = document) => [...root.querySelectorAll(sel)];

  const esc = s => (s ?? "").toString()
    .replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;").replace(/'/g, "&#39;");

  // lower case without accents, for searching
  const norm = s => (s ?? "").toString().normalize("NFD").replace(/[̀-ͯ]/g, "").toLowerCase();

  const collator = new Intl.Collator(cfg.sortLocale || cfg.locale, { sensitivity: "base", numeric: true });
  const cmp = (a, b) => collator.compare((a ?? "").toString(), (b ?? "").toString());

  const fieldByCol = Object.fromEntries(F.fields.map(f => [f.col, f]));
  const label = col => T((fieldByCol[col] && fieldByCol[col].label) || F.extraLabels[col] || col);

  const splitTags = s => (s || "").split("|").map(t => t.trim()).filter(Boolean);

  function nowStamp() {
    const d = new Date(), p = n => String(n).padStart(2, "0");
    return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}:${p(d.getSeconds())}`;
  }

  function fmtDate(s) {
    if (!s) return "";
    const d = new Date(String(s).replace(" ", "T"));
    return isNaN(d) ? String(s) : d.toLocaleString(cfg.locale, { dateStyle: "short", timeStyle: "short" });
  }

  function fileStamp() { return nowStamp().replace(/[-: ]/g, "").replace(/^(\d{8})/, "$1-"); }

  /* ---------- user interface ---------- */

  // messages go to the status bar at the bottom of the window (and to the footer of an open
  // window, like the book form). They stay until the next message; the last ones are listed
  // when the bar is clicked.
  const history = [];

  function statusBar() {
    let bar = $("#statusbar");
    if (bar) return bar;
    bar = document.createElement("footer");
    bar.id = "statusbar";
    bar.className = "statusbar";
    bar.innerHTML = `<span class="sb-dot"></span><span class="sb-msg"></span><span class="sb-time"></span>
      <button type="button" class="sb-close" title="${T("Close")}">×</button><ul class="sb-history" hidden></ul>`;
    document.body.appendChild(bar);
    $(".sb-close", bar).addEventListener("click", e => { e.stopPropagation(); bar.className = "statusbar"; $(".sb-msg", bar).textContent = ""; $(".sb-time", bar).textContent = ""; });
    bar.addEventListener("click", e => {
      if (e.target.closest(".sb-history")) return;
      const h = $(".sb-history", bar);
      h.hidden = !h.hidden || !history.length;
      h.innerHTML = history.slice().reverse().map(m => `<li class="${m.kind}"><span>${esc(m.time)}</span> ${esc(m.msg)}</li>`).join("");
    });
    document.addEventListener("click", e => { if (!e.target.closest("#statusbar")) $(".sb-history", bar).hidden = true; });
    return bar;
  }

  function toast(msg, kind = "") {
    const bar = statusBar();
    const time = new Date().toLocaleTimeString(cfg.locale, { hour: "2-digit", minute: "2-digit", second: "2-digit" });
    history.push({ msg, kind, time });
    if (history.length > 30) history.shift();
    bar.className = "statusbar show " + kind;
    $(".sb-msg", bar).textContent = msg;
    $(".sb-time", bar).textContent = time;
    // also inside an open window (dialogs cover the page)
    for (const el of document.querySelectorAll("dialog[open] .dlg-status")) {
      el.className = "dlg-status " + kind;
      el.textContent = msg;
    }
  }


  function download(name, data, type = "application/octet-stream") {
    const blob = data instanceof Blob ? data : new Blob([data], { type });
    const a = document.createElement("a");
    a.href = URL.createObjectURL(blob);
    a.download = name;
    document.body.appendChild(a);
    a.click();
    setTimeout(() => { URL.revokeObjectURL(a.href); a.remove(); }, 1000);
  }

  function toCsv(rows, cols) {
    const sep = cfg.csvSeparator || ";";
    const cell = v => {
      const s = v == null ? "" : String(v);
      return /["\n\r]/.test(s) || s.includes(sep) ? '"' + s.replace(/"/g, '""') + '"' : s;
    };
    const lines = [cols.map(c => cell(label(c))).join(sep)];
    for (const r of rows) lines.push(cols.map(c => cell(r[c])).join(sep));
    return "﻿" + lines.join("\r\n");
  }

  function renderTopbar() {
    const bar = $("#topbar");
    if (!bar) return;
    const here = location.pathname.split("/").pop() || "index.html";
    bar.innerHTML = `
      <a class="brand" href="index.html"><img class="logo logo-dark" src="img/bee-dark.png" alt=""><img class="logo logo-light" src="img/bee.png" alt=""><span id="brandName">${brandHtml(T(cfg.appName))}</span></a>
      <nav>${PAGES.map(p => `<a href="${p.href}" class="${p.href === here ? "active" : ""}">${T(p.label)}</a>`).join("")}</nav>
      <span class="spacer"></span>
      <button id="backupBtn" class="btn small icon-btn backup-btn" type="button" hidden aria-label="${T("Make a backup")}"><svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><ellipse cx="12" cy="5.5" rx="7.5" ry="2.8"/><path d="M4.5 5.5v6c0 1.5 3.4 2.8 7.5 2.8"/><path d="M19.5 5.5V10"/><path d="M4.5 11.5v6c0 1.5 3.4 2.8 7.5 2.8"/><path d="M18 13v7"/><path d="M15 17l3 3 3-3"/></svg></button>
      <select id="dbSwitch" class="db-switch" title="Database" hidden></select>
      <span id="storeStatus" class="pill" title=""></span>
      <button id="langToggle" class="theme-btn lang-btn" type="button"></button>
      <button id="powerBtn" class="theme-btn power-btn" type="button" hidden title="${T("Stop the server and close")}" aria-label="${T("Stop the server and close")}"><svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" aria-hidden="true"><path d="M12 3v8"/><path d="M6.6 6.6a8 8 0 1 0 10.8 0"/></svg></button>
      <button id="themeToggle" class="theme-btn" type="button"></button>`;
    renderLangSwitch();
    setTheme(getTheme());
    $("#themeToggle").addEventListener("click", () => setTheme(getTheme() === "light" ? "dark" : "light"));
  }

  /* ---- backup button in the top bar: flashes once a book has changed after the last backup;
     a click makes the backup as set in Settings -> Backup (database file and covers) ---- */
  function setBackupPending(on) {
    const b = $("#backupBtn");
    if (!b) return;
    b.classList.toggle("pending", !!on);
    b.title = on ? T("There are changes without a backup: click to make one now (as set in Settings)")
      : T("Make a backup now (as set in Settings)");
  }

  async function wireBackupButton() {
    const b = $("#backupBtn");
    if (!b || Store.mode !== "server") return;
    b.hidden = false;
    setBackupPending(false);
    try {
      const r = await fetch(Store.apiUrl("api/backup/status"), { cache: "no-store" });
      if (r.ok) setBackupPending((await r.json()).pending);
    } catch { /* older server */ }
    document.addEventListener("store:saved", () => setBackupPending(true));
    b.addEventListener("click", async () => {
      if (b.classList.contains("busy")) return;
      b.classList.add("busy");
      toast(T("Making the backup…"));
      try {
        const r = await fetch(Store.apiUrl(`api/backup?name=${encodeURIComponent(Store.name)}&covers=1&target=auto`), { method: "POST" });
        const j = await r.json();
        if (!r.ok) throw new Error(j.error || r.status);
        setBackupPending(false);
        const size = (j.size / 1024 / 1024).toLocaleString(cfg.locale, { maximumFractionDigits: 1 }) + " MB";
        toast(j.ftp ? T("Backup sent to the FTP server.") : T("Backup saved."), "ok");
        await messageBox(T("Backup finished"), `<dl class="info">
          <dt>${T("Contents")}</dt><dd>${esc(T("Database file and covers"))}</dd>
          <dt>${T("Stored")}</dt><dd>${j.kept ? `<code>${esc(j.file)}</code><br><span class="muted">${size}</span>`
            : `<span class="muted">${T("not kept here (FTP server only)")} · ${size}</span>`}</dd>
          <dt>${T("Sent")}</dt><dd>${j.ftp ? `<code>ftp://${esc(j.ftp)}</code>` : `<span class="muted">${T("not sent (only stored)")}</span>`}</dd>
        </dl>`);
      } catch (e) {
        toast(T("Backup failed: {error}", { error: e.message }), "error");
        await messageBox(T("Backup failed"), `<p class="error-text">${esc(e.message)}</p>`);
      } finally { b.classList.remove("busy"); }
    });
  }

  // "Gabo - Gestão de Coleções": the name in bold, what follows the dash smaller
  function brandHtml(name) {
    const m = String(name || "").match(/^(.+?)\s+[-–—]\s+(.+)$/);
    return m ? `${esc(m[1])}<small class="brand-sub">${esc(m[2])}</small>` : esc(name);
  }

  async function updateStatus() {
    const el = $("#storeStatus");
    if (!el) return;
    if (Store.mode === "server") {
      el.className = "pill ok";
      el.textContent = T("Saved");
      el.title = T("Changes are written to {file} by the local server.", { file: `${Store.folder}/${Store.name}` });
      return;
    }
    if (!Store.persistent) {
      el.className = "pill error";
      el.textContent = T("Not saved");
      el.title = T("This browser does not allow saving here. Export the database in Settings.");
      return;
    }
    const st = await Store.browserState();
    if (st && st.dirty) {
      el.className = "pill warn";
      el.innerHTML = `<a href="settings.html">${T("Changes not exported")}</a>`;
      el.title = T("Changes are saved in this browser. Export the database to get a copy of the file.");
    } else {
      el.className = "pill";
      el.textContent = T("Saved in browser");
      el.title = T("Changes are saved in this browser.");
    }
  }

  function overlay(html) {
    let o = $("#overlay");
    if (!o) { o = document.createElement("div"); o.id = "overlay"; document.body.appendChild(o); }
    o.innerHTML = `<div class="card">${html}</div>`;
    I18N.translate(o);
    o.hidden = false;
    return o;
  }
  function hideOverlay() { const o = $("#overlay"); if (o) o.hidden = true; }

  // local server, but the open database's file is not on this computer
  async function showMissingScreen() {
    let list = { databases: [] };
    try { list = await databases(); } catch { /* old server */ }
    const others = list.databases.filter(d => d.exists && !d.active);
    const o = overlay(`
      <h2>${T("Database not found")}</h2>
      <p>${T("The file of the database \"{db}\" is not on this computer:", { db: esc(Store.alias) })}<br><code>${esc(Store.folder)}/${esc(Store.name)}</code></p>
      <p class="muted">${T("The list of databases was probably made on another computer. Open another database, then fix the path in Settings → Databases (remove it and add it again).")}</p>
      <div class="buttons center">${others.map(d =>
        `<button class="btn ${others[0] === d ? "primary" : ""}" data-db="${esc(d.alias)}">${T("Open")} ${esc(d.alias)}</button>`).join("") ||
        `<span class="muted">${T("No other database is available.")}</span>`}</div>`);
    o.querySelectorAll("button[data-db]").forEach(b => b.addEventListener("click", async () => {
      try { await switchDatabase(b.dataset.db); } catch (e) { toast(e.message, "error"); }
    }));
  }

  function showOpenScreen() {
    if (Store.mode === "server") return showMissingScreen();
    const o = overlay(`
      <h2>${T("Open database")}</h2>
      <p>${T("No database was found. Choose the file {file} (or another Library SQLite file).", { file: `<code>${esc(Store.name)}</code>` })}</p>
      <p class="muted">${T("Tip: start with start.command (Mac) or start.bat (Windows) to read and write directly in the db/ folder.")}</p>
      <label class="btn primary">${T("Choose file…")}<input type="file" accept=".sqlite3,.sqlite,.db" hidden></label>`);
    $("input[type=file]", o).addEventListener("change", async e => {
      const file = e.target.files[0];
      if (!file) return;
      try {
        await Store.replaceWith(new Uint8Array(await file.arrayBuffer()));
        location.reload();
      } catch (err) { toast(err.message, "error"); }
    });
  }

  function showError(err) {
    console.error(err);
    overlay(`<h2>${T("Error")}</h2><p>${esc(err.message || err)}</p>
      <button class="btn" onclick="location.reload()">${T("Try again")}</button>`);
  }

  /* ---------- message window ---------- */

  // a window in the page (instead of the browser's alert); html is trusted markup
  function messageBox(title, html, kind = "") {
    return new Promise(res => {
      const d = document.createElement("dialog");
      d.className = "small-dlg msg-dlg " + kind;
      d.innerHTML = `<h3>${esc(title)}</h3><div class="msg-body">${html}</div>
        <div class="dlg-foot"><span class="spacer"></span><button type="button" class="btn primary small">${T("OK")}</button></div>`;
      document.body.appendChild(d);
      const close = () => { d.close(); d.remove(); res(); };
      d.querySelector("button").addEventListener("click", close);
      d.addEventListener("cancel", e => { e.preventDefault(); close(); });
      d.showModal();
      d.querySelector("button").focus();
    });
  }

  /* ---------- stop the local server ---------- */

  function renderPower() {
    const b = $("#powerBtn");
    if (!b || Store.mode !== "server") return;
    b.hidden = false;
    b.onclick = async () => {
      const open = document.querySelector("dialog[open]");
      const msg = T("Stop the Library server and close this tab?") + "\n\n" +
        (open ? T("A window is open in this page: unsaved changes are lost.") + "\n\n" : "") +
        T("Other tabs of the Library stop working too. Start it again with start.command (Mac) or start.bat (Windows).");
      if (!confirm(msg)) return;
      try { await fetch("api/shutdown", { method: "POST" }); } catch { /* already stopped */ }
      overlay(`<h2>${T("The Library server was stopped.")}</h2><p class="muted">${T("You can close this tab.")}</p>`);
      window.close();   // only works for tabs opened by a script; otherwise the message stays
    };
  }

  /* ---------- language switch ---------- */

  function renderLangSwitch() {
    const b = $("#langToggle");
    if (!b) return;
    const langs = I18N.languages();
    const next = langs[(langs.indexOf(I18N.lang) + 1) % langs.length];
    b.textContent = I18N.lang.slice(0, 2).toUpperCase();
    b.title = T("Language: {lang}. Click for {next}.", { lang: I18N.name(I18N.lang), next: I18N.name(next) });
    b.hidden = langs.length < 2;
    b.onclick = () => {
      if (document.querySelector("dialog[open]") && !confirm(T("A window is open in this page. Change the language anyway? Unsaved changes are lost."))) return;
      I18N.setLang(next);
    };
  }

  /* ---------- database switcher (local server, etc/databases.json) ---------- */

  async function databases() {
    const r = await fetch("api/databases", { cache: "no-store" });
    if (!r.ok) throw new Error(T("the server does not support several databases (restart it)"));
    return r.json();
  }

  async function switchDatabase(alias) {
    const r = await fetch("api/databases", { method: "POST", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ action: "switch", alias }) });
    const j = await r.json();
    if (!r.ok) throw new Error(j.error || r.status);
    // open the page without the current filter in the address: the other database brings
    // back its own last filter (params LAST_FILTER)
    location.href = location.pathname;
  }

  async function renderDbSwitch() {
    const sel = $("#dbSwitch");
    if (!sel || Store.mode !== "server") return;
    let list;
    try { list = await databases(); } catch { return; }
    sel.innerHTML = list.databases.map(d =>
      `<option value="${esc(d.alias)}" ${d.active ? "selected" : ""} ${d.exists ? "" : "disabled"}>${esc(d.alias)}` +
      `${d.books != null ? ` (${d.books})` : d.exists ? "" : ` (${T("missing")})`}</option>`).join("") +
      `<option value="__manage">${T("Manage databases…")}</option>`;
    sel.title = T("Database");
    sel.hidden = false;
    sel.onchange = async () => {
      const v = sel.value;
      if (v === "__manage") { location.href = "settings.html#databases"; return; }
      const ed = document.querySelector("dialog[open]");
      if (ed && !confirm(T("A window is open in this page. Switch database anyway? Unsaved changes are lost."))) {
        sel.value = Store.alias;
        return;
      }
      try { await switchDatabase(v); } catch (e) { toast(T("Cannot switch: {error}", { error: e.message }), "error"); sel.value = Store.alias; }
    };
  }

  async function boot(pageInit) {
    renderTopbar();
    overlay(`<div class="spinner"></div><p>${T("Opening the database…")}</p>`);
    try {
      const st = await Store.init();
      if (!st.loaded) { showOpenScreen(); return; }
      await pageInit();
      hideOverlay();
      renderDbSwitch();
      renderPower();
      updateStatus();
      wireBackupButton();
      document.addEventListener("store:saved", updateStatus);
    } catch (e) { showError(e); }
  }

  // save and report errors consistently
  async function commit(okMsg) {
    try {
      await Store.save();
      if (okMsg) toast(okMsg, "ok");
      return true;
    } catch (e) {
      toast(e.message, "error");
      if (e instanceof Store.ConflictError) setTimeout(() => { if (confirm(e.message + "\n\n" + T("Reload now?"))) location.reload(); }, 50);
      return false;
    }
  }

  function lookupValues(col) {
    const L = F.lookups[col];
    if (!L) return [];
    const order = L.order ? `${L.order}, ` : "";
    return Store.q(`SELECT ${L.name} AS v FROM ${L.table} WHERE ${L.name} <> '' ORDER BY ${order}${L.name} COLLATE NOCASE`)
      .map(r => r.v);
  }


  /* ---- suggestion lists: every <input list="…"> gets this list instead of the browser's own
     (which cannot be styled). The options still come from the <datalist>. ---- */
  const combo = { input: null, ul: null, items: [], on: -1 };

  function comboOptions(inp) {
    const dl = document.getElementById(inp.dataset.list);
    return dl ? [...dl.options].map(o => o.value).filter(Boolean) : [];
  }

  function comboOpen(inp, showAll) {
    const all = comboOptions(inp);
    const q = norm(inp.value.trim());
    let items = all;
    if (q && !(showAll && all.some(v => norm(v) === q))) {
      const starts = [], has = [];
      for (const v of all) { const n = norm(v); if (n.startsWith(q)) starts.push(v); else if (n.includes(q)) has.push(v); }
      items = starts.concat(has);
    }
    if (!items.length || (items.length === 1 && norm(items[0]) === q && !showAll)) return comboClose();
    if (!combo.ul) {
      combo.ul = document.createElement("ul");
      combo.ul.className = "combo-list";
      combo.ul.setAttribute("role", "listbox");
      combo.ul.addEventListener("mousedown", e => e.preventDefault());   // keep the focus in the field
      combo.ul.addEventListener("click", e => { const li = e.target.closest("li[data-i]"); if (li) comboPick(+li.dataset.i); });
    }
    // inside the open dialog (top layer), otherwise in the page
    (inp.closest("dialog") || document.body).appendChild(combo.ul);
    combo.input = inp;
    combo.items = items.slice(0, 300);
    const cur = combo.items.findIndex(v => norm(v) === q);
    combo.on = cur;
    const mark = v => {
      if (!q) return esc(v);
      const i = norm(v).indexOf(q);
      return i < 0 ? esc(v) : esc(v.slice(0, i)) + "<b>" + esc(v.slice(i, i + q.length)) + "</b>" + esc(v.slice(i + q.length));
    };
    combo.ul.innerHTML = combo.items.map((v, i) => `<li data-i="${i}" role="option"${i === cur ? ' class="on"' : ""}>${mark(v)}</li>`).join("")
      + (items.length > combo.items.length ? `<li class="more">… ${items.length - combo.items.length}</li>` : "");
    comboPlace();
    if (cur >= 0) combo.ul.children[cur].scrollIntoView({ block: "nearest" });
  }

  function comboPlace() {
    if (!combo.input || !combo.ul) return;
    const r = combo.input.getBoundingClientRect();
    const below = innerHeight - r.bottom, h = Math.min(280, combo.ul.scrollHeight + 4);
    combo.ul.style.left = r.left + "px";
    combo.ul.style.minWidth = r.width + "px";
    combo.ul.style.maxWidth = Math.max(r.width, 420) + "px";
    if (below < h + 8 && r.top > below) { combo.ul.style.top = ""; combo.ul.style.bottom = (innerHeight - r.top + 2) + "px"; }
    else { combo.ul.style.bottom = ""; combo.ul.style.top = (r.bottom + 2) + "px"; }
  }

  function comboClose() {
    if (combo.ul) combo.ul.remove();
    combo.input = null; combo.items = []; combo.on = -1;
  }

  function comboMove(d) {
    if (!combo.items.length) return;
    const lis = combo.ul.querySelectorAll("li[data-i]");
    if (lis[combo.on]) lis[combo.on].classList.remove("on");
    combo.on = (combo.on + d + combo.items.length) % combo.items.length;
    lis[combo.on].classList.add("on");
    lis[combo.on].scrollIntoView({ block: "nearest" });
  }

  function comboPick(i) {
    const inp = combo.input, v = combo.items[i];
    if (!inp || v == null) return;
    inp.value = v;
    comboClose();
    inp.dispatchEvent(new Event("input", { bubbles: true }));
    inp.dispatchEvent(new Event("change", { bubbles: true }));
  }

  function comboTake(inp) {
    // the browser's own list off, ours on
    if (inp && inp.tagName === "INPUT" && inp.hasAttribute("list")) {
      inp.dataset.list = inp.getAttribute("list");
      inp.removeAttribute("list");
      inp.setAttribute("autocomplete", "off");
      inp.classList.add("combo");
    }
    return inp && inp.dataset && inp.dataset.list ? inp : null;
  }

  document.addEventListener("focusin", e => { comboTake(e.target); });
  document.addEventListener("mousedown", e => {
    const inp = comboTake(e.target);
    if (!inp) { if (combo.ul && !combo.ul.contains(e.target)) comboClose(); return; }
    // a click on the arrow (right edge) or in an empty field opens the whole list
    const r = inp.getBoundingClientRect();
    if (combo.input === inp && e.clientX > r.right - 28) { comboClose(); return; }
    setTimeout(() => comboOpen(inp, true), 0);
  });
  document.addEventListener("input", e => { if (e.target.dataset && e.target.dataset.list && e.isTrusted) comboOpen(e.target, false); });
  document.addEventListener("focusout", e => { if (e.target === combo.input) setTimeout(() => { if (document.activeElement !== combo.input) comboClose(); }, 100); });
  document.addEventListener("keydown", e => {
    const inp = e.target;
    if (!inp.dataset || !inp.dataset.list) return;
    if (e.key === "ArrowDown" || e.key === "ArrowUp") {
      if (combo.input !== inp) { comboOpen(inp, true); }
      else comboMove(e.key === "ArrowDown" ? 1 : -1);
      e.preventDefault();
    } else if (e.key === "Enter" && combo.input === inp && combo.on >= 0) {
      e.preventDefault(); e.stopImmediatePropagation();
      comboPick(combo.on);
    } else if (e.key === "Escape" && combo.input === inp) {
      e.preventDefault(); e.stopPropagation();
      comboClose();
    } else if (e.key === "Tab") comboClose();
  }, true);
  addEventListener("resize", comboClose);
  document.addEventListener("scroll", e => { if (combo.ul && !combo.ul.contains(e.target)) comboClose(); }, true);


  /* ---- file browser in the page (the local server lists the folders of this computer):
     mode "open" = an existing database file, "new" = a folder and a new file name,
     "folder" = a folder. opts.start = folder to start in. ---- */
  let fsState = null;

  function fsDialog() {
    let d = document.getElementById("fsDlg");
    if (d) return d;
    document.body.insertAdjacentHTML("beforeend", `
  <dialog id="fsDlg" class="small-dlg fs-dlg">
    <form method="dialog" id="fsForm" autocomplete="off">
      <h3 id="fsTitle"></h3>
      <div class="fs-bar">
        <button type="button" class="btn small" id="fsUp" title="${esc(T("Parent folder"))}">↑</button>
        <input id="fsDir" title="${esc(T("Current folder (type a path and press Enter)"))}">
        <button type="button" class="btn small ghost" id="fsHome">${esc(T("Home"))}</button>
        <button type="button" class="btn small ghost" id="fsApp">${esc(T("App folder"))}</button>
      </div>
      <ul class="fs-list" id="fsList"></ul>
      <div class="fs-name" id="fsNameRow"><label for="fsName">${esc(T("New file name"))}</label><input id="fsName" value="library.sqlite3"></div>
      <div class="dlg-foot">
        <span class="small muted" id="fsSel"></span>
        <span class="spacer"></span>
        <button type="button" class="btn small" id="fsCancel">${esc(T("Cancel"))}</button>
        <button type="submit" class="btn primary small" id="fsOk"></button>
      </div>
    </form>
  </dialog>`);
    d = document.getElementById("fsDlg");
    $("#fsList").addEventListener("click", e => {
      const li = e.target.closest("li[data-name]");
      if (!li) return;
      if (li.classList.contains("dir")) { fsOpen(fsJoin(li.dataset.name)); return; }
      if (fsState.mode === "folder") return;
      $$("#fsList li").forEach(x => x.classList.toggle("sel", x === li));
      if (fsState.mode === "open") fsState.selected = fsJoin(li.dataset.name);
      else $("#fsName").value = li.dataset.name;
      fsUpdate();
    });
    $("#fsList").addEventListener("dblclick", e => {
      const li = e.target.closest("li.file");
      if (li && fsState.mode === "open") fsDone(fsJoin(li.dataset.name));
    });
    $("#fsUp").addEventListener("click", () => fsState.parent && fsOpen(fsState.parent));
    $("#fsHome").addEventListener("click", () => fsOpen(fsState.home));
    $("#fsApp").addEventListener("click", () => fsOpen(fsState.app));
    $("#fsDir").addEventListener("keydown", e => { if (e.key === "Enter") { e.preventDefault(); fsOpen($("#fsDir").value.trim()); } });
    $("#fsName").addEventListener("input", fsUpdate);
    $("#fsCancel").addEventListener("click", () => fsDone(null));
    d.addEventListener("cancel", () => { if (fsState && fsState.resolve) { fsState.resolve(null); fsState.resolve = null; } });
    $("#fsForm").addEventListener("submit", e => {
      e.preventDefault();
      if (fsState.mode === "folder") { fsDone(fsState.dir); return; }
      if (fsState.mode === "open") { if (fsState.selected) fsDone(fsState.selected); return; }
      let n = $("#fsName").value.trim();
      if (!n) return;
      if (!/\.(sqlite3?|db)$/i.test(n)) n += ".sqlite3";
      fsDone(fsJoin(n));
    });
    return d;
  }

  async function fsOpen(dir) {
    try {
      const r = await fetch("api/databases", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ action: "browse", dir }) });
      const j = await r.json();
      if (!r.ok) throw new Error(j.error || r.status);
      Object.assign(fsState, { dir: j.dir, sep: j.sep, home: j.home, app: j.app, parent: j.parent, selected: null });
      $("#fsDir").value = j.dir;
      $("#fsUp").disabled = !j.parent;
      const entries = fsState.mode === "folder" ? j.entries.filter(e => e.type === "dir") : j.entries;
      $("#fsList").innerHTML = entries.length ? entries.map(e => e.type === "dir"
        ? `<li class="dir" data-name="${esc(e.name)}">📁 ${esc(e.name)}</li>`
        : `<li class="file" data-name="${esc(e.name)}">🗄 ${esc(e.name)} <span class="muted">${(e.size / 1024).toFixed(0)} KB</span></li>`).join("")
        : `<li class="empty muted">${esc(fsState.mode === "folder" ? T("No folders here.") : T("No folders or database files here."))}</li>`;
      fsUpdate();
    } catch (err) {
      toast(err.message, "error");
      if (!fsState.dir && dir) fsOpen(null);    // the start folder does not exist (any more)
    }
  }

  function fsJoin(name) { return fsState.dir.replace(/[\\/]$/, "") + fsState.sep + name; }

  function fsUpdate() {
    const s = fsState;
    if (s.mode === "folder") {
      $("#fsSel").textContent = s.dir || "";
      $("#fsOk").disabled = !s.dir;
    } else if (s.mode === "open") {
      $("#fsSel").textContent = s.selected ? s.selected : T("Choose a .sqlite3 file");
      $("#fsOk").disabled = !s.selected;
    } else {
      const n = $("#fsName").value.trim();
      $("#fsSel").textContent = n ? T("New file in this folder") : "";
      $("#fsOk").disabled = !n;
    }
  }

  function browseFile(mode, opts = {}) {
    fsDialog();
    fsState = { mode, dir: null, selected: null };
    $("#fsTitle").textContent = opts.title || (mode === "open" ? T("Choose a database file") : mode === "folder" ? T("Choose a folder")
      : T("New database file: choose a folder and a name"));
    $("#fsNameRow").hidden = mode !== "new";
    $("#fsOk").textContent = opts.ok || (mode === "open" ? T("Choose") : mode === "folder" ? T("Use this folder") : T("Use this name"));
    $("#fsDlg").showModal();
    fsOpen(opts.start || null);
    return new Promise(res => { fsState.resolve = res; });
  }

  function fsDone(path) {
    $("#fsDlg").close();
    if (fsState && fsState.resolve) fsState.resolve(path);
    fsState.resolve = null;
  }

  return {
    $, $$, esc, norm, cmp, label, fieldByCol, splitTags, nowStamp, fmtDate, fileStamp,
    toast, download, toCsv, boot, commit, updateStatus, lookupValues, overlay, hideOverlay,
    databases, switchDatabase, renderDbSwitch, messageBox, browseFile
  };
})();
