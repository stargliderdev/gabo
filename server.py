#!/usr/bin/env python3
"""
Library - local server (optional).

Serves the application at http://127.0.0.1:8765 and writes changes directly
to the file in db/, with automatic backups in db/backups/.
Uses only the Python 3 standard library. Settings in etc/server.ini.

    python3 server.py
"""
import base64
import configparser
import hmac
import ftplib
import sqlite3
import subprocess
import unicodedata
import zipfile
import html
import re
import http.server
import json
import os
import shutil
import sys
import threading
import time
import urllib.parse
import urllib.request
import webbrowser
from datetime import datetime, timedelta
from pathlib import Path

import digital
import exchange
import places
import to_pdf
import trash

# the application folder: next to server.py, or next to the executable of a packaged build
# (Library.exe / Library), so the pages, etc/ and db/ always live beside the program
FROZEN = getattr(sys, "frozen", False)
ROOT = os.path.dirname(os.path.abspath(sys.executable if FROZEN else __file__))
if FROZEN and sys.platform == "darwin" and ".app/Contents/MacOS" in ROOT:
    ROOT = os.path.abspath(os.path.join(ROOT, "..", "..", ".."))   # Library.app: the folder holding it


def read_version():
    """The version in js/version.js, when the server starts."""
    try:
        with open(os.path.join(ROOT, "js", "version.js"), encoding="utf-8") as f:
            return re.search(r'GABO_VERSION = "([\w.-]+)"', f.read()).group(1)
    except (OSError, AttributeError):
        return "?"


VERSION = read_version()

INI = os.path.join(ROOT, "etc", "server.ini")
# a new installation: start from the shipped defaults (an update never overwrites the user's server.ini)
if not os.path.exists(INI) and os.path.exists(os.path.join(ROOT, "etc", "server.default.ini")):
    try:
        shutil.copyfile(os.path.join(ROOT, "etc", "server.default.ini"), INI)
    except OSError:
        pass

cfg = configparser.ConfigParser()
cfg.read_dict({
    "server": {"host": "127.0.0.1", "port": "8765", "open_browser": "yes", "password": ""},
    "data": {"active": ""},
    "database": {"dir": "db", "keep_backups": "20", "backup_every_minutes": "30"},
    "sqljs": {"version": "1.10.3", "auto_download": "yes"},
    "ftp": {"host": "", "port": "21", "user": "", "password": "", "dir": "/", "tls": "no", "passive": "yes"},
})
cfg.read(INI, encoding="utf-8")

# environment variables win over server.ini (used by the Docker image)
HOST = os.environ.get("LIBRARY_HOST") or cfg.get("server", "host")
PORT = int(os.environ.get("LIBRARY_PORT") or cfg.get("server", "port"))
OPEN_BROWSER = (os.environ.get("LIBRARY_OPEN_BROWSER") or cfg.get("server", "open_browser")).strip().lower() in ("1", "yes", "true", "on")
# when set, the browser asks for it (any user name): needed when the server is open to the network
PASSWORD = os.environ.get("LIBRARY_PASSWORD") or cfg.get("server", "password")
# folder of the active database; its covers/, backups/ and backups/manual/ live inside it.
# Set by activate() from etc/databases.json.
DB_DIR = os.path.join(ROOT, cfg.get("database", "dir"))
BACKUP_DIR = os.path.join(DB_DIR, "backups")
MANUAL_BACKUP_DIR = os.path.join(BACKUP_DIR, "manual")
KEEP = cfg.getint("database", "keep_backups")
BACKUP_EVERY = cfg.getfloat("database", "backup_every_minutes") * 60
SQLJS_VERSION = cfg.get("sqljs", "version")
SQLJS_DOWNLOAD = cfg.getboolean("sqljs", "auto_download")

SQLITE_MAGIC = b"SQLite format 3\x00"
EXTENSIONS = (".sqlite3", ".sqlite", ".db")
MAX_UPLOAD = 512 * 1024 * 1024

lock = threading.Lock()

_os_replace = os.replace


def safe_replace(src, dst, tries=20):
    """os.replace that retries on Windows, where a file that another program (antivirus, OneDrive,
    a database viewer…) has open for a moment cannot be replaced."""
    for i in range(tries):
        try:
            return _os_replace(src, dst)
        except PermissionError:
            if i == tries - 1:
                raise PermissionError(f"cannot replace {dst}: the file is open in another program "
                                      "(close it, or pause the antivirus / cloud sync for that folder)")
            time.sleep(0.15)


os.replace = safe_replace


# Windows consoles may not show every character: never crash on a print
for _stream in (sys.stdout, sys.stderr):
    try:
        _stream.reconfigure(errors="replace")
    except Exception:
        pass
last_backup = {}


# ---------- databases (etc/databases.json), like the File Manager app ----------

DBLIST = os.path.join(ROOT, "etc", "databases.json")
DBLIST_HELP = ("One entry per database. alias = the name shown in the app; folder = its data folder "
               "(relative to the application folder, or a full path); database = the .sqlite3 file inside it. "
               "Covers go in <folder>/covers and backups in <folder>/backups, unless \"backup\" says otherwise "
               "(Settings -> Backup: target local/ftp/both, folder, ftp). The active database is "
               "[data] active in etc/server.ini. On Windows write paths with / (C:/Users/me/books).")
ACTIVE = {"alias": "", "file": "", "folder": ""}




def resolve_folder(folder):
    """Folder from databases.json -> full path on this computer. "~" is the home folder, so a list
    made on a Mac (/Users/me/..., /Volumes/DISK/...) also works on Windows (C:\\Users\\me\\..., E:\\...) and the other way round."""
    raw = (folder or "").strip()
    folder = os.path.expanduser(raw) or "."
    full = os.path.normpath(folder if os.path.isabs(folder) else os.path.join(ROOT, folder))
    other = raw if os.path.exists(full) else places.here(raw)        # another disk, or another home folder
    return other if other != raw else full


def load_databases():
    if os.path.exists(DBLIST):
        with open(DBLIST, encoding="utf-8") as f:
            data = json.load(f)
    else:
        # first run: list the database already in db/
        folder = cfg.get("database", "dir")
        found = sorted(f for f in os.listdir(resolve_folder(folder)) if f.lower().endswith(EXTENSIONS) and not f.startswith(".")) \
            if os.path.isdir(resolve_folder(folder)) else []
        data = {"databases": [{"alias": "Books", "folder": folder, "database": found[0] if found else "books.sqlite3"}]}
        save_databases(data)
        if not found:   # a new installation: start with an empty library
            path = os.path.join(resolve_folder(folder), "books.sqlite3")
            try:
                init_structure(path)
                print(f"  new empty library: {show_path(path)}")
            except Exception as e:
                print(f"  could not create {path} ({e})")
    data.setdefault("databases", [])
    return data


# ---------- small state kept by the server: the last filter of each database ----------
# (etc/state.json, keyed by the database file: saving it does not rewrite the database, so
# changing the filter is instant, works while the tab closes, and never clashes with other PCs)
STATE = os.path.join(ROOT, "etc", "state.json")
state_lock = threading.Lock()


def state_key(file):
    """Key of a database in etc/state.json: relative to the application folder when it is inside
    it, so renaming or moving the whole folder keeps the last filter and the backup state."""
    full = os.path.abspath(file)
    rel = os.path.relpath(full, ROOT) if os.path.splitdrive(full)[0] == os.path.splitdrive(ROOT)[0] else ""
    key = rel if rel and not rel.startswith("..") else full
    return os.path.normcase(key).replace("\\", "/")


def load_state():
    try:
        with open(STATE, encoding="utf-8") as f:
            return json.load(f)
    except (OSError, ValueError):
        return {}


def last_filter(file):
    return load_state().get("lastFilter", {}).get(state_key(file))


def set_last_filter(file, value):
    with state_lock:
        st = load_state()
        st.setdefault("lastFilter", {})[state_key(file)] = value
        with open(STATE + ".tmp", "w", encoding="utf-8") as f:
            json.dump(st, f, ensure_ascii=False, indent=1)
        os.replace(STATE + ".tmp", STATE)


def backup_pending(file):
    """True when the database changed after its last backup made by hand (Settings or the top-bar
    button). The first time a database is seen, now counts as backed up."""
    key = state_key(file)
    try:
        mtime = os.path.getmtime(file)
    except OSError:
        return False
    last = load_state().get("lastBackup", {}).get(key)
    if last is None:
        mark_backup(file, mtime)
        return False
    return mtime > last + 1


def mark_backup(file, when=None):
    with state_lock:
        st = load_state()
        st.setdefault("lastBackup", {})[state_key(file)] = when or time.time()
        with open(STATE + ".tmp", "w", encoding="utf-8") as f:
            json.dump(st, f, ensure_ascii=False, indent=1)
        os.replace(STATE + ".tmp", STATE)


def save_databases(data):
    out = {"_help": DBLIST_HELP, "databases": data.get("databases", [])}
    with open(DBLIST + ".tmp", "w", encoding="utf-8") as f:
        json.dump(out, f, ensure_ascii=False, indent=2)
    os.replace(DBLIST + ".tmp", DBLIST)


def entry_paths(e):
    folder = resolve_folder(e.get("folder"))
    return folder, os.path.join(folder, e.get("database") or "")


# ---------- backup settings per database (the "backup" entry in databases.json) ----------
#   "backup": {"target": "local" | "ftp" | "both",       where the automatic backups go
#              "folder": "~/Backups/books",              local backup folder (default <folder>/backups)
#              "ftp": {"host": …, "port": …, "user": …,   this database's FTP server; missing = the
#                      "password": …, "dir": …, "tls": …, shared [ftp] of etc/server.ini
#                      "passive": …}}

TARGETS = ("local", "ftp", "both")
FTP_KEYS = ("host", "port", "user", "password", "dir", "tls", "passive")
backup_status = {}      # alias -> {"time", "ok", "message"} of the last automatic FTP upload


def backup_folder(e):
    b = e.get("backup") or {}
    return resolve_folder(b["folder"]) if b.get("folder") else os.path.join(entry_paths(e)[0], "backups")


def active_entry():
    return next((d for d in load_databases()["databases"] if d.get("alias") == ACTIVE["alias"]), {})


def backup_target(e=None):
    t = ((e if e is not None else active_entry()).get("backup") or {}).get("target", "local")
    return t if t in TARGETS else "local"


def set_ini_active(alias):
    """Write [data] active = alias into etc/server.ini, keeping its comments."""
    try:
        with open(INI, encoding="utf-8") as f:
            text = f.read()
    except OSError:
        text = ""
    line = f"active = {alias}"
    if re.search(r"(?m)^\[data\]", text):
        if re.search(r"(?ms)^\[data\][^\[]*?^active\s*=.*?$", text):
            text = re.sub(r"(?ms)(^\[data\][^\[]*?)^active\s*=.*?$", lambda m: m.group(1) + line, text, count=1)
        else:
            text = re.sub(r"(?m)^\[data\]\s*$", "[data]\n" + line, text, count=1)
    else:
        text = ("[data]\n; alias of the database to open (the databases are listed in etc/databases.json)\n"
                f"{line}\n\n") + text
    with open(INI + ".tmp", "w", encoding="utf-8") as f:
        f.write(text)
    os.replace(INI + ".tmp", INI)


def activate(alias=None, save=True):
    """Make a database the active one (folders for covers, backups and imports follow it)."""
    global DB_DIR, BACKUP_DIR, MANUAL_BACKUP_DIR
    dbs = load_databases()["databases"]
    if not dbs:
        raise ValueError("no databases in etc/databases.json")
    e = next((d for d in dbs if d.get("alias") == alias), None) if alias else None
    if e is None:
        if alias and save:
            raise ValueError(f'no database called "{alias}"')
        e = dbs[0]
    folder, file = entry_paths(e)
    DB_DIR = folder
    BACKUP_DIR = backup_folder(e)
    MANUAL_BACKUP_DIR = os.path.join(BACKUP_DIR, "manual")
    ACTIVE.update({"alias": e.get("alias", ""), "file": file, "folder": folder})
    if save:
        set_ini_active(ACTIVE["alias"])
    return ACTIVE


