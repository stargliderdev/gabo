"""Digital books, magazines and documents: reading what a file says about itself, and copying it to the
files folder (a local folder, a network share or an FTP server).

The original files are only ever read. Every copy is read back and compared before it counts, and
nothing here replaces a file: a name that is taken gets a number. Standard library only.
"""
import hashlib
import html
import json
import mmap
import os
import re
import secrets
import shutil
import struct
import subprocess
import sys
import tempfile
import threading
import time
import unicodedata
import zipfile
import zlib
import xml.etree.ElementTree as ET
from pathlib import Path

import file_storage as storage
import places
import shares

TYPES = {".epub": "application/epub+zip", ".mobi": "application/x-mobipocket-ebook",
         ".azw": "application/vnd.amazon.ebook", ".azw3": "application/vnd.amazon.ebook", ".pdf": "application/pdf",
         ".docx": "application/vnd.openxmlformats-officedocument.wordprocessingml.document", ".doc": "application/msword",
         ".odt": "application/vnd.oasis.opendocument.text", ".rtf": "application/rtf",
         ".txt": "text/plain; charset=utf-8", ".djvu": "image/vnd.djvu"}
EXTENSIONS = tuple(TYPES)
DEFAULT_PATTERN = "{type}/{author}/{serie} - {title}"
MAX_FILES = 20000                 # in one go
MAX_PART = 30 * 1024 * 1024       # the biggest piece read from inside a file (a cover, a description)

lock = threading.RLock()          # one copy at a time (the FTP connection can't be shared either)


class Message(ValueError):
    """A message for the page: the text (translated there) and the values of its {words}."""

    def __init__(self, text, **values):
        super().__init__(text)
        self.values = values


# ---------- finding the files ----------

def accepted(name):
    return not name.startswith(".") and name.lower().endswith(EXTENSIONS)


def find_files(paths, deep=True, skip=None):
    """({path, name, size}, how many of other kinds) for the chosen folders and files. Hidden ones are left
    out, and so is the files folder (skip): the copies are not read back in."""
    out, seen, others = [], set(), 0
    skip = os.path.normcase(os.path.realpath(skip)) if skip else None

    def skipped(folder):
        here = os.path.normcase(os.path.realpath(folder))
        return bool(skip) and (here == skip or here.startswith(skip.rstrip(os.sep) + os.sep))

    def add(path):
        nonlocal others
        if os.path.basename(path).startswith(".") or path in seen:
            return
        seen.add(path)
        if not accepted(path):
            others += 1
            return
        try:
            out.append({"path": path, "name": os.path.basename(path), "size": os.path.getsize(path)})
        except OSError:
            return
        if len(out) > MAX_FILES:
            raise Message("More than {n} files: choose a smaller folder.", n=MAX_FILES)

    for chosen in paths:
        chosen = os.path.abspath(str(chosen))
        if os.path.isdir(chosen):
            for here, folders, names in os.walk(chosen):
                folders[:] = sorted((d for d in folders if deep and not d.startswith(".") and not skipped(os.path.join(here, d))), key=str.lower)
                if not skipped(here):
                    for n in sorted(names, key=str.lower):
                        add(os.path.join(here, n))
        elif os.path.isfile(chosen):
            if not skipped(os.path.dirname(chosen)):
                add(chosen)
        else:
            raise Message("It is not there any more:\n{path}", path=chosen)
    return out, others


def original(path):
    """An original file, checked: one of the accepted kinds, and there."""
    path = os.path.abspath(places.here(path))
    if not accepted(os.path.basename(path)):
        raise Message("This kind of file is not accepted:\n{path}", path=path)
    if not os.path.isfile(path):
        raise Message("It is not there any more:\n{path}", path=path)
    return path


# ---------- what a file says about itself ----------

def plain(text, limit=20000):
    """Text without HTML marks."""
    text = re.sub(r"(?i)<\s*(br|/p|/div|/li)\b[^>]*>", "\n", str(text or ""))
    text = html.unescape(re.sub(r"<[^>]+>", "", text)).replace("\xa0", " ")
    text = re.sub(r"[\x00-\x08\x0e-\x1f\x7f\ufffd\ufeff]", "", text)       # e.g. the zero that ImageMagick leaves at the end
    text = re.sub(r"[ \t\r\f\v]+", " ", text)
    return re.sub(r"\s*\n\s*", "\n", text).strip()[:limit]


def line(text):
    return " ".join(plain(text, 1000).split())


def year_of(text):
    m = re.search(r"(?<!\d)(1[4-9]\d\d|20\d\d)(?!\d)", str(text or ""))
    return m[1] if m and m[1] != "0101" else ""


