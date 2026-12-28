"""Run: python3 tests/test_server.py — parsing of provider chart documents (no network)."""
import os, sys, time
sys.path.insert(0, os.path.join(os.path.dirname(__file__), ".."))
sys.argv = ["server.py"]
import server

fails = 0
def check(name, cond, extra=""):
    global fails
    if not cond: fails += 1
    print(("ok   " if cond else "FAIL ") + name, extra)

def doc(ts, rows, tz="America/New_York", adj=None):
    q = {k: [r[i] for r in rows] for i, k in enumerate(["open", "high", "low", "close", "volume"])}
    ind = {"quote": [q]}
    if adj is not None: ind["adjclose"] = [{"adjclose": adj}]
    return {"chart": {"result": [{"meta": {"exchangeTimezoneName": tz, "longName": "Test"}, "timestamp": ts, "indicators": ind}], "error": None}}

# 2026-11-13 is in EST (UTC-5): 14:30Z = 09:30 local.
base = 1794580200
ts = [base + 300 * i for i in range(4)] + [base + 300 * 4]
rows = [[10, 11, 9, 10.5, 100], [10.5, 12, 10, 11, 200], [None, None, None, None, None], [11, 11.5, 10.8, 11.2, 300], [11.3, 11.3, 11.3, 11.3, 0]]
b = server.parse_chart(doc(ts, rows), "T", "5m")
check("null rows dropped, stub folded", len(b["t"]) == 3, str(len(b["t"])))
check("stub close carried into last bar", b["c"][-1] == 11.3 and b["h"][-1] == 11.5 and b["v"][-1] == 300)
check("wall-clock time", b["t"][0] % 86400 == 9 * 3600 + 30 * 60, str(b["t"][0] % 86400))
check("no adj on intraday", "a" not in b)
# a real last bar (has volume, on the grid) is kept
rows2 = rows[:4] + [[11.3, 11.6, 11.1, 11.4, 50]]
check("real last bar kept", len(server.parse_chart(doc(ts, rows2), "T", "5m")["t"]) == 4)
# 24h market: live price row off the grid folds into the forming bar
ts3 = [1794780000, 1794780900, 1794781296]
b3 = server.parse_chart(doc(ts3, [[5, 6, 4, 5.5, 10], [5.5, 5.8, 5.4, 5.6, 20], [5.9, 5.9, 5.9, 5.9, 0]], tz="UTC"), "X-USD", "15m")
check("off-grid live row folded", len(b3["t"]) == 2 and b3["c"][-1] == 5.9 and b3["h"][-1] == 5.9)
# a symbol that never reports volume (index, FX): a flat newest bar on the grid is a real bar
ts4 = [base + 300 * i for i in range(4)]
b4 = server.parse_chart(doc(ts4, [[20, 20.5, 19.9, 20.2, 0], [20.2, 20.6, 20.1, 20.3, 0], [20.3, 20.5, 20.2, 20.4, 0], [21, 21, 21, 21, 0]]), "^IDX", "5m")
check("zero-volume symbol keeps a flat newest bar", len(b4["t"]) == 4 and b4["c"][2] == 20.4 and b4["c"][3] == 21, str(b4["c"]))
# daily: local-midnight stamps, duplicate session row merged, adjusted close kept
d0 = 1794407400  # 2026-11-11 14:30Z
tsd = [d0, d0 + 86400, d0 + 86400 + 23400]
bd = server.parse_chart(doc(tsd, [[10, 11, 9, 10, 100], [10, 12, 10, 11, 150], [10, 12.5, 10, 11.5, 180]], adj=[9.5, 11, 11.5]), "T", "1d")
check("daily at local midnight", all(t % 86400 == 0 for t in bd["t"]) and len(bd["t"]) == 2, str(bd["t"]))
check("daily duplicate merged", bd["c"][-1] == 11.5 and bd["h"][-1] == 12.5 and bd["v"][-1] == 180)
check("adjusted close kept", bd.get("a") == [9.5, 11.5], str(bd.get("a")))
check("no adj column when identical", "a" not in server.parse_chart(doc(tsd[:2], [[10, 11, 9, 10, 100], [10, 12, 10, 11, 150]], adj=[10, 11]), "T", "1d"))
# first tick of a new session: an off-grid row two days after the last bar starts a new bar,
# it must not be folded into Friday's final bar
fri = 1794607200 - 300  # Fri 16:55 ET as UTC seconds
two = [[10, 11, 9, 10, 5], [10, 12, 10, 11, 7]]
b5 = server.parse_chart(doc([fri - 300, fri, fri + 299], two + [[11.5, 11.5, 11.5, 11.5, 0]]), "NQ=F", "5m")
check("session-end snapshot folds into the final bar", b5["c"] == [10, 11.5] and len(b5["t"]) == 2, str(b5["c"]))
# the provider pads closed hours with null rows, then stamps the first tick off the grid
gap = [fri + 300 * k for k in range(1, 4)]
b6 = server.parse_chart(doc([fri - 300, fri] + gap + [fri + 176431], two + [[None] * 5] * 3 + [[12, 12, 12, 12, 0]]), "NQ=F", "5m")
check("first tick of the next session starts its own bar, on the grid", b6["c"] == [10, 11, 12] and (b6["t"][2] - b6["t"][1]) % 300 == 0 and 176100 < b6["t"][2] - b6["t"][1] <= 176431, str(b6["t"]))
# with the session end known, a flat zero-volume bar before the close is a real (quiet) bar
def doc_end(ts, rows, end):
    d = doc(ts, rows); d["chart"]["result"][0]["meta"]["currentTradingPeriod"] = {"regular": {"start": ts[0], "end": end}}; return d
quiet = [[10, 11, 9, 10.5, 100], [10.5, 12, 10, 11, 200], [11, 11, 11, 11, 0]]
check("quiet bar before the close is kept", len(server.parse_chart(doc_end(ts[:3], quiet, ts[2] + 3000), "T", "5m")["t"]) == 3)
check("closing print at the session end is folded", len(server.parse_chart(doc_end(ts[:3], quiet, ts[2]), "T", "5m")["t"]) == 2)
check("1m timeframe parses", len(server.parse_chart(doc([base, base + 60, base + 120], rows[:2] + [rows[3]]), "T", "1m")["t"]) == 3)
check("last-trade time is passed through", server.parse_chart({"chart": {"result": [{"meta": {"regularMarketTime": 123}, "timestamp": ts[:2], "indicators": {"quote": [{"open": [1, 1], "high": [1, 1], "low": [1, 1], "close": [1, 1], "volume": [1, 1]}]}}]}}, "T", "5m")["meta"]["asof"] == 123)
# sessions: futures and currencies trade when stocks do not
from datetime import datetime
from zoneinfo import ZoneInfo
ET = ZoneInfo("America/New_York")
at = lambda *a: datetime(*a, tzinfo=ET)
sun_1810, sun_1700, sat, fri_1710, fri_1730, tue_0300, tue_1730, tue_1000, tue_1700 = at(2026, 11, 15, 18, 10), at(2026, 11, 15, 17, 0), at(2026, 11, 14, 12, 0), at(2026, 11, 13, 17, 10), at(2026, 11, 13, 17, 30), at(2026, 11, 17, 3, 0), at(2026, 11, 17, 17, 30), at(2026, 11, 17, 10, 0), at(2026, 11, 17, 17, 0)
so = server.session_open
check("futures: open Sunday evening and overnight", so("NQ=F", sun_1810) and so("ES=F", tue_0300) and so("NQ=F", tue_1000))
check("futures: shut Saturday, before the Sunday open, and in the daily break", not so("NQ=F", sat) and not so("NQ=F", sun_1700) and not so("NQ=F", tue_1730) and not so("NQ=F", fri_1730))
check("futures: delayed bars still collected just after the close", so("NQ=F", fri_1710) and so("NQ=F", tue_1700))
check("currencies: open Sunday 17:00 through Friday 17:00", so("EURUSD=X", sun_1700) and so("EURUSD=X", tue_1730) and not so("EURUSD=X", sat) and not so("EURUSD=X", fri_1730))
check("stocks: regular hours only", so("SPY", tue_1000) and not so("SPY", tue_0300) and not so("SPY", sun_1810) and not so("SPY", tue_1730))
check("crypto: always", so("BTC-USD", sat))
# ── the US calendar: holidays and 13:00 closes (rules checked against ten years of SPY on 2026-12-24) ──
from datetime import date
hol = lambda y: {d.isoformat(): n for d, n in server.us_holidays(y).items()}
check("calendar: 2026's ten holidays, Independence Day kept on Friday July 3", hol(2026) == {
    "2026-01-01": "New Year's Day", "2026-01-19": "Martin Luther King Jr. Day", "2026-02-16": "Presidents' Day", "2026-04-03": "Good Friday", "2026-05-25": "Memorial Day",
    "2026-06-19": "Juneteenth", "2026-07-03": "Independence Day", "2026-09-07": "Labor Day", "2026-11-26": "Thanksgiving", "2026-12-25": "Christmas"}, hol(2026))
check("calendar: a Saturday New Year's Day is not made up (2022); a Sunday one is kept on Monday (2023); Christmas on Saturday is kept on Friday (2021)",
      "2022-01-17" in hol(2022) and not any(k.startswith("2022-01-0") or k == "2021-12-31" for k in {**hol(2021), **hol(2022)}) and hol(2023).get("2023-01-02") == "New Year's Day" and hol(2021).get("2021-12-24") == "Christmas")
check("calendar: Juneteenth from 2022 only; the two days of mourning", "2021-06-18" not in hol(2021) and hol(2022).get("2022-06-20") == "Juneteenth" and hol(2018).get("2018-12-05") == "Day of mourning" and hol(2025).get("2025-01-09") == "Day of mourning")
check("calendar: Good Friday follows Easter", [d for y in (2019, 2024, 2025, 2027) for d, n in hol(y).items() if n == "Good Friday"] == ["2019-04-19", "2024-03-29", "2025-04-18", "2027-03-26"])
ec = server.us_early_close
check("calendar: 13:00 closes are the day after Thanksgiving, July 3 and December 24 when they trade",
      ec(date(2026, 11, 27)) and ec(date(2026, 12, 24)) and ec(date(2025, 7, 3)) and ec(date(2024, 12, 24)) and not ec(date(2026, 7, 3)) and not ec(date(2026, 7, 2)) and not ec(date(2021, 12, 24)) and not ec(date(2027, 7, 3)) and not ec(date(2026, 12, 23))
      and server.us_close_min(date(2026, 12, 24)) == 780 and server.us_close_min(date(2026, 12, 23)) == 960 and server.day_close_sec(int(datetime(2026, 12, 24, tzinfo=ZoneInfo("UTC")).timestamp())) == 13 * 3600)
check("stocks: shut all day on a holiday; a short day ends at 13:00",
      not so("SPY", at(2026, 12, 25, 10, 0)) and not so("SPY", at(2026, 11, 26, 10, 0)) and so("SPY", at(2026, 12, 24, 12, 59), lag=0) and not so("SPY", at(2026, 12, 24, 13, 1), lag=0) and so("SPY", at(2026, 12, 24, 13, 10)) and not so("SPY", at(2026, 12, 24, 15, 0)) and so("SPY", at(2026, 12, 23, 15, 0)))
eh = server.extended_hours
check("stocks: extended-hours prints on trading days only, to 17:00 after a 13:00 close", eh(at(2026, 12, 23, 19, 0)) and eh(at(2026, 12, 24, 16, 0)) and not eh(at(2026, 12, 24, 18, 0)) and not eh(at(2026, 12, 25, 10, 0)) and not eh(at(2026, 12, 26, 10, 0)))
check("futures: shut from the evening before through 18:00 on Christmas, New Year's Day and Good Friday",
      so("NQ=F", at(2026, 12, 24, 10, 0)) and not so("NQ=F", at(2026, 12, 24, 13, 20), lag=0) and so("NQ=F", at(2026, 12, 24, 13, 20)) and not so("NQ=F", at(2026, 12, 24, 19, 0)) and not so("NQ=F", at(2026, 12, 25, 10, 0)) and not so("NQ=F", at(2026, 12, 25, 19, 0))
      and so("NQ=F", at(2026, 12, 27, 18, 5)) and not so("ES=F", at(2025, 12, 31, 19, 0)) and not so("ES=F", at(2026, 1, 1, 12, 0)) and so("ES=F", at(2026, 1, 1, 18, 5)) and not so("CL=F", at(2026, 4, 2, 20, 0)) and not so("CL=F", at(2026, 4, 3, 9, 0)) and so("CL=F", at(2026, 4, 2, 12, 0)))
check("futures: on the other holidays trading halts early until the evening (13:00 for index futures, 14:30 for the rest)",
      so("NQ=F", at(2026, 9, 6, 19, 0)) and so("NQ=F", at(2026, 9, 7, 12, 0)) and not so("NQ=F", at(2026, 9, 7, 13, 30), lag=0) and so("CL=F", at(2026, 9, 7, 13, 30), lag=0) and not so("CL=F", at(2026, 9, 7, 15, 0), lag=0)
      and so("NQ=F", at(2026, 9, 7, 18, 5)) and so("NQ=F", at(2026, 11, 26, 10, 0)) and not so("NQ=F", at(2026, 11, 26, 14, 0)) and so("NQ=F", at(2026, 11, 26, 19, 0)) and not so("NQ=F", at(2026, 11, 27, 14, 0)) and so("ES=F", at(2025, 1, 9, 14, 0)))
check("futures: Treasury and currency futures halt with the index futures, energy and metals later",
      not so("ZN=F", at(2026, 9, 7, 13, 30), lag=0) and not so("6E=F", at(2026, 9, 7, 13, 30), lag=0) and so("GC=F", at(2026, 9, 7, 13, 30), lag=0) and not so("ZB=F", at(2026, 12, 24, 13, 30), lag=0) and so("SI=F", at(2026, 12, 24, 13, 30), lag=0))
check("futures: a Good Friday with the jobs report (the month's first Friday) trades until 09:15 for index, Treasury and currency futures; any other is shut",
      so("NQ=F", at(2026, 4, 2, 20, 0)) and so("NQ=F", at(2026, 4, 3, 9, 0), lag=0) and not so("NQ=F", at(2026, 4, 3, 9, 20), lag=0) and not so("NQ=F", at(2026, 4, 3, 19, 0)) and so("ZN=F", at(2026, 4, 3, 8, 0))
      and not so("NQ=F", at(2025, 4, 17, 20, 0)) and not so("NQ=F", at(2025, 4, 18, 9, 0)) and not so("GC=F", at(2026, 4, 3, 9, 0)) and server.market_day("NQ=F", at(2026, 4, 3, 8, 0)) == {"early": 555} and server.market_day("CL=F", at(2026, 4, 3, 8, 0)) == {"holiday": "Good Friday"}
      and [y for y in range(2015, 2036) if server.futures_halt("ES=F", [d for d, n in server.us_holidays(y).items() if n == "Good Friday"][0]) == 555] == [2015, 2021, 2023, 2026, 2034])
check("coin futures: no break at 17:00, open on Friday evening and on Sunday, shut on Saturday",
      all(so(s, at(2026, 12, 15, 17, 30), lag=0) and so(s, at(2026, 12, 18, 17, 0), lag=0) and so(s, at(2026, 12, 18, 23, 59), lag=0) and not so(s, at(2026, 12, 19, 0, 0), lag=0) and not so(s, at(2026, 12, 19, 12, 0)) and not so(s, at(2026, 12, 19, 23, 59)) and so(s, at(2026, 12, 20, 0, 0), lag=0) and so(s, at(2026, 12, 20, 14, 5), lag=0) for s in ("BTC=F", "ETH=F", "MBT=F", "MET=F"))
      and not any(so(s, at(*x), lag=0) for s in ("ES=F", "GC=F", "NG=F") for x in ((2026, 12, 15, 17, 30), (2026, 12, 18, 17, 0), (2026, 12, 20, 14, 5))))
check("coin futures: Friday's last minutes are still arriving just after midnight; holidays as for the rest, and no Sunday before a Monday that is one",
      so("BTC=F", at(2026, 12, 19, 0, 10)) and not so("BTC=F", at(2026, 12, 19, 0, 20)) and not so("BTC=F", at(2026, 12, 24, 19, 0)) and not so("BTC=F", at(2026, 12, 25, 12, 0)) and not so("BTC=F", at(2026, 12, 25, 19, 0)) and not so("BTC=F", at(2026, 12, 26, 0, 10)) and so("BTC=F", at(2026, 12, 27, 3, 0))
      and not so("BTC=F", at(2028, 12, 24, 12, 0)) and not so("BTC=F", at(2028, 12, 24, 19, 0)) and so("BTC=F", at(2028, 12, 25, 18, 5)))
wk_ = lambda y, m, d, hh=0, mi=0: int(datetime(y, m, d, hh, mi, tzinfo=ZoneInfo("UTC")).timestamp())  # a wall-clock time
check("a future's trade date begins at 18:00 the evening before; a weekend's trades are Monday's",
      [server.trade_day(wk_(2026, 12, *x)) for x in ((17, 17, 59), (17, 18, 0), (18, 17, 59), (18, 18, 0), (19, 12, 0), (20, 14, 5), (20, 18, 0), (21, 17, 59), (21, 18, 0))] == [wk_(2026, 12, d) for d in (17, 18, 18, 21, 21, 21, 21, 21, 22)]
      and server.trade_day_start(wk_(2026, 12, 21)) == wk_(2026, 12, 18, 18) and server.trade_day_start(wk_(2026, 12, 22)) == wk_(2026, 12, 21, 18))
dec24 = int(datetime(2026, 12, 24, tzinfo=ZoneInfo("UTC")).timestamp())
check("a daily bar's close: the US calendar for a US stock, the market's own close for a stock elsewhere",
      server.day_close_sec(dec24, "SPY") == 13 * 3600 and server.day_close_sec(dec24) == 13 * 3600 and server.day_close_sec(dec24, "7203.T") == 930 * 60 and server.day_close_sec(dec24, "HSBA.L") == 990 * 60 and server.day_close_sec(dec24 - 86400, "SPY") == 16 * 3600)