def database_list():
    out = []
    for d in load_databases()["databases"]:
        folder, file = entry_paths(d)
        info = {k: v for k, v in d.items() if k != "backup"}     # never send the FTP password
        t = backup_target(d)
        ftp = ftp_settings(d)
        info.update({"path": show_path(file), "exists": os.path.exists(file), "active": d.get("alias") == ACTIVE["alias"],
                     "size": os.path.getsize(file) if os.path.exists(file) else 0, "books": None,
                     "backupTarget": t, "backupFolder": show_path(backup_folder(d)),
                     "backupFtp": ftp["host"] and ftp_where(ftp)})
        if info["exists"]:
            try:
                c = sqlite3.connect(f"file:{file}?mode=ro", uri=True)
                info["books"] = c.execute("SELECT count(*) FROM books").fetchone()[0]
                c.close()
            except sqlite3.Error:
                pass
        out.append(info)
    return out


SCHEMA = os.path.join(ROOT, "etc", "schema.sql")
SHORT_LISTS = {"types": "ty_name", "status": "status_name", "languages": "language_name", "covers": "cover_name",
               "conditions": "condition_name", "classifications": "classification_name", "words": "word_value"}


def library_tables(path):
    """None if not an SQLite file; else the set of its table names (empty for a new/empty file)."""
    if not os.path.exists(path) or os.path.getsize(path) == 0:
        return set()
    with open(path, "rb") as f:
        if not f.read(16).startswith(SQLITE_MAGIC):
            return None
    c = sqlite3.connect(path)
    try:
        return {r[0] for r in c.execute("SELECT name FROM sqlite_master WHERE type='table'")}
    finally:
        c.close()


LAST_USED = ("LAST_STATUS", "LAST_LANGUAGE", "LAST_BINDING", "LAST_PUB_TYPE")      # what a new book starts with


def init_structure(path, lists=None):
    """Create the Library tables, indexes and triggers in a file (new, empty, or an SQLite file
    without them). Existing tables are left alone. The short lists: None = the usual ones and those of the open
    database; for a new file also "copy" = exactly those of the open database, or "empty" = none (only the small
    words of the titles stay: they are for the capital letters)."""
    os.makedirs(os.path.dirname(path), exist_ok=True)
    with open(SCHEMA, encoding="utf-8") as f:
        script = f.read()
    c = sqlite3.connect(path)
    try:
        c.executescript(script)
        src = ACTIVE.get("file")
        if lists == "empty" or (lists == "copy" and src and os.path.exists(src)):
            for table in SHORT_LISTS:
                if table != "words":
                    c.execute(f"DELETE FROM {table}")
            c.execute(f"DELETE FROM params WHERE param_key IN ({','.join('?' * len(LAST_USED))})", LAST_USED)
            c.commit()
        if lists == "empty":
            return
        if src and os.path.exists(src) and os.path.abspath(src) != os.path.abspath(path):
            c.execute("ATTACH DATABASE ? AS src", (src,))
            have = {r[0] for r in c.execute("SELECT name FROM src.sqlite_master WHERE type='table'")}
            for table, col in SHORT_LISTS.items():
                if table in have:
                    c.execute(f"INSERT OR IGNORE INTO main.{table} ({col}) "
                              f"SELECT {col} FROM src.{table} WHERE {col} <> '' AND {col} NOT IN (SELECT {col} FROM main.{table})")
            if lists == "copy" and "params" in have:
                c.execute("INSERT INTO main.params (param_key, param_data) SELECT param_key, param_data FROM src.params "
                          f"WHERE param_key IN ({','.join('?' * len(LAST_USED))}) GROUP BY param_key", LAST_USED)
            c.commit()
            c.execute("DETACH DATABASE src")
        c.commit()
    finally:
        c.close()


def pick_file(mode, start=""):
    """Native file dialog on this computer. mode "open": an existing file; "new": a new file name.
    Returns the chosen path, or "" if cancelled."""
    start = start if start and os.path.isdir(start) else ROOT
    if sys.platform == "darwin":
        # AppleScript dialog; "activate" brings it in front of the browser (no extra permission needed)
        loc = start.replace("\\", "\\\\").replace('"', '\\"')
        choose = ('choose file with prompt "Choose a Library database (.sqlite3)" default location loc' if mode == "open"
                  else 'choose file name with prompt "New Library database" default name "library.sqlite3" default location loc')
        script = [f'set loc to POSIX file "{loc}" as alias', "activate", f"set p to POSIX path of ({choose})", "return p"]
        args = ["osascript"]
        for line in script:
            args += ["-e", line]
        r = subprocess.run(args, capture_output=True, text=True, timeout=600)
        if r.returncode != 0 and "-128" not in r.stderr:   # -128 = the user pressed Cancel
            raise RuntimeError("the file dialog could not open: type the full path instead")
        return r.stdout.strip() if r.returncode == 0 else ""
    code = ("import sys, tkinter as tk, tkinter.filedialog as fd\n"
            "r = tk.Tk(); r.withdraw(); r.attributes('-topmost', True)\n"
            "t = [('SQLite database', '*.sqlite3 *.sqlite *.db'), ('All files', '*.*')]\n"
            f"p = fd.askopenfilename(title='Choose a Library database', filetypes=t, initialdir={start!r}) if {mode == 'open'!r} "
            f"else fd.asksaveasfilename(title='New Library database', filetypes=t, defaultextension='.sqlite3', "
            f"initialfile='library.sqlite3', initialdir={start!r})\n"
            "print(p or '')\n")
    if FROZEN:   # a packaged build has no Python to run the dialog: the in-page file browser is used
        raise RuntimeError("no file dialog available here: use Choose file… or type the full path")
    r = subprocess.run([sys.executable, "-c", code], capture_output=True, text=True, timeout=600)
    if r.returncode != 0:
        raise RuntimeError("no file dialog available here: type the full path instead")
    return r.stdout.strip()


def create_database(path):
    if os.path.exists(path):
        raise ValueError("that file already exists: add it instead of creating it")
    init_structure(path)


# ---------- file selector (js/file_selector.js): the folders of this computer ----------

SELECTOR = os.path.join(ROOT, "etc", "file_selector.json")     # favourites and the filters used before
SELECTOR_HISTORY = 15


class SelectorError(ValueError):
    """A message for the page: the text (translated there) and the values of its {words}."""

    def __init__(self, text, **values):
        super().__init__(text)
        self.values = values


def selector_store():
    try:
        with open(SELECTOR, encoding="utf-8") as f:
            data = json.load(f)
    except (OSError, ValueError):
        data = {}
    data = data if isinstance(data, dict) else {}
    return {k: [v for v in data.get(k) or [] if isinstance(v, str)] if isinstance(data.get(k), list) else []
            for k in ("favourites", "filters")}


def selector_keep(what, change):
    """Change one of the lists: change(list) -> the new list."""
    with state_lock:
        data = selector_store()
        data[what] = change(data[what])
        with open(SELECTOR + ".tmp", "w", encoding="utf-8") as f:
            json.dump(data, f, ensure_ascii=False, indent=2)
        os.replace(SELECTOR + ".tmp", SELECTOR)
    return data[what]


def user_folders():
    """[(kind, path)] of the desktop, documents and downloads folders, wherever the system has them
    (e.g. inside OneDrive on Windows)."""
    home = os.path.expanduser("~")
    found = {k: os.path.join(home, n) for k, n in (("desktop", "Desktop"), ("documents", "Documents"), ("downloads", "Downloads"))}
    try:
        if sys.platform == "win32":
            import winreg
            names = {"desktop": "Desktop", "documents": "Personal", "downloads": "{374DE290-123F-4565-9164-39C4925E467B}"}
            with winreg.OpenKey(winreg.HKEY_CURRENT_USER,
                                r"Software\Microsoft\Windows\CurrentVersion\Explorer\User Shell Folders") as key:
                for kind, name in names.items():
                    try:
                        found[kind] = os.path.expandvars(winreg.QueryValueEx(key, name)[0])
                    except OSError:
                        pass
        elif sys.platform != "darwin":
            with open(os.path.join(home, ".config", "user-dirs.dirs"), encoding="utf-8") as f:
                for m in re.finditer(r'^XDG_(DESKTOP|DOCUMENTS|DOWNLOAD)_DIR="(.*)"', f.read(), re.M):
                    kind = {"DESKTOP": "desktop", "DOCUMENTS": "documents", "DOWNLOAD": "downloads"}[m.group(1)]
                    found[kind] = m.group(2).replace("$HOME", home)
    except (OSError, UnicodeError):
        pass
    return [(k, os.path.normpath(p)) for k, p in found.items() if os.path.normpath(p) != os.path.normpath(home) and os.path.isdir(p)]


def drives():
    """[(name, path)] of the disks of this computer (they are not opened: a dead network drive is slow)."""
    def inside(folder):
        try:
            return [(n, os.path.join(folder, n)) for n in sorted(os.listdir(folder), key=str.lower) if not n.startswith(".")]
        except OSError:
            return []
    if sys.platform == "darwin":
        return inside("/Volumes")
    if sys.platform == "win32":
        import ctypes
        mask = ctypes.windll.kernel32.GetLogicalDrives()
        return [(f"{chr(65 + i)}:\\",) * 2 for i in range(26) if mask >> i & 1]
    return [("/", "/")] + inside("/media") + inside("/mnt")


def selector_places():
    out = [("favourite", os.path.basename(p.rstrip("\\/")) or p, p) for p in selector_store()["favourites"]]
    out += [("app", os.path.basename(ROOT), ROOT), ("home", "", os.path.expanduser("~"))]
    out += [(kind, os.path.basename(p), p) for kind, p in user_folders()]
    out += [("drive", name, p) for name, p in drives()]
    return [{"kind": k, "name": n, "path": p} for k, n, p in out]


def selector_folder(text, base=None, start=False):
    """The folder to show. start: the nearest one that exists (relative to the application folder);
    otherwise what was typed or clicked, which must exist (relative to the open folder, base)."""
    text = str(text or "").strip()
    if start:
        path = resolve_folder(text) if text else os.path.dirname(ACTIVE.get("file") or "") or ROOT
        while not os.path.isdir(path) and os.path.dirname(path) != path:
            path = os.path.dirname(path)
        return path
    if len(text) > 1 and text[0] == text[-1] and text[0] in "\"'":
        text = text[1:-1].strip()
    if re.match(r"smb://", text, re.I):
        raise SelectorError("Network shares: connect the share on this computer first, then choose it under the drives. "
                            "On Windows, type \\\\server\\share.")
    if re.fullmatch(r"[A-Za-z]:", text) and sys.platform == "win32":
        text += "\\"
    path = os.path.normpath(os.path.join(base or ROOT, os.path.expanduser(text)))
    if os.path.isfile(path):
        path = os.path.dirname(path)
    if not os.path.isdir(path):
        raise SelectorError("There is no folder:\n{path}", path=path)
    return path


def selector_name(name):
    name = str(name or "").strip()
    if not name or name in (".", "..") or re.search(r'[/\\:*?"<>|\x00-\x1f]', name):
        raise SelectorError('The name can\'t be empty or contain / \\ : * ? " < > |')
    return name


def list_folder(folder, kinds):
    """({name, dir, size, mtime}, problem) of what is in a folder; hidden ones are left out.
    kinds: only files with these endings (None = all)."""
    entries, problem = [], None
    try:
        with os.scandir(folder) as found:
            for e in found:
                if e.name.startswith("."):
                    continue
                try:
                    is_dir = e.is_dir()
                    if not is_dir and (not e.is_file() or (kinds and not e.name.lower().endswith(kinds))):
                        continue
                    st = e.stat()
                except OSError:
                    continue            # a broken link, or no permission
                entries.append({"name": e.name, "dir": is_dir, "size": None if is_dir else st.st_size, "mtime": st.st_mtime})
    except OSError as e:
        problem = {"text": e.strerror or str(e), "mac": sys.platform == "darwin" and isinstance(e, PermissionError)}
    return entries, problem


