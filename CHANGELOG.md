# Changes

The version is in `js/version.js`. First number: big changes; second: new features; third: corrections and small changes.

## 1.6.0 (26-12-2026)

- ePub, Approved: "Common data", which changes the books of the selected files, and "Fill from wook.pt", which works as in a paper book
- Collection, Columns: tags, in small text; the title is no longer in the list of choices, because it is always shown
- The menu says "Manage eBooks" (Gestão EBOOKs) instead of "ePub"
- User guide in Portuguese and English: docs/manual.html

## 1.5.0 (26-12-2026)

- One Gabo for all: the same folder works on Mac, Windows and Linux, also on an external disk used by all of them. What is kept as /Volumes/DISK/… is found as E:\… on Windows, and the other way round
- One package, gabo.zip, instead of gabo-windows.zip

## 1.4.1 (26-12-2026)

- Save ePubs: "-" in a list joins the one before to the one after ("09 - Title") instead of making another folder; the numbers in the series and in the collection have zeros before them

## 1.4.0 (26-12-2026)

- Save ePubs: the structure on the disk is made with five folders and the name of the file, with the first three files shown as they will be; it can be added to the models, and made the default
- The questions are asked in Gabo's own windows, not in the browser's ("127.0.0.1 says…"). Only closing the tab with changes not saved still uses the browser's, which can't be replaced

## 1.3.4 (26-12-2026)

- Fields with a list, in every page: while typing, the first match is highlighted, and Tab fills the field with it (or with the one chosen with the arrows) and goes to the next. Esc closes the list and keeps what was typed

## 1.3.3 (26-12-2026)

- ePub, data of a file in the buffer: First, Previous, Next and Last, with the same keys as in the book window; "Close" instead of "Cancel", which asks when there are changes that were not saved
- The lists (series, collection, author, publisher, type…) also offer what was typed in other files of the buffer

## 1.3.2 (26-12-2026)

- Save ePubs as PDF: the page size, A5, A4 or Letter

## 1.3.1 (26-12-2026)

- Save ePubs: as ePub, or converted to PDF (needs WeasyPrint, as before)

## 1.3.0 (26-12-2026)

- Collection: "Save ePubs", when the list has ePubs: copies them to a folder, with one of the patterns for the sub-folders and names. Only the files, no .zip and no JSON

## 1.2.3 (26-12-2026)

- Collection: the X of the search also unticks the books, so that they do not go in the next export

## 1.2.2 (26-12-2026)

- ePub: Approve works again (since 1.2.0 it gave "splitTags is not defined"; nothing was lost)

## 1.2.1 (25-12-2026)

- ePub, Common data: "Apply to all (n)" instead of "Save", which did the same but did not say so

## 1.2.0 (25-12-2026)

Export and import made simple: one of each.

- Collection → Export Data: the ticked books, or the whole list; always everything (data, covers, digital files, shelves and lists) in one .zip with gabo.json, called {database}_{author}
- Settings → Import Data: adds one or several of those .zip, or the unpacked folder, to the open database, with the check for repeated books. The digital files are copied to its files folder
- For a whole database: all the list, Export Data, create a new database, Import Data
- What earlier versions exported can still be imported
- Gone: Export everything, Import whole database, the other kinds of export (new database, only files, PDF, SQLite, CSV, JSON, TAB, SQL) and the patterns for the name
- "Import database" is now "Restore a backup", in Backup

## 1.1.3 (25-12-2026)

- Book window: the full path of the digital file, on the left of the line with the date of the last change

## 1.1.2 (25-12-2026)

- ePub, data of a file in the buffer: "Apply to all", to write the fields you choose in all the files of the list, or the selected ones

## 1.1.1 (25-12-2026)

- Import whole database also takes the folders made with "Folder with the digital files" (gabo.json), and makes a new database from them
- Export of a filter: "New database" is the first choice; "Folder with the digital files" is now "Digital books to add to another database"

## 1.1.0 (25-12-2026)

- Digital books (EPUB, PDF, documents): buffer, common data, copies in a folder, network share or FTP, or files kept where they are
- Own file selector, with several files, favourites, new folders and delete to the Trash
- Export of a filter: new database, folder with the digital files, only the files, as PDF, data and covers; names from a pattern
- Whole database to a folder, and from it on another place or computer
- Import of several packages at once, with the repeated books recognised also without ISBN
- Wizard to create a database; Settings in clearer sections
- Lists with the total of digital books; replace in titles; arrows to go from book to book
- The version in the top bar, with a warning when the server has to be restarted

## 1.0

- First version
