"""Run: python3 tests/test_official.py — a stock's intraday bars held against its official days (official.py,
server.put_right). Made-up bars, no network."""
from __future__ import annotations

import copy, os, sys, time
from datetime import date
sys.path.insert(0, os.path.join(os.path.dirname(__file__), ".."))
sys.path.insert(0, os.path.join(os.path.dirname(__file__), "..", "tools"))
sys.argv = ["server.py"]
import official, server
import snapshot as snap

fails = 0
def check(name, cond, extra=""):
    global fails
    if not cond: fails += 1
    print(("ok   " if cond else "FAIL ") + name, extra)

DAY = lambda *a: (date(*a).toordinal() - 719163) * 86400
WED, THU, SHORT, MON = DAY(2026, 12, 16), DAY(2026, 12, 17), DAY(2026, 12, 24), DAY(2026, 12, 28)
SEC = official.SEC
UTC = lambda wall: wall + 5 * 3600  # New York in December
def series(tf, bars, typ="EQUITY", symbol="T", tz="America/New_York", asof=None, vol=None, fetched=None):
    cols = list(zip(*bars)) if bars else [()] * 6
    return {"symbol": symbol, "tf": tf, **{k: list(c) for k, c in zip("tohlcv", cols)}, "meta": {"type": typ, "tz": tz, "asof": asof, "vol": vol, "last": None}, "fetched": fetched or UTC(MON + 20 * 3600)}
