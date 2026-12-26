/*
 * Library - Settings -> Import Data: what Export Data made (.zip files, or unpacked folders) goes into the open database.
 * All are read first, then there is one question for all; the digital files are copied to the files folder, and only
 * then the books are written, all together: if it is stopped or fails before that, nothing stays.
 */
(() => {
  const { $, esc } = App, D = App.digital;

  const normIsbn = v => String(v || "").replace(/[^0-9Xx]/g, "").toUpperCase();

  // Which books are repeated? Same ISBN; or, when one of them has none, the same title, series and
  // number, if nothing else says that they are different (author, year, volume…). Paper and digital are never the
  // same book. Each book is the match of only one of each export: two equal ones there are two here.
  const SAME = ["pu_author", "pu_sub_title", "pu_year", "pu_volume", "pu_collection", "pu_volume_collection"];

  class Repeats {
    constructor() {
      this.isbn = new Map();
      this.key = new Map();
      for (const b of Store.q(`SELECT pu_id, pu_title, pu_isbn, pu_serie, pu_volume_serie, pu_cover, ${SAME.join(", ")} FROM books`)) this.put(b, b.pu_id);
      this.next();
    }
    put(b, id) {
      const x = Repeats.of(b, id);
      for (const [map, k] of [[this.isbn, x.isbn && x.kind + x.isbn], [this.key, x.key]]) if (k) { if (!map.has(k)) map.set(k, []); map.get(k).push(x); }
    }
    static of(b, id) {
      const v = c => App.norm(String(b[c] ?? "")).replace(/\s+/g, " ").trim(), kind = App.digital.isDigitalOnly(b) ? "d:" : "p:";
      return { id, title: b.pu_title, kind, isbn: normIsbn(b.pu_isbn), key: v("pu_title") && kind + [v("pu_title"), v("pu_serie"), v("pu_volume_serie")].join("|"), rest: SAME.map(v) };
    }
    // the books of one .zip count only for the ones after it
    next() { for (const [b, id] of this.fresh || []) this.put(b, id); this.fresh = []; this.used = new Set(); }
    add(b, id) { this.fresh.push([b, id]); }
    find(b) {
      const x = Repeats.of(b), free = list => (list || []).filter(y => !this.used.has(y.id)), equal = y => x.rest.filter((v, i) => v && v === y.rest[i]).length;
      let found = x.isbn ? free(this.isbn.get(x.kind + x.isbn)) : [];
      if (!found.length) found = free(this.key.get(x.key)).filter(y => !(x.isbn && y.isbn) && x.rest.every((v, i) => !v || !y.rest[i] || v === y.rest[i]));
      const best = found.sort((a, c) => equal(c) - equal(a))[0] || null;
      if (best) this.used.add(best.id);
      return best;
    }
  }

  const DIR = "library.exportDir";
  const say = (title, text) => App.messageBox(title, `<p class="pre">${esc(text)}</p>`);
  const problems = (title, list) => (list.length ? `<p class="warn-text">${esc(title)}</p><ul class="copy-list">${list.slice(0, 200).map(x => `<li>${esc(x)}</li>`).join("")}${list.length > 200 ? "<li>…</li>" : ""}</ul>` : "");

  // true: something was imported
  App.importData = async () => {
    const title = T("Import Data");
    if (Store.mode !== "server") { await say(title, T("Import Data needs the local server (start.command).")); return false; }
    let last = null;
    try { last = localStorage.getItem(DIR); } catch { /* the first time */ }
    const paths = await App.browseFile("data", { title: T("Choose the .zip (one or several) or the folder made with Export Data"), ok: T("Import"), start: last });
    if (!paths) return false;

    const packs = [], bad = [], base = p => p.split(/[\\/]/).pop();
    const close = undo => Promise.all(packs.map(p => D.ask({ action: "import-close", token: p.token, undo }).catch(() => {})));
    await D.work(T("Reading"), paths, base, async path => {
      try { packs.push(await D.ask({ action: "import-open", path })); } catch (e) { bad.push(`${base(path)}: ${e.message}`); }
    });
    if (packs.length + bad.length < paths.length) { await close(); return false; }       // Stop
    if (!packs.length) { await say(title, bad.join("\n")); return false; }

    const mode = await question(packs, bad);
    if (!mode) { await close(); return false; }

    // what to do with each book, and the files that are needed
    const todo = [], files = [], look = new Repeats(), result = { added: 0, updated: 0, skipped: 0, covers: 0, files: 0 };
    for (const p of packs) {
      p.books.forEach((b, i) => {
        const found = look.find(b.data), job = { p, i, b, on: null, copies: [] };
        if (found && mode === "skip") { result.skipped++; return; }
        if (found && mode === "update") job.on = found.id;                               // a number, or the job of a book before it
        else if (!found) look.add(b.data, job);
        todo.push(job);
        const have = typeof job.on === "number" ? new Set(D.ofBook(job.on).map(f => f.file_hash)) : new Set();
        for (const f of b.files) if (!f.hash || !have.has(f.hash)) files.push({ job, f });
      });
      look.next();
    }

    const failed = [], changed = [];
    try {
      if (files.length) {
        const { pattern } = await D.ask({ action: "import-folder" });
        let tried = 0;
        await D.work(T("Copying the digital files"), files, x => x.job.b.data.pu_title, async ({ job, f }) => {
          tried++;
          try {
            const r = await D.ask({ action: "import-file", token: job.p.token, n: f.n, place: D.placeOf(job.b.data, pattern) });
            job.copies.push({ ...f, ...r });
            if (r.changed) changed.push(`${job.b.data.pu_title}: ${f.name}`);
          } catch (e) { failed.push(`${job.b.data.pu_title}: ${e.message}`); }
        });
        if (tried < files.length) {
          await close(true);
          App.toast(T("Stopped: nothing was imported."));
          return false;
        }
        if (failed.length && !(await App.confirmBox(T("Some files could not be copied"), problems(T("{n} of {all} file(s) are missing:", { n: failed.length, all: files.length }), failed)
          + `<p>${esc(T("Import the rest anyway? These books enter without their file."))}</p>`, { ok: T("Import the rest") }))) {
          await close(true);
          return false;
        }
      }
      write(packs, todo, result);
    } catch (e) {
      await close(true);
      await say(T("Nothing was imported"), e.message);
      return false;
    }
    if (!(await App.commit(undefined, { backup: true }))) {
      await close(true);
      await say(T("Nothing was imported"), T("The database could not be saved"));
      location.reload();                                   // forget the books that are only in this page
      return false;
    }
    for (const p of packs) {
      const where = Object.fromEntries(todo.filter(j => j.p === p && j.b.cover).map(j => [j.i, j.id]));
      try { result.covers += (await D.ask({ action: "import-covers", token: p.token, where })).placed; } catch (e) { failed.push(`${T("Covers")}: ${e.message}`); }
    }
    await close();

    const lost = packs.flatMap(p => p.missing);
    if (await App.confirmBox(T("Import finished"), `<dl class="info">${[["Added", result.added], ["Updated", result.updated], ["Skipped", result.skipped], ["Covers", result.covers], ["Digital files", result.files]]
      .map(([k, v]) => `<dt>${esc(T(k))}</dt><dd>${v}</dd>`).join("")}</dl>`
      + problems(T("{n} file(s) of the list are not there:", { n: lost.length }), lost) + problems(T("{n} problem(s):", { n: failed.length }), failed)
      + problems(T("{n} file(s) are not as they were exported; look if they open:", { n: changed.length }), changed), { ok: T("Open the collection"), cancel: T("Close") })) location.href = "index.html";
    return true;
  };

  // one question for everything: "skip", "update" or "add"; null = cancelled
  function question(packs, bad) {
    const same = [], look = new Repeats(), many = packs.length > 1;
    for (const p of packs) {
      for (const b of p.books) {
        const x = look.find(b.data);
        if (x) same.push([b.data, x, p.name]); else look.add(b.data, p.name);
      }
      look.next();
    }
    const sum = f => packs.reduce((n, p) => n + f(p), 0), covers = p => p.books.filter(b => b.cover).length, files = p => p.books.reduce((n, b) => n + b.files.length, 0);
    const line = p => [T("{n} book(s)", { n: `<b>${p.books.length}</b>` }), T("{n} cover(s)", { n: `<b>${covers(p)}</b>` }), T("{n} digital file(s) ({size})", { n: `<b>${files(p)}</b>`, size: esc(D.size(p.size)) })].join(" · ")
      + (p.source ? "<br>" + T("from {db}", { db: `<b>${esc(p.source)}</b>` }) : "") + (p.exported ? ", " + T("exported {date}", { date: esc(App.fmtDate(p.exported)) }) : "");
    $("#impTitle").textContent = T("Import {n} book(s) to {db}?", { n: sum(p => p.books.length), db: Store.alias || Store.name });
    $("#impInfo").innerHTML = many ? "" : line(packs[0]);
    $("#impList").hidden = !many;
    $("#impList").innerHTML = many ? packs.map(p => `<li>${esc(p.name)}<br><span class="muted">${line(p)}</span></li>`).join("") : "";
    const lost = sum(p => p.missing.length);
    const warnings = [bad.length ? T("{n} file(s) can't be read and are left out:", { n: bad.length }) + "\n" + bad.join("\n") : "", lost ? T("{n} digital file(s) of the list are not there; their books enter without them.", { n: lost }) : ""].filter(Boolean);
    $("#impBad").hidden = !warnings.length;
    $("#impBad").textContent = warnings.join("\n");
    $("#impDups").hidden = !same.length;
    $("#impDupText").textContent = many ? T("{n} of them are already in this library or in another of these files (same ISBN, or same title, series and number):", { n: same.length })
      : T("{n} of them are already in this library (same ISBN, or same title, series and number):", { n: same.length });
    const number = b => [b.pu_serie, b.pu_volume_serie].filter(Boolean).join(" ");
    $("#impSame").open = false;
    $("#impSame ul").innerHTML = same.slice(0, 300).map(([b, x, file]) => `<li>${esc(b.pu_title)}${number(b) ? ` <span class="muted">(${esc(number(b))})</span>` : ""} = ${
      typeof x.id === "number" ? `#${x.id} ${esc(x.title)}` : esc(x.id)}${many ? `<br><span class="muted">${esc(file)}</span>` : ""}</li>`).join("") + (same.length > 300 ? "<li>…</li>" : "");
    $("input[name=impMode][value=skip]").checked = true;
    const dlg = $("#impDlg");
    return new Promise(res => {
      $("#impCancel").onclick = () => dlg.close();
      $("#impForm").onsubmit = e => { e.preventDefault(); res($("input[name=impMode]:checked").value); dlg.close(); };
      dlg.onclose = () => res(null);                       // Cancel or Esc; after Import it changes nothing
      dlg.showModal();
    });
  }

  // the lists, books, tags and files, in one transaction
  function write(packs, todo, result) {
    const columns = table => Store.q(`SELECT name FROM pragma_table_info('${table}')`).map(r => r.name);
    const insert = (table, row, cols, how = "INSERT") => {
      const use = cols.filter(c => c in row);
      Store.run(`${how} INTO ${table} (${use.join(", ")}) VALUES (${use.map(() => "?").join(", ")})`, use.map(c => row[c]));
    };
    const stamp = App.nowStamp();
    Store.tx(() => {
      // first the lists: a shelf that is not here yet comes with its size, a type with its order
      for (const table of ["locals", "types", "status", "languages", "conditions", "covers", "classifications", "sizes"]) {
        const cols = columns(table).filter(c => !c.endsWith("_id"));
        for (const p of packs) for (const row of p.lists[table] || []) if (cols.some(c => c in row)) insert(table, row, cols, "INSERT OR IGNORE");
      }
      const cols = columns("books").filter(c => c !== "pu_id" && c !== "pu_file_size");
      if (todo.some(j => j.copies.length)) D.create();
      const numbers = Store.q("SELECT 1 FROM books LIMIT 1").length ? null : new Set();       // a clean database: the books keep their numbers
      for (const j of todo) {
        const b = j.b.data;
        if (j.on) {
          j.id = typeof j.on === "number" ? j.on : j.on.id;
          const use = cols.filter(c => c in b);
          Store.run(`UPDATE books SET ${use.map(c => c + "=?").join(", ")} WHERE pu_id=?`, [...use.map(c => b[c]), j.id]);
          result.updated++;
        } else {
          const keep = numbers && j.b.number && !numbers.has(j.b.number);
          insert("books", keep ? { ...b, pu_id: j.b.number } : b, keep ? ["pu_id", ...cols] : cols);
          j.id = Store.q("SELECT last_insert_rowid() AS id")[0].id;
          if (numbers) numbers.add(j.id);
          result.added++;
        }
        Store.run("DELETE FROM tags_reference WHERE tags_ref_book=?", [j.id]);
        for (const t of App.splitTags(b.pu_tags)) Store.run("INSERT INTO tags_reference (tags_ref_book, tags_ref_key) VALUES (?, ?)", [j.id, t]);
        for (const f of j.copies) {
          Store.run("INSERT INTO files (file_book, file_approved, file_source, file_name, file_ext, file_size, file_hash, file_stored, file_added, file_approved_at) VALUES (?, 1, '', ?, ?, ?, ?, ?, ?, ?)",
            [j.id, f.name, f.ext, f.size, f.hash, f.stored, stamp, stamp]);
          result.files++;
        }
        if (j.copies.length) D.updateSize(j.id);
      }
    });
  }
})();
