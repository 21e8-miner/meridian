"""Run: python3 tests/test_portfolio.py — a sheet of holdings read from a Numbers file made here (portfolio.py), and who
the server gives it to. The holdings are invented. No network."""
import json
import os
import struct
import sys
import tempfile
import threading
import time
import urllib.request
import zipfile

os.environ["MERIDIAN_CACHE"] = tempfile.mkdtemp()
sys.path.insert(0, os.path.join(os.path.dirname(os.path.abspath(__file__)), ".."))
import portfolio, server

fails = 0


def check(name, ok, got=""):
    global fails
    if not ok:
        fails += 1
    print(("ok   " if ok else "FAIL ") + name + ("" if ok else f"  {got}"))


# ── a Numbers file, written ──
def vi(n):
    out = b""
    while n > 127:
        out += bytes([n & 127 | 128])
        n >>= 7
    return out + bytes([n])


def msg(*fields):
    out = b""
    for f, v in fields:
        out += vi(f << 3) + vi(v) if isinstance(v, int) else vi(f << 3 | 2) + vi(len(v)) + v
    return out


def snap(b):
    """Literals, and one copy of earlier bytes where a run repeats, as the real files have."""
    out, i = vi(len(b)), 0
    while i < len(b):
        if i >= 8 and b[i:i + 8] == b[i - 8:i]:
            out += bytes([7 << 2 | 2]) + struct.pack("<H", 8)
            i += 8
            continue
        k = min(60, len(b) - i)
        while k > 1 and any(j >= 8 and b[j:j + 8] == b[j - 8:j] and len(b) - j >= 8 for j in range(i + 1, i + k)):
            k -= 1
        out += bytes([k - 1 << 2]) + b[i:i + k]
        i += k
    return out


def decimal(v):
    m, e = round(abs(v) * 100), -2 + 0x1820
    b = bytearray(m.to_bytes(14, "little") + bytes([(e & 127) << 1, e >> 7]))
    b[15] |= 128 if v < 0 else 0
    return bytes(b)


