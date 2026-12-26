"""Where the digital files live: a normal folder, or a folder on an FTP server.
(The same module as storage.py in Document Manager.)

FtpPath behaves like pathlib.Path for what the app needs (exists, mkdir, rename, unlink, stat, …), so
the rest of the app works the same with both. What Path can't do across the two is here as functions:
copy_file, move_path, file_hash, same_content, as_local, cached_copy, move_tree.

Address:  ftp://user@server/Folder     ftps://user@server:2121/Folder   (ftps = FTP over TLS, explicit)
The folder is taken from the folder you land in when you log in. Nothing is percent-encoded, and a
password is never part of the address: it is asked for and, with 'Remember', stored encrypted in the
database that uses the server (table ftp_accounts, see core.Database); else only kept until the app closes.

Every upload goes to a temporary name first and is renamed when complete, so a dropped connection
never leaves half a file under its real name.
"""
import contextlib
import ftplib
import hashlib
import hmac
import os
import re
import shutil
import ssl
import stat as stat_module
import tempfile
import time
import unicodedata
from datetime import datetime, timezone
from pathlib import Path, PurePath, PurePosixPath

TIMEOUT = 15            # seconds without an answer
LISTING_AGE = 15        # seconds a folder listing is trusted
RETRY_PAUSE = 5         # seconds before trying again a server that did not answer
IDLE_CHECK = 20         # after this long without use, check the connection first
BLOCK = 256 * 1024
PARTIAL = ".uploading"

# ---- set by the app -----------------------------------------------------------------------
ask_password = None     # function(server label, message) -> (password, remember) or None (cancelled)
on_block = None         # function() called during transfers, to keep the window painted
key_file = None         # Path of this computer's key for the stored passwords (etc/ftp.key)
trusted_hosts = set()   # 'server:port' whose certificate is accepted without checking (self-signed)


class FtpError(OSError):
    """Anything that went wrong with the FTP server, as a readable message."""


# ---- passwords ------------------------------------------------------------------------------
_passwords = {}


remembered = {}         # account -> password to store in the databases that use it; None = don't store


def saved_password(key):
    return _passwords.get(key)


def set_password(key, password, remember=None):
    """Use this password until the app closes. remember=True / False: also store it in the databases that
    use this account / remove it from them; None: leave what is stored as it is."""
    _passwords[key] = password
    if remember is not None:
        remembered[key] = password if remember else None


def _key(create=False):
    """This computer's secret key. It is kept apart from the databases, so that a copy or backup of a
    database doesn't give the password away."""
    if key_file is None:
        return None
    try:
        if create and not key_file.exists():
            key_file.parent.mkdir(parents=True, exist_ok=True)
            fd = os.open(str(key_file), os.O_WRONLY | os.O_CREAT | os.O_EXCL, 0o600)
            with os.fdopen(fd, "wb") as fh:
                fh.write(os.urandom(32))
        data = key_file.read_bytes()
        return data if len(data) == 32 else None
    except OSError:
        return None


def _mac(key, use, *data):
    return hmac.new(hmac.new(key, use, hashlib.sha256).digest(), b"".join(data), hashlib.sha256).digest()


