#!/usr/bin/env python3
"""Convert a DRM-free EPUB to PDF, with cover, bookmarks and working links.

Setup:   pip install weasyprint lxml      (on a Mac, first: brew install pango)
Usage:   python3 epub2pdf.py book.epub
         python3 epub2pdf.py book.epub -o out.pdf --page A4 --size 12
         python3 epub2pdf.py *.epub
"""
import argparse
import html
import posixpath
import re
import sys
import tempfile
import zipfile
from pathlib import Path
from urllib.parse import unquote, urlsplit
from urllib.request import url2pathname

from lxml import etree
from weasyprint import CSS, HTML
from weasyprint.urls import URLFetcher

XLINK = "{http://www.w3.org/1999/xlink}href"
XML_ENTITIES = {"amp", "lt", "gt", "quot", "apos"}
PARSER = etree.XMLParser(resolve_entities=False, no_network=True, recover=True, huge_tree=True)


class Inside(URLFetcher):
    """Only the files of the EPUB itself: nothing from the web, or from elsewhere on this computer."""

    def __init__(self, root):
        super().__init__()
        self.root = root

    def fetch(self, url, headers=None):
        parts = urlsplit(url)
        if parts.scheme != "data" and not (
                parts.scheme == "file" and Path(url2pathname(parts.path)).resolve().is_relative_to(self.root)):
            raise ValueError("outside the EPUB")
        return super().fetch(url, headers)


def parse(path):
    """Read an XML/XHTML file and drop its namespaces."""
    text = path.read_bytes().decode("utf-8-sig", errors="replace")
    text = re.sub(r"&([A-Za-z]\w*);",
                  lambda m: m[0] if m[1] in XML_ENTITIES else html.unescape(m[0]), text)
    root = etree.fromstring(text.encode("utf-8"), PARSER)
    if root is None:                                        # empty, or not XML at all
        root = etree.Element("nothing")
    for el in root.iter(etree.Element):
        el.tag = etree.QName(el).localname
    return root


def resolve(base, href):
    """Turn a link found in file `base` into (file inside the EPUB, fragment)."""
    target, _, frag = href.partition("#")
    if not target:
        return base, unquote(frag)
    name = posixpath.normpath(posixpath.join(posixpath.dirname(base), unquote(target)))
    if name.startswith(("/", "..")):
        name = "outside-the-epub"                           # a file that doesn't exist
    return name, unquote(frag)


def check_drm(root):
    path = root / "META-INF" / "encryption.xml"
    if path.exists():
        for m in parse(path).iter("EncryptionMethod"):
            # Embedded fonts may be obfuscated; that is not DRM.
            if "obfuscation" not in m.get("Algorithm", "") and "RC" not in m.get("Algorithm", ""):
                raise ValueError("this EPUB is protected by DRM and can't be converted")


def read_toc(root, opf_name, opf, manifest):
    """Return [(level, title, file, fragment)] from the EPUB 2 or EPUB 3 contents."""
    toc = []
    ncx = next((i for i in manifest.values() if i.get("media-type") == "application/x-dtbncx+xml"), None)
    nav = next((i for i in manifest.values() if "nav" in (i.get("properties") or "").split()), None)
    if ncx is not None:
        name, _ = resolve(opf_name, ncx.get("href"))
        if (root / name).exists():
            for p in parse(root / name).iter("navPoint"):
                level = 1 + sum(1 for _ in p.iterancestors("navPoint"))
                title = " ".join((p.findtext("navLabel/text") or "").split())
                content = p.find("content")
                if title and content is not None:
                    toc.append((level, title, *resolve(name, content.get("src", ""))))
    if not toc and nav is not None:
        name, _ = resolve(opf_name, nav.get("href"))
        for a in parse(root / name).iterfind(".//nav[1]//a[@href]"):
            level = max(1, sum(1 for _ in a.iterancestors("ol")))
            toc.append((level, " ".join("".join(a.itertext()).split()), *resolve(name, a.get("href"))))
    return toc


