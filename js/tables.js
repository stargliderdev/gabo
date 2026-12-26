/*
 * Library - managing the lists (authors, types, statuses, ... and tags).
 */
(() => {
  const { $, $$, esc, norm, cmp, splitTags } = App;
  const F = window.APP_FIELDS;
  const TAGS = "tags";
  // the lists with a second total: the books with a digital file (as the filter "Digital" of the collection)
  const WITH_DIGITAL = ["pu_author", "pu_classification", "pu_collection", "pu_language", "pu_serie", "pu_type"];

  const lists = [
    ...Object.entries(F.lookups).map(([col, L]) => ({ key: col, col, ...L, label: T(L.label) })),
    { key: TAGS, label: T("Tags"), table: "tags", id: "ta_id", name: "ta_name" }
  ].sort((a, b) => cmp(a.label, b.label));

  let cur = null;
  let items = [];
  let sortBy = { k: "v", dir: 1 };

  /* ---------- data ---------- */

  function tagUsage() {
    const m = new Map();
    for (const r of Store.q("SELECT pu_tags FROM books WHERE COALESCE(pu_tags,'')<>''"))
      for (const t of new Set(splitTags(r.pu_tags))) m.set(t, (m.get(t) || 0) + 1);
    return m;
  }

  function load() {
    const L = cur;
    let usage;
    if (L.key === TAGS) usage = tagUsage();
    else usage = new Map(Store.q(`SELECT ${L.col} AS v, count(*) AS n FROM books GROUP BY 1`).map(r => [r.v, r.n]));
    const digital = new Map();
    if (WITH_DIGITAL.includes(L.key) && Store.q("SELECT 1 FROM sqlite_master WHERE type='table' AND name='files'").length)
      for (const r of Store.q(`SELECT ${L.col} AS v, count(*) AS n FROM books WHERE pu_id IN (SELECT file_book FROM files WHERE file_approved=1) GROUP BY 1`)) digital.set(r.v, r.n);
    items = Store.q(`SELECT ${L.id} AS id, ${L.name} AS v FROM ${L.table}`)
      .filter(r => r.v !== "" && r.v != null)
      .map(r => ({ ...r, n: usage.get(r.v) || 0 }));
    // values used in books but missing from the table
    const known = new Set(items.map(i => i.v));
    for (const [v, n] of usage) if (v && !known.has(v)) items.push({ id: null, v, n, missing: true });
    for (const i of items) i.d = digital.get(i.v) || 0;
  }

  function render() {
    const q = norm($("#lq").value);
    const shown = items.filter(i => !q || norm(i.v).includes(q));
    const two = WITH_DIGITAL.includes(cur.key), k = sortBy.k === "d" && !two ? "v" : sortBy.k;
    shown.sort((a, b) => (k !== "v" ? a[k] - b[k] || cmp(a.v, b.v) : cmp(a.v, b.v)) * sortBy.dir);
    $("#listTitle").textContent = cur.label;
    $("#lcount").textContent = T("{n} values · {u} unused", { n: shown.length, u: items.filter(i => !i.n).length });
    $$("#ltable th[data-s]").forEach(th => {
      if (th.dataset.s === "d") th.hidden = !two;
      th.textContent = { v: T("Value"), n: T("Books"), d: T("Digital") }[th.dataset.s] + (k === th.dataset.s ? (sortBy.dir > 0 ? " ▲" : " ▼") : "");
    });
    $("#ltable tbody").innerHTML = shown.map(i => `
      <tr data-v="${esc(i.v)}">
        <td>${i.n ? `<a class="val-link" href="${esc(booksLink(i.v))}" title="${T("Show the books with this value")}">${esc(i.v)}</a>` : esc(i.v)}${i.missing ? ' <span class="badge warn" title="${T("Used in books but not in the list")}">${T("not in list")}</span>' : ""}</td>
        <td class="num">${i.n ? `<a href="${esc(booksLink(i.v))}">${i.n}</a>` : '<span class="muted">0</span>'}</td>
        ${two ? `<td class="num">${i.d ? `<a href="${esc(booksLink(i.v))}&amp;kind=digital" title="${T("Show the digital books with this value")}">${i.d}</a>` : '<span class="muted">0</span>'}</td>` : ""}
        <td class="actions">
          <button class="btn small" data-act="rename">${T("Rename")}</button>
          <button class="btn small danger" data-act="delete" ${i.n && cur.key !== TAGS ? `disabled title="${T("In use")}"` : ""}>${T("Delete")}</button>
        </td>
      </tr>`).join("") || `<tr><td colspan="${two ? 4 : 3}" class="muted">${T("No values.")}</td></tr>`;
    $$("#lists a").forEach(a => a.classList.toggle("active", a.dataset.key === cur.key));
  }

  function booksLink(v) {
    const p = new URLSearchParams();
    if (cur.key === TAGS) p.set("tag", v); else p.set(cur.col, v);
    return "index.html?" + p.toString();
  }

  function select(key) {
    cur = lists.find(l => l.key === key) || lists[0];
    history.replaceState(null, "", "?t=" + encodeURIComponent(cur.key));
    $("#lq").value = "";
    load();
    render();
  }

  /* ---------- actions ---------- */

  function rebuildTagRefs(bookId, tags) {
    Store.run("DELETE FROM tags_reference WHERE tags_ref_book=?", [bookId]);
    for (const t of tags) Store.run("INSERT INTO tags_reference (tags_ref_book, tags_ref_key) VALUES (?, ?)", [bookId, t]);
  }

  function retagBooks(oldV, newV) {
    const books = Store.q("SELECT pu_id, pu_tags FROM books WHERE '|' || pu_tags || '|' LIKE ?", ["%|" + oldV + "|%"]);
    let changed = 0;
    for (const b of books) {
      const tags = splitTags(b.pu_tags);
      if (!tags.includes(oldV)) continue;
      const next = [];
      for (const t of tags) {
        const nt = t === oldV ? newV : t;
        if (nt && !next.includes(nt)) next.push(nt);
      }
      Store.run("UPDATE books SET pu_tags=? WHERE pu_id=?", [next.join("|"), b.pu_id]);
      rebuildTagRefs(b.pu_id, next);
      changed++;
    }
    return changed;
  }

  async function rename(oldV) {
    const newV = await App.askText(T("New name for \"{v}\":", { v: oldV }), oldV, T("Rename"));
    if (!newV || newV === oldV) return;
    const L = cur;
    const exists = items.some(i => i.v === newV && !i.missing);
    if (exists && !(await App.confirmBox(T("Merge the two?"), `<p>${esc(T("\"{new}\" already exists. Merge \"{old}\" into \"{new}\"?", { new: newV, old: oldV }))}</p>`, { ok: T("Merge") }))) return;
    let n = 0;
    try {
      Store.tx(() => {
        // list first, then the books (the books triggers insert the new name if missing)
        if (exists) Store.run(`DELETE FROM ${L.table} WHERE ${L.name}=?`, [oldV]);
        else {
          Store.run(`UPDATE ${L.table} SET ${L.name}=? WHERE ${L.name}=?`, [newV, oldV]);
          Store.run(`INSERT OR IGNORE INTO ${L.table} (${L.name}) VALUES (?)`, [newV]);
        }
        if (L.key === TAGS) n = retagBooks(oldV, newV);
        else {
          Store.run(`UPDATE books SET ${L.col}=? WHERE ${L.col}=?`, [newV, oldV]);
          n = Store.q("SELECT changes() AS n")[0].n;
          // pu_local values are also used in pu_local_new
          if (L.col === "pu_local") Store.run("UPDATE books SET pu_local_new=? WHERE pu_local_new=?", [newV, oldV]);
        }
      });
    } catch (e) { App.toast(T("Error: {error}", { error: e.message }), "error"); return; }
    if (await App.commit(exists ? T("Merged: {n} book(s) updated.", { n }) : T("Renamed: {n} book(s) updated.", { n }))) { load(); render(); }
  }

  async function remove(v) {
    const item = items.find(i => i.v === v);
    const L = cur;
    if (item.n && L.key !== TAGS) return;
    const msg = item.n
      ? T("Remove the tag \"{v}\" from {n} book(s) and delete it?", { v, n: item.n })
      : T("Delete \"{v}\" from {list}?", { v, list: L.label });
    if (!(await App.confirmBox(`${T("Delete")}: ${v}`, `<p>${esc(msg)}</p>`, { ok: T("Delete"), danger: true }))) return;
    try {
      Store.tx(() => {
        if (L.key === TAGS && item.n) retagBooks(v, "");
        Store.run(`DELETE FROM ${L.table} WHERE ${L.name}=?`, [v]);
      });
    } catch (e) { App.toast(T("Error: {error}", { error: e.message }), "error"); return; }
    if (await App.commit(T("Deleted."))) { load(); render(); }
  }

  async function add() {
    const v = await App.askText(T("New value in {list}:", { list: cur.label }), "", T("Add"));
    if (!v) return;
    if (items.some(i => i.v === v)) { App.toast(T("That value already exists.")); return; }
    try { Store.run(`INSERT INTO ${cur.table} (${cur.name}) VALUES (?)`, [v]); }
    catch (e) { App.toast(T("Error: {error}", { error: e.message }), "error"); return; }
    if (await App.commit(T("Added."))) { load(); render(); }
  }

  async function removeUnused() {
    const unused = items.filter(i => !i.n && !i.missing);
    if (!unused.length) { App.toast(T("There are no unused values.")); return; }
    if (!(await App.confirmBox(T("Delete {n} unused value(s) from {list}?", { n: unused.length, list: cur.label }),
      `<ul class="copy-list">${unused.slice(0, 300).map(i => `<li>${esc(i.v)}</li>`).join("")}${unused.length > 300 ? `<li class="muted">… +${unused.length - 300}</li>` : ""}</ul>`,
      { ok: T("Delete"), danger: true }))) return;
    try {
      Store.tx(() => { for (const i of unused) Store.run(`DELETE FROM ${cur.table} WHERE ${cur.id}=?`, [i.id]); });
    } catch (e) { App.toast(T("Error: {error}", { error: e.message }), "error"); return; }
    if (await App.commit(T("{n} value(s) deleted.", { n: unused.length }))) { load(); render(); }
  }

  App.boot(async () => {
    $("#lists").innerHTML = lists.map(l => `<a href="#" data-key="${l.key}">${esc(l.label)}</a>`).join("");
    $("#lists").addEventListener("click", e => {
      const a = e.target.closest("a[data-key]");
      if (!a) return;
      e.preventDefault();
      select(a.dataset.key);
    });
    $("#lq").addEventListener("input", render);
    $("#ltable thead").addEventListener("click", e => {
      const th = e.target.closest("th[data-s]");
      if (!th) return;
      sortBy = sortBy.k === th.dataset.s ? { k: sortBy.k, dir: -sortBy.dir } : { k: th.dataset.s, dir: th.dataset.s === "v" ? 1 : -1 };
      render();
    });
    $("#ltable tbody").addEventListener("click", e => {
      const b = e.target.closest("button[data-act]");
      if (!b) return;
      const v = b.closest("tr").dataset.v;
      if (b.dataset.act === "rename") rename(v);
      else remove(v);
    });
    $("#btnAdd").addEventListener("click", add);
    $("#btnUnused").addEventListener("click", removeUnused);
    select(new URLSearchParams(location.search).get("t") || "pu_author");
  });
})();
