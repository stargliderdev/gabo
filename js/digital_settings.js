/*
 * Library - Settings: where the copies of the digital books go, and their names (page ePub).
 * Kept for each database in etc/databases.json ("files").
 */
(() => {
  const { $, $$, esc } = App;
  const D = App.digital;
  let info = null;

  const EXAMPLE = { pu_type: "Romance", pu_author: "José Saramago", pu_title: "Caim", pu_year: "2009", pu_serie: "Obras", pu_volume_serie: 3,
    pu_collection: "O Campo da Palavra", pu_volume_collection: 12, pu_publisher: "Caminho", pu_language: "Português", pu_volume: 1 };

  const PRESETS = D.PRESETS;

  const pattern = () => $("#dPreset").value || $("#dPattern").value.trim();

  function fill() {
    const f = info.ftp;
    $(`input[name=dTarget][value=${info.target}]`).checked = true;
    $("#dFolder").value = info.folder;
    for (const [id, k] of [["#dHost", "host"], ["#dPort", "port"], ["#dUser", "user"], ["#dDir", "dir"]]) $(id).value = f[k] || "";
    $("#dPass").value = "";
    $("#dPass").placeholder = info.hasPassword ? "••••••••" : "";
    $("#dPass").title = info.hasPassword ? T("A password is saved: leave empty to keep it") : "";
    const on = v => /^(yes|1|true|on)$/i.test(v || "");
    $("#dTls").checked = on(f.tls);
    $("#dTrust").checked = on(f.trust);
    const same = PRESETS.find(p => info.pattern === p || info.pattern === p + "/{title}");
    const own = !same;
    $("#dPreset").innerHTML = PRESETS.map(p => `<option>${esc(p)}</option>`).join("") + `<option value="">${esc(T("Your own pattern…"))}</option>`;
    $("#dPreset").value = own ? "" : same;
    $("#dPattern").value = own ? info.pattern : info.custom || info.pattern;
    $("#dWords").textContent = Object.keys(D.WORDS).filter(w => !["series", "publish_year"].includes(w)).map(w => `{${w}}`).join(" ") + "  ·  {number:3} = 007";
    $("#dNote").textContent = "";
    showDest();
  }

  const target = () => $("input[name=dTarget]:checked").value;

  function showDest() {
    $("#dFolderBox").hidden = target() !== "folder";
    $("#dFtpBox").hidden = target() !== "ftp";
    $("#dKeepBox").hidden = target() !== "keep";
    $("#dNames").hidden = target() === "keep";
    $("#dTest").hidden = target() === "keep";
    $("#dCustomBox").hidden = $("#dPreset").value !== "";
    const wrong = D.wrongWords(pattern());
    $("#dExample").textContent = wrong.length ? T("Unknown: {words}", { words: wrong.join(" ") }) : D.placeOf(EXAMPLE, pattern()) + ".epub";
  }

  async function sendDest(action) {
    const note = (text, kind) => { $("#dNote").className = "small pre " + kind; $("#dNote").textContent = text; };
    const form = { action, target: target(), folder: $("#dFolder").value.trim(), pattern: pattern(),
      custom: $("#dPreset").value === "" || info.custom ? $("#dPattern").value.trim() : "",
      ftp: { host: $("#dHost").value.trim(), port: $("#dPort").value.trim(), user: $("#dUser").value.trim(), password: $("#dPass").value,
        dir: $("#dDir").value.trim(), tls: $("#dTls").checked ? "yes" : "no", trust: $("#dTrust").checked ? "yes" : "no" } };
    const wrong = D.wrongWords(form.pattern);
    if (form.target !== "keep" && (wrong.length || !/\{\w+/.test(form.pattern))) {
      note("✗ " + (wrong.length ? T("Unknown: {words}", { words: wrong.join(" ") }) : T("The pattern needs at least one of the words.")), "error-text");
      return;
    }
    const n = (D.query("SELECT count(*) n FROM files WHERE file_approved=1 AND COALESCE(file_stored,'')<>''")[0] || { n: 0 }).n;
    const moved = form.target !== info.copies || (form.target === "ftp" ? ["host", "dir"].some(k => (info.ftp[k] || "") !== form.ftp[k]) : form.folder !== info.folder);
    if (action === "save" && info.copies && form.target !== "keep" && n && moved
      && !(await App.confirmBox(T("Change the destination?"), `<p class="pre">${esc(T("The {n} file(s) already approved stay in the old place. To keep opening them from here, move them yourself to the new one, with the same sub-folders.", { n }))}</p>`,
        { ok: T("Change it") }))) return;
    note(T("Connecting…"), "muted");
    $$("#destForm button").forEach(b => { b.disabled = true; });
    try {
      const j = await D.ask(form);
      if (action === "save") {
        info = j;
        fill();
        const said = T("Destination saved: {where}", { where: j.where || D.whereText(j) });
        note("✓ " + said, "ok-text");
        App.toast(said, "ok");
      } else note("✓ " + T("It works: {where}", { where: j.where }), "ok-text");
    } catch (e) { note("✗ " + e.message, "error-text"); }
    finally { $$("#destForm button").forEach(b => { b.disabled = false; }); }
  }

  D.setupSettings = async () => {
    if (Store.mode !== "server") { $("#digital").hidden = true; return; }
    try { info = await D.ask({ action: "info" }); }
    catch (e) { $("#destForm").innerHTML = `<p class="error-text">${esc(e.message)}</p>`; return; }
    $("#dAlias").textContent = T("Where the files of «{db}» go", { db: Store.alias });
    fill();
    $$("input[name=dTarget]").forEach(r => r.addEventListener("change", showDest));
    $("#dPattern").addEventListener("input", showDest);
    $("#dPreset").addEventListener("change", () => { showDest(); if ($("#dPreset").value === "") $("#dPattern").focus(); });
    $("#dPick").addEventListener("click", async () => {
      const typed = $("#dFolder").value.trim();
      const p = await App.browseFile("folder", { title: T("Files folder"), start: typed && !/^smb:/i.test(typed) ? typed : null });
      if (p) $("#dFolder").value = p;
    });
    $("#dTest").addEventListener("click", () => sendDest("test"));
    $("#destForm").addEventListener("submit", e => { e.preventDefault(); sendDest("save"); });
  };
})();