def same_name(path):
    """A path to compare with others: no links, and one form for the capitals and accents."""
    return unicodedata.normalize("NFC", os.path.realpath(path)).casefold()


def is_inside(path, folder):
    """Both from same_name. A folder is inside itself."""
    return path == folder or path.startswith(folder.rstrip("\\/") + os.sep)


def kept_paths():
    """What the file selector never deletes, nor a folder that has it inside: {path: why}."""
    out = {same_name(p): "This is a folder of the system or of your account." for p in
           [os.path.expanduser("~"), sys.prefix, *(p for _kind, p in user_folders()), *(p for _name, p in drives())]}
    out[same_name(ROOT)] = "Gabo itself is here."
    for e in load_databases()["databases"]:
        try:
            folder, file = entry_paths(e)
            own = [file, os.path.join(folder, "covers"), backup_folder(e)]
            copies = str((e.get("files") or {}).get("folder") or "")
            if copies and not digital.shares.is_smb(copies):
                own.append(resolve_folder(copies))
        except (ValueError, OSError, KeyError):
            continue
        out.update({same_name(p): "A database of Gabo, its covers, backups or digital books are here." for p in own})
    return out


def chosen_items(req):
    """The files and folders chosen to be deleted, checked: full paths."""
    folder = os.path.realpath(selector_folder(req.get("dir")))
    names = req.get("names")
    if not isinstance(names, list) or not names:
        raise ValueError("nothing chosen")
    kept, app, out = kept_paths(), same_name(ROOT), []
    for name in names:
        if not isinstance(name, str) or not name or name in (".", "..") or "\0" in name or os.path.basename(name) != name:
            raise ValueError("invalid name")
        path = os.path.join(folder, name)
        if not os.path.lexists(path):
            raise SelectorError("It is not there any more:\n{path}", path=path)
        # the link itself, not what it points to
        here = unicodedata.normalize("NFC", path).casefold()
        why = next((w for p, w in kept.items() if is_inside(p, here)), None)
        if not why and (os.path.dirname(folder) == folder or os.path.ismount(path)):
            why = "This is a folder of the system or of your account."
        if not why and is_inside(here, app) and not any(
                here != p and is_inside(here, p) for p in (same_name(os.path.join(ROOT, n)) for n in ("db", "tmp"))):
            why = "Gabo itself is here."
        if why:
            raise SelectorError(why + "\n{path}", path=path)
        out.append(path)
    return out


def books_using(paths):
    """How many digital books of the collections have their file in these paths."""
    wanted, n = [unicodedata.normalize("NFC", p).casefold() for p in paths], 0
    for e in load_databases()["databases"]:
        try:
            file = entry_paths(e)[1]
            if not os.path.isfile(file):
                continue
            s = e.get("files") or {}
            copies = str(s.get("folder") or "")
            root = resolve_folder(copies) if copies and digital.copies_target(s) != "ftp" and not digital.shares.is_smb(copies) else ""
            c = sqlite3.connect(Path(file).as_uri() + "?mode=ro", uri=True)
            try:
                rows = c.execute("SELECT file_source, COALESCE(file_stored, '') FROM files WHERE file_approved=1").fetchall()
            finally:
                c.close()
        except (sqlite3.Error, ValueError, OSError, KeyError):
            continue                        # no digital books in this one
        seen = {}
        for source, stored in rows:
            if stored and not root:
                continue
            folder, name = os.path.split(os.path.join(root, stored) if stored else places.here(source))
            if folder not in seen:
                seen[folder] = same_name(folder)
            path = os.path.join(seen[folder], unicodedata.normalize("NFC", name).casefold())
            n += any(is_inside(path, w) for w in wanted)
    return n


def file_selector(req, local=False):
    action = req.get("action")
    if action in ("delete-check", "delete"):
        if not local:                       # anyone on the network can open this page
            raise SelectorError("Files can only be deleted on the computer where Gabo is running.")
        paths = chosen_items(req)
        if action == "delete-check":
            files, folders, size, complete = trash.count(paths)
            return {"files": files, "folders": folders, "size": size, "complete": complete, "books": books_using(paths)}
        failed, gone = [], []
        for path in paths:
            try:
                trash.to_trash(path, bool(digital.shares.address_of(os.path.dirname(path))))
                gone.append(path)
                print(f"  to the Trash: {show_path(path)}")
            except OSError as e:
                failed.append({"name": os.path.basename(path), "error": e.strerror or str(e)})
        if any(f in gone for f in selector_store()["favourites"]):
            selector_keep("favourites", lambda kept: [f for f in kept if f not in gone])
        return {"deleted": len(gone), "failed": failed}
    if action == "list":
        folder = selector_folder(req.get("dir"), req.get("base"), bool(req.get("start")))
        kinds = {"all": None, "digital": digital.EXTENSIONS, "data": (".zip", exchange.HEAD, exchange.OLD_DATABASE)}.get(req.get("files"), EXTENSIONS)
        entries, problem = list_folder(folder, kinds)
        parent = os.path.dirname(folder)
        return {"dir": folder, "parent": parent if parent != folder else None, "sep": os.sep, "entries": entries,
                "problem": problem, "places": selector_places(), "filters": selector_store()["filters"], "canDelete": local}
    if action == "favourite":
        folder = str(req.get("dir") or "")
        if not os.path.isabs(folder):
            raise ValueError("a full path is needed")
        selector_keep("favourites", lambda kept: [f for f in kept if f != folder] + ([folder] if req.get("on") else []))
        return {"places": selector_places()}
    if action == "filter":
        text = str(req.get("text") or "").strip()[:200]
        return {"filters": selector_keep("filters", lambda kept: ([text] if text else []) + [f for f in kept if f != text][:SELECTOR_HISTORY - 1])}
    if action == "mkdir":
        path = os.path.join(selector_folder(req.get("dir")), selector_name(req.get("name")))
        try:
            os.mkdir(path)
        except OSError as e:
            raise SelectorError("The folder could not be made:\n{error}", error=e.strerror or str(e))
        return {"path": path}
    if action == "check":           # a folder that is still there, or with name: where a new database file goes
        folder = selector_folder(req.get("dir"))
        if "name" not in req:
            return {"path": folder}
        name = selector_name(req["name"])
        path = os.path.join(folder, name if name.lower().endswith(EXTENSIONS) else name + ".sqlite3")
        if os.path.isdir(path):
            raise SelectorError("There is a folder with this name:\n{path}", path=path)
        return {"path": path, "exists": os.path.exists(path)}
    raise ValueError("unknown action")


# ---------- digital books, magazines and documents (digital.html, digital.py) ----------
#   "files" entry of a database in databases.json: where the copies go and how they are named
#   {"target": "folder" | "ftp" | "keep" (no copies: the files stay where they are), "folder": "~/Books" or "smb://server/Share/Books",
#    "ftp": {host, port, user, password, dir, tls, trust}, "pattern": "{type}/{author}/{title}"}
# The records (table files) are in the database and are written by the page, as everything else there.

DIGITAL_FTP = ("host", "port", "user", "password", "dir", "tls", "trust")
DIGITAL_COVERS = os.path.join(ROOT, "tmp", "digital")
digital_covers = digital.Covers(DIGITAL_COVERS)


def digital_settings():
    return active_entry().get("files") or {}


def digital_info():
    """The settings, for the page: never the password."""
    s = digital_settings()
    ftp = s.get("ftp") or {}
    return {"target": s.get("target") or "folder", "folder": s.get("folder") or "", "copies": digital.copies_target(s) or "",
            "root": resolve_folder(s["folder"]) if s.get("folder") else "",         # the folder's full path on this computer
            "ready": s.get("target") == "keep" or bool(s.get("folder") if s.get("target") != "ftp" else ftp.get("host")),
            "ftp": {k: ftp.get(k, "") for k in DIGITAL_FTP if k != "password"}, "hasPassword": bool(ftp.get("password")),
            "pattern": s.get("pattern") or digital.DEFAULT_PATTERN, "custom": s.get("custom") or "",
            "extensions": [e[1:] for e in digital.EXTENSIONS]}


def digital_form(req):
    """The settings typed in the page (an empty password = the one already saved for that server and user)."""
    old = digital_settings()
    names = {k: " ".join(str(req.get(k) or "").split())[:300] for k in ("pattern", "custom")}
    names["pattern"] = names["pattern"] or digital.DEFAULT_PATTERN
    if req.get("target") == "keep":         # the place of the copies made before is remembered, to open them
        return {**old, "target": "keep", "copies": digital.copies_target(old), **names}
    folder = str(req.get("folder") or "").strip()
    if folder and not digital.shares.is_smb(folder):
        full = resolve_folder(folder)
        # a folder of a connected network share (macOS): its address, so that it is connected again by itself
        folder = digital.shares.address_of(full) or stored_folder(full)
    elif folder:
        folder = str(digital.shares.Share.parse(folder))
    s = {"target": "ftp" if req.get("target") == "ftp" else "folder", "folder": folder, **names}
    f = req.get("ftp") or {}
    if str(f.get("host") or "").strip():
        s["ftp"] = {k: str(f.get(k, "") if k == "password" else str(f.get(k, "")).strip()) for k in DIGITAL_FTP}
        s["ftp"]["host"] = re.sub(r"^ftps?://", "", s["ftp"]["host"], flags=re.I).strip("/").lower()
        if s["ftp"]["port"] and not (s["ftp"]["port"].isdigit() and 0 < int(s["ftp"]["port"]) < 65536):
            raise ValueError("the port must be a number between 1 and 65535")
        was = old.get("ftp") or {}
        if not s["ftp"]["password"] and all(s["ftp"][k] == was.get(k, "") for k in ("host", "port", "user")):
            s["ftp"]["password"] = was.get("password", "")
    if s["target"] == "ftp" and "ftp" not in s:
        raise ValueError("the FTP server is missing")
    if s["target"] == "folder" and not s["folder"]:
        raise ValueError("the folder is missing")
    return s


def digital_row(file_id):
    """An approved file, from the database: paths are never taken from the browser."""
    c = sqlite3.connect(Path(ACTIVE["file"]).as_uri() + "?mode=ro", uri=True)
    try:
        row = c.execute("SELECT file_source, COALESCE(file_stored, ''), file_hash FROM files WHERE file_id=? AND file_approved=1",
                        (int(file_id),)).fetchone()
    finally:
        c.close()
    if not row:
        raise ValueError("not found")
    return row


def digital_original(file_id):
    """The original of an approved file that was not copied."""
    source, stored, _digest = digital_row(file_id)
    if stored:
        raise ValueError("not found")
    return digital.original(source)


def open_in_app(path):
    """Open a digital file with the program this computer has for that kind of file."""
    path = os.path.abspath(str(path))
    if not digital.accepted(os.path.basename(path)):        # books and documents, never a program
        raise digital.Message("This kind of file is not accepted:\n{path}", path=path)
    if not os.path.isfile(path):
        raise digital.Message("It is not there any more:\n{path}", path=path)
    if os.name == "nt":
        os.startfile(path)
        return
    try:
        r = subprocess.run(["open" if sys.platform == "darwin" else "xdg-open", path], capture_output=True, text=True, timeout=30)
        why = r.stderr.strip() or "?" if r.returncode else ""
    except subprocess.TimeoutExpired:       # the program is starting
        why = ""
    except OSError as e:
        why = str(e)
    if why:
        raise digital.Message("The computer could not open the file:\n{path}\n\n{why}", path=path, why=why)


def digital_root():
    return digital.open_root(digital_settings(), resolve_folder)


