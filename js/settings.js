/*
 * Library - settings, import and export.
 */
(() => {
  const { $, $$, esc } = App;
  const F = window.APP_FIELDS;

  function kb(n) { return (n / 1024).toLocaleString(window.APP_CONFIG.locale, { maximumFractionDigits: 0 }) + " KB"; }

  async function renderInfo() {
    const count = Store.q("SELECT count(*) n FROM books")[0].n;
    const size = Store.exportBytes().length;
    const st = await Store.browserState();
    const where = Store.mode === "server"
      ? T("Local server, file {file} (backups in {backups}, covers in {covers})", {
          file: `<code>${esc(Store.folder)}/${esc(Store.name)}</code>`,
          backups: `<code>${esc(Store.folder)}/backups/</code>`, covers: `<code>${esc(Store.folder)}/covers/</code>` })
      : Store.persistent ? T("In this browser (IndexedDB)") : T("In memory only: export so you don't lose changes");
    const rows = [
      ["File", esc(Store.name)],
      ["Saved in", where],
      ["Books", count.toLocaleString(window.APP_CONFIG.locale)],
      ["Size", kb(size)],
      ["Database version", esc(Store.param("DB_VERSION", "?"))]
    ];
    if (st) {
      rows.push(["Last saved", App.fmtDate(st.saved)]);
      rows.push(["Last exported", st.exported ? App.fmtDate(st.exported) : T("never")]);
    }
    $("#info").innerHTML = rows.map(([k, v]) => `<dt>${T(k)}</dt><dd>${v}</dd>`).join("");
    $("#browserOnly").hidden = Store.mode !== "browser" || !Store.persistent;
    $("#exportHelp").textContent = Store.mode === "server"
      ? T("Changes are already written to {folder}/. Export makes an extra copy wherever you want.", { folder: Store.folder })
      : T("Changes are kept in this browser. Export regularly and keep the file in the db/ folder as a safe copy.");
  }

  function renderParams() {
    $("#params tbody").innerHTML = Store.q("SELECT param_key, param_data, param_name FROM params ORDER BY param_key")
      .map(p => `<tr><td><code>${esc(p.param_key)}</code></td><td>${esc(p.param_data)}</td>
        <td class="muted">${esc(p.param_name === "nd" ? "" : p.param_name)}</td></tr>`).join("");
  }

  /* ---------- backup ---------- */

  async function setupBackup() {
    const server = Store.mode === "server";
    let info = null;
    if (server) {
      try { info = await (await fetch(Store.apiUrl("api/backup/info?name=" + encodeURIComponent(Store.name)), { cache: "no-store" })).json(); }
      catch { /* old server */ }
    }
    const what = () => $("input[name=bkWhat]:checked").value;   // "0" db only, "1" db + covers
    if (!server || !info) {
      $("input[name=bkWhat][value='1']").disabled = true;
      $("input[name=bkWhat][value='0']").checked = true;
      $("#bkNow").disabled = $("#bkLocal").disabled = $("#bkFtp").disabled = true;
      $("#bkHelp").textContent = server
        ? T("Restart the server (start.command) to enable backups with covers, the backup folder and FTP.")
        : T("Without the local server only the database file can be downloaded. Start the app with start.command for covers, the backup folder and FTP.");
    } else {
      $("#bkCovers").textContent = T("({n} cover(s), as a .zip)", { n: info.covers });
      $("#bkFtp").disabled = !info.ftp;
      nowTitle(info);
      $("#bkHelp").innerHTML = T("Backups are kept in {dir}.", { dir: `<code>${esc(info.dir)}/</code>` }) + " " + (info.ftp
        ? T("FTP server: {ftp}.", { ftp: `<code>${esc(info.ftpWhere || info.ftpHost + info.ftpDir)}</code>` })
        : T("To send backups to an FTP server, set one up below."));
    }
    const result = (html, kind = "") => { $("#bkResult").className = "small " + kind; $("#bkResult").innerHTML = html; };

    $("#bkDownload").addEventListener("click", async () => {
      if (!server || !info) {
        const base = Store.name.replace(/\.(sqlite3?|db)$/i, "");
        App.download(`${base}-${App.fileStamp()}.sqlite3`, Store.exportBytes());
        await Store.markExported();
        App.updateStatus();
        return;
      }
      // the server makes the file (also kept in the backup folder) and the browser downloads it
      const a = document.createElement("a");
      a.href = Store.apiUrl(`api/backup/download?name=${encodeURIComponent(Store.name)}&covers=${what()}`);
      a.download = "";
      document.body.appendChild(a);
      a.click();
      a.remove();
      result(T("Download started. A copy is also kept in the backup folder."), "ok-text");
    });

    async function serverBackup(target, btn) {
      btn.disabled = true;
      const label = btn.textContent;
      btn.textContent = target === "local" ? T("Saving…") : T("Sending…");
      try {
        const r = await fetch(Store.apiUrl(`api/backup?name=${encodeURIComponent(Store.name)}&covers=${what()}&target=${target}`), { method: "POST" });
        const j = await r.json();
        if (!r.ok) throw new Error(j.error || r.status);
        const size = (j.size / 1024 / 1024).toLocaleString(window.APP_CONFIG.locale, { maximumFractionDigits: 1 }) + " MB";
        result((j.kept ? "✓ " + T("Saved {file} ({size})", { file: `<code>${esc(j.file)}</code>`, size }) : "") +
          (j.ftp ? "<br>✓ " + T("Sent to {ftp}", { ftp: `<code>ftp://${esc(j.ftp)}</code>` }) : ""), "ok-text");
        App.toast(j.ftp ? T("Backup sent to the FTP server.") : T("Backup saved."), "ok");
        btn.textContent = label;
        btn.disabled = false;
        // summary window
        const kindTxt = what() === "1" ? T("Database file and covers") : T("Database file only");
        await App.messageBox(T("Backup finished"), `<dl class="info">
          <dt>${T("Contents")}</dt><dd>${esc(kindTxt)}</dd>
          <dt>${T("Stored")}</dt><dd>${j.kept ? `<code>${esc(j.file)}</code><br><span class="muted">${size}</span>`
            : `<span class="muted">${T("not kept here (FTP server only)")} · ${size}</span>`}</dd>
          <dt>${T("Sent")}</dt><dd>${j.ftp ? `<code>ftp://${esc(j.ftp)}</code>` : `<span class="muted">${T("not sent (only stored)")}</span>`}</dd>
        </dl>`);
      } catch (e) {
        result("✗ " + esc(e.message), "error-text");
        App.toast(T("Backup failed: {error}", { error: e.message }), "error");
        btn.textContent = label;
        btn.disabled = false;
        await App.messageBox(T("Backup failed"), `<p class="error-text">${esc(e.message)}</p>`);
      } finally {
        btn.textContent = label;
        btn.disabled = false;
      }
    }
    $("#bkNow").addEventListener("click", e => serverBackup("auto", e.currentTarget));
    $("#bkLocal").addEventListener("click", e => serverBackup("local", e.currentTarget));
    $("#bkFtp").addEventListener("click", e => serverBackup("ftp", e.currentTarget));
    if (server && info && info.target) setupBackupSettings(info);
  }

  // "Make a backup": says where it goes (the destination chosen below)
  function nowTitle(i) {
    const where = { local: T("to the local folder {dir}", { dir: i.dir }), ftp: T("to the FTP server {ftp}", { ftp: i.ftpWhere || "?" }),
      both: T("to the local folder {dir} and to the FTP server {ftp}", { dir: i.dir, ftp: i.ftpWhere || "?" }) }[i.target] || "";
    $("#bkNow").title = T("Back up now, as set below: {where}", { where });
    $("#bkNow").disabled = i.target !== "local" && !i.ftp;
  }

  /* ---------- backup settings of the active database: local folder, FTP server, or both ---------- */

  function setupBackupSettings(info) {
    const f = $("#bkSetForm");
    f.hidden = false;
    $("#bkAlias").textContent = T("Where the backups of «{db}» go", { db: info.alias });
    const target = () => $("input[name=bkTarget]:checked").value;
    const note = (el, html, kind = "") => { el.className = "small " + kind; el.innerHTML = html; };

    function fill(i) {
      $(`input[name=bkTarget][value=${i.target}]`).checked = true;
      $("#bkFolder").value = i.folderStored ? i.folder : "";
      $("#bkFolder").placeholder = T("Default: {dir}", { dir: i.defaultFolder });
      $("#bkOwnFtp").checked = i.ownFtp;
      const g = i.ftpForm || {};
      $("#bkHost").value = g.host || "";
      $("#bkPort").value = g.port || "";
      $("#bkUser").value = g.user || "";
      $("#bkPass").value = "";
      $("#bkPass").placeholder = i.hasPassword ? "••••••••" : "";
      $("#bkPass").title = i.hasPassword ? T("A password is saved: leave empty to keep it") : "";
      $("#bkDir").value = g.dir || "";
      $("#bkTls").checked = /^(1|yes|true|on)$/i.test(g.tls || "");
      $("#bkPassive").checked = !/^(0|no|false|off)$/i.test(g.passive || "yes");
      $("#bkSharedNote").textContent = i.sharedFtp
        ? T("(otherwise the shared one: {ftp})", { ftp: i.sharedFtp })
        : T("(there is no shared FTP server in etc/server.ini)");
      const last = i.last ? (i.last.ok ? "✓ " + T("Last automatic copy sent to {ftp} at {time}", { ftp: "ftp://" + i.last.message, time: i.last.time.replace("T", " ") })
        : "✗ " + T("The last automatic copy could not be sent ({time}): {error}", { time: i.last.time.replace("T", " "), error: i.last.message })) : "";
      $("#bkAuto").innerHTML = esc(i.auto
        ? T("Automatic backups: before saving, at most every {m} min; the newest {n} are kept (in the folder and on the FTP server).", { m: i.every, n: i.keep })
        : T("Automatic backups before saving are off for this database."))
        + (last && i.auto ? "<br>" + esc(last) : "");
      // scheduled backup
      $("#bkAutoOn").checked = i.auto !== false;
      const sc = i.schedule || {};
      $("#bkFreq").value = sc.freq || "";
      $("#bkDay").value = String(sc.day ?? 0);
      $("#bkTime").value = sc.time || "21:00";
      $("#bkWhat").value = sc.covers === false ? "0" : "1";
      $("#bkOnlyChanged").checked = sc.onlyChanged !== false;
      const fmt = s => new Date(s).toLocaleString(window.APP_CONFIG.locale || undefined, { weekday: "short", day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" });
      const st = i.scheduled;
      $("#bkSchedNote").textContent = [
        i.nextRun ? T("Next scheduled backup: {when} (while the server is running).", { when: fmt(i.nextRun) }) : "",
        st ? (st.ok ? (st.skipped ? T("Last one ({when}): skipped, no changes.", { when: fmt(st.time) })
          : T("Last one ({when}): {where}", { when: fmt(st.time), where: st.message }))
          : T("Last one ({when}) failed: {error}", { when: fmt(st.time), error: st.message })) : "",
      ].filter(Boolean).join(" ");
      show();
    }
    function show() {
      const t = target();
      $("#bkFolderRow").hidden = t === "ftp";
      $("#bkFtpBox").hidden = t === "local";
      $$("#bkFtpFields input").forEach(x => { x.disabled = !$("#bkOwnFtp").checked; });
      const f = $("#bkFreq").value;
      $("#bkDay").hidden = f !== "weekly";
      for (const id of ["#bkTime", "#bkWhat", "#bkOnlyChanged"]) $(id).disabled = !f;
      $("#bkFtpFields").classList.toggle("off", !$("#bkOwnFtp").checked);
    }
    const ftpData = () => $("#bkOwnFtp").checked ? {
      host: $("#bkHost").value.trim(), port: $("#bkPort").value.trim(), user: $("#bkUser").value.trim(),
      password: $("#bkPass").value, dir: $("#bkDir").value.trim(),
      tls: $("#bkTls").checked ? "yes" : "no", passive: $("#bkPassive").checked ? "yes" : "no",
    } : null;
    const post = async (api, body) => {
      const r = await fetch(Store.apiUrl(api), { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
      const j = await r.json();
      if (!r.ok) throw new Error(j.error || r.status);
      return j;
    };

    // week days in the language of the app (Monday = 0)
    $("#bkDay").innerHTML = [0, 1, 2, 3, 4, 5, 6].map(d => `<option value="${d}">${esc(
      new Date(2024, 0, 1 + d).toLocaleDateString(window.APP_CONFIG.locale || undefined, { weekday: "long" }))}</option>`).join("");
    fill(info);
    $("#bkFreq").addEventListener("change", show);
    $$("input[name=bkTarget]").forEach(r => r.addEventListener("change", show));
    $("#bkOwnFtp").addEventListener("change", show);
    $("#bkPickFolder").addEventListener("click", async () => { const p = await App.browseFile("folder"); if (p) $("#bkFolder").value = p; });
    $("#bkDefaultFolder").addEventListener("click", () => { $("#bkFolder").value = ""; });
    $("#bkTest").addEventListener("click", async e => {
      const b = e.currentTarget;
      b.disabled = true;
      note($("#bkTestNote"), T("Connecting…"), "muted");
      try {
        const j = await post("api/backup/test", { ftp: ftpData() });
        note($("#bkTestNote"), "✓ " + esc(T("Connected: {ftp} ({n} file(s))", { ftp: "ftp://" + j.where, n: j.files })), "ok-text");
      } catch (err) { note($("#bkTestNote"), "✗ " + esc(err.message), "error-text"); }
      finally { b.disabled = false; }
    });
    f.addEventListener("submit", async e => {
      e.preventDefault();
      try {
        const freq = $("#bkFreq").value;
        const j = await post("api/backup/settings", { target: target(), folder: $("#bkFolder").value.trim(), ftp: ftpData(),
          auto: $("#bkAutoOn").checked,
          schedule: freq ? { freq, day: Number($("#bkDay").value), time: $("#bkTime").value,
            covers: $("#bkWhat").value === "1", onlyChanged: $("#bkOnlyChanged").checked } : null });
        fill(j);
        note($("#bkSetNote"), "✓ " + esc(T("Backup settings saved.")), "ok-text");
        App.toast(T("Backup settings saved."), "ok");
        $("#bkFtp").disabled = !j.ftp;
        nowTitle(j);
        $("#bkHelp").innerHTML = T("Backups are kept in {dir}.", { dir: `<code>${esc(j.dir)}/</code>` }) + " " +
          (j.ftp ? T("FTP server: {ftp}.", { ftp: `<code>${esc(j.ftpWhere)}</code>` }) : "");
        renderDatabases();
      } catch (err) { note($("#bkSetNote"), "✗ " + esc(err.message), "error-text"); }
    });
  }

  /* ---------- export: sqlite, csv, json, tab, sql ---------- */

  function sqlValue(v) {
    if (v == null) return "NULL";
    if (typeof v === "number") return String(v);
    if (v instanceof Uint8Array) return "X'" + [...v].map(b => b.toString(16).padStart(2, "0")).join("") + "'";
    return "'" + String(v).replace(/'/g, "''") + "'";
  }

  // the whole database as SQL statements (structure and data), readable by sqlite3 and most tools
  function sqlDump() {
    const out = [`-- ${window.APP_CONFIG.appName}: ${Store.name}, ${new Date().toISOString()}`, "PRAGMA foreign_keys=OFF;", "BEGIN TRANSACTION;"];
    const objs = Store.q("SELECT type, name, sql FROM sqlite_master WHERE sql IS NOT NULL AND name NOT LIKE 'sqlite_%' " +
      "ORDER BY CASE type WHEN 'table' THEN 0 WHEN 'index' THEN 1 ELSE 2 END, rowid");
    for (const o of objs.filter(o => o.type === "table")) {
      out.push("", o.sql + ";");
      for (const r of Store.q(`SELECT * FROM "${o.name}"`)) {
        const cols = Object.keys(r);
        out.push(`INSERT INTO "${o.name}" (${cols.map(c => `"${c}"`).join(", ")}) VALUES (${cols.map(c => sqlValue(r[c])).join(", ")});`);
      }
    }
    if (Store.q("SELECT 1 FROM sqlite_master WHERE name='sqlite_sequence'").length) {
      out.push("", "DELETE FROM sqlite_sequence;");
      for (const s of Store.q("SELECT name, seq FROM sqlite_sequence")) out.push(`INSERT INTO sqlite_sequence (name, seq) VALUES (${sqlValue(s.name)}, ${s.seq});`);
    }
    out.push("");
    for (const o of objs.filter(o => o.type !== "table")) out.push(o.sql + ";");
    out.push("COMMIT;", "");
    return out.join("\n");
  }

  async function exportAs(fmt) {
    const base = Store.name.replace(/\.(sqlite3?|db)$/i, "") + "-" + App.fileStamp();
    const books = () => Store.q("SELECT * FROM books ORDER BY pu_title COLLATE NOCASE");
    const cols = ["pu_id", ...F.fields.map(f => f.col), "pu_modified"];
    const ext = { sqlite: "sqlite3" }[fmt] || fmt;
    if (fmt === "sqlite") {
      App.download(base + ".sqlite3", Store.exportBytes());
      await Store.markExported();
      await renderInfo();
      App.updateStatus();
    } else if (fmt === "csv") {
      App.download(base + ".csv", App.toCsv(books(), cols), "text/csv;charset=utf-8");
    } else if (fmt === "json") {
      const all = books();
      App.download(base + ".json", JSON.stringify({ manifest: { app: "Library", format: 1, exported: new Date().toISOString(),
        source: Store.name, count: all.length }, books: all }, null, 1), "application/json");
    } else if (fmt === "tab") {
      // tab-separated text: tabs and line breaks inside values become spaces
      const cell = v => (v == null ? "" : String(v).replace(/[\t\r\n]+/g, " "));
      const lines = [cols.join("\t"), ...books().map(r => cols.map(c => cell(r[c])).join("\t"))];
      App.download(base + ".tab", "﻿" + lines.join("\r\n"), "text/tab-separated-values;charset=utf-8");
    } else if (fmt === "sql") {
      App.download(base + ".sql", sqlDump(), "application/sql;charset=utf-8");
    }
    App.toast(T("Exported: {file}", { file: base + "." + ext }), "ok");
  }

  /* ---------- import package ---------- */

  const normIsbn = v => String(v || "").replace(/[^0-9Xx]/g, "").toUpperCase();

  async function readPackage(file) {
    if (/\.json$/i.test(file.name)) {
      const j = JSON.parse(await file.text());
      return { manifest: j.manifest || {}, books: j.books || j, covers: [], token: null };
    }
    if (Store.mode !== "server") throw new Error(T("Importing a .zip package (with covers) needs the local server (start.command)."));
    const r = await fetch(Store.apiUrl("api/package/open"), { method: "POST", body: new Uint8Array(await file.arrayBuffer()) });
    const j = await r.json();
    if (!r.ok) throw new Error(j.error || r.status);
    return j;
  }

  async function dropPackage(pkg, map = {}) {
    if (!pkg.token) return 0;
    const r = await fetch(Store.apiUrl("api/package/covers"), { method: "POST", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ token: pkg.token, map }) });
    return (await r.json()).placed || 0;
  }

  async function importPackage(file) {
    let pkg;
    try { pkg = await readPackage(file); }
    catch (e) { App.toast(T("Cannot read the package: {error}", { error: e.message }), "error"); return; }
    if (!Array.isArray(pkg.books) || !pkg.books.length) { App.toast(T("The package has no books."), "error"); await dropPackage(pkg); return; }

    const cols = Store.q("PRAGMA table_info(books)").map(r => r.name).filter(c => c !== "pu_id");
    const byIsbn = new Map();
    for (const r of Store.q("SELECT pu_id, pu_isbn FROM books WHERE COALESCE(pu_isbn,'')<>''")) byIsbn.set(normIsbn(r.pu_isbn), r.pu_id);
    const dups = pkg.books.filter(b => normIsbn(b.pu_isbn) && byIsbn.has(normIsbn(b.pu_isbn))).length;
    const m = pkg.manifest || {};
    $("#impInfo").innerHTML = T("{n} book(s)", { n: `<b>${pkg.books.length}</b>` }) +
      (pkg.covers.length ? " " + T("and {n} cover(s)", { n: `<b>${pkg.covers.length}</b>` }) : "") +
      (m.source ? " " + T("from {db}", { db: `<code>${esc(m.source)}</code>` }) : "") +
      (m.exported ? ", " + T("exported {date}", { date: esc(App.fmtDate(m.exported)) }) : "") + ".";
    $("#impDups").hidden = !dups;
    $("#impDupText").textContent = T("{n} of them have an ISBN that is already in this library:", { n: dups });
    $("#impDlg").showModal();

    const go = await new Promise(res => {
      $("#impCancel").onclick = () => { $("#impDlg").close(); res(false); };
      $("#impForm").onsubmit = e => { e.preventDefault(); $("#impDlg").close(); res(true); };
      $("#impDlg").oncancel = () => res(false);
    });
    if (!go) { await dropPackage(pkg); return; }

    const mode = $("input[name=impMode]:checked").value;
    const map = {};
    let added = 0, updated = 0, skipped = 0;
    try {
      Store.tx(() => {
        for (const b of pkg.books) {
          const use = cols.filter(c => c in b);
          const existing = byIsbn.get(normIsbn(b.pu_isbn));
          let id;
          if (existing && mode === "skip") { skipped++; continue; }
          if (existing && mode === "update") {
            Store.run(`UPDATE books SET ${use.map(c => c + "=?").join(", ")} WHERE pu_id=?`, [...use.map(c => b[c]), existing]);
            id = existing;
            updated++;
          } else {
            Store.run(`INSERT INTO books (${use.join(", ")}) VALUES (${use.map(() => "?").join(", ")})`, use.map(c => b[c]));
            id = Store.q("SELECT last_insert_rowid() AS id")[0].id;
            added++;
          }
          if (b.pu_id != null) map[b.pu_id] = id;
          Store.run("DELETE FROM tags_reference WHERE tags_ref_book=?", [id]);
          for (const t of App.splitTags(b.pu_tags)) Store.run("INSERT INTO tags_reference (tags_ref_book, tags_ref_key) VALUES (?, ?)", [id, t]);
        }
      });
    } catch (e) { App.toast(T("Import failed: {error}", { error: e.message }), "error"); await dropPackage(pkg); return; }
    if (!(await App.commit())) { await dropPackage(pkg); return; }
    let placed = 0;
    try { placed = await dropPackage(pkg, map); } catch { /* covers are optional */ }
    const msg = [T("{n} added", { n: added }), updated ? T("{n} updated", { n: updated }) : "",
      skipped ? T("{n} skipped", { n: skipped }) : "", placed ? T("{n} cover(s)", { n: placed }) : ""]
      .filter(Boolean).join(", ");
    $("#pkgResult").innerHTML = "✓ " + T("Package imported: {result}.", { result: esc(msg) }) + ` <a href="index.html">${T("Open the collection")}</a>`;
    App.toast(T("Package imported: {result}.", { result: msg }), "ok");
    await renderInfo();
  }

  /* ---------- databases ---------- */

  async function renderDatabases() {
    if (Store.mode !== "server") {
      $("#databases").innerHTML = `<h3>${T("Databases")}</h3><p class="muted small">${T("Several databases need the local server: start the app with start.command.")}</p>`;
      return;
    }
    let list;
    try { list = await App.databases(); }
    catch (e) { $("#dbTable tbody").innerHTML = `<tr><td colspan="4" class="error-text">${esc(e.message)}</td></tr>`; return; }
    $("#dbTable tbody").innerHTML = list.databases.map(d => `
      <tr data-alias="${esc(d.alias)}">
        <td><b>${esc(d.alias)}</b> ${d.active ? `<span class="badge ok">${T("active")}</span>` : ""}</td>
        <td class="muted"><code>${esc(d.path)}</code>${d.exists ? "" : ` <span class="badge warn">${T("missing")}</span>`}</td>
        <td class="num">${d.books ?? ""}</td>
        <td class="muted small">${backupWhere(d)}</td>
        <td class="actions">
          ${d.active ? "" : `<button class="btn small" data-db="switch" ${d.exists ? "" : "disabled"}>${T("Open")}</button>`}
          <button class="btn small" data-db="rename">${T("Rename")}</button>
          ${d.active ? "" : `<button class="btn small danger" data-db="remove" title="${T("Remove from the list (the file is kept)")}">${T("Remove")}</button>`}
        </td>
      </tr>`).join("");
  }

  function backupWhere(d) {
    if (!d.backupTarget) return "";
    const local = `📁 <code>${esc(d.backupFolder)}</code>`, ftp = `🌐 <code>${esc(d.backupFtp || "?")}</code>`;
    return d.backupTarget === "ftp" ? ftp : d.backupTarget === "both" ? local + "<br>" + ftp : local;
  }

  async function dbAction(body) {
    const r = await fetch("api/databases", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
    const j = await r.json();
    if (!r.ok) throw new Error(j.error || r.status);
    return j;
  }

  function wireDatabases() {
    if (Store.mode !== "server") return;
    $("#dbTable tbody").addEventListener("click", async e => {
      const b = e.target.closest("button[data-db]");
      if (!b) return;
      const alias = b.closest("tr").dataset.alias;
      try {
        if (b.dataset.db === "switch") { await App.switchDatabase(alias); return; }
        if (b.dataset.db === "rename") {
          const n = (prompt(T("New alias for \"{v}\":", { v: alias }), alias) || "").trim();
          if (!n || n === alias) return;
          await dbAction({ action: "edit", alias, newAlias: n });
          if (alias === Store.alias) { location.reload(); return; }
        }
        if (b.dataset.db === "remove") {
          if (!confirm(T("Remove \"{v}\" from the list?", { v: alias }) + "\n\n" + T("The database file, its covers and backups are not deleted."))) return;
          await dbAction({ action: "remove", alias });
        }
        await renderDatabases();
        App.renderDbSwitch();
      } catch (err) { App.toast(err.message, "error"); }
    });
    const note = (html, kind = "muted") => { $("#dbNote").className = "small " + kind; $("#dbNote").innerHTML = html; };
    const baseName = p => p.split(/[\\/]/).pop().replace(/\.(sqlite3?|db)$/i, "");
    let aliasTouched = false;
    $("#dbAlias").addEventListener("input", () => { aliasTouched = true; });
    const setPath = p => {
      $("#dbPath").value = p;
      if (!aliasTouched || !$("#dbAlias").value) {
        $("#dbAlias").value = baseName(p).replace(/[_-]+/g, " ").replace(/\b\w/g, c => c.toUpperCase());
      }
      note("");
    };
    $("#dbPath").addEventListener("change", () => setPath($("#dbPath").value.trim()));

    // file browser in the page: the local server lists the folders of this computer
    $("#dbPickOpen").addEventListener("click", async () => { const p = await App.browseFile("open"); if (p) setPath(p); });
    $("#dbPickNew").addEventListener("click", async () => { const p = await App.browseFile("new"); if (p) setPath(p); });

    $("#dbForm").addEventListener("submit", async e => {
      e.preventDefault();
      const path = $("#dbPath").value.trim(), alias = $("#dbAlias").value.trim();
      if (!path || !alias) { note(T("Choose a file and give it an alias."), "error-text"); return; }
      try {
        let j = await dbAction({ action: "attach", alias, path });
        if (j.needsInit) {
          if (!confirm(T("This SQLite file has no Library tables (it has: {tables}).", { tables: j.tables.join(", ") }) + "\n\n" +
            T("Create the Library tables in it? Its existing tables are not changed."))) { note(T("Not added.")); return; }
          j = await dbAction({ action: "attach", alias, path, init: true });
        }
        const vars = { v: esc(alias), file: `<code>${esc(j.path)}</code>` };
        note("✓ " + (j.created ? T("\"{v}\" added and its Library tables created: {file}", vars) : T("\"{v}\" added: {file}", vars)), "ok-text");
        $("#dbPath").value = $("#dbAlias").value = "";
        aliasTouched = false;
        await renderDatabases();
        App.renderDbSwitch();
        if (confirm(T("Open \"{v}\" now?", { v: alias }))) await App.switchDatabase(alias);
      } catch (err) { note(esc(err.message), "error-text"); }
    });
  }

  /* ---------- translation editor (etc/lang/<code>.js) ---------- */

  const tr = { code: null, edits: {} };

  function trKeys() {
    // every text known to any language file (en-GB has them all)
    const keys = [];
    const seen = new Set();
    for (const code of I18N.languages()) {
      for (const k of Object.keys(I18N.data[code].texts || {})) if (!seen.has(k)) { seen.add(k); keys.push(k); }
    }
    return keys;
  }

  const trValue = k => (k in tr.edits ? tr.edits[k] : ((I18N.data[tr.code].texts || {})[k] ?? ""));

  function trRender() {
    const q = App.norm($("#trSearch").value.trim());
    const todo = $("#trTodo").checked;
    const keys = trKeys();
    const rows = keys.filter(k => {
      const v = trValue(k);
      if (todo && v && (v !== k || tr.code === "en-GB")) return false;
      return !q || App.norm(k).includes(q) || App.norm(v).includes(q);
    });
    $("#trHead").textContent = T("Translation for {lang}", { lang: I18N.name(tr.code) });
    $("#trTable tbody").innerHTML = rows.map(k => {
      const v = trValue(k);
      const long = k.length > 60 || v.length > 60;
      const input = long
        ? `<textarea rows="2" data-k="${esc(k)}">${esc(v)}</textarea>`
        : `<input data-k="${esc(k)}" value="${esc(v)}">`;
      return `<tr class="${k in tr.edits ? "tr-edited" : ""}"><td class="tr-key">${esc(k)}</td><td class="tr-val">${input}</td></tr>`;
    }).join("");
    $("#trCount").textContent = T("{n} texts · {c} changed", { n: rows.length, c: Object.keys(tr.edits).length });
  }

  function trFile() {
    const texts = { ...(I18N.data[tr.code].texts || {}) };
    for (const [k, v] of Object.entries(tr.edits)) texts[k] = v;
    return { code: tr.code, name: I18N.name(tr.code), texts };
  }

  function trFileText(f) {
    return `/*\n * Library - translation: ${f.name} (${f.code})\n` +
      ` * "Text in the program": "text shown". Edit here or in Settings -> Translation.\n` +
      ` * Words in braces ({n}, {file}...) are filled in by the program: keep them.\n */\n` +
      `window.APP_I18N = window.APP_I18N || {};\nwindow.APP_I18N[${JSON.stringify(f.code)}] = ` +
      JSON.stringify({ name: f.name, texts: f.texts }, null, 2) + ";\n";
  }

  const trMsg = (html, kind = "") => { $("#trMsg").className = "small " + kind; $("#trMsg").innerHTML = html; };

  function setupTranslation() {
    const langs = I18N.languages();
    $("#trLang").innerHTML = langs.map(c => `<option value="${c}">${esc(I18N.name(c))} (${c})</option>`).join("");
    tr.code = langs.includes(I18N.lang) ? I18N.lang : langs[0];
    $("#trLang").value = tr.code;
    $("#trLang").addEventListener("change", () => {
      if (Object.keys(tr.edits).length && !confirm(T("A window is open in this page. Change the language anyway? Unsaved changes are lost."))) {
        $("#trLang").value = tr.code;
        return;
      }
      tr.code = $("#trLang").value;
      tr.edits = {};
      trRender();
    });
    $("#trSearch").addEventListener("input", trRender);
    $("#trTodo").addEventListener("change", trRender);
    $("#trTable tbody").addEventListener("input", e => {
      const el = e.target.closest("[data-k]");
      if (!el) return;
      const k = el.dataset.k;
      const orig = (I18N.data[tr.code].texts || {})[k] ?? "";
      if (el.value === orig) delete tr.edits[k]; else tr.edits[k] = el.value;
      el.closest("tr").classList.toggle("tr-edited", k in tr.edits);
      $("#trCount").textContent = T("{n} texts · {c} changed", { n: $$("#trTable tbody tr").length, c: Object.keys(tr.edits).length });
    });
    $("#trReset").addEventListener("click", () => { tr.edits = {}; trRender(); trMsg(""); });
    $("#trDownload").addEventListener("click", () => App.download(`${tr.code}.js`, trFileText(trFile()), "text/javascript"));
    $("#trSave").addEventListener("click", async () => {
      if (Store.mode !== "server") {
        trMsg(T("Saving the translation needs the local server (start.command). Download the file and put it in etc/lang/."), "error-text");
        return;
      }
      try {
        const r = await fetch("api/lang", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(trFile()) });
        const j = await r.json().catch(() => ({}));
        if (!r.ok) throw new Error(j.error || r.status);
        I18N.data[tr.code].texts = trFile().texts;
        tr.edits = {};
        trRender();
        trMsg("✓ " + T("Translation saved. Reload the pages to see it everywhere."), "ok-text");
        App.toast(T("Translation saved. Reload the pages to see it everywhere."), "ok");
      } catch (err) { trMsg(T("The translation could not be saved: {error}", { error: esc(err.message) }), "error-text"); }
    });
    window.addEventListener("beforeunload", e => { if (Object.keys(tr.edits).length) { e.preventDefault(); e.returnValue = ""; } });
    trRender();
  }

  App.boot(async () => {
    setupTranslation();
    await renderDatabases();
    wireDatabases();
    if (/^#(databases|translation)$/.test(location.hash)) setTimeout(() => $(location.hash).scrollIntoView({ block: "start" }), 50);
    $("#p_rows").value = Store.param("SHOW_RECORDS", "80");
    await renderInfo();
    renderParams();

    $("#prefs").addEventListener("submit", async e => {
      e.preventDefault();
      const rowsN = Math.max(10, Math.min(1000, parseInt($("#p_rows").value, 10) || 80));
      Store.tx(() => {
        Store.setParam("SHOW_RECORDS", String(rowsN));
      });
      if (await App.commit(T("Preferences saved."))) renderParams();
    });

    await setupBackup();

    $("#btnExport").addEventListener("click", () => exportAs($("#expFormat").value));

    $("#fileImport").addEventListener("change", async e => {
      const file = e.target.files[0];
      e.target.value = "";
      if (!file) return;
      const warn = Store.mode === "server"
        ? T("Replace {db} with the file \"{file}\"?", { db: `${Store.folder}/${Store.name}`, file: file.name }) + "\n\n" +
          T("A backup of the current file is made in {dir}.", { dir: `${Store.folder}/backups/` })
        : T("Replace the current database with the file \"{file}\"?", { file: file.name }) + "\n\n" +
          T("Export first if you want to keep the current one.");
      if (!confirm(warn)) return;
      try {
        await Store.replaceWith(new Uint8Array(await file.arrayBuffer()));
        App.toast(T("Database imported."), "ok");
        setTimeout(() => location.reload(), 800);
      } catch (err) { App.toast(err.message, "error"); }
    });

    $("#pkgImport").addEventListener("change", e => {
      const file = e.target.files[0];
      e.target.value = "";
      if (file) importPackage(file);
    });

    $("#btnForget").addEventListener("click", async () => {
      const st = await Store.browserState();
      const extra = st && st.dirty ? "\n\n" + T("WARNING: there are changes that were never exported and will be lost.") : "";
      if (!confirm(T("Delete the copy of the database stored in this browser?") + extra)) return;
      await Store.forgetBrowserCopy();
      location.reload();
    });
  });
})();
