# Gabo - Gestão de Coleções

Manage a collection of books, magazines and e-books in the browser, or as a Windows app.
Plain HTML, CSS and JavaScript on a SQLite database (read with [sql.js](https://sql.js.org)); the
local server is plain Python with nothing else to install.

*"Gabo" is a tribute to Gabriel García Márquez.*

**Website:** <https://stargliderdev.github.io/gabo/> · **User guide (PT / EN):**
<https://stargliderdev.github.io/gabo/manual.html>, also in `docs/manual.html`

![The collection](docs/screenshots/collection.png)

## Features

**Collection**
- Compact, sortable table; choose the columns
- Search with "Search in" boxes (title, author, tags, other fields); the ISBN is always searched
- Click an author, type, location, series, collection, year or tag to see only those books
- The last filter is remembered, per database
- Select several books to edit, delete, export or print them together

**Book record**
- Tabs: General, Edition, Copy, Tags, Synopsis, Observations
- Suggestion lists for author, type, publisher, location, dimensions…
- ISBN-10/13 validation, title case, default values for new books
- First / previous / next / last; Save, Save and next, Save and close; Duplicate
- Asks before losing unsaved changes
- Link to the author's Wikipedia page, and "All the books by this author"

**Digital books, magazines and documents (page Manage eBooks)**
- EPUB, MOBI, AZW3, PDF, DOCX, DOC, ODT, RTF, TXT and DjVu; choose files or a whole folder
- Title, author, year, ISBN, series and cover are read from the file when it has them
- The files wait in a buffer: fill in the common data of many at once, then approve them
- Approved files are copied, with a new name (`{type}/{author}/{serie} - {title}`; choose another
  in Settings → ePub), to a folder, a network share or an FTP server, and each copy is read back and compared
- The original files are only read, never changed
- Or no copies at all: the files stay where they are and are opened from there
- Approved ones: change the common data of many at once, or fill in a book from wook.pt
- Find and replace in the titles of many books at once, only in the database
- Each one becomes a new book of the collection; in Common data you can choose to add the file to the digital book with
  the same ISBN, or title and author; if you also have it on paper there is a warning, and the two stay apart;
  the collection can show only the physical or the digital ones, and opens the files in the
  computer's own program for them (from another computer on the network, the browser gets the file)
- The copies are not part of the database backups

**wook.pt and covers**
- New book from an ISBN or a wook.pt link, with the fields filled in
- "Fill from wook.pt" completes only the empty fields; subjects become tags
- Open the book's page on wook.pt; search the web by title and author
- Covers downloaded from wook.pt, or dragged onto the cover box from a file or a web page;
  scaled down and stored as `covers/<number>.jpg` next to the database

**Storage map, statistics and lists**
- One bar per bookcase, each shelf in its own colour; occupation in mm from the dimensions
- Statistics, and lists (authors, locations, publishers, tags…) to rename, merge or drill into

**Printing and PDF**
- Print the filtered list or the selection: choose and order the columns, portrait or landscape,
  text size, A4 preview
- "Save PDF" straight away, without the print window

**Export and import**
- **Collection → Export Data**: the ticked books, or the whole list; always everything they have (data, covers, digital files,
  shelves and lists) in one `.zip` called `{database}_{author}`, with the data in `gabo.json`
- **Collection → Save ePubs** (when the list has ePubs): only the ePub files, copied to a folder with the structure you
  build from five lists (author, series, number…; "-" joins two of them) and can keep as a model, or converted to PDF (A5, A4 or
  Letter) with `epub2pdf.py` (it needs `pip install weasyprint lxml`, and pango)
- **Settings → Import Data**: adds one or several of those `.zip`, or the unpacked folder, to the open database, with a check
  for repeated books; the digital files are copied to its files folder
- A whole database: show all, Export Data, create a new database, Import Data

**Backups**
- A top-bar button that flashes when there are changes without a backup
- Per database: local folder, FTP/FTPS server, or both
- Scheduled backups every day or every week (only if something changed)
- Optional automatic copy before saving; the newest 20 are kept
- Database file alone or with the covers (`.zip`)

**Everything else**
- Several databases, switched from the top bar; create or open them with the built-in file selector
- File selector with drives, favourites, a name filter (`A01, A02`, `*.db`, ◀ ▶ for the next number), sorting and
  new folders, and deleting files and folders (to the Trash, only on the computer that runs the server); also used for the backup folder and the exports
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
| ![Digital books](docs/screenshots/ebooks-buffer.png) | ![Save ePubs](docs/screenshots/save-epubs.png) |
| Digital books in the buffer | Saving ePubs to a folder |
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
git clone https://github.com/stargliderdev/gabo.git
cd gabo
python3 server.py
```

The browser opens at `http://127.0.0.1:8765`.

**The same folder on Mac and Windows:** there is only one Gabo. Keep the folder on an external disk (exFAT, which both can
write) with the databases and the digital files on that disk too, and start it with `start.command` on the Mac and `start.bat`
on Windows. The disk has another name on each one (`/Volumes/DISK`, `E:\`); Gabo finds the files in both. Use it on one
computer at a time.

**First start:** an empty library is created in `db/books.sqlite3`. For another one: **Settings →
Database management → Create a new database…** (name, file name, place; it makes the folder with the file, `covers/` and
`backups/`). To use one you already have: **Add a database that already exists**, there too. Settings live in `etc/server.ini`, made from
`etc/server.default.ini` on the first start.

**From other computers:** in `etc/server.ini` set `host = 0.0.0.0` and a `password`, then open
`http://<this computer>:8765` on the other computer.

**Updating:** replace the application files and restart the server. Keep `db/`,
`etc/server.ini`, `etc/databases.json`, `etc/state.json` and `etc/file_selector.json`: they are your data and settings.

## Windows desktop app

`Gabo.exe` opens Gabo in its own window, with no browser and no Python to install. It uses
Microsoft Edge WebView2, which comes with Windows 10 and 11. The data stays next to `Gabo.exe`
(`db/`, `etc/`), so the folder can be copied to another computer or a USB stick.

- **Download:** Releases → `Gabo-windows.zip`, when one is published; unzip and double-click `Gabo.exe`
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
| `digital.html`, `digital.py` | Digital books: reading and copying the files |
| `file_storage.py`, `shares.py` | FTP servers and network shares for the digital books |
| `exchange.py` | Export and import (`.zip` with everything) |
| `to_pdf.py`, `epub2pdf.py` | ePub to PDF |
| `places.py` | The same paths on Mac, Windows and Linux |
| `trash.py` | Deleting files to the Trash |
| `etc/config.js` | General settings (name, language, theme, web search) |
| `etc/fields.js` | Form fields and labels, grid columns and lists |
| `etc/server.default.ini` | Default server settings, copied to `etc/server.ini` |
| `etc/schema.sql` | Library tables, used to set up new databases |
| `etc/lang/` | Screen texts: `pt-PT.js`, `en-GB.js` |
| `css/`, `js/`, `img/` | Styles, application code, logo |
| `desktop/` | Windows desktop app: `gabo_desktop.py`, `build_windows.bat`, icon |
| `docs/` | Project web page, user guide and screenshots |
| `db/` | Your databases, covers and backups (not in the repository) |

The version is in `js/version.js`; what changed in each one is in [CHANGELOG.md](CHANGELOG.md).

## Shortcuts

- `/`: search
- `Ctrl/⌘+N`: new book
- In the book record: `Ctrl/⌘+S` save, `Ctrl/⌘+Enter` save and close, `Alt+Enter` save and next,
  `←` / `→` previous / next (`Alt+←` / `Alt+→` while typing in a field), `Alt+Home` / `Alt+End` first / last, `Esc` close
- In a list with suggestions: `Tab` takes the highlighted value and goes to the next field, `Esc` keeps what you typed
