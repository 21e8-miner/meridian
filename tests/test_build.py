"""Run: python3 tests/test_build.py — the shared-site build (tools/snapshot.py): when a world-index
member is due by its own market's close. Pure functions on made-up stamps, no network."""
from __future__ import annotations

import os, sys
from datetime import datetime
from zoneinfo import ZoneInfo
sys.path.insert(0, os.path.join(os.path.dirname(__file__), ".."))
sys.path.insert(0, os.path.join(os.path.dirname(__file__), "..", "tools"))
sys.argv = ["server.py"]
import snapshot as snap

fails = 0
def check(name, cond, extra=""):
    global fails
    if not cond: fails += 1
    print(("ok   " if cond else "FAIL ") + name, extra)

def at(zone, y, mo, d, h, mi=0):
    return datetime(y, mo, d, h, mi, tzinfo=ZoneInfo(zone)).timestamp()
def ets(y, mo, d, h, mi=0):
    return at("America/New_York", y, mo, d, h, mi)
def shut(stamp, now, market=None, tf="1d"):
    """The score with New York shut, the last US close by the calendar."""
    return snap.due_score(stamp, tf, now, False, snap.last_close(now), snap.BROAD_TARGET, market)

# When each market's session is final, written out here on its own: the official close with its
# closing auction, plus the half hour the build lets bars settle. Local time.
FINAL = {
    "Nikkei 225": ("Asia/Tokyo", 16, 0), "Hang Seng": ("Asia/Hong_Kong", 16, 40), "S&P/ASX 200": ("Australia/Sydney", 16, 45),
    "NIFTY 50": ("Asia/Kolkata", 16, 0), "FTSE 100": ("Europe/London", 17, 5), "DAX 40": ("Europe/Berlin", 18, 5),
    "CAC 40": ("Europe/Paris", 18, 5), "AEX": ("Europe/Amsterdam", 18, 5), "IBEX 35": ("Europe/Madrid", 18, 5),
    "FTSE MIB": ("Europe/Rome", 18, 5), "SMI": ("Europe/Zurich", 18, 0), "OMX Stockholm 30": ("Europe/Stockholm", 18, 0),
    "S&P/TSX 60": ("America/Toronto", 16, 30),
}
intl = snap.UNIVERSE.get("intl") or {}
check("every world index in the universe has a close of its own, in a time zone that exists (an unknown one would silently run on New York's clock)",
      set(snap.MARKET_CLOSE) == set(intl) == set(FINAL) and all(ZoneInfo(z).key == z and 9 * 60 < m < 19 * 60 for z, m in snap.MARKET_CLOSE.values()), str(set(intl) ^ set(snap.MARKET_CLOSE)))
check("the members the build plans by are these indexes' members", snap.MKT_OF and set(snap.MKT_OF.values()) <= set(snap.MARKET_CLOSE) and snap.MKT_OF.get("7203.T") == "Nikkei 225")

# ── the hours around each market's close, on a US holiday (Thanksgiving, Thu 2026-11-26) ──
wed = ets(2026, 11, 25, 16, 45)  # every copy was last read after Wednesday's US close
bad = []
for mkt, (zone, h, mi) in FINAL.items():
    f = at(zone, 2026, 11, 26, h, mi)
    before, after = shut(wed, f - 60, mkt), shut(wed, f + 60, mkt)
    again = shut(f + 60, f + 4 * 3600, mkt)            # read after it: done until the next session
    early = shut(f - 600, f + 60, mkt)                 # read ten minutes too soon: once more
    if not (before == 0 and after >= 1 and again == 0 and early >= 1):
        bad.append(f"{mkt}: before {before:.2f} after {after:.2f} again {again:.2f} early {early:.2f}")
check("US holiday: a member is due once its own market's close has settled, not a minute before, and not again once read after it", not bad, "; ".join(bad))
check("US holiday: every timeframe of a member follows its market, and a US symbol is left alone as before",
      all(shut(wed, at("Asia/Tokyo", 2026, 11, 26, 16, 1), "Nikkei 225", tf) >= 1 for tf in snap.BROAD_KEEP) and shut(wed, at("Asia/Tokyo", 2026, 11, 26, 16, 1)) == 0 and shut(wed, ets(2026, 11, 26, 15, 0)) == 0)
check("a market the table does not know, or no market at all, is New York's rule and nothing else",
      shut(wed, ets(2026, 11, 26, 12, 0), "No Such Index") == 0 and shut(wed, ets(2026, 11, 26, 12, 0), "") == 0 and snap.own_close_missed(wed, None, ets(2026, 11, 26, 12, 0)) is False)
check("while New York trades the rule changes nothing: a member is refreshed by age like every other symbol",
      snap.due_score(ets(2026, 11, 25, 9, 0), "1d", ets(2026, 11, 25, 10, 0), True, None, snap.BROAD_TARGET, "Nikkei 225") == snap.due_score(ets(2026, 11, 25, 9, 0), "1d", ets(2026, 11, 25, 10, 0), True, None, snap.BROAD_TARGET))