def files_folder():
    """The files folder of the active database. When none was chosen in Settings, files/ next to the database."""
    with lock:
        s = digital_settings()
        if not (s.get("folder") if digital.copies_target(s) == "folder" else digital.copies_target(s)):
            folder = os.path.join(DB_DIR, "files")
            os.makedirs(folder, exist_ok=True)
            data = load_databases()
            e = next(d for d in data["databases"] if d.get("alias") == ACTIVE["alias"])
            made = {"folder": stored_folder(folder), "copies": "folder"} if s.get("target") == "keep" else {"target": "folder", "folder": stored_folder(folder)}
            e["files"] = {"pattern": "{author}/{title}", **s, **made}
            save_databases(data)
    return digital_root()


def exchange_request(action, req):
    """Export Data and Import Data (exchange.py)."""
    token = req.get("token")
    if action == "export-start":
        return exchange.export_start(req.get("dir"), str(req.get("name") or ""), ACTIVE["file"], req.get("ids"), os.path.join(DB_DIR, "covers"), ACTIVE["alias"])
    if action == "export-file":
        source, stored, digest = digital_row(req.get("id"))
        return exchange.export_file(token, req.get("id"), digital.for_reading(digital_root(), stored, digest) if stored else source)
    if action == "export-finish":
        made = exchange.export_finish(token)
        print(f"  export: {show_path(os.path.join(made['folder'], made['file']))}")
        return made
    if action == "import-look":
        return {"ours": any(os.path.isfile(os.path.join(str(req.get("dir") or ""), h)) for h in (exchange.HEAD, exchange.OLD_DATABASE))}
    if action == "import-open":
        return exchange.import_open(req.get("path"))
    if action == "import-folder":
        root = files_folder()
        if digital.is_local(root):
            root.mkdir(parents=True, exist_ok=True)
        return digital_info()
    if action == "import-file":
        return exchange.import_file(token, req.get("n"), digital_root(), req.get("place"))
    if action == "import-covers":
        return exchange.import_covers(token, req.get("where"), cover_path)
    if action in ("export-cancel", "import-close"):
        return exchange.close(token, bool(req.get("undo")))
    raise ValueError("unknown action")


def save_patterns(req):
    """The models of Save ePubs that the user added, and the one used at the start (etc/state.json: for all the databases)."""
    with state_lock:
        st = load_state()
        if isinstance(req.get("list"), list):
            good = [p for p in req["list"] if isinstance(p, str) and 0 < len(p) <= 300]
            st["savePatterns"] = {"list": list(dict.fromkeys(good))[:100], "default": str(req.get("default") or "")[:300]}
            with open(STATE + ".tmp", "w", encoding="utf-8") as f:
                json.dump(st, f, ensure_ascii=False, indent=1)
            os.replace(STATE + ".tmp", STATE)
    return {"list": [], "default": "", **st.get("savePatterns", {})}


def save_file(req):
    """Save ePubs: a copy of one digital file, or a PDF made from it, in the folder the user chose. The same file already
    there is not copied again."""
    folder = Path(str(req.get("dir") or ""))
    if not folder.is_absolute() or not folder.is_dir():
        raise digital.Message("There is no folder:\n{path}", path=str(folder))
    source, stored, digest = digital_row(req.get("id"))
    source = digital.original(str(digital.for_reading(digital_root(), stored, digest) if stored else source))
    if req.get("pdf"):
        with to_pdf.converted(source, cfg.get("pdf", "python", fallback="").strip(), req["pdf"]) as pdf:
            return save_copy(folder, pdf, req.get("place"))
    return save_copy(folder, source, req.get("place"))


def save_copy(folder, source, place):
    digest, size = digital.storage.file_hash(source), os.path.getsize(source)
    parts = digital.clean_place(place)
    name, ext, n = parts.pop(), os.path.splitext(source)[1].lower(), 2
    there = folder.joinpath(*parts, name + ext)
    while there.is_file():
        if there.stat().st_size == size and digital.storage.file_hash(there) == digest:
            return {"same": True}
        there, n = there.with_name(f"{name} ({n}){ext}"), n + 1
    made = digital.copy_in(folder, source, digest, place)
    digital.copies.pop(made["token"], None)              # it is the user's now: nothing to undo
    return {"same": False}


def digital_request(req, local=False):
    action = req.get("action")
    if str(action).startswith(("export-", "import-")):
        return exchange_request(action, req)
    if action == "info":
        return digital_info()
    if action == "where":                                    # a book's own file, as it is on this computer
        source, stored, _digest = digital_row(req.get("id"))
        return {"path": "" if stored else places.here(source)}
    if action == "pdf-check":
        return {"python": to_pdf.python(cfg.get("pdf", "python", fallback="").strip())}
    if action == "save-patterns":
        return save_patterns(req)
    if action == "save-file":
        return save_file(req)
    if action in ("test", "save"):
        s = digital_form(req)
        root = "" if s["target"] == "keep" else digital.check_root(s, resolve_folder)
        if action == "save":
            data = load_databases()
            e = next((d for d in data["databases"] if d.get("alias") == ACTIVE["alias"]), None)
            if e is None:
                raise ValueError("the active database is not in the list")
            e["files"] = s
            save_databases(data)
        return {**digital_info(), "where": str(root)}
    if action == "find":
        s, skip = digital_settings(), None
        if digital.copies_target(s) == "folder" and s.get("folder"):
            if digital.shares.is_smb(s["folder"]):
                skip = str(digital.shares.Share.parse(s["folder"]).local())
            else:
                skip = resolve_folder(s["folder"])
        files, others = digital.find_files(req.get("paths") or [], req.get("deep", True) is not False, skip)
        return {"files": files, "others": others}
    if action == "read":
        return digital.read_file(req.get("path"))
    if action == "hash":                # the whole content: to compare with a file read before 24-12-2026
        return {"hash": digital.storage.file_hash(digital.original(req.get("path")))}
    if action == "copy":
        return digital.copy_in(digital_root(), req.get("path"), str(req.get("hash") or ""), req.get("place"))
    if action == "keep":
        # the files stay where they are: only a look that they are there, with the same size (not read again)
        bad = []
        for n, f in enumerate(req.get("files") or []):
            try:
                if os.path.getsize(digital.original(f.get("path"))) != f.get("size"):
                    raise digital.Message("The file changed since it was read. Take it out of the buffer and add it again.")
            except (ValueError, OSError) as e:
                bad.append({"n": n, "error": str(e), "vars": getattr(e, "values", {})})
        return {"bad": bad}
    if action == "covers":
        if req.get("items"):
            digital_covers.add([(digital.package_cover(i.get("cover")) or digital.original(i.get("path")), cover_path(i.get("id"))) for i in req["items"]
                                if os.path.isfile(str(i.get("path") or "")) and digital.accepted(os.path.basename(i["path"]))])
        return {"left": digital_covers.left()}
    if action == "open":
        if not local:                       # the page is on another computer: it gets the file instead
            return {"opened": False}
        source, stored, digest = digital_row(req.get("id"))
        open_in_app(digital.for_reading(digital_root(), stored, digest) if stored else digital.original(source))
        return {"opened": True}
    if action == "rename":
        return {"stored": digital.rename(digital_root(), req.get("stored"), req.get("place"))}
    if action == "undo":
        digital.undo(req.get("token"))
        return {"ok": True}
    if action == "remove":
        return {"removed": digital.remove(digital_root(), req.get("stored"), str(req.get("hash") or ""))}
    raise ValueError("unknown action")


# ---------- translations: etc/lang/<code>.js ----------

LANG_DIR = os.path.join(ROOT, "etc", "lang")


def lang_file_text(code, name, texts):
    return ("/*\n"
            f" * Library - translation: {name} ({code})\n"
            ' * "Text in the program": "text shown". Edit here or in Settings -> Translation.\n'
            " * Words in braces ({n}, {file}...) are filled in by the program: keep them.\n"
            " */\n"
            "window.APP_I18N = window.APP_I18N || {};\n"
            f"window.APP_I18N[{json.dumps(code)}] = "
            + json.dumps({"name": name, "texts": texts}, ensure_ascii=False, indent=2) + ";\n")


BASE_LANG_DIR = os.path.join(ROOT, "js", "lang")   # the app's own texts, replaced by updates


def read_lang_file(path):
    with open(path, encoding="utf-8") as f:
        text = f.read()
    m = re.search(r"window\.APP_I18N\[[^\]]+\]\s*=\s*(\{.*\})\s*;\s*$", text, re.S)
    return json.loads(m.group(1)) if m else None


def merge_new_texts():
    """Add the texts of a new version (js/lang/<code>.json) that are missing from etc/lang/<code>.js.
    Texts already in etc/lang (and the user's corrections) are never changed."""
    if not os.path.isdir(BASE_LANG_DIR):
        return
    os.makedirs(LANG_DIR, exist_ok=True)
    for f in sorted(os.listdir(BASE_LANG_DIR)):
        if not f.endswith(".json"):
            continue
        code = f[:-5]
        try:
            with open(os.path.join(BASE_LANG_DIR, f), encoding="utf-8") as fh:
                base = json.load(fh)
            path = os.path.join(LANG_DIR, code + ".js")
            cur = read_lang_file(path) if os.path.exists(path) else None
            if cur is None:
                cur = {"name": base.get("name", code), "texts": {}}
            missing = {k: v for k, v in base.get("texts", {}).items() if k not in cur["texts"]}
            if not missing:
                continue
            cur["texts"] = {**missing, **cur["texts"]}
            with open(path + ".tmp", "w", encoding="utf-8") as out:
                out.write(lang_file_text(code, cur.get("name", code), cur["texts"]))
            os.replace(path + ".tmp", path)
            print(f"  translations: {len(missing)} new text(s) added to etc/lang/{code}.js")
        except Exception as e:
            print(f"  translations: could not update etc/lang/{code}.js ({e})")


def save_lang(req):
    code = req.get("code") or ""
    if not re.fullmatch(r"[a-z]{2}-[A-Z]{2}", code):
        raise ValueError("invalid language code")
    texts = req.get("texts")
    if not isinstance(texts, dict) or not all(isinstance(k, str) and isinstance(v, str) for k, v in texts.items()):
        raise ValueError("invalid texts")
    os.makedirs(LANG_DIR, exist_ok=True)
    path = os.path.join(LANG_DIR, code + ".js")
    if os.path.exists(path):
        shutil.copy2(path, path + ".bak")      # the previous version, just in case
    with open(path + ".tmp", "w", encoding="utf-8") as f:
        f.write(lang_file_text(code, str(req.get("name") or code), texts))
    os.replace(path + ".tmp", path)
    return {"ok": True, "file": show_path(path)}


def stored_folder(folder):
    """Folder as written in databases.json: relative to the app folder when inside it, else
    "~/..." when inside the home folder (so the list works on other computers), else the full path."""
    def inside(base):
        try:
            rel = os.path.relpath(folder, base)
        except ValueError:          # another drive on Windows
            return None
        return None if rel.startswith("..") else rel.replace(os.sep, "/")
    rel = inside(ROOT)
    if rel is not None:
        return rel
    rel = inside(os.path.expanduser("~"))
    return "~/" + rel if rel is not None else folder.replace(os.sep, "/")


