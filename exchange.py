"""
Library - Export Data and Import Data. There is only one format: a .zip with everything of the chosen books.

  gabo.json                    the books with all their fields, their lists (shelves, types…) and the list of the files
  files/Author/Title.epub      the digital files
  covers/<number>.jpg

The .zip and the folder it makes when it is unpacked are imported in the same way, and so are the ones made by older
versions. What is exported or imported is only read; nothing that exists is replaced (a second one is "name (2)").
"""
import hashlib
import json
import os
import re
import secrets
import shutil
import sqlite3
import tempfile
import threading
import time
import zipfile
from pathlib import Path

import digital
from digital import Message

HEAD, OLD_DATABASE = "gabo.json", "gabo-database.json"
# the short lists, which have more than a name (order, size of the shelves): table -> its name column, the book columns
LISTS = {"locals": ("local_name", ("pu_local", "pu_local_new")), "types": ("ty_name", ("pu_type",)), "status": ("status_name", ("pu_status",)),
         "languages": ("language_name", ("pu_language",)), "conditions": ("condition_name", ("pu_condition",)), "covers": ("cover_name", ("pu_cover",)),
         "classifications": ("classification_name", ("pu_classification",)), "sizes": ("size_name", ("pu_dimensions",))}
MAX_JSON, MAX_COVER, PIECE = 500 * 1024 * 1024, 20 * 1024 * 1024, 1024 * 1024

jobs = {}               # token -> an export or import that is being done
lock = threading.RLock()


def job(token):
    j = jobs.get(token)
    if not j:
        raise Message("It was interrupted. Start again.")
    j["time"] = time.time()
    return j


def new_job(j):
    for token, old in list(jobs.items()):               # left behind: the page was closed in the middle
        if time.time() - old["time"] > 6 * 3600:
            close(token)
    token = secrets.token_hex(8)
    jobs[token] = {**j, "time": time.time()}
    return token


def close(token, undo=False):
    """The end of a job, or its cancelling: an unfinished .zip is taken away, and with undo the copies made too."""
    with lock:
        j = jobs.pop(token, None)
        if not j:
            return {}
        if j.get("zip"):
            j["zip"].close()
        if j.get("part") and os.path.exists(j["part"]):
            os.unlink(j["part"])
        for made in j.get("made", []) if undo else []:
            try:
                digital.undo(made)
            except (OSError, KeyError) as e:
                print(f"  import: a copy could not be taken back: {e}")
        return {}


def rows(c, sql, *args):
    cur = c.execute(sql, args)
    names = [d[0] for d in cur.description]
    return [dict(zip(names, r)) for r in cur]


def tables(c):
    return {r[0] for r in c.execute("SELECT name FROM sqlite_master WHERE type='table'")}


def read_only(file):
    return sqlite3.connect(Path(file).as_uri() + "?mode=ro", uri=True)


# ---------- export ----------

def export_start(folder, name, file, ids, covers, source):
    folder = Path(str(folder or ""))
    if not folder.is_dir():
        raise Message("There is no folder:\n{path}", path=str(folder))
    order = {int(i): n for n, i in enumerate(ids or [])}
    c = read_only(file)
    try:
        there = tables(c)
        books = sorted((b for b in rows(c, "SELECT * FROM books") if b["pu_id"] in order), key=lambda b: order[b["pu_id"]])
        files = [f for f in rows(c, "SELECT * FROM files WHERE file_approved=1 ORDER BY file_id") if f["file_book"] in order] if "files" in there else []
        lists = {}
        for table, (key, cols) in LISTS.items():
            if table in there:
                used = {b.get(col) for b in books for col in cols}
                lists[table] = [{k: v for k, v in r.items() if not re.fullmatch(r"\w+_id", k)} for r in rows(c, f"SELECT * FROM {table}") if r[key] in used]
    finally:
        c.close()
    if not books:
        raise Message("There are no books to export.")
    pictures = {b["pu_id"]: p for b in books for p in [os.path.join(covers, f"{b['pu_id']}.jpg")] if os.path.isfile(p)}
    need = sum(f["file_size"] or 0 for f in files) + sum(map(os.path.getsize, pictures.values()))
    free = shutil.disk_usage(str(folder)).free
    if need * 1.01 + 50 * 1024 * 1024 > free:
        raise Message("There is not enough space there: {need} GB needed, {free} GB free.", need=round(need / 1e9 + 0.05, 1), free=round(free / 1e9, 1))
    name = digital.clean_part(name) or "gabo"
    part = str(folder / f"{name[:150]}.{secrets.token_hex(3)}.part")
    try:
        z = zipfile.ZipFile(part, "x", zipfile.ZIP_STORED)
    except OSError as e:
        raise Message("The file could not be made:\n{error}", error=e.strerror or str(e))
    titles = {b["pu_id"]: b for b in books}
    token = new_job({"zip": z, "part": part, "dest": folder / f"{name}.zip", "books": books, "files": files, "lists": lists, "covers": pictures,
                     "source": source, "names": set(), "done": {}})
    return {"token": token, "files": [{"id": f["file_id"], "title": titles[f["file_book"]]["pu_title"]} for f in files]}


