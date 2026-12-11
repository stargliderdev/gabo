# Gabo - Gestão de Coleções

Manage a collection of books and magazines in the browser, or as a Windows app.
Plain HTML, CSS and JavaScript on a SQLite database (read with [sql.js](https://sql.js.org)); the
local server is plain Python with nothing else to install.

*"Gabo" is a tribute to Gabriel García Márquez.*

**Website:** the `docs/` folder holds the project page (GitHub Pages: Settings → Pages → Deploy
from branch → `main` / `docs`).

![The collection](docs/screenshots/collection.png)

## Features

**Collection**
- Compact, sortable table; choose the columns
- Search with "Search in" boxes (title, author, tags, other fields); the ISBN is always searched
- Click an author, type, location, series, collection or year to see only those books
- The last filter is remembered, per database
- Select several books to edit, delete, export or print them together

**Book record**
- Tabs: General, Edition, Copy, Tags, Synopsis, Observations
- Suggestion lists for author, type, publisher, location, dimensions…
- ISBN-10/13 validation, title case, default values for new books
- First / previous / next / last; Save, Save and next, Save and close; Duplicate
- Asks before losing unsaved changes
- Link to the author's Wikipedia page, and "All the books by this author"

**wook.pt and covers**
- New book from an ISBN or a wook.pt link, with the fields filled in
- "Fill from wook.pt" completes only the empty fields; subjects become tags
- Open the book's page on wook.pt; search the web by title and author
- Covers downloaded from wook.pt, or dragged onto the cover box from a file or a web page;
  scaled down and stored as `covers/<number>.jpg` next to the database

**Storage map, statistics and lists**
- One bar per bookcase, each shelf in its own colour; occupation in mm from the dimensions
- Statistics, and lists (authors, locations, publishers, tags…) to rename, merge or drill into

**Printing, PDF and export**
- Print the filtered list or the selection: choose and order the columns, portrait or landscape,
  text size, A4 preview
- "Save PDF" straight away, without the print window
- Export as SQLite, CSV, JSON, TAB or SQL; export packages (books + covers) for another database

**Backups**
- A top-bar button that flashes when there are changes without a backup
- Per database: local folder, FTP/FTPS server, or both
- Scheduled backups every day or every week (only if something changed)
- Optional automatic copy before saving; the newest 20 are kept
- Database file alone or with the covers (`.zip`)

**Everything else**
- Several databases, switched from the top bar; create or open them with the built-in file browser
- macOS, Windows and Linux; a desktop app for Windows 10/11 (no browser needed)
- Use it from other computers on the network, with an optional password
- Works offline (sql.js and the fonts are downloaded on the first start)
- Dark and light themes; Portuguese and English, with a translation editor
- Status bar for messages; ⏻ button to stop the server

## Screenshots

| | |
|---|---|
| ![Book record](docs/screenshots/book-form.png) | ![Printing](docs/screenshots/print.png) |
| Book record | Printing with preview and PDF |
| ![Storage map](docs/screenshots/storage.png) | ![Backups](docs/screenshots/settings-backup.png) |
| Storage map | Backups |
| ![Statistics](docs/screenshots/statistics.png) | ![Light theme](docs/screenshots/collection-light.png) |
| Statistics | Light theme |

## Installation

You need **Python 3.9 or later** and a current browser (Firefox, Chrome, Edge or Safari).

**macOS:** download the code (**Code → Download ZIP**) and unzip it, e.g. into `~/gabo`.
Double-click `start.command` (the first time, if macOS refuses: right-click → **Open**).

**Windows 10/11:** install Python from [python.org](https://www.python.org/downloads/), ticking
**Add python.exe to PATH**. Unzip the code and double-click `start.bat`. Or use the desktop app below.

**Linux / Raspberry Pi / NAS:**

```bash
git clone https://github.com/<user>/gabo.git
cd gabo
python3 server.py
```

The browser opens at `http://127.0.0.1:8765`.

**First start:** an empty library is created in `db/books.sqlite3`. To use a database you already
have: **Settings → Databases → Choose file…**. Settings live in `etc/server.ini`, made from
`etc/server.default.ini` on the first start.

**From other computers:** in `etc/server.ini` set `host = 0.0.0.0` and a `password`, then open
`http://<this computer>:8765` on the other computer.

**Updating:** replace the application files and restart the server. Keep `db/`,
`etc/server.ini`, `etc/databases.json` and `etc/state.json`: they are your data and settings.

## Windows desktop app

`Gabo.exe` opens Gabo in its own window, with no browser and no Python to install. It uses
Microsoft Edge WebView2, which comes with Windows 10 and 11. The data stays next to `Gabo.exe`
(`db/`, `etc/`), so the folder can be copied to another computer or a USB stick.

- **Download:** Releases → `Gabo-windows.zip`; unzip and double-click `Gabo.exe`
  (if SmartScreen warns: **More info → Run anyway**).
- **Build it on GitHub:** **Actions → Windows app → Run workflow**; the zip is under "Artifacts".
  Pushing a tag such as `v1.0` also publishes it in Releases.
- **Build it on Windows:** with Python installed, double-click `desktop\build_windows.bat`.
- **Run from the source** (any system): `pip install pywebview`, then `python desktop/gabo_desktop.py`.

## Folders

| Folder / file | Contents |
|---|---|
| `index.html` | Collection: search, editing, printing |
| `stats.html` | Statistics |
| `storage.html` | Storage map |
| `tables.html` | Lists (authors, types, publishers, tags…): rename, merge, delete |
| `settings.html` | Backups, databases, export and import, translation |
| `server.py` | Local server (Python standard library only) |
| `etc/config.js` | General settings (name, language, theme, web search) |
| `etc/fields.js` | Form fields and labels, grid columns and lists |
| `etc/server.default.ini` | Default server settings, copied to `etc/server.ini` |
| `etc/schema.sql` | Library tables, used to set up new databases |
| `etc/lang/` | Screen texts: `pt-PT.js`, `en-GB.js` |
| `css/`, `js/`, `img/` | Styles, application code, logo |
| `desktop/` | Windows desktop app: `gabo_desktop.py`, `build_windows.bat`, icon |
| `docs/` | Project web page and screenshots |
| `db/` | Your databases, covers and backups (not in the repository) |

## Shortcuts

- `/`: search
- `Ctrl/⌘+N`: new book
- In the book record: `Ctrl/⌘+S` save, `Ctrl/⌘+Enter` save and close, `Alt+Enter` save and next,
  `Alt+←` / `Alt+→` previous / next, `Alt+Home` / `Alt+End` first / last, `Esc` close