def convert(epub, pdf, page, size, font):
    with tempfile.TemporaryDirectory() as tmp:
        root = Path(tmp).resolve()
        with zipfile.ZipFile(epub) as z:
            z.extractall(root)
        check_drm(root)

        opf_name = unquote(parse(root / "META-INF/container.xml").find(".//rootfile").get("full-path"))
        opf = parse(root / opf_name)
        manifest = {i.get("id"): i for i in opf.iterfind("manifest/item")}
        files = []
        for ref in opf.iterfind("spine/itemref"):
            item = manifest.get(ref.get("idref"))
            if item is not None:
                name, _ = resolve(opf_name, item.get("href"))
                if name not in files and (root / name).exists():
                    files.append(name)
        number = {name: n for n, name in enumerate(files)}
        toc = read_toc(root, opf_name, opf, manifest)

        def anchor(name, frag):
            return f"f{number[name]}" + (f"_{frag}" if frag else "")

        out = etree.Element("html", lang=opf.findtext("metadata/language") or "en")
        head = etree.SubElement(out, "head")
        etree.SubElement(head, "title").text = opf.findtext("metadata/title") or Path(epub).stem
        for c in opf.iterfind("metadata/creator"):
            etree.SubElement(head, "meta", name="author", content=c.text or "")
        body = etree.SubElement(out, "body")
        sheets, ids = [], {}

        for name in files:
            doc = parse(root / name)
            sec = doc.find("body")
            if sec is None:
                continue
            for link in doc.iterfind(".//link[@href]"):
                if "stylesheet" in (link.get("rel") or ""):
                    sheet = resolve(name, link.get("href"))[0]
                    if sheet not in sheets and (root / sheet).exists():
                        sheets.append(sheet)

            pictures = []
            for el in sec.iter("img", "image"):
                src = el.get("src") or el.get(XLINK) or el.get("href")
                if src and not src.startswith("data:"):
                    path = root / resolve(name, src)[0]
                    if path.exists():
                        pictures.append(path.as_uri())
                        el.set("src" if el.tag == "img" else "href", path.as_uri())
                el.attrib.pop(XLINK, None)
            etree.strip_elements(sec, "script", with_tail=False)

            has_text = "".join(sec.itertext()).strip()
            if not has_text and not pictures:
                continue                                    # nothing to print
            if not has_text and len(pictures) == 1:         # cover or full-page picture
                sec = etree.Element("section")
                etree.SubElement(sec, "img", src=pictures[0])
                sec.set("class", "epub-picture")
            else:
                for el in sec.iter(etree.Element):
                    if el.get("id"):
                        el.set("id", anchor(name, el.get("id")))
                        ids[el.get("id")] = el
                    href = el.get("href")
                    if el.tag == "a" and href and not re.match(r"[A-Za-z][\w+.-]*:", href):
                        target, frag = resolve(name, href)
                        if target in number:
                            el.set("href", "#" + anchor(target, frag))
                        else:
                            del el.attrib["href"]
                sec.tag = "section"
                sec.set("class", "epub-file " + (sec.get("class") or ""))
            start = etree.SubElement(body, "div", id=anchor(name, ""))
            start.set("class", "epub-start")
            ids[start.get("id")] = start
            sec.tail = None
            start.append(sec)

        # Links to a place that doesn't exist fall back to the start of that file.
        for a in body.iter("a"):
            href = a.get("href") or ""
            if href.startswith("#") and href[1:] not in ids:
                first = href[1:].split("_")[0]
                a.set("href", "#" + first) if first in ids else a.attrib.pop("href")

        for level, title, name, frag in toc:
            if name in number:
                el = ids.get(anchor(name, frag))
                if el is None:
                    el = ids.get(anchor(name, ""))
                if el is not None and not el.get("data-bm"):
                    el.set("data-bm", title)
                    el.set("data-bm-level", str(min(level, 6)))

        levels = "".join(f'[data-bm-level="{n}"]{{bookmark-level:{n};bookmark-label:attr(data-bm)}}'
                         for n in range(1, 7))
        own = f"""
            @page {{ size: {page}; margin: 17mm 15mm 18mm;
                     @bottom-center {{ content: counter(page); font: 9pt serif }} }}
            @page picture {{ margin: 0; @bottom-center {{ content: none }} }}
            html {{ font-size: {size}pt }}
            body {{ margin: 0; font: {size}pt/1.4 {font}; hyphens: auto; orphans: 2; widows: 2 }}
            h1, h2, h3, h4, h5, h6 {{ bookmark-level: none; break-after: avoid; hyphens: manual }}
            {levels}
            .epub-start {{ break-before: page }}
            .epub-file {{ margin: 0 !important; padding: 0 !important }}
            .epub-picture {{ page: picture }}
            .epub-picture img {{ display: block; width: 100vw; height: 99.9vh; object-fit: contain }}
            .epub-file img, .epub-file svg {{ max-width: 100%; max-height: 80vh; height: auto; object-fit: contain }}
            a {{ color: inherit; text-decoration: none }}
        """
        styles, fetcher = [], Inside(root)
        for s in sheets:
            text = (root / s).read_text("utf-8-sig", errors="replace")
            # Small caps are often faked with tiny text; keep it readable.
            text = re.sub(r"font-size:\s*0?\.[1-5]\d*em", "font-size: 0.75em", text)
            styles.append(CSS(string=text, base_url=(root / s).as_uri(), url_fetcher=fetcher))
        styles.append(CSS(string=own))
        page_html = "<!DOCTYPE html>" + etree.tostring(out, method="html", encoding="unicode")
        HTML(string=page_html, base_url=root.as_uri() + "/", url_fetcher=fetcher).write_pdf(pdf, stylesheets=styles)


def main():
    ap = argparse.ArgumentParser(description="Convert DRM-free EPUB files to PDF.")
    ap.add_argument("epub", nargs="+", type=Path)
    ap.add_argument("-o", "--output", type=Path, help="PDF name (only with a single EPUB)")
    ap.add_argument("--page", default="A5", help="A5 (default), A4, Letter, or '150mm 220mm'")
    ap.add_argument("--size", type=float, default=11, help="text size in points (default 11)")
    ap.add_argument("--font", default="Georgia, 'Liberation Serif', serif", help="font family")
    args = ap.parse_args()
    if args.output and len(args.epub) > 1:
        ap.error("-o works with one EPUB at a time")
    failed = False
    for epub in args.epub:
        pdf = args.output or epub.with_suffix(".pdf")
        try:
            print(f"{epub.name} -> {pdf}", flush=True)
            convert(epub, pdf, args.page, args.size, args.font)
        except (ValueError, OSError, zipfile.BadZipFile, etree.XMLSyntaxError, AttributeError) as e:
            print(f"  failed: {e}", file=sys.stderr)
            failed = True
    sys.exit(failed)


if __name__ == "__main__":
    main()
