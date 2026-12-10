# Gabo - Gestão de Coleções

Manages the collection of books and magazines in the browser.
It is plain HTML, CSS and JavaScript, and the SQLite database is read with [sql.js](https://sql.js.org).

## Starting

**Recommended: with the local server.** Changes are written directly to `db/`.

- Mac: double-click `start.command` (or run `python3 server.py` in Terminal)
- Windows: double-click `start.bat`

The browser opens at `http://127.0.0.1:8765`. Each time you save, the server keeps a backup
in `db/backups/` (at most one every 30 minutes, keeping the 20 most recent).
The first time it runs, it downloads sql.js into `js/vendor/` and the fonts into `css/fonts/`, so the app works offline.

**Backups:** Settings → Backup makes a copy of the database file alone, or of the database
and the covers together (a `.zip`). You can download it, keep it in `db/backups/manual/`, or send it
to an FTP server set up in `etc/server.ini` under `[ftp]`.
Covers are stored as `db/covers/<book number>.jpg`, so to move the library copy the whole `db/` folder.

**Several databases:** like the File Manager app, the databases are listed in
`etc/databases.json` (alias, folder, database file) and the open one is `[data] active` in
`etc/server.ini`. Switch with the menu in the top bar, and add, rename or remove them in **Settings → Databases**:
choose an existing file or a new one, and if it has no Library tables they are created from
`etc/schema.sql`. Each database keeps its own `covers/` and `backups/` inside its folder.

**Languages:** the screens are in Portuguese (pt-PT) or English (en-GB). Switch with the PT/EN
button in the top bar. The texts are in `etc/lang/pt-PT.js` and `etc/lang/en-GB.js`; correct them
in **Settings → Translation** (needs the server) or by editing those files. Each save keeps the
previous version as `.js.bak`.

**Moving books between libraries:** tick books in Collection and press **Export selected**.
This saves a `.zip` package with the books and their covers. In the other library, use
**Settings → Import package…**. Imported books get new numbers, and books whose ISBN is already
there can be skipped, updated or added anyway.

**Without the server:** double-click `index.html`. The first time, choose the file
`db/books_producao.sqlite3`. Changes are kept in the browser. To get an updated file,
use **Settings → Export database**.

## Folders

| Folder / file | Contents |
|---|---|
| `index.html` | Collection: search, filters, editing |
| `stats.html` | Statistics |
| `tables.html` | Lists (authors, types, publishers, tags…): rename, merge, delete |
| `settings.html` | Preferences, import and export |
| `etc/config.js` | General settings (database file, save mode, CSV, locale) |
| `etc/fields.js` | Form fields and labels, grid columns, filters and lists |
| `etc/server.ini` | Local server settings (active database, port, backups, FTP server) |
| `etc/databases.json` | The list of databases (created on the first start) |
| `etc/schema.sql` | Library tables, used to set up new databases |
| `etc/lang/` | Screen texts: `pt-PT.js` (Portuguese), `en-GB.js` (English) |
| `css/` | Styles. The web fonts (Oswald, Fira Sans) go in `css/fonts/` |
| `js/` | Application code. sql.js goes in `js/vendor/` |
| `db/` | Database and backups |
| `server.py` | Optional local server (Python 3 standard library only) |

## Shortcuts

- `/`: search
- `Ctrl/⌘+N`: new book
- `Ctrl/⌘+S`: save (in the editor)
- `Alt+←` and `Alt+→`: previous and next book (in the editor)
- `Esc`: close the editor
