/*
 * Library - the app's own file selector, the same as in Document Manager: a path line, drives and
 * favourites, a filter with the ones used before, and a list that sorts by name, size or date.
 * The local server (/api/files) lists the folders of the computer it runs on.
 *
 *   const path = await App.browseFile("open");      an existing database file
 *   const path = await App.browseFile("new");       a folder and the name of a new file
 *   const path = await App.browseFile("folder");    a folder
 *   const list = await App.browseFile("files");     several files (digital books): a list of paths
 *   const list = await App.browseFile("data");      what Export Data made, .zip files or folders: a list of paths
 *
 * Each gives the full path, or null when cancelled. Options: {title, ok, start, name}
 * (ok = the word on the button, start = folder to start in).
 */
(() => {
  const { $, $$, esc, norm, cmp } = App;
  const MAX_ROWS = 2000;       // more than this in one folder: the filter finds the others
  const ICONS = { favourite: "★", app: "📚", home: "🏠", desktop: "🖥", documents: "📄", downloads: "⬇", drive: "💾" };

  let S = null;                // the open selector: {mode, dir, parent, all, shown, sel, picks, cur, back, …}

  /* ---------- the filter ---------- */

  // A01 = names that contain it; "A01 .db" = both; "A01, A02" = one or the other; * and ? = any letters
  function nameFilter(text) {
    const choices = norm(text).split(",").map(p => p.split(/\s+/).filter(Boolean)).filter(c => c.length)
      .map(words => words.map(w => {
        if (!/[*?]/.test(w)) return name => name.includes(w);
        const re = new RegExp("^" + w.replace(/[.+^${}()|[\]\\]/g, "\\$&").replace(/\*/g, ".*").replace(/\?/g, ".") + "$", "s");
        return name => re.test(name);
      }));
    if (!choices.length) return () => true;
    return name => { const n = norm(name); return choices.some(words => words.every(fits => fits(n))); };
  }

  // "A01" -> "A02": the first number, with its zeros kept. null: no number, or below zero
  function stepNumber(text, by) {
    const m = /\d+/.exec(text);
    if (!m) return null;
    const n = parseInt(m[0], 10) + by;
    return n < 0 ? null : text.slice(0, m.index) + String(n).padStart(m[0].length, "0") + text.slice(m.index + m[0].length);
  }

  /* ---------- texts ---------- */

  function size(n) {
    const units = ["B", "KB", "MB", "GB", "TB"];
    let u = 0;
    while (n >= 1024 && u < units.length - 1) { n /= 1024; u++; }
    return n.toLocaleString(window.APP_CONFIG.locale, { maximumFractionDigits: u ? 1 : 0 }) + " " + units[u];
  }

  const date = s => new Date(s * 1000).toLocaleString(window.APP_CONFIG.locale, { dateStyle: "short", timeStyle: "short" });

  /* ---------- the server ---------- */

  async function ask(body) {
    const r = await fetch("api/files", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
    const j = await r.json().catch(() => ({}));
    if (r.status === 404) throw new Error(T("Restart the server to use the file selector."));
    if (!r.ok) throw new Error(j.error ? T(j.error, j.vars) : r.status);
    return j;
  }

  const warn = err => App.messageBox($("#fsTitle").textContent, `<p style="white-space: pre-line; overflow-wrap: anywhere">${esc(err.message || err)}</p>`);

  /* ---------- the window ---------- */

  function build() {
    if ($("#fsDlg")) return;
    const t = s => esc(T(s));
    document.body.insertAdjacentHTML("beforeend", `
  <dialog id="fsDlg" class="small-dlg fs-dlg">
    <div class="fs-body">
      <h3 id="fsTitle"></h3>
      <div class="fs-bar">
        <button type="button" class="btn small" id="fsBack" title="${t("Back to the folder before")}">◀</button>
        <button type="button" class="btn small" id="fsUp" title="${t("Parent folder")} (Backspace)" aria-label="${t("Parent folder")}"><svg width="28" height="28" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M3 19V5h6l2 3h10v11z"/><path d="M12 16.5v-5"/><path d="M9.5 13.5l2.5-2.5 2.5 2.5"/></svg></button>
        <input id="fsDir" autocomplete="off" spellcheck="false" title="${t("Current folder (type a path and press Enter)")}" aria-label="${t("Folder")}">
        <button type="button" class="btn small" id="fsReload" title="${t("Read this folder again")} (F5)">⟳</button>
      </div>
      <div class="fs-bar">
        <label for="fsFilter" id="fsFilterLbl"></label>
        <button type="button" class="btn small" id="fsPrev" title="${t("The number before: A02 → A01")}">◀</button>
        <input id="fsFilter" list="fsFilters" autocomplete="off" spellcheck="false" placeholder="${t("all — e.g. A01")}"
          title="${t("A01 = names that contain A01\nA01 .db = that contain both\nA01, A02 = that contain one or the other\n*A01*.db = * and ? stand for any letters")}">
        <button type="button" class="btn small" id="fsNext" title="${t("The next number: A01 → A02")}">▶</button>
        <button type="button" class="btn small ghost" id="fsClear">${t("Clear")}</button>
        <datalist id="fsFilters"></datalist>
      </div>
      <div class="fs-main">
        <div class="fs-side">
          <ul class="fs-places" id="fsPlaces"></ul>
          <button type="button" class="btn small" id="fsStar"></button>
        </div>
        <div class="fs-list" id="fsList" tabindex="0">
          <table>
            <thead><tr><th data-sort="name">${t("Name")}</th><th data-sort="size" class="num">${t("Size")}</th><th data-sort="mtime">${t("Modified")}</th></tr></thead>
            <tbody></tbody>
          </table>
        </div>
      </div>
      <div class="fs-bar fs-name" id="fsNameRow"><label for="fsName">${t("New file name")}</label><input id="fsName" autocomplete="off" spellcheck="false"></div>
      <div class="dlg-foot">
        <span class="small fs-status" id="fsStatus"></span>
        <button type="button" class="btn small danger" id="fsDelete" title="${t("Move the selected files and folders to the Trash")} (${/Mac/.test(navigator.platform) ? "⌘ ⌫" : "Delete"})" hidden>${t("Delete…")}</button>
        <button type="button" class="btn small" id="fsMkdir" title="${t("Make a folder here")}">${t("New folder…")}</button>
        <button type="button" class="btn small" id="fsCancel">${t("Cancel")}</button>
        <button type="button" class="btn primary small" id="fsOk"></button>
      </div>
    </div>
  </dialog>`);

    const d = $("#fsDlg"), list = $("#fsList"), filter = $("#fsFilter");
    const enter = (el, fn) => el.addEventListener("keydown", e => { if (e.key === "Enter" && !e.ctrlKey && !e.metaKey) { e.preventDefault(); fn(); } });

    $("#fsBack").addEventListener("click", goBack);
    $("#fsUp").addEventListener("click", goUp);
    $("#fsReload").addEventListener("click", () => go(S.dir, { keep: true }));
    enter($("#fsDir"), () => { const p = $("#fsDir").value.trim(); if (p) go(p, { typed: true }); });

    let typing = 0;
    filter.addEventListener("input", () => { clearTimeout(typing); typing = setTimeout(() => S && refilter(), 120); });
    enter(filter, () => { clearTimeout(typing); keepFilter(); refilter(); list.focus(); });
    $("#fsClear").addEventListener("click", () => { filter.value = ""; refilter(); filter.focus(); });
    $("#fsPrev").addEventListener("click", () => step(-1));
    $("#fsNext").addEventListener("click", () => step(1));

    $("#fsPlaces").addEventListener("click", e => { const b = e.target.closest("button[data-path]"); if (b) go(b.dataset.path); });
    $("#fsStar").addEventListener("click", toggleFavourite);

    list.addEventListener("click", e => {
      const th = e.target.closest("th[data-sort]");
      if (th) { sortBy(th.dataset.sort); return; }
      const tr = e.target.closest("tr[data-i]");
      select(tr ? Number(tr.dataset.i) : -1, e);        // a click below the list: nothing selected
    });
    list.addEventListener("dblclick", e => { const tr = e.target.closest("tr[data-i]"); if (tr) opened(S.shown[tr.dataset.i]); });
    list.addEventListener("keydown", listKey);

    $("#fsName").addEventListener("input", update);
    enter($("#fsName"), accept);
    $("#fsMkdir").addEventListener("click", newFolder);
    $("#fsDelete").addEventListener("click", remove);
    $("#fsOk").addEventListener("click", accept);
    $("#fsCancel").addEventListener("click", () => done(null));
    d.addEventListener("close", () => { if (S) { const s = S; S = null; s.resolve(null); } });     // Esc

    d.addEventListener("keydown", e => {
      const ctrl = e.ctrlKey || e.metaKey;
      if (e.key === "F5") { e.preventDefault(); go(S.dir, { keep: true }); }
      else if (ctrl && e.key.toLowerCase() === "f") { e.preventDefault(); filter.focus(); filter.select(); }
      else if (ctrl && e.key === "ArrowUp") { e.preventDefault(); goUp(); }
      else if (ctrl && e.key === "Enter") { e.preventDefault(); accept(); }
      e.stopPropagation();                               // the page's own shortcuts stay out of here
    });
  }

  /* ---------- moving about ---------- */

  // the number says which answer is the last one asked for: a slow disk never replaces a newer folder
  async function go(dir, { typed = false, start = false, back = false, keep = false } = {}) {
    const s = S, asked = ++s.asked;
    s.busy = true;
    update();
    let j;
    try {
      j = await ask({ action: "list", dir, base: typed ? s.dir : null, start, files: { folder: "all", files: "digital", data: "data" }[s.mode] || "databases" });
    } catch (err) {
      if (S !== s || asked !== s.asked) return;
      s.busy = false;
      update();
      await warn(err);
      return;
    }
    if (S !== s || asked !== s.asked) return;
    const from = s.dir, chosen = keep && s.sel ? s.sel.name : null;
    if (from && from !== j.dir) {
      if (back) s.back.pop(); else s.back.push(from);
      if (s.mode === "folder") $("#fsFilter").value = "";        // it found this folder; what is inside has other names
    }
    Object.assign(s, { busy: false, dir: j.dir, parent: j.parent, sep: j.sep, all: j.entries, error: j.problem, places: j.places, sel: null, picks: new Set(), from: null, cur: -1, note: "", canDelete: !!j.canDelete });
    $("#fsDir").value = j.dir;
    $("#fsFilters").innerHTML = j.filters.map(f => `<option value="${esc(f)}"></option>`).join("");
    renderPlaces();
    refilter();
    $("#fsList").scrollTop = 0;
    if (chosen) select(s.shown.findIndex(e => e.name === chosen));
    // coming up: point at the folder left, without choosing it
    else if (from && j.dir !== from && parentOf(from) === trimSep(j.dir)) point(s.shown.findIndex(e => e.dir && e.name === from.slice(trimSep(j.dir).length + 1)));
  }

  const trimSep = p => p.replace(/[\\/]+$/, "");
  const parentOf = p => trimSep(trimSep(p).replace(/[^\\/]+$/, ""));
  const join = name => trimSep(S.dir) + S.sep + name;

  function goBack() { if (S.back.length) go(S.back[S.back.length - 1], { back: true }); }
  function goUp() { if (S.parent) go(S.parent); }

  function opened(item) {
    if (!item) return;
    if (item.dir) go(join(item.name));
    else if (S.mode !== "folder") accept();
  }

  /* ---------- drives and favourites ---------- */

  function renderPlaces() {
    const word = { app: T("App folder"), home: T("Home") };
    $("#fsPlaces").innerHTML = S.places.map(p => `<li><button type="button" data-path="${esc(p.path)}" title="${esc(p.path)}"
      class="${p.path === S.dir ? "on" : ""}"><span aria-hidden="true">${ICONS[p.kind]}</span> ${esc(word[p.kind] || p.name)}</button></li>`).join("");
    const kept = S.places.some(p => p.kind === "favourite" && p.path === S.dir);
    $("#fsStar").textContent = kept ? T("★ Remove favourite") : T("☆ Add favourite");
    $("#fsStar").title = kept ? T("Take this folder out of the list") : T("Keep this folder in the list");
    $("#fsStar").dataset.kept = kept ? "1" : "";
    $("#fsBack").disabled = !S.back.length;
    $("#fsUp").disabled = !S.parent;
  }

  async function toggleFavourite() {
    const s = S;
    try {
      const j = await ask({ action: "favourite", dir: s.dir, on: !$("#fsStar").dataset.kept });
      if (S === s) { s.places = j.places; renderPlaces(); }
    } catch (err) { warn(err); }
  }

  /* ---------- the list ---------- */

  function refilter() {
    const s = S, test = nameFilter($("#fsFilter").value), { by, down } = s.sort;
    // where a folder is chosen, the filter is for the folders too
    const items = s.all.filter(e => (e.dir && s.mode !== "folder") || test(e.name));
    const key = by === "name" ? () => 0 : (a, b) => (a[by] || 0) - (b[by] || 0);
    items.sort((a, b) => (b.dir - a.dir) || (key(a, b) || cmp(a.name, b.name)) * (down ? -1 : 1));
    s.hidden = s.all.filter(e => !e.dir).length - items.filter(e => !e.dir).length;
    s.cut = Math.max(0, items.length - MAX_ROWS);
    s.shown = items.slice(0, MAX_ROWS);
    s.cur = s.sel ? s.shown.indexOf(s.sel) : -1;
    if (s.cur < 0) s.sel = null;
    s.picks = new Set([...s.picks].filter(e => s.shown.includes(e)));
    s.from = s.cur < 0 ? null : s.cur;
    $("#fsList tbody").innerHTML = s.shown.length ? s.shown.map((e, i) =>
      `<tr data-i="${i}" class="${e.dir ? "dir" : s.mode === "folder" ? "off" : ""}${e === s.sel ? " cur" : ""}${s.picks.has(e) ? " sel" : ""}">
        <td title="${esc(e.name)}">${e.dir ? "📁" : s.mode === "folder" ? "📄" : s.mode === "files" ? "📘" : s.mode === "data" ? "📦" : "🗄"} ${esc(e.name)}</td>
        <td class="num">${e.size == null ? "" : size(e.size)}</td><td>${e.mtime ? date(e.mtime) : ""}</td></tr>`).join("")
      : `<tr class="empty"><td colspan="3">${esc(s.error ? "" : s.all.length ? T("Nothing here fits the filter.")
        : s.mode === "folder" ? T("This folder is empty.") : s.mode === "files" ? T("No folders or digital books here.") : s.mode === "data" ? T("No folders or exported files here.") : T("No folders or database files here."))}</td></tr>`;
    $$("#fsList th").forEach(th => {
      th.classList.toggle("on", th.dataset.sort === by);
      th.setAttribute("aria-sort", th.dataset.sort !== by ? "none" : down ? "descending" : "ascending");
    });
    $("#fsNext").disabled = stepNumber($("#fsFilter").value, 1) === null;
    $("#fsPrev").disabled = stepNumber($("#fsFilter").value, -1) === null;
    update();
  }

  function sortBy(by) {
    S.sort = { by, down: S.sort.by === by && !S.sort.down };
    refilter();
  }

  function step(by) {
    const text = stepNumber($("#fsFilter").value, by);
    if (text === null) return;
    keepFilter();
    $("#fsFilter").value = text;
    S.sel = null;
    S.picks.clear();
    refilter();
  }

  function keepFilter() {
    const text = $("#fsFilter").value.trim();
    if (!text) return;
    ask({ action: "filter", text })
      .then(j => { $("#fsFilters").innerHTML = j.filters.map(f => `<option value="${esc(f)}"></option>`).join(""); })
      .catch(() => { /* only a convenience */ });
  }

  /* ---------- choosing ---------- */

  function point(i) {
    S.cur = i;
    $$("#fsList tr.cur").forEach(tr => tr.classList.remove("cur"));
    const tr = i >= 0 && $(`#fsList tr[data-i="${i}"]`);
    if (tr) { tr.classList.add("cur"); tr.scrollIntoView({ block: "nearest" }); }
  }

  // a click takes one, with Ctrl/⌘ adds or removes it, with Shift takes all up to it. Several can be deleted
  // together; only when choosing files can several be used
  function select(i, keys = {}) {
    const s = S, item = s.shown[i];
    if (keys.shiftKey && item && s.from != null) s.picks = new Set(s.shown.slice(Math.min(s.from, i), Math.max(s.from, i) + 1));
    else {
      if (item && (keys.ctrlKey || keys.metaKey)) s.picks.has(item) ? s.picks.delete(item) : s.picks.add(item);
      else s.picks = new Set(item ? [item] : []);
      s.from = item ? i : null;
    }
    s.sel = item && s.picks.has(item) && (item.dir || s.mode !== "folder") ? item : null;      // a file is never the folder chosen
    s.note = "";
    point(item ? i : -1);
    paint();
    if (s.mode === "new" && s.sel && !s.sel.dir) $("#fsName").value = s.sel.name;
    update();
  }

  const paint = () => $$("#fsList tr[data-i]").forEach(tr => tr.classList.toggle("sel", S.picks.has(S.shown[tr.dataset.i])));

  function listKey(e) {
    if ((S.mode === "files" || S.mode === "data") && (e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "a") {
      e.preventDefault();
      S.picks = new Set(S.shown.filter(x => !x.dir));
      paint();
      update();
      return;
    }
    if (e.key === "Delete" || (e.metaKey && e.key === "Backspace")) { e.preventDefault(); remove(); return; }
    if (e.ctrlKey || e.metaKey || e.altKey) return;
    const last = S.shown.length - 1;
    const page = 12;
    const to = { ArrowDown: S.cur + 1, ArrowUp: S.cur < 0 ? 0 : S.cur - 1, PageDown: S.cur + page, PageUp: S.cur - page, Home: 0, End: last }[e.key];
    if (to !== undefined) { e.preventDefault(); if (last >= 0) select(Math.max(0, Math.min(last, to)), e); }
    else if (e.key === "Enter") { e.preventDefault(); opened(S.shown[S.cur]); }
    else if (e.key === "Backspace") { e.preventDefault(); goUp(); }
  }

  // the open folder is itself an exported one (unpacked)
  const isData = () => S.all.some(e => !e.dir && /^gabo(-database)?\.json$/.test(e.name));
  const chosenFolder = () => (S.sel && S.sel.dir ? join(S.sel.name) : S.dir);

  function update() {
    const s = S;
    if (!s) return;
    const files = s.shown.filter(e => !e.dir).length;
    const parts = [T("{n} folder(s)", { n: s.shown.length - files }), T("{n} file(s)", { n: files })];
    if (s.hidden) parts.push(T("{n} hidden by the filter", { n: s.hidden }));
    if (s.cut) parts.push(T("{n} more: use the filter", { n: s.cut }));
    let html = esc(parts.join(" · "));
    if (s.error) html = `<span class="error-text">${esc(T("This folder can't be read: {error}", { error: s.error.text }))}</span>`
      + (s.error.mac ? " " + esc(T("Allow Terminal (or your Python app) in System Settings → Privacy & Security → Files and Folders.")) : "");
    if (s.busy) html = esc(T("Reading…"));
    const picks = [...s.picks], many = picks.length > 1;
    if (many || (s.mode === "files" && picks.length)) html = `<b>${esc(T("{n} selected", { n: picks.length }))}</b>${picks.some(e => e.dir) ? "" : ` (${esc(size(picks.reduce((n, e) => n + e.size, 0)))})`} · ` + html;
    if (s.note) html = `<b>${esc(s.note)}</b> · ` + html;
    if (s.mode === "folder" && s.dir) html = `<b>${esc(chosenFolder())}</b><br>` + html;
    $("#fsStatus").innerHTML = html;
    $("#fsOk").disabled = s.busy || !s.dir || (s.mode === "open" && (many || !(s.sel && !s.sel.dir)))
      || (s.mode === "data" && !picks.length && !isData()) || (s.mode === "folder" && many) || (s.mode === "files" && (!picks.length || picks.some(e => e.dir))) || (s.mode === "new" && !$("#fsName").value.trim());
    $("#fsDelete").hidden = !s.canDelete;
    $("#fsDelete").disabled = s.busy || !picks.length;
    $("#fsMkdir").disabled = $("#fsStar").disabled = !s.dir;
  }

  async function newFolder() {
    const s = S;
    const name = await App.askText(T("Name of the new folder"), "", T("Create folder"));
    if (!name) return;
    try {
      const j = await ask({ action: "mkdir", dir: s.dir, name });
      if (S === s) await go(j.path);
    } catch (err) { warn(err); }
  }

  // files and folders to the Trash of the computer, after asking
  async function remove() {
    const s = S;
    if ($("#fsDelete").disabled || $("#fsDelete").hidden) return;
    const items = s.shown.filter(e => s.picks.has(e)), body = { dir: s.dir, names: items.map(e => e.name) };
    s.busy = true;
    update();
    try {
      const c = await ask({ action: "delete-check", ...body });
      if (S !== s) return;
      const inside = items.some(e => e.dir) ? `<p>${esc(T(c.complete ? "In all: {files} file(s) and {folders} folder(s), {size}, of every kind and hidden ones too."
        : "In all: more than {files} file(s) and {folders} folder(s), {size}, of every kind and hidden ones too.",
        { files: c.files, folders: c.folders, size: size(c.size) }))}</p>` : "";
      const yes = await App.confirmBox(T("Move {n} item(s) to the Trash?", { n: items.length }),
        `<ul class="copy-list">${items.slice(0, 200).map(e => `<li>${e.dir ? "📁" : "📄"} ${esc(e.name)}</li>`).join("")}${items.length > 200 ? "<li>…</li>" : ""}</ul>${inside}
         ${c.books ? `<p class="error-text">${esc(T("{n} digital book(s) of your collections use these files: they will not open any more.", { n: c.books }))}</p>` : ""}
         <p class="muted small">${esc(T("You can take them back from the Trash of this computer."))}</p>`,
        { ok: T("Move to the Trash"), danger: true });
      if (!yes || S !== s) return;
      $("#fsStatus").textContent = T("Moving to the Trash…");
      const j = await ask({ action: "delete", ...body });
      if (S !== s) return;
      await go(s.dir);
      if (S !== s) return;
      if (j.deleted) { s.note = T("{n} item(s) moved to the Trash", { n: j.deleted }); update(); }
      if (j.failed.length) await warn(T("These could not be moved to the Trash and are still there:\n{list}", { list: j.failed.map(f => `${f.name}: ${f.error}`).join("\n") }));
    } catch (err) { if (S === s) await warn(err); }
    finally { if (S === s) { s.busy = false; update(); if ($("#fsDlg").open) $("#fsList").focus(); } }
  }

  async function accept() {
    const s = S;
    if ($("#fsOk").disabled) return;
    if (s.mode === "open") { finish(join(s.sel.name)); return; }
    if (s.mode === "files") { finish(s.shown.filter(e => s.picks.has(e)).map(e => join(e.name))); return; }
    if (s.mode === "data") { finish(s.picks.size ? s.shown.filter(e => s.picks.has(e)).map(e => join(e.name)) : [s.dir]); return; }
    if (s.mode === "folder") {
      const dir = chosenFolder();
      try { await ask({ action: "check", dir }); } catch (err) { warn(err); return; }
      if (S === s) finish(dir);
      return;
    }
    try {
      const j = await ask({ action: "check", dir: s.dir, name: $("#fsName").value.trim() });
      if (S !== s) return;
      if (j.exists && !(await App.sure(T("Use this file?"), T("There is already a file with this name:\n{path}\n\nUse it as it is? It is not replaced.", { path: j.path }), T("Use this file")))) return;
      if (S !== s) return;
      finish(j.path);
    } catch (err) { warn(err); }
  }

  function finish(path) { keepFilter(); done(path); }

  function done(path) {
    const s = S;
    if (!s) return;
    S = null;
    $("#fsDlg").close();
    s.resolve(path);
  }

  /* ---------- opening it ---------- */

  App.browseFile = (mode, opts = {}) => new Promise(resolve => {
    build();
    S = { mode, resolve, dir: null, parent: null, sep: "/", all: [], shown: [], places: [], sel: null, picks: new Set(), from: null, cur: -1, back: [],
      sort: { by: "name", down: false }, hidden: 0, cut: 0, note: "", canDelete: false, error: null, busy: true, asked: 0 };
    $("#fsTitle").textContent = opts.title || (mode === "open" ? T("Choose a database file") : mode === "folder" ? T("Choose a folder")
      : mode === "files" ? T("Choose the files")
      : T("New database file: choose a folder and a name"));
    $("#fsOk").textContent = opts.ok || (mode === "open" || mode === "files" ? T("Choose") : mode === "folder" ? T("Use this folder") : T("Use this name"));
    $("#fsFilterLbl").textContent = mode === "folder" ? T("Show folders and files containing:") : T("Show files containing:");
    $("#fsFilter").value = $("#fsDir").value = "";
    $("#fsName").value = opts.name || "library.sqlite3";
    $("#fsNameRow").hidden = mode !== "new";
    $("#fsMkdir").hidden = mode === "open" || mode === "files" || mode === "data";
    $("#fsList tbody").innerHTML = "";
    renderPlaces();
    $("#fsDlg").showModal();
    if (mode === "new") { $("#fsName").focus(); $("#fsName").setSelectionRange(0, $("#fsName").value.replace(/\.[^.]+$/, "").length); }
    else $("#fsList").focus();
    go(opts.start || null, { start: true });
  });
})();
