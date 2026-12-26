"""Network shares (Samba / SMB) that the app connects by itself (no GUI code here).

Address:  smb://server/Share/Folder     smb://user@server/Share/Folder

    macOS     the share is mounted the way Finder does it (AppleScript 'mount volume'): macOS uses the
              password in the Keychain, or shows its own sign-in window. The app never sees the password.
    Windows   \\\\server\\Share\\Folder is used directly; Windows shows its sign-in window when needed.

Once connected it is a normal folder, so the rest of the app needs to know nothing about it:
Share.local() is that folder, connect() makes sure it is there. The app never disconnects a share:
other programs may be using it.
"""
import os
import re
import socket
import subprocess
import sys
import time
import unicodedata
from pathlib import Path
from urllib.parse import quote, unquote

import file_storage as storage

PORT = 445
ANSWER_TIME = 5          # seconds for the server to answer at all
SIGN_IN_TIME = 180       # seconds for the mount, with time to type a password
MOUNTS_AGE = 3           # seconds the list of mounted shares is trusted

_ADDRESS = re.compile(r"\s*smb://(?:([^@/]*)@)?([^/@]+)/+([^/]+)(/.*)?$", re.I)
_MOUNT = re.compile(r"//(?:([^@/]*)@)?([^/]+)/(.+?) on (.+) \(smbfs[,)]")

_known = {}              # local folder -> Share, for reconnect()
_mounts_seen = (0.0, [])
_ips = {}


class ShareError(OSError):
    """The share can't be connected, as a readable message."""


def is_smb(value) -> bool:
    return isinstance(value, Share) or bool(re.match(r"\s*smb://", str(value), re.I))


def _fold(text):
    return unicodedata.normalize("NFC", text).casefold()


# ---- which server is it: one server can be written as a name, name.local or an IP address ----------
def _host_name(host):
    host = unquote(host).casefold().rstrip(".")
    for end in ("._smb._tcp.local", ".local"):
        if host.endswith(end):
            return host[:-len(end)]
    return host


def _addresses(host):
    name = _host_name(host)
    if name not in _ips:
        found = set()
        for n in (name, name + ".local"):
            try:
                found |= {i[4][0] for i in socket.getaddrinfo(n, PORT, type=socket.SOCK_STREAM)}
            except (OSError, UnicodeError):
                pass
            if found:
                break
        if not found:
            return found                       # not kept: the network may be back later
        _ips[name] = found
    return _ips[name]


def _same_host(a, b):
    return _host_name(a) == _host_name(b) or bool(_addresses(a) & _addresses(b))


# ---- macOS: the mounted shares ---------------------------------------------------------------------
def _mount_table():
    try:
        return subprocess.run(["/sbin/mount"], stdout=subprocess.PIPE, stderr=subprocess.DEVNULL,
                              timeout=10).stdout.decode("utf-8", "replace")
    except (OSError, subprocess.SubprocessError):
        return ""


def _mounts(fresh=False):
    """[(user, server, [share, sub-folder, …], mount folder)]"""
    global _mounts_seen
    if fresh or time.monotonic() - _mounts_seen[0] > MOUNTS_AGE or not _mounts_seen[0]:
        out = []
        for line in _mount_table().splitlines():
            m = _MOUNT.match(line)
            if m:
                out.append((unquote(m[1] or ""), unquote(m[2]), [unquote(p) for p in m[3].split("/") if p], Path(m[4])))
        _mounts_seen = (time.monotonic(), out)
    return _mounts_seen[1]


class Share:
    """An smb:// address: server, share and the folder inside it."""

    def __init__(self, user, host, parts):
        self.user, self.host, self.parts = user, host, tuple(parts)       # parts[0] = the share

    @classmethod
    def parse(cls, text):
        m = _ADDRESS.match(text or "")
        if not m:
            raise ValueError("The network share must look like smb://server/Share/Folder")
        user, host, share, rest = m.groups()
        user = user or ""
        if _fold(user) == "guest:":
            user = "guest"
        if ":" in user:
            raise ValueError("Leave the password out of the smb:// address: the system asks for it and keeps it.")
        if ":" in host:
            raise ValueError("The smb:// address can't have a port.")
        parts = [share.strip()] + [p for p in (rest or "").strip().split("/") if p and p != "."]
        if ".." in parts or not parts[0] or "\\" in "".join(parts):
            raise ValueError("The smb:// address can't contain '..' or '\\'.")
        return cls(user, host.strip(), parts)

    def __str__(self):
        return f"smb://{self.user + '@' if self.user else ''}{self.host}/{'/'.join(self.parts)}"

    @property
    def unc(self):
        return f"\\\\{self.host}\\{self.parts[0]}"

    @property
    def mount_url(self):
        """For macOS: only the share, percent-encoded."""
        user = "guest:@" if _fold(self.user) == "guest" else quote(self.user, safe="") + "@" if self.user else ""
        return f"smb://{user}{self.host}/{quote(self.parts[0], safe='')}"

    def _mounted(self, fresh=False):
        """The local folder if the share is mounted (by the app or by Finder), else None."""
        for user, host, parts, folder in _mounts(fresh):
            n = len(parts)
            if (list(map(_fold, parts)) == list(map(_fold, self.parts[:n]))
                    and (not self.user or not user or _fold(user.split(";")[-1].rstrip(":")) == _fold(self.user))
                    and _same_host(host, self.host)):
                return folder.joinpath(*self.parts[n:])
        return None

    def local(self) -> Path:
        """The folder on this computer. Not connected: where it will be (nothing is there then)."""
        if sys.platform == "win32":
            path = Path(self.unc + "\\").joinpath(*self.parts[1:])
        else:
            path = self._mounted()
            if path is None:
                name, n = self.parts[0], 0
                while True:                       # a disk or another server's share may have the name already
                    top = Path("/Volumes") / (f"{name}-{n}" if n else name)
                    if not os.path.lexists(str(top)):
                        break
                    n += 1
                path = top.joinpath(*self.parts[1:])
        _known[str(path)] = self
        return path