def new_database(req, dbs):
    """The wizard of Settings: <parent>/<name>/ with <name>.sqlite3, covers/ and backups/. With "check", only looks
    if that can be done. Nothing that exists is ever used or changed. Returns (what is made, entry for the list)."""
    alias = " ".join(str(req.get("alias") or "").split())
    if not alias or len(alias) > 60:
        raise SelectorError("Give the database a name (up to 60 letters).")
    if any(str(d.get("alias") or "").casefold() == alias.casefold() for d in dbs):
        raise SelectorError('There is already a database called "{v}".', v=alias)
    name = str(req.get("name") or "")
    if not re.fullmatch(r"[a-z0-9]+(?:_[a-z0-9]+)*", name) or len(name) > 60 or digital.RESERVED.match(name):
        raise SelectorError("The file name can only have small letters without accents, numbers and _ between them.")
    parent = str(req.get("parent") or "").strip() or resolve_folder(cfg.get("database", "dir"))
    parent = os.path.normpath(os.path.join(ROOT, os.path.expanduser(parent)))
    if req.get("parent") and not os.path.isdir(parent):
        raise SelectorError("There is no folder:\n{path}", path=parent)
    folder = os.path.join(parent, name)
    made = {"alias": alias, "name": name, "parent": parent, "folder": folder, "file": os.path.join(folder, name + ".sqlite3"),
            "subfolders": ["covers", "backups"]}
    if req.get("check") == "name":          # the place comes in a later step
        return made, None
    if os.path.lexists(folder):
        raise SelectorError("There is already something with this name there. Choose another name or place:\n{path}", path=folder)
    if os.path.isdir(parent) and not os.access(parent, os.W_OK):
        raise SelectorError("Gabo can't write in this folder:\n{path}", path=parent)
    if not req.get("check"):
        try:
            os.makedirs(parent, exist_ok=True)
            os.mkdir(folder)                # fails if it appeared meanwhile, so what is undone below is ours
        except OSError as e:
            raise SelectorError("The folder could not be made:\n{error}", error=e.strerror or str(e))
        try:
            for sub in made["subfolders"]:
                os.mkdir(os.path.join(folder, sub))
            init_structure(made["file"], "empty" if req.get("lists") == "empty" else "copy")
        except Exception:
            shutil.rmtree(folder, ignore_errors=True)
            raise
    return made, {"alias": alias, "folder": stored_folder(folder), "database": name + ".sqlite3"}


def manage_databases(req):
    action = req.get("action")
    data = load_databases()
    dbs = data["databases"]
    alias = (req.get("alias") or "").strip()
    find = lambda a: next((d for d in dbs if d.get("alias") == a), None)
    if action == "switch":
        with lock:
            activate(alias)
        return {"ok": True, "active": ACTIVE["alias"]}
    if action == "pick":
        return {"path": pick_file(req.get("mode", "open"), os.path.dirname(ACTIVE.get("file") or ""))}
    if action == "new":
        with lock:
            made, entry = new_database(req, dbs)
            if not req.get("check"):
                try:
                    save_databases({**data, "databases": dbs + [entry]})
                except Exception:
                    shutil.rmtree(made["folder"], ignore_errors=True)
                    raise
                print(f"  new database: {show_path(made['file'])}")
        return made
    if action == "attach":
        # an existing file, a new file, or an SQLite file without the Library tables
        path = os.path.abspath(os.path.expanduser((req.get("path") or "").strip()))
        if not alias or not req.get("path"):
            raise ValueError("an alias and a file are needed")
        if find(alias):
            raise ValueError(f'there is already a database called "{alias}"')
        if not os.path.splitext(path)[1]:
            path += ".sqlite3"
        folder, database = os.path.dirname(path), os.path.basename(path)
        if any(os.path.abspath(entry_paths(d)[1]) == path for d in dbs):
            raise ValueError("that file is already in the list")
        if any(entry_paths(d)[0] == folder for d in dbs):
            raise ValueError("another database already uses that folder; each database needs its own folder "
                             "because covers and backups are kept per folder")
        tables = library_tables(path)
        if tables is None:
            raise ValueError("that file is not an SQLite database")
        created = False
        if "books" not in tables:
            if tables and not req.get("init"):
                # an SQLite file with other tables: ask before adding ours
                return {"ok": False, "needsInit": True, "tables": sorted(tables)}
            init_structure(path)
            created = True
        dbs.append({"alias": alias, "folder": stored_folder(folder), "database": database})
        save_databases(data)
        return {"ok": True, "created": created, "path": show_path(path)}
    if action in ("add", "create"):
        folder = (req.get("folder") or "").strip()
        database = os.path.basename((req.get("database") or "").strip())
        if not alias or not folder or not database:
            raise ValueError("alias, folder and database file are all needed")
        if find(alias):
            raise ValueError(f'there is already a database called "{alias}"')
        if not database.lower().endswith(EXTENSIONS):
            database += ".sqlite3"
        path = os.path.join(resolve_folder(folder), database)
        if any(entry_paths(d)[0] == resolve_folder(folder) for d in dbs):
            raise ValueError("another database already uses that folder; each database needs its own folder "
                             "because covers and backups are kept per folder")
        if action == "create":
            create_database(path)
        elif not os.path.exists(path):
            raise ValueError(f"file not found: {path}")
        else:
            with open(path, "rb") as f:
                if not f.read(16).startswith(SQLITE_MAGIC):
                    raise ValueError("that file is not an SQLite database")
        dbs.append({"alias": alias, "folder": folder, "database": database})
        save_databases(data)
        return {"ok": True}
    if action == "edit":
        e = find(alias)
        if not e:
            raise ValueError(f'no database called "{alias}"')
        new_alias = (req.get("newAlias") or alias).strip()
        if new_alias != alias and find(new_alias):
            raise ValueError(f'there is already a database called "{new_alias}"')
        e["alias"] = new_alias
        save_databases(data)
        if ACTIVE["alias"] == alias:
            activate(new_alias)
        return {"ok": True}
    if action == "remove":
        if alias == ACTIVE["alias"]:
            raise ValueError("switch to another database before removing this one from the list")
        data["databases"] = [d for d in dbs if d.get("alias") != alias]
        save_databases(data)
        return {"ok": True}
    raise ValueError("unknown action")


def show_path(p):
    """Path for messages: relative to the application folder when inside it."""
    rel = os.path.relpath(p, ROOT)
    return p if rel.startswith("..") else rel


def db_path(name=None):
    return ACTIVE["file"]


def mtime(path):
    return str(os.stat(path).st_mtime_ns) if os.path.exists(path) else "0"


def backup(path, force=False):
    """Automatic backup before a save: into the local backup folder, to the FTP server, or both
    (Settings -> Backup, per database)."""
    if not os.path.exists(path):
        return
    now = time.time()
    if not force and now - last_backup.get(path, 0) < BACKUP_EVERY:
        return
    e = active_entry()
    if not force and (e.get("backup") or {}).get("auto") is False:
        return      # automatic backups switched off for this database (Settings -> Backup)
    target = backup_target(e)
    base, ext = os.path.splitext(os.path.basename(path))
    name = f"{base}-{datetime.now():%Y%m%d-%H%M%S}{ext}"
    if target == "ftp":         # only on the FTP server: a temporary copy is sent, then removed
        folder = os.path.join(DB_DIR, ".backup-tmp")
    else:
        folder = BACKUP_DIR
    os.makedirs(folder, exist_ok=True)
    dest = os.path.join(folder, name)
    shutil.copy2(path, dest)
    last_backup[path] = now
    if target != "ftp":
        old = sorted(f for f in os.listdir(BACKUP_DIR) if f.startswith(base + "-") and f.endswith(ext))
        for f in old[:-KEEP] if KEEP > 0 else []:
            try:
                os.remove(os.path.join(BACKUP_DIR, f))
            except OSError:
                pass
        print(f"  backup: {show_path(dest)}")
    if target in ("ftp", "both"):
        # sent in the background, so saving is not slowed down by the network
        alias, s = ACTIVE["alias"], ftp_settings(e)

        def send():
            try:
                where = ftp_upload(dest, s, prune=(base + "-", ext))
                backup_status[alias] = {"time": datetime.now().isoformat(timespec="seconds"), "ok": True, "message": where}
                print(f"  backup: -> ftp://{where}")
            except Exception as err:
                backup_status[alias] = {"time": datetime.now().isoformat(timespec="seconds"), "ok": False, "message": str(err)}
                print(f"  backup: FTP failed ({err})")
            finally:
                if target == "ftp":
                    try:
                        os.remove(dest)
                    except OSError:
                        pass
        threading.Thread(target=send, daemon=True).start()


# The only files of the application folder that the server hands out: the pages and what they load.
# Everything else is refused (etc/server.ini and etc/databases.json have passwords; db/ has the library,
# which the pages get through /api). A new kind of file for the pages must be added here.
PUBLIC_FILES = re.compile(r"/|/[\w-]+\.html|/(?:css|js|img)/(?:[\w-]+/)*[\w-][\w.-]*\.(?:css|js|json|wasm|woff2?|png|jpe?g|svg|ico|gif|webp)"
                          r"|/etc/(?:config|fields)\.js|/etc/lang/[\w-]+\.js", re.ASCII)


