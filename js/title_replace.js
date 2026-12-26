/*
 * Library - find and replace in the titles of several books, with every new title shown before it is written
 * (each one can also be corrected by hand). It can also take the number out of the title and put it in the
 * number in the series. Only the database changes, never the files.
 */
(() => {
  const { esc } = App;
  const MAX = 100, ROWS = 400;             // longest title (as in the book form); titles drawn at once

  // "Mundo de Aventuras - S1 PT0008": the last number is 8, the first is 1. null: there is none
  function numberIn(title, which) {
    const all = [...String(title || "").matchAll(/\d+/g)].filter(m => Number(m[0]) > 0 && m[0].length < 10);
    const m = which === "first" ? all[0] : all[all.length - 1];
    return m ? { n: Number(m[0]), at: m.index, end: m.index + m[0].length } : null;
  }

  // the title without that number, and without what only belongs to it: "PT" in PT0008, "n.º" in n.º 12, "(12)"
  function withoutNumber(title, m) {
    const before = title.slice(0, m.at).replace(/(?:(?<![\p{L}\p{N}])(?:n\.?\s?[º°o]\.?|nr\.?|no\.?|num\.?|número|vol\.?|volume)\s*|(?<![\p{L}\p{N}])\p{L}{1,3}|#)$/iu, "");
    return (before + title.slice(m.end)).replace(/[([]\s*[)\]]/g, "").replace(/\s+/g, " ")
      .replace(/(\s[-–])(\s[-–])+(?=\s)/g, "$1").replace(/^[\s\-–,:]+|[\s\-–,:]+$/g, "");
  }

  // some = [{id, title, number}], the selected ones; all = every one in the list on the page, offered too.
  // every = the selected ones with those that the list doesn't show, or null
  // -> Map of id -> {title, number} (only what changes), or null when cancelled
  App.askTitles = (some, all = some, every = null) => new Promise(res => {
    const both = some.length > 0 && all.length > some.length;
    let list = some.length ? some : all;
    const d = document.createElement("dialog");
    d.className = "small-dlg titles-dlg";
    d.innerHTML = `<form method="dialog" autocomplete="off" novalidate><h3>${esc(T("Replace in the titles"))}</h3>
      ${both || every ? `<div class="radio-row titles-scope">
        <label class="check"><input type="radio" name="tScope" value="some" checked> ${esc(T(every ? "Only the {n} selected in this list" : "Only the {n} selected", { n: some.length }))}</label>
        ${every ? `<label class="check"><input type="radio" name="tScope" value="every"> ${esc(T("All {n} selected, also the {m} that are not in this list", { n: every.length, m: every.length - some.length }))}</label>` : ""}
        ${both ? `<label class="check"><input type="radio" name="tScope" value="all"> ${esc(T("All {n} in the list", { n: all.length }))}</label>` : ""}</div>` : ""}
      <div class="titles-bar">
        <div class="field"><label for="tFind">${esc(T("Find"))}</label><input id="tFind" spellcheck="false"></div>
        <div class="field"><label for="tWith">${esc(T("Replace with (empty = remove)"))}</label><input id="tWith" spellcheck="false"></div>
        <label class="check"><input type="checkbox" id="tCase"> ${esc(T("Match capitals"))}</label>
        <label class="check" title="${esc(T("\\d+ = a number, ^ = the start, $ = the end; (…) is $1 in the new text"))}"><input type="checkbox" id="tRegex"> ${esc(T("Regular expression"))}</label>
        <div class="titles-num">
          <label class="check"><input type="checkbox" id="tNum"> ${esc(T("Put the number of the title in \"No. in series\""))}</label>
          <select id="tWhich" aria-label="${esc(T("Which number"))}"><option value="last">${esc(T("the last number"))}</option><option value="first">${esc(T("the first number"))}</option></select>
          <label class="check"><input type="checkbox" id="tCut"> ${esc(T("and take it out of the title"))}</label>
        </div>
      </div>
      <p class="small muted" id="tNote"></p>
      <ul class="copy-list titles-list" id="tList"></ul>
      <p class="muted small">${esc(T("Only the titles in the database change; the files keep their names."))}</p>
      <div class="dlg-foot"><span class="spacer"></span><button type="button" class="btn small" id="tCancel">${esc(T("Cancel"))}</button>
        <button type="submit" class="btn primary small" id="tOk"></button></div></form>`;
    document.body.appendChild(d);
    const $ = s => d.querySelector(s), byHand = new Map(), numByHand = new Map();
    let now = new Map(), nums = new Map(), done = false;

    function compute() {
      const find = $("#tFind").value, put = $("#tWith").value;
      let change = t => t, error = "";
      if (find) {
        try {
          const re = new RegExp($("#tRegex").checked ? find : find.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"), $("#tCase").checked ? "gu" : "giu");
          change = t => t.replace(re, $("#tRegex").checked ? put : () => put).replace(/\s+/g, " ").trim();
        } catch { error = T("The regular expression is not valid."); }
      }
      const on = $("#tNum").checked, found = new Map(list.map(x => [x.id, on ? numberIn(x.title, $("#tWhich").value) : null]));
      $("#tWhich").disabled = $("#tCut").disabled = !on;
      nums = new Map(on ? list.map(x => [x.id, numByHand.has(x.id) ? numByHand.get(x.id) : (found.get(x.id) || {}).n ?? ""]) : []);
      const base = x => (on && $("#tCut").checked && found.get(x.id) ? withoutNumber(x.title, found.get(x.id)) : x.title || "");
      now = new Map(list.map(x => [x.id, byHand.has(x.id) ? byHand.get(x.id) : change(base(x))]));
      return error;
    }

    // what is new for one book; an empty title or number leaves it as it is
    function changeOf(x) {
      const t = now.get(x.id).trim().slice(0, MAX), n = parseInt(nums.get(x.id), 10), c = {};
      if (t && t !== x.title) c.title = t;
      if (n > 0 && n !== Number(x.number)) c.number = n;
      return c;
    }
    const changed = x => Object.keys(changeOf(x)).length > 0;
    const changes = () => new Map(list.filter(changed).map(x => [x.id, changeOf(x)]));

    // says what will happen, also why nothing would: numbers that are already there, titles without one…
    function count(error) {
      const on = $("#tNum").checked, n = changes().size, number = x => parseInt(nums.get(x.id), 10) || 0;
      const empty = list.filter(x => !now.get(x.id).trim() && x.title).length;
      const none = on ? list.filter(x => !(number(x) > 0)).length : 0;
      const same = on ? list.filter(x => number(x) > 0 && number(x) === Number(x.number)).length : 0;
      $("#tNote").className = "small " + (error || empty ? "error-text" : "muted");
      $("#tNote").textContent = error || (!on && !n && !$("#tFind").value ? T("Type what to find, or correct the titles by hand below.")
        : [T("{n} of {all} change", { n, all: list.length }), same ? T("{n} already have this number", { n: same }) : "",
          none ? T("{n} without a number", { n: none }) : "", empty ? T("{n} title(s) would be left empty, so they stay as they are", { n: empty }) : ""].filter(Boolean).join(" · "));
      done = !error && !n && same > 0;             // everything is already as asked: the button only closes
      $("#tOk").textContent = done ? T("OK") : T("Change {n} book(s)", { n });
      $("#tOk").disabled = !n && !done;
    }

    function draw() {
      const error = compute();
      // what changes comes first
      const order = [...list].sort((a, b) => changed(b) - changed(a));
      const on = $("#tNum").checked;
      $("#tList").classList.toggle("with-num", on);
      $("#tList").innerHTML = order.slice(0, ROWS).map(x => `<li class="${changed(x) ? "on" : ""}"><span class="muted">${esc(x.title)}</span>
        <input data-id="${x.id}" value="${esc(now.get(x.id))}" maxlength="${MAX}" aria-label="${esc(T("New title"))}">
        ${on ? `<span class="num-now muted">${x.number ? `${esc(x.number)} →` : ""}</span><input type="number" min="1" data-num="${x.id}" value="${esc(nums.get(x.id))}" aria-label="${esc(T("No. in series"))}">` : ""}</li>`).join("")
        + (order.length > ROWS ? `<li class="muted">${esc(T("… and {n} more, not shown", { n: order.length - ROWS }))}</li>` : "");
      count(error);
    }

    const close = v => { d.close(); d.remove(); res(v); };
    d.addEventListener("input", e => {
      if (e.target.name === "tScope") list = { all, some, every }[e.target.value];
      const { id, num } = e.target.dataset;
      if (id || num) {
        const x = list.find(y => String(y.id) === (id || num));
        (id ? byHand : numByHand).set(x.id, e.target.value);
        (id ? now : nums).set(x.id, e.target.value);
        e.target.closest("li").classList.toggle("on", changed(x));
        count("");
      } else draw();
    });
    d.addEventListener("keydown", e => e.stopPropagation());
    d.addEventListener("cancel", e => { e.preventDefault(); close(null); });
    $("#tCancel").addEventListener("click", () => close(null));
    $("form").addEventListener("submit", e => { e.preventDefault(); const c = changes(); if (c.size) close(c); else if (done) close(null); });
    draw();
    d.showModal();
    $("#tFind").focus();
  });

  // the same, written to the books. true when something changed
  App.replaceBookTitles = async (some, all = some, every = null) => {
    const changes = all.length || some.length ? await App.askTitles(some, all, every) : null;
    if (!changes) return false;
    try {
      const stamp = App.nowStamp();
      Store.tx(() => { for (const [id, c] of changes) {
        if (c.title) Store.run("UPDATE books SET pu_title=?, pu_modified=? WHERE pu_id=?", [c.title, stamp, id]);
        if (c.number) Store.run("UPDATE books SET pu_volume_serie=?, pu_modified=? WHERE pu_id=?", [c.number, stamp, id]);
      } });
    } catch (e) { App.toast(T("Error: {error}", { error: e.message }), "error"); return false; }
    return App.commit(T("{n} book(s) changed.", { n: changes.size }));
  };
})();
