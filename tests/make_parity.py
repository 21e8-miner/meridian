"""python3 tests/make_parity.py — writes tests/parity.json: inputs and server.py's outputs for the
live-fill functions. tests/parity.mjs runs the browser port (web/js/static.js) on the same inputs.
Re-run this whenever that logic changes in server.py."""
import json, os, random, sys
from datetime import datetime, timezone
sys.path.insert(0, os.path.join(os.path.dirname(__file__), ".."))
CHECK = "--check" in sys.argv
sys.argv = ["server.py"]
import server

rnd = random.Random(11)
cases = []
def add(fn, args, out): cases.append({"fn": fn, "args": args, "out": out})
ET = server.ET
def ts(*a): return int(datetime(*a, tzinfo=ET).timestamp())            # a wall-clock time in New York -> UTC seconds
def wall(utc): return utc + int(datetime.fromtimestamp(utc, ET).utcoffset().total_seconds())

# 1. sessions: every 37 minutes across a winter week and a summer week
for start in (ts(2026, 11, 13, 0, 0), ts(2026, 7, 9, 0, 0)):
    for k in range(0, 8 * 24 * 60, 37):
        u = start + k * 60
        # the last ones trade elsewhere: each market's own clock decides, with its own daylight saving
        for sym in ("NQ=F", "BTC=F", "EURUSD=X", "SPY", "BTC-USD", "XYZ:XYZ100", "7203.T", "0005.HK", "HSBA.L", "SAP.DE", "BHP.AX", "RELIANCE.NS", "RY.TO", "ADDT-B.ST", "^N225", "^KS11", "^FTSE", "DX-Y.NYB", "BRK-B"):
            for lag in (0, 20):
                add("sessionOpen", [sym, u, lag], server.session_open(sym, datetime.fromtimestamp(u, ET), lag=lag))

# 1b. the US calendar: every day of 2015-2035 (holiday name, 13:00 close, futures halts), and
# sessions every 31 minutes across holidays of each kind (a 13:00 close before a Friday Christmas,
# Thanksgiving week, Good Friday, a Monday holiday, New Year, a Friday Independence Day kept on July 3)
from datetime import date, timedelta
d = date(2015, 1, 1)
while d < date(2036, 1, 1):
    n = d.toordinal() - 719163
    if server.us_holiday(d) or server.us_early_close(d) or d.day in (1, 15):
        if n % 5 == 0 or d.month == 12:  # noon and 17:00, as New York wall time
            for h_ in (12, 17):
                u_ = datetime(d.year, d.month, d.day, h_, tzinfo=ET).timestamp()
                lc_ = datetime.fromtimestamp(server.us_last_close(u_), ET)
                add("usLastClose", [n * 86400 + h_ * 3600], (lc_.date().toordinal() - 719163) * 86400 + lc_.hour * 3600 + lc_.minute * 60)
        add("calendar", [n], [server.us_holiday(d), server.us_early_close(d), server.us_close_min(d), server.futures_halt("NQ=F", d), server.futures_halt("CL=F", d), server.day_close_sec(n * 86400), server.futures_halt("ZN=F", d), server.futures_halt("6E=F", d), server.futures_halt("mes=F", d),
                         server.day_close_sec(n * 86400, "SPY"), server.day_close_sec(n * 86400, "7203.T"), server.day_close_sec(n * 86400, "HSBA.L")])
    d += timedelta(days=1)
# (and a Good Friday without the jobs report, and the two Sundays the clocks change)
for (y, mo, dd, days) in ((2026, 12, 23, 4), (2026, 11, 25, 3), (2026, 4, 2, 2), (2026, 9, 6, 2), (2026, 12, 31, 2), (2026, 7, 2, 2), (2025, 1, 9, 1), (2027, 12, 23, 2), (2025, 4, 17, 2), (2026, 3, 7, 2), (2026, 10, 31, 2)):
    start = ts(y, mo, dd, 0, 0)
    for k in range(0, days * 24 * 60, 31):
        u = start + k * 60
        for sym in ("NQ=F", "CL=F", "SPY", "EURUSD=X", "ZN=F", "met=F"):
            for lag in (0, 20):
                add("sessionOpen", [sym, u, lag], server.session_open(sym, datetime.fromtimestamp(u, ET), lag=lag))
            if k % 4 == 0:
                add("marketDay", [sym, u], server.market_day(sym, datetime.fromtimestamp(u, ET)))