def isbn_of(text):
    for m in re.finditer(r"(?<!\d)(?:97[89][-\s]?)?(?:\d[-\s]?){9}[\dXx](?!\d)", str(text or "")):
        d = re.sub(r"[^\dXx]", "", m[0]).upper()
        if len(d) == 13 and sum(int(c) * (3 if i % 2 else 1) for i, c in enumerate(d)) % 10 == 0 and d[:3] in ("978", "979"):
            return d
        if len(d) == 10 and "X" not in d[:9] and sum((10 - i) * (10 if c == "X" else int(c)) for i, c in enumerate(d)) % 11 == 0 and len(set(d)) > 1:
            return d
    return ""


def tag(el):
    return el.tag.rsplit("}", 1)[-1].lower() if isinstance(el.tag, str) else ""


def attr(el, name):
    return next((v for k, v in el.attrib.items() if k.rsplit("}", 1)[-1] == name), "")


def parse_xml(data):
    if b"<!ENTITY" in data:
        raise ValueError("XML with entities")
    return ET.fromstring(data)


def zip_part(z, name):
    try:
        info = z.getinfo(name)
    except KeyError:
        return None
    return z.read(info) if info.file_size <= MAX_PART else None


def zip_join(base, href):
    from urllib.parse import unquote
    parts = []
    for p in (os.path.dirname(base) + "/" + unquote(href.split("#")[0])).split("/"):
        if p == "..":
            parts = parts[:-1]
        elif p not in ("", "."):
            parts.append(p)
    return "/".join(parts)


def epub_package(z):
    box = parse_xml(zip_part(z, "META-INF/container.xml") or b"<x/>")
    opf = next((e.get("full-path") for e in box.iter() if tag(e) == "rootfile" and e.get("full-path")), None)
    opf = opf or next((n for n in z.namelist() if n.lower().endswith(".opf")), None)
    if not opf:
        raise ValueError("no package file")
    return opf, parse_xml(zip_part(z, opf) or b"<x/>")


def read_epub(path):
    with zipfile.ZipFile(path) as z:
        _opf, root = epub_package(z)
    out, authors, translators, subjects, dates, ids = {}, [], [], [], [], []
    refines, metas = {}, {}
    for e in root.iter():
        if tag(e) == "meta":
            if e.get("refines"):
                refines.setdefault(e.get("refines").lstrip("#"), {})[e.get("property") or ""] = line(e.text)
            if e.get("name"):
                metas[e.get("name").lower()] = e.get("content") or ""
    for e in root.iter():
        t, text = tag(e), line(e.text)
        if not text:
            continue
        if t in ("title", "publisher", "language"):
            out.setdefault(t, text)
        elif t in ("creator", "contributor"):
            role = attr(e, "role") or refines.get(e.get("id") or "", {}).get("role", "")
            if role == "trl":
                translators.append(text)
            elif t == "creator" and role in ("", "aut"):
                authors.append(text)
        elif t == "subject":
            subjects.append(text)
        elif t == "date":
            dates.append((attr(e, "event"), text))
        elif t == "identifier":
            ids.append(text)
        elif t == "description":
            out.setdefault("description", plain(e.text))
        elif t == "meta" and e.get("property") == "belongs-to-collection":
            out.setdefault("series", text)
            out.setdefault("number", refines.get(e.get("id") or "", {}).get("group-position", ""))
    if metas.get("calibre:series"):
        out["series"], out["number"] = line(metas["calibre:series"]), metas.get("calibre:series_index", "")
    dates.sort(key=lambda d: ("original" not in d[0], "publication" not in d[0], d[0] == "modification"))
    out.update(authors=authors, translators=translators, subjects=subjects, isbn=next(filter(None, map(isbn_of, ids)), ""),
               year=next(filter(None, (year_of(d[1]) for d in dates)), ""))
    return out


def cover_epub(path):
    with zipfile.ZipFile(path) as z:
        opf, root = epub_package(z)
        items = {e.get("id"): e for e in root.iter() if tag(e) == "item"}
        named = next((e.get("content") for e in root.iter() if tag(e) == "meta" and (e.get("name") or "").lower() == "cover"), None)
        images = [e for e in items.values() if (e.get("media-type") or "").startswith("image/") and "svg" not in e.get("media-type")]
        found = [e for e in items.values() if "cover-image" in (e.get("properties") or "").split()]
        found += [items[named]] if named in items else []
        found += [e for e in images if "cover" in ((e.get("id") or "") + (e.get("href") or "")).lower()]
        for e in found:
            data = zip_part(z, zip_join(opf, e.get("href") or "")) if e in images else None
            if data:
                return data
    return None


def mobi_records(f):
    head = f.read(78)
    count = struct.unpack(">H", head[76:78])[0]
    table = f.read(8 * count)
    starts = [struct.unpack(">I", table[i * 8:i * 8 + 4])[0] for i in range(count)]
    f.seek(0, 2)
    return starts + [f.tell()]


