"""Your own holdings, read from an Apple Numbers sheet on this computer, for the Markets view of the LOCAL app.

portfolios.local.json (git ignores *.local.*) says which sheets: {"My book": "~/Documents/Book.numbers"}.
A sheet is read where it lies, and again when it has been saved. Nothing of it is written anywhere, and the
shared page has no part in this: it has no server to ask, and its build never calls this module.

A sheet needs a table with a heading row: Symbol (or Symbol/CUSIP, Ticker) and Market Value; Name and Security Type
are used if there. A Numbers file is a zip of snappy-compressed protobuf messages; only what cells need is decoded.
"""
import json
import os
import re
import struct
import threading
import time
import zipfile

HERE = os.path.dirname(os.path.abspath(__file__))
CONFIG = os.path.join(HERE, "portfolios.local.json")
# share classes, which brokers write without the dash
CLASSES = {s.replace("-", ""): s for s in "BRK-A BRK-B BF-A BF-B MOG-A MOG-B LEN-B HEI-A CWEN-A GEF-B CRD-A CRD-B UHAL-B TAP-A PBR-A HVT-A BIO-B AGM-A".split()}
PRICED = {"equity", "etf", "mutual fund", "stock", "adr", "reit", "closed end fund", "exchange traded fund", ""}
_lock, _read, _failed, _busy = threading.Lock(), {}, {}, {}  # path -> (saved, holdings); why not; who is reading it


# ── the file format ──
def _varint(b, i):
    n = s = 0
    while True:
        c = b[i]
        i += 1
        n |= (c & 127) << s
        s += 7
        if c < 128:
            return n, i


def _snappy(b):
    n, i = _varint(b, 0)
    out = bytearray()
    while i < len(b):
        t = b[i]
        i += 1
        kind = t & 3
        if kind == 0:
            size = t >> 2
            if size >= 60:
                k = size - 59
                size = int.from_bytes(b[i:i + k], "little")
                i += k
            out += b[i:i + size + 1]
            i += size + 1
            continue
        if kind == 1:
            size, back = ((t >> 2) & 7) + 4, ((t >> 5) << 8) | b[i]
            i += 1
        else:
            k = 2 if kind == 2 else 4
            size, back = (t >> 2) + 1, int.from_bytes(b[i:i + k], "little")
            i += k
        if not 0 < back <= len(out):
            raise ValueError("damaged Numbers file")
        for _ in range(size):
            out.append(out[-back])
    if len(out) != n:
        raise ValueError("damaged Numbers file")
    return bytes(out)


def _fields(b):
    """One protobuf message -> {field number: [values]}."""
    i, out = 0, {}
    while i < len(b):
        tag, i = _varint(b, i)
        kind = tag & 7
        if kind == 0:
            v, i = _varint(b, i)
        else:
            if kind == 2:
                size, i = _varint(b, i)
            elif kind in (1, 5):
                size = 8 if kind == 1 else 4
            else:
                raise ValueError("damaged Numbers file")
            v = b[i:i + size]
            i += size
        out.setdefault(tag >> 3, []).append(v)
    return out


def _objects(path):
    """Every object of the document: id -> (type, message)."""
    out = {}
    with zipfile.ZipFile(path) as z:
        for name in z.namelist():
            if not name.endswith(".iwa"):
                continue
            packed, i, b = z.read(name), 0, b""
            while i < len(packed):
                size = int.from_bytes(packed[i + 1:i + 4], "little")
                b += _snappy(packed[i + 4:i + 4 + size])
                i += 4 + size
            i = 0
            while i < len(b):
                size, i = _varint(b, i)
                head = _fields(b[i:i + size])
                i += size
                for k, info in enumerate(head.get(2, [])):
                    info = _fields(info)
                    if k == 0:
                        out[head[1][0]] = (info[1][0], b[i:i + info[3][0]])
                    i += info[3][0]
    return out


def _decimal(b):
    """A 16-byte decimal, as Numbers keeps its figures."""
    exp, m = (((b[15] & 127) << 7) | (b[14] >> 1)) - 0x1820, int.from_bytes(b[:14], "little") | (b[14] & 1) << 112
    v = float(f"{m}e{exp}")
    return -v if b[15] & 128 else v


def _cell(b, strings):
    flags, i, v = struct.unpack_from("<I", b, 8)[0], 12, None
    if flags & 1:
        v = _decimal(b[i:i + 16])
        i += 16
    for bit in (2, 4):  # (a double; a date)
        if flags & bit:
            v = struct.unpack_from("<d", b, i)[0]
            i += 8
    if flags & 8:
        v = strings.get(struct.unpack_from("<i", b, i)[0])
    return v


