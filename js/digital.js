/*
 * Library - the ePub page: digital books, magazines and documents.
 *
 * 1. "+ Files" / "+ Folder" read the files into the buffer, with the data they have inside.
 * 2. Common data (author, type, series, tags…) is filled in for one file or many at once.
 * 3. "Approve and copy" copies them to the files folder with their new names, and adds each one to the
 *    collection: as a new book, or as one more file of the digital book it matches (same ISBN, or same
 *    title and author). A paper book is another thing: there is a warning, nothing is joined to it.
 *
 * The original files are never changed: the server only reads them (digital.py).
 */
(() => {
  const { $, $$, esc, norm, splitTags } = App;
  const F = window.APP_FIELDS, D = App.digital;
  const PAGE = 100;

  const work = D.work;
  const placeOf = d => D.placeOf(d, info.pattern);

  // the fields that can be filled in here: column and width in twelfths; one = not for several files at once
  const FIELDS = [["pu_title", 8, "one"], ["pu_volume", 4, "one"], ["pu_author", 6], ["pu_type", 6], ["pu_serie", 4], ["pu_volume_serie", 2],
    ["pu_collection", 4], ["pu_volume_collection", 2], ["pu_publisher", 4], ["pu_year", 2], ["pu_language", 3], ["pu_status", 3],
    ["pu_isbn", 4, "one"], ["pu_pages", 2, "one"], ["pu_translator", 6]];
  const PLACE = "library.approvedPlace";
  let info = null;                 // the settings (destination, names)
  let view = "buffer", items = [], shown = [], page = 0, last = null;
  const selected = new Set();
  let match = null;                // the books, to find the one a file belongs to
  let firsts = new Map();          // content hash -> the first file of the list with it
  let stored = new Map();          // content hash -> approved file

  const max = col => (F.fields.find(f => f.col === col) || {}).max;
  const isInt = col => (F.fields.find(f => f.col === col) || {}).type === "int";

  /* ================= data ================= */

  function load() {
    items = D.query(`SELECT * FROM files WHERE file_approved=? ORDER BY ${view === "buffer" ? "file_id" : "file_approved_at DESC, file_id DESC"}`,
      [view === "buffer" ? 0 : 1]);
    if (view === "buffer") for (const f of items) f.data = parse(f.file_data);
    else {
      const books = new Map(D.query("SELECT pu_id, pu_title, pu_author, pu_volume_serie FROM books WHERE pu_id IN (SELECT file_book FROM files)").map(b => [b.pu_id, b]));
      for (const f of items) f.book = books.get(f.file_book) || { pu_title: f.file_name };
    }
    stored = new Map(D.query("SELECT file_hash, file_stored, file_source, file_book FROM files WHERE file_approved=1").map(f => [f.file_hash, f]));
    match = null;
    firsts = new Map([...items].reverse().map(f => [f.file_hash, f]));
    const have = new Set(items.map(f => f.file_id));
    for (const id of [...selected]) if (!have.has(id)) selected.delete(id);
  }

  function parse(text) { try { return JSON.parse(text) || {}; } catch { return {}; } }

  // the book a file belongs to: chosen by hand, or the one with its ISBN or its title and author. null = a new book
  const digits = v => String(v || "").replace(/[^0-9Xx]/g, "").toUpperCase();
  const words = v => norm(v).split(/[^\p{L}\p{N}]+/u).filter(Boolean).sort().join(" ");
  const bookKey = b => norm(b.pu_title).replace(/[^\p{L}\p{N}]+/gu, " ").trim() + "|" + (b.pu_volume_serie || b.pu_volume_collection || "") + "|" + words(b.pu_author);

  function remember(b) {
    if (!match) return;
    const m = D.isDigitalOnly(b) ? match.digital : match.paper;
    for (const i of [digits(b.pu_isbn), digits(b.pu_isbn10)]) if (i.length >= 10) m.isbn.set(i, b);
    if (b.pu_title && b.pu_author) m.key.set(bookKey(b), b);
    match.id.set(b.pu_id, b);
  }

  const lookUp = (m, d) => m.isbn.get(digits(d.pu_isbn)) || (d.pu_title && d.pu_author && m.key.get(bookKey(d))) || null;

  // the same book on paper, to warn
  function paperOf(d) {
    findBook({});                    // makes the maps
    return Number(d.record) ? null : lookUp(match.paper, d);
  }

  function mark(pkg, id) { if (pkg && match) { match.pkg.set(pkg, id); match.from.set(id, pkg); } }

  function findBook(d) {
    if (d.record === "new") return null;
    if (!match) {
      const maps = () => ({ isbn: new Map(), key: new Map() });
      match = { digital: maps(), paper: maps(), id: new Map(), pkg: new Map(), from: new Map() };
      // the books that came from another database, by the mark of their files
      for (const f of D.query("SELECT file_book, file_data FROM files WHERE file_approved=1 AND file_data LIKE '%\"pkg\":%'")) mark(parse(f.file_data).pkg, f.file_book);
      for (const b of Store.q("SELECT pu_id, pu_title, pu_author, pu_isbn, pu_isbn10, pu_volume_serie, pu_volume_collection, pu_cover FROM books ORDER BY pu_id DESC")) {
        remember(b);
      }
    }
    if (Number(d.record)) return match.id.get(Number(d.record)) || null;
    if (match.pkg.has(d.pkg)) return match.id.get(match.pkg.get(d.pkg)) || null;       // another file of the same imported book
    const b = lookUp(match.digital, d), from = b && match.from.get(b.pu_id);
    // two books of one import were two books there: they are not joined because they look the same
    return from && d.pkg && from.split(":")[0] === d.pkg.split(":")[0] ? null : b;
  }

  /* ================= reading the files ================= */

  const LANGS = { pt: "Português", en: "Inglês", fr: "Francês", es: "Espanhol", de: "Alemão", it: "Italiano", la: "Latim", nl: "Holandês", gl: "Galego", ca: "Catalão" };
  const LONG = { por: "pt", eng: "en", fre: "fr", fra: "fr", spa: "es", ger: "de", deu: "de", ita: "it", lat: "la" };

  function language(code) {
    if (!code) return "";
    let c = code.toLowerCase().replace("_", "-");
    if (!/^[a-z]{2,3}(-|$)/.test(c)) return code;
    if (c === "pt-br") return "Português do Brasil";
    c = c.split("-")[0];
    return LANGS[LONG[c] || c] || (c === "und" ? "" : code);
  }

  const spelling = new Map();      // column -> how each value of its list is written

  function dataOf(file) {
    const m = file.meta || {};
    const cut = (col, v) => { const n = max(col); v = String(v || "").trim(); return n && v.length > n ? v.slice(0, n).trim() : v; };
    const number = parseInt(m.number, 10);
    const pick = (col, v) => {                      // the spelling already used in the lists
      if (!v) return "";
      if (F.lookups[col] && !spelling.has(col)) spelling.set(col, new Map(App.lookupValues(col).reverse().map(x => [norm(x), x])));
      const same = F.lookups[col] && spelling.get(col).get(norm(v));
      return same || cut(col, v);
    };
    const d = {
      pu_title: cut("pu_title", m.title || file.name), pu_author: pick("pu_author", (m.authors || []).join(",")),
      pu_publisher: pick("pu_publisher", m.publisher), pu_year: m.year || "", pu_language: pick("pu_language", language(m.language)),
      pu_isbn: m.isbn || "", pu_pages: m.pages || "", pu_serie: pick("pu_serie", m.series), pu_volume_serie: number >= 1 ? number : null,
      pu_translator: cut("pu_translator", (m.translators || []).join(",")), pu_sinopse: m.description || "",
      pu_status: Store.param("LAST_STATUS", ""),
      record: "new",                                // its own book, also when it looks like one already there; it can be changed
      // the subjects written in a file are often many and in English: only those already used here
      tags: (m.subjects || []).map(s => knownTags().get(norm(s))).filter((t, i, all) => t && all.indexOf(t) === i),
    };
    return Object.fromEntries(Object.entries(d).filter(([, v]) => v !== "" && v != null && !(Array.isArray(v) && !v.length)));
  }

  let tagsKnown = null;
  function knownTags() {
    if (!tagsKnown) tagsKnown = new Map(Store.q("SELECT ta_name FROM tags").map(t => [norm(t.ta_name), t.ta_name]));
    return tagsKnown;
  }

  const DIR = "library.digitalDir";
  const lastDir = () => { try { return localStorage.getItem(DIR) || ""; } catch { return ""; } };

  async function add(mode) {
    const chosen = await App.browseFile(mode, { start: lastDir() || null, ok: T("Read into the buffer"),
      title: mode === "files" ? T("Files to read into the buffer") : T("Folder to read into the buffer") });
    if (!chosen) return;
    const paths = [].concat(chosen);
    // a folder made with Export Data has much more than its files
    if (mode === "folder" && (await D.ask({ action: "import-look", dir: chosen }).catch(() => ({}))).ours) {
      if (await App.confirmBox(T("ePub"), `<p>${esc(T("This folder was made with Export Data. To bring the books with all their data, use Settings → Import Data."))}</p>`, { ok: T("Open Settings") })) location.href = "settings.html#import";
      return;
    }
    try { localStorage.setItem(DIR, mode === "files" ? paths[0].replace(/[\\/][^\\/]+$/, "") || "/" : paths[0]); } catch { /* ignore */ }
    let found;
    try { found = await D.ask({ action: "find", paths, deep: $("#deep").checked }); }
    catch (e) { warn(e); return; }
    const known = new Map(D.query("SELECT file_source, file_size FROM files").map(f => [f.file_source, f.file_size]));
    const todo = found.files.filter(f => known.get(f.path) !== f.size);
    const before = found.files.length - todo.length;
    const added = [], failed = [];
    if (todo.length) {
      const full = new Map();
      for (const x of D.query("SELECT file_size, file_hash FROM files WHERE file_hash NOT LIKE 'q1:%'")) {
        if (!full.has(x.file_size)) full.set(x.file_size, new Set());
        full.get(x.file_size).add(x.file_hash);
      }
      await work(T("Reading the files"), todo, f => f.name, async f => {
        try {
          const r = await D.ask({ action: "read", path: f.path });
          // big files have a quick fingerprint ("q1:"); some of the same size may only have the full one
          if (r.hash.startsWith("q1:") && full.has(r.size)) {
            const h = (await D.ask({ action: "hash", path: f.path })).hash;
            if (full.get(r.size).has(h)) r.hash = h;
          }
          added.push(r);
        } catch (e) { failed.push(`${f.name}: ${e.message}`); }
      });
      if (added.length) {
        const stamp = App.nowStamp(), fresh = [];
        spelling.clear();
        try {
          Store.tx(() => {
            D.create();
            for (const f of added) {
              Store.run("DELETE FROM files WHERE file_approved=0 AND file_source=?", [f.path]);      // it changed: read again
              Store.run("INSERT INTO files (file_approved, file_source, file_name, file_ext, file_size, file_hash, file_data, file_added) VALUES (0, ?, ?, ?, ?, ?, ?, ?)",
                [f.path, f.name, f.ext, f.size, f.hash, JSON.stringify(dataOf(f)), stamp]);
              fresh.push(Store.q("SELECT last_insert_rowid() AS id")[0].id);
            }
          });
        } catch (e) { warn(e); return; }
        if (!(await App.commit())) return;
        view = "buffer";
        selected.clear();
        fresh.forEach(id => selected.add(id));
        $("#dq").value = "";
        page = 0;
      }
    }
    refresh();
    const parts = [T("{n} file(s) added to the buffer", { n: added.length })];
    if (before) parts.push(T("{n} already known", { n: before }));
    if (found.others) parts.push(T("{n} of other kinds left out", { n: found.others }));
    App.toast(parts.join(" · "), added.length ? "ok" : "");
    if (failed.length) await App.messageBox(T("Some files could not be read"), `<p class="pre">${esc(failed.slice(0, 30).join("\n"))}</p>`);
  }

  const warn = e => App.messageBox(T("ePub"), `<p class="pre">${esc(e.message || e)}</p>`);

  /* ================= the list ================= */

  function refresh() {
    load();
    render();
  }

  function counts() {
    const n = { 0: 0, 1: 0 };
    for (const r of D.query("SELECT file_approved a, count(*) n FROM files GROUP BY 1")) n[r.a] = r.n;
    return n;
  }

  function render() {
    const n = counts();
    $("#viewSel").innerHTML = `<option value="buffer">${esc(T("Buffer ({n})", { n: n[0] }))}</option><option value="approved">${esc(T("Approved ({n})", { n: n[1] }))}</option>`;
    $("#viewSel").value = view;
    const q = norm($("#dq").value).split(/\s+/).filter(Boolean);
    shown = items.filter(f => {
      if (!q.length) return true;
      const text = norm(view === "buffer" ? [f.file_source, ...Object.values(f.data)].join(" ") : [D.where(f), f.book.pu_title, f.book.pu_author].join(" "));
      return q.every(w => text.includes(w));
    });
    const pages = Math.max(1, Math.ceil(shown.length / PAGE));
    page = Math.min(page, pages - 1);
    const rows = shown.slice(page * PAGE, (page + 1) * PAGE);
    const all = shown.length > 0 && shown.every(f => selected.has(f.file_id));
    const box = `<th class="sel-col"><input type="checkbox" id="selAll" title="${esc(T("Select all"))}" ${all ? "checked" : ""}></th>`;
    const head = view === "buffer" ? ["", "Title", "Type", "Series", "Year", "Size", keep() ? "Stays in" : "Name of the copy"] : ["Title", "File", "Size", "Approved", ""];
    $("#dgrid thead").innerHTML = shown.length ? `<tr>${box}${head.map(h => `<th${h === "Size" ? ' class="n"' : ""}>${h ? esc(T(h)) : ""}</th>`).join("")}</tr>` : "";
    $("#dgrid tbody").innerHTML = rows.map(view === "buffer" ? bufferRow : approvedRow).join("");
    $("#dempty").hidden = shown.length > 0;
    $("#dempty").textContent = q.length ? T("Nothing fits the search.") : view === "buffer"
      ? T("The buffer is empty.\nChoose files or a folder: they are read, never changed, and wait here until you approve them.") : T("No files approved yet.");
    $("#dpager").innerHTML = pages > 1 ? `<button class="btn small" data-p="${page - 1}" ${page ? "" : "disabled"}>‹</button>
      <span>${esc(T("Page {page} of {pages}", { page: page + 1, pages }))}</span>
      <button class="btn small" data-p="${page + 1}" ${page < pages - 1 ? "" : "disabled"}>›</button>` : "";
    renderBar();
    $("#destText").textContent = info.ready ? "→ " + D.whereText(info) : T("No destination yet: set it in Settings");
    $("#destText").title = $("#destText").textContent + "\n" + T("Change it in Settings");
  }

  // why a file will not be copied, or ""
  function blocked(f) {
    const there = stored.get(f.file_hash);
    if (there) return T("Already approved: {file}", { file: D.where(there) });
    const first = firsts.get(f.file_hash);
    return first && first !== f ? T("The same file is in the buffer twice: {file}", { file: first.file_source }) : "";
  }

  const keep = () => info.target === "keep";

  function bufferRow(f) {
    const d = f.data, no = blocked(f), book = findBook(d), paper = paperOf(d);
    const like = !no && d.record === "new" && findBook({ ...d, record: undefined });
    const series = [d.pu_serie, d.pu_volume_serie].filter(Boolean).join(" ");
    return `<tr data-id="${f.file_id}" class="${selected.has(f.file_id) ? "sel" : ""}${no ? " blocked" : ""}">
      <td class="sel-col"><input type="checkbox" ${selected.has(f.file_id) ? "checked" : ""}></td>
      <td class="dg-cover"><img loading="lazy" alt="" src="${esc(coverUrl(f))}"></td>
      <td class="dg-title" title="${esc(f.file_source)}"><div><span class="title">${esc(d.pu_title)}</span></div>
        <div class="muted">${esc(d.pu_author || T("(no author)"))}</div></td>
      <td>${d.pu_type ? esc(d.pu_type) : `<span class="muted">${esc(T("(no type)"))}</span>`}</td>
      <td>${esc(series)}</td><td>${esc(d.pu_year)}</td><td class="n">${esc(D.size(f.file_size))}</td>
      <td class="dg-place" title="${esc(keep() ? f.file_source : placeOf(d))}"><div>${esc(keep() ? f.file_source : `${placeOf(d)}.${f.file_ext}`)}</div>
        ${no ? `<span class="badge warn" title="${esc(no)}">${esc(T("duplicate"))}</span>` : book
          ? `<span class="badge info" title="${esc(`#${book.pu_id} ${book.pu_title}\n` + T("The file is added to this book, whose data is not changed"))}">✓ ${esc(T("Already in the collection: the file joins #{id}", { id: book.pu_id }))}</span>` : ""}
        ${like ? `<span class="badge warn" title="${esc(`#${like.pu_id} ${like.pu_title}\n` + T("A new, separate book is made; choose otherwise in Common data"))}">${esc(T("Looks like #{id}: a new book is made", { id: like.pu_id }))}</span>` : ""}
        ${paper && !no ? `<span class="badge warn" title="${esc(`#${paper.pu_id} ${paper.pu_title}\n` + T("Only a warning: the paper book stays as it is"))}">📖 ${esc(T("You also have it on paper: #{id}", { id: paper.pu_id }))}</span>` : ""}</td></tr>`;
  }

  function approvedRow(f) {
    return `<tr data-id="${f.file_id}" class="${selected.has(f.file_id) ? "sel" : ""}">
      <td class="sel-col"><input type="checkbox" ${selected.has(f.file_id) ? "checked" : ""}></td>
      <td class="dg-title"><div><a class="title" href="index.html?id=${f.file_book}">${esc(f.book.pu_title)}</a></div>
        <div class="muted">${esc(f.book.pu_author)}</div></td>
      <td class="dg-place" title="${esc(D.where(f))}">${D.badge(f)} ${esc(D.where(f))}</td>
      <td class="n">${esc(D.size(f.file_size))}</td><td>${esc(App.fmtDate(f.file_approved_at))}</td>
      <td class="actions"><button class="btn small" data-act="wook" title="${esc(T("Opens the book and fills its empty fields (and the cover) from wook.pt, using the ISBN"))}">${esc(T("Fill from wook.pt"))}</button>
        ${D.downloadButton(f, T("Download"))} <button class="btn small danger" data-act="detach" title="${esc(T("Take the file out of the collection"))}">${esc(T("Remove"))}</button></td></tr>`;
  }

  const coverUrl = f => Store.apiUrl("api/digital/cover?path=" + encodeURIComponent(f.file_source));

  function renderBar() {
    const list = chosen();
    const buffer = view === "buffer";
    $("#bar").hidden = !items.length;
    for (const b of ["#btnRemove", "#btnApprove"]) $(b).hidden = !buffer;
    $("#btnRename").hidden = buffer;
    $("#btnRename").disabled = !list.some(f => f.file_stored);
    $("#btnApprove").textContent = keep() ? T("Approve") : T("Approve and copy");
    const out = items.filter(f => selected.has(f.file_id)).length - list.length;
    $("#barText").innerHTML = T("{n} selected", { n: `<b>${list.length}</b>` }) + (out ? ` <span class="warn-text small">${esc(T("{n} more not in this list: left alone", { n: out }))}</span>` : "");
    for (const b of ["#btnRemove", "#btnEdit", "#btnApprove"]) $(b).disabled = !list.length;
    $("#selNone").disabled = !list.length && !out;
    $("#btnTitles").disabled = !shown.length;          // without a selection: all in the list
    $("#btnEdit").textContent = list.length === 1 ? T(buffer ? "Data…" : "Common data…") : T("Common data…");
  }

  // only the ones that the search shows: nothing is done to files that can't be seen
  const chosen = () => shown.filter(f => selected.has(f.file_id));

  function toggle(id, on, range) {
    if (range && last != null) {
      const ids = shown.map(f => f.file_id), a = ids.indexOf(last), b = ids.indexOf(id);
      if (a >= 0 && b >= 0) for (const x of ids.slice(Math.min(a, b), Math.max(a, b) + 1)) on ? selected.add(x) : selected.delete(x);
    }
    on ? selected.add(id) : selected.delete(id);
    last = id;
    render();
  }

  /* ================= data of one file, or of several at once ================= */

  let ed = null;                   // {files, changed: Set of names}

  // the files that "Save and next" goes through: the selected ones, when the open one is among several
  const queue = f => (selected.size > 1 && selected.has(f.file_id) ? shown.filter(x => selected.has(x.file_id)) : shown);

  // the values of a list, and also the ones typed in files that still wait in the buffer
  function valuesOf(col) {
    const list = App.lookupValues(col), seen = new Set(list.map(norm)), more = [];
    for (const f of items) {
      const v = String((f.data && f.data[col]) || "").trim();
      if (v && !seen.has(norm(v))) { seen.add(norm(v)); more.push(v); }
    }
    if (!more.length) return list;
    return F.lookups[col].order ? [...list, ...more] : [...list, ...more].sort((a, b) => a.localeCompare(b, window.APP_CONFIG.locale));
  }

  // the books of the approved files, once each, in the form that the window uses
  function booksOf(files) {
    const cols = FIELDS.map(([c]) => c), ids = [...new Set(files.map(f => f.file_book))];
    const rows = new Map(D.query(`SELECT pu_id, pu_tags, ${cols.join(", ")} FROM books`).map(b => [b.pu_id, b]));
    return ids.filter(id => rows.has(id)).map(id => ({ file_id: files.find(f => f.file_book === id).file_id, book: id, data: { ...rows.get(id), tags: App.splitTags(rows.get(id).pu_tags) } }));
  }

  function edit(ids) {
    const books = view === "approved", wanted = items.filter(f => ids.includes(f.file_id)), files = books ? booksOf(wanted) : wanted;
    if (!files.length) return;
    const one = files.length === 1 && !books;                // (one approved book has its own window, in the Collection)
    ed = { files, books, one, changed: new Set(), browsing: one };
    const same = col => { const v = files.map(f => f.data[col] ?? ""); return v.every(x => String(x) === String(v[0])) ? v[0] : null; };
    $("#dataTitle").textContent = one ? files[0].file_name : T(books ? "Common data of {n} book(s)" : "Data for {n} files", { n: files.length });
    $("#dataNote").textContent = one ? files[0].file_source : T(books ? "Only what you change here is written to these books of the collection. The copies keep their names; to change them: Rename the copies…"
      : "Only what you change here is written to all of them; the rest stays as each file has it.");
    const input = (name, label, span, value, attrs = "") => `<div class="field" style="grid-column: span ${span}"><label for="d_${name}">${esc(label)}</label>
      <input id="d_${name}" name="${name}" value="${esc(value ?? "")}" ${attrs}${value === null ? ` placeholder="${esc(T("(different values)"))}"` : ""}></div>`;
    let html = FIELDS.filter(([, , only]) => one || !only).map(([col, span]) => {
      const attrs = (isInt(col) ? 'type="number" min="1" step="1" ' : "") + (max(col) ? `maxlength="${max(col)}" ` : "") + (F.lookups[col] ? `list="dl_${col}" ` : "");
      return input(col, App.label(col), span, same(col), attrs);
    }).join("");
    html += input("tags", one ? T("Tags (separated by commas)") : T("Add tags (separated by commas)"), one ? 12 : 8, one ? (files[0].data.tags || []).join(", ") : "", 'list="dl_tags"');
    if (one) {
      const auto = findBook({ ...files[0].data, record: undefined }), now = files[0].data.record;
      html += `<div class="field" style="grid-column: span 6"><label for="d_record">${esc(T("In the collection"))}</label><select id="d_record" name="record">
          <option value="">${esc(auto ? T("Add to #{id} {title}", { id: auto.pu_id, title: auto.pu_title }) : T("New book"))}</option>
          ${auto ? `<option value="new">${esc(T("New book"))}</option>` : ""}<option value="id">${esc(T("Add to the book with the number…"))}</option></select></div>`
        + input("recordId", T("Book number"), 2, Number(now) || "", 'type="number" min="1"')
        + (keep() ? "" : input("place", T("Name of the copy (empty = automatic)"), 12, files[0].data.place || ""))
        + `<p class="place-now small muted"></p>`;
    } else if (!books) {
      const same = files.every(f => (f.data.record || "") === (files[0].data.record || "")) ? files[0].data.record || "" : null;
      html += `<div class="field" style="grid-column: span 12"><label for="d_record">${esc(T("When the same digital book is already in the collection"))}</label><select id="d_record" name="record">
          ${same === null || Number(same) ? `<option value="-" selected>${esc(T("(different values)"))}</option>` : ""}
          <option value="" ${same === "" ? "selected" : ""}>${esc(T("Add the file to that book"))}</option>
          <option value="new" ${same === "new" ? "selected" : ""}>${esc(T("Make a new, separate book"))}</option></select></div>`;
    }
    if (!one) {
      html += input("from", T("Number them from"), 4, "", `type="number" min="1" title="${esc(T("No. in series: this number for the first, the next for the second… in the order of the list"))}"`);
    }
    $("#dataFields").innerHTML = html + [...new Set(FIELDS.map(([c]) => c))].filter(c => F.lookups[c]).map(c =>
      `<datalist id="dl_${c}">${valuesOf(c).map(v => `<option value="${esc(v)}"></option>`).join("")}</datalist>`).join("")
      + `<datalist id="dl_tags">${[...knownTags().values()].map(v => `<option value="${esc(v)}"></option>`).join("")}</datalist>`;
    if (one && files[0].data.record) $("#d_record").value = Number(files[0].data.record) ? "id" : "new";
    if (one && $("#d_record").selectedIndex < 0) $("#d_record").value = "";
    // Enter: save and open the next one; on the last one save and close. After the common data of several
    // files, the next is the first of them, and so on through the selected ones
    const list = queue(files[0]), at = list.indexOf(files[0]), last = one ? at >= list.length - 1 : !list.length;
    if (one && selected.size > 1 && list !== shown) $("#dataTitle").textContent += `  (${at + 1} / ${list.length})`;
    $("#dataNav").hidden = !one;
    $("#dataNext").title = one ? "" : T("Save, then go through the selected files one by one");
    $("#dataNext").hidden = last || books;
    $("#dataDelete").hidden = books;
    $("#dataAll").classList.toggle("primary", books);
    // common data: what is typed goes to all of them, so there "Apply to all" is the button that saves
    $("#dataAll").hidden = one && list.length < 2;
    $("#dataAll").textContent = one ? T("Apply to all…") : T("Apply to all ({n})", { n: files.length });
    $("#dataAll").title = one ? T("Write what this file has in the fields you choose in all the others") : T(books ? "Write what you changed here in all these books, and close" : "Write what you changed here in all these files, and close");
    $("#dataSave").hidden = !one;
    $("#dataSave").classList.toggle("primary", last);
    $("#dataCover").hidden = true;
    if (one) $("#dataCover").src = coverUrl(files[0]);
    showPlace();
    $("#dataDelete").title = T("Take it out of the list. The original file is not deleted.");
    $("#dataDlg .dlg-status").textContent = "";
    if (!$("#dataDlg").open) $("#dataDlg").showModal();
    $(one ? "#d_pu_title" : "#d_pu_author").focus();
  }

  // what the form gives for one file
  function edited(f, i) {
    const d = { ...f.data };
    const set = (k, v) => { if (v === "" || v == null || (Array.isArray(v) && !v.length)) delete d[k]; else d[k] = v; };
    for (const [col] of FIELDS) {
      if (!ed.changed.has(col)) continue;
      const v = $(`#d_${col}`).value.trim();
      set(col, isInt(col) ? (parseInt(v, 10) >= 1 ? parseInt(v, 10) : null) : v);
    }
    if (ed.changed.has("tags")) {
      const typed = $("#d_tags").value.split(/[,|]/).map(t => t.trim()).filter(Boolean).map(t => knownTags().get(norm(t)) || t);
      const all = ed.one ? typed : [...(d.tags || []), ...typed];
      set("tags", all.filter((t, n) => all.findIndex(x => norm(x) === norm(t)) === n));
    }
    if (ed.changed.has("from") && parseInt($("#d_from").value, 10) >= 1) d.pu_volume_serie = parseInt($("#d_from").value, 10) + i;
    if (ed.changed.has("place")) set("place", $("#d_place").value.trim().replace(new RegExp(`\\.${f.file_ext}$`, "i"), ""));
    if (ed.changed.has("record") || ed.changed.has("recordId")) {
      const r = $("#d_record").value;
      if (r !== "-") set("record", r === "id" ? parseInt($("#d_recordId").value, 10) || null : r);
    }
    return d;
  }

  function showPlace() {
    const out = $("#dataFields .place-now");
    if (!out) return;
    $("#d_recordId").closest(".field").hidden = $("#d_record").value !== "id";
    const d = edited(ed.files[0], 0), book = findBook(d);
    out.textContent = (keep() ? "" : `→ ${placeOf(d)}.${ed.files[0].file_ext}`) + ($("#d_record").value === "id" ? "  ·  " + (book ? `#${book.pu_id} ${book.pu_title}` : T("There is no book with this number.")) : "");
  }

  const problemOf = list => (list.some(([, d]) => !d.pu_title) ? T("The title is required.")
    : ed.one && $("#d_record").value === "id" && !(Number(list[0][1].record) && findBook(list[0][1])) ? T("There is no book with this number.") : "");
  const problem = text => { const s = $("#dataDlg .dlg-status"); s.className = "dlg-status error"; s.textContent = text; };

  // Apply to all: chosen fields of this file written to all the files that "Save and next" goes through
  async function applyToAll() {
    const f = ed.files[0], d = edited(f, 0), way = queue(f), others = way.filter(x => x !== f), bad = problemOf([[f, d]]);
    if (bad) { problem(bad); return; }
    const NUMBERS = ["pu_volume_serie", "pu_volume_collection"];                 // seldom the same in all: never ticked beforehand
    const rows = FIELDS.filter(([c, , only]) => !only && (d[c] || ed.changed.has(c))).map(([c]) => [c, App.label(c), String(d[c] ?? "")]);
    if ((d.tags || []).length) rows.push(["tags", T("Tags"), d.tags.join(", ")]);
    if (!rows.length) { problem(T("Fill in something first.")); return; }
    const answer = App.confirmBox(T("Apply to all the {n} files?", { n: way.length }), `<p>${esc(T(way === shown ? "The fields ticked here are written to all the files of the list:" : "The fields ticked here are written to all the selected files:"))}</p>
      <div class="apply-list">${rows.map(([c, label, v]) => `<label class="check"><input type="checkbox" name="apply" value="${c}" ${ed.changed.has(c) && !NUMBERS.includes(c) ? "checked" : ""}> <span>${esc(label)}</span> <b>${v ? esc(v) : `<i class="muted">${esc(T("(empty)"))}</i>`}</b></label>`).join("")}</div>
      <p class="muted small">${esc(T("What the other files have in these fields is replaced; tags are added to theirs."))}</p>`, { ok: T("Apply to all") });
    const dlg = App.$$(".confirm-dlg").pop();
    let cols = [];
    const count = () => { cols = App.$$("input[name=apply]:checked", dlg).map(x => x.value); $("[data-a=yes]", dlg).disabled = !cols.length; };
    dlg.addEventListener("input", count);
    count();
    if (!(await answer)) return;
    const list = others.map(x => {
      const n = { ...x.data };
      for (const c of cols) {
        if (c === "tags") n.tags = [...(n.tags || []), ...d.tags].filter((t, i, all) => all.findIndex(y => norm(y) === norm(t)) === i);
        else if (d[c]) n[c] = d[c];
        else delete n[c];
      }
      return [x, n];
    });
    try { Store.tx(() => { for (const [x, n] of [[f, d], ...list]) Store.run("UPDATE files SET file_data=? WHERE file_id=?", [JSON.stringify(n), x.file_id]); }); }
    catch (e) { warn(e); return; }
    if (!(await App.commit(T("Changes saved.")))) return;
    tagsKnown = null;
    refresh();
    edit([f.file_id]);
    const s = $("#dataDlg .dlg-status");
    s.className = "dlg-status ok-text";
    s.textContent = T("Applied to {n} files", { n: way.length });
  }

  // only what was changed, in a book of the collection
  function writeBook(id, d) {
    const cols = FIELDS.map(([c]) => c).filter(c => ed.changed.has(c) || (c === "pu_volume_serie" && ed.changed.has("from")));
    const tags = ed.changed.has("tags") ? d.tags || [] : null, set = [...cols, ...(tags ? ["pu_tags"] : []), "pu_modified"];
    Store.run(`UPDATE books SET ${set.map(c => c + "=?").join(", ")} WHERE pu_id=?`,
      [...cols.map(c => d[c] ?? (isInt(c) ? null : "")), ...(tags ? [tags.join("|")] : []), App.nowStamp(), id]);
    if (!tags) return;
    Store.run("DELETE FROM tags_reference WHERE tags_ref_book=?", [id]);
    for (const t of tags) Store.run("INSERT INTO tags_reference (tags_ref_book, tags_ref_key) VALUES (?, ?)", [id, t]);
  }

  // writes what the window has; false: something is missing, or it could not be saved
  async function write() {
    const list = ed.files.map((f, i) => [f, edited(f, i)]);
    $("#dataDlg .dlg-status").textContent = "";
    const bad = problemOf(list);
    if (bad) { problem(bad); return false; }
    if (ed.changed.size) {
      try { Store.tx(() => { for (const [f, d] of list) ed.books ? writeBook(f.book, d) : Store.run("UPDATE files SET file_data=? WHERE file_id=?", [JSON.stringify(d), f.file_id]); }); }
      catch (e) { warn(e); return false; }
      // many books at once: a backup is made first
      if (!(await App.commit(ed.books ? T("{n} book(s) changed.", { n: list.length }) : T("Changes saved."), { backup: ed.books && list.length > 20 }))) return false;
    }
    tagsKnown = null;
    refresh();
    return true;
  }

  // opens another file of the list; all: it comes from the whole list, not from the selected ones
  function open(id, all) {
    if (all) { selected.clear(); selected.add(id); }                             // no selection to keep
    page = Math.max(0, Math.floor(shown.findIndex(f => f.file_id === id) / PAGE));
    render();
    edit([id]);
  }

  async function saveData(next) {
    const way = queue(ed.files[0]), all = way === shown, after = next ? way[!ed.one ? 0 : way.indexOf(ed.files[0]) + 1] : null;
    if (!(await write())) return;
    if (after) open(after.file_id, all); else $("#dataDlg").close();
  }

  // unsaved changes: save, leave them or stay here? true when it is fine to go on
  async function settle(closing) {
    if (!ed.changed.size || ed.files.every((f, i) => JSON.stringify(edited(f, i)) === JSON.stringify(f.data))) return true;
    const dlg = $("#saveDlg");
    $("#saveGo").textContent = closing ? T("Save changes and close") : T("Save changes and continue");
    const answer = await new Promise(res => {
      const done = v => { dlg.close(); res(v); };
      $("#saveGo").onclick = () => done("save");
      $("#saveDiscard").onclick = () => done("discard");
      $("#saveCancel").onclick = () => done("cancel");
      dlg.oncancel = e => { e.preventDefault(); done("cancel"); };
      dlg.showModal();
      $("#saveGo").focus();
    });
    return answer === "discard" || (answer === "save" && await write());
  }

  // First, Previous, Next, Last: through the selected files, or the whole list, as in the book window
  async function go(where) {
    if (!ed.one) return;
    const way = queue(ed.files[0]), all = way === shown, at = way.indexOf(ed.files[0]);
    const to = way[{ first: 0, prev: at - 1, next: at + 1, last: way.length - 1 }[where]];
    if (!to || to === ed.files[0]) { App.toast(where === "first" || where === "prev" ? T("This is the first in the list.") : T("This is the last in the list.")); return; }
    if (await settle(false)) open(to.file_id, all);
  }

  const closeData = async () => { if (await settle(true)) $("#dataDlg").close(); };

  /* ================= approve: copy, then into the collection ================= */

  async function approve() {
    if (!info.ready) {
      if (await App.confirmBox(T("No destination yet"), `<p>${esc(T("Choose first, in Settings, where the copies go: a folder, a network share or an FTP server."))}</p>`,
        { ok: T("Open Settings") })) location.href = "settings.html#digital";
      return;
    }
    const list = chosen(), no = list.filter(blocked), todo = list.filter(f => !blocked(f));
    if (!todo.length) { warn(T("These files are already in the collection: nothing to copy.")); return; }
    const untyped = todo.filter(f => !f.data.pu_type && !findBook(f.data)).length;
    if (!(await askCopy(todo, untyped, no.length))) return;
    const failed = [], batch = [];
    let books = 0, done = 0, lost = null;

    // the records of a group of files, saved together (each save writes the whole database)
    async function record() {
      const now = batch.splice(0), covers = [];
      if (!now.length) return true;
      let fresh = 0;
      try {
        Store.tx(() => {
          const stamp = App.nowStamp();
          for (const { f, copy } of now) {
            const found = findBook(f.data), id = found ? found.pu_id : insertBook(f.data);
            if (!found) { fresh++; remember({ ...f.data, pu_id: id, pu_cover: D.BINDING }); }
            mark(f.data.pkg, id);
            Store.run("UPDATE files SET file_approved=1, file_book=?, file_stored=?, file_approved_at=? WHERE file_id=?", [id, copy.stored || "", stamp, f.file_id]);
            // the copy was compared whole: from now on it has the full fingerprint, and so do its duplicates here
            if (copy.hash && copy.hash !== f.file_hash) Store.run("UPDATE files SET file_hash=? WHERE file_hash=?", [copy.hash, f.file_hash]);
            covers.push({ id, path: f.file_source, cover: f.data.cover });
          }
          for (const id of new Set(covers.map(c => c.id))) D.updateSize(id);
        });
        await Store.save();
      } catch (e) {                                          // no copy stays without its record
        lost = e;
        for (const { copy } of now) if (copy.token) {
          try { await D.ask({ action: "undo", token: copy.token }); } catch { failed.push(T("This copy has no record: {file}", { file: copy.stored })); }
        }
        return false;
      }
      for (const { f, copy } of now) stored.set(f.file_hash, { file_stored: copy.stored, file_source: f.file_source });
      done += now.length;
      books += fresh;
      D.ask({ action: "covers", items: covers }).then(showCovers, () => {});      // made in the background
      return true;
    }

    if (keep()) {
      await work(T("Adding to the collection"), [todo.length], n => T("{n} file(s)", { n }), async () => {
        let bad;
        try { bad = (await D.ask({ action: "keep", files: todo.map(f => ({ path: f.file_source, size: f.file_size })) })).bad; }
        catch (e) { failed.push(e.message); return; }
        for (const b of bad) failed.push(`${todo[b.n].data.pu_title}: ${T(b.error, b.vars)}`);
        const no = new Set(bad.map(b => b.n));
        batch.push(...todo.filter((f, n) => !no.has(n)).map(f => ({ f, copy: {} })));
        await record();
      });
    } else {
      await work(T("Copying to the files folder"), todo, f => f.data.pu_title, async f => {
        try { batch.push({ f, copy: await D.ask({ action: "copy", path: f.file_source, hash: f.file_hash, place: placeOf(f.data) }) }); }
        catch (e) {
          failed.push(`${f.data.pu_title}: ${e.message}`);
          return failed.length < 3 || done + batch.length > 0;   // the first three fail: the destination has a problem, stop
        }
        return batch.length < 20 || record();
      });
      if (!lost) await record();
    }
    if (lost) {                                              // what this page has in memory is no longer what is saved
      await App.messageBox(T("The database could not be saved"), `<p class="pre">${esc(lost.message)}\n\n${esc([T("{n} file(s) approved before this.", { n: done }), ...failed].join("\n"))}</p>`);
      location.reload();
      return;
    }
    refresh();
    App.toast((keep() ? T("{n} file(s) added, {b} new book(s)", { n: done, b: books }) : T("{n} file(s) copied, {b} new book(s)", { n: done, b: books })), failed.length ? "error" : "ok");
    if (failed.length) await App.messageBox(T("Some files were not added"), `<p class="pre">${esc(failed.slice(0, 30).join("\n"))}</p>`);
  }

  function askCopy(todo, untyped, duplicates) {
    const paper = todo.filter(f => paperOf(f.data)).length;
    const old = todo.filter(f => findBook(f.data)).length, bytes = todo.reduce((n, f) => n + f.file_size, 0);
    const rows = [["Files", `<b>${todo.length}</b> (${esc(D.size(bytes))})`], ["Destination", `<code>${esc(D.whereText(info))}</code>`],
      ["New books", String(todo.length - old)], ["Added to digital books you already have", old || ""],
      ["You also have on paper (not joined)", paper || ""],
      ["Without a type", untyped ? `<span class="warn-text">${untyped}</span>` : ""],
      ["Duplicates, not copied", duplicates ? `<span class="warn-text">${duplicates}</span>` : ""]].filter(([, v]) => v !== "");
    return App.confirmBox(keep() ? T("Add the files to the collection?") : T("Copy the files?"), `<dl class="info">${rows.map(([k, v]) => `<dt>${esc(T(k))}</dt><dd>${v}</dd>`).join("")}</dl>
      <ul class="copy-list">${todo.slice(0, 200).map(f => `<li><b class="li-title">${esc(f.data.pu_title)}</b><br><span class="muted">${esc(f.file_name)}</span>${keep() ? "" : `<br><span class="muted">→ ${esc(placeOf(f.data))}.${esc(f.file_ext)}</span>`}</li>`).join("")}
      ${todo.length > 200 ? `<li class="muted">… +${todo.length - 200}</li>` : ""}</ul>
      <p class="muted small">${esc(T("The original files are not changed."))}</p>`, { ok: keep() ? T("Add {n} file(s)", { n: todo.length }) : T("Copy {n} file(s)", { n: todo.length }) });
  }

  function insertBook(d) {
    const v = Object.fromEntries(F.fields.map(f => [f.col, isInt(f.col) ? null : ""]));
    for (const col of Object.keys(d)) if (col in v) v[col] = d[col];
    if (!v.pu_volume) v.pu_volume = 1;
    v.pu_cover = D.BINDING;
    v.pu_tags = (d.tags || []).join("|");
    const cols = Object.keys(v);
    Store.run(`INSERT INTO books (${cols.join(", ")}, pu_modified) VALUES (${cols.map(() => "?").join(", ")}, ?)`, [...cols.map(c => v[c]), App.nowStamp()]);
    const id = Store.q("SELECT last_insert_rowid() AS id")[0].id;
    for (const t of splitTags(v.pu_tags)) Store.run("INSERT INTO tags_reference (tags_ref_book, tags_ref_key) VALUES (?, ?)", [id, t]);
    return id;
  }

  // the covers still being made, in the corner
  let watching = false;
  async function showCovers(j) {
    $("#coverNote").textContent = j.left ? T("Making the covers: {n} left", { n: j.left }) : "";
    if (!j.left || watching) return;
    watching = true;
    setTimeout(() => { watching = false; D.ask({ action: "covers" }).then(showCovers, () => { $("#coverNote").textContent = ""; }); }, 2000);
  }

  /* ---------- titles, and the names of the copies already made ---------- */

  async function titles() {
    const some = shown.filter(f => selected.has(f.file_id));
    if (view === "approved") {
      const books = list => [...new Map(list.map(f => [f.file_book, { id: f.file_book, title: f.book.pu_title, number: f.book.pu_volume_serie }])).values()];
      if (await App.replaceBookTitles(books(some), books(shown))) refresh();
      return;
    }
    const files = list => list.map(f => ({ id: f.file_id, title: f.data.pu_title, number: f.data.pu_volume_serie }));
    const changes = await App.askTitles(files(some), files(shown));
    if (!changes) return;
    try {
      Store.tx(() => {
        for (const f of items) {
          const c = changes.get(f.file_id), d = { ...f.data };
          if (!c) continue;
          if (c.title) d.pu_title = c.title;
          if (c.number) d.pu_volume_serie = c.number;
          Store.run("UPDATE files SET file_data=? WHERE file_id=?", [JSON.stringify(d), f.file_id]);
        }
      });
    } catch (e) { warn(e); return; }
    if (await App.commit(T("{n} book(s) changed.", { n: changes.size }))) refresh();
  }

  async function renameCopies() {
    const books = new Map(D.query("SELECT * FROM books WHERE pu_id IN (SELECT file_book FROM files)").map(b => [b.pu_id, b]));
    const list = chosen().filter(f => f.file_stored && books.has(f.file_book))
      .map(f => ({ f, place: placeOf(books.get(f.file_book)) })).filter(x => `${x.place}.${x.f.file_ext}` !== x.f.file_stored);
    if (!list.length) { warn(T("These copies already have the names of the pattern.")); return; }
    if (!(await App.confirmBox(T("Rename the copies?"), `<p class="small">${esc(T("Pattern: {pattern}", { pattern: info.pattern }))}</p>
      <ul class="copy-list">${list.slice(0, 200).map(x => `<li><span class="muted">${esc(x.f.file_stored)}</span><br>→ ${esc(x.place)}.${esc(x.f.file_ext)}</li>`).join("")}</ul>
      <p class="muted small">${esc(T("Only the copies are renamed. The original files are not changed."))}</p>`, { ok: T("Rename {n} file(s)", { n: list.length }) }))) return;
    const failed = [];
    let done = 0, lost = null;
    await work(T("Renaming the copies"), list, x => x.f.file_stored, async ({ f, place }) => {
      let now;
      try { now = (await D.ask({ action: "rename", stored: f.file_stored, place })).stored; }
      catch (e) { failed.push(`${f.file_stored}: ${e.message}`); return failed.length < 3 || done > 0; }
      try {
        Store.tx(() => Store.run("UPDATE files SET file_stored=? WHERE file_id=?", [now, f.file_id]));
        await Store.save();
        done++;
      } catch (e) {                                          // not saved: the copy gets its name back
        lost = e;
        try { await D.ask({ action: "rename", stored: now, place: f.file_stored.replace(/\.[^./]+$/, "") }); }
        catch { failed.push(`${f.file_stored} → ${now}`); }
        return false;
      }
    });
    if (lost) {
      await App.messageBox(T("The database could not be saved"), `<p class="pre">${esc([lost.message, ...failed].join("\n"))}</p>`);
      location.reload();
      return;
    }
    refresh();
    App.toast(T("{n} copies renamed.", { n: done }), failed.length ? "error" : "ok");
    if (failed.length) await App.messageBox(T("Some copies were not renamed"), `<p class="pre">${esc(failed.slice(0, 30).join("\n"))}</p>`);
  }

  /* ---------- removing ---------- */

  // true when they were removed
  async function removeFromBuffer(ids) {
    if (!(await App.confirmBox(T("Remove {n} file(s) from the buffer?", { n: ids.length }), `<p>${esc(T("The original files are not changed."))}</p>`,
      { ok: T("Remove"), danger: true }))) return false;
    try { Store.tx(() => ids.forEach(id => Store.run("DELETE FROM files WHERE file_id=? AND file_approved=0", [id]))); }
    catch (e) { warn(e); return false; }
    if (!(await App.commit(T("{n} file(s) removed from the buffer", { n: ids.length })))) return false;
    refresh();
    return true;
  }

  async function detach(f) {
    if (!(await App.confirmBox(T("Take the file out of the collection"), `<p><code>${esc(D.where(f))}</code></p><p>${esc(T("The book stays in the collection."))}</p>`,
      { ok: T("Remove"), danger: true }))) return;
    const also = await D.askDelete([f]);
    try { Store.tx(() => { Store.run("DELETE FROM files WHERE file_id=?", [f.file_id]); D.updateSize(f.file_book); }); } catch (e) { warn(e); return; }
    if (!(await App.commit(T("File removed.")))) return;
    if (also) await D.deleteCopies([f]);
    refresh();
  }

  /* ================= events ================= */

  function wire() {
    $("#addFiles").addEventListener("click", () => add("files"));
    $("#addFolder").addEventListener("click", () => add("folder"));
    $("#viewSel").addEventListener("change", e => { view = e.target.value; page = 0; selected.clear(); refresh(); });
    let typing = 0;
    $("#dq").addEventListener("input", () => { clearTimeout(typing); typing = setTimeout(() => { page = 0; render(); }, 150); });
    $("#selNone").addEventListener("click", () => { selected.clear(); render(); });
    $("#btnRemove").addEventListener("click", () => removeFromBuffer(chosen().map(f => f.file_id)));
    $("#btnEdit").addEventListener("click", () => edit(chosen().map(f => f.file_id)));
    $("#btnApprove").addEventListener("click", approve);
    $("#btnTitles").addEventListener("click", titles);
    $("#btnRename").addEventListener("click", renameCopies);
    $("#dgrid thead").addEventListener("change", e => {
      if (e.target.id !== "selAll") return;
      for (const f of shown) e.target.checked ? selected.add(f.file_id) : selected.delete(f.file_id);
      render();
    });
    $("#dgrid tbody").addEventListener("click", e => {
      const tr = e.target.closest("tr[data-id]");
      if (!tr || e.target.closest("a")) return;
      const id = Number(tr.dataset.id);
      if (e.target.closest("[data-act=detach]")) { detach(items.find(f => f.file_id === id)); return; }
      if (e.target.closest("[data-act=wook]")) {
        try { sessionStorage.setItem(PLACE, JSON.stringify({ q: $("#dq").value, page })); } catch { /* starts at the first page */ }
        location.href = `index.html?id=${items.find(f => f.file_id === id).file_book}&wook=1`;
        return;
      }
      if (e.target.closest(".sel-col")) { toggle(id, !selected.has(id), e.shiftKey); return; }
      if (view !== "buffer") return;
      if (e.ctrlKey || e.metaKey || e.shiftKey) { toggle(id, e.shiftKey || !selected.has(id), e.shiftKey); return; }
      edit([id]);
    });
    $("#dgrid tbody").addEventListener("error", e => { if (e.target.tagName === "IMG") e.target.style.visibility = "hidden"; }, true);
    $("#dpager").addEventListener("click", e => { const b = e.target.closest("[data-p]"); if (b) { page = Number(b.dataset.p); render(); $(".table-wrap").scrollTop = 0; } });

    $("#dataForm").addEventListener("input", e => {
      ed.browsing = false;
      if (!e.target.name) return;
      ed.changed.add(e.target.name);
      e.target.closest(".field").classList.add("changed");
      showPlace();
    });
    $("#dataForm").addEventListener("submit", e => { e.preventDefault(); saveData(!$("#dataNext").hidden); });
    $("#dataSave").addEventListener("click", () => saveData(false));
    $("#dataAll").addEventListener("click", () => {
      if (ed.one) applyToAll();
      else if (ed.changed.size) saveData(false);
      else problem(T("Fill in something first."));
    });
    $("#dataDelete").addEventListener("click", async () => {
      const files = ed.files, way = queue(files[0]), next = ed.one ? way[way.indexOf(files[0]) + 1] : null;
      const step = way !== shown;                             // going through the selected ones
      if (!(await removeFromBuffer(files.map(f => f.file_id)))) return;
      if (!next) { $("#dataDlg").close(); return; }
      open(next.file_id, !step);
    });
    $("#dataClose").addEventListener("click", closeData);
    $("#dataDlg").addEventListener("cancel", e => { if (e.target === $("#dataDlg")) { e.preventDefault(); closeData(); } });
    $("#dataNav").addEventListener("click", e => { const b = e.target.closest("[data-go]"); if (b) go(b.dataset.go); });
    // ← and → change file until something is typed or clicked in a field; with Alt, always (as in the book window)
    const FIELD = "input, textarea, select";
    $("#dataDlg").addEventListener("pointerdown", e => { if (e.target.closest(FIELD + ", label")) ed.browsing = false; });
    $("#dataDlg").addEventListener("keydown", e => {
      const where = { ArrowLeft: "prev", ArrowRight: "next", ...(e.altKey ? { Home: "first", End: "last" } : {}) }[e.key];
      if (where && ed.one && !e.ctrlKey && !e.metaKey && !e.shiftKey && (e.altKey || ed.browsing || !e.target.closest(FIELD))) { e.preventDefault(); go(where); return; }
      if (!/^(Arrow|Alt|Control|Meta|Shift)/.test(e.key)) ed.browsing = false;
    });
    $("#dataCover").addEventListener("load", () => { $("#dataCover").hidden = false; });

  }

  App.boot(async () => {
    if (Store.mode !== "server") throw new Error(T("Digital books need the local server: start the app with start.command."));
    info = await D.ask({ action: "info" });
    await D.upgrade();
    wire();
    D.ask({ action: "covers" }).then(showCovers, () => {});
    // nothing waiting: start with what is in the collection
    const n = ok => (D.query("SELECT count(*) AS n FROM files WHERE file_approved=?", [ok])[0] || { n: 0 }).n;
    if (!n(0) && n(1)) view = "approved";
    if (location.hash === "#approved") {                     // back from a book: the same search and page
      view = "approved";
      history.replaceState(null, "", location.pathname);
      try { const was = JSON.parse(sessionStorage.getItem(PLACE)) || {}; $("#dq").value = was.q || ""; page = was.page || 0; } catch { /* the first page */ }
    }
    refresh();
  });
})();