def mobi_record(f, starts, n):
    if not 0 <= n < len(starts) - 1 or not 0 < starts[n + 1] - starts[n] <= MAX_PART:
        return b""
    f.seek(starts[n])
    return f.read(starts[n + 1] - starts[n])


def mobi_head(f):
    """(record starts, {EXTH number: [bytes]}, first record, text encoding)"""
    starts = mobi_records(f)
    r = mobi_record(f, starts, 0)
    if r[16:20] != b"MOBI":
        raise ValueError("not a MOBI file")
    size, code = struct.unpack(">I", r[20:24])[0], struct.unpack(">I", r[28:32])[0]
    extra = {}
    at = 16 + size
    if r[at:at + 4] == b"EXTH":
        count = struct.unpack(">I", r[at + 8:at + 12])[0]
        at += 12
        for _ in range(min(count, 2000)):
            if at + 8 > len(r):
                break
            kind, length = struct.unpack(">II", r[at:at + 8])
            if length < 8:
                break
            extra.setdefault(kind, []).append(r[at + 8:at + length])
            at += length
    return starts, extra, r, "utf-8" if code == 65001 else "cp1252"


def read_mobi(path):
    with open(path, "rb") as f:
        _starts, extra, r, code = mobi_head(f)
    def get(n):
        return [x.decode(code, "replace") for x in extra.get(n, [])]
    offset, length = struct.unpack(">II", r[84:92])
    title = (get(503) or [r[offset:offset + length].decode(code, "replace")])[0]
    return {"title": line(title), "authors": [line(a) for a in get(100)], "publisher": line((get(101) or [""])[0]),
            "description": plain((get(103) or [""])[0]), "isbn": isbn_of(" ".join(get(104))), "subjects": [line(s) for s in get(105)],
            "year": year_of((get(106) or [""])[0]), "language": line((get(524) or [""])[0])}


def cover_mobi(path):
    with open(path, "rb") as f:
        starts, extra, r, _code = mobi_head(f)
        first = struct.unpack(">I", r[108:112])[0]
        for kind in (201, 202):
            for value in extra.get(kind, []):
                data = mobi_record(f, starts, first + int.from_bytes(value[:4], "big"))
                if data.startswith((b"\xff\xd8", b"\x89PNG", b"GIF8")):
                    return data
    return None


# ---- PDF: only its title page data, no page is interpreted ----

def pdf_text(raw):
    """A PDF string: (text) or <hex>."""
    if raw.startswith(b"<"):
        digits = re.sub(rb"[^0-9A-Fa-f]", b"", raw)
        raw = bytes.fromhex((digits + b"0" * (len(digits) % 2)).decode())
    else:
        def esc(m):
            c = m[1]
            if c[:1] in b"01234567":
                return bytes([int(c, 8) & 255])
            return {b"n": b"\n", b"r": b"\r", b"t": b"\t", b"b": b"", b"f": b""}.get(c, b"" if c in (b"\n", b"\r", b"\r\n") else c)
        raw = re.sub(rb"\\([0-7]{1,3}|\r\n|.)", esc, raw[1:-1], flags=re.S)
    if raw.startswith(b"\xfe\xff"):
        return raw[2:].decode("utf-16-be", "replace")
    if raw.startswith(b"\xff\xfe"):
        return raw[2:].decode("utf-16-le", "replace")
    if raw.startswith(b"\xef\xbb\xbf"):
        return raw[3:].decode("utf-8", "replace")
    return raw.decode("cp1252", "replace")


def pdf_object_streams(m):
    """The decompressed object streams: (object numbers and places, first, data)."""
    total = 0
    for found in re.finditer(rb"/Type\s*/ObjStm", m):
        begin = m.rfind(b"obj", max(0, found.start() - 2000), found.start())
        at = m.find(b"stream", found.end(), found.end() + 2000)
        if begin < 0 or at < 0:
            continue
        head = m[begin:at]
        n, first = re.search(rb"/N\s+(\d+)", head), re.search(rb"/First\s+(\d+)", head)
        at += 8 if m[at + 6:at + 8] == b"\r\n" else 7
        end = m.find(b"endstream", at)
        if not n or not first or end < 0:
            continue
        try:
            data = zlib.decompressobj().decompress(m[at:end], MAX_PART) if b"FlateDecode" in head else m[at:end]
        except zlib.error:
            continue
        total += len(data)
        first = int(first[1])
        try:
            numbers = [int(x) for x in data[:first].split()[:2 * int(n[1])]]
        except ValueError:
            continue
        yield dict(zip(numbers[::2], numbers[1::2])), first, data
        if total > 200 * 1024 * 1024:
            return


PDF_WHOLE = 6 * 1024 * 1024      # up to this size a PDF is searched whole