def series(t0, n, step, p0, tf, sym="NQ=F", typ="FUTURE", asof=None, zero_tail=0):
    T, O, H, L, C, V, p = [], [], [], [], [], [], p0
    for i in range(n):
        o = p; c = round(o * (1 + rnd.uniform(-0.0015, 0.0015)), 2); hi = round(max(o, c) * (1 + rnd.uniform(0, 0.0006)), 2); lo = round(min(o, c) * (1 - rnd.uniform(0, 0.0006)), 2)
        T.append(t0 + i * step); O.append(o); H.append(hi); L.append(lo); C.append(c); V.append(0 if i >= n - zero_tail else rnd.randint(5, 900)); p = c
    return {"symbol": sym, "tf": tf, "t": T, "o": O, "h": H, "l": L, "c": C, "v": V, "meta": {"tz": "America/New_York", "type": typ, "asof": asof}}
def proxy(u0, n, p0):
    rows, p = [], p0
    for i in range(n):
        o = p; c = round(o * (1 + rnd.uniform(-0.001, 0.001)), 1); rows.append([u0 + 60 * i, o, round(max(o, c) + rnd.uniform(0, 3), 1), round(min(o, c) - rnd.uniform(0, 3), 1), c]); p = c
    return rows

# 2. futures: the delayed stretch projected, on each timeframe, winter and summer (DST), with and without a shared anchor
for (y, mo, d) in ((2026, 11, 17), (2026, 7, 14)):
    u10 = ts(y, mo, d, 10, 0); w10 = wall(u10); now = u10 + 14 * 60 + 20
    px = proxy(u10 - 40 * 60, 56, 20100.0)
    m1 = series(w10 - 30 * 60, 33, 60, 20000.0, "1m", asof=u10 + 150)
    anc = server.anchor_from_1m(m1)
    add("anchorFrom1m", [m1], list(anc))
    for tf, step, n in (("1m", 60, 33), ("5m", 300, 7), ("15m", 900, 3), ("1h", 3600, 2)):
        b = series(w10 - (n - 1) * step, n, step, 20000.0, tf, asof=u10 + 150) if tf != "1m" else m1
        add("liveAnchor", [b, tf], list(server.live_anchor(b, tf)))
        for a in (None, list(anc)):
            add("spliceLive", [b, px, "NQ=F", tf, "xyz:XYZ100", now, a], server.splice_live(b, [tuple(r) for r in px], "NQ=F", tf, "xyz:XYZ100", now, tuple(a) if a else None))
    day = (w10 // 86400) * 86400
    dd = series(day - 4 * 86400, 5, 86400, 19800.0, "1d", asof=u10 + 150)
    add("liveAnchor", [dd, "1d"], list(server.live_anchor(dd, "1d")))
    add("spliceLive", [dd, px, "NQ=F", "1d", "xyz:XYZ100", now, list(anc)], server.splice_live(dd, [tuple(r) for r in px], "NQ=F", "1d", "xyz:XYZ100", now, anc))
    # restated zero-volume rows at the end, and the daily 17:00-18:00 break
    st = series(w10 - 6 * 300, 9, 300, 20000.0, "5m", asof=u10 + 900, zero_tail=2)
    add("spliceLive", [st, px, "NQ=F", "5m", "xyz:XYZ100", now, None], server.splice_live(st, [tuple(r) for r in px], "NQ=F", "5m", "xyz:XYZ100", now))
    flat = {**st, **{k_: st[k_][:-2] + [st["c"][-3]] * 2 for k_ in "ohlc"}}  # (st's last two rows have prices of their own: they traded)
    add("spliceLive", [flat, px, "NQ=F", "5m", "xyz:XYZ100", now, None], server.splice_live(flat, [tuple(r) for r in px], "NQ=F", "5m", "xyz:XYZ100", now)); add("liveAnchor", [flat, "5m"], list(server.live_anchor(flat, "5m"))); add("liveAnchor", [st, "5m"], list(server.live_anchor(st, "5m")))
    u1655 = ts(y, mo, d, 16, 55); br = series(wall(u1655) - 300, 2, 300, 20000.0, "5m", asof=u1655 + 290); pb = proxy(u1655 - 600, 95, 20100.0)
    add("spliceLive", [br, pb, "NQ=F", "5m", "xyz:XYZ100", u1655 + 80 * 60, [wall(u1655) + 240, 20010.0]], server.splice_live(br, [tuple(r) for r in pb], "NQ=F", "5m", "xyz:XYZ100", u1655 + 80 * 60, (wall(u1655) + 240, 20010.0)))
    add("spliceLive", [b, [[u10 + 7200, 1, 1, 1, 1]], "NQ=F", "1h", "xyz:XYZ100", now, None], server.splice_live(b, [(u10 + 7200, 1, 1, 1, 1)], "NQ=F", "1h", "xyz:XYZ100", now))

    # 2b. a coin future: trades after 17:00, on Friday evening and on Sunday, each in its trade date's bar
    fri = day + (4 - datetime.fromtimestamp(u10, ET).weekday()) * 86400
    for w0, days in ((day + 17 * 3600 + 1200, (day - 86400, day)), (fri + 17 * 3600 + 3000, (fri - 86400, fri)), (fri + 20 * 3600, (fri, fri + 3 * 86400)), (fri + 2 * 86400 + 14 * 3600, (fri, fri + 3 * 86400)),
                     (fri + 2 * 86400 + 17 * 3600 + 3000, (fri, fri + 3 * 86400)), (fri + 3 * 86400 + 9 * 3600, (fri, fri + 3 * 86400))):
        u0 = w0 - (wall(u10) - u10); bc = {**series(0, 2, 60, 90000.0, "1d", sym="BTC=F", asof=u0), "t": list(days)}; pc = proxy(u0 - 900, 40, 90100.0)
        nb = {**bc, "meta": {**bc["meta"], "asof": None}}
        add("liveAnchor", [bc, "1d"], list(server.live_anchor(bc, "1d"))); add("liveAnchor", [nb, "1d"], list(server.live_anchor(nb, "1d")))
        for x in (bc, nb):
            for at_ in (w0 - 60, days[1] - 30 * 3600, days[1] - 60 * 3600):
                add("freshAnchor", [[at_, 90050.0], {k: x[k] for k in ("symbol", "t", "meta")}, 1, w0, "1d"], (lambda r: list(r) if r else None)(server.fresh_anchor((at_, 90050.0), x, 1, w0, "1d")))
        add("spliceLive", [bc, pc, "BTC=F", "1d", "BTC", u0 + 1200, None], server.splice_live(bc, [tuple(r) for r in pc], "BTC=F", "1d", "BTC", u0 + 1200))

    # 3. stocks outside regular hours
    u16 = ts(y, mo, d, 16, 0); c16 = wall(u16); nowx = u16 + 47 * 60 + 15
    pxs = proxy(u16 - 10 * 60, 70, 163.0)
    ext = [[c16 + 60 * k, 162.0 + k * 0.01, 162.2 + k * 0.01, 161.9 + k * 0.01, 162.05 + k * 0.01, 0] for k in (0, 1, 2, 9, 10, 31, 44)]
    wpx = [[wall(r[0]), *r[1:]] for r in pxs]
    quiet = lambda *ks: [r for r in wpx if r[0] not in [c16 + 60 * k for k in ks]]  # the proxy did not trade in these minutes
    for e, p in ((ext, wpx), ([], wpx), (ext, []), (ext[:2], wpx), (ext, quiet(31, 43, 44)), (ext, quiet(9, 28, 29, 30, 31))):
        mins, last = server.stock_minutes(c16, 162.5, [tuple(r) for r in e], [tuple(r) for r in p], wall(nowx))
        add("stockMinutes", [c16, 162.5, e, p, wall(nowx)], [[list(m) for m in mins], last])
    extd = {k: [r[i] for r in ext] for i, k in enumerate("tohlcv")}
    for tf, step, n in (("1m", 60, 12), ("5m", 300, 5), ("30m", 1800, 3), ("1h", 3600, 3)):
        rth = series(c16 - n * step, n, step, 162.0, tf, sym="NVDA", typ="EQUITY")
        add("spliceExt", [rth, extd, pxs, tf, "xyz:NVDA", nowx], server.splice_ext(rth, extd, [tuple(r) for r in pxs], tf, "xyz:NVDA", nowx))
        add("spliceExt", [rth, extd, [], tf, None, nowx], server.splice_ext(rth, extd, [], tf, None, nowx))
        # the newest minute is a real print: the scale it sets, unless the proxy had been quiet for three minutes by then
        up_to = {k: v[:-1] for k, v in extd.items()}  # (its last print: 16:31)
        for p in (pxs, [r for r in pxs if wall(r[0]) != c16 + 31 * 60], [r for r in pxs if wall(r[0]) < c16 + 27 * 60]):
            add("spliceExt", [rth, up_to, p, tf, "xyz:NVDA", u16 + 31 * 60 + 40], server.splice_ext(rth, up_to, [tuple(r) for r in p], tf, "xyz:NVDA", u16 + 31 * 60 + 40))
        add("spliceExt", [rth, {k: [] for k in "tohlcv"}, pxs, tf, "xyz:NVDA", nowx], server.splice_ext(rth, {k: [] for k in "tohlcv"}, [tuple(r) for r in pxs], tf, "xyz:NVDA", nowx))
        for f in (1.004, 0.5):  # the official close beside the last bar's, and a price in another unit
            rc = {**rth, "meta": {**rth["meta"], "last": round(rth["c"][-1] * f, 4)}}
            add("spliceExt", [rc, {k: [] for k in "tohlcv"}, pxs, tf, "xyz:NVDA", nowx], server.splice_ext(rc, {k: [] for k in "tohlcv"}, [tuple(r) for r in pxs], tf, "xyz:NVDA", nowx))
    rd = series(day - 3 * 86400, 4, 86400, 160.0, "1d", sym="NVDA", typ="EQUITY"); rd["a"] = [x * 0.99 for x in rd["c"]]
    add("spliceExt", [rd, extd, pxs, "1d", "xyz:NVDA", nowx], server.splice_ext(rd, extd, [tuple(r) for r in pxs], "1d", "xyz:NVDA", nowx))
    k = len(rth["t"]) - 1
    mins, _ = server.stock_minutes(rth["t"][k] + 3600, rth["c"][k], [tuple(r) for r in ext], [tuple(r) for r in wpx], wall(nowx))
    cols, partial, added, runs = server._merge_minutes(rth, k, mins, "1h")
    add("mergeMinutes", [rth, k, [list(m) for m in mins], "1h"], {"cols": dict(zip("tohlcv", cols)), "partial": partial, "added": added, "runs": runs})

# 3b. the end of the regular session's last bar: hourly stock bars sit on the 09:30 grid, so the last
# one (15:30, or 12:30 before a 13:00 close) holds half an hour and the first later bar starts at the close
for (y, mo, d, hh) in ((2026, 11, 17, 16), (2026, 7, 14, 16), (2026, 12, 24, 13), (2026, 11, 27, 13)):
    mid = (wall(ts(y, mo, d, 12, 0)) // 86400) * 86400
    for sym in ("NVDA", "HSBA.L"):
        for tf in ("5m", "30m", "1h", "1d"):
            for t in ((mid,) if tf == "1d" else (mid + hh * 3600 - server.INTERVAL_SEC[tf], mid + hh * 3600 - 1800, mid + hh * 3600, mid + 16 * 3600, mid + 12 * 3600)):
                add("sessionEnd", [sym, t, tf], server.session_end(sym, t, tf))
    cl = mid + hh * 3600; ucl = ts(y, mo, d, hh, 0); nowh = ucl + 33 * 60 + 15
    rth = series(cl - 1800 - 2 * 3600, 3, 3600, 100.0, "1h", sym="NVDA", typ="EQUITY")
    pr = [[cl + 60 * k, 104.0 + k, 112.1 if k == 5 else 105.0 + k, 103.5, 104.5 + k, 1000 + k] for k in (0, 5, 20, 31)]
    exh = {k: [r[i] for r in pr] for i, k in enumerate("tohlcv")}
    pxh = proxy(ucl - 4 * 60, 39, 163.0)
    for e, p, c in ((exh, pxh, "xyz:NVDA"), (exh, [], None), ({k: [] for k in "tohlcv"}, pxh, "xyz:NVDA"))[:1 if d == 27 else 3]:
        add("spliceExt", [rth, e, p, "1h", c, nowh], server.splice_ext(rth, e, [tuple(r) for r in p], "1h", c, nowh))
    mm = [[cl + 60 * k, 1.0, 2.0, 0.5, 1.5, 7, k % 2 == 0] for k in (0, 29, 30, 61, 3 * 60 + 1)]
    cols, partial, added, runs = server._merge_minutes(rth, 2, [tuple(m) for m in mm], "1h", cl)
    add("mergeMinutes", [rth, 2, mm, "1h", cl], {"cols": dict(zip("tohlcv", cols)), "partial": partial, "added": added, "runs": runs})

# 3c. a 1-minute anchor older than the chart's own newest print is not used (a stale copy of the
# 1m series): the fill starts from the chart's own last print and no real bar is widened
for (y, mo, d) in ((2026, 11, 17), (2026, 7, 14)):
    u10 = ts(y, mo, d, 10, 0); w10 = wall(u10); now = u10 + 14 * 60 + 20
    px = proxy(u10 - 40 * 60, 56, 20100.0)
    for tf, step, n in (("5m", 300, 3), ("1h", 3600, 2), ("1d", 86400, 2)):
        b = series((w10 // step) * step - (n - 1) * step, n, step, 20000.0, tf, asof=u10 + 150)
        k, own = server.live_anchor(b, tf)
        bt = {"symbol": b["symbol"], "t": b["t"], "meta": b["meta"]}
        for at_ in (w10 - 30 * 60, b["t"][k] - 60, b["t"][k], own - 121, own - 120, own + 60):
            add("freshAnchor", [[at_, 20010.0], bt, k, own, tf], (lambda r: list(r) if r else None)(server.fresh_anchor((at_, 20010.0), b, k, own, tf)))
        add("freshAnchor", [None, bt, k, own, tf], None)
        nb = dict(bt, v=b["v"], meta=dict(b["meta"], asof=None)); k2, own2 = server.live_anchor(nb, tf)   # no last-trade time: only the bar's own start to go by
        for at_ in (nb["t"][k2] - 60, nb["t"][k2] + 60):
            add("freshAnchor", [[at_, 20010.0], nb, k2, own2, tf], (lambda r: list(r) if r else None)(server.fresh_anchor((at_, 20010.0), nb, k2, own2, tf)))
        if tf == "5m" or (tf == "1h" and mo == 7):
            a = [w10 - 30 * 60, 20010.0]
            add("spliceLive", [b, px, "NQ=F", tf, "xyz:XYZ100", now, a], server.splice_live(b, [tuple(r) for r in px], "NQ=F", tf, "xyz:XYZ100", now, tuple(a)))

# 4. live-market candles
cand = [{"t": 1794785400000 + 60000 * i, "o": str(28095.0 + i), "h": str(28099.5 + i), "l": str(28086.25 + i), "c": str(28089.0 + i * 1.5), "v": str(2.9 + i), "n": 3} for i in range(6)]
for nowc in (1794785400 + 5 * 60 + 20, 1794785400 + 9 * 60):
    d = server.parse_hl(cand, "XYZ:XYZ100", "xyz:XYZ100", "1m", now=nowc); d.pop("fetched")
    add("parseHl", [cand, "XYZ:XYZ100", "xyz:XYZ100", "1m", nowc], d)
for s in ("XYZ:XYZ100", "xyz:nvda", "NQ=F", "XYZ:", "SPY"):
    add("hlCoin", [s], server.hl_coin(s))
for x in (28095.12345, 162.123456, 0.123456789, 1.00005, 99.99995, 100.0005, 3886.300048828125, 0.0625, 7583.0):
    add("round", [x], server._round(x))

# market summary rows (tools/snapshot.py: pack_row) against web/js/markets.js: packFromBars / decodePack
sys.path.insert(0, os.path.join(os.path.dirname(__file__), "..", "tools"))
import snapshot
def dec(row):
    t = [row["d0"] * 86400]
    for g in row["dd"]: t.append(t[-1] + g * 86400)
    return {"t": t, "c": row["c"], "dv": row["dv"]}
for n, every_day, kind in ((700, False, "EQUITY"), (700, True, "CRYPTOCURRENCY"), (300, False, "ETF"), (300, False, "FUTURE"), (300, False, "INDEX"), (40, False, "EQUITY"), (22, False, "EQUITY"), (21, False, "ETF"), (2, False, "EQUITY"), (1, False, "EQUITY"), (30, True, "CURRENCY"), (30, False, None)):
    day, T, C, V, p = 19000, [], [], [], 40 + rnd.random() * 400
    while len(T) < n:
        if every_day or day % 7 not in (2, 3):  # 1970-01-03 and -04 were a weekend
            if rnd.random() > 0.02:              # the odd holiday
                p *= 1 + rnd.gauss(0, 0.02); T.append(day * 86400); C.append(server._round(p)); V.append(int(rnd.random() * 9e7))
        day += 1
    bars = {"t": T, "c": C, "v": V, "meta": {"type": kind} if kind else {}}
    row = snapshot.pack_row(bars)
    add("pack", [bars, {k: row[k] for k in ("d0", "dd", "c", "dv")}], {"fromBars": dec(row), "decoded": dec(row)})
rolled = {"t": [86400 * x for x in (20810, 20811, 20815)], "c": [3.543, 3.444, 2.991], "v": [9, 9, 9], "meta": {"type": "FUTURE", "prev": {"t": 86400 * 20815, "c": 3.125}}}
row = snapshot.pack_row(rolled)
add("pack", [rolled, {k: row[k] for k in ("d0", "dd", "c", "dv", "pv")}], {k: {**dec(row), "prev": rolled["meta"]["prev"]} for k in ("fromBars", "decoded")})

# 2c. a fund's own minutes as a stand-in, across the end of daylight saving (2026-11-01) and with its gaps after hours
fm_ = series(wall(ts(2026, 10, 30, 15, 50)), 40, 60, 210.0, "1m", sym="IWM", typ="ETF"); f2_ = series(wall(ts(2026, 11, 2, 9, 30)), 30, 60, 211.0, "1m", sym="IWM", typ="ETF")
fund_ = {**fm_, **{k: [x for i, x in enumerate(fm_[k]) if i < 12 or i % 3] + f2_[k] for k in "tohlcv"}}
for start_ in (0, ts(2026, 10, 30, 16, 5), ts(2026, 11, 2, 9, 31), ts(2026, 11, 2, 9, 41), ts(2026, 11, 2, 12, 0)):
    add("fundMinutes", [fund_, start_], [list(r) for r in server.fund_minutes(fund_, start_)])
u_ = ts(2026, 11, 2, 9, 45); m1_ = series(wall(u_) - 1800, 32, 60, 2100.0, "1m", sym="RTY=F", asof=u_ + 100)
for tf, step, n in (("1m", 60, 32), ("5m", 300, 7), ("1h", 3600, 2)):
    b = m1_ if tf == "1m" else series(wall(u_) - (n - 1) * step, n, step, 2100.0, tf, sym="RTY=F", asof=u_ + 100)
    add("spliceLive", [b, [list(r) for r in server.fund_minutes(fund_, u_ - 300)], "RTY=F", tf, "yh:IWM", u_ + 860, None], server.splice_live(b, server.fund_minutes(fund_, u_ - 300), "RTY=F", tf, "yh:IWM", u_ + 860))

# the published file format (tools/snapshot.py: encode_series) against web/js/static.js: decodeSeries
for tf, step, n, div in (("1d", 86400, 900, True), ("1d", 86400, 300, False), ("1h", 3600, 400, False), ("5m", 300, 500, False), ("x1m", 60, 120, False)):
    t, c, a, p, f = [], [], [], 50 + rnd.random() * 300, 0.9
    cur = 1_700_000_000 // step * step
    for i in range(n):
        cur += step * (1 if rnd.random() > 0.2 else rnd.choice((2, 3, 64)))
        p *= 1 + rnd.gauss(0, 0.01)
        if div and i % 63 == 0: f *= 1.004
        t.append(cur); c.append(server._round(p)); a.append(server._round(p * min(1.0, f)))
    d = {"symbol": "P", "tf": tf, "t": t, "o": c, "h": c, "l": c, "c": c, "v": [int(rnd.random() * 1e6) for _ in t], "meta": {"type": "EQUITY"}}
    if div: d["a"] = a
    e = snapshot.encode_series(d)
    add("decode", [e], snapshot.decode_series(json.loads(json.dumps(e))))
add("decode", [{"symbol": "Q", "tf": "1d", "t": [1, 2], "c": [1, 2]}], {"symbol": "Q", "tf": "1d", "t": [1, 2], "c": [1, 2]})

text_ = json.dumps({"note": "generated by tests/make_parity.py from server.py; do not edit", "cases": cases}, separators=(",", ":"))
path_ = os.path.join(os.path.dirname(__file__), "parity.json")
if CHECK:  # what npm test runs: server.py must still give what the file says
    same_ = open(path_).read() == text_
    print("ok   parity.json is what server.py gives now" if same_ else "FAIL parity.json is not what server.py gives now: run python3 tests/make_parity.py")
    sys.exit(0 if same_ else 1)
open(path_, "w").write(text_)
from collections import Counter
print(len(cases), "cases:", dict(Counter(c["fn"] for c in cases)), "| live results with a fill:", sum(1 for c in cases if isinstance(c["out"], dict) and c["out"].get("live")))
