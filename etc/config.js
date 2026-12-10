/*
 * Library - general application settings.
 *
 * This file is JavaScript (not .ini/.json) so it also works when index.html
 * is opened directly with a double-click (file://), where the browser does
 * not allow reading files with fetch().
 */
window.APP_CONFIG = {
  appName: "Gabo - Gestão de Coleções",

  // Database file inside the db/ folder, used only WITHOUT the local server.
  // With the server, the databases are listed in etc/databases.json and chosen in the app.
  database: "books_producao.sqlite3",

  // Where changes are saved:
  //   "auto"    - the local server (server.py) if it is running,
  //               otherwise in the browser itself
  //   "server"  - local server only
  //   "browser" - browser only (export to save the file)
  storage: "auto",

  // Records per page. null = use the SHOW_RECORDS parameter in the database
  pageSize: null,

  // Separator for CSV export
  csvSeparator: ";",

  // Default colour theme: "dark" or "light" (switch with the ☀/☾ button in the top bar;
  // the choice is remembered by the browser)
  theme: "dark",

  // Language of the screens at start: "pt-PT" or "en-GB" (switch with the PT/EN button in the
  // top bar; the choice is remembered by the browser). Texts are in etc/lang/.
  language: "pt-PT",

  // Locale for dates and numbers (follows the language chosen in the app)
  locale: "pt-PT",

  // Locale for alphabetical sorting (the data is in Portuguese)
  sortLocale: "pt-PT",

  // Web search from the book form. {q} is replaced by the ISBN, or by title + author.
  webSearch: "https://www.google.com/search?q={q}",

  // Wook.pt page for an ISBN. With the local server running, the details found
  // there are also used to fill in a new book.
  wookSearch: "https://www.wook.pt/pesquisa?keyword={isbn}",

  // SQLite engine for the browser (sql.js).
  // Tries the local copy in js/vendor/ first, then the CDN.
  // The version must match etc/server.ini [sqljs] version.
  sqljs: {
    local: "js/vendor/",
    cdn: "https://cdn.jsdelivr.net/npm/sql.js@1.10.3/dist/"
  }
};