class BigPdf:
    """The start and the end of a big PDF, where its data nearly always is, and any object by its number
    (the table at the end of the file says where each one is). The pages in between are not read."""

    def __init__(self, f, size):
        self.f, self.places, self.packed = f, {}, None
        head = f.read(1024 * 1024)
        f.seek(size - 4 * 1024 * 1024)
        self.text = head + b"\n" + f.read()
        start = None
        for start in re.finditer(rb"startxref\s+(\d+)", self.text):
            pass
        if start and int(start[1]) < size:
            f.seek(int(start[1]))
            self._table(f.read(8 * 1024 * 1024))

    def _table(self, t):
        m = re.match(rb"\s*xref\s+", t)
        at = m.end() if m else None
        while at is not None:
            m = re.compile(rb"(\d+)\s+(\d+)\s*\n?").match(t, at)
            if not m:
                return
            first, at = int(m[1]), m.end()
            for n in range(int(m[2])):
                e = re.compile(rb"\s*(\d{10}) \d{5} ([nf])\s*").match(t, at)
                if not e:
                    return
                if e[2] == b"n":
                    self.places[first + n] = int(e[1])
                at = e.end()

    def object(self, number):
        if number in self.places:
            self.f.seek(self.places[number])
            t = self.f.read(20000)
            m = re.match(rb"\s*%d\s+\d+\s+obj\b" % number, t)
            if m:
                return t[m.end():].split(b"endobj")[0]
        for m in re.finditer(rb"(?<!\d)%d\s+\d+\s+obj\b" % number, self.text):
            return self.text[m.end():m.end() + 20000].split(b"endobj")[0]
        if self.packed is None:
            self.packed = {n: data[first + at:first + at + 20000] for numbers, first, data in pdf_object_streams(self.text)
                           for n, at in numbers.items()}
        return self.packed.get(number, b"")

    def follow(self, body, name):
        m = re.search(rb"/" + name + rb"\s+(\d+)\s+\d+\s+R", body)
        return self.object(int(m[1])) if m else b""


def pdf_parts(f, size):
    """(where to look, the object with the title and author, the page counts found)"""
    if size > PDF_WHOLE:
        big = BigPdf(f, size)
        last = lambda name: (re.findall(rb"/" + name + rb"\s+\d+\s+\d+\s+R", big.text) or [b""])[-1]
        locked = re.search(rb"/Encrypt\s+\d+\s+\d+\s+R", big.text)
        count = re.search(rb"/Count\s+(\d+)", big.follow(big.follow(last(b"Root"), b"Root"), b"Pages"))
        return big.text, b"" if locked else big.follow(last(b"Info"), b"Info"), [int(count[1])] if count else []
    m = f.read()
    info = None
    for info in re.finditer(rb"/Info\s+(\d+)\s+(\d+)\s+R", m):
        pass
    locked = re.search(rb"/Encrypt\s+\d+\s+\d+\s+R", m)
    body, counts = b"", [int(x[1]) for x in re.finditer(rb"/Count\s+(\d+)", m)]
    if info and not locked:
        for obj in re.finditer(rb"(?<!\d)" + info[1] + rb"\s+" + info[2] + rb"\s+obj\b", m):
            end = m.find(b"endobj", obj.end())
            body = m[obj.end():min(end if end > 0 else len(m), obj.end() + 20000)]
    if (info and not body and not locked) or not counts:
        for numbers, first, data in pdf_object_streams(m):
            if info and int(info[1]) in numbers and not locked:
                body = data[first + numbers[int(info[1])]:][:20000]
            counts += [int(x[1]) for x in re.finditer(rb"/Count\s+(\d+)", data)]
    return m, body, counts


def read_pdf(path):
    out = {}
    with open(path, "rb") as f:
        m, body, counts = pdf_parts(f, os.path.getsize(path))
        for key, name in (("title", b"Title"), ("author", b"Author"), ("date", b"CreationDate"), ("subject", b"Subject")):
            found = re.search(rb"/" + name + rb"\s*(\((?:\\.|[^\\()]|\((?:\\.|[^\\()])*\))*\)|<[0-9A-Fa-f\s]*>)", body, re.S)
            if found:
                out[key] = line(pdf_text(found[1]))
        # the newer place for the same (XMP), read when the older one is empty
        at = m.find(b"<x:xmpmeta")
        end = m.find(b"</x:xmpmeta>", at) if at >= 0 else -1
        if 0 <= at < end and end - at < 2 * 1024 * 1024:
            try:
                for e in parse_xml(m[at:end + 12]).iter():
                    if tag(e) in ("title", "creator") and "purl.org/dc" in e.tag:
                        texts = [line(x.text) for x in e.iter() if tag(x) == "li" and line(x.text)]
                        key = "title" if tag(e) == "title" else "author"
                        if texts and not out.get(key):
                            out[key] = texts[0] if key == "title" else ",".join(texts)
            except (ET.ParseError, ValueError):
                pass
    author = out.get("author", "")
    if re.search(r"(?i)^(admin\w*|user|utilizador|owner|unknown|author|autor|scan\w*|pc|hp|asus|acer|default)$", author) or "@" in author:
        author = ""
    # the title inside a PDF is nearly always wrong (the program's name, an ID…): the file name is used
    return {"authors": [a.strip() for a in re.split(r";|\s+and\s+|\s+&\s+", author) if a.strip()],
            "pages": str(max(counts)) if counts and max(counts) < 100000 else "", "isbn": isbn_of(out.get("subject", "") + " " + out.get("title", ""))}


