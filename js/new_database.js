/*
 * Library - Settings: the wizard that creates a database.
 *   1. the name shown in the app   2. the file name, made from it (my_comics_database)   3. the place   4. confirm,
 *   with the short lists (types, statuses…) of the open database, or with none
 * Then the server makes <place>/<name>/ with <name>.sqlite3, covers/ and backups/, and adds it to the list.
 */
(() => {
  const { $, esc } = App;

  // "My Comics database" -> "my_comics_database"
  const snake = text => text.normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase().replace(/[^a-z0-9]+/g, "_").slice(0, 60).replace(/^_+|_+$/g, "");

  // act: sends an action to the server. Gives what was made, with open (open it now?), or null when cancelled
  App.newDatabase = act => new Promise(resolve => {
    const s = { step: 0, alias: "", name: "", ownName: false, parent: "", open: true, lists: "copy", plan: null, busy: false };
    const STEPS = ["Name", "File name", "Place", "Confirm"];
    const d = document.createElement("dialog");
    d.className = "small-dlg msg-dlg wizard";
    d.innerHTML = `<form autocomplete="off"><h3>${esc(T("Create a new database"))}</h3><ol class="steps"></ol><div class="wz-body"></div>
      <p class="wz-error error-text small" role="alert"></p>
      <div class="dlg-foot"><button type="button" class="btn small" data-a="cancel">${esc(T("Cancel"))}</button><span class="spacer"></span>
      <button type="button" class="btn small" data-a="back">${esc(T("‹ Back"))}</button><button type="submit" class="btn primary small" data-a="next"></button></div></form>`;
    document.body.appendChild(d);

    const error = text => { $(".wz-error", d).textContent = text || ""; App.boldName($(".wz-error", d)); };
    const field = (id, label, value, more = "") => `<div class="field"><label for="${id}">${esc(label)}</label><div class="wz-row"><input id="${id}" value="${esc(value)}" spellcheck="false" ${more}></div></div>`;
    const sep = () => (s.plan.parent.includes("\\") ? "\\" : "/");
    const placeNote = () => { $("#wzWhere", d).textContent = T("A new folder is made here: {folder}", { folder: s.parent.replace(/[\\/]+$/, "") + sep() + s.name }); };

    const PAGES = [
      () => field("wzAlias", T("Name of the database, as it is shown in the app"), s.alias, `maxlength="60" placeholder="${esc(T("e.g. My Comics database"))}"`)
        + `<p class="muted small" id="wzSnake"></p>`,
      () => field("wzName", T("Name of the file and of its folder"), s.name, `maxlength="60"`)
        + `<p class="muted small">${esc(T("Made from the name; you can change it. Small letters without accents, numbers and _ only."))}</p>`,
      () => field("wzPlace", T("Where to make its folder"), s.parent).replace("</div></div>", `<button type="button" class="btn small" data-a="pick">${esc(T("Choose…"))}</button></div></div>`)
        + `<p class="muted small" id="wzWhere" style="overflow-wrap: anywhere"></p>`,
      () => `<dl class="info"><dt>${esc(T("Name"))}</dt><dd><b>${esc(s.plan.alias)}</b></dd><dt>${esc(T("Place"))}</dt><dd><code>${esc(s.plan.parent)}</code></dd></dl>
        <p class="small">${esc(T("This will be made:"))}</p>
        <div class="wz-tree">📁 <b>${esc(s.plan.name)}</b>\n      🗄 ${esc(s.plan.name)}.sqlite3  <span class="muted">${esc(T("database file"))}</span>\n      📁 covers  <span class="muted">${esc(T("covers of the books"))}</span>\n      📁 backups  <span class="muted">${esc(T("backups"))}</span></div>
        <p class="small wz-ask">${esc(T("Short lists (types, statuses, languages, bindings…)"))}</p>
        <label class="check"><input type="radio" name="wzLists" value="copy" ${s.lists === "copy" ? "checked" : ""}> ${esc(T("Copy those of \"{v}\"", { v: Store.alias }))}</label>
        <label class="check"><input type="radio" name="wzLists" value="empty" ${s.lists === "empty" ? "checked" : ""}> ${esc(T("Leave them empty: they fill up as you add books"))}</label>
        <hr>
        <label class="check"><input type="checkbox" id="wzOpen" ${s.open ? "checked" : ""}> ${esc(T("Open it when it is made"))}</label>`,
    ];

    function show() {
      $(".steps", d).innerHTML = STEPS.map((x, i) => `<li class="${i === s.step ? "on" : i < s.step ? "done" : ""}" ${i === s.step ? 'aria-current="step"' : ""}>${i + 1}. ${esc(T(x))}</li>`).join("");
      $(".wz-body", d).innerHTML = PAGES[s.step]();
      $("[data-a=back]", d).hidden = s.step === 0;
      $("[data-a=next]", d).textContent = s.step === 3 ? T("Create") : T("Next ›");
      error("");
      if (s.step === 0) snakeNote();
      if (s.step === 2) placeNote();
      const first = s.step === 3 ? $("[data-a=next]", d) : $(".wz-body input", d);
      first.focus();
      if (first.select) first.select();
    }

    const snakeNote = () => { const n = s.ownName ? s.name : snake(s.alias); $("#wzSnake", d).textContent = n ? `${T("File name")}: ${n}.sqlite3` : ""; };

    d.addEventListener("input", e => {
      const v = e.target.value;
      if (e.target.id === "wzAlias") { s.alias = v; if (!s.ownName) s.name = snake(v); snakeNote(); }
      else if (e.target.id === "wzName") { s.name = v; s.ownName = !!v.trim(); }
      else if (e.target.id === "wzPlace") { s.parent = v; placeNote(); }
      else if (e.target.name === "wzLists") s.lists = e.target.value;
      else if (e.target.id === "wzOpen") s.open = e.target.checked;
      error("");
    });

    // the server says at each step if what was written so far is fine
    async function next() {
      if (s.busy) return;
      let choose = false;
      s.busy = true;
      $("[data-a=next]", d).disabled = true;
      try {
        if (s.step === 0 && !s.name) s.name = "library";              // a name with no Latin letters: it is changed in the next step
        if (s.step === 1) { s.name = snake(s.name); $("#wzName", d).value = s.name; }
        const alias = s.alias.trim(), body = { action: "new", alias, name: s.name, parent: s.parent.trim(), lists: s.lists };
        if (s.step === 2 && !body.parent) { error(T("Where to make the database?")); return; }
        if (s.step === 3) {
          const made = await act(body);
          close({ ...made, open: s.open });
          return;
        }
        // before the place is chosen, something with this name in the suggested place is not a problem yet
        try { s.plan = await act({ ...body, check: s.step < 2 ? "name" : true }); }
        catch (err) { throw err.message === T("unknown action") ? new Error(T("Restart the server to create databases here.")) : err; }
        if (s.step === 1 && !s.parent) s.parent = s.plan.parent;
        s.step++;
        show();
        if (s.step === 2) choose = true;
      } catch (err) { error(err.message); }
      finally { s.busy = false; $("[data-a=next]", d).disabled = false; }
      if (choose) pick();                 // the file selector opens by itself; cancelled, the place can be typed
    }

    async function pick() {
      const dir = await App.browseFile("folder", { title: T("Where to make the database?"), start: s.parent });
      if (!dir) return;
      s.parent = dir;
      $("#wzPlace", d).value = dir;
      placeNote();
      error("");
      next();                             // chosen: on to the confirmation
    }

    function close(result) { d.close(); d.remove(); resolve(result); }

    $("form", d).addEventListener("submit", e => { e.preventDefault(); next(); });
    d.addEventListener("click", e => {
      const b = e.target.closest("[data-a]");
      if (!b || s.busy) return;
      if (b.dataset.a === "cancel") close(null);
      else if (b.dataset.a === "back") { s.step--; show(); }
      else if (b.dataset.a === "pick") pick();
    });
    d.addEventListener("cancel", e => { e.preventDefault(); if (!s.busy) close(null); });
    d.addEventListener("keydown", e => e.stopPropagation());
    d.showModal();
    show();
  });
})();
