/*
 * Library - Collection -> Export Data: the books and everything they have, in one .zip that Import Data reads.
 * The server makes it (exchange.py), one digital file at a time, so that it can be stopped.
 */
App.exportData = async (ids, name) => {
  const { esc } = App, D = App.digital, KEY = "library.exportDir";
  const say = (title, text) => App.messageBox(title, `<p class="pre">${esc(text)}</p>`);
  const problems = list => `<ul class="copy-list">${list.slice(0, 200).map(x => `<li>${esc(x)}</li>`).join("")}</ul>`;
  let last = null;
  try { last = localStorage.getItem(KEY); } catch { /* the first time */ }
  const dir = await App.browseFile("folder", { title: T("Where to save {name}?", { name: name + ".zip" }), ok: T("Save here"), start: last });
  if (!dir) return;
  try { localStorage.setItem(KEY, dir); } catch { /* ignore */ }

  const failed = [];
  let job, end, tried = 0;
  const cancel = () => (job ? D.ask({ action: "export-cancel", token: job.token }).catch(() => {}) : null);
  try {
    job = await D.ask({ action: "export-start", dir, name, ids });
    if (job.files.length) await D.work(T("Export Data"), job.files, f => f.title, async f => {
      tried++;
      try { await D.ask({ action: "export-file", token: job.token, id: f.id }); } catch (e) { failed.push(`${f.title}: ${e.message}`); }
    });
    if (tried < job.files.length) {
      await cancel();
      App.toast(T("Stopped: nothing was exported."));
      return;
    }
    if (failed.length && !(await App.confirmBox(T("Some files could not be exported"), `<p class="warn-text">${esc(T("{n} of {all} file(s) are missing:", { n: failed.length, all: job.files.length }))}</p>${problems(failed)}
      <p>${esc(T("Export the rest anyway? These books go without their file."))}</p>`, { ok: T("Export the rest") }))) { await cancel(); return; }
    App.toast(T("Finishing the .zip…"));
    end = await D.ask({ action: "export-finish", token: job.token });
  } catch (e) {
    await cancel();
    await say(T("Nothing was exported"), e.message);
    return;
  }
  await App.messageBox(T("Export finished"), `<dl class="info">${[["Books", end.books], ["Covers", end.covers], ["Digital files", end.files], ["Size", esc(D.size(end.size))], ["File", `<b>${esc(end.file)}</b>`], ["Folder", `<code>${esc(end.folder)}</code>`]]
    .map(([k, v]) => `<dt>${esc(T(k))}</dt><dd>${v}</dd>`).join("")}</dl>${failed.length ? `<p class="warn-text">${esc(T("{n} file(s) were not exported", { n: failed.length }))}</p>${problems(failed)}` : ""}
    <p class="muted small">${esc(T("To import it: open the other database, Settings → Import Data."))}</p>`);
};
