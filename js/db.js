/*
 * Library - SQLite database access in the browser (sql.js)
 * and storage: local server (db/) or browser (IndexedDB).
 */
// calls to the local server: a clear message instead of the browser's "NetworkError…"
(() => {
  const nativeFetch = window.fetch.bind(window);
  window.fetch = (url, opts) => nativeFetch(url, opts).catch(e => {
    if (/^(\.\/)?(api|db)\//.test(String(url))) {
      throw new Error(T("The local server did not answer. Is its window still open? Look there for an error message.") + ` (${e.message})`);
    }
    throw e;
  });
})();

window.Store = (() => {
  const cfg = window.APP_CONFIG;
  let dbName = cfg.database;   // with the local server: the active database in etc/databases.json
  let alias = "";
  let serverVersion = "";
  let folder = "db";
  let SQL = null;
  let db = null;
  let mode = null;          // "server" | "browser"
  let persistent = true;    // false if IndexedDB is not available
  let baseMtime = null;     // file version on the server (conflict detection)
  let saving = Promise.resolve();

  class ConflictError extends Error {}

  /* ---------- sql.js ---------- */

  function loadScript(src) {
    return new Promise((resolve, reject) => {
      const s = document.createElement("script");
      s.src = src;
      s.onload = resolve;
      s.onerror = () => { s.remove(); reject(new Error("Failed: " + src)); };
      document.head.appendChild(s);
    });
  }

  async function loadEngine() {
    if (SQL) return SQL;
    const local = cfg.sqljs.local, cdn = cfg.sqljs.cdn;
    const candidates = location.protocol === "file:"
      // under file:// the local .wasm cannot be read; the asm.js build works
      ? [{ js: local + "sql-asm.js" }, { js: cdn + "sql-wasm.js", base: cdn }]
      : [{ js: local + "sql-wasm.js", base: local }, { js: cdn + "sql-wasm.js", base: cdn }];
    for (const c of candidates) {
      try {
        await loadScript(c.js);
        SQL = await window.initSqlJs(c.base ? { locateFile: f => c.base + f } : {});
        return SQL;
      } catch (e) {
        console.warn("sql.js:", e.message || e);
        delete window.initSqlJs;
      }
    }
    throw new Error(T("Could not load the SQLite engine (sql.js). Check the Internet connection or put the sql.js files in js/vendor/."));
  }

  /* ---------- IndexedDB ---------- */

  function idb() {
    return new Promise((resolve, reject) => {
      let req;
      try { req = indexedDB.open("biblioteca", 1); } catch (e) { reject(e); return; }
      req.onupgradeneeded = () => req.result.createObjectStore("files");
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error);
    });
  }
  async function idbGet(key) {
    const d = await idb();
    return new Promise((resolve, reject) => {
      const r = d.transaction("files").objectStore("files").get(key);
      r.onsuccess = () => resolve(r.result);
      r.onerror = () => reject(r.error);
    });
  }
  async function idbPut(key, value) {
    const d = await idb();
    return new Promise((resolve, reject) => {
      const tx = d.transaction("files", "readwrite");
      tx.objectStore("files").put(value, key);
      tx.oncomplete = resolve;
      tx.onerror = () => reject(tx.error);
    });
  }
  async function idbDel(key) {
    const d = await idb();
    return new Promise((resolve, reject) => {
      const tx = d.transaction("files", "readwrite");
      tx.objectStore("files").delete(key);
      tx.oncomplete = resolve;
      tx.onerror = () => reject(tx.error);
    });
  }

  /* ---------- local server ---------- */

  const api = p => "api/" + p + "?name=" + encodeURIComponent(dbName) + "&db=" + encodeURIComponent(alias);

  // URL for any database-bound API call: adds the active database's alias (the server
  // refuses the call if the database was switched in another window)
  function apiUrl(path) {
    return path + (path.includes("?") ? "&" : "?") + "db=" + encodeURIComponent(alias);
  }

  class SwitchedError extends Error {}

  async function detectServer() {
    if (!location.protocol.startsWith("http") || cfg.storage === "browser") return null;
    try {
      const r = await fetch(api("info"), { cache: "no-store" });
      if (!r.ok) return null;
      const j = await r.json();
      return j && j.server ? j : null;
    } catch { return null; }
  }

  async function serverLoad() {
    const r = await fetch(api("db"), { cache: "no-store" });
    if (r.status === 404) return null;
    if (!r.ok) throw new Error(T("Server: {error}", { error: (await r.json().catch(() => ({}))).error || r.status }));
    baseMtime = r.headers.get("X-Mtime");
    return new Uint8Array(await r.arrayBuffer());
  }

  async function serverSave(bytes, opts = {}) {
    const headers = { "Content-Type": "application/octet-stream" };
    if (opts.force) headers["X-Force"] = "1";
    else if (baseMtime) headers["X-Base-Mtime"] = baseMtime;
    if (opts.backup) headers["X-Backup"] = "force";
    const r = await fetch(api("db"), { method: "POST", headers, body: bytes });
    if (r.status === 409) {
      const j = await r.json().catch(() => ({}));
      throw new ConflictError(j.error === "switched"
        ? T("Another window switched to the database \"{db}\". Reload the page to work on it; your last change was not saved.", { db: j.active })
        : T("The database was changed in another window or tab. Reload the page before continuing."));
    }
    if (!r.ok) throw new Error(T("Could not save to the server ({error}).", { error: (await r.json().catch(() => ({}))).error || r.status }));
    baseMtime = (await r.json()).mtime;
  }

  /* ---------- load / save ---------- */

  function openBytes(bytes) {
    const d = new SQL.Database(bytes);
    const ok = d.exec("SELECT name FROM sqlite_master WHERE type='table' AND name='books'");
    if (!ok.length) { d.close(); throw new Error(T("The file has no 'books' table.")); }
    if (db) db.close();
    db = d;
  }

  async function init() {
    await loadEngine();
    const info = cfg.storage === "browser" ? null : await detectServer();
    if (info) {
      mode = "server";
      if (info.name) dbName = info.name;
      alias = info.alias || "";
      serverVersion = info.version || "";
      if (info.folder) folder = info.folder;
      const bytes = await serverLoad();
      if (!bytes) return { loaded: false, mode };
      openBytes(bytes);
      return { loaded: true, mode };
    }
    if (cfg.storage === "server") {
      throw new Error(T("The local server is not running. Start the application with start.command (Mac) or start.bat (Windows)."));
    }
    mode = "browser";
    let saved = null;
    try { saved = await idbGet("db:" + dbName); } catch (e) { persistent = false; console.warn("IndexedDB:", e); }
    if (saved && saved.bytes) { openBytes(new Uint8Array(saved.bytes)); return { loaded: true, mode }; }
    // first use: try to read db/<file> (works when served over http)
    if (location.protocol.startsWith("http")) {
      try {
        const r = await fetch("db/" + encodeURIComponent(dbName), { cache: "no-store" });
        if (r.ok) {
          openBytes(new Uint8Array(await r.arrayBuffer()));
          await persistBrowser(false);
          return { loaded: true, mode };
        }
      } catch { /* no file */ }
    }
    return { loaded: false, mode };
  }

  async function persistBrowser(changed = true) {
    if (!persistent) return;
    const prev = changed ? null : await idbGet("db:" + dbName).catch(() => null);
    await idbPut("db:" + dbName, {
      bytes: db.export(),
      saved: new Date().toISOString(),
      dirty: changed ? true : !!(prev && prev.dirty)
    });
  }

  // opts.backup: a backup of the file as it is now is made first, always
  function save(opts = {}) {
    // save in sequence so two writes never overlap
    saving = saving.catch(() => {}).then(async () => {
      if (mode === "server") await serverSave(db.export(), { backup: opts.backup === true });
      else await persistBrowser(true);
      document.dispatchEvent(new CustomEvent("store:saved"));
    });
    return saving;
  }

  /* ---------- queries ---------- */

  function q(sql, params = []) {
    const res = db.exec(sql, params);
    if (!res.length) return [];
    const { columns, values } = res[0];
    return values.map(v => {
      const o = {};
      columns.forEach((c, i) => { o[c] = v[i]; });
      return o;
    });
  }

  function run(sql, params = []) { db.run(sql, params); }

  function tx(fn) {
    db.run("BEGIN");
    try { const r = fn(); db.run("COMMIT"); return r; }
    catch (e) { try { db.run("ROLLBACK"); } catch { /* */ } throw e; }
  }

  function param(key, fallback = null) {
    const r = q("SELECT param_data FROM params WHERE param_key=? LIMIT 1", [key]);
    return r.length && r[0].param_data != null ? r[0].param_data : fallback;
  }

  function setParam(key, value) {
    const exists = q("SELECT 1 FROM params WHERE param_key=? LIMIT 1", [key]).length;
    if (exists) run("UPDATE params SET param_data=? WHERE param_key=?", [value, key]);
    else run("INSERT INTO params (param_key, param_data) VALUES (?, ?)", [key, value]);
  }

  /* ---------- import / export ---------- */

  function exportBytes() { return db.export(); }

  async function markExported() {
    if (mode !== "browser" || !persistent) return;
    const cur = await idbGet("db:" + dbName).catch(() => null);
    if (cur) { cur.dirty = false; cur.exported = new Date().toISOString(); await idbPut("db:" + dbName, cur); }
  }

  async function browserState() {
    if (mode !== "browser" || !persistent) return null;
    return idbGet("db:" + dbName).catch(() => null);
  }

  async function replaceWith(bytes) {
    await loadEngine();
    openBytes(bytes);
    if (mode === "server") await serverSave(db.export(), { force: true, backup: true });
    else await persistBrowser(true);
  }

  async function forgetBrowserCopy() { await idbDel("db:" + dbName); }

  return {
    init, q, run, tx, save, param, setParam, exportBytes, replaceWith, markExported,
    browserState, forgetBrowserCopy, ConflictError,
    get mode() { return mode; },
    get persistent() { return persistent; },
    get name() { return dbName; },
    get alias() { return alias; },
    get serverVersion() { return serverVersion; },
    get folder() { return folder; },
    apiUrl,
    get ready() { return !!db; }
  };
})();