# ---- connecting ---------------------------------------------------------------------------------------
def connect(address) -> Path:
    """Make sure the share is connected and return its folder on this computer. Raises ShareError."""
    share = address if isinstance(address, Share) else Share.parse(address)
    if sys.platform == "win32":
        if not os.path.isdir(share.unc + "\\"):
            _check_server(share)
            _connect_windows(share)
    elif sys.platform == "darwin":
        if share._mounted(fresh=True) is None:
            _check_server(share)
            _mount_mac(share)
    else:
        raise ShareError(f"{share}\n\nsmb:// addresses work on macOS and Windows. Here, mount the share and "
                         "choose its folder.")
    return share.local()


def reconnect(folder) -> Path:
    """For a folder that came from an smb:// address: connect it again if it was lost. Others: as they are."""
    share = _known.get(str(folder))
    return connect(share) if share else folder


def _check_server(share):
    """Say quickly that the server is off, instead of waiting for the system to give up."""
    try:
        socket.create_connection((share.host, PORT), ANSWER_TIME).close()
    except socket.gaierror:
        pass                                      # a name only the system knows (NetBIOS): let it try
    except OSError as e:
        raise ShareError(f"The server '{share.host}' does not answer.\n\nIs it on, and is this computer on the "
                         f"same network?\n({e})") from e


def _mount_mac(share):
    script = ["osascript", "-e", "on run argv", "-e", "mount volume (item 1 of argv)", "-e", "end run",
              share.mount_url]
    try:
        p = subprocess.Popen(script, stdin=subprocess.DEVNULL, stdout=subprocess.DEVNULL, stderr=subprocess.PIPE)
    except OSError as e:
        raise ShareError(f"{share.mount_url} could not be connected:\n{e}") from e
    end = time.monotonic() + SIGN_IN_TIME
    while p.poll() is None:
        if time.monotonic() > end:
            p.kill()
            p.communicate()
            raise ShareError(f"Connecting to {share.host} took too long.")
        if storage.on_block:
            storage.on_block()                    # keep the window painted while the sign-in window is open
        time.sleep(0.05)
    said = p.communicate()[1].decode("utf-8", "replace").strip()
    for _ in range(10):                           # it can take a moment to show up in the list
        if share._mounted(fresh=True) is not None:
            return
        if p.returncode:
            break
        time.sleep(0.2)
    if "(-128)" in said:
        raise ShareError(f"The connection to {share.host} was cancelled.")
    said = re.sub(r"^.*?execution error: ", "", said)
    raise ShareError(f"The share '{share.parts[0]}' on {share.host} could not be connected."
                     + (f"\n\nmacOS says: {said}" if said else "")
                     + "\n\nCheck the name of the share, the user and the password.")


def _connect_windows(share):
    import ctypes
    from ctypes import wintypes

    class NETRESOURCE(ctypes.Structure):
        _fields_ = [("dwScope", wintypes.DWORD), ("dwType", wintypes.DWORD), ("dwDisplayType", wintypes.DWORD),
                    ("dwUsage", wintypes.DWORD), ("lpLocalName", wintypes.LPWSTR),
                    ("lpRemoteName", wintypes.LPWSTR), ("lpComment", wintypes.LPWSTR),
                    ("lpProvider", wintypes.LPWSTR)]

    interactive = 0x8                             # CONNECT_INTERACTIVE: Windows may ask for user and password
    resource = NETRESOURCE(dwType=1, lpRemoteName=share.unc)              # 1 = RESOURCETYPE_DISK
    code = ctypes.WinDLL("mpr").WNetAddConnection3W(None, ctypes.byref(resource), None, share.user or None,
                                                    interactive)
    if code == 1223:                              # ERROR_CANCELLED
        raise ShareError(f"The connection to {share.host} was cancelled.")
    if code:
        raise ShareError(f"{share.unc} could not be connected.\n\nWindows says: {ctypes.FormatError(code)}")


def address_of(folder) -> str:
    """The smb:// address of a folder chosen on a mounted share (macOS), or '' for any other folder."""
    if sys.platform != "darwin":
        return ""
    folder = Path(folder)
    for user, host, parts, mount in _mounts(fresh=True):
        try:
            rest = folder.relative_to(mount).parts
        except ValueError:
            continue
        user = user.split(";")[-1].rstrip(":")
        if host.casefold().endswith("._smb._tcp.local"):
            host = _host_name(host).replace(" ", "-") + ".local"
        try:
            return str(Share.parse(str(Share(user, host, [*parts, *rest]))))
        except ValueError:
            return ""
    return ""
