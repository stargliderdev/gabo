/*
 * Library - Collection -> Save ePubs: only the ePub files, in a folder, in the structure that is
 * chosen here (five lists and the name of the file); or the PDFs made from them (to_pdf.py). Copies: the files of
 * the collection are only read, and nothing in the folder is replaced.
 */
(() => {
  const { $, esc } = App, D = App.digital, PAGE = "library.savePage", DIR = "library.saveDir";
  const memory = (key, value) => { try { return value === undefined ? localStorage.getItem(key) : localStorage.setItem(key, value); } catch { return null; } };

  App.epubsOf = ids => {
    const files = D.byBook();
    return ids.flatMap(id => (files.get(id) || []).filter(f => f.file_ext === "epub"));
  };

  /* ---------- the structure: {a}/{b} - {name} <-> five lists and the name of the file ---------- */

  // each list is a folder; "-" is not: it joins the one before to the one after, "{number} - {title}"
  const LISTS = 5, DASH = "-";
  const WORDS = Object.keys(D.WORDS).filter(w => !["series", "publish_year"].includes(w)).map(w => `{${w}}`);
  const NAMES = ["{title}", "{number}", "{collection_number}", "{author}", "{year}", "{volume}"];
  // "{number}" -> "No. in series"
  const words = p => p.replace(/\{(\w+)(?::\d)?\}/g, (m, w) => (D.WORDS[w] ? App.label(D.WORDS[w]) : m));

  function split(pattern) {
    const parts = pattern.split("/").map(p => p.trim()).filter(Boolean);
    // a pattern without the title or a number is all folders: the title is the name (as in placeOf)
    if (!/\{(title|number|collection_number|volume)(:\d)?\}/.test(pattern)) parts.push("{title}");
    const file = parts.pop(), pieces = file.split(" - "), dashes = p => p.split(" - ").flatMap((x, n) => (n ? [DASH, x] : [x]));
    const name = pieces.pop(), folders = parts.flatMap(dashes);
    const lists = [...folders, ...(pieces.length ? [...dashes(pieces.join(" - ")), DASH] : [])];
    if (lists.length <= LISTS) return { lists, name };
    // too long for the lists: what is joined stays together, as one choice
    const whole = folders.length <= LISTS ? folders : parts;
    return { lists: whole.length <= LISTS ? whole : [...parts.slice(0, LISTS - 1), parts.slice(LISTS - 1).join("/")], name: file };
  }
  function join(list) {
    let out = "", dash = false;
    for (const x of list.filter(Boolean)) {
      if (x === DASH) { dash = true; continue; }
      out += (out ? (dash ? " - " : "/") : "") + x;
      dash = false;
    }
    return out;
  }
  const tidy = p => { const { lists, name } = split(p); return join([...lists, name]); };

  const options = (list, now, empty) => (empty ? `<option value="">${esc(T("(empty)"))}</option><option ${now === DASH ? "selected" : ""}>${DASH}</option>` : "")
    + [...list, ...(now && now !== DASH && !list.includes(now) ? [now] : [])].map(p => `<option value="${esc(p)}" ${p === now ? "selected" : ""}>${esc(words(p))}</option>`).join("");

  // the numbers with zeros before them, so that the files stay in order: 09, or 009 when the series goes over 99
  function padded(books) {
    const NUMBERS = [["pu_serie", "pu_volume_serie"], ["pu_collection", "pu_volume_collection"]], wide = new Map();
    const key = (b, set) => set + "|" + App.norm(b[set] || "");
    for (const b of books.values()) for (const [set, no] of NUMBERS) if (b[no]) wide.set(key(b, set), Math.max(wide.get(key(b, set)) || 2, String(b[no]).length));
    return b => {
      const d = { ...b };
      for (const [set, no] of NUMBERS) if (b[no]) d[no] = String(b[no]).padStart(wide.get(key(b, set)), "0");
      return d;
    };
  }

  // which: the choices of the list, [value, text, ids of the books]
  App.saveEpubs = async which => {
    const books = new Map(Store.q("SELECT * FROM books").map(b => [b.pu_id, b]));
    const own = (await D.ask({ action: "info" }).catch(() => ({}))).pattern;
    let mine = await D.ask({ action: "save-patterns" }).catch(() => ({ list: [], default: "" }));
    const ready = [...new Set(["{author}/{title}", ...D.PRESETS, own].filter(Boolean).map(tidy))];
    const all = () => [...new Set([...ready, ...mine.list.map(tidy)])];
    const pad = padded(books), place = (f, pattern) => D.placeOf(pad(books.get(f.file_book)), pattern);
    const answer = App.confirmBox(T("Save ePubs"), `${which.length > 1 ? `<div class="radio-row titles-scope">${which.map(([v, t], i) => `<label class="check"><input type="radio" name="which" value="${v}" ${i ? "" : "checked"}> ${esc(t)}</label>`).join("")}</div>` : ""}
      <div class="radio-row"><label class="check"><input type="radio" name="saveAs" value="epub" checked> ePub</label>
        <label class="check"><input type="radio" name="saveAs" value="pdf"> PDF</label></div>
      <p id="saveCount"></p>
      <div id="savePdf" hidden><label class="save-pattern">${esc(T("Page size"))} <select id="savePage">${["A5", "A4", "Letter"].map(p => `<option ${p === memory(PAGE) ? "selected" : ""}>${p}</option>`).join("")}</select></label>
        <p class="muted small">${esc(T("Each ePub is converted to PDF, which takes a while for each one."))}</p></div>
      <fieldset class="save-build"><legend>${esc(T("Structure with which the files are saved on the disk"))}</legend>
        <div class="save-model"><select id="savePattern" aria-label="${esc(T("Model"))}"></select>
          <button type="button" class="btn small" id="saveAdd">${esc(T("Add model"))}</button>
          <button type="button" class="btn small" id="saveDefault">${esc(T("Make it the default"))}</button>
          <button type="button" class="btn small ghost" id="saveRemove">${esc(T("Remove model"))}</button></div>
        <div class="save-folders">${Array.from({ length: LISTS }, (_, i) => `<label>${i + 1}<select data-folder="${i}"></select></label>`).join("")}</div>
        <p class="muted small">${esc(T("Each list is a folder. The \"-\" is not: it joins the one before to the one after, as in \"09 - Title\"."))}</p>
        <label class="save-name">${esc(T("Name of the file"))}<select id="saveName"></select></label>
        <div class="save-look"><span class="muted">${esc(T("The first files, as they will be in the folder you choose:"))}</span><ul id="saveExample"></ul></div></fieldset>`, { ok: T("Choose folder…") });
    const dlg = App.$$(".confirm-dlg").pop();
    dlg.classList.add("save-dlg-wide");
    let files, pattern, pdf;
    // the model in the five lists and the name
    const fill = p => {
      const { lists, name } = split(p);
      dlg.querySelectorAll("[data-folder]").forEach((x, i) => { x.innerHTML = options(WORDS, lists[i] || "", true); });
      $("#saveName", dlg).innerHTML = options(NAMES, name);
    };
    const keep = async next => {
      try { mine = await D.ask({ action: "save-patterns", ...next }); } catch (e) { App.toast(e.message, "error"); }
      show();
    };
    const show = () => {
      const chosen = $("input[name=which]:checked", dlg);
      files = App.epubsOf((chosen ? which.find(([v]) => v === chosen.value) : which[0])[2]);
      pattern = tidy(join([...dlg.querySelectorAll("[data-folder]")].map(x => x.value).concat($("#saveName", dlg).value)));
      const models = all(), first = mine.default || ready[0];
      $("#savePattern", dlg).innerHTML = (models.includes(pattern) ? "" : `<option value="" selected>${esc(T("(not in the models)"))}</option>`)
        + models.map(p => `<option value="${esc(p)}" ${p === pattern ? "selected" : ""}>${p === first ? "★ " : ""}${esc(p)}</option>`).join("");
      $("#saveAdd", dlg).hidden = models.includes(pattern);
      $("#saveDefault", dlg).hidden = pattern === first;
      $("#saveRemove", dlg).hidden = ready.includes(pattern) || !models.includes(pattern);
      pdf = $("input[name=saveAs]:checked", dlg).value === "pdf" ? $("#savePage", dlg).value : "";       // the page size
      $("#savePdf", dlg).hidden = !pdf;
      $("#saveCount", dlg).textContent = T("{n} ePub file(s) ({size})", { n: files.length, size: D.size(files.reduce((s, f) => s + (f.file_size || 0), 0)) });
      $("#saveExample", dlg).innerHTML = files.slice(0, 3).map(f => `<li>${esc(place(f, pattern) + (pdf ? ".pdf" : ".epub"))}</li>`).join("");
      $("[data-a=yes]", dlg).disabled = !files.length;
    };
    dlg.addEventListener("change", e => { if (e.target.id === "savePattern" && e.target.value) fill(e.target.value); show(); });
    $("#saveAdd", dlg).addEventListener("click", () => keep({ list: [...mine.list, pattern], default: mine.default }));
    $("#saveDefault", dlg).addEventListener("click", () => keep({ list: all().includes(pattern) ? mine.list : [...mine.list, pattern], default: pattern }));
    $("#saveRemove", dlg).addEventListener("click", () => keep({ list: mine.list.filter(p => tidy(p) !== pattern), default: mine.default === pattern ? "" : mine.default }));
    fill(mine.default || ready[0]);
    show();
    if (!(await answer)) return;
    if (pdf) {
      memory(PAGE, pdf);
      try { await D.ask({ action: "pdf-check" }); } catch (e) { await App.messageBox(T("Save as PDF"), `<p class="pre">${esc(e.message)}</p>`); return; }
    }
    const dir = await App.browseFile("folder", { title: T(pdf ? "Where to save the PDFs?" : "Where to save the ePubs?"), ok: T("Save here"), start: memory(DIR) });
    if (!dir) return;
    memory(DIR, dir);

    const failed = [];
    let saved = 0, same = 0;
    await D.work(T(pdf ? "Converting to PDF" : "Save ePubs"), files, f => books.get(f.file_book).pu_title, async f => {
      try { (await D.ask({ action: "save-file", id: f.file_id, pdf, dir, place: place(f, pattern) })).same ? same++ : saved++; }
      catch (e) { failed.push(`${books.get(f.file_book).pu_title}: ${e.message}`); }
    });
    const left = files.length - saved - same - failed.length;
    await App.messageBox(left ? T("Stopped") : T(pdf ? "PDFs saved" : "ePubs saved"), `<dl class="info">${[["Saved", saved], ["Already there", same], ["Not saved", failed.length + left], ["Folder", `<code>${esc(dir)}</code>`]]
      .filter(([, v]) => v !== 0).map(([k, v]) => `<dt>${esc(T(k))}</dt><dd>${v}</dd>`).join("")}</dl>
      ${failed.length ? `<ul class="copy-list">${failed.slice(0, 200).map(x => `<li>${esc(x)}</li>`).join("")}</ul>` : ""}`);
  };
})();
