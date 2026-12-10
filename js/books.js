/*
 * Library - main page: list, search, filters and book editing.
 */
(() => {
  const { $, $$, esc, norm, cmp, label, fieldByCol, splitTags } = App;
  const F = window.APP_FIELDS;
  const EMPTY = "\u0000";               // value of the "(empty)" filter option

  let rows = [];                        // all books (list columns)
  let view = [];                        // after search / filters / sorting
  let sort = { col: "pu_title", dir: 1 };
  let page = 0;
  let pageSize = 80;
  let allTags = [];
  let extra = {};                       // filters from links (e.g. statistics): column -> value; "tag" for tags
  const words = { lower: new Set(), upper: new Set() };

  const available = [...new Set([...(F.gridAvailable || []), ...F.grid])];
  const listCols = [...new Set(["pu_id", "pu_sub_title", "pu_tags", ...available, ...F.search, ...F.filters,
    ...(F.searchIn || []).flatMap(x => x.cols), "pu_title_original", "pu_translator", "pu_draw", "pu_type", "pu_status",
    "pu_isbn", "pu_isbn10", "pu_publisher", "pu_collection", "pu_serie", "pu_obs"])];
  const COLS_KEY = "library.columns";
  let gridCols = loadCols();

  /* ================= columns ================= */

  function loadCols() {
    try {
      const saved = JSON.parse(localStorage.getItem(COLS_KEY) || "null");
      if (Array.isArray(saved)) {
        const cols = available.filter(c => saved.includes(c));
        if (cols.includes("pu_title")) return cols;
      }
    } catch { /* storage not available */ }
    return [...F.grid];
  }

  function saveCols() {
    try { localStorage.setItem(COLS_KEY, JSON.stringify(gridCols)); } catch { /* ignore */ }
  }

  const gridLabel = c => (F.gridLabels && F.gridLabels[c] ? T(F.gridLabels[c]) : label(c));

  function openColumns() {
    $("#colsList").innerHTML = available.map(c => `
      <label class="check"><input type="checkbox" value="${c}" ${gridCols.includes(c) ? "checked" : ""}
        ${c === "pu_title" ? "disabled" : ""}> ${esc(label(c))}</label>`).join("");
    $("#colsDlg").showModal();
  }

  function wireColumns() {
    $("#btnCols").addEventListener("click", openColumns);
    $("#colsList").addEventListener("change", () => {
      const on = $$("#colsList input:checked").map(i => i.value);
      gridCols = available.filter(c => c === "pu_title" || on.includes(c));
      saveCols();
      render();
    });
    $("#colsReset").addEventListener("click", () => {
      gridCols = [...F.grid];
      saveCols();
      $$("#colsList input").forEach(i => { i.checked = gridCols.includes(i.value); });
      render();
    });
  }
  const filterableCols = new Set(Object.keys(F.lookups).concat(F.filters, ["pu_local_new", "pu_year"]));
  // the drop-down filters are replaced by the "search in" boxes below: Type, Series… now only
  // come from a click in the list (a chip)
  F.filters = [];

  // where the search text looks: one tick box each; a field whose box is not ticked is ignored
  const SCOPES = F.searchIn || [
    { key: "title", label: "Title", cols: ["pu_title", "pu_sub_title", "pu_title_original"], on: true },
    { key: "author", label: "Author", cols: ["pu_author", "pu_translator", "pu_draw"], on: true },
    { key: "tags", label: "Tags", cols: ["pu_tags"], on: true },
    { key: "other", label: "Other fields", title: "Publisher, series, collection, observations…",
      cols: ["pu_publisher", "pu_collection", "pu_serie", "pu_obs"], on: true },
  ];
  const scopeDefault = SCOPES.filter(x => x.on).map(x => x.key).join(",");
  let scope = new Set(SCOPES.filter(x => x.on).map(x => x.key));
  // columns whose values are links that filter the list
  const LINK_COLS = new Set(["pu_author", "pu_type", "pu_local", "pu_collection", "pu_year", "pu_serie"]);
  const selected = new Set();           // ids of ticked books

  /* ================= data ================= */

  function loadRows() {
    const cols = [...new Set([...listCols, ...Object.keys(extra).filter(c => c !== "tag")])];
    rows = Store.q(`SELECT ${cols.join(", ")} FROM books`);
    const tagCount = new Map();
    for (const r of rows) {
      r._s = norm(F.search.map(c => r[c]).join(" "));
      r._g = {};
      // the ISBN is always searched, whatever is ticked (with or without hyphens)
      r._isbn = [r.pu_isbn, r.pu_isbn10].map(v => String(v || "").replace(/[^0-9Xx]/g, "").toLowerCase()).join(" ");
      for (const x of SCOPES) r._g[x.key] = norm(x.cols.map(c => r[c]).join(" "));
      r._tags = splitTags(r.pu_tags);
      for (const t of r._tags) tagCount.set(t, (tagCount.get(t) || 0) + 1);
    }
    allTags = [...tagCount.keys()].sort(cmp);
    $("#dl_alltags").innerHTML = allTags.map(t => `<option value="${esc(t)}">`).join("");
  }

  function loadWords() {
    try {
      for (const { word_value: w } of Store.q("SELECT word_value FROM words")) {
        if (!w) continue;
        if (w === w.toUpperCase() && w !== w.toLowerCase()) words.upper.add(w);
        else words.lower.add(w.toLowerCase());
      }
    } catch { /* optional table */ }
  }

  /* ================= filters ================= */

  function buildFilters() {
    $("#filterFields").innerHTML = `<span class="scope-lbl">${esc(T("Search in"))}</span>` + SCOPES.map(x =>
      `<label class="check scope" title="${esc(x.title ? T(x.title) : T("Search in {field}", { field: T(x.label) }))}">`
      + `<input type="checkbox" data-scope="${x.key}"${scope.has(x.key) ? " checked" : ""}> ${esc(T(x.label))}</label>`).join("");
    $("#filterFields").addEventListener("change", e => {
      const k = e.target.dataset.scope;
      if (!k) return;
      if (e.target.checked) scope.add(k); else scope.delete(k);
      page = 0;
      render();
    });
    fillFilterOptions();
  }

  function showScope() {
    $$("#filterFields [data-scope]").forEach(i => { i.checked = scope.has(i.dataset.scope); });
  }

  function fillFilterOptions() {
    for (const col of F.filters) {
      const sel = $(`#f_${col}`);
      const cur = sel.value;
      const counts = new Map();
      let empties = 0;
      for (const r of rows) {
        const v = r[col];
        if (v == null || v === "") empties++;
        else counts.set(v, (counts.get(v) || 0) + 1);
      }
      const vals = [...counts.keys()].sort(cmp);
      sel.innerHTML = `<option value="">${esc(T("{field}: all", { field: label(col) }))}</option>` +
        vals.map(v => `<option value="${esc(v)}">${esc(v)}</option>`).join("") +
        (empties ? `<option value="${EMPTY}">${T("(empty)")}</option>` : "");
      if ([...sel.options].some(o => o.value === cur)) sel.value = cur;
      sel.classList.toggle("set", sel.value !== "");
    }
  }

  function readUrl() {
    const p = new URLSearchParams(location.search);
    $("#q").value = p.get("q") || "";
    scope = new Set((p.has("in") ? p.get("in") : scopeDefault).split(",").filter(k => SCOPES.some(x => x.key === k)));
    showScope();
    extra = {};
    for (const [k, v] of p) {
      if (F.filters.includes(k)) {
        const val = v === "" ? EMPTY : v;
        const sel = $(`#f_${k}`);
        if (!sel) continue;
        if (![...sel.options].some(o => o.value === val)) sel.add(new Option(val === EMPTY ? T("(empty)") : val, val));
        sel.value = val;
      } else if (k === "tag" && v) {
        extra.tag = v;
      } else if (filterableCols.has(k)) {
        extra[k] = v === "" ? EMPTY : v;
      }
    }
    if (p.get("sort")) sort.col = p.get("sort");
    if (p.get("dir") === "desc") sort.dir = -1;
    page = Math.max(0, (parseInt(p.get("page"), 10) || 1) - 1);
  }

  function writeUrl() {
    const p = new URLSearchParams();
    const q = $("#q").value.trim();
    if (q) p.set("q", q);
    const sc = SCOPES.filter(x => scope.has(x.key)).map(x => x.key).join(",");
    if (sc !== scopeDefault) p.set("in", sc);
    for (const col of F.filters) {
      const v = $(`#f_${col}`).value;
      if (v !== "") p.set(col, v === EMPTY ? "" : v);
    }
    for (const [k, v] of Object.entries(extra)) p.set(k, v === EMPTY ? "" : v);
    if (sort.col !== "pu_title") p.set("sort", sort.col);
    if (sort.dir < 0) p.set("dir", "desc");
    if (page > 0) p.set("page", page + 1);
    const s = p.toString();
    history.replaceState(null, "", s ? "?" + s : location.pathname);
    rememberFilter(p);
  }

  // The last search, filters and sort of each database come back when the Collection opens
  // without a filter in its address. With the local server they are kept in etc/state.json (sent
  // at once, also while the tab closes, without rewriting the database); without it, in the
  // database (params LAST_FILTER).
  let pendingFilter = null, filterTimer = null;

  function rememberFilter(p) {
    const keep = new URLSearchParams(p);
    keep.delete("page");
    pendingFilter = keep.toString();
    clearTimeout(filterTimer);
    filterTimer = setTimeout(sendFilter, 400);
  }

  function sendFilter() {
    clearTimeout(filterTimer);
    if (pendingFilter == null) return;
    const v = pendingFilter;
    pendingFilter = null;
    if (Store.mode === "server") {
      try {
        fetch(Store.apiUrl("api/lastfilter"), { method: "POST", keepalive: true,
          headers: { "Content-Type": "application/json" }, body: JSON.stringify({ filter: v }) }).catch(() => {});
      } catch { /* not important */ }
    } else if (v !== (Store.param("LAST_FILTER", "") || "")) {
      try { Store.setParam("LAST_FILTER", v); App.commit(); } catch { /* not important */ }
    }
  }

  // leaving the page (another page, another database, closing the tab, stopping the server)
  addEventListener("pagehide", sendFilter);
  document.addEventListener("visibilitychange", () => { if (document.visibilityState === "hidden") sendFilter(); });

  async function lastFilter() {
    if (Store.mode === "server") {
      try {
        const r = await fetch(Store.apiUrl("api/lastfilter"), { cache: "no-store" });
        if (r.ok) {
          const j = await r.json();
          if (j.filter != null) return j.filter;
        }
      } catch { /* the server is older: use the database */ }
    }
    return Store.param("LAST_FILTER", "");
  }

  function renderChips() {
    $("#chips").innerHTML = Object.entries(extra).map(([k, v]) =>
      `<span class="chip filter-chip">${esc(k === "tag" ? T("Tag") : label(k))}: ${esc(v === EMPTY ? T("(empty)") : v)}
        <button type="button" data-rm="${esc(k)}" title="${T("Remove filter")}">×</button></span>`).join("");
    for (const col of F.filters) $(`#f_${col}`).classList.toggle("set", $(`#f_${col}`).value !== "");
  }

  function applyFilters() {
    const tokens = norm($("#q").value).split(/\s+/).filter(Boolean);
    const active = F.filters.map(col => [col, $(`#f_${col}`).value]).filter(([, v]) => v !== "")
      .concat(Object.entries(extra).filter(([k]) => k !== "tag"));
    const tag = extra.tag ? norm(extra.tag) : "";
    const keys = SCOPES.filter(x => scope.has(x.key)).map(x => x.key);
    view = rows.filter(r => {
      // every word must be in one of the ticked fields
      for (const t of tokens) {
        if (keys.some(k => r._g[k].includes(t))) continue;
        const d = t.replace(/[^0-9x]/g, "");
        if (d.length >= 4 && d.length === t.replace(/-/g, "").length && r._isbn.includes(d)) continue;
        return false;
      }
      for (const [col, v] of active) {
        if (v === EMPTY ? !(r[col] == null || r[col] === "") : String(r[col] ?? "") !== v) return false;
      }
      if (tag && !r._tags.some(t => norm(t) === tag)) return false;
      return true;
    });
    const { col, dir } = sort;
    const numeric = col === "pu_id" || (fieldByCol[col] && fieldByCol[col].type === "int");
    view.sort((a, b) => {
      let c = numeric ? (a[col] ?? -Infinity) - (b[col] ?? -Infinity) : cmp(a[col], b[col]);
      if (c === 0 && col !== "pu_title") c = cmp(a.pu_title, b.pu_title);
      if (c === 0) c = a.pu_id - b.pu_id;
      return c * dir;
    });
    const pages = Math.max(1, Math.ceil(view.length / pageSize));
    if (page >= pages) page = pages - 1;
  }

  /* ================= grid ================= */

  function renderHead() {
    const pageIds = currentPage().map(r => r.pu_id);
    const allOn = pageIds.length && pageIds.every(id => selected.has(id));
    $("#grid thead").innerHTML = `<tr><th class="sel-col"><input type="checkbox" id="selPage" title="${T("Select this page")}" ${allOn ? "checked" : ""}></th>` + gridCols.map(c => {
      const ind = sort.col === c ? (sort.dir > 0 ? " ▲" : " ▼") : "";
      return `<th data-col="${c}" class="col-${c}${isNum(c) ? " n" : ""}" title="${esc(label(c))}">${esc(gridLabel(c))}${ind}</th>`;
    }).join("") + "</tr>";
  }

  function cell(r, c) {
    const v = r[c];
    if (c === "pu_title") return `<span class="title">${esc(v)}</span>`;
    if (LINK_COLS.has(c) && v != null && v !== "") {
      return `<a class="flt" href="#" data-f="${c}" data-v="${esc(v)}" title="${esc(T("Show all with this {field}", { field: label(c).toLowerCase() }))}">${esc(v)}</a>`;
    }
    if (c === "pu_status" && v) {
      return `<span class="badge ${F.statusColors[v] || ""}">${esc(v)}</span>`;
    }
    if (c === "pu_modified") return esc(App.fmtDate(v));
    if (c === "pu_type" && v) {
      return `<span class="type-tag" style="--h:${hue(v)}">${esc(v)}</span>`;
    }
    return esc(v);
  }

  const isNum = c => c === "pu_id" || (fieldByCol[c] && fieldByCol[c].type === "int");

  // stable colour per type name
  function hue(s) {
    let h = 0;
    for (const ch of s) h = (h * 31 + ch.charCodeAt(0)) % 360;
    return h;
  }

  function render(highlightId) {
    applyFilters();
    renderHead();
    renderChips();
    const slice = currentPage();
    $("#grid tbody").innerHTML = slice.map(r =>
      `<tr data-id="${r.pu_id}" class="${r.pu_id === highlightId ? "hl" : ""}${selected.has(r.pu_id) ? " sel" : ""}">` +
      `<td class="sel-col"><input type="checkbox" ${selected.has(r.pu_id) ? "checked" : ""}></td>` +
      gridCols.map(c => `<td class="col-${c}${isNum(c) ? " n" : ""}">${cell(r, c)}</td>`).join("") + "</tr>").join("");
    $("#empty").hidden = view.length > 0;
    renderPager();
    renderSelBar();
    writeUrl();
    if (highlightId) {
      const tr = $(`#grid tr[data-id="${highlightId}"]`);
      if (tr) tr.scrollIntoView({ block: "nearest" });
    }
  }

  function currentPage() {
    return view.slice(page * pageSize, page * pageSize + pageSize);
  }

  function renderPager() {
    const pages = Math.max(1, Math.ceil(view.length / pageSize));
    const el = $("#pager");
    if (pages <= 1) { el.innerHTML = ""; return; }
    el.innerHTML = `
      <button class="btn small" data-p="0" ${page === 0 ? "disabled" : ""}>«</button>
      <button class="btn small" data-p="${page - 1}" ${page === 0 ? "disabled" : ""}>‹</button>
      <span>${T("Page {page} of {pages}", { page: `<input type="number" min="1" max="${pages}" value="${page + 1}" id="pageInput">`, pages })}</span>
      <button class="btn small" data-p="${page + 1}" ${page >= pages - 1 ? "disabled" : ""}>›</button>
      <button class="btn small" data-p="${pages - 1}" ${page >= pages - 1 ? "disabled" : ""}>»</button>`;
  }

  /* ================= editor ================= */

  const ed = { id: null, tags: [], dirty: false, original: null, cover: null };
  // ed.cover: pending change to the cover, applied on Save:
  //   { url } image on wook.pt, { bytes, preview } a chosen file, { remove: true }

  /* ---------- cover images (<database folder>/covers/<id>.jpg, kept by the local server) ---------- */

  const coverSrc = id => Store.apiUrl(`api/cover?id=${id}&v=${coverVersion}`);
  let coverVersion = Date.now();

  function showCover(src) {
    const img = $("#coverImg");
    $("#coverNone").hidden = !!src;
    img.hidden = !src;
    $("#coverRm").hidden = !src;
    const box = $("#coverBox");
    box.style.aspectRatio = "";
    if (src) {
      img.onerror = () => { img.hidden = true; $("#coverNone").hidden = false; $("#coverRm").hidden = true; box.style.aspectRatio = ""; };
      // the box takes the shape of the cover (within limits, so the form keeps its size)
      img.onload = () => {
        const r = img.naturalWidth / img.naturalHeight;
        if (r > 0) box.style.aspectRatio = String(Math.min(1.4, Math.max(0.6, r)));
      };
      img.src = src;
    } else img.removeAttribute("src");
    const canSave = Store.mode === "server";
    $("#coverFile").disabled = !canSave;
    $("#coverFile").parentElement.classList.toggle("disabled", !canSave);
    $("#coverFile").parentElement.title = canSave ? T("Choose an image file for the cover") : T("Covers need the local server (start.command)");
  }

  /* ---- cover from a file, or dragged and dropped onto the cover box ---- */

  const COVER_MAX = 1200;   // longest side of a stored cover, in pixels

  // scale the image down (keeping its proportions) and store it as JPEG
  async function shrinkImage(blob) {
    const bmp = await createImageBitmap(blob);
    const k = Math.min(1, COVER_MAX / Math.max(bmp.width, bmp.height));
    const w = Math.round(bmp.width * k), h = Math.round(bmp.height * k);
    const cv = document.createElement("canvas");
    cv.width = w; cv.height = h;
    const g = cv.getContext("2d");
    g.fillStyle = "#fff";           // transparent PNGs: white background
    g.fillRect(0, 0, w, h);
    g.drawImage(bmp, 0, 0, w, h);
    bmp.close && bmp.close();
    return await new Promise((res, rej) => cv.toBlob(b => b ? res(b) : rej(new Error("toBlob")), "image/jpeg", 0.9));
  }

  async function setCoverBlob(blob) {
    if (Store.mode !== "server") { App.toast(T("Covers need the local server (start.command)"), "error"); return; }
    if (blob.type && !/^image\/|octet-stream/.test(blob.type)) { App.toast(T("That is not an image."), "error"); return; }
    if (blob.size > 25 * 1024 * 1024) { App.toast(T("That image is too big (more than 25 MB)."), "error"); return; }
    let jpg;
    try { jpg = await shrinkImage(blob); }
    catch { App.toast(T("That image could not be read."), "error"); return; }
    const bytes = new Uint8Array(await jpg.arrayBuffer());
    const preview = URL.createObjectURL(jpg);
    ed.cover = { bytes, preview };
    ed.dirty = true;
    showCover(preview);
    App.toast(T("New cover: {w} × {h}. Press Save to keep it.", await imgSize(preview)), "ok");
  }

  const imgSize = src => new Promise(res => { const i = new Image(); i.onload = () => res({ w: i.naturalWidth, h: i.naturalHeight }); i.onerror = () => res({ w: "?", h: "?" }); i.src = src; });

  // address of an image dragged from a web page
  function droppedUrl(dt) {
    const html = dt.getData("text/html");
    if (html) {
      const m = html.match(/<img[^>]+src=["']([^"']+)["']/i);
      if (m) return m[1].replace(/&amp;/g, "&");
    }
    const uri = (dt.getData("text/uri-list") || dt.getData("text/plain") || "").split(/\r?\n/).find(l => l && !l.startsWith("#"));
    return uri && /^(https?:|data:image\/)/i.test(uri.trim()) ? uri.trim() : "";
  }

  function wireCoverDrop() {
    const box = $("#coverBox");
    let depth = 0;
    box.title = T("Drop an image here (a file, or an image dragged from a web page)");
    box.addEventListener("dragenter", e => { e.preventDefault(); depth++; box.classList.add("drop"); });
    box.addEventListener("dragover", e => { e.preventDefault(); e.dataTransfer.dropEffect = "copy"; });
    box.addEventListener("dragleave", () => { if (--depth <= 0) { depth = 0; box.classList.remove("drop"); } });
    box.addEventListener("drop", async e => {
      e.preventDefault();
      depth = 0;
      box.classList.remove("drop");
      const file = [...e.dataTransfer.files].find(f => f.type.startsWith("image/")) || e.dataTransfer.files[0];
      if (file) return setCoverBlob(file);
      const url = droppedUrl(e.dataTransfer);
      if (!url) { App.toast(T("Drop an image file, or an image from a web page."), "error"); return; }
      box.classList.add("busy");
      try {
        let blob;
        if (url.startsWith("data:")) blob = await (await fetch(url)).blob();
        else {
          const r = await fetch(Store.apiUrl("api/image?url=" + encodeURIComponent(url)));
          if (!r.ok) throw new Error((await r.json().catch(() => ({}))).error || r.status);
          blob = await r.blob();
        }
        await setCoverBlob(blob);
      } catch (err) {
        App.toast(T("The image could not be fetched: {error}", { error: err.message }), "error");
      } finally { box.classList.remove("busy"); }
    });
  }

  async function saveCover(id) {
    const c = ed.cover;
    if (!c || Store.mode !== "server") return;
    try {
      let r;
      if (c.remove) r = await fetch(Store.apiUrl(`api/cover?id=${id}`), { method: "DELETE" });
      else if (c.url) r = await fetch(Store.apiUrl(`api/cover?id=${id}&url=${encodeURIComponent(c.url)}`), { method: "POST" });
      else r = await fetch(Store.apiUrl(`api/cover?id=${id}`), { method: "POST", body: c.bytes });
      if (!r.ok) throw new Error((await r.json().catch(() => ({}))).error || r.status);
      coverVersion = Date.now();
    } catch (e) { App.toast(T("The cover could not be saved: {error}", { error: e.message }), "error"); }
    ed.cover = null;
  }

  function titleCase(s) {
    let i = 0;
    return s.replace(/[^\s]+/g, w => {
      const first = i++ === 0;
      const up = w.toUpperCase();
      const bare = up.replace(/[^\p{L}\p{N}]/gu, "");
      if (words.upper.has(bare)) return up;
      const low = w.toLowerCase();
      if (!first && words.lower.has(low.replace(/[^\p{L}\p{N}]/gu, ""))) return low;
      return low.replace(/(^|[-'’(])(\p{L})/gu, (m, p, c) => p + c.toUpperCase());
    });
  }

  // ISBN as digits (and a final X), whatever spaces, dashes or "ISBN" prefix were typed
  const isbnDigits = v => String(v || "").toUpperCase().replace(/^\s*ISBN(-1[03])?:?/, "").replace(/[^0-9X]/g, "");

  function isbnStatus(v) {
    const s = isbnDigits(v);
    if (!s) return "";
    if (/^\d{13}$/.test(s)) {
      const sum = [...s].reduce((a, d, i) => a + Number(d) * (i % 2 ? 3 : 1), 0);
      return sum % 10 === 0 ? "ok" : "bad";
    }
    if (/^\d{9}[\dX]$/.test(s)) {
      const sum = [...s].reduce((a, d, i) => a + (d === "X" ? 10 : Number(d)) * (10 - i), 0);
      return sum % 11 === 0 ? "ok" : "bad";
    }
    return "bad";
  }

  function fieldHtml(f) {
    const id = "e_" + f.col;
    const span = f.span || (f.wide ? 12 : f.half ? 6 : 3);
    const cls = `field s-${span}` + (f.narrow ? " narrow" : "") + (f.newRow ? " new-row" : "") + (f.type === "textarea" ? " area" : "");
    let input;
    if (f.type === "textarea") {
      input = `<textarea id="${id}" name="${f.col}" rows="8"></textarea>`;
    } else if (f.type === "tags") {
      input = `<div class="tags" id="${id}"><span class="chips"></span>
        <input class="tag-input" list="dl_alltags" placeholder="Add a tag and press Enter" autocomplete="off"></div>`;
    } else {
      const type = f.type === "int" ? `type="number" step="1" min="1" inputmode="numeric"` : `type="text"`;
      const list = f.lookup ? `list="dl_${f.lookup}"` : f.suggest ? `list="dl_s_${f.col}"` : "";
      const max = f.max ? `maxlength="${f.max}"` : "";
      input = `<input id="${id}" name="${f.col}" ${type} ${list} ${max} autocomplete="off" ${f.required ? "required" : ""}>`;
      if (f.titleCase) input = `<div class="with-btn">${input}<button type="button" class="btn small" data-act="titlecase" title="Title case">Aa</button></div>`;
    }
    const hint = f.isbn ? `<small class="hint" data-isbn="${f.col}"></small>` : "";
    if (f.nolabel) input = input.replace(`id="${id}"`, `id="${id}" aria-label="${esc(T(f.label))}"`);
    const wiki = f.wiki ? ` <a href="#" class="wiki-link" data-act="wiki" title="${esc(T("Open the Wikipedia page of the author in a new tab"))}">`
      + `<svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round"><path d="M10 14a5 5 0 0 0 7.07 0l3-3a5 5 0 0 0-7.07-7.07l-1.5 1.5"/><path d="M14 10a5 5 0 0 0-7.07 0l-3 3a5 5 0 0 0 7.07 7.07l1.5-1.5"/></svg></a>` : "";
    const allBy = f.wiki ? `<a href="#" class="all-by" data-act="allby" title="${esc(T("Close this window and show all the books of this author in the list"))}">${esc(T("All the books by this author"))}</a>` : "";
    const label = f.nolabel ? "" : `<label for="${id}"${f.wiki ? ' class="lbl-row"' : ""}>${esc(T(f.label))}${f.required ? " *" : ""}${wiki}${allBy}</label>`;
    return `<div class="${cls}${f.nolabel ? " nolabel" : ""}">${label}${input}${hint}</div>`;
  }

  function buildEditor() {
    const dlg = $("#editor");
    const lookupsUsed = [...new Set(F.fields.map(f => f.lookup).filter(Boolean))];
    dlg.innerHTML = `
      <form method="dialog" id="edForm" novalidate>
        <header class="ed-head">
          <div class="ed-titles"><h2 id="edTitle"></h2><div class="ed-sub" id="edSub"></div></div>
          <button type="button" class="btn small" data-act="first" title="First in the list (Alt+Home)">« First</button>
          <button type="button" class="btn small" data-act="prev" title="Previous (Alt+←)">‹ Previous</button>
          <button type="button" class="btn small" data-act="next" title="Next (Alt+→)">Next ›</button>
          <button type="button" class="btn small" data-act="last" title="Last in the list (Alt+End)">Last »</button>
          <button type="button" class="btn small ed-close" data-act="close" title="Close (Esc)">✕</button>
        </header>
        <div class="ed-main">
          <aside class="ed-cover">
            <div class="cover-box" id="coverBox">
              <img id="coverImg" alt="" hidden>
              <span class="cover-none" id="coverNone">No cover</span>
            </div>
            <div class="cover-btns">
              <label class="btn small" title="Choose an image file for the cover">Change…<input type="file" id="coverFile" accept="image/*" hidden></label>
              <button type="button" class="btn small ghost" data-act="rmcover" id="coverRm">Remove</button>
            </div>
          </aside>
          <div class="ed-right">
            <nav class="tabs">${F.groups.map((g, i) =>
              `<button type="button" data-tab="${g.id}" class="${i === 0 ? "active" : ""}">${esc(T(g.label))}</button>`).join("")}</nav>
            <div class="ed-body">
              ${F.groups.map((g, i) => `<section class="pane" data-pane="${g.id}" ${i ? "hidden" : ""}>
                ${F.fields.filter(f => f.group === g.id).map(fieldHtml).join("")}</section>`).join("")}
            </div>
          </div>
        </div>
        <div class="ed-modline"><span class="dlg-status"></span><span class="muted small" id="edModified"></span></div>
        <footer class="ed-foot">
          <button type="button" class="btn" data-act="duplicate" title="Create a new record with this data">Duplicate</button>
          <button type="button" class="btn" data-act="wookfill" title="Fill the empty fields (and the cover) from wook.pt, using the ISBN">Fill from wook.pt</button>
          <button type="button" class="btn" data-act="wookpage" title="Show this book's page on wook.pt in a new tab (by ISBN, or by title and author)">Open on wook.pt</button>
          <button type="button" class="btn" data-act="websearch" title="Search the web for this book in a new tab (by title and author)">Search web</button>
          <span class="spacer"></span>
          <button type="button" class="btn" data-act="close" title="Close the window (Esc)">Close</button>
          <button type="button" class="btn" data-act="savestay" title="Save and keep this record open (Ctrl+S)">Save</button>
          <button type="button" class="btn" data-act="savenext" title="Save and open the next in the list (Alt+Enter)">Save and next</button>
          <button type="submit" class="btn primary" title="Save and close the window (Ctrl+Enter)">Save and close</button>
        </footer>
      </form>
      ${lookupsUsed.map(c => `<datalist id="dl_${c}"></datalist>`).join("")}
      ${F.fields.filter(f => f.suggest).map(f => `<datalist id="dl_s_${f.col}"></datalist>`).join("")}`;

    I18N.translate(dlg);
    const form = $("#edForm");
    form.addEventListener("input", e => {
      ed.dirty = true;
      // number boxes: whole numbers from 1 up (no 0, no negatives)
      if (e.target.type === "number" && e.target.value !== "" && !(parseInt(e.target.value, 10) >= 1)) e.target.value = "";
      if (e.target.name && fieldByCol[e.target.name] && fieldByCol[e.target.name].isbn) showIsbn(e.target.name);
    });
    form.addEventListener("submit", e => { e.preventDefault(); saveEditor(); });
    form.addEventListener("click", e => {
      const b = e.target.closest("[data-act],[data-tab]");
      if (!b) return;
      if (b.dataset.tab) return showTab(b.dataset.tab);
      const act = b.dataset.act;
      if (act === "close") closeEditor();
      else if (act === "savestay") saveAndStay();
      else if (act === "savenext") saveAndNext();
      else if (act === "first") jump(0);
      else if (act === "last") jump(Infinity);
      else if (act === "duplicate") duplicate();
      else if (act === "websearch") webSearch();
      else if (act === "wookpage") openWookPage();
      else if (act === "wiki") { e.preventDefault(); openWikipedia(); }
      else if (act === "allby") { e.preventDefault(); allByAuthor(); }
      else if (act === "wookfill") fillEmptyFromWook(b);
      else if (act === "rmcover") { ed.cover = { remove: true }; ed.dirty = true; showCover(null); }
      else if (act === "prev") step(-1);
      else if (act === "next") step(1);
      else if (act === "titlecase") {
        const inp = b.previousElementSibling;
        inp.value = titleCase(inp.value);
        ed.dirty = true;
      } else if (act === "rmtag") {
        ed.tags.splice(Number(b.dataset.i), 1);
        ed.dirty = true;
        renderTags();
      }
    });
    $("#coverFile").addEventListener("change", async e => {
      const file = e.target.files[0];
      e.target.value = "";
      if (file) setCoverBlob(file);
    });
    wireCoverDrop();
    const tagInput = $(".tag-input", form);
    const addTag = () => {
      const parts = tagInput.value.split(/[|,]/).map(t => t.trim()).filter(Boolean);
      for (const t of parts) if (!ed.tags.some(x => norm(x) === norm(t))) ed.tags.push(t);
      if (parts.length) { ed.dirty = true; renderTags(); }
      tagInput.value = "";
    };
    tagInput.addEventListener("keydown", e => {
      if (e.key === "Enter" || e.key === ",") { e.preventDefault(); addTag(); }
      else if (e.key === "Backspace" && !tagInput.value && ed.tags.length) { ed.tags.pop(); ed.dirty = true; renderTags(); }
    });
    tagInput.addEventListener("change", addTag);
    dlg.addEventListener("cancel", e => { e.preventDefault(); closeEditor(); });
    dlg.addEventListener("keydown", e => {
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "s") { e.preventDefault(); saveAndStay(); }
      else if ((e.ctrlKey || e.metaKey) && e.key === "Enter") { e.preventDefault(); saveEditor(); }
      else if (e.altKey && e.key === "Enter") { e.preventDefault(); saveAndNext(); }
      else if (e.altKey && e.key === "Home") { e.preventDefault(); jump(0); }
      else if (e.altKey && e.key === "End") { e.preventDefault(); jump(Infinity); }
      else if (e.altKey && e.key === "ArrowLeft") { e.preventDefault(); step(-1); }
      else if (e.altKey && e.key === "ArrowRight") { e.preventDefault(); step(1); }
    });
  }

  function fillDatalists() {
    for (const col of new Set(F.fields.map(f => f.lookup).filter(Boolean))) {
      const dl = $(`#dl_${col}`);
      if (dl) dl.innerHTML = App.lookupValues(col).map(v => `<option value="${esc(v)}">`).join("");
    }
    // values already used in the column, most used first
    for (const f of F.fields.filter(x => x.suggest)) {
      const vals = Store.q(`SELECT ${f.col} AS v FROM books WHERE COALESCE(${f.col},'')<>'' GROUP BY 1 ORDER BY count(*) DESC, 1`);
      $(`#dl_s_${f.col}`).innerHTML = vals.map(r => `<option value="${esc(r.v)}">`).join("");
    }
  }

  function showTab(id) {
    $$("#editor .tabs button").forEach(b => b.classList.toggle("active", b.dataset.tab === id));
    $$("#editor .pane").forEach(p => { p.hidden = p.dataset.pane !== id; });
  }

  function renderTags() {
    $("#e_pu_tags .chips").innerHTML = ed.tags.map((t, i) =>
      `<span class="chip">${esc(t)}<button type="button" data-act="rmtag" data-i="${i}" title="${T("Remove")}">×</button></span>`).join("");
  }

  function showIsbn(col) {
    const el = $(`[data-isbn="${col}"]`);
    const st = isbnStatus($(`#e_${col}`).value);
    el.textContent = st === "ok" ? "✓ " + T("Valid ISBN") : st === "bad" ? "⚠ " + T("ISBN check digit is not valid") : "";
    el.className = "hint " + st;
  }

  function fillForm(data) {
    for (const f of F.fields) {
      if (f.type === "tags") continue;
      $(`#e_${f.col}`).value = data[f.col] == null ? "" : data[f.col];
    }
    ed.tags = splitTags(data.pu_tags);
    renderTags();
    for (const f of F.fields) if (f.isbn) showIsbn(f.col);
  }

  function collect() {
    const v = {};
    for (const f of F.fields) {
      if (f.type === "tags") continue;
      const raw = $(`#e_${f.col}`).value;
      const s = f.type === "textarea" ? raw.replace(/\s+$/, "") : raw.trim();
      if (f.type === "int") { const n = parseInt(s, 10); v[f.col] = n >= 1 ? n : null; }
      else v[f.col] = s;
    }
    const pending = $("#e_pu_tags .tag-input").value.trim();
    if (pending && !ed.tags.some(x => norm(x) === norm(pending))) ed.tags.push(pending);
    v.pu_tags = ed.tags.join("|");
    return v;
  }

  function openEditor(id, preset, heading) {
    const dlg = $("#editor");
    ed.id = id;
    ed.dirty = !!preset;
    let data;
    if (id) {
      data = Store.q("SELECT * FROM books WHERE pu_id=?", [id])[0];
      if (!data) { App.toast(T("Record not found."), "error"); return; }
      $("#edTitle").textContent = data.pu_title || T("(untitled)");
      $("#edSub").innerHTML = subLine(data);
      $("#edModified").textContent = data.pu_modified ? T("Modified {date}", { date: App.fmtDate(data.pu_modified) }) : "";
    } else {
      data = preset || newDefaults();
      $("#edTitle").textContent = heading || (preset ? T("New book (duplicate)") : T("New book"));
      $("#edSub").innerHTML = "";
      $("#edModified").textContent = "";
    }
    for (const act of ["duplicate", "first", "prev", "next", "last", "savenext"]) $(`[data-act=${act}]`, dlg).hidden = !id;
    $(".dlg-status", dlg).textContent = "";
    ed.cover = preset && preset._coverUrl ? { url: preset._coverUrl } : null;
    showCover(id ? coverSrc(id) : ed.cover ? ed.cover.url : null);
    fillForm(data);
    ed.original = JSON.stringify(collect());
    if (!dlg.open) { showTab(F.groups[0].id); dlg.showModal(); }
    $("#e_pu_title").focus();
  }

  // "#12 · by Author · Publisher · Year", like the subtitle of an album page
  function subLine(d) {
    const parts = [`#${d.pu_id}`];
    if (d.pu_sub_title) parts.push(esc(d.pu_sub_title));
    if (d.pu_author) parts.push(T("by {author}", { author: `<span class="by">${esc(d.pu_author)}</span>` }));
    if (d.pu_publisher) parts.push(esc(d.pu_publisher));
    if (d.pu_year) parts.push(esc(d.pu_year));
    return parts.join('<span class="dot">·</span>');
  }

  function newDefaults() {
    const d = {};
    for (const [col, key] of Object.entries(F.defaultsFromParams)) d[col] = Store.param(key, "");
    d.pu_volume = 1;
    return d;
  }

  function hasChanges() {
    return ed.dirty && (JSON.stringify(collect()) !== ed.original || !!ed.cover);
  }

  // unsaved changes: "Save changes and <verb>" (default) / "Don't save" / "Cancel"
  function askSave(verb) {
    const dlg = $("#saveDlg");
    $("#saveGo").textContent = { close: T("Save changes and close"), continue: T("Save changes and continue"),
      duplicate: T("Save changes and duplicate") }[verb] || T("Save changes and continue");
    return new Promise(res => {
      const done = v => { dlg.close(); res(v); };
      $("#saveGo").onclick = () => done("save");
      $("#saveDiscard").onclick = () => done("discard");
      $("#saveCancel").onclick = () => done("cancel");
      dlg.oncancel = e => { e.preventDefault(); done("cancel"); };
      dlg.showModal();
      $("#saveGo").focus();
    });
  }

  // true when it is fine to leave the current record (saved, discarded or unchanged)
  async function resolveChanges(verb) {
    if (!hasChanges()) return true;
    const a = await askSave(verb);
    if (a === "cancel") return false;
    if (a === "save") return await saveEditor({ stay: true });
    return true;
  }

  async function closeEditor(force) {
    if (!force && !(await resolveChanges("close"))) return false;
    $("#editor").close();
    return true;
  }

  async function step(delta) {
    if (!ed.id) return;
    const i = view.findIndex(r => r.pu_id === ed.id);
    const next = view[i + delta];
    if (!next) { App.toast(delta < 0 ? T("This is the first in the list.") : T("This is the last in the list.")); return; }
    if (!(await resolveChanges("continue"))) return;
    openEditor(next.pu_id);
  }

  // first (0) or last (Infinity) record of the list
  async function jump(where) {
    if (!ed.id || !view.length) return;
    const target = view[where === 0 ? 0 : view.length - 1];
    if (target.pu_id === ed.id) { App.toast(where === 0 ? T("This is the first in the list.") : T("This is the last in the list.")); return; }
    if (!(await resolveChanges("continue"))) return;
    openEditor(target.pu_id);
  }

  // save, keep the window open on the saved record
  async function saveAndStay() {
    if (!(await saveEditor({ stay: true }))) return;
    openEditor(ed.lastSaved);
  }

  // save, then open the next record in the list
  async function saveAndNext() {
    if (!ed.id) return saveAndStay();
    const id = ed.id;
    if (hasChanges() && !(await saveEditor({ stay: true }))) return;
    const i = view.findIndex(r => r.pu_id === id);
    const next = view[i + 1];
    if (!next) { openEditor(id); App.toast(T("This is the last in the list.")); return; }
    openEditor(next.pu_id);
  }

  async function duplicate() {
    if (!(await resolveChanges("duplicate"))) return;
    const data = Store.q("SELECT * FROM books WHERE pu_id=?", [ed.id])[0];
    openEditor(null, data);
  }

  // opts.stay: keep the editor open (the caller moves to another record)
  async function saveEditor(opts = {}) {
    const v = collect();
    if (!v.pu_title) { showTab(F.groups[0].id); $("#e_pu_title").focus(); App.toast(T("The title is required."), "error"); return false; }
    if (v.pu_isbn) {
      const dup = Store.q("SELECT pu_id, pu_title FROM books WHERE pu_isbn=? AND pu_id<>?", [v.pu_isbn, ed.id || -1]);
      if (dup.length && !confirm(T("A book with this ISBN already exists:") + `\n#${dup[0].pu_id} ${dup[0].pu_title}\n\n` + T("Save anyway?"))) return false;
    }
    const cols = Object.keys(v);
    const stamp = App.nowStamp();
    let id = ed.id;
    const isNew = !id;
    try {
      Store.tx(() => {
        if (id) {
          Store.run(`UPDATE books SET ${cols.map(c => c + "=?").join(", ")}, pu_modified=? WHERE pu_id=?`,
            [...cols.map(c => v[c]), stamp, id]);
        } else {
          Store.run(`INSERT INTO books (${cols.join(", ")}, pu_modified) VALUES (${cols.map(() => "?").join(", ")}, ?)`,
            [...cols.map(c => v[c]), stamp]);
          id = Store.q("SELECT last_insert_rowid() AS id")[0].id;
          for (const [col, key] of Object.entries(F.defaultsFromParams)) if (v[col]) Store.setParam(key, v[col]);
        }
        Store.run("DELETE FROM tags_reference WHERE tags_ref_book=?", [id]);
        for (const t of ed.tags) Store.run("INSERT INTO tags_reference (tags_ref_book, tags_ref_key) VALUES (?, ?)", [id, t]);
      });
    } catch (e) { App.toast(T("Error saving: {error}", { error: e.message }), "error"); return false; }
    if (!(await App.commit(isNew ? T("Book added.") : T("Changes saved.")))) return false;
    await saveCover(id);
    ed.dirty = false;
    ed.lastSaved = id;
    loadRows();
    fillFilterOptions();
    fillDatalists();
    if (!opts.stay) closeEditor(true);
    if (isNew) {
      // show the new record even if the current filters would hide it
      applyFilters();
      if (!view.some(r => r.pu_id === id)) clearFilters(false);
      applyFilters();
      const i = view.findIndex(r => r.pu_id === id);
      if (i >= 0) page = Math.floor(i / pageSize);
    }
    render(id);
    return true;
  }

  async function deleteBook() {
    const title = $("#e_pu_title").value;
    if (!confirm(T("Delete \"{title}\" (#{id})?", { title, id: ed.id }) + "\n\n" + T("This cannot be undone."))) return;
    const id = ed.id;
    try {
      Store.tx(() => {
        Store.run("DELETE FROM tags_reference WHERE tags_ref_book=?", [id]);
        Store.run("DELETE FROM books WHERE pu_id=?", [id]);
      });
    } catch (e) { App.toast(T("Error deleting: {error}", { error: e.message }), "error"); return; }
    if (!(await App.commit(T("Book deleted.")))) return;
    selected.delete(id);
    if (Store.mode === "server") fetch(Store.apiUrl(`api/cover?id=${id}`), { method: "DELETE" }).catch(() => {});
    closeEditor(true);
    loadRows();
    fillFilterOptions();
    render();
  }

  /* ================= web search and wook.pt ================= */

  // search the web by title and author (the ISBN only when there is no title)
  function webSearch() {
    const title = $("#e_pu_title").value.trim();
    const author = $("#e_pu_author").value.trim();
    let q = "";
    if (title) q = `"${title}"` + (author && !/^v[aá]rios$/i.test(author) ? ` ${author}` : "");
    else q = isbnDigits($("#e_pu_isbn").value) || isbnDigits($("#e_pu_isbn10").value) || "";
    if (!q) { App.toast(T("Fill in the title first.")); return; }
    window.open(window.APP_CONFIG.webSearch.replace("{q}", encodeURIComponent(q)), "_blank", "noopener");
  }

  // the author's page on Wikipedia, in the language of the app (Wikipedia's search goes straight to
  // the article when the name matches one)
  function openWikipedia() {
    const author = $("#e_pu_author").value.trim();
    if (!author || /^v[aá]rios$/i.test(author)) { App.toast(T("Fill in the author first.")); return; }
    const lang = (document.documentElement.lang || "pt").slice(0, 2);
    const tpl = window.APP_CONFIG.wikipedia || "https://{lang}.wikipedia.org/w/index.php?search={q}";
    window.open(tpl.replace("{lang}", lang).replace("{q}", encodeURIComponent(author)), "_blank", "noopener");
  }

  // close the form and show every book of this author in the list
  async function allByAuthor() {
    const author = $("#e_pu_author").value.trim();
    if (!author) { App.toast(T("Fill in the author first.")); return; }
    if (!(await closeEditor())) return;
    filterBy("pu_author", author);
  }

  function openWookPage() {
    const isbn = [$("#e_pu_isbn").value, $("#e_pu_isbn10").value].find(v => isbnStatus(v) === "ok");
    let url;
    if (isbn) url = window.APP_CONFIG.wookSearch.replace("{isbn}", isbnDigits(isbn));
    else {
      const q = [$("#e_pu_title").value, $("#e_pu_author").value].filter(s => s && s !== "Varios").join(" ").trim();
      if (!q) { App.toast(T("Fill in the ISBN or the title first.")); return; }
      url = "https://www.wook.pt/pesquisa?keyword=" + encodeURIComponent(q);
    }
    window.open(url, "_blank", "noopener");
  }

  function openIsbnDialog() {
    $("#isbnInput").value = "";
    isbnMsg(Store.mode === "server"
      ? T("Fills in a new record with the details from wook.pt.")
      : T("Opens the book on wook.pt in a new tab. (Start the app with start.command to fill in the details automatically.)"));
    isbnBusy(false);
    $("#isbnDlg").showModal();
    $("#isbnInput").focus();
  }

  const isbnMsg = (html, kind = "muted") => { $("#isbnMsg").className = "small " + kind; $("#isbnMsg").innerHTML = html; };
  function isbnBusy(on) {
    const b = $("#isbnForm button[type=submit]");
    b.disabled = on;
    b.textContent = on ? T("Looking up…") : T("Look up on wook.pt");
  }

  // lookup failed: stay in the dialog and offer the wook.pt page (a click, so no pop-up blocker)
  function isbnFailed(msg, pageUrl, preset) {
    isbnBusy(false);
    isbnMsg(`<span class="error-text">${esc(msg)}</span><br>` +
      (pageUrl ? `<a href="${esc(pageUrl)}" target="_blank" rel="noopener">${T("Open on wook.pt")}</a> · ` : "") +
      `<a href="#" id="isbnManual">${T("Fill in by hand")}</a>`, "");
    $("#isbnManual").onclick = e => {
      e.preventDefault();
      $("#isbnDlg").close();
      openEditor(null, preset, T("New book") + (preset.pu_isbn ? " · ISBN " + preset.pu_isbn : ""));
    };
  }

  async function wookFetch(query) {
    try {
      const r = await fetch("api/wook?" + query, { cache: "no-store" });
      return await r.json();
    } catch { return { found: false, error: T("the local server did not answer") }; }
  }

  function findIsbn(isbn) {
    return Store.q("SELECT pu_id, pu_title FROM books WHERE replace(replace(pu_isbn,'-',''),' ','')=? OR pu_isbn10=?", [isbn, isbn]);
  }

  async function lookupIsbn() {
    const raw = $("#isbnInput").value.trim();
    if (/^https?:\/\/([\w-]+\.)*wook\.pt\//i.test(raw)) return lookupLink(raw);
    const isbn = isbnDigits(raw);
    if (isbn.length !== 10 && isbn.length !== 13) { isbnMsg(T("Type an ISBN (10 or 13 digits) or paste a wook.pt link."), "error-text"); return; }
    const have = findIsbn(isbn);
    if (have.length && confirm(T("You already have this ISBN:") + `\n#${have[0].pu_id} ${have[0].pu_title}\n\n` + T("Open that record instead?"))) {
      $("#isbnDlg").close();
      openEditor(have[0].pu_id);
      return;
    }
    const pageUrl = window.APP_CONFIG.wookSearch.replace("{isbn}", isbn);
    const preset = newDefaults();
    preset.pu_isbn = isbn;
    if (Store.mode !== "server") {
      // no server to read the page: show it in a new tab and start a record by hand
      window.open(pageUrl, "_blank", "noopener");
      $("#isbnDlg").close();
      openEditor(null, preset, T("New book") + " · ISBN " + isbn);
      return;
    }
    isbnBusy(true);
    isbnMsg(T("Looking up the ISBN on wook.pt…"));
    const d = await wookFetch("isbn=" + isbn);
    if (!d.found) { isbnFailed(d.error ? "wook.pt: " + d.error : T("This ISBN was not found on wook.pt."), pageUrl, preset); return; }
    $("#isbnDlg").close();
    fillFromWook(d, preset);
  }

  // a wook.pt page link
  async function lookupLink(link) {
    if (Store.mode !== "server") { isbnMsg(T("Reading a wook.pt page needs the local server (start.command)."), "error-text"); return; }
    isbnBusy(true);
    isbnMsg(T("Reading the wook.pt page…"));
    const d = await wookFetch("url=" + encodeURIComponent(link));
    if (!d.found) { isbnFailed(d.error ? "wook.pt: " + d.error : T("Could not read that page."), link, newDefaults()); return; }
    $("#isbnDlg").close();
    const have = d.isbn ? findIsbn(d.isbn) : [];
    if (have.length && confirm(T("You already have this ISBN:") + `\n#${have[0].pu_id} ${have[0].pu_title}\n\n` + T("Open that record instead?"))) {
      openEditor(have[0].pu_id);
      return;
    }
    fillFromWook(d, newDefaults());
  }

  // wook.pt details -> form columns
  function wookMap(d) {
    return { pu_title: d.title, pu_author: d.author, pu_publisher: d.publisher, pu_isbn: d.isbn,
      pu_year: d.year, pu_edition_date: d.edition_date, pu_pages: d.pages, pu_language: d.language,
      pu_dimensions: d.dimensions, pu_cover: d.cover, pu_sinopse: d.synopsis, pu_price: d.price };
  }

  // subject "Livros em Inglês > Literatura > Romance" -> tags "literatura", "romance"
  function subjectTags(d, tags) {
    const added = [];
    for (const part of (d.subject || "").split(">").map(x => x.trim().toLowerCase())) {
      if (part && !/^livros\b/.test(part) && !tags.some(t => norm(t) === norm(part))) { tags.push(part); added.push(part); }
    }
    return added;
  }

  // Type of a book from wook.pt: one of the types in the list whose name appears in the wook.pt
  // subject (e.g. "Livros > Banda Desenhada > …"); empty when none does, so it is chosen by hand
  function wookType(d) {
    const lk = F.lookups.pu_type;
    if (!lk) return "";
    const subject = " " + norm((d.subject || "").replace(/[>\/,]/g, " ")) + " ";
    let best = "";
    for (const r of Store.q(`SELECT ${lk.name} AS n FROM ${lk.table}`)) {
      const n = norm(r.n || "");
      if (n && subject.includes(" " + n + " ") && n.length > norm(best).length) best = r.n;
    }
    return best;
  }

  function fillFromWook(d, preset) {
    for (const [k, v] of Object.entries(wookMap(d))) if (v) preset[k] = v;
    preset.pu_type = wookType(d);   // not the last type used: that is usually wrong for a new book
    const tags = splitTags(preset.pu_tags);
    subjectTags(d, tags);
    preset.pu_tags = tags.join("|");
    if (d.image) preset._coverUrl = d.image;
    openEditor(null, preset, T("New book · from wook.pt"));
    App.toast(T("Details filled in from wook.pt. Check them and press Save."), "ok");
  }

  // book form: fill only the empty fields (and the cover, if none) from wook.pt
  async function fillEmptyFromWook(btn) {
    if (Store.mode !== "server") { App.toast(T("This needs the local server (start.command)."), "error"); return; }
    const isbn = [isbnDigits($("#e_pu_isbn").value), isbnDigits($("#e_pu_isbn10").value)].find(x => x.length === 10 || x.length === 13) || "";
    if (!isbn) {
      showTab(fieldByCol.pu_isbn ? fieldByCol.pu_isbn.group : "general");
      $("#e_pu_isbn").focus();
      App.toast(T("Fill in the ISBN first."), "error");
      return;
    }
    const btnText = btn.textContent;
    btn.disabled = true;
    btn.textContent = T("Looking up…");
    const d = await wookFetch("isbn=" + isbn);
    btn.disabled = false;
    btn.textContent = btnText;
    if (!d.found) { App.toast(d.error ? "wook.pt: " + d.error : T("This ISBN was not found on wook.pt."), "error"); return; }
    const filled = [];   // [field label, value shown]
    for (const [col, v] of Object.entries(wookMap(d))) {
      const el = $("#e_" + col);
      if (el && v && !el.value.trim()) { el.value = v; filled.push([label(col), String(v)]); }
    }
    const added = subjectTags(d, ed.tags);
    if (added.length) { renderTags(); filled.push([T("Tags"), added.join(", ")]); }
    if (d.image && $("#coverImg").hidden) { ed.cover = { url: d.image }; showCover(d.image); filled.push([T("Cover"), T("image from wook.pt")]); }
    for (const f of F.fields) if (f.isbn) showIsbn(f.col);
    if (!filled.length) { App.messageBox(T("Fill from wook.pt"), `<p>${T("Nothing to fill: those fields already have values.")}</p>`); return; }
    ed.dirty = true;
    const short = t => t.length > 140 ? t.slice(0, 140) + "…" : t;
    App.toast(T("Filled from wook.pt: {n} field(s).", { n: filled.length }), "ok");
    await App.messageBox(T("Filled from wook.pt"), `
      <p>${T("These empty fields were filled in:")}</p>
      <dl class="info wook-filled">${filled.map(([k, v]) => `<dt>${esc(k)}</dt><dd>${esc(short(v))}</dd>`).join("")}</dl>
      <p class="muted small">${T("Nothing is saved yet: check the fields and press Save.")}</p>`);
  }

  function wireIsbn() {
    $("#btnIsbn").addEventListener("click", openIsbnDialog);
    $("#isbnForm").addEventListener("submit", e => { e.preventDefault(); lookupIsbn(); });
    $("#isbnCancel").addEventListener("click", () => $("#isbnDlg").close());
  }

  /* ================= link filters ================= */

  // show every book with this author / collection / year / series
  function filterBy(col, v) {
    clearFilters(false);
    if (F.filters.includes(col)) {
      const sel = $(`#f_${col}`);
      if (![...sel.options].some(o => o.value === v)) sel.add(new Option(v, v));
      sel.value = v;
    } else {
      extra[col] = v;
    }
    sort = { col: col === "pu_serie" ? "pu_volume_serie" : col === "pu_collection" ? "pu_volume_collection" : "pu_title", dir: 1 };
    page = 0;
    render();
    $(".table-wrap").scrollTop = 0;
  }

  /* ================= selection and batch edit ================= */

  let lastClicked = null;

  function toggleSel(id, on, range) {
    if (range && lastClicked != null) {
      const ids = view.map(r => r.pu_id);
      const a = ids.indexOf(lastClicked), b = ids.indexOf(id);
      if (a >= 0 && b >= 0) for (const x of ids.slice(Math.min(a, b), Math.max(a, b) + 1)) on ? selected.add(x) : selected.delete(x);
    }
    on ? selected.add(id) : selected.delete(id);
    lastClicked = id;
    render();
  }

  function renderSelBar() {
    const n = selected.size;
    $("#selBar").hidden = n === 0;
    if (!n) return;
    $("#selCount").textContent = n;
    const notIn = view.filter(r => !selected.has(r.pu_id)).length;
    $("#selAll").hidden = notIn === 0;
    $("#selAll").textContent = T("Select all {n} in the list", { n: view.length });
  }

  const batchFields = F.fields.filter(f => !["pu_title", "pu_tags", "pu_isbn", "pu_isbn10", "pu_sinopse"].includes(f.col));

  function batchRow() {
    const div = document.createElement("div");
    div.className = "batch-row";
    div.innerHTML = `<select class="bf"><option value="">${T("Choose a field…")}</option>${batchFields.map(f =>
      `<option value="${f.col}">${esc(T(f.label))}</option>`).join("")}</select>
      <input class="bv" autocomplete="off" placeholder="${T("New value")}">
      <button type="button" class="btn small ghost" data-rm title="${T("Remove")}">×</button>`;
    $("#batchRows").appendChild(div);
    return div;
  }

  function wireBatch() {
    $("#selNone").addEventListener("click", () => { selected.clear(); render(); });
    $("#selAll").addEventListener("click", () => { for (const r of view) selected.add(r.pu_id); render(); });
    $("#batchEdit").addEventListener("click", () => {
      $("#batchN").textContent = T("{n} book(s)", { n: selected.size });
      $("#batchRows").innerHTML = "";
      $("#bTagAdd").value = $("#bTagRm").value = "";
      batchRow();
      $("#batchDlg").showModal();
    });
    $("#batchAddRow").addEventListener("click", () => batchRow().querySelector("select").focus());
    $("#batchCancel").addEventListener("click", () => $("#batchDlg").close());
    $("#batchRows").addEventListener("change", e => {
      if (!e.target.matches(".bf")) return;
      const f = fieldByCol[e.target.value];
      const inp = e.target.nextElementSibling;
      inp.type = f && f.type === "int" ? "number" : "text";
      if (f && f.lookup) inp.setAttribute("list", "dl_" + f.lookup); else inp.removeAttribute("list");
      inp.focus();
    });
    $("#batchRows").addEventListener("click", e => { if (e.target.closest("[data-rm]")) e.target.closest(".batch-row").remove(); });
    $("#batchForm").addEventListener("submit", e => { e.preventDefault(); applyBatch(); });
    $("#batchDelete").addEventListener("click", deleteSelected);
    $("#batchExport").addEventListener("click", exportSelected);
  }

  async function applyBatch() {
    const changes = [];
    for (const row of $$("#batchRows .batch-row")) {
      const col = row.querySelector(".bf").value;
      if (!col) continue;
      const f = fieldByCol[col];
      const raw = row.querySelector(".bv").value.trim();
      changes.push([col, f.type === "int" ? (raw === "" ? null : parseInt(raw, 10)) : raw]);
    }
    const tagAdd = $("#bTagAdd").value.trim(), tagRm = $("#bTagRm").value.trim();
    if (!changes.length && !tagAdd && !tagRm) { App.toast(T("Choose at least one field or tag to change.")); return; }
    const ids = [...selected];
    const desc = changes.map(([c, v]) => `• ${label(c)} → ${v === "" || v == null ? T("(empty)") : v}`)
      .concat(tagAdd ? ["• " + T("add tag \"{tag}\"", { tag: tagAdd })] : [], tagRm ? ["• " + T("remove tag \"{tag}\"", { tag: tagRm })] : []).join("\n");
    if (!confirm(T("Change {n} book(s)?", { n: ids.length }) + "\n\n" + desc)) return;
    const stamp = App.nowStamp();
    try {
      Store.tx(() => {
        const marks = ids.map(() => "?").join(",");
        if (changes.length) {
          Store.run(`UPDATE books SET ${changes.map(([c]) => c + "=?").join(", ")}, pu_modified=? WHERE pu_id IN (${marks})`,
            [...changes.map(([, v]) => v), stamp, ...ids]);
        }
        if (tagAdd || tagRm) {
          for (const b of Store.q(`SELECT pu_id, pu_tags FROM books WHERE pu_id IN (${marks})`, ids)) {
            let tags = splitTags(b.pu_tags);
            if (tagRm) tags = tags.filter(t => norm(t) !== norm(tagRm));
            if (tagAdd && !tags.some(t => norm(t) === norm(tagAdd))) tags.push(tagAdd);
            Store.run("UPDATE books SET pu_tags=?, pu_modified=? WHERE pu_id=?", [tags.join("|"), stamp, b.pu_id]);
            Store.run("DELETE FROM tags_reference WHERE tags_ref_book=?", [b.pu_id]);
            for (const t of tags) Store.run("INSERT INTO tags_reference (tags_ref_book, tags_ref_key) VALUES (?, ?)", [b.pu_id, t]);
          }
        }
      });
    } catch (err) { App.toast(T("Error: {error}", { error: err.message }), "error"); return; }
    if (!(await App.commit(`${ids.length} book(s) updated.`))) return;
    $("#batchDlg").close();
    loadRows();
    fillFilterOptions();
    fillDatalists();
    render();
  }

  // export package: books.json + manifest.json (+ covers/ when the server is running)
  async function exportSelected() {
    const ids = [...selected];
    const marks = ids.map(() => "?").join(",");
    const books = Store.q(`SELECT * FROM books WHERE pu_id IN (${marks}) ORDER BY pu_title COLLATE NOCASE`, ids);
    const manifest = { app: "Library", format: 1, exported: new Date().toISOString(), source: Store.name, count: books.length };
    const base = `library-export-${App.fileStamp()}-${books.length}-books`;
    if (Store.mode !== "server") {
      App.download(base + ".json", JSON.stringify({ manifest, books }, null, 1), "application/json");
      App.toast(T("Exported {n} book(s) without covers (covers need the local server).", { n: books.length }), "ok");
      return;
    }
    // where to save it: asked every time, starting in the folder used last time
    let last = "";
    try { last = localStorage.getItem("library.exportDir") || ""; } catch { /* none */ }
    const dir = await App.browseFile("folder", { title: T("Where to save the export of {n} book(s)?", { n: books.length }), ok: T("Save here"), start: last || "tmp" });
    if (!dir) return;
    try { localStorage.setItem("library.exportDir", dir); } catch { /* ignore */ }
    const btn = $("#batchExport");
    btn.disabled = true;
    try {
      const r = await fetch(Store.apiUrl(`api/package/export?save=${encodeURIComponent(base + ".zip")}&dir=${encodeURIComponent(dir)}`), {
        method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ manifest, books }) });
      const j = await r.json().catch(() => ({}));
      if (!r.ok) throw new Error(j.error || r.status);
      App.toast(T("Exported {n} book(s) with their covers.", { n: books.length }), "ok");
      const mb = (j.size / 1024 / 1024).toLocaleString(window.APP_CONFIG.locale, { maximumFractionDigits: 1 });
      await App.messageBox(T("Export finished"), `<dl class="info">
        <dt>${T("Books")}</dt><dd>${books.length}</dd>
        <dt>${T("Covers")}</dt><dd>${j.covers}</dd>
        <dt>${T("File")}</dt><dd><code>${esc(j.file)}</code><br><span class="muted">${mb} MB</span></dd>
        <dt>${T("Folder")}</dt><dd><code>${esc(j.path.replace(/[\\/][^\\/]+$/, ""))}</code></dd>
      </dl><p class="muted small">${T("Import it in another library with Settings → Import package.")}</p>`);
    } catch (e) { App.toast(T("Export failed: {error}", { error: e.message }), "error"); }
    btn.disabled = false;
  }

  async function deleteSelected() {
    const ids = [...selected];
    if (!confirm(T("Delete {n} book(s)?", { n: ids.length }) + "\n\n" + T("This cannot be undone."))) return;
    const marks = ids.map(() => "?").join(",");
    try {
      Store.tx(() => {
        Store.run(`DELETE FROM tags_reference WHERE tags_ref_book IN (${marks})`, ids);
        Store.run(`DELETE FROM books WHERE pu_id IN (${marks})`, ids);
      });
    } catch (err) { App.toast(T("Error: {error}", { error: err.message }), "error"); return; }
    if (!(await App.commit(`${ids.length} book(s) deleted.`))) return;
    if (Store.mode === "server") for (const id of ids) fetch(Store.apiUrl(`api/cover?id=${id}`), { method: "DELETE" }).catch(() => {});
    selected.clear();
    loadRows();
    fillFilterOptions();
    render();
  }

  /* ================= events ================= */


  /* ================= printing: the list as it is filtered, chosen columns, preview ================= */

  const PRINT_KEY = "library.print";
  const printable = [...new Set(["pu_id", ...available, "pu_sub_title", "pu_tags"])];
  let pr = null;      // {cols: [[col, on], …], orient, size}

  function printPrefs() {
    let p = {};
    try { p = JSON.parse(localStorage.getItem(PRINT_KEY) || "{}") || {}; } catch { /* none */ }
    const known = Array.isArray(p.cols) ? p.cols.filter(([c]) => printable.includes(c)) : [];
    const cols = known.length ? known : printable.map(c => [c, gridCols.includes(c)]);
    for (const c of printable) if (!cols.some(([x]) => x === c)) cols.push([c, false]);
    return { cols, orient: p.orient === "landscape" ? "landscape" : "portrait", size: p.size || "9.5" };
  }

  function savePrintPrefs() {
    try { localStorage.setItem(PRINT_KEY, JSON.stringify(pr)); } catch { /* ignore */ }
  }

  // the current filter, in words
  function describeFilter() {
    const parts = [];
    const q = $("#q").value.trim();
    if (q) parts.push(T("Search") + ": “" + q + "”"
      + (SCOPES.every(x => scope.has(x.key)) ? "" : " (" + SCOPES.filter(x => scope.has(x.key)).map(x => T(x.label)).join(", ") + ")"));
    for (const col of F.filters) {
      const v = $(`#f_${col}`).value;
      if (v !== "") parts.push(label(col) + ": " + (v === EMPTY ? T("(empty)") : v));
    }
    for (const [k, v] of Object.entries(extra)) parts.push((k === "tag" ? T("Tag") : label(k)) + ": " + (v === EMPTY ? T("(empty)") : v));
    return parts;
  }

  function openPrint() {
    pr = printPrefs();
    const parts = describeFilter();
    $("#prTitle").value = parts.length ? parts.join(" · ") : T("All the books");
    $("#prFilter").textContent = T("Filter: {f}", { f: parts.length ? parts.join(" · ") : T("none (all the books)") })
      + " — " + T("sorted by {col}", { col: label(sort.col) + (sort.dir < 0 ? " ↓" : "") });
    $("#prWhichList").textContent = T("The {n} book(s) in the list", { n: view.length });
    $("#prWhichSel").textContent = T("Only the {n} selected", { n: selected.size });
    $("#prWhichBox").hidden = selected.size === 0;
    $("input[name=prWhich][value=list]").checked = true;
    $(`input[name=prOrient][value=${pr.orient}]`).checked = true;
    $("#prSize").value = pr.size;
    renderPrintCols();
    $("#printDlg").showModal();
    printPreview();
  }

  function renderPrintCols() {
    $("#prCols").innerHTML = pr.cols.map(([c, on], i) => `<li data-c="${c}">
      <label class="check"><input type="checkbox" ${on ? "checked" : ""}${c === "pu_title" ? " disabled" : ""}> ${esc(gridLabel(c))}</label>
      <span class="pr-move"><button type="button" class="btn tiny ghost" data-mv="-1" ${i === 0 ? "disabled" : ""} title="${esc(T("Move up"))}">↑</button><button type="button" class="btn tiny ghost" data-mv="1" ${i === pr.cols.length - 1 ? "disabled" : ""} title="${esc(T("Move down"))}">↓</button></span></li>`).join("");
  }

  function printRows() {
    const sel = $("input[name=prWhich]:checked").value === "sel";
    return sel ? view.filter(r => selected.has(r.pu_id)) : view;
  }

  function printValue(r, c) {
    const v = r[c];
    if (v == null) return "";
    if (c === "pu_modified") return App.fmtDate(v);
    if (c === "pu_tags") return splitTags(v).join(", ");
    return String(v);
  }

  function printHtml() {
    const cols = pr.cols.filter(([c, on]) => on || c === "pu_title").map(([c]) => c);
    const list = printRows();
    const title = $("#prTitle").value.trim();
    const land = pr.orient === "landscape";
    const db = Store.alias || Store.name || "";
    const when = new Date().toLocaleString(window.APP_CONFIG.locale || undefined, { dateStyle: "short", timeStyle: "short" });
    const head = cols.map(c => `<th class="${isNum(c) ? "n" : ""}">${esc(gridLabel(c))}</th>`).join("");
    const body = list.map(r => "<tr>" + cols.map(c => `<td class="${isNum(c) ? "n" : ""}${c === "pu_title" ? " t" : ""}">${esc(printValue(r, c))}</td>`).join("") + "</tr>").join("");
    return `<!DOCTYPE html><html lang="${document.documentElement.lang}"><head><meta charset="utf-8"><title>${esc(title || T("Library"))}</title>
<style>
  @page { size: A4 ${land ? "landscape" : "portrait"}; margin: 12mm 11mm 13mm; }
  * { box-sizing: border-box; }
  body { margin: 0; color: #000; font: ${pr.size}pt/1.3 "Fira Sans", "Segoe UI", system-ui, -apple-system, sans-serif; }
  header { display: flex; justify-content: space-between; align-items: flex-end; gap: 12px; border-bottom: 1.6pt solid #000; padding-bottom: 4pt; margin-bottom: 6pt; }
  h1 { font-size: 1.45em; margin: 0; line-height: 1.2; }
  .meta { font-size: .85em; color: #444; text-align: right; white-space: nowrap; }
  table { width: 100%; border-collapse: collapse; }
  thead { display: table-header-group; }
  th { text-align: left; font-size: .8em; text-transform: uppercase; letter-spacing: .03em; color: #333; border-bottom: .9pt solid #000; padding: 3pt 4pt; }
  td { padding: 2.2pt 4pt; border-bottom: .4pt solid #c8c8c8; vertical-align: top; }
  td.t { font-weight: 600; }
  .n { text-align: right; white-space: nowrap; }
  tr { break-inside: avoid; }
  tbody tr:nth-child(even) td { background: #f3f3f3; }
  footer { margin-top: 6pt; font-size: .85em; color: #444; }
  @media print { tbody tr:nth-child(even) td { -webkit-print-color-adjust: exact; print-color-adjust: exact; } }
  @media screen {
    html { background: #8a8d94; }
    body { width: ${land ? 297 : 210}mm; min-height: ${land ? 210 : 297}mm; margin: 16px auto; padding: 12mm 11mm 13mm; background: #fff;
      box-shadow: 0 4px 18px rgba(0,0,0,.35);
      /* where the pages end (approximately) */
      background-image: repeating-linear-gradient(to bottom, transparent 0, transparent calc(${land ? 210 : 297}mm - 1px), #d33 calc(${land ? 210 : 297}mm - 1px), #d33 ${land ? 210 : 297}mm); }
  }
</style></head><body>
<header><h1>${esc(title)}</h1><div class="meta">${esc(db)}<br>${esc(T("{n} book(s)", { n: list.length }))} · ${esc(when)}</div></header>
<table><thead><tr>${head}</tr></thead><tbody>${body}</tbody></table>
<footer>${esc(T("{n} book(s)", { n: list.length }))}</footer>
</body></html>`;
  }

  // the same list straight into a PDF file (js/pdf.js), downloaded at once
  function savePdf() {
    const cols = pr.cols.filter(([c, on]) => on || c === "pu_title").map(([c]) => c);
    const list = printRows();
    const title = $("#prTitle").value.trim() || T("All the books");
    const db = Store.alias || Store.name || "";
    const when = new Date().toLocaleString(window.APP_CONFIG.locale || undefined, { dateStyle: "short", timeStyle: "short" });
    const blob = window.PDF.table({
      title, size: Number(pr.size), landscape: pr.orient === "landscape",
      meta: [db, T("{n} book(s)", { n: list.length }) + " · " + when],
      cols: cols.map(c => ({ label: gridLabel(c), num: isNum(c), bold: c === "pu_title" })),
      rows: list.map(r => cols.map(c => printValue(r, c))),
      footer: (p, n) => T("Page {p} of {n}", { p, n }),
      footerLeft: (window.APP_CONFIG.appName ? T(window.APP_CONFIG.appName) : "") + (db ? " · " + db : ""),
    });
    const slug = title.normalize("NFD").replace(/[\u0300-\u036f]/g, "").replace(/[^\w]+/g, "_").replace(/^_|_$/g, "").slice(0, 60) || "lista";
    const a = document.createElement("a");
    a.href = URL.createObjectURL(blob);
    a.download = `${slug}_${App.fileStamp ? App.fileStamp() : Date.now()}.pdf`;
    document.body.appendChild(a);
    a.click();
    setTimeout(() => { URL.revokeObjectURL(a.href); a.remove(); }, 2000);
    App.toast(T("PDF saved: {file} ({n} book(s))", { file: a.download, n: list.length }), "ok");
  }

  let previewTimer = null;
  function printPreview() {
    clearTimeout(previewTimer);
    previewTimer = setTimeout(() => {
      const f = $("#prFrame");
      f.srcdoc = printHtml();
      f.onload = fitPreview;
      const n = printRows().length;
      $("#prNote").textContent = T("Preview of {n} book(s) on A4 {o}. The red lines show roughly where the pages end; the print window shows the exact pages.",
        { n, o: pr.orient === "landscape" ? T("Horizontal").toLowerCase() : T("Vertical").toLowerCase() });
    }, 120);
  }

  // the page drawn to the width of the preview
  function fitPreview() {
    const f = $("#prFrame"), d = f.contentDocument;
    if (!d || !d.body) return;
    const pagePx = (pr.orient === "landscape" ? 297 : 210) * 96 / 25.4 + 40;
    const z = Math.min(1, ($("#prWrap").clientWidth - 4) / pagePx);
    d.documentElement.style.zoom = z;
  }

  function wirePrint() {
    $("#btnPrint").addEventListener("click", openPrint);
    $("#prCols").addEventListener("change", e => {
      const li = e.target.closest("li");
      const i = pr.cols.findIndex(([c]) => c === li.dataset.c);
      pr.cols[i][1] = e.target.checked;
      savePrintPrefs();
      printPreview();
    });
    $("#prCols").addEventListener("click", e => {
      const b = e.target.closest("[data-mv]");
      if (!b) return;
      const i = pr.cols.findIndex(([c]) => c === b.closest("li").dataset.c), j = i + Number(b.dataset.mv);
      if (j < 0 || j >= pr.cols.length) return;
      [pr.cols[i], pr.cols[j]] = [pr.cols[j], pr.cols[i]];
      renderPrintCols();
      savePrintPrefs();
      printPreview();
    });
    $("#prReset").addEventListener("click", () => {
      pr.cols = gridCols.map(c => [c, true]).concat(printable.filter(c => !gridCols.includes(c)).map(c => [c, false]));
      renderPrintCols();
      savePrintPrefs();
      printPreview();
    });
    $$("input[name=prOrient]").forEach(r => r.addEventListener("change", () => { pr.orient = r.value; savePrintPrefs(); printPreview(); }));
    $$("input[name=prWhich]").forEach(r => r.addEventListener("change", printPreview));
    $("#prSize").addEventListener("change", () => { pr.size = $("#prSize").value; savePrintPrefs(); printPreview(); });
    $("#prTitle").addEventListener("input", printPreview);
    $("#prClose").addEventListener("click", () => $("#printDlg").close());
    $("#prPdf").addEventListener("click", savePdf);
    $("#prGo").addEventListener("click", () => {
      const f = $("#prFrame");
      if (!f.contentWindow) return;
      f.contentDocument.documentElement.style.zoom = 1;
      f.contentWindow.focus();
      f.contentWindow.print();
      setTimeout(fitPreview, 500);
    });
    addEventListener("resize", () => { if ($("#printDlg").open) fitPreview(); });
  }

  function clearFilters(doRender = true) {
    $("#q").value = "";
    for (const col of F.filters) $(`#f_${col}`).value = "";
    extra = {};
    page = 0;
    if (doRender) render();
  }

  function wire() {
    let t;
    $("#q").addEventListener("input", () => { clearTimeout(t); t = setTimeout(() => { page = 0; render(); }, 150); });
    $("#filters").addEventListener("change", e => { if (e.target.matches("select")) { page = 0; render(); } });
    $("#clearFilters").addEventListener("click", () => clearFilters());
    $("#chips").addEventListener("click", e => {
      const b = e.target.closest("button[data-rm]");
      if (!b) return;
      delete extra[b.dataset.rm];
      page = 0;
      render();
    });

    $("#grid thead").addEventListener("click", e => {
      const th = e.target.closest("th[data-col]");
      if (!th) return;
      const col = th.dataset.col;
      sort = sort.col === col ? { col, dir: -sort.dir } : { col, dir: 1 };
      page = 0;
      render();
    });
    $("#grid tbody").addEventListener("click", e => {
      const tr = e.target.closest("tr[data-id]");
      if (!tr) return;
      const id = Number(tr.dataset.id);
      const link = e.target.closest("a.flt");
      if (link) { e.preventDefault(); filterBy(link.dataset.f, link.dataset.v); return; }
      if (e.target.closest(".sel-col")) {
        const cb = tr.querySelector("input[type=checkbox]");
        if (e.target !== cb) cb.checked = !cb.checked;
        toggleSel(id, cb.checked, e.shiftKey);
        return;
      }
      openEditor(id);
    });
    $("#grid thead").addEventListener("change", e => {
      if (e.target.id !== "selPage") return;
      for (const r of currentPage()) e.target.checked ? selected.add(r.pu_id) : selected.delete(r.pu_id);
      render();
    });

    $("#pager").addEventListener("click", e => {
      const b = e.target.closest("button[data-p]");
      if (!b) return;
      page = Number(b.dataset.p);
      render();
      $(".table-wrap").scrollTop = 0;
    });
    $("#pager").addEventListener("change", e => {
      if (e.target.id !== "pageInput") return;
      const pages = Math.max(1, Math.ceil(view.length / pageSize));
      page = Math.min(pages, Math.max(1, parseInt(e.target.value, 10) || 1)) - 1;
      render();
    });

    $("#btnNew").addEventListener("click", () => openEditor(null));

    document.addEventListener("keydown", e => {
      if ($("#editor").open) return;
      const typing = /INPUT|TEXTAREA|SELECT/.test(document.activeElement.tagName);
      if (e.key === "/" && !typing) { e.preventDefault(); $("#q").focus(); }
      else if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "n") { e.preventDefault(); openEditor(null); }
    });
    window.addEventListener("beforeunload", e => {
      if ($("#editor").open && hasChanges()) { e.preventDefault(); e.returnValue = ""; }
    });
  }

  App.boot(async () => {
    // "Columns" lives in the top bar, left of the database name
    const sw = $("#dbSwitch");
    if (sw && $("#btnCols")) { sw.before($("#btnCols")); $("#btnCols").classList.add("top-cols"); }
    if (sw && $("#btnPrint")) { $("#btnCols").before($("#btnPrint")); $("#btnPrint").classList.add("top-cols"); }
    const open = new URLSearchParams(location.search).get("id");
    if (!location.search) {
      const last = await lastFilter();
      if (last) history.replaceState(null, "", "?" + last);
    }
    pageSize = Number(window.APP_CONFIG.pageSize) || Number(Store.param("SHOW_RECORDS")) || 80;
    loadWords();
    buildEditor();
    readUrl();          // reads extra filters, which decide the columns loaded
    loadRows();
    buildFilters();
    readUrl();          // again, now that the filter menus have their options
    fillDatalists();
    wire();
    wireColumns();
    wirePrint();
    wireBatch();
    wireIsbn();
    render();
    if (open) openEditor(Number(open));
  });
})();