def export_file(token, file_id, path):
    """Puts one digital file in the .zip, and reads it back from there to compare."""
    with lock:
        j = job(token)
        f = next(x for x in j["files"] if x["file_id"] == int(file_id))
        book = next(b for b in j["books"] if b["pu_id"] == f["file_book"])
        path = digital.original(str(path))
        ext = os.path.splitext(path)[1].lower()
        place = "/".join(p for p in (digital.clean_part(book.get(k) or "", 90) for k in ("pu_author", "pu_title")) if p) or "_"
        name, n = f"files/{place}{ext}", 2
        while name.casefold() in j["names"]:
            name, n = f"files/{place} ({n}){ext}", n + 1
        j["names"].add(name.casefold())
        size, sha = os.path.getsize(path), hashlib.sha256()
        info = zipfile.ZipInfo(name, time.localtime(max(os.path.getmtime(path), 315619200))[:6])
        info.file_size = size
        with open(path, "rb") as source, j["zip"].open(info, "w", force_zip64=size > 1 << 30) as out:
            while piece := source.read(PIECE):
                sha.update(piece)
                out.write(piece)
        back = hashlib.sha256()
        with j["zip"].open(name) as made:
            while piece := made.read(PIECE):
                back.update(piece)
        if back.digest() != sha.digest():
            raise Message("The copy is not identical to the original; it was removed.")
        j["done"].setdefault(book["pu_id"], []).append({"path": name, "name": f["file_name"], "size": info.file_size, "hash": sha.hexdigest()})
        return {}


def export_finish(token):
    with lock:
        j = job(token)
        z, books = j["zip"], []
        for b in j["books"]:
            out = {k: v for k, v in b.items() if k != "pu_file_size" and not isinstance(v, bytes)}
            if b["pu_id"] in j["covers"]:
                out["cover"] = f"covers/{b['pu_id']}.jpg"
                z.write(j["covers"][b["pu_id"]], out["cover"])
            if b["pu_id"] in j["done"]:
                out["files"] = j["done"][b["pu_id"]]
            books.append(out)
        files = sum(map(len, j["done"].values()))
        head = {"app": "Gabo", "kind": "gabo-data", "format": 2, "exported": time.strftime("%Y-%m-%dT%H:%M:%S"), "source": j["source"],
                "books": len(books), "covers": len(j["covers"]), "files": files}
        z.writestr(HEAD, json.dumps({"manifest": head, "lists": j["lists"], "books": books}, ensure_ascii=False, indent=1), zipfile.ZIP_DEFLATED)
        z.close()
        dest = digital.free_name(j["dest"])
        os.rename(j["part"], str(dest))
        jobs.pop(token)
        return {"file": dest.name, "folder": str(dest.parent), "size": dest.stat().st_size, "books": len(books), "covers": len(j["covers"]), "files": files}


# ---------- import ----------

class Folder:
    def __init__(self, root):
        self.root = Path(root)

    def path(self, name):
        parts = name.split("/")
        if any(p in ("", ".", "..") or "\\" in p or "\0" in p or (os.name == "nt" and ":" in p) for p in parts):
            return None
        path = self.root.joinpath(*parts)
        try:
            path.resolve().relative_to(self.root.resolve())
        except ValueError:
            return None
        return path if path.is_file() else None

    def size(self, name):
        path = self.path(name)
        return path.stat().st_size if path else None

    def open(self, name):
        return open(str(self.path(name)), "rb")

    def close(self):
        pass