def pdf_images(path):
    """The first page-like JPEG kept inside a PDF: the cover, in scanned books and magazines."""
    with open(path, "rb") as f, mmap.mmap(f.fileno(), 0, access=mmap.ACCESS_READ) as m:
        for n, found in enumerate(re.finditer(rb"/DCTDecode", m)):
            if n > 40:
                return None
            begin = m.rfind(b" obj", max(0, found.start() - 3000), found.start())
            at = m.find(b"stream", found.end(), found.end() + 3000)
            if begin < 0 or at < 0:
                continue
            head = m[begin:at]
            w, h = re.search(rb"/Width\s+(\d+)", head), re.search(rb"/Height\s+(\d+)", head)
            if not w or not h or int(w[1]) < 250 or int(h[1]) < int(w[1]) * 1.1 or b"FlateDecode" in head:
                continue
            at = m.find(b"\xff\xd8", at, at + 20)
            end = m.find(b"endstream", at) if at > 0 else -1
            if 0 < at < end and end - at <= MAX_PART:
                return m[at:end]
    return None


def cover_pdf(path):
    """The first page as a picture, with what this computer has for it; else a picture from inside the file."""
    folder = tempfile.mkdtemp(prefix="gabo-")
    out = os.path.join(folder, "cover.jpg")
    tool = shutil.which("pdftoppm")
    if tool:
        command = [tool, "-jpeg", "-f", "1", "-l", "1", "-singlefile", "-scale-to", "1200", path, out[:-4]]
    elif sys.platform == "darwin":
        command = ["/usr/bin/sips", "-s", "format", "jpeg", "-Z", "1200", path, "--out", out]
    else:
        command = None
    try:
        if command:
            subprocess.run(command, stdin=subprocess.DEVNULL, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL, timeout=40)
            if os.path.exists(out) and os.path.getsize(out):
                with open(out, "rb") as f:
                    return f.read()
    except (OSError, subprocess.SubprocessError):
        pass
    finally:
        shutil.rmtree(folder, ignore_errors=True)
    return pdf_images(path)


def read_office(path):
    """DOCX and ODT: title, author and keywords."""
    odt = path.lower().endswith(".odt")
    with zipfile.ZipFile(path) as z:
        root = parse_xml(zip_part(z, "meta.xml" if odt else "docProps/core.xml") or b"<x/>")
    got = {}
    for e in root.iter():
        if line(e.text):
            got.setdefault(tag(e), line(e.text))
    return {"title": got.get("title", ""), "authors": [a for a in [got.get("initial-creator") or got.get("creator", "")] if a],
            "description": got.get("description", ""), "year": year_of(got.get("creation-date") or got.get("created")),
            "language": got.get("language", "")}


def cover_office(path):
    with zipfile.ZipFile(path) as z:
        return zip_part(z, "Thumbnails/thumbnail.png") or zip_part(z, "docProps/thumbnail.jpeg")


READERS = {".epub": (read_epub, cover_epub), ".mobi": (read_mobi, cover_mobi), ".azw": (read_mobi, cover_mobi),
           ".azw3": (read_mobi, cover_mobi), ".pdf": (read_pdf, cover_pdf), ".docx": (read_office, cover_office),
           ".odt": (read_office, cover_office)}


def not_a_name(text):
    """What programs write as a title or an author: a web address, an ID or hash, their own name."""
    return bool(re.search(r"(?i)https?:|www\.|\b[0-9a-f]{8}-?[0-9a-f]{4}-?[0-9a-f]{4}-?[0-9a-f]{4}-?[0-9a-f]{12}\b|^[0-9a-f]{24,}$"
                          r"|^(imagemagick|ghostscript|calibre|acrobat|adobe|microsoft|libreoffice|openoffice|quartz|pdfcreator|itext|scansnap)\b", text))


def from_name(name):
    """What the file name says: the title, and the year when it is in brackets, 'Title (2009).pdf'."""
    text = " ".join(re.sub(r"_+", " ", unicodedata.normalize("NFC", os.path.splitext(name)[0])).split())
    out = {"year": ""}
    m = re.search(r"\s*[(\[](1[4-9]\d\d|20\d\d)[)\]]", text)
    if m:
        out["year"] = m[1]
        text = (text[:m.start()] + text[m.end():]).strip()
    out["title"] = text or os.path.splitext(name)[0]
    return out


