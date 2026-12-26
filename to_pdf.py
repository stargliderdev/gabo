"""
Library - ePub to PDF, with epub2pdf.py (Collection -> Save ePubs -> PDF).

The converter needs WeasyPrint and lxml, which Gabo itself doesn't, so it runs as another program, with a Python that
has them: the one in etc/server.ini ([pdf] python), the one running Gabo, or the one of a .venv here or one folder up.
"""
import contextlib
import os
import shutil
import subprocess
import sys
import tempfile
from pathlib import Path

from digital import Message

# (in Gabo.exe, the folder of the program: epub2pdf.py is next to it)
HERE = Path(sys.executable if getattr(sys, "frozen", False) else __file__).resolve().parent
PAGES = ("A5", "A4", "Letter")
TIMEOUT = 1800              # seconds, for one book
found = {}                  # setting -> the Python that works


def environment():
    # a fixed time and order: the same ePub always gives the same PDF, so that a second one is not saved as "name (2)"
    env = {**os.environ, "PYTHONIOENCODING": "utf-8", "SOURCE_DATE_EPOCH": "946684800", "PYTHONHASHSEED": "0"}
    if sys.platform == "darwin":        # where Homebrew puts pango, which WeasyPrint needs
        places = [env.get("DYLD_FALLBACK_LIBRARY_PATH"), "/opt/homebrew/lib", "/usr/local/lib", "/usr/lib"]
        env["DYLD_FALLBACK_LIBRARY_PATH"] = ":".join(p for p in places if p)
    return env


def run(args, timeout):
    flags = {"creationflags": subprocess.CREATE_NO_WINDOW} if os.name == "nt" else {}
    return subprocess.run([str(a) for a in args], capture_output=True, text=True, encoding="utf-8", errors="replace",
                          stdin=subprocess.DEVNULL, timeout=timeout, env=environment(), **flags)


def last_line(text):
    return next((x.strip() for x in reversed(text.splitlines()) if x.strip()), "")


def python(setting=""):
    if setting in found:
        return found[setting]
    inside = "Scripts/python.exe" if os.name == "nt" else "bin/python3"
    tries = [os.path.expanduser(setting)] if setting else [
        *([] if getattr(sys, "frozen", False) else [sys.executable]),
        *(str(d / ".venv" / inside) for d in (HERE, HERE.parent)), shutil.which("python3"), shutil.which("python")]
    why = ""
    for p in dict.fromkeys(t for t in tries if t):
        if not os.path.isfile(p):
            why = why or f"{p}: not found"
            continue
        try:
            r = run([p, "-c", "import lxml.etree, weasyprint; weasyprint.urls.URLFetcher"], 120)
        except (OSError, subprocess.TimeoutExpired) as e:
            why = str(e)
            continue
        if r.returncode == 0:
            found[setting] = p
            return p
        # a WeasyPrint that is there but doesn't start says more than one that isn't there
        if not why or "No module named" in why:
            why = last_line(r.stderr)
    raise Message("To make PDFs, Gabo needs WeasyPrint. In the Terminal:\n{command}\n\n{why}",
                  command="pip install weasyprint lxml   (Mac: brew install pango)", why=why)


@contextlib.contextmanager
def converted(epub, setting="", page="A5", size=11):
    """The path of a temporary PDF made from an ePub; it is deleted at the end."""
    page = page if page in PAGES else "A5"
    size = min(30.0, max(6.0, float(size or 11)))
    program = python(setting)
    with tempfile.TemporaryDirectory(prefix="gabo-pdf-") as tmp:
        pdf = os.path.join(tmp, "book.pdf")
        try:
            r = run([program, HERE / "epub2pdf.py", os.path.abspath(epub), "-o", pdf, "--page", page, "--size", size], TIMEOUT)
        except subprocess.TimeoutExpired:
            raise Message("It took too long to convert.") from None
        if r.returncode != 0 or not os.path.isfile(pdf) or not os.path.getsize(pdf):
            why = next((x.strip()[len("failed:"):].strip() for x in r.stderr.splitlines() if x.strip().startswith("failed:")), last_line(r.stderr))
            raise Message("It could not be converted to PDF: {why}", why=why or "?")
        yield pdf