def _mask(key, nonce, data):
    stream = b"".join(_mac(key, b"encrypt", nonce, n.to_bytes(4, "big")) for n in range(len(data) // 32 + 1))
    return bytes(a ^ b for a, b in zip(data, stream))


def encrypt_password(account, password):
    """The password as bytes for the database, or None when there is no key."""
    key = _key(create=True)
    if key is None:
        return None
    nonce = os.urandom(16)
    data = nonce + _mask(key, nonce, password.encode("utf-8"))
    return data + _mac(key, b"check", _label(account).encode("utf-8"), b"\0", data)


def decrypt_password(account, data):
    """The password, or None: stored with another computer's key, or damaged."""
    key = _key()
    if key is None or not data or len(data) < 48:
        return None
    body, check = data[:-32], data[-32:]
    if not hmac.compare_digest(check, _mac(key, b"check", _label(account).encode("utf-8"), b"\0", body)):
        return None
    return _mask(key, body[:16], body[16:]).decode("utf-8")


def _label(key):
    user, host, port = key
    return f"{user or 'anonymous'}@{host}:{port}"


# ---- the connection (one per server and user) ------------------------------------------------
class _TLS(ftplib.FTP_TLS):
    """FTP over TLS whose data connections continue the control connection's session: many servers
    (vsftpd, FileZilla Server, ProFTPD) refuse them otherwise."""

    def ntransfercmd(self, cmd, rest=None):
        conn, size = ftplib.FTP.ntransfercmd(self, cmd, rest)
        if self._prot_p:
            conn = self.context.wrap_socket(conn, server_hostname=self.host, session=self.sock.session)
        return conn, size


def _nfc(name):
    return unicodedata.normalize("NFC", name)


class _Entry:
    __slots__ = ("name", "is_dir", "size", "mtime")

    def __init__(self, name, is_dir, size=0, mtime=0.0):
        self.name, self.is_dir, self.size, self.mtime = name, is_dir, size, mtime


def _mlsd_time(value):
    try:
        return datetime.strptime(value[:14], "%Y%m%d%H%M%S").replace(tzinfo=timezone.utc).timestamp()
    except ValueError:
        return 0.0


def _parse_mlsd(line):
    facts, _, name = line.partition(" ")
    f = dict(x.split("=", 1) for x in facts.lower().split(";") if "=" in x)
    kind = f.get("type", "")
    if not name or kind in ("cdir", "pdir") or name in (".", ".."):
        return None
    name = name.rsplit("/", 1)[-1]
    size = f.get("size", "0")
    return _Entry(name, kind == "dir", int(size) if size.isdigit() else 0, _mlsd_time(f.get("modify", "")))


_UNIX = re.compile(r"([-dlbcps])\S{9,}\s+\d+\s+(?:\S+\s+){1,2}?(\d+)\s+\w{3}\s+\d{1,2}\s+(?:\d{1,2}:\d{2}|\d{4})\s(.+)$")
_DOS = re.compile(r"\d{2}-\d{2}-\d{2,4}\s+\d{1,2}:\d{2}(?:[AP]M)?\s+(<DIR>|\d+)\s+(.+)$", re.I)


def _parse_list(line):
    m = _UNIX.match(line)
    if m:
        name = m.group(3)
        if m.group(1) == "l":
            name = name.split(" -> ")[0]
        return None if name in (".", "..") else _Entry(name, m.group(1) == "d", int(m.group(2)))
    m = _DOS.match(line)
    if m:
        folder = m.group(1).upper() == "<DIR>"
        return _Entry(m.group(2), folder, 0 if folder else int(m.group(1)))
    return None


_LOST = (EOFError, ConnectionError, TimeoutError, ssl.SSLError, OSError)     # not ftplib's own answers


class Connection:
    def __init__(self, tls, user, host, port):
        self.tls, self.user, self.host, self.port = tls, user, host, port
        self.key = (user, host, port)
        self.ftp, self.home, self.used, self.mlsd = None, "/", 0.0, True
        self.busy = False
        self.failed = None                # (when, message) of the last failed connection
        self.cache = {}                   # folder -> (when, {name: _Entry} or None when it isn't there)

    # -- opening ------------------------------------------------------------------------------
    def _new(self, tls12=True):
        if not self.tls:
            return ftplib.FTP(timeout=TIMEOUT)
        ctx = ssl.create_default_context()
        try:                              # python.org's Python on macOS has no certificates of its own
            import certifi
            ctx.load_verify_locations(certifi.where())
        except Exception:
            pass
        if f"{self.host}:{self.port}" in trusted_hosts:
            ctx.check_hostname = False
            ctx.verify_mode = ssl.CERT_NONE
        if tls12:                         # session reuse on data connections is reliable with 1.2
            ctx.maximum_version = ssl.TLSVersion.TLSv1_2
        return _TLS(context=ctx, timeout=TIMEOUT)

    def _greet(self):
        for tls12 in (True, False):
            ftp = self._new(tls12)
            ftp.encoding = "utf-8"
            try:
                ftp.connect(self.host, self.port)
                if self.tls:
                    ftp.auth()
                return ftp
            except ssl.SSLCertVerificationError as e:
                ftp.close()
                raise FtpError(f"The certificate of {self.host} can't be verified: {e.verify_message}.\n\nIf it is your "
                               "own server with a self-signed certificate, tick 'Accept this server's own "
                               "certificate' in the FTP settings.") from e
            except ssl.SSLError as e:
                ftp.close()
                if not (self.tls and tls12 and "VERSION" in str(e).upper()):
                    raise
            except Exception:
                ftp.close()
                raise

    def connect(self):
        if self.failed and time.monotonic() - self.failed[0] < RETRY_PAUSE:
            raise FtpError(self.failed[1])
        self.close()
        try:
            self._login()
        except FtpError as e:
            self.failed = (time.monotonic(), str(e))
            raise
        except ftplib.Error as e:
            self.failed = (time.monotonic(), f"The FTP server {self.host} refused the connection: {e}")
            raise FtpError(self.failed[1]) from e
        except _LOST as e:
            self.failed = (time.monotonic(), f"The FTP server {self.host}:{self.port} can't be reached: "
                                             f"{e or type(e).__name__}")
            raise FtpError(self.failed[1]) from e
        self.failed = None
        self.used = time.monotonic()

    def _login(self):
        password = saved_password(self.key) if self.user else "anonymous@"
        message = ""
        for _try in range(4):
            remember = None
            if password is None:
                answer = ask_password(_label(self.key), message) if ask_password else None
                if not answer:
                    raise FtpError(f"No password was given for {_label(self.key)}.")
                password, remember = answer
            ftp = self._greet()
            try:
                ftp.login(self.user or "anonymous", password)
            except ftplib.error_perm as e:
                ftp.close()
                _passwords.pop(self.key, None)
                if not self.user or not str(e).startswith("530"):
                    raise
                message = f"The server did not accept the user name or password ({e})."
                if not ask_password:
                    raise FtpError(message) from e
                password = None
                continue
            except Exception:
                ftp.close()
                raise
            if self.tls:
                ftp.prot_p()
            try:
                ftp.sendcmd("OPTS UTF8 ON")
            except ftplib.Error:
                pass
            if remember is not None:
                set_password(self.key, password, remember)
            ftp.voidcmd("TYPE I")               # binary: never change line ends inside files
            self.home = ftp.pwd() or "/"
            self.ftp = ftp
            return
        raise FtpError(message or "The server did not accept the password.")

    def close(self):
        ftp, self.ftp = self.ftp, None
        self.cache.clear()
        if ftp:
            try:
                ftp.close()
            except Exception:
                pass

    def _ready(self):
        if self.ftp and time.monotonic() - self.used > IDLE_CHECK:
            try:
                self.ftp.voidcmd("NOOP")
            except Exception:                       # the server closed an idle connection: open it again
                self.close()
        if not self.ftp:
            self.connect()

    def run(self, work, again=False):
        """work(ftp), with errors as FtpError. again=True: safe to repeat when the connection was lost."""
        if self.busy:
            raise FtpError("The FTP connection is busy with another transfer; try again in a moment.")
        self.busy = True
        try:
            for attempt in (1, 2):
                self._ready()
                try:
                    result = work(self.ftp)
                    self.used = time.monotonic()
                    return result
                except ftplib.error_perm:
                    self.used = time.monotonic()
                    raise                           # the server's 'no': the callers look at it
                except (ftplib.Error, *_LOST) as e:
                    if isinstance(e, _LocalError):
                        self.close()                # the transfer was cut in the middle
                        raise e.__cause__
                    self.close()
                    if isinstance(e, ftplib.error_temp) and not str(e).startswith("421"):
                        raise FtpError(f"The FTP server {self.host} could not do it now: {e}") from e
                    if attempt == 2 or not again:
                        raise FtpError(f"The connection to {self.host} was interrupted: {e or type(e).__name__}") from e
                except ValueError as e:             # e.g. a line break in a file name
                    raise FtpError(f"The FTP server can't use this name: {e}") from e
        finally:
            self.busy = False

    # -- paths --------------------------------------------------------------------------------
    def full(self, parts):
        return "/".join([self.home.rstrip("/"), *parts]) or "/"

    @staticmethod
    def _transfer(ftp, cmd, sink=None, source=None):
        """One data transfer. The server's final answer confirms that it was complete."""
        conn = ftp.transfercmd(cmd)
        try:
            while True:
                if sink:
                    data = conn.recv(BLOCK)
                else:
                    try:
                        data = source(BLOCK)
                    except OSError as e:
                        raise _LocalError() from e
                if not data:
                    break
                if sink:
                    try:
                        sink(data)
                    except OSError as e:            # e.g. the local disk is full
                        raise _LocalError() from e
                else:
                    conn.sendall(data)
                if on_block:
                    on_block()
            if isinstance(conn, ssl.SSLSocket):
                try:
                    conn.unwrap()
                except (OSError, ValueError):       # many servers just close; the answer below decides
                    pass
        finally:
            conn.close()
        ftp.voidresp()

    # -- what FtpPath uses ----------------------------------------------------------------------
    def listing(self, parts, fresh=False):
        """{name: _Entry} of a folder, or None when it doesn't exist."""
        parts = tuple(parts)
        found = self.cache.get(parts)
        if found and not fresh and time.monotonic() - found[0] < LISTING_AGE:
            return found[1]

        def work(ftp):
            ftp.cwd(self.full(parts))
            raw = bytearray()
            if self.mlsd:
                try:
                    self._transfer(ftp, "MLSD", sink=raw.extend)
                    return raw, _parse_mlsd
                except ftplib.error_perm as e:
                    if str(e)[:3] not in ("500", "501", "502", "504"):
                        raise
                    self.mlsd = False
                    raw = bytearray()
            try:
                self._transfer(ftp, "LIST -a", sink=raw.extend)
            except ftplib.error_perm:
                raw = bytearray()
                self._transfer(ftp, "LIST", sink=raw.extend)
            return raw, _parse_list
        try:
            raw, parse = self.run(work, again=True)
        except ftplib.error_perm as e:
            # not there, or not allowed? Only 'not there' may count as missing
            above = self.listing(parts[:-1], fresh) if parts else {}
            if not parts or (above is not None and _nfc(parts[-1]) in above and above[_nfc(parts[-1])].is_dir):
                raise FtpError(f"The FTP folder can't be opened: {self.full(parts)} ({e})") from e
            entries = None
        else:
            lines = raw.decode("utf-8", errors="replace").replace("\r\n", "\n").split("\n")
            entries = {_nfc(x.name): x for x in map(parse, filter(None, lines)) if x}
        self.cache[parts] = (time.monotonic(), entries)
        return entries

    def entry(self, parts, fresh=False):
        """The _Entry of a file or folder, or None when it isn't there."""
        parts = tuple(parts)
        if not parts:
            try:
                self.run(lambda ftp: ftp.cwd(self.home), again=True)
            except ftplib.error_perm as e:
                raise FtpError(f"The FTP folder can't be opened: {self.home} ({e})") from e
            return _Entry("", True)
        above = self.listing(parts[:-1], fresh)
        return (above or {}).get(_nfc(parts[-1]))

    def note(self, parts, entry):
        """Keep the cached listing right after a change of ours."""
        found = self.cache.get(tuple(parts[:-1]))
        if found and found[1] is not None:
            if entry is None:
                found[1].pop(_nfc(parts[-1]), None)
            else:
                found[1][_nfc(parts[-1])] = entry
        else:
            self.cache.pop(tuple(parts[:-1]), None)

    def forget_below(self, parts):
        n = len(parts)
        for k in [k for k in self.cache if k[:n] == tuple(parts)]:
            del self.cache[k]

    def command(self, work, what):
        try:
            return self.run(work)
        except ftplib.error_perm as e:
            raise FtpError(f"{what}: {e}") from e


class _LocalError(OSError):
    """A local file problem during a transfer; the cause is the real error."""


_connections = {}


def _connection(tls, user, host, port):
    key = (tls, user, host, port)
    if key not in _connections:
        _connections[key] = Connection(*key)
    return _connections[key]


def disconnect():
    """Close every connection (on quitting, or to use a changed password)."""
    for c in _connections.values():
        c.close()
        c.failed = None


# ---- the path -------------------------------------------------------------------------------
_ADDRESS = re.compile(r"\s*(ftps?)://(?:([^/]*)@)?(\[[^\]/]+\]|[^:/@]+)(?::(\d+))?(/.*?)?\s*$", re.I | re.S)


def is_ftp(value) -> bool:
    """An FtpPath, or a text with an ftp:// or ftps:// address."""
    return isinstance(value, FtpPath) or bool(re.match(r"\s*ftps?://", str(value), re.I))


class FtpStat:
    def __init__(self, entry):
        self.st_size, self.st_mtime = entry.size, entry.mtime


class FtpPath:
    __slots__ = ("tls", "user", "host", "port", "parts")

    def __init__(self, tls, user, host, port, parts=()):
        self.tls, self.user, self.host, self.port, self.parts = tls, user, host, port, tuple(parts)

    @classmethod
    def parse(cls, text):
        m = _ADDRESS.match(text or "")
        if not m:
            raise ValueError("The FTP address must look like ftp://user@server/Folder")
        scheme, user, host, port, folder = m.groups()
        if user and ":" in user:
            raise ValueError("Leave the password out of the FTP address: the app asks for it.")
        parts = [p for p in (folder or "").split("/") if p and p != "."]
        if ".." in parts:
            raise ValueError("The FTP address can't contain '..'.")
        if port and not 0 < int(port) < 65536:
            raise ValueError("The FTP port must be between 1 and 65535.")
        return cls(scheme.lower() == "ftps", user or "", host.strip("[]").lower(), int(port or 21), parts)

    # -- pure path operations ---------------------------------------------------------------------
    def _with(self, parts):
        return FtpPath(self.tls, self.user, self.host, self.port, parts)

    def _place(self):
        return self.user, self.host, self.port, tuple(map(_nfc, self.parts))

    def __eq__(self, other):
        return isinstance(other, FtpPath) and self._place() == other._place()

    def __hash__(self):
        return hash(self._place())

    @property
    def account(self):
        return self.user, self.host, self.port

    @property
    def server(self):
        host = f"[{self.host}]" if ":" in self.host else self.host
        return (f"{'ftps' if self.tls else 'ftp'}://{self.user + '@' if self.user else ''}{host}"
                f"{'' if self.port == 21 else f':{self.port}'}")

    def __str__(self):
        return "/".join([self.server, *self.parts]) if self.parts else self.server + "/"

    def __repr__(self):
        return f"FtpPath({str(self)!r})"

    def __truediv__(self, other):
        parts = PurePath(other).parts
        if PurePath(other).is_absolute() or ".." in parts:
            raise ValueError(f"not a path inside the FTP folder: {other}")
        return self._with(self.parts + parts)

    @property
    def name(self):
        return self.parts[-1] if self.parts else self.host

    @property
    def suffix(self):
        return PurePosixPath(self.name).suffix if self.parts else ""

    @property
    def stem(self):
        return PurePosixPath(self.name).stem if self.parts else self.host

    @property
    def parent(self):
        return self._with(self.parts[:-1])

    @property
    def parents(self):
        return [self._with(self.parts[:n]) for n in range(len(self.parts) - 1, -1, -1)]

    def with_name(self, name):
        if not self.parts or not name or "/" in name:
            raise ValueError(f"invalid name: {name!r}")
        return self._with(self.parts[:-1] + (name,))

    def is_absolute(self):
        return True

    def resolve(self):
        return self

    def expanduser(self):
        return self

    def relative_to(self, other):
        n = len(getattr(other, "parts", ()))
        if not isinstance(other, FtpPath) or self._with(self.parts[:n]) != other:
            raise ValueError(f"{self} is not inside {other}")
        return PurePosixPath(*self.parts[n:])

    # -- on the server ------------------------------------------------------------------------------
    @property
    def connection(self):
        return _connection(self.tls, self.user, self.host, self.port)

    def exists(self):
        """Raises FtpError when the server can't be asked: 'offline' is never 'missing'."""
        return self.connection.entry(self.parts) is not None

    def is_dir(self):
        e = self.connection.entry(self.parts)
        return bool(e and e.is_dir)

    def is_file(self):
        e = self.connection.entry(self.parts)
        return bool(e and not e.is_dir)

    def stat(self):
        e = self.connection.entry(self.parts, fresh=True)
        if e is None:
            raise FileNotFoundError(f"Not on the FTP server: {self}")
        return FtpStat(e)

    def iterdir(self):
        entries = self.connection.listing(self.parts, fresh=True)
        if entries is None:
            raise FileNotFoundError(f"Not on the FTP server: {self}")
        return [self._with(self.parts + (e.name,)) for e in entries.values()]

    def mkdir(self, parents=False, exist_ok=False):
        c = self.connection
        e = c.entry(self.parts)
        if e is not None:
            if e.is_dir and exist_ok:
                return
            raise FileExistsError(f"'{self}' already exists.")
        if parents and self.parts:
            self.parent.mkdir(parents=True, exist_ok=True)
        c.command(lambda ftp: ftp.mkd(c.full(self.parts)), f"The FTP folder '{self}' could not be created")
        c.note(self.parts, _Entry(self.name, True))
        c.cache[self.parts] = (time.monotonic(), {})

    def rmdir(self):
        """Only an empty folder, checked here too: some servers delete the contents with it."""
        c = self.connection
        if not self.parts or c.listing(self.parts, fresh=True):
            raise FtpError(f"The FTP folder is not empty: {self}")
        c.command(lambda ftp: ftp.rmd(c.full(self.parts)), f"The FTP folder '{self}' could not be removed")
        c.note(self.parts, None)
        c.forget_below(self.parts)

    def unlink(self):
        c = self.connection
        try:
            c.command(lambda ftp: ftp.delete(c.full(self.parts)), f"'{self}' could not be deleted")
        except FtpError:
            if c.entry(self.parts, fresh=True) is None:
                raise FileNotFoundError(f"Not on the FTP server: {self}")
            raise
        c.note(self.parts, None)

    def rename(self, new):
        """Never replaces a file (on FTP a plain rename could)."""
        if not isinstance(new, FtpPath) or new.connection is not self.connection:
            raise FtpError("A rename has to stay on the same FTP server.")
        c = self.connection
        there = c.entry(new.parts, fresh=True)
        if there and new.parts != self.parts and _nfc(new.name) != _nfc(self.name):
            raise FileExistsError(f"'{new.name}' already exists.")
        if there and new.parent != self.parent:
            raise FileExistsError(f"'{new}' already exists.")
        old = c.entry(self.parts)
        c.command(lambda ftp: ftp.rename(c.full(self.parts), c.full(new.parts)), f"'{self.name}' could not be renamed")
        c.forget_below(self.parts)
        c.note(self.parts, None)
        if old:
            c.note(new.parts, _Entry(new.name, old.is_dir, old.size, old.mtime))

    replace = None      # on purpose: nothing in the app may overwrite

    # -- transfers ------------------------------------------------------------------------------------
    def feed(self, sink):
        """Download, passing each block to sink(data)."""
        c = self.connection
        try:
            c.run(lambda ftp: c._transfer(ftp, "RETR " + c.full(self.parts), sink=sink))
        except ftplib.error_perm as e:
            if c.entry(self.parts, fresh=True) is None:
                raise FileNotFoundError(f"Not on the FTP server: {self}")
            raise FtpError(f"'{self}' could not be downloaded: {e}") from e

    def upload(self, src):
        """Upload a local file (never replacing one). The date is kept when the server allows it."""
        c = self.connection
        src = Path(src)
        info = src.stat()
        part = self.with_name(self.name + PARTIAL)
        try:
            with open(src, "rb") as fh:
                c.command(lambda ftp: c._transfer(ftp, "STOR " + c.full(part.parts), source=fh.read),
                          f"'{self.name}' could not be uploaded")
            c.note(part.parts, _Entry(part.name, False, info.st_size, info.st_mtime))
            part.rename(self)
        except OSError:
            try:
                part.unlink()
            except OSError:
                pass
            raise
        stamp = datetime.fromtimestamp(info.st_mtime, timezone.utc).strftime("%Y%m%d%H%M%S")
        try:
            c.run(lambda ftp: ftp.voidcmd(f"MFMT {stamp} {c.full(self.parts)}"))
        except (ftplib.Error, OSError):
            pass


# ---- the same for both kinds ----------------------------------------------------------------------
def as_path(p):
    return p if isinstance(p, FtpPath) else Path(p)


def file_hash(path, chunk_size=1024 * 1024) -> str:
    """SHA-256 of a file's content; an FTP file is read back from the server."""
    h = hashlib.sha256()
    if isinstance(path, FtpPath):
        path.feed(h.update)
    else:
        with open(path, "rb") as fh:
            for chunk in iter(lambda: fh.read(chunk_size), b""):
                h.update(chunk)
    return h.hexdigest()


def copy_file(src, dst):
    """Copy a file, keeping its date, between any two places."""
    src, dst = as_path(src), as_path(dst)
    if isinstance(dst, FtpPath):
        with as_local(src) as local:
            dst.upload(local)
    elif isinstance(src, FtpPath):
        mtime = src.stat().st_mtime
        part = dst.with_name(dst.name + ".part")
        try:
            with open(part, "wb") as fh:
                src.feed(fh.write)
            if mtime:
                os.utime(part, (mtime, mtime))
            os.replace(part, dst)
        except BaseException:
            with contextlib.suppress(OSError):
                part.unlink()
            raise
    else:
        shutil.copy2(src, dst)


def move_path(src, dst):
    if isinstance(src, FtpPath) and isinstance(dst, FtpPath):
        src.rename(dst)
    else:
        shutil.move(str(src), str(dst))


def same_content(a, b) -> bool:
    if isinstance(a, FtpPath) or isinstance(b, FtpPath):
        return a.stat().st_size == b.stat().st_size and file_hash(a) == file_hash(b)
    import filecmp
    return filecmp.cmp(a, b, shallow=False)


@contextlib.contextmanager
def as_local(path):
    """A local file with the content: the file itself, or a temporary download."""
    if not isinstance(path, FtpPath):
        yield path
        return
    folder = Path(tempfile.mkdtemp(prefix="gabo-"))
    try:
        local = folder / "file"
        copy_file(path, local)
        yield local
    finally:
        shutil.rmtree(folder, ignore_errors=True)


# ---- copies for opening files -----------------------------------------------------------------------
def _cache_dir():
    who = str(os.getuid()) if hasattr(os, "getuid") else "user"
    return Path(tempfile.gettempdir()) / f"gabo-files-{who}"


def _safe_name(name):
    return re.sub(r'[<>:"/\\|?*\x00-\x1f]', "_", name) or "file"


def cached_copy(path, digest=None) -> Path:
    """A read-only local copy of an FTP file, for opening it in another program."""
    if not isinstance(path, FtpPath):
        return path
    root = _cache_dir()
    root.mkdir(mode=0o700, exist_ok=True)
    if hasattr(os, "getuid") and (root.is_symlink() or root.stat().st_uid != os.getuid()):
        raise FtpError(f"The temporary folder {root} belongs to someone else.")
    key = hashlib.sha256((digest or str(path)).encode()).hexdigest()[:20]
    local = root / key / _safe_name(path.name)
    if digest and local.exists() and file_hash(local) == digest:
        os.utime(local.parent)
        return local
    local.parent.mkdir(mode=0o700, exist_ok=True)
    if local.exists():
        os.chmod(local, 0o600)
        local.unlink()
    copy_file(path, local)
    os.chmod(local, stat_module.S_IRUSR)
    os.utime(local.parent)
    return local


def clean_cache(older_than=24 * 3600):
    """Remove the copies made for opening files that are older than a day."""
    root = _cache_dir()
    try:
        folders = list(root.iterdir())
    except OSError:
        return
    for d in folders:
        with contextlib.suppress(OSError):
            if time.time() - d.stat().st_mtime > older_than:
                for f in d.iterdir():
                    os.chmod(f, 0o600)
                shutil.rmtree(d, ignore_errors=True)


# ---- moving the whole files folder -------------------------------------------------------------------
def visible_items(folder) -> bool:
    """Is there anything in the folder, apart from hidden files (.DS_Store…)?"""
    return any(not p.name.startswith(".") for p in as_path(folder).iterdir())


def _is_clutter(name):
    return name == ".DS_Store" or name.startswith("._")


def _walk(folder, rel=PurePosixPath()):
    """(folders, files) below folder, as relative paths, parents first."""
    folders, files = [], []
    for p in sorted(folder.iterdir(), key=lambda x: x.name):
        r = rel / p.name
        if p.is_dir():
            folders.append(r)
            sub = _walk(p, r)
            folders += sub[0]
            files += sub[1]
        else:
            files.append(r)
    return folders, files


def move_tree(old, new, progress=None):
    """Move a folder. When it is not a simple rename, everything is copied and each copy verified first;
    only then the old files are deleted. If anything fails (or is cancelled) what was copied is removed
    again and the old folder is untouched. progress(done, total, name) -> False to cancel."""
    new.parent.mkdir(parents=True, exist_ok=True)
    old_ftp, new_ftp = isinstance(old, FtpPath), isinstance(new, FtpPath)
    if old_ftp == new_ftp and (not old_ftp or old.connection is new.connection):
        try:
            if new.exists():
                new.rmdir()                 # fails for the top of a share, or with a .DS_Store inside
            old.rename(new)
            return
        except OSError:
            pass
    folders, files = _walk(old)
    made, copied = [], []
    existed = new.exists()
    try:
        new.mkdir(parents=True, exist_ok=True)
        for f in folders:
            if not (new / f).exists():
                (new / f).mkdir()
                made.append(new / f)
        wanted = [f for f in files if not _is_clutter(f.name)]
        for n, f in enumerate(wanted, 1):
            if progress and progress(n, len(wanted), f.name) is False:
                raise InterruptedError("Cancelled: nothing was moved.")
            target = new / f
            if target.exists():
                raise FileExistsError(f"'{target}' already exists.")
            copied.append(target)
            copy_file(old / f, target)
            if file_hash(old / f) != file_hash(target):
                raise OSError(f"The copy of '{f}' is not identical; nothing was moved.")
    except BaseException:
        for t in reversed(copied):
            with contextlib.suppress(OSError):
                t.unlink()
        for d in reversed(made):
            with contextlib.suppress(OSError):
                d.rmdir()
        if not existed:
            with contextlib.suppress(OSError):
                new.rmdir()
        raise
    for f in files:
        with contextlib.suppress(OSError):
            (old / f).unlink()
    for d in reversed(folders):
        with contextlib.suppress(OSError):
            (old / d).rmdir()
    with contextlib.suppress(OSError):
        old.rmdir()