class Handler(http.server.SimpleHTTPRequestHandler):
    extensions_map = {**http.server.SimpleHTTPRequestHandler.extensions_map,
                      ".wasm": "application/wasm", ".js": "text/javascript", ".sqlite3": "application/octet-stream"}

    def __init__(self, *args, **kwargs):
        super().__init__(*args, directory=ROOT, **kwargs)

    def end_headers(self):
        self.send_header("Cache-Control", "no-store")
        super().end_headers()

    def authorized(self):
        """With a password in server.ini (or LIBRARY_PASSWORD), every request needs it (HTTP Basic)."""
        if not PASSWORD:
            return True
        h = self.headers.get("Authorization") or ""
        if h.startswith("Basic "):
            try:
                given = base64.b64decode(h[6:]).decode("utf-8", "replace").split(":", 1)[-1]
            except Exception:
                given = ""
            if hmac.compare_digest(given.encode(), PASSWORD.encode()):
                return True
        body = b"Password needed"
        self.send_response(401)
        self.send_header("WWW-Authenticate", 'Basic realm="Library", charset="UTF-8"')
        self.send_header("Content-Type", "text/plain")
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)
        return False

    def send_head(self):
        """Files for GET and HEAD: only the public ones."""
        if not PUBLIC_FILES.fullmatch(urllib.parse.unquote(urllib.parse.urlsplit(self.path).path)):
            self.send_error(404, "File not found")
            return None
        return super().send_head()

    def same_computer(self):
        """Is the browser on the computer that runs the server?"""
        who = self.client_address[0]
        return who.startswith("127.") or who == "::1" or who == self.connection.getsockname()[0]

    def log_message(self, fmt, *args):
        if not self.path.startswith("/api/info"):
            sys.stderr.write("  %s\n" % (fmt % args))

    def send_json(self, code, obj):
        body = json.dumps(obj).encode("utf-8")
        self.send_response(code)
        self.send_header("Content-Type", "application/json; charset=utf-8")
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    def route(self):
        url = urllib.parse.urlparse(self.path)
        name = urllib.parse.parse_qs(url.query).get("name", [""])[0]
        return url.path, name

    def send_backup_file(self, path):
        size = os.path.getsize(path)
        self.send_response(200)
        self.send_header("Content-Type", "application/zip" if path.endswith(".zip") else "application/octet-stream")
        self.send_header("Content-Disposition", f'attachment; filename="{os.path.basename(path)}"')
        self.send_header("Content-Length", str(size))
        self.end_headers()
        with open(path, "rb") as f:
            shutil.copyfileobj(f, self.wfile)

    def send_cover(self, data):
        if not data:
            return self.send_json(404, {"error": "no cover"})
        kind = "image/png" if data.startswith(b"\x89PNG") else "image/gif" if data.startswith(b"GIF8") else \
            "image/webp" if data.startswith(b"RIFF") else "image/jpeg"
        self.send_response(200)
        self.send_header("Content-Type", kind)
        self.send_header("X-Content-Type-Options", "nosniff")
        self.send_header("Content-Length", str(len(data)))
        self.end_headers()
        self.wfile.write(data)

    def send_digital(self, local, name):
        """A digital book: PDF and text open in the browser, the others are downloaded."""
        ext = os.path.splitext(name)[1].lower()
        with open(local, "rb") as f:
            self.send_response(200)
            self.send_header("Content-Type", digital.TYPES[ext])
            self.send_header("X-Content-Type-Options", "nosniff")
            self.send_header("Content-Disposition", ("inline" if ext in (".pdf", ".txt") else "attachment")
                             + "; filename*=UTF-8''" + urllib.parse.quote(name, safe=""))
            self.send_header("Content-Length", str(os.fstat(f.fileno()).st_size))
            self.end_headers()
            shutil.copyfileobj(f, self.wfile, 256 * 1024)

    def safely(self, handler):
        try:
            return handler()
        except (ConnectionAbortedError, ConnectionResetError, BrokenPipeError):
            pass   # the browser went away
        except Exception as e:
            import traceback
            traceback.print_exc()
            try:
                self.send_json(500, {"error": f"{type(e).__name__}: {e}"})
            except Exception:
                pass

    def wrong_db(self, path):
        if path not in DB_BOUND:
            return False
        alias = urllib.parse.parse_qs(urllib.parse.urlparse(self.path).query).get("db", [None])[0]
        if alias is not None and alias != ACTIVE["alias"]:
            self.send_json(409, {"error": "switched", "active": ACTIVE["alias"]})
            return True
        return False

    def do_GET(self):
        if not self.authorized():
            return
        return self.safely(self._do_GET)

    def _do_GET(self):
        path, name = self.route()
        if self.wrong_db(path):
            return
        if path == "/api/databases":
            return self.send_json(200, {"active": ACTIVE["alias"], "databases": database_list()})
        if path == "/api/cover":
            try:
                p = cover_path(urllib.parse.parse_qs(urllib.parse.urlparse(self.path).query).get("id", [""])[0])
            except ValueError as e:
                return self.send_json(400, {"error": str(e)})
            if not os.path.isfile(p):
                return self.send_json(404, {"error": "no cover"})
            with open(p, "rb") as f:
                data = f.read()
            self.send_response(200)
            self.send_header("Content-Type", "image/jpeg")
            self.send_header("Content-Length", str(len(data)))
            self.end_headers()
            self.wfile.write(data)
            return
        if path == "/api/image":
            # an image dragged from a web page onto the cover: fetched here (the browser cannot, CORS)
            src = urllib.parse.parse_qs(urllib.parse.urlparse(self.path).query).get("url", [""])[0]
            if urllib.parse.urlparse(src).scheme not in ("http", "https"):
                return self.send_json(400, {"error": "not a web address"})
            try:
                data = http_get_bytes(src)
            except Exception as e:
                return self.send_json(502, {"error": f"could not get the image ({e})"})
            if len(data) > 10 * 1024 * 1024 or not data.startswith(IMAGE_MAGIC):
                return self.send_json(400, {"error": "not an image"})
            self.send_response(200)
            self.send_header("Content-Type", "application/octet-stream")
            self.send_header("Content-Length", str(len(data)))
            self.end_headers()
            self.wfile.write(data)
            return
        if path == "/api/lastfilter":
            return self.send_json(200, {"filter": last_filter(ACTIVE["file"])})
        if path in ("/api/digital/cover", "/api/digital/file"):
            qs = {k: v[0] for k, v in urllib.parse.parse_qs(urllib.parse.urlparse(self.path).query).items()}
            try:
                if path == "/api/digital/cover":
                    return self.send_cover(digital.cover_of(qs.get("path"), DIGITAL_COVERS))
                if qs.get("id"):
                    local = digital_original(qs["id"])
                    return self.send_digital(local, os.path.basename(local))
                local = digital.for_reading(digital_root(), qs.get("stored"), qs.get("hash"))
                return self.send_digital(local, qs["stored"].rsplit("/", 1)[-1])
            except (ValueError, OSError, sqlite3.Error) as e:
                text = str(e)
                for k, v in getattr(e, "values", {}).items():
                    text = text.replace("{" + k + "}", str(v))
                return self.send_json(404, {"error": text, "text": str(e), "vars": getattr(e, "values", {})})
        if path == "/api/backup/status":
            return self.send_json(200, {"pending": backup_pending(ACTIVE["file"]), "target": backup_target()})
        if path == "/api/backup/info":
            return self.send_json(200, backup_info())
        if path == "/api/backup/download":
            # make the backup in the backup folder, then send it to the browser
            qs = urllib.parse.parse_qs(urllib.parse.urlparse(self.path).query)
            try:
                p = make_backup(name, qs.get("covers", ["0"])[0] == "1")
            except Exception as e:
                return self.send_json(500, {"error": str(e)})
            mark_backup(ACTIVE["file"])
            return self.send_backup_file(p)
        if path == "/api/info":
            try:
                p = db_path(name)
            except ValueError as e:
                return self.send_json(400, {"error": str(e)})
            return self.send_json(200, {
                "server": True, "version": VERSION, "alias": ACTIVE["alias"], "name": os.path.basename(p), "exists": os.path.exists(p),
                "folder": show_path(ACTIVE["folder"]),
                "size": os.path.getsize(p) if os.path.exists(p) else 0, "mtime": mtime(p),
            })
        if path == "/api/wook":
            qs = urllib.parse.parse_qs(urllib.parse.urlparse(self.path).query)
            try:
                return self.send_json(200, wook_lookup(qs.get("isbn", [""])[0], qs.get("url", [""])[0]))
            except Exception as e:
                return self.send_json(200, {"found": False, "error": str(e)})
        if path == "/api/db":
            try:
                p = db_path(name)
            except ValueError as e:
                return self.send_json(400, {"error": str(e)})
            if not os.path.exists(p):
                return self.send_json(404, {"error": "not found"})
            with lock:
                with open(p, "rb") as f:
                    data = f.read()
                m = mtime(p)
            self.send_response(200)
            self.send_header("Content-Type", "application/octet-stream")
            self.send_header("Content-Length", str(len(data)))
            self.send_header("X-Mtime", m)
            self.end_headers()
            self.wfile.write(data)
            return
        return super().do_GET()

    def do_HEAD(self):
        if self.authorized():
            return super().do_HEAD()

    def do_DELETE(self):
        if not self.authorized():
            return
        return self.safely(self._do_DELETE)

    def _do_DELETE(self):
        url = urllib.parse.urlparse(self.path)
        if self.wrong_db(url.path):
            return
        if url.path != "/api/cover":
            return self.send_json(404, {"error": "not found"})
        try:
            p = cover_path(urllib.parse.parse_qs(url.query).get("id", [""])[0])
        except ValueError as e:
            return self.send_json(400, {"error": str(e)})
        if os.path.exists(p):
            os.remove(p)
        return self.send_json(200, {"ok": True})

    def save_cover(self):
        url = urllib.parse.urlparse(self.path)
        qs = urllib.parse.parse_qs(url.query)
        try:
            p = cover_path(qs.get("id", [""])[0])
        except ValueError as e:
            return self.send_json(400, {"error": str(e)})
        src = qs.get("url", [""])[0]
        try:
            if src:
                host = urllib.parse.urlparse(src).hostname or ""
                if not host.endswith("wook.pt"):
                    return self.send_json(400, {"error": "only wook.pt images can be fetched"})
                data = http_get_bytes(src)
            else:
                length = int(self.headers.get("Content-Length") or 0)
                if length <= 0 or length > 10 * 1024 * 1024:
                    return self.send_json(400, {"error": "invalid size"})
                data = self.rfile.read(length)
        except Exception as e:
            return self.send_json(502, {"error": f"could not get the image ({e})"})
        if len(data) > 10 * 1024 * 1024 or not data.startswith(IMAGE_MAGIC):
            return self.send_json(400, {"error": "not an image"})
        os.makedirs(os.path.dirname(p), exist_ok=True)
        with open(p + ".tmp", "wb") as f:
            f.write(data)
        os.replace(p + ".tmp", p)
        return self.send_json(200, {"ok": True})

    def do_POST(self):
        if not self.authorized():
            return
        return self.safely(self._do_POST)

    def _do_POST(self):
        path, name = self.route()
        if self.wrong_db(path):
            return
        if path == "/api/shutdown":
            self.send_json(200, {"ok": True})
            print("\nStopped from the app.")
            threading.Thread(target=self.server.shutdown, daemon=True).start()
            if on_shutdown:
                threading.Timer(0.3, on_shutdown).start()
            return
        if path == "/api/lang":
            length = int(self.headers.get("Content-Length") or 0)
            try:
                return self.send_json(200, save_lang(json.loads(self.rfile.read(length).decode("utf-8") or "{}")))
            except Exception as e:
                return self.send_json(400, {"error": str(e)})
        if path == "/api/databases":
            length = int(self.headers.get("Content-Length") or 0)
            try:
                req = json.loads(self.rfile.read(length).decode("utf-8") or "{}")
                return self.send_json(200, manage_databases(req))
            except Exception as e:
                return self.send_json(400, {"error": str(e), "vars": getattr(e, "values", {})})
        if path in ("/api/files", "/api/digital"):
            length = int(self.headers.get("Content-Length") or 0)
            body = self.rfile.read(length)
            # only the app's own pages can send JSON here: another web site open in the browser cannot
            if not (self.headers.get("Content-Type") or "").startswith("application/json"):
                return self.send_json(400, {"error": "invalid request"})
            try:
                req = json.loads(body.decode("utf-8") or "{}")
                return self.send_json(200, file_selector(req, self.same_computer()) if path == "/api/files" else digital_request(req, self.same_computer()))
            except Exception as e:
                return self.send_json(400, {"error": str(e), "vars": getattr(e, "values", {})})
        if path == "/api/cover":
            return self.save_cover()
        if path == "/api/lastfilter":
            req = json.loads(self.rfile.read(int(self.headers.get("Content-Length") or 0)) or b"{}")
            set_last_filter(ACTIVE["file"], str(req.get("filter") or "")[:2000])
            return self.send_json(200, {"ok": True})
        if path in ("/api/backup/settings", "/api/backup/test"):
            try:
                req = json.loads(self.rfile.read(int(self.headers.get("Content-Length") or 0)) or b"{}")
                if path == "/api/backup/test":
                    return self.send_json(200, ftp_test(ftp_form(req)))
                return self.send_json(200, save_backup_settings(req))
            except Exception as e:
                return self.send_json(400, {"error": str(e)})
        if path == "/api/backup":
            qs = urllib.parse.parse_qs(urllib.parse.urlparse(self.path).query)
            try:
                p = make_backup(name, qs.get("covers", ["0"])[0] == "1")
                result = {"ok": True, "file": show_path(p), "size": os.path.getsize(p), "kept": True}
                target = qs.get("target", [""])[0]
                if target == "auto":        # "Make a backup": where this database's backups are set to go
                    target = {"local": "local", "ftp": "ftp-only", "both": "ftp"}[backup_target()]
                result["target"] = target
                if target in ("ftp", "ftp-only"):
                    try:
                        result["ftp"] = ftp_upload(p)
                    except Exception:
                        if target == "ftp-only":
                            os.remove(p)
                        raise
                    if target == "ftp-only":    # only on the FTP server: no local copy
                        os.remove(p)
                        result["kept"] = False
                mark_backup(ACTIVE["file"])
                print(f"  manual backup: {result['file']}" + (f" -> ftp://{result['ftp']}" if "ftp" in result else ""))
                return self.send_json(200, result)
            except Exception as e:
                return self.send_json(500, {"error": str(e)})
        if path != "/api/db":
            return self.send_json(404, {"error": "not found"})
        try:
            p = db_path(name)
        except ValueError as e:
            return self.send_json(400, {"error": str(e)})
        length = int(self.headers.get("Content-Length") or 0)
        if length <= 0 or length > MAX_UPLOAD:
            return self.send_json(400, {"error": "invalid size"})
        data = self.rfile.read(length)
        if not data.startswith(SQLITE_MAGIC):
            return self.send_json(400, {"error": "not an SQLite database"})
        with lock:
            current = mtime(p)
            base = self.headers.get("X-Base-Mtime")
            if not self.headers.get("X-Force") and base and base != current and os.path.exists(p):
                return self.send_json(409, {"error": "conflict", "mtime": current})
            if not os.path.isdir(DB_DIR):
                return self.send_json(400, {"error": f"the database folder does not exist on this computer: {DB_DIR}. "
                                                     "Choose another database, or fix it in etc/databases.json."})
            backup(p, force=self.headers.get("X-Backup") == "force")
            tmp = p + ".tmp"
            with open(tmp, "wb") as f:
                f.write(data)
                f.flush()
                os.fsync(f.fileno())
            os.replace(tmp, p)
            new = mtime(p)
        return self.send_json(200, {"ok": True, "mtime": new})


