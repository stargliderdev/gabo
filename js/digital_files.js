/*
 * Library - the digital files of the books (table files): what the Collection and the ePub page share.
 * A file waits in the buffer (file_approved = 0) or is copied and belongs to a book (1, file_book).
 */
App.digital = (() => {
  const { esc, norm } = App;
  const BINDING = "Digital";       // pu_cover of the books that exist only as a file

  // the same as in etc/schema.sql; older databases get it the first time a file is added
  const TABLES = [
    `CREATE TABLE IF NOT EXISTS files (file_id integer PRIMARY KEY AUTOINCREMENT not null, file_book integer, file_approved integer default 0 not null, file_source text, file_name varchar(255), file_ext varchar(10), file_size integer, file_hash varchar(64), file_stored text, file_data text, file_added timestamp, file_approved_at timestamp)`,
    `CREATE TRIGGER IF NOT EXISTS files_on_book_delete AFTER DELETE ON books BEGIN DELETE FROM files WHERE file_book = OLD.pu_id; END`,
  ];

  const ready = () => Store.q("SELECT 1 FROM sqlite_master WHERE type='table' AND name='files'").length > 0;

  // books.pu_file_size: the size of the book's files, in bytes
  const hasSize = () => Store.q("SELECT 1 FROM pragma_table_info('books') WHERE name='pu_file_size'").length > 0;
  const SIZE = "(SELECT sum(file_size) FROM files WHERE file_approved=1 AND file_book=books.pu_id)";
  const updateSize = id => Store.run(`UPDATE books SET pu_file_size=${SIZE} WHERE pu_id=?`, [id]);

  function create() {
    TABLES.forEach(sql => Store.run(sql));
    if (hasSize()) return;
    Store.run("ALTER TABLE books ADD COLUMN pu_file_size integer");
    Store.run(`UPDATE books SET pu_file_size=${SIZE} WHERE pu_id IN (SELECT file_book FROM files WHERE file_approved=1)`);
  }

  // databases that got digital files before the size was kept: once, when a page opens
  async function upgrade() {
    if (Store.mode !== "server" || !ready() || hasSize()) return;
    Store.tx(create);
    await App.commit();
  }
  const query = (sql, params) => (ready() ? Store.q(sql, params) : []);

  const ofBook = id => query("SELECT * FROM files WHERE file_approved=1 AND file_book=? ORDER BY file_ext", [id]);

  function byBook() {
    const out = new Map();
    for (const f of query("SELECT file_id, file_book, file_ext, file_size, file_hash, file_stored, file_source FROM files WHERE file_approved=1 ORDER BY file_ext")) {
      if (!out.has(f.file_book)) out.set(f.file_book, []);
      out.get(f.file_book).push(f);
    }
    return out;
  }

  // a file that stayed where it was has no copy (file_stored is empty)
  const where = f => f.file_stored || f.file_source;

  // the whole path of an approved file: the folder (or FTP server) of the copies and its place there
  let settings = null;
  async function fullPath(f) {
    if (!f.file_stored) return (await ask({ action: "where", id: f.file_id }).catch(() => ({}))).path || f.file_source;
    const i = await (settings = settings || ask({ action: "info" }).catch(() => { settings = null; return {}; }));
    if (i.copies === "ftp") return whereText({ ...i, target: "ftp" }).replace(/\/+$/, "") + "/" + f.file_stored;
    if (!i.root) return f.file_stored;
    const sep = i.root.includes("\\") ? "\\" : "/";
    return i.root.replace(/[\\/]+$/, "") + sep + f.file_stored.split("/").join(sep);
  }
  const url = f => Store.apiUrl(!f.file_stored ? `api/digital/file?id=${f.file_id}` : `api/digital/file?stored=${encodeURIComponent(f.file_stored)}&hash=${f.file_hash}`);

  const badge = f => Store.mode !== "server" ? `<span class="file-badge">${esc(f.file_ext)}</span>`
    : `<a class="file-badge" data-open="${f.file_id}" href="${esc(url(f))}" target="_blank" rel="noopener" title="${esc(T("Open {file}", { file: where(f) }))}">${esc(f.file_ext)}</a>`;

  // the badge opens the file in the computer's own program for it (Books, Preview…);
  // on another computer than the server's, the browser gets the file, as with Cmd/Ctrl + click
  document.addEventListener("click", async e => {
    const a = e.target.closest("a[data-open]");
    if (!a || e.metaKey || e.ctrlKey || e.shiftKey) return;
    e.preventDefault();
    if (a.dataset.busy) return;
    a.dataset.busy = "1";
    try {
      if ((await ask({ action: "open", id: +a.dataset.open })).opened) App.toast(a.title, "ok");
      else window.open(a.href, "_blank", "noopener");
    } catch (err) {
      await App.messageBox(T("Open"), `<p class="pre">${esc(err.message === "unknown action" ? T("Restart the server to use the digital books.") : err.message)}</p>`);
    } finally { delete a.dataset.busy; }
  });

  // a button that saves the file in the browser's download folder
  const downloadButton = (f, label) => Store.mode !== "server" ? ""
    : `<button type="button" class="btn small" data-download="${esc(url(f))}" data-file="${esc(where(f).split(/[\\/]/).pop())}" title="${esc(where(f))}">${esc(label)}</button>`;

  document.addEventListener("click", async e => {
    const b = e.target.closest("[data-download]");
    if (!b || b.disabled) return;
    b.disabled = true;
    try {
      // is it there? A disk that is not connected gives a message, not a broken download
      const stop = new AbortController();
      const r = await fetch(b.dataset.download, { signal: stop.signal, cache: "no-store" });
      if (!r.ok) {
        const j = await r.json().catch(() => ({}));
        throw new Error(j.text ? T(j.text, j.vars) : j.error || r.status);
      }
      stop.abort();
      const a = document.createElement("a");
      a.href = b.dataset.download;
      a.download = b.dataset.file;
      document.body.appendChild(a);
      a.click();
      a.remove();
      App.toast(T("Download started: {file}", { file: b.dataset.file }), "ok");
    } catch (err) {
      await App.messageBox(T("Download"), `<p class="pre">${esc(err.message || err)}</p>`);
    } finally { b.disabled = false; }
  });

  const isDigitalOnly = book => norm(book.pu_cover) === norm(BINDING);

  async function ask(body) {
    const r = await fetch(Store.apiUrl("api/digital"), { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
    const j = await r.json().catch(() => ({}));
    if (r.status === 404) throw new Error(T("Restart the server to use the digital books."));
    if (!r.ok) throw new Error(j.error ? T(j.error, j.vars) : r.status);
    return j;
  }

  // the books are being deleted: also their copies? (never the original files)
  async function askDelete(files) {
    files = files.filter(f => f.file_stored);
    if (!files.length || Store.mode !== "server") return false;
    return App.confirmBox(T("Also delete {n} digital file(s) from the files folder?", { n: files.length }),
      `<ul class="copy-list">${files.slice(0, 200).map(f => `<li>${esc(f.file_stored)}</li>`).join("")}</ul>
       <p class="muted small">${esc(T("The original files are never touched."))}</p>`,
      { ok: T("Delete the copies too"), cancel: T("Keep the copies"), danger: true });
  }

  const forget = ids => { if (ready()) for (const id of ids) Store.run("DELETE FROM files WHERE file_book=?", [id]); };

  async function deleteCopies(files) {
    const failed = [];
    for (const f of files.filter(x => x.file_stored)) {
      try { await ask({ action: "remove", stored: f.file_stored, hash: f.file_hash }); }
      catch (e) { failed.push(`${f.file_stored}: ${e.message}`); }
    }
    if (failed.length) await App.messageBox(T("Some copies were not deleted"), `<p class="pre">${esc(failed.join("\n"))}</p>`);
  }

  // one file after the other, with a progress window that can be stopped. do_(item) returning false stops too
  async function work(title, list, name, do_) {
    let stop = false, n = 0;
    const d = document.createElement("dialog");
    d.id = "workDlg";
    d.className = "small-dlg work-dlg";
    d.innerHTML = `<div class="work-body"><h3>${esc(title)}</h3><progress max="${list.length}" value="0"></progress><p class="small" id="workText"></p>
      <div class="dlg-foot"><span class="spacer"></span><button type="button" class="btn small">${esc(T("Stop"))}</button></div></div>`;
    document.body.appendChild(d);
    const button = d.querySelector("button");
    button.addEventListener("click", () => { stop = true; button.disabled = true; });
    d.addEventListener("cancel", e => e.preventDefault());
    d.showModal();
    try {
      for (const x of list) {
        if (stop) break;
        d.querySelector("progress").value = n;
        d.querySelector("#workText").textContent = `${n + 1} / ${list.length} · ${name(x)}`;
        if ((await do_(x)) === false) break;
        n++;
      }
    } finally { d.close(); d.remove(); }
    return n;
  }

  function size(n) {
    const units = ["B", "KB", "MB", "GB"];
    let u = 0;
    while (n >= 1024 && u < 3) { n /= 1024; u++; }
    return n.toLocaleString(window.APP_CONFIG.locale, { maximumFractionDigits: u ? 1 : 0 }) + " " + units[u];
  }

  /* ---------- the name at the destination ---------- */

  function placeOf(d, pattern) {
    // the characters that file names can't have; the server checks the names again
    const safe = v => v.replace(/[\\:*?"<>|]/g, "_").split("/").map(x => x.trim().replace(/^\.+|\.+$/g, "").trim()).filter(Boolean).join("/");
    if (d.place) return safe(d.place) || "?";
    // nothing in the pattern tells one issue from the next ({type}/{collection}/{year}): it is all folders,
    // and the title is the name of the file
    // (the same when the pattern has a number, but this issue has none)
    const names = [...pattern.matchAll(/\{(title|number|collection_number|volume)(?::\d)?\}/g)].map(m => m[1]);
    if (!names.some(w => d[WORDS[w]])) pattern += "/{title}";
    // a folder or name whose words are all empty is left out, and so are the "()" and " - " around an empty word
    return safe(pattern.split("/").map(part => {
      let any = !/\{\w+\}/.test(part);
      let out = part.replace(/\{(\w+)(?::(\d))?\}/g, (m, w, width) => {
        if (!(w in WORDS)) return "";
        let v = String(d[WORDS[w]] ?? "").replace(/[\\/|<>]+/g, "-").replace(/\s*:\s+/g, " - ").replace(/:/g, "-").replace(/"/g, "'").replace(/[?*]/g, "").trim();
        if (v && width) v = v.padStart(Number(width), "0");
        if (v) any = true;
        return v || "\u0000";
      });
      if (!any) return "";
      out = out.replace(/[([]\s*\u0000\s*[)\]]/g, "").replace(/\s+-\s+\u0000|\u0000\s+-\s+/g, "").replace(/\u0000/g, "");
      return out.replace(/\s+/g, " ").replace(/^[\s\-–,.]+|[\s\-–,]+$/g, "");
    }).filter(Boolean).join("/")) || "?";
  }

  // ready-made patterns (one without the title or a number is all folders: placeOf adds the title as the name)
  const PRESETS = ["{type}/{author}/{serie} - {title}", "{type}/{author}/{collection} - {title}", "{type}/{serie}/{year}", "{type}/{collection}/{year}"];

  // the words of a pattern that don't exist
  const wrongWords = pattern => [...pattern.matchAll(/\{([^{}]*)\}/g)].filter(m => !(m[1].replace(/:\d$/, "") in WORDS)).map(m => m[0]);

  // the words of the name pattern (series = serie and publish_year = year: other ways to write them)
  const WORDS = { type: "pu_type", author: "pu_author", title: "pu_title", year: "pu_year", publish_year: "pu_year", serie: "pu_serie", series: "pu_serie", number: "pu_volume_serie",
    collection: "pu_collection", collection_number: "pu_volume_collection", publisher: "pu_publisher", language: "pu_language", volume: "pu_volume" };

  const whereText = i => i.target === "keep" ? T("the files stay where they are") : (i.target === "ftp" ? `${/^(yes|1|true|on)$/i.test(i.ftp.tls) ? "ftps" : "ftp"}://${i.ftp.host}/${(i.ftp.dir || "").replace(/^\/+/, "")}` : i.folder);

  return { BINDING, WORDS, PRESETS, wrongWords, where, fullPath, placeOf, whereText, upgrade, updateSize, ready, create, query, ofBook, byBook, url, badge, downloadButton, isDigitalOnly, ask, askDelete, forget, deleteCopies, work, size };
})();
