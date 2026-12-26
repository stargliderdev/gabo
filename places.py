"""
Library - the same folder of Gabo on a Mac, on Windows and on Linux, for instance on an external disk.

The paths kept in the databases and in etc/databases.json are the ones of the computer where they were chosen. On another
one the disk has another name (/Volumes/EXTERNO/Books on the Mac is E:\\Books on Windows), and so has the home folder.
here() finds the same file on this computer; what is kept is never changed.
"""
import os
import re
import sys
import time

ROOT = os.path.dirname(os.path.abspath(sys.executable if getattr(sys, "frozen", False) else __file__))
HOME = re.compile(r"^(?:/Users/[^/]+|/home/[^/]+|[A-Za-z]:[\\/]+Users[\\/]+[^\\/]+)(?=[\\/]|$)")
DISK = re.compile(r"^(?:/Volumes/[^/]+|/media/[^/]+/[^/]+|/run/media/[^/]+/[^/]+|/mnt/[^/]+|[A-Za-z]:)(?=[\\/]|$)")
REMEMBER = 30               # seconds: a disk may be connected meanwhile

found = {}                  # (disk, first folder) -> (the disks of this computer that have it, when)


def disks():
    """The disks of this computer, the one where Gabo is first."""
    def inside(*folders):
        out = []
        for folder in folders:
            try:
                out += [os.path.join(folder, n) for n in sorted(os.listdir(folder)) if not n.startswith(".")]
            except OSError:
                pass
        return out
    if sys.platform == "win32":
        import ctypes
        mask = ctypes.windll.kernel32.GetLogicalDrives()
        out = [f"{chr(65 + i)}:" for i in range(2, 26) if mask >> i & 1]            # (not the floppy disks)
    elif sys.platform == "darwin":
        out = inside("/Volumes")
    else:
        out = inside(*inside("/media", "/run/media"), "/mnt")
    m = DISK.match(ROOT)
    own = m[0] if m else os.path.splitdrive(ROOT)[0]                                # (a network folder on Windows)
    return list(dict.fromkeys(([own] if own else []) + out))


def here(path):
    """The path on this computer. When it is not found it stays as it was, so that a message shows the one that is known."""
    path = str(path or "")
    if not (HOME.match(path) or DISK.match(path)) or os.path.exists(path):
        return path
    m = HOME.match(path)
    if m:
        other = os.path.normpath(os.path.expanduser("~") + path[m.end():].replace("\\", "/"))
        if os.path.exists(other):
            return other
    m = DISK.match(path)
    if not m:
        return path
    rest = path[m.end():].replace("\\", "/").strip("/")
    key = (m[0], rest.split("/", 1)[0])
    those, when = found.get(key, ((), 0))
    if time.time() - when > REMEMBER:
        name = re.split(r"[\\/]", m[0])[-1].casefold()
        own = disks()
        own = own[:1] + sorted(own[1:], key=lambda d: os.path.basename(d).casefold() != name)       # then the one with the same name
        those = [d for d in own if key[1] and os.path.exists(f"{d}/{key[1]}")]
        found[key] = (those, time.time())
    for disk in those:
        other = os.path.normpath(f"{disk}/{rest}")
        if os.path.exists(other):
            return other
    return path