QUICK = "q1:"                    # marks the fingerprints made from parts of a file


def fingerprint(path):
    """What tells one file from another. The whole content of small files; of the big ones the size, the
    start, the end and eight pieces in between: about 4 MB instead of hundreds."""
    size, piece = os.path.getsize(path), 256 * 1024
    if size <= 8 * 1024 * 1024:
        return storage.file_hash(path)
    h = hashlib.sha256(str(size).encode())
    with open(path, "rb") as f:
        h.update(f.read(4 * piece))
        for n in range(1, 9):
            f.seek(size * n // 9)
            h.update(f.read(piece))
        f.seek(size - 4 * piece)
        h.update(f.read())
    return QUICK + h.hexdigest()


def read_file(path):
    """Everything about an original: size, content hash, and the data it has inside (the rest from its name)."""
    path = original(path)
    ext = os.path.splitext(path)[1].lower()
    meta = {}
    try:
        meta = READERS[ext][0](path) if ext in READERS and os.path.getsize(path) else {}
    except Exception as e:                      # a damaged or unusual file: its name still says something
        print(f"  digital: {os.path.basename(path)}: no data read ({type(e).__name__}: {e})")
    named = from_name(os.path.basename(path))
    if not meta.get("title") or not_a_name(meta["title"]):
        meta["title"] = named["title"]
    for k in ("authors", "translators"):
        meta[k] = [a for a in meta.get(k) or [] if a and not not_a_name(a)]
    meta["year"] = meta.get("year") or named["year"]
    size = os.path.getsize(path)
    return {"path": path, "name": os.path.basename(path), "ext": ext[1:], "size": size, "hash": fingerprint(path), "meta": meta}


# ---- covers, kept for a few days so that a list opens quickly ----

def cover_of(path, cache, keep=True):
    """The cover inside a file, or None. keep=False: don't leave a copy in the cache (it goes to the book)."""
    path = original(path)
    st = os.stat(path)
    key = hashlib.sha256(f"{path}|{st.st_size}|{st.st_mtime_ns}".encode("utf-8", "surrogatepass")).hexdigest()[:32]
    kept = os.path.join(cache, key)
    if os.path.exists(kept):
        with open(kept, "rb") as f:
            return f.read() or None
    ext = os.path.splitext(path)[1].lower()
    try:
        data = READERS[ext][1](path) if ext in READERS and st.st_size else None
    except Exception:
        data = None
    if data and not data.startswith((b"\xff\xd8", b"\x89PNG", b"GIF8", b"RIFF")):
        data = None
    if not keep:
        return data
    try:
        os.makedirs(cache, exist_ok=True)
        for old in os.scandir(cache):
            if not old.name.startswith("covers.json") and time.time() - old.stat().st_mtime > 7 * 86400:
                os.remove(old.path)
        with open(f"{kept}.{secrets.token_hex(4)}", "wb") as f:
            f.write(data or b"")
        os.replace(f.name, kept)
    except OSError:
        pass
    return data


class Covers:
    """Puts the covers of the approved files in the covers folder, in the background: drawing the first page
    of a PDF takes a moment, and nobody should have to wait for a thousand of them. What is left to do is
    also in a file, so that it goes on after the program was closed."""

    WORKERS = 2                   # more only makes an external disk slower

    def __init__(self, cache):
        self.cache, self.file = cache, os.path.join(cache, "covers.json")
        self.lock, self.todo, self.busy, self.threads = threading.Lock(), [], 0, 0

    def left(self):
        with self.lock:
            return len(self.todo) + self.busy

    def resume(self):
        try:
            with open(self.file, encoding="utf-8") as f:
                self.add([(str(a), str(b)) for a, b in json.load(f)])
        except (OSError, ValueError, TypeError):
            pass

    def add(self, pairs):
        """pairs: (original file, the cover to make). A cover that exists is never replaced."""
        with self.lock:
            self.todo += [p for p in pairs if not os.path.exists(p[1])]
            self._write()
            while self.threads < min(self.WORKERS, len(self.todo)):
                self.threads += 1
                threading.Thread(target=self._work, daemon=True).start()

    def _write(self):
        try:
            if self.todo:
                os.makedirs(self.cache, exist_ok=True)
                with open(self.file + ".tmp", "w", encoding="utf-8") as f:
                    json.dump(self.todo, f, ensure_ascii=False)
                os.replace(self.file + ".tmp", self.file)
            elif os.path.exists(self.file):
                os.remove(self.file)
        except OSError:
            pass

    def _work(self):
        while True:
            with self.lock:
                if not self.todo:
                    self.threads -= 1
                    self._write()
                    return
                source, dest = self.todo.pop(0)
                self.busy += 1
                if len(self.todo) % 25 == 0:
                    self._write()
            try:
                if os.path.exists(dest):
                    data = None
                elif package_cover(source):          # it came with the file, from another database
                    with open(source, "rb") as f:
                        data = f.read(MAX_PART)
                    data = data if data.startswith((b"\xff\xd8", b"\x89PNG", b"GIF8", b"RIFF")) else None
                else:
                    data = cover_of(source, self.cache, keep=False)
                if data:
                    os.makedirs(os.path.dirname(dest), exist_ok=True)
                    part = f"{dest}.{secrets.token_hex(4)}.part"
                    with open(part, "wb") as f:
                        f.write(data)
                    if os.path.exists(dest):          # one chosen by hand meanwhile
                        os.remove(part)
                    else:
                        os.replace(part, dest)
            except Exception as e:
                print(f"  digital: no cover from {os.path.basename(source)} ({type(e).__name__}: {e})")
            finally:
                with self.lock:
                    self.busy -= 1


# ---------- the files folder ----------

def is_local(root):
    return not isinstance(root, storage.FtpPath)


def copies_target(s):
    """Where the copies are: "folder" or "ftp". With "keep" (new files stay where they are), the place of
    the copies made before."""
    return s.get("copies") if s.get("target") == "keep" else s.get("target")


def open_root(settings, resolve):
    """The files folder of a database, ready to use. settings = the "files" entry of databases.json."""
    s = settings or {}
    if copies_target(s) == "ftp" and (s.get("ftp") or {}).get("host"):
        f = s["ftp"]
        port = int(f.get("port") or 21)
        root = storage.FtpPath(yes(f.get("tls")), f.get("user") or "", f["host"].strip().lower(), port,
                               [p for p in (f.get("dir") or "").split("/") if p not in ("", ".")])
        if ".." in root.parts:
            raise Message("The FTP folder can't contain '..'.")
        if storage.saved_password(root.account) != (f.get("password") or ""):
            storage.set_password(root.account, f.get("password") or "")
            root.connection.close()
            root.connection.failed = None
        host = f"{root.host}:{root.port}"
        if yes(f.get("trust")) != (host in storage.trusted_hosts):
            (storage.trusted_hosts.add if yes(f.get("trust")) else storage.trusted_hosts.discard)(host)
            root.connection.close()
            root.connection.failed = None
        return root
    folder = (s.get("folder") or "").strip()
    if not folder:
        raise Message("Choose first where the files are kept (Settings → ePub).")
    root = shares.connect(folder) if shares.is_smb(folder) else Path(resolve(folder))
    if not root.is_dir():
        raise Message("The files folder can't be reached:\n{path}", path=str(folder))
    return root


def yes(v):
    return str(v).strip().lower() in ("1", "yes", "true", "on")


RESERVED = re.compile(r"(?i)^(con|prn|aux|nul|com\d|lpt\d)(\..*)?$")


def clean_part(text, limit=180):
    """One folder or file name that works on macOS, Windows, Linux and FTP servers."""
    text = re.sub(r'[\\/:*?"<>|\x00-\x1f\x7f]', "_", " ".join(unicodedata.normalize("NFC", str(text)).split()))
    while len(text.encode("utf-8")) > limit:
        text = text[:-1]
    text = text.strip().strip(".").strip()
    return "_" + text if RESERVED.match(text) else text


def clean_place(place):
    """'Type/Author/Name' -> its parts, each one safe; empty ones are left out."""
    parts = [p for p in map(clean_part, str(place or "").split("/")) if p]
    if not parts:
        raise Message("The file has no name at the destination.")
    return parts


def stored_path(root, stored):
    """A copy in the files folder, from its place in the database. Never anything outside it."""
    parts = str(stored or "").split("/")
    if not stored or any(p in ("", ".", "..") or "\\" in p or "\x00" in p for p in parts) or (os.name == "nt" and ":" in stored) \
            or not accepted(parts[-1]):
        raise Message("Not a file of the files folder.")
    path = root.joinpath(*parts) if is_local(root) else root / stored
    if is_local(root):
        try:
            path.resolve().relative_to(root.resolve())
        except ValueError:
            raise Message("Not a file of the files folder.")
    return path


def prune(folder, root):
    """Remove the folders left empty, up to the files folder."""
    while folder != root and root in folder.parents:
        try:
            folder.rmdir()
        except OSError:
            return
        folder = folder.parent


def free_name(path, own=None):
    """path, or 'name (2)', 'name (3)'… when it is taken (by another file than own)."""
    n, first = 2, path
    while str(path) != str(own) and path.exists():
        path = first.with_name(f"{first.stem} ({n}){first.suffix}")
        n += 1
    return path


copies = {}        # token -> (root, path, hash) of the copies made while the program runs, to undo them


def copy_in(root, source, digest, place):
    """Copy an original into the files folder. digest: its content when it was read; a file that changed
    since is refused. The copy is read back and compared before it gets its name."""
    source = original(source)
    parts = clean_place(place)
    name = parts.pop() + os.path.splitext(source)[1].lower()
    with lock:
        folder = root
        for p in parts:
            folder = folder / p
        folder.mkdir(parents=True, exist_ok=True)
        dest = free_name(folder / name)
        part = dest if not is_local(root) else dest.with_name(f".{secrets.token_hex(6)}.part")
        ours = part is not dest                        # is what has this name now a file made here?
        try:
            storage.copy_file(source, part)            # (on FTP: a temporary name, renamed when complete)
            ours = True
            got = storage.file_hash(part)              # the whole copy, always
            if got != digest:
                if fingerprint(source) != digest and storage.file_hash(source) != digest:
                    raise Message("The file changed since it was read. Take it out of the buffer and add it again.")
                if not digest.startswith(QUICK) or storage.file_hash(source) != got:
                    raise Message("The copy is not identical to the original; it was removed.")
            if part is not dest:
                if dest.exists():
                    raise FileExistsError(f"'{dest}' already exists.")
                os.rename(str(part), str(dest))
        except BaseException:
            if ours:
                try:
                    part.unlink()
                except OSError:
                    pass
            prune(folder, root)
            raise
        token = secrets.token_hex(8)
        copies[token] = (root, dest, got)
        stored = dest.relative_to(root)
        return {"stored": stored.as_posix(), "token": token, "hash": got}


def undo(token):
    """Take back a copy just made (the database could not be saved)."""
    with lock:
        root, path, _digest = copies.pop(token)
        path.unlink()
        prune(path.parent, root)


def remove(root, stored, digest):
    """Delete a copy from the files folder: only when it is still the file the database knows."""
    with lock:
        path = stored_path(root, stored)
        if not path.exists():
            return False
        if storage.file_hash(path) != digest:
            raise Message("The copy was changed by another program, so it was not deleted:\n{path}", path=str(path))
        path.unlink()
        prune(path.parent, root)
        return True


def rename(root, stored, place):
    """Give a copy another name in the files folder. Returns its new place."""
    with lock:
        path = stored_path(root, stored)
        if not path.is_file():
            raise Message("The copy is not in the files folder:\n{path}", path=str(path))
        parts = clean_place(place)
        name = parts.pop() + path.suffix.lower()
        folder = root
        for p in parts:
            folder = folder / p
        dest = folder / name
        if str(dest) == str(path):
            return stored
        same = is_local(root) and dest.exists() and os.path.samefile(str(dest), str(path))      # only capitals change
        folder.mkdir(parents=True, exist_ok=True)
        dest = dest if same else free_name(dest, path)
        if str(dest) != str(path):
            path.rename(dest)
            prune(path.parent, root)
        return dest.relative_to(root).as_posix()


def for_reading(root, stored, digest):
    """A local file with the copy's content (the FTP ones are downloaded, and kept for a day)."""
    with lock:
        path = stored_path(root, stored)
        if not path.is_file():
            raise Message("The copy is not in the files folder:\n{path}", path=str(path))
        if is_local(root):
            return path
        storage.clean_cache()
        return storage.cached_copy(path, digest or None)


def check_root(settings, resolve):
    """Can files be written and deleted there? Makes the last folder when it is missing. Returns it."""
    with lock:
        s = settings
        if s.get("target") != "ftp" and not shares.is_smb(s.get("folder") or "") and (s.get("folder") or "").strip():
            folder = Path(resolve(s["folder"]))
            # not right under the place where disks appear: that disk is just not connected
            if not folder.exists() and folder.parent.is_dir() and str(folder.parent) not in ("/Volumes", "/media", "/mnt"):
                folder.mkdir()
        root = open_root(s, resolve)
        if not is_local(root):
            root.mkdir(parents=True, exist_ok=True)
        fd, temp = tempfile.mkstemp()
        os.write(fd, b"ok")
        os.close(fd)
        try:
            test = root / f"gabo-test-{secrets.token_hex(4)}.txt"
            storage.copy_file(temp, test)
            test.unlink()
        finally:
            os.remove(temp)
        return root


# ---------- a folder with digital books, to import in another database ----------
#   <folder>/gabo.json       every book with its data, its files and its cover
#   <folder>/files/…         the files, copied and compared
#   <folder>/covers/12.jpg   the covers

PACKAGE = "gabo.json"
def package_cover(path):
    """A cover of an import folder, checked: covers/<number>.jpg next to a gabo.json."""
    p = Path(str(path or ""))
    if re.fullmatch(r"\d+\.jpg", p.name) and p.parent.name == "covers" and (p.parent.parent / PACKAGE).is_file() and p.is_file():
        return str(p)
    return None