def fetch_sqljs(strict=False):
    """Download sql.js into js/vendor/ so the application works without the Internet."""
    vendor = os.path.join(ROOT, "js", "vendor")
    files = ["sql-wasm.js", "sql-wasm.wasm", "sql-asm.js"]
    if all(os.path.exists(os.path.join(vendor, f)) for f in files):
        return
    os.makedirs(vendor, exist_ok=True)
    base = f"https://cdn.jsdelivr.net/npm/sql.js@{SQLJS_VERSION}/dist/"
    for f in files:
        dest = os.path.join(vendor, f)
        if os.path.exists(dest):
            continue
        try:
            with urllib.request.urlopen(base + f, timeout=30) as r:
                data = r.read()
            with open(dest + ".part", "wb") as out:
                out.write(data)
            os.replace(dest + ".part", dest)
            print(f"  sql.js: downloaded js/vendor/{f}")
        except Exception as e:  # no Internet: the application uses the CDN when it can
            print(f"  sql.js: could not download {f} ({e})")
            if strict:
                raise
            return


# ---------- wook.pt lookup by ISBN ----------

WOOK_SEARCH = "https://www.wook.pt/pesquisa?keyword={}"
BROWSER_HEADERS = {
    "User-Agent": "Mozilla/5.0 (Macintosh; Intel Mac OS X 14_0) AppleWebKit/537.36 (KHTML, like Gecko) "
                  "Chrome/124.0 Safari/537.36",
    "Accept": "text/html,application/xhtml+xml",
    "Accept-Language": "pt-PT,pt;q=0.9,en;q=0.8",
}


def http_get(url):
    req = urllib.request.Request(url, headers=BROWSER_HEADERS)
    with urllib.request.urlopen(req, timeout=20) as r:
        return r.geturl(), r.read().decode("utf-8", "replace")


def http_get_bytes(url, limit=10 * 1024 * 1024):
    req = urllib.request.Request(url, headers={**BROWSER_HEADERS, "Accept": "image/*"})
    with urllib.request.urlopen(req, timeout=20) as r:
        return r.read(limit + 1)


IMAGE_MAGIC = (b"\xff\xd8\xff", b"\x89PNG", b"GIF8", b"RIFF")


def cover_path(book_id):
    if not str(book_id).isdigit():
        raise ValueError("invalid id")
    return os.path.join(DB_DIR, "covers", f"{int(book_id)}.jpg")


# API calls that act on the active database carry db=<alias>; refuse them if another
# window switched the database meanwhile (so one library never overwrites another).
DB_BOUND = ("/api/digital", "/api/digital/cover", "/api/digital/file", "/api/db", "/api/cover", "/api/lastfilter", "/api/backup/status", "/api/backup", "/api/backup/download", "/api/backup/settings",
            "/api/backup/test")


def clean(s):
    return html.unescape(re.sub(r"<[^>]+>", " ", s or "")).strip() if s else ""


def wook_lookup(isbn, link=""):
    """Find a book on wook.pt by ISBN (or from a wook.pt page link) and return its details."""
    if link:
        u = urllib.parse.urlparse(link)
        if u.scheme not in ("http", "https") or not (u.hostname or "").endswith("wook.pt"):
            return {"found": False, "error": "not a wook.pt link"}
        isbn = ""
        url, page = http_get(link)
    else:
        isbn = re.sub(r"[^0-9Xx]", "", isbn or "")
        if len(isbn) not in (10, 13):
            return {"found": False, "error": "invalid ISBN"}
        url, page = http_get(WOOK_SEARCH.format(isbn))
    if "/livro/" not in url and "/ebook/" not in url:
        # a results page: follow the first book link
        m = re.search(r'href="(/(?:livro|ebook)/[^"]+)"', page)
        if not m:
            return {"found": False, "url": url}
        url, page = http_get("https://www.wook.pt" + m.group(1))
    data = {"found": True, "url": url}
    ld = None
    for block in re.findall(r'<script[^>]+application/ld\+json[^>]*>(.*?)</script>', page, re.S):
        try:
            j = json.loads(block)
        except ValueError:
            continue
        if isinstance(j, dict) and "Book" in str(j.get("@type", "")):
            ld = j
            break
    if ld:
        authors = ld.get("author") or []
        if isinstance(authors, dict):
            authors = [authors]
        data.update({
            "title": ld.get("name") or ld.get("headline") or "",
            "author": ", ".join(a.get("name", "") for a in authors if isinstance(a, dict)),
            "publisher": (ld.get("publisher") or {}).get("name", "") if isinstance(ld.get("publisher"), dict) else "",
            "isbn": ld.get("isbn") or isbn,
            "edition_date": ld.get("bookEdition") or "",
            "year": (ld.get("datePublished") or "")[:4],
            "pages": str(ld.get("numberOfPages") or ""),
            "language": ld.get("inLanguage") or "",
            "synopsis": (ld.get("description") or "").strip(),
            "price": ((ld.get("offers") or {}).get("price") or "") if isinstance(ld.get("offers"), dict) else "",
            "image": ld.get("image") or "",
        })
    # details table: <td>Label:</td><td>value</td>
    details = {}
    for label, value in re.findall(r"<td[^>]*>\s*([^<:]{2,40}?):?\s*</td>\s*<td[^>]*>(.*?)</td>", page, re.S):
        details[clean(label).rstrip(":").strip()] = re.sub(r"\s+", " ", clean(value))
    data["details"] = details
    if not data.get("title"):
        m = re.search(r'<h1[^>]*>(.*?)</h1>', page, re.S)
        data["title"] = re.sub(r"\s+", " ", clean(m.group(1))) if m else ""
    data.setdefault("publisher", details.get("Editor", ""))
    data["publisher"] = data.get("publisher") or details.get("Editor", "")
    data["pages"] = data.get("pages") or details.get("Páginas", "")
    data["language"] = data.get("language") or details.get("Idioma", "")
    data["dimensions"] = re.sub(r"\s+|mm", "", details.get("Dimensões", ""))
    data["cover"] = details.get("Encadernação", "")
    data["subject"] = details.get("Classificação Temática", "")
    # cover image: the page's og:image is the large version
    for tag in re.findall(r"<meta\b[^>]*>", page):
        if 'og:image"' in tag:
            m = re.search(r'content="([^"]+)"', tag)
            if m:
                data["image"] = html.unescape(m.group(1))
                break
    data["isbn"] = data.get("isbn") or details.get("ISBN", isbn)
    return data


# ---------- manual backups: database only, or database + covers (zip) ----------

def make_backup(name, with_covers):
    """Write a backup into the manual backup folder and return its path."""
    return write_backup(db_path(name), MANUAL_BACKUP_DIR, os.path.join(DB_DIR, "covers"), with_covers)


def write_backup(src, folder, covers, with_covers):
    """Copy a database (and its covers, in a .zip) into a folder; returns the new file."""
    if not os.path.exists(src):
        raise FileNotFoundError("the database file does not exist")
    os.makedirs(folder, exist_ok=True)
    base = os.path.splitext(os.path.basename(src))[0]
    stamp = f"{datetime.now():%Y%m%d-%H%M%S}"
    with lock:
        if not with_covers:
            dest = os.path.join(folder, f"{base}-{stamp}.sqlite3")
            shutil.copy2(src, dest)
            return dest
        dest = os.path.join(folder, f"{base}-with-covers-{stamp}.zip")
        with zipfile.ZipFile(dest + ".part", "w", zipfile.ZIP_DEFLATED) as z:
            z.write(src, os.path.basename(src))
            if os.path.isdir(covers):
                for f in sorted(os.listdir(covers)):
                    p = os.path.join(covers, f)
                    if os.path.isfile(p) and not f.endswith(".tmp"):
                        # images are already compressed
                        z.write(p, "covers/" + f, compress_type=zipfile.ZIP_STORED)
    os.replace(dest + ".part", dest)
    return dest


# ---------- scheduled backups: every day or every week at a time, for each database ----------
#   "backup": {…, "schedule": {"freq": "daily" | "weekly", "time": "HH:MM", "day": 0-6 (Monday = 0),
#                              "onlyChanged": true, "covers": true}}
# They run while the server is running; one missed earlier the same day/week runs when it starts.

def schedule_slot(sch, now):
    """The latest time the schedule was due, not after now (None if not set)."""
    try:
        hh, mm = [int(x) for x in str(sch.get("time") or "").split(":")[:2]]
    except ValueError:
        return None
    slot = now.replace(hour=hh, minute=mm, second=0, microsecond=0)
    if sch.get("freq") == "weekly":
        slot -= timedelta(days=(slot.weekday() - int(sch.get("day", 0))) % 7)
        if slot > now:
            slot -= timedelta(days=7)
    elif sch.get("freq") == "daily":
        if slot > now:
            slot -= timedelta(days=1)
    else:
        return None
    return slot


def next_run(sch, now=None):
    now = now or datetime.now()
    slot = schedule_slot(sch, now)
    if slot is None:
        return None
    return slot + timedelta(days=7 if sch.get("freq") == "weekly" else 1)


def scheduled_state(file, key, value=None):
    k = state_key(file)
    if value is None:
        return load_state().get(key, {}).get(k)
    with state_lock:
        st = load_state()
        st.setdefault(key, {})[k] = value
        with open(STATE + ".tmp", "w", encoding="utf-8") as f:
            json.dump(st, f, ensure_ascii=False, indent=1)
        os.replace(STATE + ".tmp", STATE)


def run_scheduled(e):
    """One scheduled backup of a database, to where its backups go."""
    b = e.get("backup") or {}
    sch = b.get("schedule") or {}
    folder, file = entry_paths(e)
    now = datetime.now().isoformat(timespec="seconds")
    if sch.get("onlyChanged", True) and not backup_pending(file):
        scheduled_state(file, "scheduledStatus", {"time": now, "ok": True, "skipped": True, "message": "no changes since the last backup"})
        return
    target = backup_target(e)
    where = backup_folder(e)
    dest_dir = os.path.join(folder, ".backup-tmp") if target == "ftp" else os.path.join(where, "scheduled")
    try:
        p = write_backup(file, dest_dir, os.path.join(folder, "covers"), sch.get("covers", True))
        msg = [] if target == "ftp" else [show_path(p)]
        if target in ("ftp", "both"):
            try:
                base = os.path.splitext(os.path.basename(file))[0] + ("-with-covers-" if p.endswith(".zip") else "-")
                msg.append("ftp://" + ftp_upload(p, ftp_settings(e), prune=(base, os.path.splitext(p)[1])))
            finally:
                if target == "ftp":
                    os.remove(p)
        if target != "ftp" and KEEP > 0:        # keep the newest KEEP scheduled copies
            ext = os.path.splitext(p)[1]
            old = sorted(f for f in os.listdir(dest_dir) if f.endswith(ext))
            for f in old[:-KEEP]:
                try:
                    os.remove(os.path.join(dest_dir, f))
                except OSError:
                    pass
        mark_backup(file)
        scheduled_state(file, "scheduledStatus", {"time": now, "ok": True, "message": " · ".join(msg)})
        print(f"  scheduled backup of {e.get('alias')}: {' · '.join(msg)}")
    except Exception as err:
        scheduled_state(file, "scheduledStatus", {"time": now, "ok": False, "message": str(err)})
        print(f"  scheduled backup of {e.get('alias')} FAILED: {err}")