wall_ny = server._wall_fn("America/New_York"); u_before, u_after = int(datetime(2026, 3, 8, 5, 30, tzinfo=ZoneInfo("UTC")).timestamp()), int(datetime(2026, 3, 8, 8, 0, tzinfo=ZoneInfo("UTC")).timestamp())
check("wall clock: right on both sides of a clock change inside one UTC day", wall_ny(u_before) == u_before - 18000 and wall_ny(u_after) == u_after - 14400)
cc_ = [int(datetime(2026, 11, 1, h, tzinfo=ZoneInfo("UTC")).timestamp()) for h in (4, 5, 6, 7, 22, 23)]  # a coin future trades across it: 00:00, 01:00 EDT, 01:00, 02:00, 17:00, 18:00 EST
cd_ = {"chart": {"error": None, "result": [{"meta": {"exchangeTimezoneName": "America/New_York", "instrumentType": "FUTURE", "regularMarketTime": cc_[-1] + 1800}, "timestamp": cc_, "indicators": {"quote": [{k: [1.0 + i for i in range(6)] for k in ("open", "high", "low", "close")} | {"volume": [5] * 6}]}}]}} if sys.version_info >= (3, 9) else None
check("a coin future's bars stand at their own hour on the Sunday the clocks change", [(t % 86400) // 3600 for t in server.parse_chart(cd_, "BTC=F", "1h")["t"]][-3:] == [2, 17, 18], str([(t % 86400) // 3600 for t in server.parse_chart(cd_, "BTC=F", "1h")["t"]]))
md = server.market_day
check("market day: the holiday's name or the early close, for US stocks and futures only",
      md("SPY", at(2026, 12, 25, 10, 0)) == {"holiday": "Christmas"} and md("SPY", at(2026, 12, 24, 10, 0)) == {"early": 780} and md("NQ=F", at(2026, 12, 24, 10, 0)) == {"early": 795} and md("CL=F", at(2026, 9, 7, 10, 0)) == {"early": 870}
      and md("NQ=F", at(2026, 12, 25, 10, 0)) == {"holiday": "Christmas"} and md("SPY", at(2026, 12, 23, 10, 0)) == {} and md("BTC-USD", at(2026, 12, 25, 10, 0)) == {} and md("7203.T", at(2026, 12, 25, 10, 0)) == {} and md("EURUSD=X", at(2026, 12, 25, 10, 0)) == {})
check("responses are stamped open/closed without touching the cache", "open" in server._trim(bd, 0)["meta"] and "open" not in bd["meta"])
# ── live fill: project the minutes the delayed feed has not published yet from a live market ──
# 5-minute bars to 10:00 ET (exchange data), proxy 1-minute candles to 10:12. 2026-11-17 is a Tuesday.
t10 = 1794927600 + 300 * 0          # 2026-11-17 10:00 ET as wall-clock seconds
utc = lambda w: w + 5 * 3600        # EST
def mk(ts, closes, vols=None, asof=None, tf="5m"):
    return {"symbol": "NQ=F", "tf": tf, "t": list(ts), "o": list(closes), "h": [c + 1 for c in closes], "l": [c - 1 for c in closes], "c": list(closes), "v": list(vols or [10] * len(ts)), "meta": {"tz": "America/New_York", "asof": asof}, "fetched": 0}
bars5 = mk([t10 - 600, t10 - 300, t10], [20000, 20010, 20020], asof=utc(t10 + 150))
# proxy trades 0.5% above the future and then rises 1% over the next 12 minutes
prox = [(utc(t10 - 300 + 60 * k), 20100 + 10 * k, 20100 + 10 * k + 5, 20100 + 10 * k - 5, 20100 + 10 * (k + 1)) for k in range(20)]
anchor = (t10 + 120, 20030.0)       # last complete 1m bar closed 10:02 at 20030
pclose = dict((u, c) for (u, o, h, l, c) in prox)[utc(t10 + 60)]   # proxy close of the 10:01 minute
out = server.splice_live(bars5, prox, "NQ=F", "5m", "xyz:XYZ100", utc(t10 + 15 * 60) - 30, anchor)
lv = out["live"]
check("live fill extends the series on the bar grid", out["t"][-1] == t10 + 600 and all((b - a) == 300 for a, b in zip(out["t"], out["t"][1:])), str(out["t"][-3:]))
check("projection = exchange price x proxy move since the anchor", abs(out["c"][-1] - 20030.0 * prox[-1][4] / pclose) < 0.01, f"{out['c'][-1]} vs {20030.0 * prox[-1][4] / pclose:.3f}")
check("a standing premium on the proxy cancels out", abs(out["c"][-1] / 20030.0 - prox[-1][4] / pclose) < 1e-6 and out["c"][-1] < prox[-1][4])
check("the forming exchange bar is updated, later bars are added with zero volume", lv["partial"] and lv["from"] == t10 and lv["bars"] == 2 and out["v"][-2:] == [0, 0] and out["v"][2] == 10)
check("exchange bars before the anchor are untouched", out["c"][:2] == [20000, 20010] and out["o"][2] == 20020 and bars5["c"][-1] == 20020 and "live" not in bars5)
check("estimate bars are well formed", all(out["l"][i] <= min(out["o"][i], out["c"][i]) and out["h"][i] >= max(out["o"][i], out["c"][i]) for i in range(len(out["t"]))))
# every timeframe scaled from the same print shows the same price
b1 = mk([t10 + 60 * k for k in range(-3, 2)], [20005, 20015, 20020, 20025, 20030], asof=utc(t10 + 150), tf="1m")
check("the 1-minute anchor skips the bar still forming", server.anchor_from_1m(mk([t10, t10 + 60, t10 + 120], [1, 2, 3], asof=utc(t10 + 150), tf="1m")) == (t10 + 120, 2) and server.anchor_from_1m(b1) == (t10 + 120, 20030))
o1 = server.splice_live(b1, prox, "NQ=F", "1m", "xyz:XYZ100", utc(t10 + 15 * 60) - 30, server.anchor_from_1m(b1))
d1 = mk([t10 - t10 % 86400 - 86400, t10 - t10 % 86400], [19900, 20020], asof=utc(t10 + 150), tf="1d")
od = server.splice_live(d1, prox, "NQ=F", "1d", "xyz:XYZ100", utc(t10 + 15 * 60) - 30, anchor)
check("1m, 5m and daily agree on the live price", o1["c"][-1] == out["c"][-1] == od["c"][-1], f"{o1['c'][-1]} {out['c'][-1]} {od['c'][-1]}")
check("1m: one new bar per minute after the anchor", o1["live"]["bars"] == len([1 for (u, *_r) in prox if u >= utc(t10 + 120)]) and not o1["live"]["partial"] and o1["t"][-1] == t10 + 840)
check("daily: today's bar is updated, not duplicated", len(od["t"]) == 2 and od["live"]["partial"] and od["live"]["bars"] == 0)
# zero-volume rows after the last trade are restatements: the fill starts from the last real bar
stale = mk([t10 - 300, t10, t10 + 300], [20010, 20020, 20020], vols=[10, 10, 0], asof=utc(t10 + 900))
os_ = server.splice_live(stale, prox, "NQ=F", "5m", "xyz:XYZ100", utc(t10 + 15 * 60) - 30)
check("restated zero-volume rows are replaced by the projection", os_["live"]["from"] == t10 + 300 and os_["c"][2] != 20020 and os_["t"].count(t10 + 300) == 1)
# ... but the first row of a session has volume 0 too, and that one did trade (BTC=F, Tuesday 2026-12-22, 17:45)
w17_ = int(datetime(2026, 12, 22, 17, tzinfo=ZoneInfo("UTC")).timestamp())
first_ = {"symbol": "BTC=F", "tf": "1h", "t": [w17_ - 7200, w17_ - 3600, w17_], "o": [49000.0, 48950.0, 48890.0], "h": [49100.0, 49000.0, 49385.0], "l": [48900.0, 48850.0, 47860.0], "c": [48950.0, 48900.0, 48265.0], "v": [900, 700, 0], "meta": {"tz": "America/New_York", "type": "FUTURE", "asof": w17_ + 5 * 3600 + 2040}}
fp_ = server.splice_live(first_, [(w17_ + 5 * 3600 + 60 * k, *([48500.0 + k] * 4)) for k in range(-70, 46)], "BTC=F", "1h", "BTC", w17_ + 5 * 3600 + 45 * 60)
check("the first row of a session, volume 0 although it traded, keeps its open, high and low", fp_["t"] == first_["t"] and (fp_["o"][-1], fp_["h"][-1], fp_["l"][-1]) == (48890.0, 49385.0, 47860.0) and fp_["live"]["partial"] and fp_["live"]["anchor"] == w17_ + 2040 and fp_["c"][-1] != 48265.0, str((fp_["o"][-1], fp_["h"][-1], fp_["l"][-1], fp_["c"][-1], fp_["live"]["anchor"] - w17_)))
# nothing to scale from -> the delayed bars are returned as they are
check("no proxy candle at the anchor: data is left alone", server.splice_live(bars5, [(utc(t10 + 3600), 1, 1, 1, 1)], "NQ=F", "5m", "xyz:XYZ100", utc(t10 + 4000), anchor) is bars5 and server.splice_live(bars5, [], "NQ=F", "5m", "x", 0) is bars5)
# estimates are only made for minutes the market is open (17:00-18:00 ET is the daily break)
t1655 = t10 + 6 * 3600 + 55 * 60
brk = mk([t1655 - 300, t1655], [20000, 20010], asof=utc(t1655 + 290))
pb = [(utc(t1655 + 60 * k), 20100, 20105, 20095, 20100 + k) for k in range(0, 80)]
ob = server.splice_live(brk, pb, "NQ=F", "5m", "xyz:XYZ100", utc(t1655 + 80 * 60), (t1655 + 240, 20010.0))
check("no estimated bars inside the daily break", all(not (t10 - t10 % 86400 + 17 * 3600 <= t < t10 - t10 % 86400 + 18 * 3600) for t in ob["t"]) and ob["t"][-1] >= t10 - t10 % 86400 + 18 * 3600, str([(t % 86400) // 60 for t in ob["t"][-4:]]))
check("strict hours for estimates, grace period for collecting delayed bars", so("NQ=F", tue_1700) and not so("NQ=F", tue_1700, lag=0))
# direct live markets
check("live market symbols", server.hl_coin("XYZ:XYZ100") == "xyz:XYZ100" and server.hl_coin("xyz:nvda") == "xyz:NVDA" and server.hl_coin("NQ=F") is None and server.hl_coin("XYZ:") is None and so("XYZ:XYZ100", sat))
hl = server.parse_hl([{"t": 1794785400000, "o": "28095.0", "h": "28096.0", "l": "28086.0", "c": "28089.0", "v": "2.9", "n": 38}, {"t": 1794785460000, "o": "28089.0", "h": "28090.0", "l": "28080.0", "c": "28081.0", "v": "1.5", "n": 9}], "XYZ:XYZ100", "xyz:XYZ100", "1m", now=1794785490)
check("live market candles parse", hl["t"] == [1794785400, 1794785460] and hl["c"] == [28089.0, 28081.0] and hl["meta"]["tz"] == "UTC" and hl["meta"]["asof"] == 1794785490 and hl["v"][0] == 2.9)
check("a futures session that starts Sunday evening is Monday's daily bar", server.parse_chart(doc([1794784882], [[28062.5, 28200, 28050, 28156.75, 8062]]), "NQ=F", "1d")["t"][0] == 1794787200 and server.parse_chart(doc([1794784882], [[1, 1, 1, 1, 5]]), "SPY", "1d")["t"][0] == 1794700800)
# ── stocks outside regular hours: real extended-hours prints, gaps projected from a proxy ──
c16 = t10 + 6 * 3600                 # Tuesday 16:00 ET, the regular close
PX = lambda w, p: (w, p, p + 0.2, p - 0.2, p, 0)                    # an extended-hours print
prx = [(c16 - 300 + 60 * k, 200 + k * 0.1, 200 + k * 0.1 + 0.05, 200 + k * 0.1 - 0.05, 200 + (k + 1) * 0.1) for k in range(0, 200)]   # proxy, wall-clock, drifting up
pc = {r[0]: r[4] for r in prx}
# prints at 16:00, 16:01 and 16:30; nothing in between
mins, last_real = server.stock_minutes(c16, 100.0, [PX(c16, 100.5), PX(c16 + 60, 100.6), PX(c16 + 1800, 101.5)], prx, c16 + 2400)
by = {m[0]: m for m in mins}
check("real extended-hours prints are kept as they are", by[c16][4] == 100.5 and not by[c16][6] and by[c16 + 1800][4] == 101.5 and not by[c16 + 1800][6])
check("the minute right after a print is not estimated", c16 + 120 not in by and c16 + 180 in by and by[c16 + 180][6])
r0 = 100.6 / pc[c16 + 60]                                             # the scale after 16:01's print,
q = 101.5 / (r0 * {r[0]: r[1] for r in prx}[c16 + 1800])              # and what 16:30's makes of it
line = lambda t: r0 * (1 + (q - 1) * (t - (c16 + 120)) / 1680)
check("a gap is projected from the print before it, at a scale that goes to the next print's in a straight line",
      all(abs(by[t][4] - pc[t] * line(t + 60)) < 1e-9 and abs(by[t][1] - (pc[t] - 0.1) * line(t)) < 1e-9 for t in range(c16 + 180, c16 + 1800, 60)) and abs(q - 1) > 0.004, str(q))
check("... so no step is left at that print", abs(by[c16 + 1740][4] - by[c16 + 1800][1]) < 1e-9 and all(by[t][3] <= min(by[t][1], by[t][4]) and by[t][2] >= max(by[t][1], by[t][4]) for t in range(c16 + 180, c16 + 1800, 60)))
gone, _ = server.stock_minutes(c16, 100.0, [PX(c16 + 60, 100.6), PX(c16 + 1800, 101.5)], [r for r in prx if r[0] != c16 + 1800], c16 + 1900)
none, _ = server.stock_minutes(c16, 100.0, [PX(c16 + 60, 100.6), PX(c16 + 1800, 101.5)], [r for r in prx if r[0] < c16 + 1500], c16 + 1900)
check("... a proxy quiet in that very minute is read just before it; one quiet for longer says nothing", abs(gone[-2][4] - 101.5) < 1e-9 and gone[-2][0] == c16 + 1740 and abs({m[0]: m for m in none}[c16 + 600][4] - r0 * pc[c16 + 600]) < 1e-9)
check("each real print re-anchors the estimate", abs(by[c16 + 2100][4] - 101.5 * pc[c16 + 2100] / pc[c16 + 1800]) < 1e-9 and last_real == c16 + 1860)
check("estimates carry no volume", all(m[5] == 0 for m in mins if m[6]) and mins[-1][0] == c16 + 2400)
m2, lr2 = server.stock_minutes(c16, 100.0, [], prx, c16 + 600)
check("no prints at all: projected from the regular close", abs(m2[-1][4] - 100.0 * pc[c16 + 600] / pc[c16 - 60]) < 1e-9 and lr2 == c16 and all(x[6] for x in m2))
m3, _ = server.stock_minutes(c16, 100.0, [PX(c16 + 60, 100.6)], [], c16 + 600)
check("no proxy: only the real prints, never an invented bar", [x[0] for x in m3] == [c16 + 60])
# onto a 5-minute chart whose last regular bar is 15:55
rth = {"symbol": "NVDA", "tf": "5m", "t": [c16 - 600, c16 - 300], "o": [99.5, 99.8], "h": [100, 100.2], "l": [99.4, 99.7], "c": [99.8, 100.0], "v": [500, 900], "meta": {"tz": "America/New_York", "type": "EQUITY"}, "fetched": 0}
extd = {k: [r[i] for r in [PX(c16, 100.5), PX(c16 + 60, 100.6), PX(c16 + 1800, 101.5)]] for i, k in enumerate(["t", "o", "h", "l", "c", "v"])}
pu = [(utc(r[0]), *r[1:]) for r in prx]
oe = server.splice_ext(rth, extd, pu, "5m", "xyz:NVDA", utc(c16 + 2400) + 20)
le = oe["live"]
check("extended bars continue the 5-minute grid past the close", oe["t"][2] == c16 and all((b - a) == 300 for a, b in zip(oe["t"], oe["t"][1:])) and le["from"] == c16 and le["kind"] == "ext" and le["bars"] == len(oe["t"]) - 2)
check("regular bars are untouched", oe["c"][:2] == [99.8, 100.0] and oe["v"][:2] == [500, 900] and rth["t"] == [c16 - 600, c16 - 300] and "live" not in rth)
check("bars holding a real print are not marked as estimates", le["est"] == [[c16 + 300, c16 + 1500], [c16 + 2100, c16 + 2400]], str(le["est"]))
check("newest value and change base are reported", le["price"] == oe["c"][-1] and le["base"] == 100.0 and le["isEst"] and le["src"] == "xyz:NVDA" and le["anchor"] == c16 + 1860 and le["anchorAge"] == 2400 + 20 - 1860)
check("an estimate carries its scale, so the page can move it with each live trade: the last real print over the proxy then",
      abs(le["ratio"] - 101.5 / pc[c16 + 1800]) < 1e-6 and abs(le["ratio"] * pc[c16 + 2400] - by[c16 + 2400][4]) < 1e-4, str(le.get("ratio")))
# the official close (100.4), which the last bar of each timeframe misses by its own amount
off_ = lambda c, last, **kw: {**rth, "c": [99.8, c], "meta": {**rth["meta"], "last": last}, **kw}
none_ = {k: [] for k in "tohlcv"}
o5_, o1_ = (server.splice_ext(d, none_, pu, d["tf"], "xyz:NVDA", utc(c16 + 2400) + 20) for d in (off_(100.0, 100.4), off_(100.1, 100.4, tf="1m", t=[c16 - 120, c16 - 60])))
check("the change and, before the first print, the estimate are against the official close, the same on every timeframe",
      o5_["live"]["base"] == o1_["live"]["base"] == 100.4 and o5_["live"]["price"] == o1_["live"]["price"] and abs(o5_["live"]["price"] - 100.4 * pc[c16 + 2400] / pc[c16 - 60]) < 1e-3 and o5_["c"][1] == 100.0)
check("... a stated price far from the last bar is of another unit, and a daily bar is the official close itself",
      server.official_close(off_(100.0, 50.2)) == 100.0 and server.official_close(off_(100.0, None)) == 100.0 and server.official_close(off_(100.0, 100.4, tf="1d")) == 100.0 and server.official_close(rth) == 100.0)
check("... which every series has from the provider", server.parse_chart({"chart": {"result": [{"meta": {"regularMarketTime": 123, "regularMarketPrice": 100.40000152587891, "exchangeTimezoneName": "America/New_York"}, "timestamp": ts[:2], "indicators": {"quote": [{"open": [1, 1], "high": [1, 1], "low": [1, 1], "close": [1, 1], "volume": [1, 1]}]}}]}}, "X", "5m")["meta"]["last"] == 100.4)
od2 = server.splice_ext({**rth, "tf": "1d", "t": [c16 - 86400 - 16 * 3600, c16 - 16 * 3600], "a": [1, 2]}, extd, pu, "1d", "xyz:NVDA", utc(c16 + 2400) + 20)
check("a daily bar is the regular session: bars unchanged, indicated price added", od2["c"] == [99.8, 100.0] and od2["live"]["from"] is None and od2["live"]["price"] == le["price"] and od2["live"]["bars"] == 0 and "a" in od2)
on = server.splice_ext(rth, extd, [], "5m", None, utc(c16 + 2400) + 20)
check("without a proxy only real prints are added, flagged as real", on["live"]["src"] is None and on["live"]["est"] == [] and not on["live"]["isEst"] and on["live"]["bars"] == 2 and on["t"][-1] == c16 + 1800 and "ratio" not in on["live"])
ends_real = [server.splice_ext(d_, extd, p_, d_["tf"], "xyz:NVDA", utc(c16 + 1800) + 30)["live"] for d_, p_ in ((rth, pu), ({**rth, "tf": "1d", "t": [c16 - 86400 - 16 * 3600, c16 - 16 * 3600]}, pu), (rth, [r for r in pu if r[0] < utc(c16 + 1500)]))]
check("a chart that ends with a real print says what scale it sets, so that the page goes on from it with the proxy's trades",
      all(not x["isEst"] and x["price"] == 101.5 and x["anchorAge"] == 0 for x in ends_real) and all(x["src"] == "xyz:NVDA" and abs(x["ratio"] - 101.5 / pc[c16 + 1800]) < 1e-6 for x in ends_real[:2]), str(ends_real))
check("... not one from a proxy that had been quiet for three minutes", "ratio" not in ends_real[2])
check("nothing after the close yet: data is returned as it is", server.splice_ext(rth, {k: [] for k in "tohlcv"}, [], "5m", None, utc(c16 + 30)) is rth)
check("a print in the minute still forming is not dated in the future", server.splice_ext(rth, extd, [], "5m", None, utc(c16 + 1800) + 10)["live"]["anchorAge"] == 0)
# ── prints outside regular hours that were not the market's price ──
def mins_of(closes, start, step=60, symbol="SPY", **at_):  # one flat minute per close; at_: {"i3": (o, h, l, c)} replaces minute 3
    r = [(start + step * i, *(at_.get(f"i{i}") or (c, c, c, c)), 0) for i, c in enumerate(closes)]
    return {"symbol": symbol, "tf": "1m", **{k: [x[j] for x in r] for j, k in enumerate("tohlcv")}, "meta": {"tz": "America/New_York", "type": "ETF"}}
flat_ = [735.0, 735.1, 734.9, 735.2, 735.0, 735.1, 735.0, 734.8, 735.1, 735.0]
bad_ = mins_of([*flat_[:5], 699.0, *flat_[5:]], c16)
cl_ = server.drop_bad_prints(bad_)
check("a minute whose close stands apart from the minutes before and after it is left out", cl_["c"] == flat_ and len(cl_["t"]) == 10 and c16 + 300 not in cl_["t"] and len(bad_["t"]) == 11)
two_ = server.drop_bad_prints(mins_of([*flat_[:5], 711.5, 711.5, *flat_[5:]], c16))
check("... two in a row as well", two_["c"] == flat_)
low_ = server.drop_bad_prints(mins_of(flat_, c16, i5=(735.1, 735.2, 695.6, 735.1), i7=(699.0, 735.0, 699.0, 734.8)))
check("a good minute with one such trade in it keeps its close and loses the spike", low_["c"] == flat_ and low_["l"][5] == 735.1 and low_["h"][5] == 735.2 and (low_["o"][7], low_["h"][7], low_["l"][7]) == (734.8, 735.0, 734.8), str([low_[k][5:8] for k in "ohl"]))
jump_ = [100.0, 100.1, 100.0, 99.9, 100.0, 92.0, 91.6, 92.3, 92.1, 91.9]
check("a real jump, confirmed by the minutes after it, stays", server.drop_bad_prints(mins_of(jump_, c16))["c"] == jump_)
check("... its first minute waits for the next print, and stays from then on", server.drop_bad_prints(mins_of(jump_[:6], c16))["c"] == jump_[:5] and server.drop_bad_prints(mins_of(jump_[:7], c16))["c"] == jump_[:7])
day17_ = t10 - t10 % 86400  # 2026-11-17, a Tuesday
check("the regular session is never touched, up to its close", server.drop_bad_prints(mins_of([*flat_[:5], 699.0, *flat_[5:]], day17_ + 14 * 3600))["c"][5] == 699.0
      and server.drop_bad_prints(mins_of([*flat_[:5], 699.0, *flat_[5:]], day17_ + 16 * 3600 - 360))["c"][5] == 699.0 and server.drop_bad_prints(mins_of([*flat_[:5], 699.0, *flat_[5:]], day17_ + 16 * 3600 - 300))["c"] == flat_)
check("few prints to judge by: a step of 1.5% stays, one of 3% does not", server.drop_bad_prints(mins_of([50, 50, 50.75, 50], c16, 600))["c"] == [50, 50, 50.75, 50] and server.drop_bad_prints(mins_of([50, 50, 51.5, 50], c16, 600))["c"] == [50, 50, 50])
tick_ = [3.86, 3.87, 3.85, 3.87, 3.86, 3.91, 3.86, 3.85, 3.87, 3.86]
check("where the prints themselves are 0.3% apart, one 1.3% away is ordinary", server.drop_bad_prints(mins_of(tick_, c16))["c"] == tick_)
check("a print with nothing near it, or prints hours apart, are all there is: kept", server.drop_bad_prints(mins_of([50.0], c16))["c"] == [50.0] and server.drop_bad_prints(mins_of([50, 60, 50], c16, 3700))["c"] == [50, 60, 50])
ear_ = [100.0, 100.1, 100.0, 99.9, 100.0, 112.0, 108.0, 111.0, 107.0]
check("a jump that does not land on one price shows from its second print on", [server.drop_bad_prints(mins_of(ear_[:n], c16))["c"][-1] for n in (6, 7, 8, 9)] == [100.0, 108.0, 111.0, 107.0], str([server.drop_bad_prints(mins_of(ear_[:n], c16))["c"][-1] for n in (6, 7, 8, 9)]))
check("... one print up and the next one down say nothing", server.drop_bad_prints(mins_of([*ear_[:5], 112.0, 89.0], c16))["c"] == ear_[:5])
check("... nor does one far off after a print that had not moved", server.drop_bad_prints(mins_of([100.0, 100.01, 99.99, 100.0, 99.95, 95.1], c16))["c"][-1] == 99.95)
eve_ = lambda last, *more: (lambda a, b: {**a, **{k: a[k] + b[k] for k in "tohlcv"}})(mins_of([100.0, 100.1, 100.0, 99.9, 100.0, last], c16 + 4 * 3600 - 360), mins_of(list(more), c16 + 12 * 3600))
check("an evening's last print that jumped alone is held, and comes back once the morning's prints bear it out", server.drop_bad_prints(eve_(110.0))["c"][-1] == 100.0 and server.drop_bad_prints(eve_(110.0, 110.5, 110.4))["c"][-3:] == [110.0, 110.5, 110.4])
check("... or stays out if they do not", server.drop_bad_prints(eve_(110.0, 100.5, 100.4))["c"][-3:] == [100.0, 100.5, 100.4])
lone_ = mins_of([49.03, 49.68, 49.7], c16 + 600); lone_ = {**lone_, **{k: lone_[k] + x for k, x in zip("tohlcv", ([c16 + 3 * 3600, c16 + 12 * 3600, c16 + 12 * 3600 + 60], *([[49.25, 52.49, 52.52]] * 4), [0, 0, 0]))}}
check("... but a print with none in the hour before it is not judged by the next morning's", server.drop_bad_prints(lone_)["c"] == [49.03, 49.68, 49.7, 49.25, 52.49, 52.52])
real_hj0_ = server._http_json
try:
    server._http_json = lambda url, payload=None: doc([utc(t) for t in bad_["t"]], [[c, c, c, c, 0] for c in bad_["c"]])
    check("the extended-hours series is read through it; the regular one-minute series is not", server._fetch_yahoo("SPY", "x1m")["c"] == flat_ and 699.0 in server._fetch_yahoo("SPY", "1m")["c"])
finally:
    server._http_json = real_hj0_
# the hour after midnight UTC: the provider lists a coin's finished day without a price and puts that day's
# range on the new one (Bitcoin, 2026-12-28 00:05 UTC, as it was)
D28_ = 1798416000; H_ = 3600
def typed_(d, kind): d["chart"]["result"][0]["meta"]["instrumentType"] = kind; return d
btcd_ = lambda: typed_(doc([D28_ - 3 * 86400, D28_ - 2 * 86400, D28_ - 86400, D28_], [[49187.5, 50651.16, 49085.5, 49856.13, 26154965306], [49856.13, 50077.01, 48647.77, 49297.64, 15459813232], [None] * 5, [49297.46, 50261.99, 48962.83, 49107.97, 16235960320]], tz="UTC"), "CRYPTOCURRENCY")
hrs_ = lambda n=26: typed_(doc([D28_ - 86400 + H_ * k for k in range(n)], [[49303.85 if k == 0 else 49229.94 if k == 24 else 49200, 50301.78 if k == 9 else 49234.11 if k == 24 else 49250, 48908.97 if k == 15 else 49100.95 if k >= 24 else 49150, 49159.79 if k == 23 else 49139.26 if k == 24 else 49210, 0] for k in range(n)], tz="UTC"), "CRYPTOCURRENCY")
real_hj1_ = server._http_json
def provider_(daily, hourly):
    seen = []
    def ask(url, *a, **k):
        seen.append("1h" if "interval=1h" in url or "interval=60m" in url else "1d")
        x = (hourly if seen[-1] == "1h" else daily)()
        if isinstance(x, Exception): raise x
        return x
    server._http_json = ask
    return seen
try:
    seen_ = provider_(btcd_, hrs_); m_ = server._fetch_yahoo("BTC-USD", "1d")
    check("a coin's blank day is rebuilt from its hours: yesterday's close is the one the change is against", m_["t"][-3:] == [D28_ - 2 * 86400, D28_ - 86400, D28_] and m_["c"][-3:] == [49297.64, 49159.79, 49107.97] and seen_ == ["1d", "1h"], str(m_["c"]))
    check("... with its own open, high and low, and the new day has only its own", [m_[k][-2] for k in "ohl"] == [49303.85, 50301.78, 48908.97] and [m_[k][-1] for k in "ohl"] == [49229.94, 49250.0, 49100.95] and all(len(m_[k]) == 4 for k in "tohlcv"), str([m_[k][-2:] for k in "ohl"]))
    check("... and is named as rebuilt, so that a build does not take its close for the provider's", m_["meta"]["rebuilt"] == [D28_ - 86400])
    def short_():  # the finished day's hours stop at 21:00
        d = hrs_(); r = d["chart"]["result"][0]; keep = [i for i, t in enumerate(r["timestamp"]) if not D28_ - 2 * H_ <= t < D28_]
        r["timestamp"] = [r["timestamp"][i] for i in keep]; q = r["indicators"]["quote"][0]
        for k in q: q[k] = [q[k][i] for i in keep]
        return d
    provider_(btcd_, short_); m_ = server._fetch_yahoo("BTC-USD", "1d")
    check("... not from hours that stop before the day's end", len(m_["t"]) == 3 and "rebuilt" not in m_["meta"] and m_["c"][-2] == 49297.64)
    provider_(btcd_, lambda: RuntimeError("down")); m_ = server._fetch_yahoo("BTC-USD", "1d")
    check("... when the hours cannot be read the series stays as given", m_["c"] == [49856.13, 49297.64, 49107.97])
    provider_(btcd_, lambda: hrs_(24)); m_ = server._fetch_yahoo("BTC-USD", "1d")
    check("... as when they do not reach the new day yet", len(m_["t"]) == 3 and m_["o"][-1] == 49297.46)
    whole_ = lambda: typed_(doc([D28_ - 2 * 86400, D28_ - 86400, D28_], [[1, 2, 1, 2, 5], [2, 3, 2, 3, 5], [3, 4, 3, 4, 5]], tz="UTC"), "CRYPTOCURRENCY")
    seen_ = provider_(whole_, hrs_); server._fetch_yahoo("BTC-USD", "1d")
    check("a series without a gap costs no second request", seen_ == ["1d"])
    fxd_ = lambda: typed_(doc([D28_ - 4 * 86400, D28_ - 3 * 86400, D28_], [[1.0673, 1.0690, 1.0660, 1.0675, 0], [1.0696, 1.0701, 1.0690, None, 0], [1.0696, 1.0703, 1.0690, 1.0702, 0]], tz="Europe/London"), "CURRENCY")
    fxh_ = lambda: typed_(doc([D28_ - 3 * 86400 + H_ * k for k in range(22)] + [D28_], [[1.0676, 1.0699, 1.0672, 1.0698, 0]] * 22 + [[1.0698, 1.0702, 1.0697, 1.0702, 0]], tz="Europe/London"), "CURRENCY")
    provider_(fxd_, fxh_); m_ = server._fetch_yahoo("EURUSD=X", "1d")
    check("a currency's blank Friday likewise; the weekend between is not a gap", m_["t"] == [D28_ - 4 * 86400, D28_ - 3 * 86400, D28_] and m_["c"] == [1.0675, 1.0698, 1.0702] and m_["o"][-1] == 1.0698, str((m_["t"], m_["c"])))
    seen_ = provider_(lambda: typed_(fxd_(), "EQUITY"), fxh_); server._fetch_yahoo("T", "1d")
    check("a stock's days are left alone", seen_ == ["1d"])
finally:
    server._http_json = real_hj1_
# a continuous future on the day it changes contract (natural gas and Brent, 2026-12-28 00:03 UTC)
D23_, D24_, LIVE_ = 1798416000 - 5 * 86400 + 18000, 1798416000 - 4 * 86400 + 18000, 1798416180
def fut_(rows, name="", exch="NYM"):
    d = doc([D23_, D24_, LIVE_], [[o, max(o, c), min(o, c), c, 9] for o, c in rows]); d["chart"]["result"][0]["meta"].update({"instrumentType": "FUTURE", "shortName": name, "exchangeName": exch}); return d
gas_ = {"NG=F": fut_([(3.537, 3.543), (3.536, 3.444), (3.017, 2.991)], "Natural Gas Feb 27"), "NGF27.NYM": fut_([(3.537, 3.543), (3.536, 3.444), (3.275, 3.248)]), "NGG27.NYM": fut_([(3.165, 3.181), (3.181, 3.125), (3.017, 2.993)]),
        "BZ=F": fut_([(93.87, 90.65), (90.49, 90.8), (88.4, 87.36)], "Brent Crude Oil Last Day Financ"), "BZG27.NYM": fut_([(93.87, 90.65), (90.49, 90.8), (90.66, 89.88)]), "BZH27.NYM": fut_([(91.45, 88.45), (88.24, 88.22), (88.4, 87.36)]),
        "ES=F": fut_([(7400, 7441.5), (7440, 7494.25), (7490, 7468.5)], "E-Mini S&P 500 Mar 27", "CME"), "ESH27.CME": fut_([(7400, 7441.5), (7440, 7494.25), (7490, 7468.5)])}
real_hj2_, real_wait_, real_look_ = server._http_json, server.CONTRACT_WAIT, dict(server._lookups)
import io, urllib.error, urllib.parse
def fresh_():
    server._contracts.clear(); server._own_closes.clear(); server._lookups.update(until=0.0, failed=0, refused=0); seen_.clear()
try:
    seen_, sick_ = [], {}  # what was asked for; contract -> the error it answers with
    def http_error_(code, body=None):
        e = urllib.error.HTTPError("u", code, "x", None, io.BytesIO(b"")); e.doc = body; return e
    def gas_http_(url, *a, **k):
        name = urllib.parse.unquote(url.split("/chart/")[1].split("?")[0]); seen_.append(name)
        if name in sick_ or (not name.endswith("=F") and "*" in sick_):
            x = sick_.get(name) or sick_["*"]; x = x() if callable(x) else x
            if isinstance(x, Exception): raise x
        if name not in gas_: raise http_error_(404, {"chart": {"result": None, "error": {"code": "Not Found", "description": "No data found, symbol may be delisted"}}})
        return gas_[name]
    server._http_json = gas_http_; fresh_()
    g_ = server._fetch_yahoo("NG=F", "1d")
    check("a future that has changed contract is measured against the new contract's own previous close", g_["meta"].get("prev") == {"t": 1798416000, "c": 3.125} and g_["c"] == [3.543, 3.444, 2.991] and seen_ == ["NG=F", "NGG27.NYM"], str((g_["meta"].get("prev"), seen_)))
    seen_.clear(); g_ = server._fetch_yahoo("NG=F", "1d")
    check("... the answer holds for that bar: the next read asks for nothing more", g_["meta"]["prev"]["c"] == 3.125 and seen_ == ["NG=F"], str(seen_))
    server._own_closes["NG=F"] = (*server._own_closes["NG=F"][:2], 0.0, 3.0); seen_.clear(); g_ = server._fetch_yahoo("NG=F", "1d")
    check("... an hour later it is asked again, from the same contract", g_["meta"]["prev"]["c"] == 3.125 and seen_ == ["NG=F", "NGG27.NYM"])
    fresh_(); server._contracts["NG=F"] = "NGF27.NYM"; g_ = server._fetch_yahoo("NG=F", "1d")
    check("... and once its newest bar is another contract's, that one is looked for", g_["meta"]["prev"]["c"] == 3.125 and server._contracts["NG=F"] == "NGG27.NYM" and seen_ == ["NG=F", "NGF27.NYM", "NGG27.NYM"], str(seen_))
    fresh_(); g_ = server._fetch_yahoo("BZ=F", "1d")
    check("... one whose name says no month is found among the next ones, the nearest first", g_["meta"].get("prev") == {"t": 1798416000, "c": 88.22} and server._contracts["BZ=F"] == "BZH27.NYM" and seen_ == ["BZ=F", "BZZ26.NYM", "BZF27.NYM", "BZG27.NYM", "BZH27.NYM"], str(seen_))
    fresh_(); g_ = server._fetch_yahoo("ES=F", "1d")
    check("... and one that has not changed is left alone", "prev" not in g_["meta"] and server._contracts["ES=F"] == "ESH27.CME")
    fresh_(); feb_, gas_["NG=F"] = gas_["NG=F"], fut_([(3.537, 3.543), (3.536, 3.444), (3.275, 3.248)], "Natural Gas Jan 27"); a_ = server._fetch_yahoo("NG=F", "1d"); gas_["NG=F"] = feb_; g_ = server._fetch_yahoo("NG=F", "1d")
    check("... what was found for January's bar does not stand for February's of the same date", "prev" not in a_["meta"] and g_["meta"].get("prev") == {"t": 1798416000, "c": 3.125}, str((a_["meta"].get("prev"), g_["meta"].get("prev"))))
    k_ = server._own_closes["NG=F"]; server._own_closes["NG=F"] = (k_[0] - 86400, k_[1], k_[2], 3.0)
    check("... nor what was found for the day before, had it opened at the same price", server._fetch_yahoo("NG=F", "1d")["meta"]["prev"]["c"] == 3.125)
    fresh_(); server._fetch_yahoo("NG=F", "1h"); server._fetch_yahoo("BZH27.NYM", "1d")
    check("... only the daily series of a continuous future asks", seen_ == ["NG=F", "BZH27.NYM"])
    fresh_(); gone_ = gas_.pop("NGG27.NYM"); g_ = server._fetch_yahoo("NG=F", "1d"); n_ = len(seen_); server._fetch_yahoo("NG=F", "1d")
    check("... when no contract has that bar the series is as it was, and that is remembered too", "prev" not in g_["meta"] and g_["c"][-1] == 2.991 and "NG=F" not in server._contracts and n_ == 8 and len(seen_) == 9 and server._lookups["until"] == 0, str((n_, len(seen_))))
    gas_["NGG27.NYM"] = gone_
    # a provider that refuses or does not answer: the bars come all the same, and it is left alone for a while
    fresh_(); sick_["*"] = lambda: http_error_(429); got_ = [server._fetch_yahoo(x, "1d") for x in ("NG=F", "BZ=F", "ES=F", "NG=F")]
    check("contract refused: one request, not seven for every future; the bars are there", seen_ == ["NG=F", "NGG27.NYM", "BZ=F", "ES=F", "NG=F"] and all(x["c"] and "prev" not in x["meta"] for x in got_) and server._lookups["refused"] == 1, str(seen_))
    sick_.clear(); server._lookups["until"] = 0.0; g_ = server._fetch_yahoo("NG=F", "1d")
    check("... and asked again after the pause", g_["meta"]["prev"]["c"] == 3.125)
    server._own_closes["NG=F"] = (*server._own_closes["NG=F"][:2], 0.0, 3.125); sick_["*"] = lambda: http_error_(429)
    check("... what was known before stands meanwhile", server._fetch_yahoo("NG=F", "1d")["meta"]["prev"]["c"] == 3.125 and server._lookups["until"] > server.time.time() and server._fetch_yahoo("NG=F", "1d")["meta"]["prev"]["c"] == 3.125)
    fresh_(); sick_["*"] = lambda: TimeoutError("timed out"); [server._fetch_yahoo(x, "1d") for x in ("NG=F", "BZ=F")]; a_ = server._lookups["until"]; server._fetch_yahoo("ES=F", "1d"); b_ = server._lookups["until"]; server._fetch_yahoo("NG=F", "1d")
    check("contracts that do not answer, or answer 503: a pause after the third in a row", a_ == 0 and b_ > server.time.time() and seen_ == ["NG=F", "NGG27.NYM", "BZ=F", "BZZ26.NYM", "ES=F", "ESH27.CME", "NG=F"], str(seen_))
    fresh_(); sick_["*"] = lambda: http_error_(503, {"chart": {"result": None, "error": {}}}); server._fetch_yahoo("NG=F", "1d"); sick_.clear(); server._fetch_yahoo("ES=F", "1d")
    check("... an answer in between starts the count again", server._lookups["failed"] == 0 and server._lookups["refused"] == 0)
    fresh_(); sick_["NGG27.NYM"] = lambda: TimeoutError("timed out")
    for n_ in ("NGG27.NYM", "NGZ26.NYM") * 3:
        try: server._contract_days("NG=F", n_)
        except Exception: pass
    check("... 'no such contract' is an answer too", server._lookups["until"] == 0 and server._lookups["failed"] == 0); sick_.clear()
    # slow: the bars do not wait for it, and its answer serves the next read
    import threading
    fresh_(); server.CONTRACT_WAIT, gate_ = 0.05, threading.Event(); sick_["NGG27.NYM"] = lambda: gate_.wait(5) and None; a_ = server.time.time(); g_ = server._fetch_yahoo("NG=F", "1d"); b_ = server.time.time() - a_
    gate_.set()
    for _ in range(200):
        if "NG=F" in server._own_closes: break
        server.time.sleep(0.01)
    seen_.clear(); h_ = server._fetch_yahoo("NG=F", "1d")
    check("a slow contract holds the bars up for a moment only, and its answer is there for the next read", b_ < 1 and "prev" not in g_["meta"] and h_["meta"].get("prev") == {"t": 1798416000, "c": 3.125} and seen_ == ["NG=F"], str((round(b_, 2), seen_)))
    seen_.clear(); server._find_own_close("NG=F", ["NGG27.NYM"], *server._own_closes["NG=F"][:2], g_["t"][-2])
    check("... a second search for it, still waiting for its turn, then asks nothing", seen_ == [])
    # a coin future over a weekend (as read on Sunday 2026-12-27): every trade since Friday evening is in Monday's bar
    sick_.clear(); fresh_()
    SUN_ = lambda hh, mi=0: int(at(2026, 12, 27, hh, mi).timestamp())
    def btc_(stamp, last): x = fut_([(47000, 47165), (47200, 49375), (49500, last)], "Bitcoin Futures Dec 26", "CME"); r = x["chart"]["result"][0]; r["timestamp"][-1] = stamp; r["meta"]["regularMarketTime"] = stamp; return x
    prox_ = [(SUN_(13, 40) + 60 * k, *([49000 + k] * 4)) for k in range(300)]
    for stamp, now_, name in ((SUN_(13, 55), SUN_(14, 5), "Sunday afternoon"), (SUN_(17, 55), SUN_(18, 5), "just after 18:00 on Sunday")):
        b_ = server.parse_chart(btc_(stamp, 49800), "BTC=F", "1d"); l_ = server.splice_live(b_, prox_, "BTC=F", "1d", "BTC", now_)
        check(f"coin future, {name}: one bar, dated Monday, its change against Thursday's close", b_["t"][-2:] == [dec24, dec24 + 4 * 86400] and l_["t"] == b_["t"] and l_["live"]["partial"] and l_["c"][-2] == 49375 and l_["c"][-1] != 49800 and l_["live"]["anchor"] == wall_ny(stamp), str((l_["t"], l_["c"], l_.get("live"))))
    fri_ = int(at(2026, 12, 18, 17, 20).timestamp()); w_ = wk_(2026, 12, 18)
    d_ = {"symbol": "BTC=F", "tf": "1d", "t": [w_ - 86400, w_], "v": [5, 5], "meta": {"tz": "America/New_York", "asof": fri_}}
    check("coin future: trades after 17:00 are still in the day's bar; another future's day is over then", server.live_anchor(d_, "1d") == (1, w_ + 17 * 3600 + 1200) and server.live_anchor({**d_, "symbol": "ES=F"}, "1d") == (1, w_ + 17 * 3600))
finally:
    server._http_json, server.CONTRACT_WAIT = real_hj2_, real_wait_; fresh_(); server._lookups.update(real_look_)
# hours
check("regular session for estimates starts at 09:30, extended hours 04:00-20:00 on weekdays", not so("NVDA", at(2026, 11, 17, 9, 27), lag=0) and so("NVDA", at(2026, 11, 17, 9, 27)) and so("NVDA", at(2026, 11, 17, 9, 30), lag=0) and server.extended_hours(at(2026, 11, 17, 4, 0)) and server.extended_hours(at(2026, 11, 17, 19, 59)) and not server.extended_hours(at(2026, 11, 17, 20, 0)) and not server.extended_hours(sat) and not server.extended_hours(at(2026, 11, 17, 3, 59)))
check("stock proxies: same-name perps plus the index and metal ETFs, no futures roots", server.STOCK_PROXY["NVDA"] == "xyz:NVDA" and server.STOCK_PROXY["SPY"] == "xyz:SP500" and server.STOCK_PROXY["QQQ"] == "xyz:XYZ100" and "CL" not in server.STOCK_PROXY and "GOLD" not in server.STOCK_PROXY and "IBM" not in server.STOCK_PROXY and len(server.STOCK_PROXY) == 42)
check("stock proxies admitted by tools/proxy_check.py on 2026-11-22 are in; its rejects are not", all(server.STOCK_PROXY.get(s) == "xyz:" + s for s in ("PLTR", "CBRS", "SKHX")) and not {"GME", "BABA", "LLY", "NFLX"} & set(server.STOCK_PROXY) and not {"NG=F", "HG=F", "6E=F", "6J=F"} & set(server.LIVE_PROXY))
try:
    server.parse_chart({"chart": {"result": None, "error": {"description": "No data found"}}}, "Z", "1d"); check("error surfaced", False)
except RuntimeError as e:
    check("error surfaced", "No data" in str(e))
check("trim keeps adj", server._trim(bd, 1).get("a") == [11.5])

# ── the snapshot build: which extended series are due, and the market summary rows ──
sys.path.insert(0, os.path.join(os.path.dirname(__file__), "..", "tools"))
import snapshot as snap
ets = lambda *a: datetime(*a, tzinfo=ET).timestamp()  # New York wall clock -> UTC seconds
mon10 = ets(2026, 11, 16, 10, 0); fri16 = ets(2026, 11, 13, 16, 0)
check("last close: Friday's from Monday morning and across the weekend", snap.last_close(mon10) == fri16 and snap.last_close(ets(2026, 11, 14, 12, 0)) == fri16 and snap.last_close(ets(2026, 11, 15, 23, 0)) == fri16)
check("last close: today's from 16:00 on, yesterday's before", snap.last_close(ets(2026, 11, 16, 16, 0)) == ets(2026, 11, 16, 16, 0) and snap.last_close(ets(2026, 11, 17, 3, 0)) == ets(2026, 11, 16, 16, 0))
check("last close: a holiday has none, and a short day's is 13:00", snap.last_close(ets(2026, 12, 25, 12, 0)) == ets(2026, 12, 24, 13, 0) and snap.last_close(ets(2026, 12, 24, 12, 0)) == ets(2026, 12, 23, 16, 0) and snap.last_close(ets(2026, 11, 27, 9, 0)) == ets(2026, 11, 25, 16, 0))
check("stock session: not on a holiday, and over soon after 13:00 on a short day", not snap.stock_session(ets(2026, 12, 25, 10, 0)) and snap.stock_session(ets(2026, 12, 24, 12, 0)) and not snap.stock_session(ets(2026, 12, 24, 15, 0)) and snap.stock_session(ets(2026, 12, 23, 15, 0)))
# what has traded overrules the clock: SPY's newest regular minute bar is from an earlier day
day_of = lambda y, m, d: date(y, m, d).toordinal() - 719163
check("session state: the newest SPY bar is today's, or unknown -> the clock and calendar stand",
      snap.session_state(ets(2026, 11, 17, 11, 0), day_of(2026, 11, 17), True, 5.0) == (True, 5.0) and snap.session_state(ets(2026, 11, 17, 11, 0), None, True, 5.0) == (True, 5.0))
check("session state: the newest SPY bar is from an earlier day -> not trading, and the last close is no later than that day's (overnight, a weekend, an unlisted closure, a short day)",
      snap.session_state(ets(2026, 11, 17, 3, 0), day_of(2026, 11, 16), False, ets(2026, 11, 16, 16, 0)) == (False, ets(2026, 11, 16, 16, 0))
      and snap.session_state(ets(2026, 11, 17, 11, 0), day_of(2026, 11, 16), True, ets(2026, 11, 16, 16, 0)) == (False, ets(2026, 11, 16, 16, 0))
      and snap.session_state(ets(2026, 11, 18, 11, 0), day_of(2026, 11, 16), True, ets(2026, 11, 17, 16, 0)) == (False, ets(2026, 11, 16, 16, 0))
      and snap.session_state(ets(2026, 12, 25, 0, 30), day_of(2026, 12, 24), False, ets(2026, 12, 24, 16, 0)) == (False, ets(2026, 12, 24, 13, 0)))
# every name the Python sources use exists: a missing import in a path the tests do not run
# (2ec3fc1 used `date` in the build without importing it, and every off-hours build crashed)
import builtins, glob, symtable
def undefined_names(path):
    top = symtable.symtable(open(path).read(), path, "exec")
    known = set(dir(builtins)) | {x.get_name() for x in top.get_symbols() if x.is_assigned() or x.is_imported() or x.is_namespace()}
    bad = set()
    def walk(t):
        for x in t.get_symbols():
            if x.is_referenced() and x.get_name() not in known and not x.get_name().startswith("__") and (t is top or x.is_global()):
                bad.add(f"{os.path.basename(path)}:{x.get_name()}")
        for c in t.get_children():
            walk(c)
    walk(top)
    return bad
root_dir = os.path.join(os.path.dirname(os.path.abspath(__file__)), "..")
undef = set().union(*(undefined_names(f) for f in sorted(glob.glob(os.path.join(root_dir, "*.py")) + glob.glob(os.path.join(root_dir, "tools", "*.py")) + glob.glob(os.path.join(root_dir, "tests", "*.py")))))
check("no Python source uses a name it never defines or imports", not undef, sorted(undef))
check("last close holds across a daylight-saving change", snap.last_close(ets(2026, 11, 2, 9, 0)) == ets(2026, 10, 30, 16, 0))
check("stock session: 09:30 until the bars settle after the close, weekdays only", snap.stock_session(mon10) and not snap.stock_session(ets(2026, 11, 16, 9, 29)) and snap.stock_session(ets(2026, 11, 16, 16, 29)) and not snap.stock_session(ets(2026, 11, 16, 16, 30)) and not snap.stock_session(ets(2026, 11, 14, 11, 0)))
inf = float("inf")
check("due: never fetched is always due", snap.due_score(None, "1d", mon10, True) == inf and snap.due_score(0, "1h", mon10, False) == inf)
check("due while trading: by age against the target (60 min daily and hourly, 30 min five-minute)", abs(snap.due_score(mon10 - 2700, "1d", mon10, True) - 0.75) < 1e-9 and abs(snap.due_score(mon10 - 2700, "1h", mon10, True) - 0.75) < 1e-9 and abs(snap.due_score(mon10 - 2700, "5m", mon10, True) - 1.5) < 1e-9)
sat = ets(2026, 11, 14, 12, 0)
check("due while shut: only a copy from before the last session settled", snap.due_score(fri16 + 1700, "1d", sat, False) >= 1 and snap.due_score(fri16 + 1900, "1d", sat, False) == 0 and snap.due_score(fri16 - 86400 * 3, "1h", sat, False) > snap.due_score(fri16 + 60, "1h", sat, False) >= 1)
check("due on a holiday: the clock says open, but nothing trades, so nothing is refetched", snap.due_score(fri16 + 3600, "1d", mon10, False) == 0)
check("due: a symbol the provider had nothing for is left alone, then asked about again", snap.due_score(-(mon10 - 3600), "1d", mon10, True) == -1 and snap.due_score(-(mon10 - 7 * 3600), "1d", mon10, True) == inf)
keys = [(s, tf) for s in ("A", "B", "C", "D", "E") for tf in ("1d", "1h")]
state = {"A|1d": mon10 - 4000, "A|1h": mon10 - 4000, "B|1d": mon10 - 2000, "B|1h": mon10 - 2000, "C|1d": mon10 - 9000, "C|1h": mon10 - 100, "D|1d": -(mon10 - 60), "D|1h": -(mon10 - 60)}
due, carry = snap.plan_refresh(state, keys, mon10, 2, True)
check("plan: missing first, then the most overdue up to the budget", due == [("E", "1d"), ("E", "1h"), ("C", "1d"), ("A", "1d")], str(due))
check("plan: everything else published is carried; the dead are in neither list", carry == [("A", "1h"), ("B", "1d"), ("B", "1h"), ("C", "1h")], str(carry))
due0, carry0 = snap.plan_refresh(state, keys, mon10, 0, True)
check("build order: refreshes of published series go before new ones, each in plan order", snap.published_first(due, state) == [("C", "1d"), ("A", "1d"), ("E", "1d"), ("E", "1h")] and snap.published_first([("D", "1d"), ("A", "1h")], state) == [("A", "1h"), ("D", "1d")])
check("plan: with no budget only the missing are fetched", due0 == [("E", "1d"), ("E", "1h")] and len(carry0) == 6)
dueS, carryS = snap.plan_refresh({k: fri16 + 3600 for k in ("A|1d", "A|1h")}, keys[:2], sat, 99, False)
check("plan: nothing is due at the weekend once the close is in", dueS == [] and carryS == keys[:2])
days = [20000 + i for i in range(500) if (20000 + i) % 7 not in (2, 3)]
pd_ = {"t": [d * 86400 for d in days], "c": [10 + 0.01 * i for i in range(len(days))], "v": [1000 + i for i in range(len(days))], "fetched": 42, "meta": {"type": "EQUITY"}}
row = snap.pack_row(pd_)
check("pack row: a year of closes as day gaps", row["d0"] + sum(row["dd"]) == days[-1] and len(row["c"]) == len(row["dd"]) + 1 and row["c"][-1] == pd_["c"][-1] and row["d0"] >= days[-1] - 375 and days[len(days) - len(row["c"]) - 1] < days[-1] - 375 and row["f"] == 42)
nn = len(days); want = sum(pd_["c"][i] * pd_["v"][i] for i in range(nn - 21, nn - 1)) / 20
check("pack row: dollar volume of the 20 bars before the newest", row["dv"] == int(want + 0.5))
roll_ = lambda t: {**pd_, "meta": {"type": "FUTURE", "prev": {"t": t, "c": 12.5}}}
check("pack row: the close a future's newest bar is measured against goes with it, one kept for another bar does not", snap.pack_row(roll_(pd_["t"][-1]))["pv"] == 12.5 and "pv" not in snap.pack_row(roll_(pd_["t"][-2])) and "pv" not in snap.pack_row(pd_))
check("pack row: a one-bar series does not divide by zero", snap.pack_row({"t": [86400], "c": [5.0], "v": [9], "meta": {"type": "ETF"}})["dv"] == 0)
check("pack row: crypto volume is already dollars; indexes, futures and currencies have no dollar figure", snap.pack_row({**pd_, "meta": {"type": "CRYPTOCURRENCY"}})["dv"] == int(sum(pd_["v"][nn - 21:nn - 1]) / 20 + 0.5) and all(snap.pack_row({**pd_, "meta": {"type": k}})["dv"] == 0 for k in ("INDEX", "FUTURE", "CURRENCY", "")) and snap.pack_row({k: pd_[k] for k in "tcv"})["dv"] == 0)
thu = ets(2026, 11, 26, 16, 7); wed16 = ets(2026, 11, 25, 16, 0)
check("due on a holiday afternoon: the calendar knows the last session was yesterday's; a closure it does not know is given",
      snap.due_score(wed16 + 3600, "1d", thu, False) == 0 and snap.due_score(wed16 + 600, "1d", thu, False) >= 1 and snap.due_score(wed16 + 3600, "1d", thu, False, wed16) == 0
      and snap.due_score(wed16 - 86400 + 3600, "1d", thu, False, wed16 - 86400) == 0 and snap.due_score(wed16 - 86400 + 3600, "1d", thu, False) >= 1)
check("plan passes the last session's close through", snap.plan_refresh({"A|1d": wed16 + 3600, "A|1h": wed16 + 3600}, keys[:2], thu, 99, False, wed16)[0] == [])
# joining a month of fresh daily bars onto the carried history
def dser(days, closes, adj=None, fetched=0):
    d = {"symbol": "X", "tf": "1d", "t": [x * 86400 for x in days], "o": list(closes), "h": list(closes), "l": list(closes), "c": list(closes), "v": [100] * len(days), "meta": {"type": "EQUITY"}, "fetched": fetched}
    if adj: d["a"] = adj
    return d
old = dser(range(100, 140), [10 + i for i in range(40)], fetched=5)
new = dser(range(118, 142), [10 + i for i in range(18, 39)] + [48.5, 50, 51], fetched=9)   # day 139 was still forming: restated
j = snap.join_series(old, new)
check("join: history before the window kept, the window taken from the fresh fetch", j is not None and j["t"][0] == 100 * 86400 and j["t"][-1] == 141 * 86400 and len(j["t"]) == 42 and j["c"][39] == 48.5 and j["c"][17] == 27 and j["fetched"] == 9 and "a" not in j)
check("join: remembers when the history was last fetched whole", j["full"] == 5 and snap.join_series({**old, "full": 3}, new)["full"] == 3)
split = dser(range(118, 142), [(10 + i) / 2 for i in range(18, 39)] + [24, 25, 25.5])
check("join: a split (every shared close restated) means fetch it whole", snap.join_series(old, split) is None)
divd = dser(range(118, 142), [10 + i for i in range(18, 39)] + [48.5, 50, 51], adj=[(10 + i) * 0.99 for i in range(18, 39)] + [48.5, 50, 51])
check("join: a dividend (adjustment restated) means fetch it whole", snap.join_series(old, divd) is None)
_k = len(new["t"]) // 2; _off = {**old, "c": [c * 1.0005 if t == new["t"][_k] else c for t, c in zip(old["t"], old["c"])]}; _off.pop("a", None)
_new = {k: v for k, v in new.items() if k != "a"}
check("join: a day put together from hourly bars may differ from the provider's own; the provider's is kept", new["t"][_k] in old["t"][:-1] and snap.join_series(_off, _new) is None
      and (lambda x: x is not None and x["c"][x["t"].index(new["t"][_k])] == new["c"][_k] and "rebuilt" not in x["meta"])(snap.join_series({**_off, "meta": {**_off.get("meta", {}), "rebuilt": [new["t"][_k]]}}, _new)))
check("join: ... whichever side names it", snap.join_series(_off, {**_new, "meta": {**_new["meta"], "rebuilt": [new["t"][_k]]}}) is not None)
check("join: needs three shared days, and both sides", snap.join_series(old, dser(range(138, 145), [48, 49, 50, 51, 52, 53, 54])) is None and snap.join_series(dser([], []), new) is None and snap.join_series(old, dser([], [])) is None)
oldadj = dser(range(100, 140), [10 + i for i in range(40)], adj=[(10 + i) * 0.98 for i in range(10)] + [10 + i for i in range(10, 40)])
ja = snap.join_series(oldadj, new)
check("join: an adjusted column from before the window is carried, fresh bars are their own", ja is not None and ja["a"][0] == 10 * 0.98 and ja["a"][-1] == 51 and len(ja["a"]) == len(ja["c"]))
import make_universe as mu, tempfile, json
with tempfile.TemporaryDirectory() as tdir:
    pth = os.path.join(tdir, "etf.json")
    json.dump({"data": {"data": {"rows": [{"symbol": "QVAL", "companyName": "Alpha Architect U.S. Quantitative Value ETF"}, {"symbol": "DXJ", "companyName": "WisdomTree Japan Hedged Equity Fund"},
               {"symbol": "TAIL", "companyName": "Cambria Tail Risk ETF"}, {"symbol": "SPY", "companyName": "SPDR S&P 500 ETF Trust"}, {"symbol": "WT^X", "companyName": "WisdomTree odd listing"},
               {"symbol": "XLK", "companyName": "Technology Select Sector SPDR Fund"}, {"symbol": "VGT", "companyName": "Vanguard Information Technology ETF"},
               {"symbol": "ARKK", "companyName": "ARK Innovation ETF"}, {"symbol": "PARK", "companyName": "Benchmark Park Fund"}, {"symbol": "JEPI", "companyName": "JPMorgan Equity Premium Income ETF"}]}}}, open(pth, "w"))
    fam = mu.families_from(pth)
check("fund families: every fund named for the issuer, odd listings and look-alike names left out", fam == {"WisdomTree": ["DXJ"], "Cambria": ["TAIL"], "Alpha Architect": ["QVAL"], "Vanguard": ["VGT"], "SPDR": ["SPY", "XLK"], "ARK": ["ARKK"], "JPMorgan": ["JEPI"]}, str(fam))
check("world sectors map onto the GICS names, unknown ones stay blank", [mu.SECTORS[mu.sector_of(x)] if mu.sector_of(x) >= 0 else None for x in ("Banks", "Electric Machinery", "Electric Power", "Real Estate Investment Trusts", "Oil & Gas Producers", "Pharmaceuticals and Biotechnology", "Industrial Transportation", "Food Producers", "Services")]
      == ["Financials", "Information Technology", "Utilities", "Real Estate", "Energy", "Health Care", "Industrials", "Consumer Staples", None])
eq = {**pd_, "meta": {"type": "EQUITY", "currency": "JPY"}}
fx = {"JPY": 1 / 150, "GBP": 1.25}
check("pack row: another currency is converted to dollars, pence as hundredths of a pound, and left blank without a rate",
      abs(snap.pack_row(eq, fx)["dv"] - int(want / 150 + 0.5)) <= 1 and abs(snap.pack_row({**pd_, "meta": {"type": "EQUITY", "currency": "GBp"}}, fx)["dv"] - int(want * 1.25 / 100 + 0.5)) <= 1
      and snap.pack_row(eq)["dv"] == 0 and snap.pack_row({**pd_, "meta": {"type": "EQUITY", "currency": "SEK"}}, fx)["dv"] == 0 and snap.pack_row({**pd_, "meta": {"type": "EQUITY", "currency": "USD"}}, fx)["dv"] == int(want + 0.5))
check("coins and world stocks have tiers of their own, apart from the others", not set(snap.CRYPTO) & (set(snap.CORE) | set(snap.EXTENDED) | set(snap.BROAD)) and set(snap.MKT_OF) <= set(snap.BROAD) and len(snap.CRYPTO) > 50 and len(snap.MKT_OF) > 800 and all(c in snap.FX_PAIRS for c in ("JPY", "GBP", "EUR", "HKD", "SEK", "AUD", "CAD", "INR", "CHF")) and all(p in snap.CORE for p, _ in snap.FX_PAIRS.values()))
check("the first fund families are published at every extended timeframe", {"QVAL", "IVAL", "TAIL", "SYLD", "DXJ", "USFR", "BOXX"} <= set(snap.EXTENDED) and all(len(snap.UNIVERSE["families"][k]) >= 10 for k in mu.FULL_FAMILIES))
fam_all = {s for v in snap.UNIVERSE["families"].values() for s in v}
check("Vanguard and the other big issuers have lists; their busiest funds get five-minute bars, the rest daily and hourly",
      {"Vanguard", "iShares", "SPDR", "Schwab", "Invesco"} <= set(snap.UNIVERSE["families"]) and {"VGT", "VYM", "VHT", "VT"} <= set(snap.EXTENDED) | set(snap.CORE)
      and len(snap.UNIVERSE["families"]["Vanguard"]) >= 90 and len(fam_all & (set(snap.CORE) | set(snap.EXTENDED) | set(snap.BROAD))) >= 0.85 * len(fam_all))
check("broad tier: daily and hourly, disjoint from the others, refreshed less often", not set(snap.BROAD) & (set(snap.CORE) | set(snap.EXTENDED)) and len(snap.BROAD) > 1000 and list(snap.BROAD_KEEP) == ["1d", "1h", "5m", "1m"] and snap.due_score(mon10 - 2700, "1d", mon10, True, None, snap.BROAD_TARGET) == 0.5)
check("the two tiers do not overlap, and every proxied symbol is core", not set(snap.CORE) & set(snap.EXTENDED) and set(server.LIVE_PROXY) | set(server.STOCK_PROXY) <= set(snap.CORE) and len(snap.EXTENDED) > 350)
# cache housekeeping
import tempfile
with tempfile.TemporaryDirectory() as tdir:
    T0 = 2_000_000_000
    for i, (age_days, kb) in enumerate([(30, 10), (20, 10), (5, 300), (3, 300), (1, 300), (0, 100)]):
        p = os.path.join(tdir, "1d" if i % 2 else "5m", f"S{i}.json"); os.makedirs(os.path.dirname(p), exist_ok=True)
        with open(p, "wb") as f: f.write(b"x" * kb * 1024)
        os.utime(p, (T0 - age_days * 86400, T0 - age_days * 86400))
    n, b = server.prune_cache(tdir, max_bytes=10 ** 9, max_age=14 * 86400, now=T0)
    check("cache prune: drops series unused for two weeks, keeps the rest", n == 2 and b == 20 * 1024 and not os.path.exists(os.path.join(tdir, "5m", "S0.json")) and os.path.exists(os.path.join(tdir, "5m", "S2.json")))
    n, b = server.prune_cache(tdir, max_bytes=700 * 1024, max_age=14 * 86400, now=T0)
    check("cache prune: over the size cap, the oldest go first until it fits", n == 1 and not os.path.exists(os.path.join(tdir, "5m", "S2.json")) and os.path.exists(os.path.join(tdir, "1d", "S3.json")) and os.path.exists(os.path.join(tdir, "1d", "S5.json")))
    check("cache prune: an empty or missing folder is fine", server.prune_cache(os.path.join(tdir, "none"), now=T0) == (0, 0))
check("cache lives outside the repository (which may sit in a synced folder)", not os.path.abspath(server.CACHE).startswith(os.path.abspath(server.ROOT)))
# ── Prometheus metrics ──
import re, threading, urllib.request, urllib.error, io
import metrics as M
def parse_exposition(text):
    """A strict reading of the text format: every sample belongs to a declared family, names and
    labels are well formed, histograms are cumulative and end at +Inf = _count."""
    fams, samples, errs = {}, [], []
    for ln in text.splitlines():
        if not ln:
            continue
        m = re.fullmatch(r"# (HELP|TYPE) ([a-zA-Z_:][a-zA-Z0-9_:]*) (.+)", ln)
        if m:
            if m.group(1) == "TYPE": fams[m.group(2)] = m.group(3)
            continue
        m = re.fullmatch(r'([a-zA-Z_:][a-zA-Z0-9_:]*)(\{(?:[a-zA-Z_][a-zA-Z0-9_]*="(?:[^"\\\n]|\\.)*"(?:,[a-zA-Z_][a-zA-Z0-9_]*="(?:[^"\\\n]|\\.)*")*)\})? (\S+)', ln)
        if not m: errs.append("bad line: " + ln); continue
        name, labels, val = m.group(1), m.group(2) or "", m.group(3)
        base = re.sub(r"_(bucket|sum|count)$", "", name) if re.sub(r"_(bucket|sum|count)$", "", name) in fams and fams[re.sub(r"_(bucket|sum|count)$", "", name)] == "histogram" else name
        if base not in fams: errs.append("undeclared: " + name)
        try: float(val.replace("+Inf", "inf").replace("NaN", "nan"))
        except ValueError: errs.append("bad value: " + ln)
        samples.append((name, labels, val))
    for fam, kind in fams.items():
        if kind != "histogram": continue
        series = {}
        for name, labels, val in samples:
            if name == fam + "_bucket":
                key = re.sub(r',?le="[^"]*"', "", labels); series.setdefault(key, []).append(float(val))
        for key, vals in series.items():
            cnt = [float(v) for n, l, v in samples if n == fam + "_count" and l == (key if key != "{}" else "")]
            if vals != sorted(vals) or not cnt or vals[-1] != cnt[0]: errs.append(f"histogram {fam}{key} not cumulative or +Inf != count")
    return fams, samples, errs
h = M.Histogram("t_seconds", "test", ("route",), buckets=(0.1, 1.0))
for v in (0.05, 0.5, 0.5, 3): h.observe(v, route='a"b\\c')
text = "\n".join(h.head() + h.lines()) + "\n"
f_, smp, errs = parse_exposition(text)
check("metrics: histogram buckets are cumulative, +Inf and count agree, sum adds up", not errs and [v for n, l, v in smp if n == "t_seconds_bucket"] == ["1", "3", "4"] and ("t_seconds_sum", '{route="a\\"b\\\\c"}', "4.05") in smp, str(errs or smp))
c = M.Counter("t_total", "test", ("x",))
try: c.inc(-1, x="a"); neg = False
except ValueError: neg = True
try: c.inc(x="a", y="b"); bad = False
except ValueError: bad = True
check("metrics: counters refuse to go down and refuse unknown labels", neg and bad)
# provider outcomes, with the network faked
real = server._request
def fake(exc):
    def f(*a, **k): raise exc
    return f
before = dict(server.M_UP.values)
for exc in (urllib.error.HTTPError("https://query1.finance.yahoo.com/x", 429, "Too Many", {}, io.BytesIO(b"")), TimeoutError("timed out"), urllib.error.URLError("no route")):
    server._request = fake(exc)
    try: server._http_json("https://query1.finance.yahoo.com/v8/finance/chart/X")
    except Exception: pass
server._request = real
grew = {k: server.M_UP.values.get(k, 0) - before.get(k, 0) for k in server.M_UP.values}
check("metrics: provider failures are counted by kind and the error still reaches the caller", grew.get(("yahoo", "throttled")) == 1 and grew.get(("yahoo", "timeout")) == 1 and grew.get(("yahoo", "network_error")) == 1, str(grew))
# the provider's own "no data" answers (an error status with a JSON document) are answers, not failures
before = dict(server.M_UP.values)
nodata = lambda: urllib.error.HTTPError("https://query1.finance.yahoo.com/x", 404, "Not Found", {}, io.BytesIO(json.dumps({"chart": {"result": None, "error": {"code": "Not Found", "description": "No data found, symbol may be delisted"}}}).encode()))
server._request = fake(nodata()); msg404 = ""
try: server._fetch_yahoo("GONE", "1d")
except Exception as e: msg404 = str(e)
server._request = fake(urllib.error.HTTPError("https://query1.finance.yahoo.com/x", 502, "Bad Gateway", {}, io.BytesIO(b"<html>bad gateway</html>"))); msg502 = ""
try: server._fetch_yahoo("X", "1d")
except Exception as e: msg502 = str(e)
server._request = real
grew = {k: server.M_UP.values.get(k, 0) - before.get(k, 0) for k in server.M_UP.values}
server._request = fake(urllib.error.HTTPError("https://query1.finance.yahoo.com/x", 503, "Unavailable", {}, io.BytesIO(json.dumps({"chart": {"result": None, "error": {"code": "Internal Server Error"}}}).encode())))
try: server._fetch_yahoo("X", "1d")
except Exception: pass
server._request = fake(urllib.error.HTTPError("https://query1.finance.yahoo.com/x", 401, "Unauthorized", {}, io.BytesIO(json.dumps({"finance": {"error": {"code": "Unauthorized"}}}).encode()))); msg401 = ""
try: server._fetch_yahoo("X", "1d")
except Exception as e: msg401 = str(e)
server._request = real
grew = {k: server.M_UP.values.get(k, 0) - before.get(k, 0) for k in server.M_UP.values}
check("metrics: a 'no such symbol' answer counts as no_data and its message reaches the caller; a server error is an http_error even with a chart body; a non-chart document is an error",
      grew.get(("yahoo", "no_data")) == 1 and grew.get(("yahoo", "http_error")) == 3 and "delisted" in msg404 and msg502 == "HTTP 502 from data provider" and msg401 == "HTTP 401 from data provider", str((grew, msg404, msg502, msg401)))
# ── connections to the providers ──
import gzip as gz_, http.client as hc_
class FakeConn:
    made, script = [], []
    def __init__(self, host, timeout=None): self.n = 0; self.closed = False; FakeConn.made.append(self)
    def request(self, method, target, body, headers): self.n += 1; self.asked = (method, target, body, headers)
    def getresponse(self):
        step = FakeConn.script.pop(0)
        if isinstance(step, Exception): raise step
        status, raw, enc, close = step
        class R:
            will_close, headers, reason = close, {}, "x"
            def read(self): return raw
            def getheader(self, k): return enc if k == "Content-Encoding" else None
        R.status = status
        return R()
    def close(self): self.closed = True
real_conn, real_px, real_open = hc_.HTTPSConnection, urllib.request.getproxies, urllib.request.urlopen
hc_.HTTPSConnection, urllib.request.getproxies = FakeConn, lambda: {}
server._conns.clear()
ask_ = lambda body=None: server._request("https://h.test/a?b=1", body, {"X": "y"})
OK_ = (200, b"plain", None, False)
try:
    FakeConn.script[:] = [(200, gz_.compress(b"packed"), "gzip", False), OK_]
    r1_, r2_ = ask_(), ask_(b"q")
    check("providers: answers are asked for compressed and unpacked; the connection is used again",
          (r1_, r2_) == (b"packed", b"plain") and len(FakeConn.made) == 1 and FakeConn.made[0].asked[:3] == ("POST", "/a?b=1", b"q") and FakeConn.made[0].asked[3] == {"X": "y", "Accept-Encoding": "gzip"})
    FakeConn.script[:] = [hc_.RemoteDisconnected("gone"), OK_]
    check("providers: a kept connection the far end closed is replaced, unseen", ask_() == b"plain" and len(FakeConn.made) == 2 and FakeConn.made[0].closed)
    import ssl as ssl_
    FakeConn.script[:] = [ssl_.SSLError("[SYS] unknown error"), OK_]
    check("providers: ... also when Python reports it as an SSL error", ask_() == b"plain" and len(FakeConn.made) == 3)
    FakeConn.script[:] = [TimeoutError("timed out")]
    try: ask_(); got_ = "answered"
    except TimeoutError: got_ = "timeout"
    FakeConn.script[:] = [hc_.RemoteDisconnected("gone")]
    try: ask_(); got2_ = "answered"
    except hc_.RemoteDisconnected: got2_ = "refused"
    check("providers: a timeout is not asked again, nor is a refusal on a new connection; neither connection is kept", (got_, got2_) == ("timeout", "refused") and not server._conns["h.test"] and len(FakeConn.made) == 4)
    FakeConn.script[:] = [(404, gz_.compress(b'{"chart":{}}'), "gzip", False), OK_]
    try: ask_(); doc_ = None
    except urllib.error.HTTPError as e: doc_ = (e.code, e.read())
    check("providers: an error status raises with its unpacked document, and the connection stays usable", doc_ == (404, b'{"chart":{}}') and ask_() == b"plain" and len(FakeConn.made) == 5)
    server._conns["h.test"] = [(c_, t_ - server.KEEP_IDLE - 1) for c_, t_ in server._conns["h.test"]]
    FakeConn.script[:] = [(200, b"last", None, True)]
    check("providers: a connection idle too long is not tried, and one the provider closes is not kept", ask_() == b"last" and FakeConn.made[4].closed and len(FakeConn.made) == 6 and not server._conns["h.test"])
    urllib.request.getproxies = lambda: {"https": "http://p"}
    urllib.request.urlopen = lambda req, timeout=None: io.BytesIO(b"via proxy")
    check("providers: behind a proxy urllib does the asking", ask_() == b"via proxy" and len(FakeConn.made) == 6)
finally:
    hc_.HTTPSConnection, urllib.request.getproxies, urllib.request.urlopen = real_conn, real_px, real_open
    server._conns.clear()
# ── how much of the live market is read, and how often ──
import random
real_hl, asks_ = server._hl_candles, []
now_ = int(time.time()); walk_, px_ = {}, 100.0
rnd_ = random.Random(7)
for t_ in range((now_ // 60 - 4200) * 60, now_ + 1, 60):
    px_ *= 1 + rnd_.gauss(0, 4e-4); walk_[t_] = px_
def hl_fake(coin, interval, a, b):
    asks_.append((coin, a, b)); time.sleep(0.02)
    return [{"t": t * 1000, "o": p, "h": p, "l": p, "c": p} for t, p in walk_.items() if a <= t <= b][:5000]
server._hl_candles = hl_fake
try:
    from concurrent.futures import ThreadPoolExecutor as TP_
    with TP_(6) as e_: got_ = list(e_.map(lambda _: server.proxy_minutes("xyz:SHARED", now_ - 7200), range(6)))
    check("one download however many charts need a market at once", len(asks_) == 1 and all(g_ == got_[0] for g_ in got_), str(len(asks_)))
    # a daily bar's price over a weekend: from the two ends, the same as from the whole path
    wall_ = server._wall_fn("America/New_York"); same_ = []
    for back_ in (62 * 3600, 30 * 3600, 5 * 3600):
        last_ = (now_ - back_) // 60 * 60; w_ = wall_(last_)
        day_ = {"symbol": "NVDA", "tf": "1d", "t": [w_ - 20 * 3600], "o": [1], "h": [1], "l": [1], "c": [99.0], "v": [1], "meta": {"tz": "America/New_York", "type": "EQUITY"}, "fetched": 0}
        ext_ = {k: [v_] for k, v_ in zip("tohlcv", (w_ - 60, 100, 100, 100, 100.0, 5))}
        server._proxy_ends.clear(); asks_.clear()
        ends_ = server.proxy_ends("xyz:ENDS", last_); n_ = len(asks_)
        whole_ = [server._hl_row(c) for c in hl_fake("x", "1m", last_ - 600, now_ + 60)]
        a_, b_ = (server.splice_ext(day_, ext_, p_, "1d", "xyz:ENDS", now_)["live"] for p_ in (ends_, whole_))
        same_.append(a_ == b_ and a_["isEst"] and "ratio" in a_ and n_ == 2 and len(ends_) < 60 < len(whole_))
    check("a daily chart's live price from the two ends of the path equals the one from all of it", all(same_), str(same_))
    n_ = len(asks_); server.proxy_ends("xyz:ENDS", last_)
    check("... and the ends are kept for the next caller", len(asks_) == n_)
    asks_.clear(); server.proxy_ends("xyz:NEAR", now_ - 1200)
    check("a recent print: one request for the whole path", [round(a - now_, -1) for _, a, _ in asks_] == [-1800], str(asks_))
    asks_.clear(); held_ = {t: p for t, p in walk_.items() if t > now_ - 3600}
    for t_ in held_: walk_.pop(t_)
    r_ = server.proxy_ends("xyz:QUIET", now_ - 30 * 3600); walk_.update(held_)
    check("nothing traded in the last half hour: the whole path is read", len(r_) > 1500)
finally:
    server._hl_candles = real_hl
    for d_ in (server._proxy_cache, server._proxy_asked, server._proxy_ends):
        for k_ in [k for k in d_ if str(k[0] if isinstance(k, tuple) else k) in ("xyz:SHARED", "xyz:ENDS", "xyz:NEAR", "xyz:QUIET")]: d_.pop(k_)
# Hyperliquid over its allowance
real_hj_, real_wait_ = server._http_json, server.HL_RETRY
try:
    server.HL_RETRY = 0; hits_ = []
    err_ = lambda code: urllib.error.HTTPError("https://api.hyperliquid.xyz/info", code, "no", {}, io.BytesIO(b""))
    def hj_(plan):
        def f(u, p=None):
            hits_.append(1); s_ = plan.pop(0) if plan else 429
            if isinstance(s_, int): raise err_(s_)
            return s_
        hits_.clear(); server._http_json = f
    def code_(fn):
        try: return fn()
        except urllib.error.HTTPError as e: return e.code
    hj_([429, [{"t": 60000, "o": 1, "h": 1, "l": 1, "c": 1}]]); a_ = len(server._hl_candles("xyz:T", "1m", 0, 60)), len(hits_)
    hj_([429, 429]); b_ = code_(lambda: server._hl_candles("xyz:T", "1m", 0, 60)), len(hits_)
    hj_([500]); c_ = code_(lambda: server._hl_candles("xyz:T", "1m", 0, 60)), len(hits_)
    check("Hyperliquid throttling: asked once more, and only for that", (a_, b_, c_) == ((1, 2), (429, 2), (500, 1)), str((a_, b_, c_)))
    server._proxy_failed.clear(); hj_([]); server.HL_RETRY = 0.05
    from concurrent.futures import ThreadPoolExecutor as TP2_
    with TP2_(6) as e_: many_ = list(e_.map(lambda _: code_(lambda: server.proxy_minutes("xyz:T", 10)), range(6)))
    one_ = len(hits_); server._proxy_failed["xyz:T"] = (time.time() - server.HL_PAUSE - 1, server._proxy_failed["xyz:T"][1]); code_(lambda: server.proxy_minutes("xyz:T", 10))
    check("... a failed read is made once for every chart that wanted it, and again after a pause", many_ == [429] * 6 and one_ == 2 and len(hits_) == 4, str((many_, one_, len(hits_))))
    server.HL_RETRY = 0; server._proxy_failed.clear()
    row_ = [(int(time.time()) - 60, 1.0, 1.0, 1.0, 1.0)]; res_ = []
    for age_ in (60, 300):
        server._proxy_cache["xyz:T"] = (time.time() - age_, 0, row_); server._proxy_ends[("xyz:T", "tail")] = (time.time() - age_, row_)
        server._proxy_failed.clear(); hj_([]); res_ += [code_(lambda: server.proxy_minutes("xyz:T", 10)), code_(lambda: server.proxy_tail("xyz:T"))]
    check("... and still refused: minutes read in the last two minutes stand in, older ones do not", res_ == [row_, row_, 429, 429], str(res_))
finally:
    server._http_json, server.HL_RETRY = real_hj_, real_wait_
    server._proxy_failed.clear(); server._proxy_cache.pop("xyz:T", None); server._proxy_asked.pop("xyz:T", None); server._proxy_ends.pop(("xyz:T", "tail"), None)
# warm asks for what add_live will, and nothing else
class Side_:
    def __init__(self): self.jobs = []
    def submit(self, f, fn, *a): self.jobs.append((fn.__name__, a[0]))
real_side, real_open_ = server._side, server.session_open
try:
    real_ext_, server.extended_hours = server.extended_hours, lambda *a: False
    def warmed(sym, tf, is_open):
        server._side, server.session_open = Side_(), lambda *a, **k: is_open
        server.warm(sym, tf); return sorted(server._side.jobs)
    check("warm: a stock's official days, a shut one's extended prints and proxy, a trading future's minutes and proxy, otherwise nothing",
          warmed("nvda", "5m", False) == [("get_bars", "NVDA"), ("get_bars", "NVDA"), ("proxy_minutes", "xyz:NVDA")] and warmed("NVDA", "1d", False) == [("get_bars", "NVDA"), ("proxy_tail", "xyz:NVDA")] and warmed("NVDA", "5m", True) == [("get_bars", "NVDA")] and warmed("^GSPC", "5m", True) == []
          and warmed("NQ=F", "5m", True) == [("get_bars", "NQ=F"), ("proxy_minutes", "xyz:XYZ100")] and warmed("NQ=F", "1m", True) == [("proxy_minutes", "xyz:XYZ100")] and warmed("NQ=F", "5m", False) == [] and warmed("KO", "5m", False) == [("get_bars", "KO")] and warmed("KO", "1d", False) == [])
finally:
    server._side, server.session_open, server.extended_hours = real_side, real_open_, real_ext_
lc_ = lambda *a: datetime.fromtimestamp(server.us_last_close(at(*a).timestamp()), server.ET).strftime("%m-%d %H:%M")
check("last close: over a holiday weekend after a short day, on the day itself, and across a clock change",
      lc_(2026, 12, 26, 12, 0) == "12-24 13:00" and lc_(2026, 12, 23, 15, 59) == "12-22 16:00" and lc_(2026, 12, 23, 16, 0) == "12-23 16:00" and lc_(2026, 3, 8, 12, 0) == "03-06 16:00", lc_(2026, 12, 26, 12, 0))
# the proxy gauge shows only proxies read lately
server._proxy_cache["xyz:OLD"] = (time.time() - 3600, 0, [[time.time() - 3600, 1, 1, 1, 1]]); server._proxy_asked["xyz:OLD"] = time.time() - 3600
server._proxy_cache["xyz:DEAD"] = (time.time() - 3600, 0, [[time.time() - 3600, 1, 1, 1, 1]]); server._proxy_asked["xyz:DEAD"] = time.time() - 15
server._collect()
coins = {k[0] for k in server.M_PROXY.values}
check("metrics: a proxy nobody asks for any more is not reported; one still asked for whose source stopped answering is, and keeps ageing",
      "xyz:DEAD" in coins and "xyz:OLD" not in coins and server.M_PROXY.values[("xyz:DEAD",)] > 3000, str(coins))
for k_ in ("xyz:OLD", "xyz:DEAD"): server._proxy_cache.pop(k_); server._proxy_asked.pop(k_)
# the endpoint, on a real local server
srv = server.Server(("127.0.0.1", 0), server.Handler); port = srv.server_address[1]
threading.Thread(target=srv.serve_forever, daemon=True).start()
# straight to the local server: the default opener would send 127.0.0.1 through http_proxy / HTTP_PROXY if one is set
_direct = urllib.request.build_opener(urllib.request.ProxyHandler({}))
get = lambda path: _direct.open(f"http://127.0.0.1:{port}{path}", timeout=5)
get("/api/health").read()
try: get("/api/nope")
except urllib.error.HTTPError as e: e.read()
r = get("/metrics"); body = r.read().decode(); ctype = r.headers.get("Content-Type")
# a page closed while its bars are on their way; and a provider that hangs up on the server
import io, socket, struct
bars_real, err_real, answered = server.get_bars, sys.stderr, lambda: {k[1]: v for k, v in server.M_HTTP.values.items() if k[0] == "bars"}
arrived, closed = threading.Event(), threading.Event()
def slow(sym, tf): arrived.set(); closed.wait(5); return {"symbol": sym, "tf": tf, "t": list(range(10 ** 6)), "meta": {}}
def cut_off(sym, tf): raise ConnectionResetError(54, "Connection reset by peer")
before = dict(answered()); sys.stderr = io.StringIO()
try:
    server.get_bars = slow; sock = socket.create_connection(("127.0.0.1", port), timeout=5)
    sock.sendall(b"GET /api/bars?symbol=GONE&tf=1d&live=0 HTTP/1.1\r\nHost: x\r\n\r\n"); arrived.wait(5)
    sock.setsockopt(socket.SOL_SOCKET, socket.SO_LINGER, struct.pack("ii", 1, 0)); sock.close(); closed.set()
    for _ in range(500):
        if answered() != before: break
        time.sleep(0.01)
    time.sleep(0.1); left, said = dict(answered()), sys.stderr.getvalue()
    server.get_bars = cut_off
    try: get("/api/bars?symbol=CUT&tf=1d&live=0"); told = None
    except urllib.error.HTTPError as e: told = (e.code, json.loads(e.read()))
finally:
    server.get_bars, sys.stderr = bars_real, err_real
srv.shutdown()
check("a page closed before its answer is out: no error dump, and no 502 in the log or the metrics", "Traceback" not in said and " 502 " not in said and left != before and {k: v for k, v in left.items() if str(k) == "502"} == {k: v for k, v in before.items() if str(k) == "502"}, said[:300] + str((before, left)))
check("... while a provider that hangs up is still answered with what happened", told is not None and told[0] == 502 and "reset" in told[1]["error"], str(told))
fams, smp, errs = parse_exposition(body)
names = {n for n, _, _ in smp}
check("metrics endpoint: valid exposition format with the right content type", not errs and ctype.startswith("text/plain; version=0.0.4"), str(errs[:3]) + " " + str(ctype))
check("metrics endpoint: requests are counted by route and status", ("meridian_http_requests_total", '{route="health",code="200"}', "1") in smp and ("meridian_http_requests_total", '{route="unknown_api",code="404"}', "1") in smp, str([x for x in smp if x[0] == "meridian_http_requests_total"]))
check("metrics endpoint: the families an alert rule reads are all there", {"meridian_upstream_requests_total", "meridian_http_request_duration_seconds_bucket", "meridian_cache_disk_bytes", "meridian_build_info", "meridian_start_time_seconds", "meridian_threads"} <= names and {"meridian_proxy_last_candle_age_seconds", "meridian_live_anchor_age_seconds", "meridian_cache_lookups_total", "meridian_live_fill_total"} <= set(fams), str(sorted(names))[:300])
# the published file format
ser = {"symbol": "S", "tf": "1d", "t": [86400 * d for d in (100, 101, 104, 105, 106)], "o": [1, 2, 3, 4, 5], "h": [1, 2, 3, 4, 5], "l": [1, 2, 3, 4, 5], "c": [10.0, 11.0, 12.0, 13.0, 14.0], "v": [5] * 5, "a": [9.9, 10.89, 11.88, 13.0, 14.0], "meta": {}, "fetched": 7}
enc = snap.encode_series(ser); dec = snap.decode_series(json.loads(json.dumps(enc)))
check("format: bar times as gaps in days, adjustment as factor runs, decoded exactly where it can be", enc["t0"] == 8640000 and enc["dt"] == [1, 3, 1, 1] and "t" not in enc and enc["af"] == [[0, 0.99], [3, 1.0]] and dec["t"] == ser["t"] and all(abs(x - y) <= 2e-5 * y for x, y in zip(dec["a"], ser["a"])) and dec["fetched"] == 7 and snap.encode_series(dec) == enc)
odd = {**ser, "tf": "1h", "t": [0, 3600, 5400, 9000, 12600]}
eo = snap.encode_series(odd)
check("format: hourly bars on a half-hour grid (a 9:30 open) use half-hour steps, exactly", eo["step"] == 1800 and eo["dt"] == [2, 1, 2, 2] and snap.decode_series(eo)["t"] == odd["t"])
ragged = {**ser, "tf": "1h", "t": [0, 3600, 3661, 7200, 10800]}
check("format: times off any grid still round-trip (one-second steps)", snap.encode_series(ragged)["step"] == 1 and snap.decode_series(snap.encode_series(ragged))["t"] == ragged["t"])
back = {**ser, "t": [0, 3600, 3600, 7200, 10800]}
check("format: times that do not rise are published as they are", snap.encode_series(back)["t"] == back["t"])
check("format: a plain file passes through decoding unchanged", snap.decode_series(ser) is ser and snap.decode_series(None) is None)
check("broad tier keeps ten years of daily bars, eight months of hourly, two weeks of five-minute and four sessions of one-minute", snap.BROAD_KEEP == {"1d": 2520, "1h": 1200, "5m": 780, "1m": 1500} and snap.BROAD_RANGE == {"1d": "10y", "1h": "1y", "5m": "1mo", "1m": "5d"} and snap.BROAD_TARGET["5m"] == snap.BROAD_TARGET["1m"] == 3600)
check("extended tier and coins have five-minute bars too (15m and 30m are built from them)", snap.EXT_KEEP["5m"] > 1000 and snap.EXT_RANGE["5m"] == "1mo" and "5m" in snap.EXT_TARGET and "5m" in snap.JOIN_RANGE)
check("extended tier and coins have one-minute bars: four sessions, fetched within the provider's window, joined from today's", snap.EXT_KEEP["1m"] == snap.KEEP["1m"] and snap.EXT_RANGE["1m"] == "5d" and snap.JOIN_RANGE["1m"] == "1d" and snap.EXT_TARGET["1m"] == 1800 and snap.BROAD_KEEP["1m"] == snap.EXT_KEEP["1m"])
check("a split data set publishes the broad tier's daily, 5- and 1-minute history on the data site and its hourly on the main one",
      snap.BROAD_PART["broad"] == ("1d", "5m", "1m") and snap.BROAD_PART["main"] == ("1h",) and set(snap.BROAD_PART["all"]) == set(snap.BROAD_KEEP))
check("history range: files from before it was recorded count as five years (broad daily) or the current window",
      snap.history_range({"tf": "1d"}, 3) == "5y" and snap.history_range({"tf": "1h"}, 3) == "1y" and snap.history_range({"tf": "1d"}, 2) == "10y" and snap.history_range({"tf": "1d", "rng": "10y"}, 3) == "10y")
# joining works for intraday bars too, and remembers how far back the history went
def hser(hours, closes, fetched=0):
    return {"symbol": "X", "tf": "1h", "t": [x * 3600 for x in hours], "o": list(closes), "h": list(closes), "l": list(closes), "c": list(closes), "v": [1] * len(hours), "meta": {}, "fetched": fetched}
jh = snap.join_series({**hser(range(0, 50), [float(i) for i in range(50)], 4), "rng": "1y", "full": 4}, hser(range(40, 55), [float(i) for i in range(40, 49)] + [49.5] + [float(i) for i in range(50, 55)], 8))
check("join: hourly bars join like days; the range of the whole fetch is kept", jh is not None and len(jh["t"]) == 55 and jh["c"][49] == 49.5 and jh["rng"] == "1y" and jh["full"] == 4 and jh["fetched"] == 8)
# provider blanks: a zero open/high/low on a stock or coin is repaired, a rate or a future may be zero or negative
def zdoc(kind, rows):
    d = doc([86400 * 20000 + 86400 * i for i in range(len(rows))], rows, tz="UTC")
    d["chart"]["result"][0]["meta"]["instrumentType"] = kind
    return d
zc = server.parse_chart(zdoc("CRYPTOCURRENCY", [[0, 750.7, 0, 428.4, 5], [430, 440, 0, 435, 5], [0.0106, 0.0108, 0.0, 0.0106, 1]]), "ICP-USD", "1d")
check("zero prices: a coin's blank open and low become the bar's own range", zc["o"] == [428.4, 430, 0.0106] and zc["l"] == [428.4, 430, 0.0106] and zc["h"] == [750.7, 440, 0.0108] and zc["c"] == [428.4, 435, 0.0106])
zr = server.parse_chart(zdoc("INDEX", [[0.1, 0.1, -0.013, 0.003, 0], [0.0, 0.02, 0.0, 0.013, 0]]), "^IRX", "1d")
check("zero prices: a rate at or below zero is left as it is", zr["l"] == [-0.013, 0.0] and zr["o"] == [0.1, 0.0])
# a whole-series fetch that comes back truncated must not replace the published history
pub = dser(range(100, 200), [10 + i * 0.1 for i in range(100)], fetched=5)
pub["full"], pub["rng"] = 5, "10y"
short = dser([198, 199, 200, 201], [10 + 9.8, 10 + 9.9, 20.05, 20.2], fetched=9)
sp = snap.splice_truncated(pub, short)
check("truncated answer: published history kept, fresh bars joined on", sp is not None and len(sp["t"]) == 102 and sp["t"][0] == 100 * 86400 and sp["c"][-1] == 20.2 and sp["fetched"] == 9 and sp["rng"] == "10y" and sp["full"] == 5)
check("truncated answer: a full-length answer, one starting as early, or one far past the end is used as it is",
      snap.splice_truncated(pub, dser(range(120, 202), [1.0] * 82)) is None and snap.splice_truncated(pub, dser([100, 101, 102], [10, 10.1, 10.2])) is None
      and snap.splice_truncated(pub, dser([215, 216], [30, 31])) is None and snap.splice_truncated(None, short) is None)
check("truncated answer: one that disagrees with the published bars (a split) is used as it is", snap.splice_truncated(pub, dser([197, 198, 199, 200], [9.95, 9.9, 9.95, 10.1])) is None)
import time
# a refresh fetches the whole series again when the carried one does not reach as far back as is kept
DAY0 = int(time.time()) // 86400 - 142          # the fixtures' day 141 is yesterday
def recent(d): return {**d, "t": [t + DAY0 * 86400 for t in d["t"]]}
with tempfile.TemporaryDirectory() as tdir:
    prevd, outd = os.path.join(tdir, "prev"), os.path.join(tdir, "out")
    for tf_ in ("1d", "1m", "x1m"):
        os.makedirs(os.path.join(prevd, "data", tf_)); os.makedirs(os.path.join(outd, "data", tf_))
    asked = []
    fresh = lambda rng: {**recent(dser(range(118, 142), [10 + i for i in range(18, 39)] + [48.5, 50, 51], fetched=int(time.time()))), "symbol": "ZZQ", "meta": {"type": "EQUITY"}}
    bld = snap.Build(outd, None, 9, prevd)
    bld.yahoo = lambda sym, tf, rng=None, tries=4: asked.append(rng) or fresh(rng)
    snap.TIER["ZZQ"] = (3, snap.BROAD_KEEP)
    def carry_file(d, tf_="1d", name="ZZQ"): json.dump(snap.encode_series(d), open(os.path.join(prevd, "data", tf_, name + ".json"), "w"))
    def written(tf_="1d", name="ZZQ"): return snap.decode_series(snap.read_json_bytes(open(os.path.join(outd, "data", tf_, name + ".json.gz"), "rb").read()))
    for rng_kept, want in ((None, "10y"), ("10y", "1mo")):
        carried = {**recent(old), "symbol": "ZZQ", "full": int(time.time()) - 60, "meta": {"type": "EQUITY"}}
        if rng_kept: carried["rng"] = rng_kept
        carry_file(carried)
        asked.clear(); res = bld.refresh(("ZZQ", "1d"))
        check(f"refresh: carried broad daily history fetched as {rng_kept or 'five years'} -> asks for {want}", res[2] == "fresh" and asked == [want], str((res, asked)))
    check("refresh: a joined series keeps the range its history was fetched with", written().get("rng") == "10y")
    # the whole series is fetched again a week after the last whole fetch, not before
    for age_days, want in ((6, ["1mo"]), (8, ["10y"])):
        carry_file({**recent(old), "symbol": "ZZQ", "rng": "10y", "full": int(time.time()) - age_days * 86400, "meta": {"type": "EQUITY"}})
        asked.clear(); res = bld.refresh(("ZZQ", "1d"))
        check(f"refresh: history last fetched whole {age_days} days ago -> asks for {want[0]}", res[2] == "fresh" and asked == want and (age_days < 7 or abs(written()["full"] - time.time()) < 60), str((res, asked)))
    # a join window that cannot reach the carried bars is not asked for: one request, not two
    stale = {**old, "t": [t + (DAY0 - 40) * 86400 for t in old["t"]], "symbol": "ZZQ", "rng": "10y", "full": int(time.time()) - 60, "meta": {"type": "EQUITY"}}
    carry_file(stale); asked.clear(); res = bld.refresh(("ZZQ", "1d"))
    check("refresh: carried bars older than the join window -> the whole series at once", asked == ["10y"] and res[2] == "fresh", str((res, asked)))
    now_ = time.time(); wall_now = server._wall_fn("America/New_York")(now_)
    m1 = lambda last: {"tf": "1m", "t": [last - 60, last], "meta": {"tz": "America/New_York"}}
    check("join window: one-minute bars from the session before cannot be reached by today's window; an hour-old bar can",
          not snap.can_join(m1(wall_now - 17 * 3600), "1m", now_) and snap.can_join(m1(wall_now - 3600), "1m", now_) and snap.can_join(m1(wall_now - 3 * 86400), "5m", now_) and not snap.can_join(m1(wall_now - 5 * 86400), "5m", now_))
    # what a refresh reports when the provider does not answer
    carry_file({**recent(old), "symbol": "ZZQ", "rng": "10y", "full": int(time.time()) - 60, "meta": {"type": "EQUITY"}})
    def failing(msg):
        def f(sym, tf, rng=None, tries=4): raise RuntimeError(msg)
        return f
    outcomes = {}
    for label, msg in (("throttled", "HTTP Error 429: Too Many Requests"), ("slow", "The read operation timed out"), ("gone", "No data found, symbol may be delisted"), ("broken", "HTTP Error 500: boom")):
        bld.yahoo = failing(msg); outcomes[label] = bld.refresh(("ZZQ", "1d"))[2]
    check("refresh: throttled or timed out -> put off (None); no such symbol -> 'gone'; anything else -> 'error'",
          outcomes["throttled"] is None and outcomes["slow"] is None and outcomes["gone"].startswith("gone: ") and outcomes["broken"].startswith("error: "), str(outcomes))
    bld.yahoo = lambda sym, tf, rng=None, tries=4: fresh(rng)
    saved = (bld.t0, bld.throttled)
    bld.t0 = time.time() - snap.DEADLINE - 1; late = bld.refresh(("ZZQ", "1d"))[2]
    bld.t0, bld.throttled = saved[0], snap.THROTTLE_STOP; stopped = bld.refresh(("ZZQ", "1d"))[2]
    bld.t0, bld.throttled = saved
    check("refresh: past the deadline or after too many throttled answers nothing new is started", late is None and stopped is None)
    check("carry: a series the previous build does not have says so", bld.carry(("NOPE", "1d"))[2] == "not in the previous build")
    # a weekly whole fetch that comes back truncated keeps the published history
    carried = {**recent(pub), "symbol": "ZZQ", "full": int(time.time()) - 30 * 86400, "fetched": int(time.time()) - 3600, "meta": {"type": "EQUITY"}}
    carry_file(carried)
    bld.yahoo = lambda sym, tf, rng=None, tries=4: {**recent(short), "symbol": "ZZQ", "meta": {"type": "EQUITY"}}
    res = bld.refresh(("ZZQ", "1d"))
    check("refresh: a truncated whole fetch keeps the published history and says so", res[2] == "fresh" and len(written()["t"]) == 102 and any("kept the 100 published" in n for n in bld.notes), str((res, len(written()["t"]), bld.notes)))
    check("files are written whole: no temporary file is left behind", not [f for f in os.listdir(os.path.join(outd, "data", "1d")) if not f.endswith(".json.gz")])
    # the provider refusing everything: no waiting between tries once the build has seen enough
    calls = []
    real_fetch, real_sleep = server._fetch_yahoo, time.sleep
    def refuse(sym, tf, rng=None): calls.append(sym); raise RuntimeError("HTTP Error 429: Too Many Requests")
    slept = []
    server._fetch_yahoo, time.sleep = refuse, lambda s_: slept.append(s_)
    try:
        b2 = snap.Build(outd, None, 9, prevd); b2.throttled = snap.THROTTLE_STOP
        try: b2.yahoo("ZZQ", "1d", "10y", tries=4)
        except RuntimeError: pass
        n_stop = (len(calls), len(slept)); calls.clear(); slept.clear()
        b3 = snap.Build(outd, None, 9, prevd)
        try: b3.yahoo("ZZQ", "1d", "10y", tries=3)
        except RuntimeError: pass
        n_early = (len(calls), len(slept))
    finally:
        server._fetch_yahoo, time.sleep = real_fetch, real_sleep
    check("provider throttling: retried with waits at first, a single try once the build's limit is reached", n_stop == (1, 0) and n_early == (3, 2), str((n_stop, n_early)))
    # core fallback: a damaged extended-hours file must not cost the one-minute series
    one_min = {"symbol": "ZZC", "tf": "1m", "t": [1000 * 60 + k * 60 for k in range(40)], "o": [5.0] * 40, "h": [5.0] * 40, "l": [5.0] * 40, "c": [5.0] * 40, "v": [1] * 40, "meta": {"type": "EQUITY", "name": "C"}, "fetched": 5}
    carry_file(one_min, "1m", "ZZC"); open(os.path.join(prevd, "data", "x1m", "ZZC.json.gz"), "wb").write(b"\x1f\x8bnot gzip at all")
    b4 = snap.Build(outd, None, 9, prevd); b4.yahoo = failing("HTTP Error 500: boom")
    r4 = b4.core(("ZZC", "1m"))
    check("core fallback: the published one-minute series is kept when its extended-hours file cannot be read", r4[2].startswith("kept the published copy") and len(written("1m", "ZZC")["t"]) == 40, str(r4))
    snap.TIER.pop("ZZQ")
# a series that has been through the published file still joins: dividend payers
import random
def payer(n, price, ex_ago, seed, div=0.0045):
    rnd = random.Random(seed); c = []; p_ = price
    for _ in range(n): p_ *= 1 + rnd.gauss(0, 0.01); c.append(round(p_, 4 if p_ < 100 else 3))
    f, a = 1.0, [0.0] * n
    for i in range(n - 1, -1, -1):
        a[i] = round(c[i] * f, 6)
        if i in (n - 1 - ex_ago, n - 1 - ex_ago - 63, n - 1 - ex_ago - 126): f *= 1 - div
    d = dser(range(DAY0 + 142 - n, DAY0 + 142), c, adj=a, fetched=int(time.time())); d["meta"] = {"type": "EQUITY"}
    return d
refused_before, joined_now, spliced_now, restated_seen = 0, 0, 0, 0
for seed in range(40):
    full_ = payer(400, (6, 28, 120, 410)[seed % 4], 8, seed)
    old_ = snap.decode_series(snap.read_json_bytes(snap.series_bytes({k_: (v_[:-1] if k_ in snap.COLS else v_) for k_, v_ in full_.items()})))
    win = {k_: (v_[-22:] if k_ in snap.COLS else v_) for k_, v_ in full_.items()}
    adjf = lambda d_, i_: d_["a"][i_] / d_["c"][i_]
    worst = max(abs(adjf(old_, len(old_["t"]) - 21 + k_) - adjf(win, k_)) for k_ in range(13))
    refused_before += worst > 1e-6
    joined_now += snap.join_series(old_, win) is not None
    spliced_now += snap.splice_truncated(old_, {k_: (v_[-120:] if k_ in snap.COLS else v_) for k_, v_ in full_.items()}) is not None
    # a dividend declared since: every adjusted close before its ex-date is restated by 0.3%
    again = {**win, "a": [round(x * (1 - 0.003), 6) if k_ < 18 else x for k_, x in enumerate(win["a"])]}
    restated_seen += snap.join_series(old_, again) is None
check("join: a dividend payer's history still joins after going through the published file (the old 1e-6 comparison refused these)", joined_now == 40 and refused_before >= 20, str((joined_now, refused_before)))
check("truncated answer: the guard works for dividend payers too", spliced_now == 40, str(spliced_now))
check("join: a dividend declared since (0.3%) still sends the series to a whole fetch", restated_seen == 40, str(restated_seen))
check("tolerance on the adjustment: what the file format can add, more for low prices", abs(snap.adj_tolerance(150) - (5e-5 + 0.001 / 150)) < 1e-12 and abs(snap.adj_tolerance(6) - (5e-5 + 0.0001 / 6)) < 1e-12 and snap.adj_tolerance(6) > snap.adj_tolerance(150) and snap.adj_tolerance(150) < 1e-4)
# a rolling one-minute window is not a truncated answer
thin_old = {"symbol": "TH", "tf": "1m", "t": [DAY0 * 86400 + k * 60 for k in range(60)] + [(DAY0 + d_) * 86400 + k * 60 for d_ in range(1, 5) for k in range(6)], "meta": {}}
for col in "ohlc": thin_old[col] = [5.0] * len(thin_old["t"])
thin_old["v"] = [1] * len(thin_old["t"])
thin_new = {"symbol": "TH", "tf": "1m", "t": [(DAY0 + d_) * 86400 + k * 60 for d_ in range(1, 6) for k in range(6)], "meta": {}}
for col in "ohlc": thin_new[col] = [5.0] * len(thin_new["t"])
thin_new["v"] = [1] * len(thin_new["t"])
# liquid one-minute bars, the provider answering with the last session only: that is cut short, not rolled
liq_old = {"symbol": "LQ", "tf": "1m", "t": [(DAY0 + d_) * 86400 + 34200 + k * 60 for d_ in range(1, 5) for k in range(390)], "meta": {}}
for col in "ohlc": liq_old[col] = [5.0] * len(liq_old["t"])
liq_old["v"] = [1] * len(liq_old["t"])
liq_new = {k_: (v_[-390:] if k_ in snap.COLS else v_) for k_, v_ in liq_old.items()}
check("truncated answer: a thin symbol's rolled one-minute window is used as it is; a liquid one cut to its last session keeps the published bars",
      snap.splice_truncated(thin_old, thin_new) is None and snap.splice_truncated({**thin_old, "tf": "1h"}, {**thin_new, "tf": "1h"}) is not None
      and len((snap.splice_truncated(liq_old, liq_new) or {"t": []})["t"]) == len(liq_old["t"]))
# a delisted series with a published copy: asked on its schedule, not every other build
st2 = {"PUB|1d": 1000}                       # the next build only carried it: write() put the file's fetch time back
snap.settle_refused(st2, {"PUB|1d": 9000}, [("PUB", "1d")], {}, set(), 9600)
check("no data from the provider: the 'looked at' time survives the next build's carry", st2["PUB|1d"] == 9000, str(st2))
# builds further apart than ten minutes do proportionally more, measured from planning to planning
check("build scale: from the previous build's planning time, between 1 and 3", snap.build_scale(10000, 10000 - 900) == 1.5 and snap.build_scale(10000, 10000 - 300) == 1.0 and snap.build_scale(10000, 10000 - 9000) == 3.0 and snap.build_scale(10000, None) == 1.0)
# the provider has nothing for a series: asked again on schedule if a copy is published, left alone for a while if not
st = {"PUB|1d": 111, "OK|1d": 222}
snap.settle_refused(st, {"DEAD|1d": -5, "ASKED|1d": -6}, [("PUB", "1d"), ("OK", "1d"), ("NEW", "1d"), ("DEAD", "1d"), ("ASKED", "1d")], {("PUB", "1d"): "gone: no data for symbol", ("NEW", "1d"): "gone: no data", ("OK", "1d"): "error: boom"}, {("ASKED", "1d")}, 9000.5)
check("no data from the provider: a published series is stamped as looked at now; an unpublished one is set aside; old marks are kept unless asked again",
      st == {"PUB|1d": 9000, "OK|1d": 222, "NEW|1d": -9000, "DEAD|1d": -5}, str(st))
check("each symbol is planned once (a coin listed twice in the universe is one job)", len(snap.CRYPTO) == len(set(snap.CRYPTO)) and len(snap.EXTENDED) == len(set(snap.EXTENDED)) and len(snap.BROAD) == len(set(snap.BROAD)))
# published series files are gzip-compressed; builds before that published plain .json
import gzip
big = dser(range(100, 2600), [10 + (i % 97) * 0.37 for i in range(2500)], fetched=5)
zb, plain = snap.series_bytes(big), json.dumps(snap.encode_series(big), separators=(",", ":")).encode()
check("format: a series file is the compact JSON, gzip-compressed, the same bytes every time", zb[:2] == b"\x1f\x8b" and gzip.decompress(zb) == plain and snap.series_bytes(big) == zb and len(zb) * 2 < len(plain))
check("format: a JSON file reads back compressed, plain, or compressed twice on the way", snap.read_json_bytes(zb) == json.loads(plain) and snap.read_json_bytes(plain) == json.loads(plain) and snap.read_json_bytes(gzip.compress(zb)) == json.loads(plain))
with tempfile.TemporaryDirectory() as tdir:
    prevd, outd = os.path.join(tdir, "prev"), os.path.join(tdir, "out")
    for d_ in (os.path.join(prevd, "data", "1d"), os.path.join(prevd, "data", "1h"), os.path.join(outd, "data", "1d"), os.path.join(outd, "data", "1h")):
        os.makedirs(d_)
    one = {**big, "symbol": "GZA", "meta": {"type": "EQUITY", "name": "A"}}
    open(os.path.join(prevd, "data", "1d", "GZA.json.gz"), "wb").write(snap.series_bytes(one))
    old_plain = {**big, "symbol": "OLDP", "tf": "1h", "meta": {"type": "EQUITY", "name": "P"}}
    json.dump(snap.encode_series(old_plain), open(os.path.join(prevd, "data", "1h", "OLDP.json"), "w"))
    bld = snap.Build(outd, None, 9, prevd)
    snap.TIER.update({"GZA": (3, snap.BROAD_KEEP), "OLDP": (3, snap.BROAD_KEEP)})
    stored = bld.previous_file("1d", "GZA")
    check("previous build: a compressed file is read, and its bytes are offered for reuse", stored is not None and stored[0] == snap.series_bytes(one) and stored[1]["c"][-1] == one["c"][-1])
    res = [bld.carry(("GZA", "1d")), bld.carry(("OLDP", "1h"))]
    out_a = open(os.path.join(outd, "data", "1d", "GZA.json.gz"), "rb").read()
    out_p = snap.decode_series(snap.read_json_bytes(open(os.path.join(outd, "data", "1h", "OLDP.json.gz"), "rb").read()))
    check("carry: an unchanged series is published as the same bytes; a plain file from an older build comes out compressed",
          all(r[2] == "carried" for r in res) and out_a == open(os.path.join(prevd, "data", "1d", "GZA.json.gz"), "rb").read()
          and len(out_p["t"]) == snap.BROAD_KEEP["1h"] and out_p["t"][-1] == old_plain["t"][-1] and not os.path.exists(os.path.join(outd, "data", "1h", "OLDP.json")))
    check("carry: a series cut shorter than before is compressed again, not copied", len(bld.previous_file("1h", "OLDP")[1]["t"]) == 2500)
    for k_ in ("GZA", "OLDP"):
        snap.TIER.pop(k_)
# ── how the symbol lists are chosen ──
import liquidity_probe as lp
names = {
    "VALE S.A.  American Depositary Shares Each Representing one common share": True,
    "Itau Unibanco Banco Holding SA American Depositary Shares (Each repstg 500 Preferred shares)": True,
    "MPLX LP Common Units Representing Limited Partner Interests": True,
    "Cheniere Energy Partners LP Common Units": True,
    "AllianceBernstein Holding L.P.  Units": True,
    "Apple Inc. Common Stock": True,
    "Huntington Bancshares Incorporated Depositary Shares Each Representing a 1/1000th Interest in a Share of 5.70% Series I Preferred Stock": False,
    "AGNC Investment Corp. Depositary Shares Each Representing a 1/1000th Interest in a Share of Series E Fixed-to-Floating Preferred Stock": False,
    "AT&T Inc. 5.350% Global Notes due 2066": False,
    "Occidental Petroleum Corporation Warrants": False,
    "Southern Company (The) 2025 Series A Corporate Units": False,
    "Some Acquisition Corp. Units, each consisting of one share and one warrant": False,
    "Strategy Inc 10.00% Series A Perpetual Strife Preferred Stock": False,
    "BHAV Acquisition Corp II Unit": False,
    "Blue Acquisition Corp. Right ": False,
    "ADS-TEC ENERGY PLC Warrant": False,
    "IQM Quantum Computers Oyj Warrants to purchase American Depositary Shares": False,
}
wrong = [n for n, want in names.items() if mu.common_stock(n) != want]
check("stock filter: ADRs and partnership common units are ordinary equity; preferreds, notes, warrants and SPAC or corporate units are not", not wrong, str(wrong))
check("listed symbols: share classes are written the provider's way", mu.listed_symbol("LEN.B") == "LEN-B" and mu.listed_symbol("BRK/A") == "BRK-A" and mu.listed_symbol(" aapl ") == "AAPL")
with tempfile.TemporaryDirectory() as tdir:
    scr, etf = os.path.join(tdir, "s.json"), os.path.join(tdir, "e.json")
    rows = [{"symbol": "BIGG", "marketCap": "5000000000", "name": "Big Co Common Stock", "sector": "Technology"},
            {"symbol": "VALE", "marketCap": "40000000000", "name": "VALE S.A.  American Depositary Shares Each Representing one common share", "sector": "Basic Materials"},
            {"symbol": "LEN.B", "marketCap": "19000000000", "name": "Lennar Corporation Class B", "sector": "Consumer Discretionary"},
            {"symbol": "MOG.B", "marketCap": "10000000000", "name": "Moog Inc. Class B Common Stock", "sector": "Industrials"},
            {"symbol": "PREF", "marketCap": "9000000000", "name": "Bank 5.70% Series I Preferred Stock", "sector": "Finance"},
            {"symbol": "SMLQ", "marketCap": "500000000", "name": "Small Liquid Inc. Common Stock", "sector": "Health Care"},
            {"symbol": "SMLT", "marketCap": "500000000", "name": "Small Thin Inc. Common Stock", "sector": "Health Care"},
            {"symbol": "CEFQ", "marketCap": "0", "name": "Closed End Income Fund Common Shares", "sector": ""},
            {"symbol": "CEFT", "marketCap": "0", "name": "Thin Closed End Fund", "sector": ""},
            {"symbol": "TINY", "marketCap": "50000000", "name": "Tiny Inc. Common Stock", "sector": ""},
            {"symbol": "HELD", "marketCap": "900000000000", "name": "Already Listed Inc.", "sector": "Technology"}]
    json.dump({"data": {"rows": rows}}, open(scr, "w"))
    json.dump({"data": {"data": {"rows": [{"symbol": "PHYS", "companyName": "Sprott Physical Gold Trust"}, {"symbol": "QETF", "companyName": "Some ETF"}, {"symbol": "THIN", "companyName": "Thin ETF"}, {"symbol": "STKX", "companyName": "Stock on no ETF list"}]}}}, open(etf, "w"))
    liq_ = {"LEN-B": {"dv": 8e6}, "MOG-B": {"dv": 1.6e4}, "SMLQ": {"dv": 2e6}, "SMLT": {"dv": 2e5}, "CEFQ": {"dv": 9e6, "type": "EQUITY"}, "CEFT": {"dv": 1e4}, "TINY": {"dv": 9e9},
            "PHYS": {"dv": 1.2e8, "type": "EQUITY"}, "QETF": {"dv": 3e5, "type": "ETF"}, "THIN": {"dv": 1e5, "type": "ETF"}}
    got = mu.broad_from(scr, {"HELD"}, liq_)
    check("broad stocks: over $2B, or smaller (or no market cap given: closed-end funds; or a second share class, whatever cap the list shows) and trading enough; ADRs included",
          sorted(got) == ["BIGG", "CEFQ", "LEN-B", "SMLQ", "VALE"], str(sorted(got)))
    check("funds: one the provider calls EQUITY is still a fund if it is on the ETF list (PHYS, PSLV)", mu.etfs_from(etf, set(), liq_) == ["PHYS", "QETF"], str(mu.etfs_from(etf, set(), liq_)))
    cand = mu.candidates(scr, etf, {"HELD"})
    check("probe candidates: stocks whose place depends on trading (small, or no market cap) and every listed fund; not the big, the held or the preferred",
          cand["stocks"] == ["CEFQ", "CEFT", "LEN-B", "MOG-B", "SMLQ", "SMLT"] and cand["etfs"] == ["PHYS", "QETF", "STKX", "THIN"], str(cand))
check("sectors: labels that used to land in the wrong one",
      [mu.SECTORS[mu.sector_of(x)] if mu.sector_of(x) >= 0 else None for x in ("Finance and Credit Services", "Personal Care, Drug and Grocery Stores", "Energy technology", "Consumer Cyclical", "Consumer Defensive", "Aviation", "Power", "IT Services", "Pharmaceuticals", "Fast Moving Consumer Goods", "Consumer Non-Cyclicals", "Commerce & Industry", "Commerce &amp; Industry", "Properties")]
      == ["Financials", "Consumer Staples", "Industrials", "Consumer Discretionary", "Consumer Staples", "Industrials", "Utilities", "Information Technology", "Health Care", "Consumer Staples", "Consumer Staples", None, None, "Real Estate"])
c21, v21 = [10.0] * 22, [100] * 21 + [9999]
check("liquidity: the 20 finished sessions before the newest bar; shares x price for a stock, the volume itself for a coin (it comes in dollars)",
      lp.dollar_volume(c21, v21, "EQUITY") == 1000 and lp.dollar_volume([0.000004] * 22, [3e8] * 22, "CRYPTOCURRENCY") == 3e8 and lp.dollar_volume([60000.0] * 22, [20000] * 22, "CRYPTOCURRENCY") == 20000
      and lp.dollar_volume([10.0], [7], "ETF") == 70 and lp.dollar_volume([], [], "ETF") == 0 and lp.dollar_volume([10.0, None, 10.0], [5, 5, None], "EQUITY") == 50)
def asker(seq):
    it = iter(seq)
    def ask(sym):
        x = next(it)
        if isinstance(x, Exception): raise x
        return x
    return ask
herr = lambda code: urllib.error.HTTPError("u", code, "x", {}, io.BytesIO(b""))
naps = []
m = lambda seq: lp.measure("S", asker(seq), [0.0], threading.Lock(), sleep=naps.append)
check("liquidity probe: only an answer is recorded: no such symbol is one; a server error, a throttle or a network failure that persists is not",
      m([{"dv": 5}]) == {"dv": 5} and m([herr(404)]) == {"dv": 0, "gone": True} and m([herr(502), {"dv": 7}]) == {"dv": 7}
      and m([herr(502)] * 5) is None and m([herr(429)] * 5) is None and m([OSError("net")] * 5) is None and len(naps) > 5)
# ── audit 2026-12-26: the session's real end, old anchors, cache names, the fill around a close, stale retries ──
class Clock_:  # server.time for a moment: a fixed time(), everything else the real module's
    def __init__(self, t): self.t = t
    def time(self): return self.t
    def __getattr__(self, n): return getattr(time, n)
real_time_, real_so_, real_gb_, real_pm_, real_cache_, real_ttl_, real_fy_, real_fh_ = server.time, server.session_open, server.get_bars, server.proxy_minutes, server.CACHE, server._ttl, server._fetch_yahoo, server._fetch_hl
calendar_utc_ = lambda y, mo, d, h, m: (date(y, mo, d).toordinal() - 719163) * 86400 + h * 3600 + m * 60
B10 = 1794927600 - 5 * 3600   # Tuesday 2026-11-17 10:00 ET as wall-clock seconds (t10 above is 15:00 on that scale)
A16 = B10 + 6 * 3600           # 16:00, the regular close
try:
    server.session_open = lambda sym, now=None, lag=server.LAG_MIN: real_so_(sym, now or datetime.fromtimestamp(server.time.time(), ET), lag)
    # 1. the provider's hourly stock bars sit on the 09:30 grid: the last one starts at 15:30 and ends at the close
    xmas_eve = (date(2026, 12, 24).toordinal() - 719163) * 86400
    check("session end: the calendar's close, not the last bar's start plus its interval (15:30 hourly bar, 12:30 on a short day, another market's own close)",
          server.session_end("NVDA", A16 - 1800, "1h") == A16 and server.session_end("NVDA", A16 - 300, "5m") == A16 and server.session_end("NVDA", A16 - 3600, "1h") == A16
          and server.session_end("NVDA", xmas_eve + 12 * 3600 + 1800, "1h") == xmas_eve + 13 * 3600 and server.session_end("HSBA.L", A16 - A16 % 86400 + 16 * 3600, "1h") == A16 - A16 % 86400 + 16 * 3600 + 1800
          and server.session_end("NVDA", A16 - A16 % 86400, "1d") == A16)
    check("session end: a bar that starts at or after the close keeps its width", server.session_end("NVDA", A16, "1h") == A16 + 3600 and server.session_end("NVDA", A16 - 7200, "1h") == A16 - 3600)
    h1 = {"symbol": "NVDA", "tf": "1h", "t": [A16 - 5400, A16 - 1800], "o": [99.5, 99.8], "h": [100, 100.2], "l": [99.4, 99.7], "c": [99.8, 100.0], "v": [500, 900], "meta": {"tz": "America/New_York", "type": "EQUITY"}, "fetched": 0}
    pr_ = [(A16, 100.5, 100.6, 100.4, 100.5, 50000), (A16 + 300, 104.0, 112.1, 104.0, 112.0, 100000), (A16 + 1200, 108.0, 108.1, 107.9, 108.0, 55000), (A16 + 1860, 108.0, 108.1, 107.9, 108.0, 100000)]
    ex_ = {k: [r[i] for r in pr_] for i, k in enumerate("tohlcv")}
    oh = server.splice_ext(h1, ex_, [], "1h", None, utc(A16 + 47 * 60))
    check("hourly chart: the prints from 16:00 to 16:30 are on it, in a bar that starts at the close", oh["t"] == [A16 - 5400, A16 - 1800, A16] and oh["h"][2] == 112.1 and oh["v"][2] == 305000 and oh["o"][2] == 100.5 and oh["c"][2] == 108.0 and oh["live"]["from"] == A16, str((oh["t"][-2:], oh["h"][-1], oh["v"][-1])))
    check("hourly chart: the last regular bar is left as it was", oh["h"][1] == 100.2 and oh["c"][1] == 100.0 and oh["v"][1] == 900)
    o5 = server.splice_ext({**h1, "tf": "5m", "t": [A16 - 600, A16 - 300]}, ex_, [], "5m", None, utc(A16 + 47 * 60))
    check("hourly and 5-minute charts show the same after-hours high and volume", max(o5["h"][2:]) == max(oh["h"][2:]) == 112.1 and sum(o5["v"][2:]) == sum(oh["v"][2:]))
    jump_ = [(utc(A16 - 600 + 60 * k), 200.0, 200.0, 200.0, 200.0) if k < 15 else (utc(A16 - 600 + 60 * k), 220.0, 220.0, 220.0, 220.0) for k in range(50)]   # the proxy rises 10% at 16:05
    oj, oj5 = (server.splice_ext({**h1, "tf": tf_, "t": tt_}, {k: [] for k in "tohlcv"}, jump_, tf_, "xyz:NVDA", utc(A16 + 30 * 60)) for tf_, tt_ in (("1h", h1["t"]), ("5m", [A16 - 600, A16 - 300])))
    check("hourly chart, no prints: the estimate is scaled from the proxy at the close, as on the 5-minute chart", abs(oj["live"]["price"] - 110.0) < 1e-6 and oj["live"]["price"] == oj5["live"]["price"] and oj["t"][2] == A16, str(oj.get("live", {}).get("price")))
    on_ = server.splice_ext(h1, {k: [r[i] for r in pr_ + [(A16 + 12 * 3600 + 300, 109.0, 109.5, 108.5, 109.2, 10)]] for i, k in enumerate("tohlcv")}, [], "1h", None, utc(A16 + 12 * 3600 + 600))
    check("hourly chart: the bars after the close are on the hour, next morning's too", on_["t"][2:] == [A16, A16 + 12 * 3600], str(on_["t"]))
    sh = {**h1, "t": [xmas_eve + 11 * 3600 + 1800, xmas_eve + 12 * 3600 + 1800]}
    osd = server.splice_ext(sh, {k: [r[i] for r in [(xmas_eve + 13 * 3600 + 300, 104.0, 112.1, 104.0, 112.0, 7)]] for i, k in enumerate("tohlcv")}, [], "1h", None, xmas_eve + 13 * 3600 + 1200 + 5 * 3600)
    check("hourly chart on a 13:00 close: the first later bar starts at 13:00", osd["t"][-1] == xmas_eve + 13 * 3600 and osd["h"][-1] == 112.1, str(osd["t"]))
    # an old copy of the hourly series (Monday's) under current minutes: Tuesday's session is on the 09:30 grid, not on Monday's after-hours one
    M0 = A16 - 86400 - 16 * 3600 + 9 * 3600 + 1800   # Monday 09:30
    hs = {**h1, "t": [M0 + 3600 * i for i in range(7)], "o": [100.0] * 7, "h": [100.5] * 7, "l": [99.5] * 7, "c": [100.0] * 7, "v": [1000] * 7}
    xr_ = ([(A16 - 7 * 3600 + 60 * i, 101.0, 101.1, 100.9, 101.0, 10) for i in range(30)] + [(A16 - 23400 + 60 * i, 105.0, 105.1, 104.9, 105.0, 1000) for i in range(390)]
           + [(A16 + 60 * i, 106.0, 106.1, 105.9, 106.0, 10) for i in range(10)])   # Tuesday: pre-market from 09:00, the session, ten minutes after the close
    os_ = server.splice_ext(hs, {k: [r[i] for r in xr_] for i, k in enumerate("tohlcv")}, [], "1h", None, utc(A16 + 12 * 60))
    check("an old hourly copy: the next session's bars start at 09:30, 10:30 ... 15:30, with the pre-market before and the after-hours after in bars of their own",
          os_["t"][7:] == [A16 - 7 * 3600] + [A16 - 23400 + 3600 * i for i in range(7)] + [A16] and os_["l"][8] == 104.9 and os_["v"][7:] == [300] + [60000] * 6 + [30000, 100] and os_["h"][-2] == 105.1,
          str(([(t - A16) / 3600 for t in os_["t"][7:]], os_["v"][7:])))
    xw_ = xr_ + [(A16 + 86400 - 23400 + 60 * i, 107.0, 107.1, 106.9, 107.0, 1000) for i in range(390)] + [(A16 + 86400 + 300, 108.0, 108.1, 107.9, 108.0, 5)]   # and Wednesday
    ow_ = server.splice_ext(hs, {k: [r[i] for r in xw_] for i, k in enumerate("tohlcv")}, [], "1h", None, utc(A16 + 86400 + 6 * 60))
    check("an old hourly copy, two sessions on: each session on the 09:30 grid, each stretch after a close starting at that close",
          ow_["t"][-9:] == [A16] + [A16 + 86400 - 23400 + 3600 * i for i in range(7)] + [A16 + 86400] and ow_["v"][-9:] == [100] + [60000] * 6 + [30000, 5], str([(t - A16) / 3600 for t in ow_["t"][-9:]]))
    asked_ = []
    server.time = Clock_(utc(A16 + 47 * 60))
    server.get_bars = lambda s, tf: {**ex_, "fetched": 0}
    server.proxy_minutes = lambda coin, start: asked_.append(start) or []
    oa = server._add_live(h1)
    # Tokyo 16:00, half an hour after its close: the only thing printed since is the closing auction, which is no after-hours trade
    abroad_, jst_ = [], (B10 // 86400) * 86400
    server.get_bars = lambda s, tf: abroad_.append(s) or {**ex_, "fetched": 0}
    server.time = Clock_(jst_ + 7 * 3600)  # (16:00 in Tokyo)
    toyota = {**h1, "symbol": "7203.T", "tf": "5m", "t": [jst_ + 15 * 3600 + 1200, jst_ + 15 * 3600 + 1500], "meta": {"tz": "Asia/Tokyo", "type": "EQUITY"}}
    check("a stock abroad has no after-hours value: its bars are returned as they are, and nothing is read for one", server._add_live(toyota) is toyota and not abroad_, str(abroad_))
    server.time, server.get_bars = Clock_(utc(A16 + 47 * 60)), lambda s, tf: {**ex_, "fetched": 0}
    check("hourly chart: the proxy is read from the close (16:00), not from half an hour after it", asked_ == [utc(A16) - 300] and oa["t"][-1] == A16, str(asked_))

    # 2. an old 1-minute anchor (the last good copy after a failed read) must not widen a real bar
    T14 = B10 + 4 * 3600   # 14:00
    f5 = mk([T14 - 600, T14 - 300, T14], [20000, 20000, 20000], asof=utc(T14 + 250))
    old1 = mk([T14 - 5400 - 180 + 60 * k for k in range(3)], [20000, 20000, 20000], asof=utc(T14 - 5400 + 30), tf="1m"); old1["stale"] = True   # ends 12:30
    dip_ = [(utc(T14 - 6000 + 60 * k), 20100.0, 20100.0, 19800.0 if 20 <= k < 30 else 20095.0, 20100.0) for k in range(115)]   # 12:20 .. 14:14, a dip from 12:40 to 12:50
    old_anchor = server.anchor_from_1m(old1)
    now14 = utc(T14 + 14 * 60)
    os1 = server.splice_live(f5, dip_, "NQ=F", "5m", "xyz:XYZ100", now14, old_anchor)
    own_ = server.splice_live(f5, dip_, "NQ=F", "5m", "xyz:XYZ100", now14)
    check("an anchor older than the chart's own newest print is not used: the fill is the one from the chart's own last print", old_anchor == (T14 - 5400, 20000) and os1 == own_ and os1["live"]["anchor"] == T14 + 250 and min(os1["l"]) >= 19990, str((os1["l"][2], os1["live"]["anchor"])))
    check("the shared anchor is still used when it is current (under two minutes behind the chart's newest print), and never from before the newest real bar",
          server.fresh_anchor((T14 + 240, 1.0), f5, 2, T14 + 250, "5m") == (T14 + 240, 1.0) and server.fresh_anchor((T14 + 130, 1.0), f5, 2, T14 + 250, "5m") == (T14 + 130, 1.0) and server.fresh_anchor((T14 + 129, 1.0), f5, 2, T14 + 250, "5m") is None
          and server.fresh_anchor((T14 - 60, 1.0), f5, 2, T14 + 20, "5m") is None and server.fresh_anchor((T14, 1.0), f5, 2, T14 + 20, "5m") == (T14, 1.0) and server.fresh_anchor(None, f5, 2, T14 + 250, "5m") is None)
    real_fa_ = server.fresh_anchor
    try:
        server.fresh_anchor = lambda a, *r: a   # were an old anchor to get through: nothing from before bar k may fold into it
        og = server.splice_live(f5, dip_, "NQ=F", "5m", "xyz:XYZ100", now14, old_anchor)
    finally:
        server.fresh_anchor = real_fa_
    check("no projected minute from before the newest real bar is folded into it", og["l"][2] >= 19990 and og["t"][:3] == f5["t"] and og["l"][:2] == f5["l"][:2], str(og["l"][:3]))
    asked_.clear()
    server.time = Clock_(now14)
    server.get_bars = lambda s, tf: old1
    server.proxy_minutes = lambda coin, start: asked_.append(start) or [r for r in dip_ if r[0] >= start]
    ol = server._add_live(f5)
    check("a stale 1-minute copy: the 14:00 bar keeps its low, and the proxy is asked from the chart's own print, not for two hours", ol["l"][2] >= 19990 and ol["live"]["anchor"] == T14 + 250 and asked_ == [utc(T14 + 250) - 300], str((ol["l"][2], asked_)))
    f1h = mk([T14 - 3600, T14], [20000, 20000], asof=utc(T14 + 250), tf="1h"); server.get_bars = lambda s, tf: mk([T14 - 120, T14 - 60, T14], [20000, 20000, 20000], asof=utc(T14 + 30), tf="1m")
    check("a 1-minute copy read minutes before the chart's bars: not used either", server._add_live(f1h)["live"]["anchor"] == T14 + 250)

    # 4. futures around the close: the delayed feed is ~10 minutes short, so the estimate stays until it has caught up
    T1650 = B10 + 6 * 3600 + 50 * 60
    late = mk([T1650 - 600, T1650 - 300, T1650], [20000, 20000, 20000], asof=utc(T1650 + 270))
    up_ = [(utc(T1650 - 600 + 60 * k), 20100.0 + k, 20101.0 + k, 20099.0 + k, 20101.0 + k) for k in range(60)]   # 16:40 .. 17:39, rising
    def fill_at(wall_t):
        asked_.clear(); server.time = Clock_(utc(wall_t))
        def no_1m(s, tf): raise RuntimeError("throttled")
        server.get_bars = no_1m
        server.proxy_minutes = lambda coin, start: asked_.append(start) or [r for r in up_ if r[0] <= utc(wall_t)]
        return server._add_live(late)
    a1659, a1700, a1705, a1709 = fill_at(T1650 + 9 * 60), fill_at(T1650 + 10 * 60), fill_at(T1650 + 15 * 60), fill_at(T1650 + 19 * 60)
    check("futures, minutes after the 17:00 close: the estimate bar of 16:55 stays on the chart", all("live" in x and x["t"][-1] == T1650 + 300 for x in (a1659, a1700, a1705, a1709)) and a1705["c"][-1] == a1700["c"][-1] > 20000, str([(x["t"][-1] - T1650, x["c"][-1]) for x in (a1659, a1700, a1705, a1709)]))
    check("... and nothing is estimated inside the break", all(t < T1650 + 600 for x in (a1700, a1705, a1709) for t in x["t"]))
    late_out = fill_at(T1650 + 35 * 60); n_late = len(asked_)
    wk = fill_at(T1650 + 4 * 86400 - 5 * 3600); n_wk = len(asked_)   # Saturday noon
    check("futures: once the feed has caught up, and at the weekend, the proxy is not asked at all", late_out is late and n_late == 0 and wk is late and n_wk == 0)
    server.get_bars, server.proxy_minutes = real_gb_, real_pm_

    # 4d. the morning of a split: the day's minutes are in the new unit, the daily copy is from before it was worked into the history
    D0_ = B10 - 10 * 3600; pre_ = D0_ + 86400 + 4 * 3600   # Wednesday 04:00
    day_ = lambda c, at: {"symbol": "KO", "tf": "1d", "t": [D0_ - 86400, D0_], "o": [c, c], "h": [c, c], "l": [c, c], "c": [c, c], "v": [1, 1], "meta": {"tz": "America/New_York", "type": "EQUITY"}, "fetched": at}
    def split_(k, daily, crash=1.0):   # the minutes: Tuesday's last hour at 71.1 / k, this morning at 69.8 / k
        t_ = [D0_ + 15 * 3600 + 60 * i for i in range(60)] + [pre_ + 60 * i for i in range(3)]; c_ = [71.1 / k] * 60 + [69.8 / k * crash] * 3; read_ = []
        def bars_(s, tf):
            if tf == "x1m": return {"symbol": s, "tf": tf, "t": t_, **{q: c_ for q in "ohlc"}, "v": [100] * 63, "meta": {"tz": "America/New_York", "type": "EQUITY"}, "fetched": server.time.time()}
            read_.append(server._mem.get((s, tf), (1.0,))[0]); return daily
        server.get_bars = bars_; o_ = server._add_live(day_(71.1, server.time.time() - 900)); return o_, read_
    server.time = Clock_(utc(pre_ + 200))
    try:
        new_ = day_(35.55, server.time.time())
        o1_, r1_ = split_(2, new_); check("a split overnight: the daily history is read again and the morning's price measured in one unit", r1_ == [0.0] and abs(o1_["live"]["price"] / o1_["live"]["base"] - 69.8 / 71.1) < 1e-6, str((r1_, o1_.get("live"))))
        o2_, _ = split_(2, day_(71.1, server.time.time())); check("... no change is given while the history does not know of it", "live" not in o2_, str(o2_.get("live")))
        o3_, r3_ = split_(1, new_, crash=0.4); check("... and a stock that really falls 60% overnight is shown", r3_ == [] and abs(o3_["live"]["price"] - 27.92) < 1e-6, str(o3_.get("live")))
    finally:
        server.get_bars, server.time = real_gb_, real_time_; server._mem.pop(("KO", "1d"), None)

    # 4e. a stock that has not traded yet since the open keeps the pre-market's last price
    thin_ = {**day_(60.0, 0), "symbol": "THIN", "meta": {"tz": "America/New_York", "type": "EQUITY", "asof": utc(D0_ + 16 * 3600 + 1)}}
    server.get_bars = lambda s, tf: {"symbol": s, "tf": tf, "t": [D0_ + 86400 + 9 * 3600 + 720], **{q: [63.1] for q in "ohlc"}, "v": [100], "meta": {"tz": "America/New_York", "type": "EQUITY"}, "fetched": server.time.time()}
    server.time = Clock_(utc(D0_ + 86400 + 9 * 3600 + 33 * 60))
    try:
        o4_ = server._add_live(thin_); o5_ = server._add_live({**thin_, "meta": {**thin_["meta"], "asof": server.time.time() - 5}}); o6_ = server._add_live({**thin_, "symbol": "NVDA"})
        check("09:33, no trade yet: the pre-market's last price stays; with a trade, or a stand-in of its own, it goes", (o4_.get("live") or {}).get("price") == 63.1 and (o5_.get("live") or {}).get("kind") != "ext" and (o6_.get("live") or {}).get("kind") != "ext", str((o4_.get("live"), o5_.get("live"), o6_.get("live"))))
    finally:
        server.get_bars, server.time = real_gb_, real_time_
    T14_ = B10 + 4 * 3600
    edge_ = mk([T14_ - 300, T14_], [100, 101], asof=utc(T14_))
    check("a copy whose newest trade falls on the first second of its bar reaches that second, not the bar's end", server.live_anchor(edge_, "5m") == (1, T14_), str(server.live_anchor(edge_, "5m")))

    # 5. the Russell and Dow futures follow the prints of their funds
    T11 = B10 + 3600   # 11:00
    rty_ = {**mk([T11 - 600, T11 - 300, T11], [2100, 2100, 2100], asof=utc(T11 + 250)), "symbol": "RTY=F"}
    iwm_ = {"symbol": "IWM", "tf": "x1m", "t": [T11 - 1800 + 60 * k for k in range(45)], "o": [210.0] * 45, "h": [210.0] * 35 + [212.1] * 10, "l": [210.0] * 45, "c": [210.0] * 35 + [212.1] * 10, "v": [0] * 45,
            "meta": {"tz": "America/New_York", "type": "ETF"}, "fetched": utc(T11 + 14 * 60) - 9}   # the fund rises 1% at 11:05, last printed 11:14
    asked_ = []
    def fund_bars(s, tf):
        asked_.append((s, tf))
        if (s, tf) == ("IWM", "x1m"): return iwm_
        raise RuntimeError("throttled")
    server.time = Clock_(utc(T11 + 14 * 60)); server.get_bars = fund_bars
    try:
        r5_ = server._add_live(rty_); lr_ = r5_.get("live") or {}
        check("a Russell future is filled from its fund's own prints, up to the minute", lr_.get("src") == "yh:IWM" and r5_["t"][-1] == T11 + 600 and abs(r5_["c"][-1] - 2121) < 1e-6 and r5_["c"][:2] == [2100, 2100] and ("IWM", "x1m") in asked_, str((r5_["t"][-1] - T11, r5_["c"][-1], lr_.get("src"))))
        check("... dated by when those prints were read, so that newer ones move it on, and its age by the exchange's last trade", lr_["asof"] == iwm_["fetched"] and lr_["anchorAge"] == 14 * 60 - 250, str(lr_))
        iwm_["t"] = [t - 1200 for t in iwm_["t"]]
        check("... a fund that has not printed near the last trade (at night) gives no estimate: the delayed bars", server._add_live(rty_) is rty_)
        # Friday 16:59, and the fund's prints up to 19:59; then Sunday evening, when the future trades again and the fund does not
        F1655 = T11 + 3 * 86400 + 5 * 3600 + 55 * 60
        fri_ = {**mk([F1655 - 600, F1655 - 300, F1655], [2100, 2100, 2100], asof=utc(F1655 + 210)), "symbol": "RTY=F"}   # last trade 16:58:30: the fund has a minute more
        iwm_["t"] = [F1655 - 600 + 60 * k for k in range(195)]; iwm_["fetched"] = utc(F1655 + 3 * 3600 + 600)
        for k_ in "ohlc": iwm_[k_] = [210.0] * 15 + [212.1] * 180
        iwm_["v"] = [0] * 195
        def fri_at(t):
            server.time = Clock_(utc(t)); return server._add_live(fri_)
        sun_ = [fri_at(F1655 + 2 * 86400 + m * 60) for m in (66, 180)]   # Sunday 18:01 and 19:55
        check("... nor does Friday's last print of the fund on Sunday evening, when the future trades again and the fund does not", all(x is fri_ for x in sun_), str([(x.get("live") or {}).get("price") for x in sun_]))
        server.time = Clock_(utc(F1655 + 11 * 60)); eve_ = server._add_live({**fri_, "meta": {**fri_["meta"], "asof": utc(F1655 + 10)}})
        check("... in the minutes after Friday's close the last ones before it still count", (eve_.get("live") or {}).get("src") == "yh:IWM", str(eve_.get("live")))
        mon_ = {**fri_, "t": [t + 3 * 86400 for t in fri_["t"]], "meta": {**fri_["meta"], "asof": utc(F1655 + 3 * 86400 + 290)}}
        for k_ in "tohlcv": iwm_[k_] = [x + 3 * 86400 if k_ == "t" else x for x in iwm_[k_][:90]]   # up to 18:14
        server.time = Clock_(utc(F1655 + 3 * 86400 + 80 * 60)); m18_ = server._add_live(mon_)   # Monday 18:15: the fund prints until 20:00
        check("... and on a weekday evening the fund's prints after 18:00 do", (m18_.get("live") or {}).get("src") == "yh:IWM" and abs(m18_["c"][-1] - 2121) < 1e-6 and m18_["t"][-1] == F1655 + 3 * 86400 + 75 * 60, str((m18_["t"][-1] - F1655 - 3 * 86400, m18_["c"][-1])))
    finally:
        server.get_bars, server.time = real_gb_, real_time_
    check("live stand-ins: the funds for the Russell and Dow, Hyperliquid's main markets for the coin futures", [server.LIVE_PROXY.get(s) for s in ("RTY=F", "M2K=F", "YM=F", "MYM=F", "BTC=F", "ETH=F", "NG=F", "HG=F")] == ["yh:IWM", "yh:IWM", "yh:DIA", "yh:DIA", "BTC", "ETH", None, None])

    jobs_ = Side_(); real_side2_, server._side = server._side, jobs_
    try:
        server.time = Clock_(utc(T1650 + 15 * 60)); server.warm("NQ=F", "5m"); j1705 = sorted(jobs_.jobs); jobs_.jobs = []
        server.time = Clock_(utc(T1650 + 35 * 60)); server.warm("NQ=F", "5m"); j1725 = sorted(jobs_.jobs)
    finally:
        server._side = real_side2_
    check("warm follows the fill: at 17:05 a future's minutes and proxy, at 17:25 nothing", j1705 == [("get_bars", "NQ=F"), ("proxy_minutes", "xyz:XYZ100")] and j1725 == [], str((j1705, j1725)))
    server.time = real_time_

    # 3. the disk cache: one file per symbol, and a file is only ever a copy of the symbol asked for
    import tempfile as tf_, shutil as sh_, json as js_
    server.CACHE = tf_.mkdtemp(prefix="meridian-test-")
    names_ = ["XYZ:SP500", "XYZ_SP500", "XYZ SP500", "XYZ/SP500", "M&M.NS", "M_M.NS", "A%3AB", "A:B"]
    paths_ = [server._disk_path(s, "1d") for s in names_]
    check("cache files: different symbols never share a file, every file stays in its timeframe's folder", len(set(paths_)) == len(names_) and all(os.path.dirname(p) == os.path.join(server.CACHE, "1d") for p in paths_ + [server._disk_path("../../X", "1d")]), str([os.path.basename(p) for p in paths_]))
    check("cache files: ordinary symbols keep their plain names", [os.path.basename(server._disk_path(s, "5m")) for s in ("NQ=F", "^GSPC", "BRK-B", "BTC-USD", "7203.T", "EURUSD=X")] == ["NQ=F.json", "^GSPC.json", "BRK-B.json", "BTC-USD.json", "7203.T.json", "EURUSD=X.json"])
    ser_ = lambda s, tf: {"symbol": s, "tf": tf, "t": [86400], "o": [1.0], "h": [1.0], "l": [1.0], "c": [1.0], "v": [1], "meta": {}, "fetched": time.time()}
    def gone_(s, tf): raise RuntimeError("No data found, symbol may be delisted")
    server._ttl = lambda s, tf: 1800.0
    server._fetch_hl, server._fetch_yahoo = ser_, gone_
    perp_ = server.get_bars("xyz:sp500", "1d")
    def ask_(s):
        try: return server.get_bars(s, "1d")["symbol"]
        except RuntimeError as e: return "error: " + str(e)
    got_ = [ask_("XYZ_SP500"), ask_("xyz sp500"), ask_("XYZ/SP500")]
    check("cache: after the perp was loaded, a look-alike symbol is not answered with the perp's bars", perp_["symbol"] == "XYZ:SP500" and all(g.startswith("error: No data found") for g in got_), str(got_))
    os.makedirs(os.path.join(server.CACHE, "1d"), exist_ok=True)
    for age_ in (0, 5 * 86400):   # a file left under the old shared name: fresh, then five days old
        with open(server._disk_path("XYZ_SP500", "1d"), "w") as f_: js_.dump({**ser_("XYZ:SP500", "1d"), "fetched": time.time() - age_}, f_)
        server._mem.pop(("XYZ_SP500", "1d"), None)
        server._fetch_yahoo = gone_; r1_ = ask_("XYZ_SP500")
        check("cache: a file holding another symbol's series is not served, fresh or as the last good copy (%d days old)" % (age_ // 86400), r1_.startswith("error: No data found"), r1_)
    server._fetch_yahoo = ser_
    check("cache: the symbol asked for is fetched and kept under its own name, and read back from disk", ask_("XYZ_SP500") == "XYZ_SP500" and js_.load(open(server._disk_path("XYZ_SP500", "1d")))["symbol"] == "XYZ_SP500" and js_.load(open(server._disk_path("XYZ:SP500", "1d")))["symbol"] == "XYZ:SP500"
          and (server._mem.pop(("XYZ:SP500", "1d")), setattr(server, "_fetch_hl", gone_), ask_("XYZ:SP500"))[2] == "XYZ:SP500")

    # 4b. a session that has begun or ended since a copy was read: the copy says nothing about what came of it
    TUE_ = (date(2026, 11, 17).toordinal() - 719163) * 86400
    et_ = lambda h, m, s=0, day=TUE_: utc(day + h * 3600 + m * 60 + s)   # New York time that Tuesday, as UTC seconds
    held_ = lambda at, last=TUE_ - 86400, **kw: (at, {"t": [last - 86400, last], "meta": {"tz": "America/New_York"}, **kw})
    keep_ = lambda read, now, sym="KO", tf="1d", ttl=1800.0, **kw: server._keep(held_(read, **kw), ttl, sym, tf, now)
    check("a copy from before the open is not served after it, nor one from before the close once the session is over; within one it lasts its time",
          [keep_(et_(9, 5), et_(9, 31)), keep_(et_(9, 29, 50), et_(9, 30, 5), tf="5m", ttl=12.0), keep_(et_(16, 0, 40), et_(16, 1, 5), ttl=60.0, last=TUE_), keep_(et_(16, 19), et_(16, 21))] == [0.0] * 4
          and keep_(et_(8, 0), et_(8, 25)) == 1800.0 and keep_(et_(11, 0), et_(11, 0, 50), ttl=60.0, last=TUE_) == 60.0 and keep_(et_(17, 0), et_(17, 25), last=TUE_) == 1800.0,
          str([keep_(et_(9, 5), et_(9, 31)), keep_(et_(16, 19), et_(16, 21)), keep_(et_(8, 0), et_(8, 25))]))
    check("in the first minutes of a session a daily series without today's bar is asked for again soon; one that has it, or a later hour, is not",
          [keep_(et_(9, 36), et_(9, 36, 30), ttl=60.0), keep_(et_(9, 54), et_(9, 54, 30), ttl=60.0), keep_(et_(9, 36), et_(9, 36, 30), ttl=60.0, last=TUE_), keep_(et_(9, 56), et_(9, 56, 30), ttl=60.0), keep_(et_(9, 36), et_(9, 36, 30), ttl=12.0, tf="5m")] == [5.0, 5.0, 60.0, 60.0, 12.0],
          str([keep_(et_(9, 36), et_(9, 36, 30), ttl=60.0), keep_(et_(9, 56), et_(9, 56, 30), ttl=60.0)]))
    check("... a future's daily bar is another matter, and coins, perpetuals and extended-hours minutes keep no session at all",
          keep_(et_(18, 5), et_(18, 5, 30), sym="NQ=F", ttl=60.0) == 60.0 and all(keep_(et_(9, 5), et_(9, 31), sym=s_, tf=t_) == 1800.0 for s_, t_ in (("BTC-USD", "1d"), ("XYZ:XYZ100", "1d"), ("KO", "x1m"))))
    check("... a last good copy is asked for again after its own twenty seconds, session or none", keep_(et_(9, 29, 50), et_(9, 30, 5), stale=True) == server.STALE_RETRY)
    reads_ = []; kept_, server._fetch_yahoo = server._fetch_yahoo, lambda s, tf: reads_.append(s) or {**ser_(s, tf), "meta": {"tz": "America/New_York"}, "fetched": server.time.time()}
    try:  # the same through get_bars, at half an hour's ttl: 9:20 has the copy of 9:05, 9:30:05 has not; after a restart 9:32 has the file's of 9:30:05, and 16:05 not the one of 15:50
        at_ = lambda u: (setattr(server, "time", Clock_(u)), server.get_bars("KEEP", "5m"), len(reads_))[2]
        n_ = [at_(et_(9, 5)), at_(et_(9, 20)), at_(et_(9, 30, 5)), at_(et_(9, 31))]; server._mem.pop(("KEEP", "5m")); n_ += [at_(et_(9, 32)), at_(et_(15, 50))]; server._mem.pop(("KEEP", "5m")); n_.append(at_(et_(16, 5)))
        check("... in the server's own cache, in memory and on disk", n_ == [1, 1, 2, 2, 2, 3, 4], str(n_))
    finally:
        server.time, server._fetch_yahoo = real_time_, kept_; server._mem.pop(("KEEP", "5m"), None)

    # 4c. a market abroad whose hours are not known (Taipei): New York's clock does not say how long its copy lasts
    check("a stock market abroad that is not in the table of hours is known for one", server.unknown_hours("2330.TW", "Asia/Taipei") and not any(server.unknown_hours(s_, z_) for s_, z_ in (("7203.T", "Asia/Tokyo"), ("KO", "America/New_York"), ("NQ=F", "America/New_York"), ("BTC-USD", "UTC"), ("EURUSD=X", "Europe/London"), ("2330.TW", None))))
    class Wed_(datetime):
        at_ = 0
        @classmethod
        def now(cls, tz=None): return datetime.fromtimestamp(cls.at_, tz)
    kept_ = server.datetime, server._ttl; server.datetime, server._ttl = Wed_, real_ttl_
    try:
        server._mem[("2330.TW", "1d")] = (0.0, {**ser_("2330.TW", "1d"), "meta": {"tz": "Asia/Taipei"}})
        Wed_.at_ = calendar_utc_(2026, 10, 21, 1, 10); server.time = Clock_(Wed_.at_); in_ = server._ttl("2330.TW", "1d")   # Wednesday 09:10 there, 21:10 on Tuesday in New York
        Wed_.at_ = calendar_utc_(2026, 10, 24, 1, 10); server.time = Clock_(Wed_.at_); off_ = server._ttl("2330.TW", "1d")   # Saturday
        check("... its copy is read again every minute on a weekday there, not every half hour", (in_, off_) == (60.0, 1800.0), str((in_, off_)))
    finally:
        server.datetime, server._ttl = kept_; server.time = real_time_; server._mem.pop(("2330.TW", "1d"), None)

    # 5. a last good copy is asked for again ~20 s later, whatever the ttl has become in between
    calls_ = []; ttl_ = [12.0]; fail_ = [False]
    def flaky_(s, tf):
        calls_.append(s)
        if fail_[0]: raise RuntimeError("HTTP 429")
        return {**ser_(s, tf), "c": [float(len(calls_))]}
    server._ttl, server._fetch_yahoo = (lambda s, tf: ttl_[0]), flaky_
    key_ = ("RETRY", "5m")
    back_ = lambda sec: server._mem.__setitem__(key_, (server._mem[key_][0] - sec, server._mem[key_][1]))   # let `sec` seconds pass for this entry
    g1 = server.get_bars("RETRY", "5m"); back_(13); fail_[0] = True
    g2 = server.get_bars("RETRY", "5m")                       # 16:19:50: the read fails, the last good copy is served
    ttl_[0] = 1800.0; fail_[0] = False                       # 16:20: the session's ttl ends; the provider is well again
    back_(10); g3 = server.get_bars("RETRY", "5m"); n3 = len(calls_)
    back_(15); g4 = server.get_bars("RETRY", "5m")           # 25 s after the failure
    check("a failed read serves the last good copy, flagged, and does not ask again within 20 s", g2.get("stale") is True and g2["c"] == g1["c"] and "stale" not in g1 and g3.get("stale") is True and n3 == 2)
    check("... and asks again once 20 s have passed, though the ttl rose from 12 s to 1800 s in between", len(calls_) == 3 and "stale" not in g4 and g4["c"] == [3.0], str((len(calls_), g4.get("stale"))))
    fail_[0] = True; ttl_[0] = 12.0; back_(13); g5 = server.get_bars("RETRY", "5m"); back_(25); g6 = server.get_bars("RETRY", "5m")
    check("a provider that stays down is asked every ~20 s, and the copy stays flagged", g5.get("stale") is True and g6.get("stale") is True and g6["c"] == [3.0] and len(calls_) == 5, str(len(calls_)))
finally:
    if server.CACHE != real_cache_: sh_.rmtree(server.CACHE, ignore_errors=True)
    server.time, server.session_open, server.get_bars, server.proxy_minutes, server.CACHE, server._ttl, server._fetch_yahoo, server._fetch_hl = real_time_, real_so_, real_gb_, real_pm_, real_cache_, real_ttl_, real_fy_, real_fh_
    for k_ in [k for k in server._mem if k[0] in ("XYZ:SP500", "XYZ_SP500", "XYZ SP500", "XYZ/SP500", "RETRY")]: server._mem.pop(k_, None)
print("all passed" if not fails else f"{fails} FAILED"); sys.exit(1 if fails else 0)
