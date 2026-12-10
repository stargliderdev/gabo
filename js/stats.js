/*
 * Library - collection statistics.
 */
(() => {
  const { $, esc, label } = App;

  function link(col, value) {
    const p = new URLSearchParams();
    p.set(col, value ?? "");
    return "index.html?" + p.toString();
  }

  function groupCard(title, col, limit = 0, filterable = true) {
    const rows = Store.q(
      `SELECT COALESCE(${col}, '') AS v, count(*) AS n FROM books GROUP BY 1 ORDER BY n DESC, v` +
      (limit ? ` LIMIT ${limit}` : ""));
    return barCard(title, rows, r => filterable ? link(col, r.v) : null);
  }

  function barCard(title, rows, href) {
    const max = Math.max(1, ...rows.map(r => r.n));
    return `<section class="card"><h3>${esc(T(title))}</h3><ol class="bars">${rows.map(r => {
      const name = r.v === "" ? T("(empty)") : r.v;
      const h = href(r);
      const inner = `<span class="bar" style="width:${(r.n / max * 100).toFixed(1)}%"></span>
        <span class="bar-label">${esc(name)}</span><span class="bar-n">${r.n}</span>`;
      return `<li>${h ? `<a href="${esc(h)}">${inner}</a>` : `<span>${inner}</span>`}</li>`;
    }).join("")}</ol></section>`;
  }

  function table(sel, rows, cols) {
    $(sel + " thead").innerHTML = "<tr>" + cols.map(c => `<th>${esc(label(c))}</th>`).join("") + "</tr>";
    $(sel + " tbody").innerHTML = rows.length
      ? rows.map(r => `<tr data-id="${r.pu_id}">` + cols.map(c =>
          `<td class="col-${c}">${esc(c === "pu_modified" ? App.fmtDate(r[c]) : r[c])}</td>`).join("") + "</tr>").join("")
      : `<tr><td colspan="${cols.length}" class="muted">${T("None.")}</td></tr>`;
  }

  App.boot(async () => {
    const one = sql => Store.q(sql)[0].n;
    const total = one("SELECT count(*) n FROM books");
    const inCol = one("SELECT count(*) n FROM books WHERE pu_status='Na Colecção'");
    const loaned = one("SELECT count(*) n FROM books WHERE pu_status='Emprestado'");
    const authors = one("SELECT count(DISTINCT pu_author) n FROM books WHERE COALESCE(pu_author,'')<>''");
    const publishers = one("SELECT count(DISTINCT pu_publisher) n FROM books WHERE COALESCE(pu_publisher,'')<>''");
    const noLocal = one("SELECT count(*) n FROM books WHERE COALESCE(pu_local,'')=''");

    $("#kpis").innerHTML = [
      ["Books", total, "index.html"],
      ["In collection", inCol, link("pu_status", "Na Colecção")],
      ["On loan", loaned, link("pu_status", "Emprestado")],
      ["Authors", authors, "tables.html?t=pu_author"],
      ["Publishers", publishers, "tables.html?t=pu_publisher"],
      ["No location", noLocal, link("pu_local", "")]
    ].map(([l, n, h]) => `<a class="kpi" href="${esc(h)}"><span class="n">${n.toLocaleString(window.APP_CONFIG.locale)}</span><span>${T(l)}</span></a>`).join("");

    const decades = Store.q(`
      SELECT CASE WHEN substr(trim(pu_year),1,4) GLOB '[12][0-9][0-9][0-9]'
                  THEN (CAST(substr(trim(pu_year),1,4) AS INTEGER) / 10 * 10) || 's'
                  ELSE '' END AS v,
             count(*) AS n
      FROM books GROUP BY 1 ORDER BY v DESC`);

    $("#cards").innerHTML = [
      groupCard("By type", "pu_type"),
      groupCard("By status", "pu_status"),
      groupCard("By language", "pu_language"),
      groupCard("By binding", "pu_cover"),
      groupCard("Locations (top 15)", "pu_local", 15),
      groupCard("Authors (top 15)", "pu_author", 15),
      groupCard("Publishers (top 15)", "pu_publisher", 15),
      groupCard("Collections (top 15)", "pu_collection", 15),
      barCard("By decade of publication", decades, () => null)
    ].join("");

    table("#loaned", Store.q(`SELECT pu_id, pu_title, pu_author, pu_local, pu_obs FROM books
      WHERE pu_status='Emprestado' ORDER BY pu_title COLLATE NOCASE`), ["pu_id", "pu_title", "pu_author", "pu_local", "pu_obs"]);
    table("#recent", Store.q(`SELECT pu_id, pu_title, pu_author, pu_modified FROM books
      WHERE pu_modified IS NOT NULL ORDER BY pu_modified DESC LIMIT 15`), ["pu_id", "pu_title", "pu_author", "pu_modified"]);

    document.addEventListener("click", e => {
      const tr = e.target.closest("tr[data-id]");
      if (tr) location.href = "index.html?id=" + tr.dataset.id;
    });
  });
})();