check("never fetched, and the provider had nothing: as before, whatever the market",
      snap.due_score(None, "1d", wed, False, None, None, "Nikkei 225") == float("inf") and snap.due_score(-(wed - 3600), "1d", wed, False, None, None, "Nikkei 225") == -1)

# ── a whole week of builds, one every 30 minutes: Mon 2026-11-23 to Tue 2026-12-01 ──
# Thanksgiving (US shut, the world trades), a 13:00 close on Friday, a weekend. Each symbol is
# refreshed whenever it is due, as a build with budget to spare would.
start, end, step = ets(2026, 11, 23, 0, 7), ets(2026, 12, 1, 0, 0), 1800
syms = {m: m for m in FINAL}
syms["US"] = None
stamp = {s: ets(2026, 11, 20, 16, 45) for s in syms}   # all read after the Friday before
plain = dict(stamp)                                    # the same builds without the markets' rule
fetched = {s: [] for s in syms}                        # (time, was New York trading)
now = start
while now < end:
    trading, closed = snap.stock_session(now), snap.last_close(now)
    for s, mkt in syms.items():
        if snap.due_score(stamp[s], "1d", now, trading, closed, snap.BROAD_TARGET, mkt) >= 1:
            stamp[s] = now; fetched[s].append((now, trading))
        if snap.due_score(plain[s], "1d", now, trading, closed, snap.BROAD_TARGET) >= 1:
            plain[s] = now
    now += step
us_hours = [(t, tr) for t, tr in fetched["US"]]
check("week: a US symbol is refreshed only in US sessions and once after each close, never on the holiday or at the weekend",
      all(tr or 0 <= t - snap.last_close(t) < snap.SETTLE + step for t, tr in us_hours) and not any(ets(2026, 11, 26, 0) <= t < ets(2026, 11, 27, 9, 30) for t, _ in us_hours) and not any(ets(2026, 11, 27, 14, 0) <= t < ets(2026, 11, 30, 9, 30) for t, _ in us_hours), str(len(us_hours)))
late, extra, weekend, counts = [], [], [], {}
days = [(2026, 11, d) for d in (23, 24, 25, 26, 27, 30)]
for mkt, (zone, h, mi) in FINAL.items():
    for y, mo, d in days:
        f = at(zone, y, mo, d, h, mi)
        got = [t for t, _ in fetched[mkt] if t >= f]
        # read within one build of the close settling when New York is shut then; within its 90-minute turn when it trades
        allow = step if not snap.stock_session(f) else snap.BROAD_TARGET["1d"] + step
        if not got or got[0] - f > allow:
            late.append(f"{mkt} {mo}-{d}: {(got[0] - f) / 60 if got else -1:.0f} min")
    off = [t for t, tr in fetched[mkt] if not tr]      # refreshes made with New York shut
    # at most one a session for the market's own close, plus New York's own five post-close rounds
    if len(off) > len(days) + 5:
        extra.append(f"{mkt}: {len(off)}")
    counts[mkt] = len(off)
    if any(ets(2026, 11, 28, 0) <= t < ets(2026, 11, 30, 0, 0) for t, _ in fetched[mkt]):
        weekend.append(mkt)
check("week: every market's every weekday close is read soon after it settles, Thanksgiving and the morning before New York opens included", not late, "; ".join(late[:6]))
check("week: once per close, not every build while New York is shut", not extra, "; ".join(extra) or str(sorted(counts.values())))
check("week: nothing is refreshed on Saturday or Sunday", not weekend, ", ".join(weekend))
tokyo_thu = at("Asia/Tokyo", 2026, 11, 26, 16, 0)
check("week: Tokyo's Thanksgiving session is read that night in New York, where it used to wait for Friday's open",
      any(tokyo_thu <= t < tokyo_thu + step for t, _ in fetched["Nikkei 225"]) and stamp["US"] == plain["US"] and plain["Nikkei 225"] == plain["US"])

# ── the plan passes each symbol's market through, inside the same budget ──
night = at("Asia/Tokyo", 2026, 11, 26, 16, 30)
keys = [(s, "1d") for s in ("7203.T", "9984.T", "AAA")]
state = {"7203.T|1d": wed, "9984.T|1d": wed - 60, "AAA|1d": wed}
due, carry = snap.plan_refresh(state, keys, night, 99, False, snap.last_close(night), snap.BROAD_TARGET, {"7203.T": "Nikkei 225", "9984.T": "Nikkei 225"})
check("plan: with New York shut the members whose market has closed are refreshed, the US symbol is carried", due == [("9984.T", "1d"), ("7203.T", "1d")] and carry == [("AAA", "1d")], str(due))
due1, carry1 = snap.plan_refresh(state, keys, night, 1, False, snap.last_close(night), snap.BROAD_TARGET, {"7203.T": "Nikkei 225", "9984.T": "Nikkei 225"})
check("plan: the budget still bounds it, the oldest copy first; without markets nothing changes", due1 == [("9984.T", "1d")] and len(carry1) == 2 and snap.plan_refresh(state, keys, night, 99, False, snap.last_close(night), snap.BROAD_TARGET)[0] == [])