def scheduler():
    while True:
        try:
            now = datetime.now()
            for e in load_databases()["databases"]:
                sch = (e.get("backup") or {}).get("schedule")
                slot = schedule_slot(sch, now) if sch else None
                if slot is None:
                    continue
                file = entry_paths(e)[1]
                if not os.path.exists(file):
                    continue
                last = scheduled_state(file, "lastScheduled")
                if last is None:            # just set up: start counting from now
                    scheduled_state(file, "lastScheduled", now.timestamp())
                    continue
                if last < slot.timestamp():
                    scheduled_state(file, "lastScheduled", now.timestamp())
                    run_scheduled(e)
        except Exception as err:
            print(f"  scheduler: {err}")
        time.sleep(30)


def shared_ftp():
    return {k: cfg.get("ftp", k) for k in FTP_KEYS}


def ftp_settings(e=None):
    """FTP server of a database (the active one by default): its own, or the shared [ftp]."""
    own = ((e if e is not None else active_entry()).get("backup") or {}).get("ftp")
    if own and own.get("host"):
        s = {k: str(own.get(k, "")) for k in FTP_KEYS}
        s["port"] = s["port"] or "21"
        s["passive"] = s["passive"] or "yes"
        return s
    return shared_ftp()


def _yes(v):
    return str(v).strip().lower() in ("1", "yes", "true", "on")


def ftp_open(s):
    """Connect, log in and go to the backup folder (created if missing)."""
    if not s.get("host"):
        raise RuntimeError("no FTP server set up for this database (Settings -> Backup) or in etc/server.ini [ftp]")
    tls = _yes(s.get("tls"))
    ftp = ftplib.FTP_TLS() if tls else ftplib.FTP()
    ftp.connect(s["host"], int(s.get("port") or 21), timeout=30)
    try:
        ftp.login(s.get("user") or "anonymous", s.get("password") or "")
        if tls:
            ftp.prot_p()
        ftp.set_pasv(_yes(s.get("passive", "yes")))
        for part in [p for p in (s.get("dir") or "").split("/") if p]:
            try:
                ftp.cwd(part)
            except ftplib.error_perm:
                ftp.mkd(part)
                ftp.cwd(part)
    except Exception:
        ftp.close()
        raise
    return ftp


def ftp_close(ftp):
    try:
        ftp.quit()
    except Exception:
        ftp.close()


def ftp_where(s, name=""):
    d = (s.get("dir") or "").strip("/")
    return f'{s["host"]}{"/" + d if d else ""}/{name}'


def ftp_upload(path, s=None, prune=None):
    """Send a file to the database's FTP server. prune=(prefix, ext): then keep only the newest
    KEEP files with that name pattern there (automatic backups)."""
    s = s or ftp_settings()
    ftp = ftp_open(s)
    try:
        with open(path, "rb") as f:
            ftp.storbinary("STOR " + os.path.basename(path), f)
        if prune and KEEP > 0:
            prefix, ext = prune
            pat = re.compile(re.escape(prefix) + r"\d{8}-\d{6}" + re.escape(ext) + "$")
            try:
                names = sorted(n.rsplit("/", 1)[-1] for n in ftp.nlst())
            except ftplib.error_perm:
                names = []
            for n in [n for n in names if pat.match(n)][:-KEEP]:
                try:
                    ftp.delete(n)
                except ftplib.all_errors:
                    pass
    finally:
        ftp_close(ftp)
    return ftp_where(s, os.path.basename(path))


def ftp_test(s):
    ftp = ftp_open(s)
    try:
        try:
            n = len(ftp.nlst())
        except ftplib.error_perm:
            n = 0
    finally:
        ftp_close(ftp)
    return {"ok": True, "where": ftp_where(s), "files": n}


def backup_info():
    """What Settings -> Backup shows for the active database (passwords are never sent)."""
    e = active_entry()
    b = e.get("backup") or {}
    own = b.get("ftp") if (b.get("ftp") or {}).get("host") else None
    shared = shared_ftp()
    eff = ftp_settings(e)
    covers = os.path.join(DB_DIR, "covers")
    return {
        "alias": ACTIVE["alias"],
        "target": backup_target(e),
        "folder": show_path(BACKUP_DIR), "folderStored": b.get("folder", ""),
        "defaultFolder": show_path(os.path.join(DB_DIR, "backups")),
        "dir": show_path(MANUAL_BACKUP_DIR),
        "ownFtp": bool(own),
        "ftpForm": {k: (own or {}).get(k, "") for k in FTP_KEYS if k != "password"},
        "hasPassword": bool((own or {}).get("password")),
        "sharedFtp": shared["host"] and ftp_where(shared),
        "ftp": bool(eff["host"]), "ftpHost": eff["host"], "ftpDir": eff["dir"], "ftpWhere": eff["host"] and ftp_where(eff),
        "keep": KEEP, "every": round(BACKUP_EVERY / 60),
        "last": backup_status.get(ACTIVE["alias"]),
        "auto": b.get("auto", True) is not False,
        "schedule": b.get("schedule") or None,
        "nextRun": (lambda n: n and n.isoformat(timespec="minutes"))(next_run(b["schedule"])) if b.get("schedule") else None,
        "scheduled": scheduled_state(ACTIVE["file"], "scheduledStatus"),
        "covers": len(os.listdir(covers)) if os.path.isdir(covers) else 0,
    }


def save_backup_settings(req):
    """Settings -> Backup -> Save: target, local folder and FTP server of the active database."""
    data = load_databases()
    e = next((d for d in data["databases"] if d.get("alias") == ACTIVE["alias"]), None)
    if e is None:
        raise ValueError("the active database is not in the list")
    old = e.get("backup") or {}
    b = {"target": req.get("target") if req.get("target") in TARGETS else "local"}
    folder = (req.get("folder") or "").strip()
    if folder:
        full = resolve_folder(folder)
        os.makedirs(full, exist_ok=True)        # also checks that it can be written
        test = os.path.join(full, ".write-test")
        with open(test, "w") as f:
            f.write("ok")
        os.remove(test)
        if os.path.normpath(full) != os.path.normpath(os.path.join(entry_paths(e)[0], "backups")):
            b["folder"] = stored_folder(full)
    f = req.get("ftp")
    if f and (f.get("host") or "").strip():
        own = {k: str(f.get(k, "")).strip() for k in FTP_KEYS if k != "password"}
        own["tls"] = "yes" if _yes(f.get("tls")) else "no"
        own["passive"] = "yes" if _yes(f.get("passive", "yes")) else "no"
        pw = f.get("password")
        own["password"] = pw if pw else (old.get("ftp") or {}).get("password", "")
        b["ftp"] = own
    if b["target"] != "local" and not ftp_settings({"backup": b})["host"]:
        raise ValueError("fill in an FTP server, or keep the backups in the local folder")
    b["auto"] = req.get("auto", True) is not False
    sch = req.get("schedule")
    if sch and sch.get("freq") in ("daily", "weekly"):
        if not re.match(r"^([01]?\d|2[0-3]):[0-5]\d$", str(sch.get("time") or "")):
            raise ValueError("the time of the scheduled backup must be like 21:30")
        b["schedule"] = {"freq": sch["freq"], "time": sch["time"], "day": max(0, min(6, int(sch.get("day") or 0))),
                         "onlyChanged": sch.get("onlyChanged", True) is not False, "covers": sch.get("covers", True) is not False}
        if b["schedule"] != old.get("schedule"):    # count from now: no backup for a time already past
            scheduled_state(ACTIVE["file"], "lastScheduled", time.time())
    e["backup"] = b
    save_databases(data)
    activate(ACTIVE["alias"], save=False)       # the backup folder may have changed
    return backup_info()


def ftp_form(req):
    """FTP settings typed in the form (an empty password = the one already saved)."""
    f = req.get("ftp") or {}
    if not (f.get("host") or "").strip():
        return shared_ftp()
    s = {k: str(f.get(k, "")).strip() for k in FTP_KEYS}
    if not f.get("password"):
        s["password"] = ((active_entry().get("backup") or {}).get("ftp") or {}).get("password", "")
    return s


FONTS = ["oswald-latin-500-normal", "oswald-latin-600-normal",
         "fira-sans-latin-400-normal", "fira-sans-latin-400-italic",
         "fira-sans-latin-600-normal", "fira-sans-latin-700-normal"]


def fetch_fonts(strict=False):
    """Download the web fonts into css/fonts/ so the theme looks right offline."""
    folder = os.path.join(ROOT, "css", "fonts")
    os.makedirs(folder, exist_ok=True)
    for name in FONTS:
        dest = os.path.join(folder, name + ".woff2")
        if os.path.exists(dest):
            continue
        family, rest = name.split("-latin-")
        url = f"https://cdn.jsdelivr.net/fontsource/fonts/{family}@latest/latin-{rest}.woff2"
        try:
            with urllib.request.urlopen(url, timeout=30) as r:
                data = r.read()
            with open(dest + ".part", "wb") as out:
                out.write(data)
            os.replace(dest + ".part", dest)
            print(f"  fonts: downloaded css/fonts/{name}.woff2")
        except Exception as e:
            print(f"  fonts: could not download {name} ({e})")
            if strict:
                raise
            return


# set by the Windows desktop app (desktop/gabo_desktop.py): called when ⏻ stops the server
on_shutdown = None


def start_server(open_browser=None):
    """Open the databases and the HTTP port; returns (httpd, url). main() then serves forever;
    the desktop app serves it in a thread and shows the url in its own window."""
    try:
        activate(cfg.get("data", "active") or None, save=False)
        if not os.path.exists(ACTIVE["file"]):
            # e.g. a list made on another computer: open the first database that exists here
            missing = dict(ACTIVE)
            for d in load_databases()["databases"]:
                if os.path.exists(entry_paths(d)[1]):
                    activate(d["alias"], save=False)
                    break
            print(f"WARNING: database \"{missing['alias']}\" not found on this computer: {missing['file']}")
            if ACTIVE["alias"] != missing["alias"]:
                print(f"         opening \"{ACTIVE['alias']}\" instead. Fix the folder in Settings or etc/databases.json.")
    except Exception as e:
        sys.exit(f"Cannot open the databases list ({DBLIST}): {e}")
    print(f"Database: {ACTIVE['alias']} ({ACTIVE['file']})")
    merge_new_texts()
    port = PORT
    httpd = None
    for attempt in range(10):
        try:
            httpd = http.server.ThreadingHTTPServer((HOST, port), Handler)
            break
        except OSError:
            port += 1
    if httpd is None:
        sys.exit(f"Could not open any port between {PORT} and {port}.")
    local = "127.0.0.1" if HOST in ("0.0.0.0", "", "::") else HOST
    url = f"http://{local}:{port}/index.html"
    print(f"Gabo {VERSION} running at {url}")
    if local != HOST:
        print(f"  open to the network: http://<this computer's name or IP>:{port}/index.html")
        if not PASSWORD:
            print("  WARNING: no password set ([server] password in etc/server.ini): anyone on the network can use it")
    threading.Thread(target=scheduler, daemon=True).start()
    digital_covers.resume()
    if SQLJS_DOWNLOAD:
        threading.Thread(target=fetch_sqljs, daemon=True).start()
        threading.Thread(target=fetch_fonts, daemon=True).start()
    if OPEN_BROWSER if open_browser is None else open_browser:
        threading.Timer(0.6, lambda: webbrowser.open(url)).start()
    return httpd, url


def main():
    httpd, url = start_server()
    print("Close this window (or press Ctrl+C) to stop.\n")
    try:
        httpd.serve_forever()
    except KeyboardInterrupt:
        print("\nStopping.")


if __name__ == "__main__":
    if "--prepare" in sys.argv:
        # used when building a release: put sql.js and the fonts in the folder, then stop
        fetch_sqljs(strict=True)
        fetch_fonts(strict=True)
        sys.exit(0)
    main()