class Zip:
    def __init__(self, file):
        try:
            self.z = zipfile.ZipFile(file)
        except (zipfile.BadZipFile, OSError):
            raise Message("This .zip is damaged, or it is not complete.")
        self.names = {i.filename: i for i in self.z.infolist() if not i.is_dir()}
        # the folder may have been zipped again by hand: then everything is inside it
        tops = [n[:-len(h)] for h in (HEAD, "books.json") for n in self.names if n.endswith("/" + h) and n.count("/") == 1 and not n.startswith("__MACOSX")]
        self.top = "" if HEAD in self.names or "books.json" in self.names or not tops else tops[0]

    def size(self, name):
        i = self.names.get(self.top + name)
        return i.file_size if i else None

    def open(self, name):
        return self.z.open(self.top + name)

    def close(self):
        self.z.close()


def open_source(path):
    path = Path(str(path or ""))
    if path.name in (HEAD, OLD_DATABASE):
        path = path.parent
    if path.is_dir():
        heads = (HEAD, OLD_DATABASE, "books.json")
        if not any((path / h).is_file() for h in heads):
            inside = [p for p in path.iterdir() if p.is_dir() and any((p / h).is_file() for h in heads)]
            if len(inside) == 1:
                path = inside[0]
        return path, Folder(path)
    if not path.is_file():
        raise Message("It is not there any more:\n{path}", path=str(path))
    return path, Zip(str(path))


def read_json(source, name):
    if source.size(name) > MAX_JSON:
        raise Message("The file {name} can't be read.", name=name)
    try:
        with source.open(name) as f:
            return json.loads(f.read().decode("utf-8-sig"))
    except (ValueError, OSError, zipfile.BadZipFile):
        raise Message("The file {name} can't be read.", name=name)


def read_old_database(root):
    """A folder of "Export everything" (versions 1.0 and 1.1): the database itself."""
    data = read_json(Folder(root), OLD_DATABASE)
    name = str(data.get("database") or "") if isinstance(data, dict) else ""
    if not re.fullmatch(r"[a-z0-9_]+\.sqlite3", name) or not (root / name).is_file():
        raise Message("The file {name} can't be read.", name=OLD_DATABASE)
    try:
        c = read_only(root / name)
        try:
            books, there = rows(c, "SELECT * FROM books"), tables(c)
            files = rows(c, "SELECT * FROM files WHERE file_approved=1 AND COALESCE(file_stored, '')<>''") if "files" in there else []
            lists = {t: rows(c, f"SELECT * FROM {t}") for t in LISTS if t in there}
        finally:
            c.close()
    except sqlite3.Error:
        raise Message("The file {name} can't be read.", name=name)
    hashes = {f.get("path"): f.get("hash") for f in data.get("files") or [] if isinstance(f, dict)}
    of = {}
    for f in files:
        of.setdefault(f["file_book"], []).append({"path": "files/" + f["file_stored"], "name": f["file_name"], "hash": hashes.get(f["file_stored"])})
    return {"manifest": {"source": data.get("alias"), "exported": data.get("exported")}, "lists": lists, "books": [{**b, "files": of.get(b["pu_id"], [])} for b in books]}


def simple(d, name):
    return {k: v for k, v in d.items() if re.fullmatch(name, str(k)) and (v is None or isinstance(v, (str, int, float)))} if isinstance(d, dict) else {}