# ── a fault in the rule must not stop a build ──
real = snap.own_close_missed
def broken(*a):
    raise RuntimeError("boom")
snap.own_close_missed = broken
try:
    safe = snap.due_score(wed, "1d", night, False, snap.last_close(night), None, "Nikkei 225")
    still = snap.due_score(wed - 86400, "1d", night, False, snap.last_close(night), None, "Nikkei 225")
except Exception as e:
    safe = still = repr(e)
snap.own_close_missed = real
check("a fault inside the markets' rule leaves New York's rule standing: no exception reaches the build", safe == 0 and isinstance(still, float) and still >= 1, f"{safe} {still}")

# ── a 13:00 close: when the build takes the day's bars as final (web/js/screen.js finalAfter agrees: tests/screen.mjs) ──
fri = ets(2026, 11, 27, 13, 0)
check("short day: the session ends 13:00, its bars are final 13:30, and a copy read 13:45 is not read again that day or at the weekend",
      snap.last_close(ets(2026, 11, 27, 17, 0)) == fri and not snap.stock_session(fri + snap.SETTLE) and snap.stock_session(fri + snap.SETTLE - 60)
      and all(snap.due_score(ets(2026, 11, 27, 13, 45), "1d", t, snap.stock_session(t), snap.last_close(t)) == 0 for t in (ets(2026, 11, 27, 16, 45), ets(2026, 11, 28, 12, 0), ets(2026, 11, 30, 9, 0))))

# ── one build object, with a stand-in for the provider ──
import tempfile
real_fetch, real_look, server = snap.server._fetch_yahoo, dict(snap.server._lookups), snap.server
W = lambda d, h, m=0: int(datetime(2026, 12, d, h, m, tzinfo=ZoneInfo("UTC")).timestamp())  # exchange wall-clock time
def ext_doc(symbol, stamps):
    return {"symbol": symbol, "tf": "x1m", "t": list(stamps), **{k: [100.0 + i for i in range(len(stamps))] for k in "ohlc"}, "v": [1] * len(stamps), "meta": {"type": "ETF", "tz": "America/New_York"}, "fetched": 7}
with tempfile.TemporaryDirectory() as tmp:
    try:
        b = snap.Build(tmp, None, 9)
        os.makedirs(os.path.join(tmp, "data", "x1m"), exist_ok=True)
        # a refusal met while looking up a future's contract does not reach the caller, but the build must slow down for it all the same
        def refused(symbol, tf, rng=None):
            if symbol == "NG=F": server._lookups["refused"] += 1
            return ext_doc(symbol, [W(28, 9, 30)])
        server._fetch_yahoo = refused
        server._lookups["refused"] = b.refused = 5
        b.yahoo("SPY", "1d"); a0 = b.throttled; b.yahoo("NG=F", "1d"); a1 = b.throttled; b.yahoo("SPY", "1d")
        check("build: the provider refusing a contract counts as one refusal of the build, once", (a0, a1, b.throttled) == (0, 1, 1), str((a0, a1, b.throttled)))
        # the extended prints a build keeps
        regular = [W(24, 9, 30 + k) for k in range(20)] + [W(28, 9, 30 + k) for k in range(8)]
        stamps = [W(24, 16, 5), W(28, 8, 40), W(28, 8, 59), W(28, 9, 0), W(28, 9, 29), W(28, 9, 30), W(28, 9, 37), W(28, 9, 38), W(28, 16, 1)]
        kept, b.put = {}, lambda tf, symbol, d, raw=None: kept.__setitem__(symbol, [t for t in d["t"]])
        server._fetch_yahoo = lambda symbol, tf, rng=None: ext_doc(symbol, stamps)
        for s in ("SPY", "IWM", "DIA"): b.ext_prints(s, regular)
        check("build: prints since the last regular bar are kept", kept["SPY"] == [W(28, 9, 38), W(28, 16, 1)], str(kept["SPY"]))
        check("build: ... and for the funds the Russell and Dow futures move with, the half hour before the newest session too", kept["IWM"] == kept["DIA"] == [W(28, 9, 0), W(28, 9, 29), W(28, 9, 38), W(28, 16, 1)], str(kept["IWM"]))
        check("build: ... which are the funds server.py names", {v[3:] for v in server.LIVE_PROXY.values() if v.startswith("yh:")} == {"IWM", "DIA"})
    finally:
        server._fetch_yahoo = real_fetch; server._lookups.clear(); server._lookups.update(real_look)
print("all passed" if not fails else f"{fails} FAILED"); sys.exit(1 if fails else 0)