def numbers(path, rows, tile=4, wide=True):
    strings, objs = [], []

    def cell(v):
        if isinstance(v, str):
            if v not in strings:
                strings.append(v)
            return bytes([5, 3]) + bytes(6) + struct.pack("<Ii", 8, strings.index(v) + 1)
        return bytes([5, 2]) + bytes(6) + struct.pack("<I", 1) + decimal(v)
    refs = []
    for k in range(0, len(rows), tile):
        body = []
        for i, r in enumerate(rows[k:k + tile]):
            buf, at = b"", []
            for v in r:
                at.append(-1 if v is None else len(buf) // (4 if wide else 1))
                buf += b"" if v is None else cell(v)
            body.append((5, msg((1, i), (2, len(r)), (6, buf), (7, struct.pack(f"<{len(at)}h", *at)), (8, int(wide)))))
        objs.append((100 + k, 6002, msg(*body)))
        refs.append((1, msg((1, k // tile), (2, msg((1, 100 + k))))))
    objs.append((50, 6005, msg((1, 1), (2, 1), *((3, msg((1, i + 1), (2, 1), (3, s.encode()))) for i, s in enumerate(strings)))))
    objs.append((1, 6001, msg((4, msg((3, msg(*refs, (2, tile))), (4, msg((1, 50))))))))
    data = b""
    for id_, kind, b in objs:
        head = msg((1, id_), (2, msg((1, kind), (3, len(b)))))
        data += vi(len(head)) + head + b
    z = snap(data)
    with zipfile.ZipFile(path, "w") as f:
        f.writestr("Index/Document.iwa", b"\0" + len(z).to_bytes(3, "little") + z)


HEAD = ["Symbol/CUSIP", "Name", "Market Value", "Security Type"]
ROWS = [["6 Records exported"], [None], ["Total Market Value"], [1000.0], HEAD,
        ["AAA", "Triple A", 500.25, "ETF"], ["BRKB", "Berkshire", 200.0, "Equity"], ["ABCDX", "A fund", 100.0, "Mutual Fund"], ["AAA", "Triple A", 0.75, "ETF"],
        ["01234AB56", "A bond", 150.0, "Fixed Income"], ["NO NUMBER", "Private", 40.0, "Alternative Investment"], [903996841.0, "An escrow", 9.0, "Equity"], ["SHRT", "Sold short", -20.5, "Equity"], [None, "Total", 1000.0, None]]
tmp = tempfile.mkdtemp()
sheet, conf = os.path.join(tmp, "Book.numbers"), os.path.join(tmp, "p.local.json")
numbers(sheet, ROWS)
with open(conf, "w") as f:
    json.dump({"Book": sheet, "Gone": os.path.join(tmp, "none.numbers")}, f)
got = portfolio.portfolios(conf)
b = got["Book"]
check("holdings, largest first; the same one twice is added up; share classes in the feed's spelling", [(h["sym"], h["value"]) for h in b["held"]] == [("AAA", 501.0), ("BRK-B", 200.0), ("ABCDX", 100.0), ("SHRT", -20.5)], b)
check("what has no ticker is counted, not dropped in silence", b["unpriced"] == {"n": 3, "value": 199.0} and b["total"] == 979.5, b)
check("a sheet that is not there says so, and does not take the others along", "No such file" in got["Gone"]["error"], got["Gone"])
numbers(sheet, ROWS[4:7], wide=False)
os.utime(sheet, (1, 1))
b = portfolio.portfolios(conf)["Book"]
check("a sheet saved again is read again (offsets in bytes this time)", [h["sym"] for h in b["held"]] == ["AAA", "BRK-B"] and b["saved"] == 1, b)
with open(sheet, "wb") as f:
    f.write(b"half a file")
b = portfolio.portfolios(conf)["Book"]
check("... and one caught half saved keeps the last reading", [h["sym"] for h in b["held"]] == ["AAA", "BRK-B"], b)
numbers(sheet + "2", [["Month", "Rent"], ["May", 900.0]])
with open(conf, "w") as f:
    json.dump({"Rent": sheet + "2"}, f)
check("a sheet without holdings says what it needs", "Symbol and Market Value" in portfolio.portfolios(conf)["Rent"]["error"])
check("no settings file: no portfolios", portfolio.portfolios(os.path.join(tmp, "no.json")) == {})
check("a class after a dot or a slash", [portfolio.ticker(s) for s in ("bf.b", "BRK/A", "AAPL", "91282CQH7", "")] == ["BF-B", "BRK-A", "AAPL", None, None])

# a file whose opening is held (a pipe nobody writes to), as macOS does until you have answered
pipe, two = os.path.join(tmp, "held.numbers"), os.path.join(tmp, "two.local.json")
os.mkfifo(pipe)
numbers(sheet, ROWS)
with open(two, "w") as f:
    json.dump({"Held": pipe, "Book": sheet}, f)
real, portfolio.tables = portfolio.tables, lambda p: open(p, "rb").read() if p == pipe else real(p)
t0 = time.monotonic()
a, b = portfolio.portfolios(two, 0.3), portfolio.portfolios(two, 0.3)
check("a file macOS holds back does not hold up the answer, nor the other sheets, nor is it opened twice", time.monotonic() - t0 < 3 and all(x["Held"].get("wait") and x["Book"]["held"] for x in (a, b))
      and sum(t.name.endswith("(_refresh)") for t in threading.enumerate()) <= 1, (a["Held"], a["Book"].get("error")))
portfolio.tables = real

portfolio.CONFIG, srv = conf, server.Server(("127.0.0.1", 0), server.Handler)
threading.Thread(target=srv.serve_forever, daemon=True).start()


def ask(host):
    r = urllib.request.Request(f"http://127.0.0.1:{srv.server_address[1]}/api/portfolios", headers={"Host": host})
    try:
        with urllib.request.build_opener(urllib.request.ProxyHandler({})).open(r, timeout=10) as a:
            return a.status, json.load(a), a.headers.get("Access-Control-Allow-Origin")
    except urllib.error.HTTPError as e:
        return e.code, {}, None


code, body, cors = ask("127.0.0.1:8834")
check("the server hands it to this computer's own pages, and lets no other site read it", code == 200 and "Rent" in body["portfolios"] and cors is None and ask("localhost:8834")[0] == 200, (code, body, cors))
check("... nor one whose name leads here", ask("evil.example:8834")[0] == 404 and ask("")[0] == 404)
srv.shutdown()
root = os.path.join(os.path.dirname(os.path.abspath(__file__)), "..")
with open(os.path.join(root, ".gitignore")) as f:
    check("git ignores the settings file", "*.local.*" in f.read().split())
print("all passed" if not fails else f"{fails} FAILED")
sys.exit(1 if fails else 0)