def import_open(path):
    """Everything in it is checked: it can come from somebody else. The books go to the page, which looks for repeated ones."""
    path, source = open_source(path)
    try:
        if source.size(HEAD) is not None:
            data = read_json(source, HEAD)
        elif isinstance(source, Folder) and source.size(OLD_DATABASE) is not None:
            data = read_old_database(path)
        elif source.size("books.json") is not None:         # the packages of the first versions
            data = {"manifest": read_json(source, "manifest.json") if source.size("manifest.json") is not None else {}, "books": read_json(source, "books.json")}
        else:
            raise Message("It was not made with Export Data: there is no gabo.json in it.")
        if not isinstance(data, dict) or not isinstance(data.get("books"), list):
            raise Message("The file {name} can't be read.", name=HEAD)
        head = data.get("manifest") if isinstance(data.get("manifest"), dict) else {}
        if isinstance(head.get("format"), int) and head["format"] > 2:
            raise Message("It was made by a newer Gabo. Update this one first.")
        books, items, covers, missing, size = [], [], {}, [], 0
        for b in data["books"]:
            fields = simple(b, r"pu_\w{1,40}")
            fields.pop("pu_file_size", None)
            old = fields.pop("pu_id", None)
            if not fields:
                continue
            fields["pu_title"] = str(fields.get("pu_title") or "?")
            cover = f"covers/{old}.jpg"
            if isinstance(old, int) and 0 < (source.size(cover) or 0) <= MAX_COVER:
                covers[len(books)] = cover
            files = []
            for f in b.get("files") if isinstance(b.get("files"), list) else []:
                place = str(f.get("path") if isinstance(f, dict) else f)
                there = source.size(place) if digital.accepted(place.rsplit("/", 1)[-1]) else None
                if there is None:
                    missing.append(f"{fields['pu_title']}: {place}"[:300])
                    continue
                files.append({"n": len(items), "name": str(f.get("name") or place.rsplit("/", 1)[-1])[:255], "ext": os.path.splitext(place)[1][1:].lower(),
                              "size": there, "hash": str(f.get("hash") or "") if re.fullmatch(r"[0-9a-f]{64}", str(f.get("hash") or "")) else ""})
                items.append((place, files[-1]["hash"], there))
                size += there
            books.append({"data": fields, "files": files, "cover": len(books) in covers, "number": old if isinstance(old, int) and 0 < old < 1 << 31 else None})
        if not books:
            raise Message("There are no books in it.")
        found = data.get("lists") if isinstance(data.get("lists"), dict) else {}
        lists = {t: [r for r in (simple(x, r"[a-z]\w{1,40}") for x in found[t]) if r.get(LISTS[t][0])] for t in LISTS if isinstance(found.get(t), list)}
    except BaseException:
        source.close()
        raise
    token = new_job({"zip": source, "items": items, "covers": covers, "made": []})
    return {"token": token, "name": path.name, "source": str(head.get("source") or "")[:200], "exported": str(head.get("exported") or "")[:24],
            "books": books, "lists": lists, "missing": missing, "size": size}


def import_file(token, n, root, place):
    """Copies one digital file to the files folder of the open database, and compares the copy."""
    with lock:
        j = job(token)
        name, digest, size = j["items"][int(n)]
        source, temp = j["zip"], None
        try:
            if isinstance(source, Folder):
                path = str(source.path(name) or "")
            else:
                temp = tempfile.mkdtemp(prefix="gabo-")
                path = os.path.join(temp, "file" + os.path.splitext(name)[1].lower())
                with source.open(name) as f, open(path, "wb") as out:
                    shutil.copyfileobj(f, out, PIECE)           # a damaged .zip gives an error here
            got = digital.storage.file_hash(digital.original(path))
            made = digital.copy_in(root, path, got, place)
        except (zipfile.BadZipFile, EOFError):
            raise Message("This .zip is damaged, or it is not complete.")
        finally:
            if temp:
                shutil.rmtree(temp, ignore_errors=True)
        j["made"].append(made["token"])
        return {"stored": made["stored"], "hash": made["hash"], "size": size, "changed": bool(digest) and digest != got}


def import_covers(token, where, cover_path):
    """where: {number of the book in the list: its number in the database}."""
    with lock:
        j, n = job(token), 0
        for i, book in (where or {}).items():
            name = j["covers"].get(int(i))
            if not name:
                continue
            with j["zip"].open(name) as f:
                data = f.read(MAX_COVER + 1)
            dest = cover_path(int(book))
            if data[:2] != b"\xff\xd8":                          # not a picture
                continue
            os.makedirs(os.path.dirname(dest), exist_ok=True)
            with open(dest + ".part", "wb") as f:
                f.write(data)
            os.replace(dest + ".part", dest)
            n += 1
        return {"placed": n}