def day_rows(day, tf="1m", n=390, base=1000):
    """A day like any other: much at the open and the close, less between."""
    return [(day + 34200 + 60 * k, 100.0, 100.2, 99.8, 100.0, base + (base * 40 if k == 0 else base * 8 // (k + 1)) + (k * 37) % 300) for k in range(n)]
def wide(rows, tf):
    out = {}
    for t, o, h, l, c, v in rows:
        s = (t - 34200) // SEC[tf] * SEC[tf] + 34200; b = out.setdefault(s, [s, o, h, l, c, 0]); b[2], b[3], b[4], b[5] = max(b[2], h), min(b[3], l), c, b[5] + v
    return [tuple(b) for b in out.values()]
def spoil(rows, at):
    out, run = [], 0
    for k, r in enumerate(rows):
        run += r[5]; out.append((*r[:5], run) if k in at else r)
    return out
def daily(*days, fetched=None):
    return series("1d", days, fetched=fetched)
def right(data, others):
    asked = []
    def beside(tf): asked.append(tf); return copy.deepcopy(others.get(tf))
    server.put_right(data, beside); return asked
vol = lambda rows: sum(r[5] for r in rows)
near = lambda a, b, part: all(abs(x - y) <= max(part * y, 400) for x, y in zip(a, b))

# ── a minute that holds the day's volume so far ──
clean = day_rows(THU); full = vol(clean)
D = daily((WED, 100.0, 100.2, 99.8, 100.0, full), (THU, 100.0, 100.2, 99.8, 100.0, full))
FAULTS = {1, 2, 40, 41, 200, 388}
got = series("1m", spoil(clean, FAULTS)); right(got, {"1d": D})
check("several running totals in a day, two of them in a row and one in the day's third minute, get their own volume back",
      near(got["v"][3:], [r[5] for r in clean][3:], 2) and sum(got["v"]) < 1.02 * full and sum(r[5] for r in spoil(clean, FAULTS)) > 2 * full, str([got["v"][k] for k in sorted(FAULTS)]))
check("... and no other minute changes", all(got["v"][k] == clean[k][5] for k in range(390) if k not in FAULTS))
again = copy.deepcopy(got); right(again, {"1d": D}); check("doing it twice changes nothing more", again == got)
spike = [(*r[:5], 200000) if k == 100 else r for k, r in enumerate(clean)]
got = series("1m", spike); right(got, {"1d": daily((THU, 100.0, 100.2, 99.8, 100.0, vol(spike)))})
check("a genuine burst of volume stays", got["v"] == [r[5] for r in spike])
got = series("1m", spoil(clean, {200})); right(got, {})
check("without an official day: only what is a running total almost to the share", got["v"][200] < 5000 and got["v"][:200] == [r[5] for r in clean][:200], str(got["v"][200]))
half = clean[:70]; got = series("1m", spoil(half, {60}), asof=UTC(THU + 38400), vol=vol(half)); right(got, {})
check("today is judged by what has been traded so far", got["v"][60] < 5000 and got["v"][:60] == [r[5] for r in half][:60])
two = [(*clean[0][:5], 50000), (*clean[1][:5], 50400)]; got = series("1m", two, asof=UTC(THU + 34320), vol=100400); right(got, {})
check("two minutes into a session there is nothing to tell one by", got["v"] == [50000, 50400])
for typ, sym, tz in (("CRYPTOCURRENCY", "BTC-USD", "UTC"), ("FUTURE", "ES=F", "America/New_York"), ("INDEX", "^GSPC", "America/New_York"), ("INDEX", "DX-Y.NYB", "America/New_York")):
    bad = series("1m", spoil(clean, FAULTS), typ, sym, tz); was = copy.deepcopy(bad); asked = right(bad, {"1d": D})
    check(f"{sym}: untouched, and nothing asked for", bad == was and not asked)

# ── wider bars, from the minutes they are made of ──
before = day_rows(WED)
minutes = series("1m", before + clean, vol=full)
for tf in ("5m", "15m", "30m", "1h"):
    want = wide(clean, tf); got = series(tf, wide(before, tf) + wide(spoil(clean, {200}), tf), vol=full, asof=UTC(THU + 57600)); n = len(wide(before, tf))
    asked = right(got, {"1d": D, "1m": minutes, "5m": series("5m", wide(before + clean, "5m"))})
    check(f"{tf}: a bar with a running total in it has its volume back", near(got["v"][n:], [b[5] for b in want], .02) and got["v"][:n] == [b[5] for b in wide(before, tf)], str(asked))
got = series("1h", wide(before, "1h") + wide(spoil(clean, {200}), "1h")); was = list(got["v"]); right(got, {"1d": D})
check("without the narrower bars a wide one stays as it came", got["v"] == was)
got = series("1h", wide(before + clean, "1h")); asked = right(got, {"1d": D})
check("nothing wrong: the narrower bars are not asked for", asked == ["1d"], str(asked))
early = series("1m", before + clean[:90], vol=vol(clean[:90])); now_ = THU + 34200 + 120 * 60
got = series("1h", wide(before, "1h") + wide(spoil(clean[:120], {70}), "1h"), vol=vol(clean[:120]), asof=UTC(now_), fetched=UTC(now_)); right(got, {"1m": early})
check("an older copy of the minutes: what was traded since goes to the bars since", abs(sum(got["v"][7:]) - vol(clean[:120])) < 5 and near(got["v"][7:], [b[5] for b in wide(clean[:120], "1h")], .05), str(got["v"][7:]))

# ── the day's open, high, low ──
rows = [(THU + 34200, 101.0, 101.0, 100.5, 101.0, 5000), (THU + 34260, 101.0, 109.0, 95.0, 100.0, 900)]
got = series("1m", rows); right(got, {"1d": daily((THU, 100.0, 101.5, 99.5, 100.0, 9000))})
check("the first bar opens at the official open", (got["o"][0], got["h"][0], got["l"][0], got["c"][0]) == (100.0, 101.0, 100.0, 101.0))
check("no bar goes beyond the official high and low", (got["h"][1], got["l"][1]) == (101.5, 99.5))
got = series("1m", rows); right(got, {"1d": daily((THU, 100.0, 100.7, 99.9, 100.0, 1), fetched=UTC(THU + 43200))})
check("of a day still going on when the daily bar was read, only the open counts", got["o"][0] == 100.0 and got["h"][1] == 109.0 and got["v"] == [5000, 900])
got = series("1m", rows); right(got, {"1d": daily((THU, 50.0, 50.5, 49.5, 50.0, 4500))})
check("an official day in another unit (a split) is not used", got["o"][0] == 101.0 and got["h"][1] == 109.0)

# ── a day that ends at 13:00 ──
S = SHORT; off = daily((S, 10.0, 10.6, 9.9, 10.3, 400))
got = series("5m", [(S + 46200, 10.2, 10.3, 10.1, 10.2, 5), (S + 46500, 10.2, 10.4, 10.2, 10.3, 7), (S + 46800, 10.5, 10.9, 9.0, 9.1, 60), (S + 47100, 9.1, 9.2, 9.0, 9.1, 3)]); right(got, {})
check("short day: the 13:00 bar gives its opening price as the close, and its volume, to the last one",
      got["t"] == [S + 46200, S + 46500] and got["c"][-1] == 10.5 and got["h"][-1] == 10.5 and got["l"][-1] == 10.2 and got["v"] == [5, 67], str(got))
got = series("5m", [(S + 45900, 10.2, 10.3, 10.1, 10.2, 5), (S + 46800, 10.5, 10.9, 9.0, 9.1, 0)]); right(got, {})
check("... or is the last one where that is missing, without the after-hours trades", got["t"] == [S + 45900, S + 46500] and [got[k][1] for k in "ohlc"] == [10.5] * 4 and got["c"][0] == 10.2)
hours = [(S + 41400, 10.2, 10.3, 10.1, 10.2, 100), (S + 46800, 10.2, 10.9, 9.0, 9.1, 0)]
got = series("1h", hours); right(got, {"1d": off, "5m": series("5m", [(S - 86400 + 34200, 10, 10, 10, 10, 1), (S + 41400, 10, 10, 10, 10, 90), (S + 45000, 10, 10, 10, 10, 30), (S + 46500, 10, 10, 10, 10, 45)])})
check("... of the hours it is the 12:30 one: to the official close, within the day's high and low, with its volume",
      got["t"][1] == S + 45000 and (got["o"][1], got["h"][1], got["l"][1], got["c"][1]) == (10.2, 10.6, 9.9, 10.3) and got["v"] == [100, 75], str(got))
got = series("5m", [(S + 46500, 7.0, 7.1, 7.0, 7.0, 5), (S + 46800, 7.05, 7.05, 6.9, 6.9, 9)], "INDEX", "^GSPC"); right(got, {})
check("... an index is settled in it: its close is the day's", got["c"] == [6.9] and got["l"] == [6.9] and got["v"] == [14])
keep = [(S + 46500, 10, 10, 10, 10, 5), (S + 46800, 11, 12, 9, 10, 6)]
for typ, sym, tz in (("FUTURE", "ES=F", "America/New_York"), ("INDEX", "DX-Y.NYB", "America/New_York"), ("EQUITY", "SHOP.TO", "America/Toronto"), ("INDEX", "^FCHI", "Europe/Paris")):
    got = series("5m", keep, typ, sym, tz); right(got, {}); check(f"... {sym} trades on", got["t"] == [r[0] for r in keep])
got = series("5m", [(THU + 46500, 10, 10, 10, 10, 5), (THU + 46800, 11, 12, 9, 10, 6)]); right(got, {}); check("any other day goes on after 13:00", len(got["t"]) == 2)

# ── in the server and in the build ──
real = server._fetch_yahoo, server.CACHE, dict(server._mem)
import shutil, tempfile
server.CACHE = tempfile.mkdtemp(); server._mem.clear(); seen = []
def provider(symbol, tf, rng=None):
    seen.append(tf)
    if tf == "1d": return copy.deepcopy(D)
    if (symbol, tf) in down: raise RuntimeError("down")
    return series(tf, before + spoil(clean, {200}) if tf == "1m" else wide(before, tf) + wide(spoil(clean, {200}), tf), symbol=symbol, vol=full, asof=UTC(THU + 57600))
down = set()
try:
    server._fetch_yahoo = provider
    b = server.get_bars("T", "1h"); n = len(wide(before, "1h"))
    check("server: an hourly chart comes right, asking for each other series once and waiting for none for ever", near(b["v"][n:], [x[5] for x in wide(clean, "1h")], .02) and sorted(seen) == ["1d", "1h", "1m"], str(seen))
    server._mem.clear(); seen.clear(); shutil.rmtree(server.CACHE); b = server.get_bars("T", "5m", thrifty=True)
    check("server: a scan makes one request a symbol", seen == ["5m"], str(seen))
    server._mem.clear(); seen.clear(); shutil.rmtree(server.CACHE); h = server.Handler.__new__(server.Handler)
    h._answer("/api/batch", lambda k, d="": {"symbols": "T,U", "tf": "5m"}.get(k, d)); check("server: ... as the page asks for one", seen == ["5m", "5m"], str(seen))
    server._mem.clear(); shutil.rmtree(server.CACHE); server.get_bars("T", "1m"); at, m1 = server._mem[("T", "1m")]; server._mem[("T", "1m")] = (at - 40, m1)
    real_ttl, server._ttl = server._ttl, lambda *a: 12.0
    try: seen.clear(); server.get_bars("T", "1h")
    finally: server._ttl = real_ttl
    check("server: minutes read 40 s ago will do", seen == ["1h"], str(seen))
    server._mem.clear(); shutil.rmtree(server.CACHE); down.add(("T", "1m")); b = server.get_bars("T", "1h")
    check("server: the minutes cannot be had: the hours as they came, and no error", len(b["t"]) == 2 * n and "stale" not in b)
    broke, server.put_right = server.put_right, lambda *a: 1 / 0
    server._mem.clear(); shutil.rmtree(server.CACHE); down.clear(); err, sys.stderr = sys.stderr, open(os.devnull, "w")
    try: b = server.get_bars("T", "1m")
    finally: sys.stderr.close(); sys.stderr = err; server.put_right = broke
    check("server: a failure of the repair is not a failure of the chart", len(b["t"]) == 780)

    out = tempfile.mkdtemp(); build = snap.Build(out, None, 10, None); prev = {"1d": D}
    build.previous_series = lambda tf, symbol: prev[tf] if tf in prev else (_ for _ in ()).throw(snap.Unreachable("no"))
    seen.clear(); b = build.yahoo("T", "1m")
    check("build: put right by what was published last, without a request more", seen == ["1m"] and b["v"][390 + 200] < 5000 and build.notes == [], str(build.notes))
    b = build.yahoo("T", "1h"); check("build: what cannot be read is done without", len(b["t"]) == 2 * n and build.notes == [])
    shutil.rmtree(out)
finally:
    shutil.rmtree(server.CACHE, ignore_errors=True)
    server._fetch_yahoo, server.CACHE = real[0], real[1]; server._mem.clear(); server._mem.update(real[2])
raw = server.parse_chart({"chart": {"result": [{"meta": {"regularMarketVolume": 77}, "timestamp": [1794580200], "indicators": {"quote": [{"open": [1], "high": [1], "low": [1], "close": [1], "volume": [5]}]}}]}}, "T", "5m")
check("the day's volume so far is kept with the bars", raw["meta"]["vol"] == 77)
print("all passed" if not fails else f"{fails} FAILED"); sys.exit(1 if fails else 0)
