/*
 * Library - storage map: books per location (pu_local), one horizontal bar each.
 * Locations are sorted naturally (1A, 1B, 2A … 10A) and, optionally, grouped by the number
 * they start with (the bookcase): 5A, 5B, 5C -> bookcase 5.
 */
(() => {
  const { $, esc, cmp, norm } = App;
  const KEY = "library.mapGroup";
  let rows = [];

  // thickness in mm: the last figure of the dimensions ("210x148x8" -> 8); needs at least 2 figures
  function thickness(dim) {
    const nums = String(dim || "").match(/\d+(?:[.,]\d+)?/g);
    if (!nums || nums.length < 2) return null;
    const v = parseFloat(nums[nums.length - 1].replace(",", "."));
    return v > 0 ? v : null;
  }

  const mm = v => Math.round(v).toLocaleString(window.APP_CONFIG.locale || undefined) + " mm";

  function load() {
    const by = new Map();
    for (const b of Store.q(`SELECT TRIM(COALESCE(pu_local, '')) AS loc, pu_dimensions AS dim FROM books`)) {
      if (!by.has(b.loc)) by.set(b.loc, { loc: b.loc, n: 0, mm: 0, nodim: 0 });
      const r = by.get(b.loc), t = thickness(b.dim);
      r.n++;
      if (t) r.mm += t; else r.nodim++;
    }
    rows = [...by.values()];
    // natural order: 2A before 10A; empty location last
    rows.sort((a, b) => (a.loc === "") - (b.loc === "") || cmp(a.loc, b.loc));
  }

  // group: the number a location starts with (bookcase), else the letters before its first digit
  function groupOf(loc) {
    if (!loc) return "";
    const m = loc.match(/^\d+/);
    if (m) return String(parseInt(m[0], 10));
    const p = loc.match(/^[^\d]+/);
    return p ? p[0].replace(/[-.\s]+$/, "") : loc;
  }

  function bar(r, max) {
    const pct = Math.min(100, Math.max(2, val(r) / max * 100));
    const name = r.loc || T("(empty)");
    const href = "index.html?" + new URLSearchParams({ pu_local: r.loc }).toString();
    const label = `<span class="map-label"><b>${esc(name)}</b> · ${r.n} · ${mm(r.mm)}</span>`;
    const inside = pct >= 22;   // short bars: the label goes just after the bar
    return `<a class="map-row" href="${esc(href)}" title="${esc(T("Show the books in {loc}", { loc: name }) + noDim(r))}">
      <span class="map-bar" style="width:${pct.toFixed(2)}%">${inside ? label : ""}</span>${inside ? "" : label.replace("map-label", "map-label out")}
    </a>`;
  }

  function render() {
    const q = norm($("#mapFilter").value.trim());
    const shown = rows.filter(r => !q || norm(r.loc).includes(q));
    // scale on the real locations: books without a location (often many) would dwarf the shelves
    const real = rows.filter(r => r.loc !== "");
    const max = Math.max(1, ...(real.length ? real : rows).map(val));
    const total = shown.reduce((s, r) => s + r.n, 0);
    const totalMm = shown.filter(r => r.loc !== "").reduce((s, r) => s + r.mm, 0);
    $("#mapInfo").textContent = T("{n} locations · {b} books", { n: shown.length, b: total }) + " · " + T("{mm} on the shelves", { mm: mm(totalMm) });
    if (!shown.length) { $("#map").innerHTML = `<p class="muted">${T("No locations.")}</p>`; return; }
    if (!$("#mapGroup").checked) {
      $("#map").innerHTML = `<div class="map-group">${shown.map(r => bar(r, max)).join("")}</div>`;
      return;
    }
    const groups = new Map();
    for (const r of shown) {
      const g = groupOf(r.loc);
      if (!groups.has(g)) groups.set(g, []);
      groups.get(g).push(r);
    }
    // one bar per bookcase, its shelves side by side, each shelf in its own colour
    const realGroups = [...groups].filter(([g]) => g !== "");
    const gmax = Math.max(1, ...(realGroups.length ? realGroups : [...groups]).map(([, l]) => l.reduce((s, r) => s + val(r), 0)));
    $("#map").innerHTML = [...groups].map(([g, list]) => {
      const sum = list.reduce((s, r) => s + r.n, 0);
      const sumMm = list.reduce((s, r) => s + r.mm, 0);
      const title = g === "" ? T("(empty)") : /^\d+$/.test(g) ? T("Bookcase {n}", { n: g }) : g;
      return `<section class="map-group">
        <h3>${esc(title)} <span class="muted">${T("{n} location(s) · {b} books", { n: list.length, b: sum })} · ${mm(sumMm)}</span></h3>
        ${bookcase(list, sumMm, sum, gmax)}</section>`;
    }).join("");
    fitLabels();
  }

  // bar length: number of books, or thickness in mm
  const byMm = () => $("#mapMeasure").value === "mm";
  const val = r => byMm() ? r.mm : r.n;
  const noDim = r => r.nodim ? "\n" + T("{n} book(s) without dimensions (not in the mm total)", { n: r.nodim }) : "";

  // shelf colour: by position in the bookcase (1st shelf always the same colour), 8 colours
  const shelfClass = i => "shelf-" + (i % 8 + 1);

  function bookcase(list, sumMm, sum, max) {
    const pct = Math.min(100, Math.max(2, (byMm() ? sumMm : sum) / max * 100));
    const segs = list.map((r, i) => {
      const name = r.loc || T("(empty)");
      const href = "index.html?" + new URLSearchParams({ pu_local: r.loc }).toString();
      return `<a class="seg ${shelfClass(i)}" style="flex:${Math.max(val(r), 0.001)} 1 0" href="${esc(href)}"
        title="${esc(name + " · " + r.n + " · " + mm(r.mm) + " — " + T("Show the books in {loc}", { loc: name }) + noDim(r))}"><span>${esc(name)} · ${byMm() ? mm(r.mm) : r.n}</span></a>`;
    }).join("");
    const legend = list.map((r, i) => {
      const href = "index.html?" + new URLSearchParams({ pu_local: r.loc }).toString();
      return `<a class="key" href="${esc(href)}" title="${esc(noDim(r).trim())}"><i class="${shelfClass(i)}"></i>${esc(r.loc || T("(empty)"))} <b>${r.n}</b> · ${mm(r.mm)}${r.nodim ? `<sup>*</sup>` : ""}</a>`;
    }).join("");
    return `<div class="case-row"><div class="case-bar" style="width:calc((100% - 96px) * ${(pct / 100).toFixed(4)})">${segs}</div><span class="case-total">${byMm() ? mm(sumMm) : sum}</span></div>
      <div class="case-legend">${legend}</div>`;
  }

  // hide a shelf's label when it does not fit inside its segment (the legend still names it)
  function fitLabels() {
    document.querySelectorAll("#map .seg span").forEach(s => { s.style.visibility = s.scrollWidth > s.parentNode.clientWidth - 4 ? "hidden" : ""; });
  }

  App.boot(async () => {
    load();
    try { $("#mapGroup").checked = localStorage.getItem(KEY) !== "0"; } catch { /* default on */ }
    $("#mapGroup").addEventListener("change", () => {
      try { localStorage.setItem(KEY, $("#mapGroup").checked ? "1" : "0"); } catch { /* ignore */ }
      render();
    });
    $("#mapFilter").addEventListener("input", render);
    try { $("#mapMeasure").value = localStorage.getItem(KEY + "Measure") || "n"; } catch { /* default */ }
    $("#mapMeasure").addEventListener("change", () => {
      try { localStorage.setItem(KEY + "Measure", $("#mapMeasure").value); } catch { /* ignore */ }
      render();
    });
    window.addEventListener("resize", fitLabels);
    render();
  });
})();
