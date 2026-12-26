"""
Library - deleting files and folders in the file selector: they go to the Trash / Recycle Bin of the computer.

Nothing here erases a file. Where there is no Trash (network shares, some external disks) the answer is an error.
"""
import os
import shutil
import subprocess
import sys
import time
from pathlib import Path
from urllib.parse import quote


class TrashError(OSError):
    pass


def _run(args):
    try:
        r = subprocess.run(args, capture_output=True, text=True, timeout=600, stdin=subprocess.DEVNULL)
    except (OSError, subprocess.TimeoutExpired) as e:
        raise TrashError(str(e)) from None
    if r.returncode:
        raise TrashError((r.stderr or r.stdout).strip() or f"error {r.returncode}")


def _mac(path, network):
    if os.path.exists("/usr/bin/trash"):            # macOS 15 and later
        _run(["/usr/bin/trash", path])
        return
    if network:                                     # there the Finder would erase it
        raise TrashError("no Trash on a network share")
    _run(["/usr/bin/osascript", "-e", "on run argv", "-e", 'tell application "Finder" to delete (POSIX file (item 1 of argv) as alias)',
          "-e", "end run", path])


def _windows(path):
    import ctypes
    from ctypes import wintypes

    drive = os.path.splitdrive(path)[0]
    # 2 = USB stick, 3 = hard disk, 4 = network, 5 = CD. Only hard disks surely have a Recycle Bin
    if drive.startswith("\\\\") or ctypes.windll.kernel32.GetDriveTypeW(drive + "\\") != 3:
        raise TrashError("no Recycle Bin on this drive")

    class Operation(ctypes.Structure):
        _pack_ = 8 if ctypes.sizeof(ctypes.c_void_p) == 8 else 1
        _fields_ = [("hwnd", wintypes.HWND), ("func", wintypes.UINT), ("source", ctypes.c_void_p), ("dest", ctypes.c_void_p),
                    ("flags", ctypes.c_uint16), ("aborted", wintypes.BOOL), ("names", ctypes.c_void_p), ("title", ctypes.c_void_p)]

    names = ctypes.create_unicode_buffer(path + "\0")       # the list ends with two zeros
    # delete; undo (= Recycle Bin), no questions, silent, no error windows, but ask before erasing for good
    op = Operation(None, 3, ctypes.cast(names, ctypes.c_void_p), None, 0x40 | 0x10 | 0x4 | 0x400 | 0x4000, False, None, None)
    done = ctypes.windll.shell32.SHFileOperationW(ctypes.byref(op))
    if done or op.aborted:
        raise TrashError(f"Windows error {done}" if done else "cancelled")


def _linux(path):
    if shutil.which("gio"):
        _run(["gio", "trash", "--", path])
        return
    # the Trash of the home folder, as freedesktop.org describes it
    trash = Path(os.environ.get("XDG_DATA_HOME") or os.path.expanduser("~/.local/share")) / "Trash"
    for sub in ("files", "info"):
        (trash / sub).mkdir(parents=True, exist_ok=True, mode=0o700)
    if os.lstat(path).st_dev != os.stat(trash).st_dev:
        raise TrashError("no Trash on this disk")
    stem, ext = os.path.splitext(os.path.basename(path))
    n = 1
    while True:
        name = stem + (f".{n}" if n > 1 else "") + ext
        info = trash / "info" / (name + ".trashinfo")
        try:
            with open(info, "x", encoding="utf-8") as f:
                f.write(f"[Trash Info]\nPath={quote(path)}\nDeletionDate={time.strftime('%Y-%m-%dT%H:%M:%S')}\n")
        except FileExistsError:
            n += 1
            continue
        if os.path.lexists(trash / "files" / name):
            info.unlink()
            n += 1
            continue
        try:
            os.rename(path, trash / "files" / name)
        except OSError:
            info.unlink()
            raise
        return


def to_trash(path, network=False):
    """Move one file or folder to the Trash. path: a full path; a link is moved itself, not what it points to."""
    if sys.platform == "darwin":
        _mac(path, network)
    elif os.name == "nt":
        _windows(path)
    else:
        _linux(path)
    if os.path.lexists(path):
        raise TrashError("it is still there")


def count(paths, limit=5.0):
    """(files, folders, bytes, complete) of everything in these paths, hidden files too. It stops after some seconds."""
    files = folders = size = 0
    end, todo = time.monotonic() + limit, []
    for p in paths:
        if os.path.isdir(p) and not os.path.islink(p):
            folders += 1
            todo.append(p)
        else:
            files += 1
            size += os.lstat(p).st_size
    while todo:
        if time.monotonic() > end:
            return files, folders, size, False
        try:
            with os.scandir(todo.pop()) as found:
                for e in found:
                    if e.is_dir(follow_symlinks=False):
                        folders += 1
                        todo.append(e.path)
                    else:
                        files += 1
                        size += e.stat(follow_symlinks=False).st_size
        except OSError:
            continue
    return files, folders, size, True