def tables(path):
    """Every table of the document, as a list of rows: {column: value}."""
    objs, ref = _objects(path), lambda v: _fields(v)[1][0]
    for kind, body in list(objs.values()):
        if kind != 6001:
            continue
        store = _fields(_fields(body)[4][0])
        texts = _fields(objs[ref(store[4][0])][1])
        entries = [*texts.get(3, []), *(e for s in texts.get(4, []) for e in _fields(objs[ref(s)][1]).get(3, []))]
        strings = {e[1][0]: e[3][0].decode("utf-8", "replace") for e in map(_fields, entries) if 3 in e}
        tiles, rows = _fields(store[3][0]), {}
        size = tiles.get(2, [256])[0]
        for t in map(_fields, tiles.get(1, [])):
            tile = _fields(objs[ref(t[2][0])][1])
            for r in map(_fields, tile.get(5, [])):
                if 6 not in r or 7 not in r:
                    continue
                wide = 4 if r.get(8, tile.get(8, [0]))[0] else 1
                at = struct.unpack(f"<{len(r[7][0]) // 2}h", r[7][0])
                rows[t.get(1, [0])[0] * size + r[1][0]] = {c: _cell(r[6][0][o * wide:], strings) for c, o in enumerate(at) if o >= 0}
        yield [rows[k] for k in sorted(rows)]


# ── the holdings ──
def _number(v):
    if isinstance(v, str):
        s = re.sub(r"[$,\s]", "", v)
        try:
            return -float(s[1:-1]) if s.startswith("(") and s.endswith(")") else float(s)
        except ValueError:
            return None
    return v


def ticker(symbol):
    s = str(symbol or "").strip().upper()
    s = CLASSES.get(s, re.sub(r"^([A-Z]+)[./]([A-Z])$", r"\1-\2", s))
    return s if re.fullmatch(r"[A-Z]{1,5}(-[A-Z]{1,2})?", s) else None


def holdings(rows):
    """A table's rows -> {held: [{sym, name, value}], total, unpriced: {n, value}}, or None if it is not a list of holdings."""
    for i, r in enumerate(rows):
        col = {str(v).strip().lower(): c for c, v in r.items() if isinstance(v, str)}
        sym = next((col[k] for k in ("symbol/cusip", "symbol", "ticker") if k in col), None)
        if sym is not None and "market value" in col:
            break
    else:
        return None
    held, out, n, total = {}, 0.0, 0, 0.0
    for r in rows[i + 1:]:
        value = _number(r.get(col["market value"]))
        if r.get(sym) in (None, "") or value is None:
            continue
        t = ticker(r[sym]) if str(r.get(col.get("security type")) or "").strip().lower() in PRICED else None
        total += value
        if t:
            h = held.setdefault(t, {"sym": t, "name": str(r.get(col.get("name")) or t), "value": 0.0})
            h["value"] = round(h["value"] + value, 2)
        else:
            n += 1
            out += value
    return {"held": sorted(held.values(), key=lambda h: -h["value"]), "total": round(total, 2), "unpriced": {"n": n, "value": round(out, 2)}}


def _refresh(path):
    """Read a sheet if it has changed. Runs on its own: macOS holds the first opening of a protected file (iCloud Drive,
    Documents) until its permission window is answered, which can take for ever."""
    try:
        saved = os.path.getmtime(path)
        if _read.get(path, (None,))[0] != saved:
            found = next((h for h in map(holdings, tables(path)) if h), None)
            if not found:
                raise ValueError("no table with the headings Symbol and Market Value")
            _read[path] = (saved, found)
        _failed.pop(path, None)
    except Exception as e:  # (being saved, moved or damaged)
        _failed[path] = e.strerror if isinstance(e, OSError) and e.strerror else str(e) or e.__class__.__name__


def portfolios(config=None, patience=3.0):
    """What the page asks for: {name: {held, total, unpriced, saved} or {error}}. A sheet is read again only once it has
    changed; one that cannot be read now keeps its last good reading, else it says why."""
    try:
        with open(config or CONFIG, encoding="utf-8") as f:
            wanted = {name: os.path.expanduser(path) for name, path in json.load(f).items()}
    except FileNotFoundError:
        return {}
    with _lock:
        for path in set(wanted.values()):
            if path not in _busy or not _busy[path].is_alive():
                _busy[path] = threading.Thread(target=_refresh, args=(path,), daemon=True)
                _busy[path].start()
        waiting = {path: _busy[path] for path in wanted.values()}
    end, out = time.monotonic() + patience, {}
    for name, path in wanted.items():
        waiting[path].join(max(0.0, end - time.monotonic()))
        kept = _read.get(path)
        if kept:
            out[name] = {**kept[1], "saved": kept[0]}
        elif waiting[path].is_alive():
            out[name] = {"error": "macOS has not let Meridian open it yet. If a window asks whether Python may access the file, choose Allow", "wait": True}
        else:
            out[name] = {"error": _failed.get(path, "it could not be read")}
    return out
