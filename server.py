#!/usr/bin/env python3
"""
Meridian data server. Standard library only.

Serves the web app from ./web and proxies price history from Yahoo's public chart endpoint,
with a memory + disk cache. A failed fetch returns the last cached copy flagged `stale`, or an error.

Free exchange data for futures is ten minutes late everywhere. For the futures in LIVE_PROXY the
gap is filled with bars projected from a market that trades the same thing live around the clock
(a Hyperliquid perpetual), scaled to the last real exchange print. Those bars are estimates, are
always labelled as such (`live` in the response), and are replaced by exchange bars as they arrive.

Bar times are sent as exchange wall-clock seconds (the exchange's local time encoded as if it
were UTC), so the client can use UTC date math everywhere. Daily bars sit at local midnight.
"""
from __future__ import annotations

import calendar
import gzip
import http.client
import io
import json
import os
import re
import ssl
import sys
import threading
import time
import urllib.error
import urllib.parse
import urllib.request
from concurrent.futures import ThreadPoolExecutor
from datetime import date, datetime, timedelta
from functools import lru_cache
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
from zoneinfo import ZoneInfo

import metrics as M
import official
import portfolio

ROOT = os.path.dirname(os.path.abspath(__file__))
WEB = os.path.join(ROOT, "web")
# The disk cache lives in the user's cache folder, not next to the code: that folder may be synced
# (iCloud Documents) and the cache churns. macOS may also clear it when the disk runs low, which
# is fine: everything in it is fetched again on demand. MERIDIAN_CACHE moves it.
CACHE = os.path.join(os.environ.get("MERIDIAN_CACHE") or os.path.join(os.path.expanduser("~"), "Library", "Caches", "meridian"), "v4")
CACHE_MAX_BYTES = 512 * 1024 * 1024   # oldest files go first once the cache is bigger than this
CACHE_MAX_AGE = 14 * 86400            # a series not fetched again for this long is dropped
PORT = int(sys.argv[1]) if len(sys.argv) > 1 else int(os.environ.get("PORT", "8830"))
UA = "Mozilla/5.0"  # the provider rate-limits long browser-style agents
TIMEOUT = 12

# tf -> (yahoo interval, yahoo range)
TF = {
    "1m": ("1m", "7d"),
    "5m": ("5m", "60d"),
    "15m": ("15m", "60d"),
    "30m": ("30m", "60d"),
    "1h": ("60m", "730d"),
    "1d": ("1d", None),
    "x1m": ("1m", "5d"),  # internal: 1-minute bars including pre-market and after-hours prints
}
ET = ZoneInfo("America/New_York")
INTERVAL_SEC = {"1m": 60, "5m": 300, "15m": 900, "30m": 1800, "1h": 3600, "1d": 86400, "x1m": 60}

HL_INFO = "https://api.hyperliquid.xyz/info"
# Delayed future -> the live Hyperliquid market that tracks it. Kept only where projecting the last
# ten minutes from the proxy beat showing the ten-minute-old price by 4x or more on a week of
# 1-minute bars (measured 2026-11-15; median / 90th-percentile error of the projection, in bp):
#   NQ 0.8 / 2.3   ES 0.6 / 1.6   gold 1.5 / 3.9   silver 1.7 / 4.6   crude 1.8 / 4.9   Brent 2.9 / 7.6
# Left out because the proxy did not help: HG, NG, PL, PA, HO, 6E, NKD.
# The Russell and Dow have no live market on Hyperliquid. Their funds IWM and DIA do as well while they
# print, 04:00 to 20:00 New York time ("yh:" is Yahoo's undelayed series of a fund, pre-market and
# after-hours prints included; see fund_minutes). Same test, measured 2026-12-27 (median / 90th pct, bp):
#   RTY 0.5 / 2.2 (the old price: 4.1 / 12.6)   YM 0.6 / 2.4 (4.0 / 12.1)
# CME's bitcoin and ether futures follow Hyperliquid's main BTC and ETH markets: 4.2x and 4.1x better.
LIVE_PROXY = {
    "NQ=F": "xyz:XYZ100", "MNQ=F": "xyz:XYZ100",
    "ES=F": "xyz:SP500", "MES=F": "xyz:SP500",
    "RTY=F": "yh:IWM", "M2K=F": "yh:IWM",
    "YM=F": "yh:DIA", "MYM=F": "yh:DIA",
    "GC=F": "xyz:GOLD", "SI=F": "xyz:SILVER",
    "CL=F": "xyz:CL", "BZ=F": "xyz:BRENTOIL",
    "BTC=F": "BTC", "ETH=F": "ETH",
}
# Stock or ETF -> the Hyperliquid perpetual on the same thing, used only outside regular hours and
# only to fill stretches with no exchange print (overnight, weekends, thin pre-markets). Kept where,
# against a week of real extended-hours prints (measured 2026-11-16), projecting 10 minutes ahead
# beat holding the last print by 40% or more, on a perp trading at least $1M a day (median 6.9 bp
# against 18.9 bp across the list). 56 other listed names failed and are left without estimates.
# Across long stretches, reading the estimate one minute BEFORE the next real print (15 names):
#   overnight 20:00 -> 04:00   median 9.5 bp, worst 42     (holding the last print: 75 bp, worst 314)
#   weekend, Fri 20:00 -> Mon  median 14 bp,  worst 27     (holding the last print: 55 bp, worst 612)
# PLTR, CBRS and SKHX were added on 2026-11-22 by tools/proxy_check.py (same tests, newest 3.5 days):
#   PLTR 8.8 bp vs 20.4 held, CBRS 16.7 vs 33.1, SKHX 29.3 vs 48.9; that run kept no new futures.
_STOCKS = ("NVDA SKHY SNDK SOXL MU SPCX DRAM AMD GOOGL CRCL AAPL EWY INTC NBIS KORU MSFT TSLA AMZN MSTR "
           "META COIN MRVL CRWV HOOD MRNA AVGO RKLB TSM IREN ORCL SMH DELL ASML PLTR CBRS SKHX").split()
STOCK_PROXY = {**{n: "xyz:" + n for n in _STOCKS},
               "SPY": "xyz:SP500", "QQQ": "xyz:XYZ100", "GLD": "xyz:GOLD", "IAU": "xyz:GOLD", "SLV": "xyz:SILVER", "USO": "xyz:CL"}
ANCHOR_SLACK = 120  # seconds the shared 1-minute anchor may sit behind a chart's own newest print (see fresh_anchor)
MAX_PROXY_MINUTES = 15000  # paged, 5000 candles a request; covers a long holiday weekend
STOCK_TYPES = ("EQUITY", "ETF")

# ── metrics (served at /metrics, see metrics.py and monitoring/) ──
M_HTTP = M.counter("meridian_http_requests_total", "HTTP requests answered, by route and status code.", ("route", "code"))
M_HTTP_T = M.histogram("meridian_http_request_duration_seconds", "Time to answer an HTTP request, by route.", ("route",))
M_UP = M.counter("meridian_upstream_requests_total", "Requests to the data providers, by provider and outcome (ok, no_data, throttled, http_error, timeout, network_error).", ("provider", "outcome"))
M_UP_T = M.histogram("meridian_upstream_request_duration_seconds", "Time a data provider took to answer, by provider.", ("provider",))
M_CACHE = M.counter("meridian_cache_lookups_total", "Series lookups by where the answer came from: memory, disk, fetched, stale (provider failed; last good copy served) or error.", ("result",))
M_CACHE_N = M.gauge("meridian_cache_series", "Series held in memory.")
M_DISK_B = M.gauge("meridian_cache_disk_bytes", "Size of the on-disk cache.")
M_DISK_N = M.gauge("meridian_cache_disk_files", "Files in the on-disk cache.")
M_PRUNED = M.counter("meridian_cache_pruned_files_total", "Cache files removed by the size and age limits.")
M_PRUNED_B = M.counter("meridian_cache_pruned_bytes_total", "Bytes removed by the cache size and age limits.")
M_FILL = M.counter("meridian_live_fill_total", "Live-estimate attempts on a response: fill (delayed futures projected), ext (stock outside regular hours), none (nothing to add) or error.", ("outcome",))
M_ANCHOR = M.gauge("meridian_live_anchor_age_seconds", "How old the newest real exchange print was when a live estimate was last built for this symbol (only symbols seen in the last 10 minutes).", ("symbol",))
_proxy_asked: dict = {}  # coin -> when a live proxy was last asked for (fetched or not)
M_PROXY = M.gauge("meridian_proxy_last_candle_age_seconds", "Age of the newest 1-minute candle held for each Hyperliquid market used as a live proxy.", ("coin",))
M_START = M.gauge("meridian_start_time_seconds", "When this server started, as Unix time.")
M_START.set(time.time())
M_CPU = M.gauge("meridian_process_cpu_seconds", "CPU time used by the server process (user + system).")
M_RSS = M.gauge("meridian_process_max_resident_memory_bytes", "Peak resident memory of the server process.")
M_THREADS = M.gauge("meridian_threads", "Live threads in the server process.")
M_INFO = M.gauge("meridian_build_info", "Always 1; the labels say what is running.", ("python",))
M_INFO.set(1, python=sys.version.split()[0])
_anchor_seen: dict[str, tuple[float, float]] = {}  # symbol -> (when, anchor age)

_mem: dict[tuple[str, str], tuple[float, dict]] = {}
_locks: dict[tuple[str, str], threading.Lock] = {}
_locks_guard = threading.Lock()
_pool = ThreadPoolExecutor(max_workers=8)
_side = ThreadPoolExecutor(max_workers=8)  # what a chart will need besides its own bars (warm); its jobs never wait on another job


def _is_crypto(symbol: str) -> bool:
    return symbol.endswith("-USD") or symbol.endswith("-USDT")


def hl_coin(symbol: str) -> str | None:
    """'XYZ:XYZ100' (as the app upper-cases it) -> Hyperliquid's 'xyz:XYZ100'; None if not one."""
    s = symbol.strip()
    return "xyz:" + s[4:].upper() if s[:4].lower() == "xyz:" and len(s) > 4 else None


# The feed runs behind the exchange (about 10 minutes for futures), so each session is treated as
# open for a while after its close: the last bars are still arriving.
LAG_MIN = 20


# Regular hours of the other markets Meridian lists, by ticker suffix: (time zone, open, close) in
# local minutes of the day. Their lunch breaks (Tokyo, Hong Kong) count as open; holidays are not
# known. web/js/static.js has the same table (tests/parity.mjs compares the two).
WORLD_SESSIONS = {
    ".T": ("Asia/Tokyo", 540, 930), ".HK": ("Asia/Hong_Kong", 570, 960), ".L": ("Europe/London", 480, 990),
    ".DE": ("Europe/Berlin", 540, 1050), ".PA": ("Europe/Paris", 540, 1050), ".AS": ("Europe/Amsterdam", 540, 1050),
    ".MC": ("Europe/Madrid", 540, 1050), ".MI": ("Europe/Rome", 540, 1050), ".SW": ("Europe/Zurich", 540, 1050),
    ".ST": ("Europe/Stockholm", 540, 1050), ".AX": ("Australia/Sydney", 600, 960), ".NS": ("Asia/Kolkata", 555, 930),
    ".TO": ("America/Toronto", 570, 960), ".KS": ("Asia/Seoul", 540, 930),
}
WORLD_INDEX = {"^N225": ".T", "^HSI": ".HK", "^FTSE": ".L", "^GDAXI": ".DE", "^STOXX50E": ".DE", "^FCHI": ".PA",
               "^AXJO": ".AX", "^BSESN": ".NS", "^GSPTSE": ".TO", "^KS11": ".KS"}


def world_session(symbol: str):
    """(time zone, open, close) for a symbol traded on one of WORLD_SESSIONS' markets, else None."""
    key = WORLD_INDEX.get(symbol)
    if key is None:
        i = symbol.rfind(".")
        key = symbol[i:] if i > 0 else None
    return WORLD_SESSIONS.get(key) if key else None


# ── the US market calendar ──
# The New York Stock Exchange's holidays and 13:00 closes, by rule. Checked on 2026-12-24 against ten
# years of SPY: the rule names every weekday without a daily bar (95 of 95, the two days of
# mourning included as listed) and every short session in two years of hourly bars (7 of 7).
# web/js/calendar.js has the same rules (tests/parity.mjs compares the two).
US_SPECIAL = {date(2018, 12, 5): "Day of mourning", date(2025, 1, 9): "Day of mourning"}


def _easter(y: int) -> date:
    a, (b, c) = y % 19, divmod(y, 100)
    (d, e), f = divmod(b, 4), (b + 8) // 25
    g = (b - f + 1) // 3
    h = (19 * a + b - d - g + 15) % 30
    i, k = divmod(c, 4)
    el = (32 + 2 * e + 2 * i - h - k) % 7
    m = (a + 11 * h + 22 * el) // 451
    mo, dy = divmod(h + el - 7 * m + 114, 31)
    return date(y, mo, dy + 1)


def _nth(y: int, m: int, wd: int, n: int) -> date:
    """The n-th given weekday (Monday = 0) of a month; n = -1 for the last."""
    if n < 0:
        d = (date(y + 1, 1, 1) if m == 12 else date(y, m + 1, 1)) - timedelta(days=1)
        return d - timedelta(days=(d.weekday() - wd) % 7)
    d = date(y, m, 1)
    return d + timedelta(days=(wd - d.weekday()) % 7 + 7 * (n - 1))


def _observed(d: date) -> date:
    """A holiday on a Saturday is kept the Friday before, one on a Sunday the Monday after."""
    return d - timedelta(days=1) if d.weekday() == 5 else d + timedelta(days=1) if d.weekday() == 6 else d


@lru_cache(maxsize=None)
def us_holidays(y: int) -> dict:
    """{date: name} of the days the US stock market is shut in year y."""
    h = {}
    if date(y, 1, 1).weekday() != 5:  # a Saturday New Year's Day is not made up
        h[_observed(date(y, 1, 1))] = "New Year's Day"
    h[_nth(y, 1, 0, 3)] = "Martin Luther King Jr. Day"
    h[_nth(y, 2, 0, 3)] = "Presidents' Day"
    h[_easter(y) - timedelta(days=2)] = "Good Friday"
    h[_nth(y, 5, 0, -1)] = "Memorial Day"
    if y >= 2022:
        h[_observed(date(y, 6, 19))] = "Juneteenth"
    h[_observed(date(y, 7, 4))] = "Independence Day"
    h[_nth(y, 9, 0, 1)] = "Labor Day"
    h[_nth(y, 11, 3, 4)] = "Thanksgiving"
    h[_observed(date(y, 12, 25))] = "Christmas"
    h.update({d: n for d, n in US_SPECIAL.items() if d.year == y})
    return h


def us_holiday(d: date):
    """The holiday's name if the US stock market is shut that day, else None."""
    return us_holidays(d.year).get(d)


def us_early_close(d: date) -> bool:
    """Does the US stock market close at 13:00 that day? The day after Thanksgiving, and July 3 and
    December 24 when they are trading days."""
    if d.weekday() >= 5 or us_holiday(d):
        return False
    return d == _nth(d.year, 11, 3, 4) + timedelta(days=1) or (d.month, d.day) in ((7, 3), (12, 24))


def us_close_min(d: date) -> int:
    """The regular session's closing minute of the day in New York."""
    return 13 * 60 if us_early_close(d) else 16 * 60


def us_last_close(now: float) -> float:
    """The most recent close of a US stock session at or before `now` (16:00 New York time, 13:00
    on a short day; weekends and holidays have none), as UTC seconds."""
    d = datetime.fromtimestamp(now, ET)
    day = d.date()
    while True:
        if day.weekday() < 5 and not us_holiday(day):
            m = us_close_min(day)
            # built from the calendar date so a daylight-saving change in between cannot shift the hour
            c = datetime(day.year, day.month, day.day, m // 60, m % 60, tzinfo=ET)
            if c <= d:
                return c.timestamp()
        day -= timedelta(days=1)


def day_close_sec(t: int, symbol: str | None = None) -> int:
    """Seconds from a daily bar's time (midnight of its day, as wall-clock seconds) to that
    session's close: 16:00 in New York, or 13:00 on a short day; for a stock of another market
    (world_session) that market's own close, whatever the US calendar says."""
    w = world_session(symbol) if symbol else None
    if w:
        return w[2] * 60
    return us_close_min(date.fromordinal(719163 + int(t) // 86400)) * 60


# Futures on those days, as CME's Globex keeps them (checked against 2025's hourly bars, the last
# year the provider published holiday sessions): shut from the evening before through 18:00 on
# Christmas, New Year's Day and Good Friday; on the other holidays trading halts early until 18:00
# (13:00 for stock-index, interest-rate and currency futures, 14:30 for energy and metals); on a
# 13:00 stock-market close, at 13:15 and 13:45. One exception to Good Friday: when it is the first
# Friday of the month the jobs report comes out that morning, and the first group trades from
# Thursday evening until 09:15 (2015, 2021, 2023, 2026; the provider's bars show ES trading that
# Thursday evening in 2026 and not in 2025, energy and metals in neither). Grains keep different
# holiday hours and have no live estimate; they are not modelled.
FUTURES_FULL_HOLIDAYS = ("Christmas", "New Year's Day", "Good Friday")
EARLY_HALT_FUTURES = ("ES", "NQ", "YM", "RTY", "MES", "MNQ", "MYM", "M2K", "NKD",      # stock indexes
                      "ZT", "ZF", "ZN", "TN", "ZB", "UB",                                # Treasuries
                      "6A", "6B", "6C", "6E", "6J", "6M", "6N", "6S")                    # currencies


# CME's coin futures do not stop for the night or for most of the weekend: the provider has bars for them
# from 17:00 to 18:00 every day, on Friday evening and on Sunday from midnight on (seen each week of
# December 2026; none on a Saturday). A weekend's trades have Monday's trade date (see trade_day).
COIN_FUTURES = ("BTC", "MBT", "ETH", "MET", "SOL", "XRP")


def coin_future(symbol: str) -> bool:
    return symbol.endswith("=F") and symbol[:-2].upper() in COIN_FUTURES


def trade_day(w: float) -> int:
    """The trade date (its midnight, as bars are timed) of a future's trade at wall-clock time w: it begins
    at 18:00 the evening before, and what trades on a weekend belongs to Monday."""
    n = int(w + 6 * 3600) // 86400
    wd = (n + 3) % 7  # Monday = 0 (1970-01-01 was a Thursday)
    return (n + (7 - wd if wd >= 5 else 0)) * 86400


def trade_day_start(t: int) -> int:
    """When the trade date of the daily bar at t begins: 18:00 the evening before, for a Monday on Friday."""
    return t - (54 if (t // 86400 + 3) % 7 == 0 else 6) * 3600


def futures_halt(symbol: str, d: date):
    """The minute of New York day d from which a holiday shuts this future until 18:00, else None."""
    name = us_holiday(d)
    first = symbol[:-2].upper() in EARLY_HALT_FUTURES
    if name == "Good Friday" and first and d.day <= 7:
        return 9 * 60 + 15
    if name in FUTURES_FULL_HOLIDAYS:
        return 0
    if name and d not in US_SPECIAL:
        return 13 * 60 if first else 14 * 60 + 30
    if us_early_close(d):
        return 13 * 60 + 15 if first else 13 * 60 + 45
    return None


def market_day(symbol: str, now: datetime | None = None) -> dict:
    """What the US calendar says about today for this instrument: {"holiday": name} when its market
    is shut for one, {"early": minute it closes} on a short day, else {}."""
    now = now or datetime.now(ET)
    if _is_crypto(symbol) or hl_coin(symbol) or world_session(symbol) or symbol.endswith("=X"):
        return {}
    d = now.date()
    if symbol.endswith("=F"):
        halt = futures_halt(symbol, d)
        return {} if halt is None else {"holiday": us_holiday(d)} if halt == 0 else {"early": halt}
    name = us_holiday(d)
    return {"holiday": name} if name else {"early": 13 * 60} if us_early_close(d) else {}


def session_open(symbol: str, now: datetime | None = None, lag: int = LAG_MIN) -> bool:
    """Is this instrument's market trading (or, with lag, its delayed data still arriving)?"""
    if _is_crypto(symbol) or hl_coin(symbol):
        return True
    now = now or datetime.now(ET)
    w = world_session(symbol)
    if w:  # another market: its own clock, not New York's
        loc = now.astimezone(ZoneInfo(w[0]))
        m = loc.hour * 60 + loc.minute
        return loc.weekday() < 5 and (w[1] - 5 if lag else w[1]) <= m <= w[2] + lag
    wd, mins = now.weekday(), now.hour * 60 + now.minute  # Monday = 0
    if symbol.endswith("=F"):  # futures: Sunday 18:00 to Friday 17:00 ET, shut 17:00-18:00 daily (coin futures: neither)
        coin, evening, day = coin_future(symbol), mins >= 18 * 60, now.date()
        if wd == 5:  # (a coin future's feed ends with Friday: its last minutes are still arriving)
            return coin and mins < lag and futures_halt(symbol, day - timedelta(days=1)) != 0
        if wd == 6 and not (evening or coin):
            return False
        if (wd == 6 or evening) and futures_halt(symbol, day + timedelta(days=1)) == 0:
            return False  # no evening session into a day the exchange is shut
        halt = futures_halt(symbol, day)
        if halt is not None and (halt + lag if halt else 0) <= mins < 18 * 60:
            return False  # a holiday: shut, or halted early, until the evening
        if wd == 4:
            return halt != 0 if coin else mins < 17 * 60 + lag
        return coin or wd == 6 or not (17 * 60 + lag <= mins < 18 * 60)
    if symbol.endswith("=X"):  # currencies: Sunday 17:00 to Friday 17:00 ET
        if wd == 5:
            return False
        if wd == 6:
            return mins >= 17 * 60
        if wd == 4:
            return mins < 17 * 60 + lag
        return True
    if wd >= 5 or us_holiday(now.date()):
        return False
    return (9 * 60 + 25 if lag else 9 * 60 + 30) <= mins <= us_close_min(now.date()) + lag


def extended_hours(now: datetime | None = None) -> bool:
    """US stocks print outside the regular session on trading days from 04:00 to 20:00 ET (to 17:00
    after a 13:00 close)."""
    now = now or datetime.now(ET)
    d = now.date()
    if now.weekday() >= 5 or us_holiday(d):
        return False
    return 4 * 60 <= now.hour * 60 + now.minute < (17 * 60 if us_early_close(d) else 20 * 60)


def unknown_hours(symbol: str, tz: str | None) -> bool:
    """A stock market abroad that is not in WORLD_SESSIONS: New York's clock does not tell whether it trades."""
    return bool(tz) and not tz.startswith("America/") and not (world_session(symbol) or symbol.endswith(("=F", "=X")) or _is_crypto(symbol) or hl_coin(symbol))


def _ttl(symbol: str, tf: str) -> float:
    if tf == "x1m":
        return 12.0 if extended_hours() else 600.0
    held = _mem.get((symbol, tf))
    tz = held and held[1].get("meta", {}).get("tz")
    if session_open(symbol) or (unknown_hours(symbol, tz) and datetime.now(ZoneInfo(tz)).weekday() < 5):
        return 60.0 if tf == "1d" else 12.0
    return 1800.0


def _provider(url: str) -> str:
    host = urllib.parse.urlparse(url).hostname or ""
    return "yahoo" if host.endswith("yahoo.com") else "hyperliquid" if host.endswith("hyperliquid.xyz") else "other"


# Connections to the providers are kept open between requests, and answers asked for compressed:
# measured 2026-12-26, a 427 KB Yahoo answer took 0.06 s that way against 0.19 s on a new connection
# uncompressed; Hyperliquid (which does not compress) 0.18 s against 0.25 s for a small one.
KEEP_IDLE = 45.0  # seconds; an older idle connection is dropped rather than tried
_conns: dict[str, list] = {}
_conns_guard = threading.Lock()


def _request(url: str, body: bytes | None, headers: dict) -> bytes:
    """The body of a provider's answer; raises urllib's HTTPError for an error status, as urlopen does."""
    u = urllib.parse.urlsplit(url)
    if u.scheme != "https" or urllib.request.getproxies():  # behind a proxy: let urllib find its way
        with urllib.request.urlopen(urllib.request.Request(url, data=body, headers=headers), timeout=TIMEOUT) as r:
            return r.read()
    target = u.path + ("?" + u.query if u.query else "")
    while True:
        with _conns_guard:
            idle = _conns.setdefault(u.netloc, [])
            conn, at = idle.pop() if idle else (None, 0.0)
        reused = conn is not None
        if reused and time.time() - at > KEEP_IDLE:
            conn.close()
            continue
        conn = conn or http.client.HTTPSConnection(u.netloc, timeout=TIMEOUT)
        try:
            conn.request("POST" if body is not None else "GET", target, body, {**headers, "Accept-Encoding": "gzip"})
            r = conn.getresponse()
            raw = r.read()
        except Exception as e:
            conn.close()
            # the far end closed a kept connection: ask again (every request here only reads)
            if reused and isinstance(e, (http.client.RemoteDisconnected, ConnectionError, ssl.SSLError)):  # (SSLError: how Python 3.12 reports it)
                continue
            raise
        if r.will_close:
            conn.close()
        else:
            with _conns_guard:
                _conns[u.netloc].append((conn, time.time()))
        if r.status in (301, 302, 303, 307, 308):
            with urllib.request.urlopen(urllib.request.Request(url, data=body, headers=headers), timeout=TIMEOUT) as r2:
                return r2.read()
        if (r.getheader("Content-Encoding") or "").lower() == "gzip":
            raw = gzip.decompress(raw)
        if r.status >= 400:
            raise urllib.error.HTTPError(url, r.status, r.reason, r.headers, io.BytesIO(raw))
        return raw


def _http_json(url: str, payload: dict | None = None):
    headers = {"User-Agent": UA, "Accept": "application/json"}
    body = None
    if payload is not None:
        headers["Content-Type"] = "application/json"
        body = json.dumps(payload).encode("utf-8")
    prov, t0, outcome = _provider(url), time.time(), "ok"
    try:
        return json.loads(_request(url, body, headers).decode("utf-8"))
    except urllib.error.HTTPError as e:
        outcome = "throttled" if e.code == 429 else "http_error"
        if e.code != 429:
            # The provider says "no such symbol" or "outside the window I keep" with an error status
            # and a JSON document. That is an answer, not a failure of the provider: count it apart
            # (an alert on failures should not fire because a watchlist holds a delisted symbol),
            # and hand the document on, since the body can be read only once.
            try:
                e.doc = json.loads(e.read().decode("utf-8"))
                # a client error carrying a chart document is the provider's answer; a 5xx is a failure whatever its body
                if e.code < 500 and isinstance(e.doc, dict) and isinstance(e.doc.get("chart"), dict):
                    outcome = "no_data"
            except Exception:
                e.doc = None
        raise
    except Exception as e:
        outcome = "timeout" if "timed out" in str(e) or isinstance(e, TimeoutError) else "network_error"
        raise
    finally:
        M_UP.inc(provider=prov, outcome=outcome)
        M_UP_T.observe(time.time() - t0, provider=prov)


def _round(x: float) -> float:
    ax = abs(x)
    if ax >= 100:
        return round(x, 3)
    if ax >= 1:
        return round(x, 4)
    return round(x, 8)


def _fetch_yahoo(symbol: str, tf: str, rng: str | None = None) -> dict:
    """`rng` asks for a shorter window than the timeframe's default (the snapshot build uses it)."""
    interval, default = TF[tf]
    rng = rng or default
    ext = tf == "x1m"
    if rng is None:
        qs = f"interval={interval}&period1=-631152000&period2={int(time.time()) + 86400}"
    else:
        qs = f"interval={interval}&range={rng}"
    url = (
        "https://query1.finance.yahoo.com/v8/finance/chart/"
        + urllib.parse.quote(symbol, safe="")
        + f"?{qs}&includePrePost={'true' if ext else 'false'}&events=div%2Csplits"
    )
    try:
        doc = _http_json(url)
    except urllib.error.HTTPError as e:
        doc = getattr(e, "doc", None)  # read by _http_json
        if not isinstance(doc, dict) or "chart" not in doc:
            raise RuntimeError(f"HTTP {e.code} from data provider")
    if ext:
        data = drop_bad_prints(parse_chart(doc, symbol, "1m"))
        data["tf"] = "x1m"
        return data
    try:
        data = parse_chart(doc, symbol, tf)
    except RuntimeError as e:
        # recently listed symbols reject the full hourly window; ask for a little less
        if rng == "730d" and "730 days" in str(e):
            return parse_chart(_http_json(url.replace("range=730d", "range=1y")), symbol, tf)
        raise
    if tf == "1d" and symbol.endswith("=F"):
        try:
            prev = own_close(symbol, doc["chart"]["result"][0].get("meta") or {}, data)
        except (KeyError, IndexError, TypeError, ValueError, ZeroDivisionError):
            prev = None  # an answer that makes no sense: the change is then against the bar before, as ever
        if prev:
            data["meta"]["prev"] = prev
    blank = blank_days(doc, data) if tf == "1d" else []
    if blank:
        try:
            fill_blank_days(data, blank, _fetch_yahoo(symbol, "1h", "5d"))
        except Exception:
            pass  # the series as the provider gave it
    return data


# ── what a future's one-day change is measured against ──
# A continuous future goes from one contract to the next every month or quarter, and on that day its
# series sets the new contract's bar beside the old one's close. Natural gas showed -13.2% on
# 2026-12-28: 4.3% was the fall, the rest the step from January gas to February's. The contract has a
# daily series of its own, whose previous close is the one to measure the newest bar against.
MONTHS = ("Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec")
MONTH_CODES = "FGHJKMNQUVXZ"
CONTRACT_WAIT = 2.5     # seconds a future's own bars wait for the answer; one that takes longer is there for the next read
CONTRACT_KEEP = (3600.0, 900.0)  # an answer holds for the bar it was given for, asked again this much later (the close may be corrected); shorter when no contract had that bar
CONTRACT_PAUSE = 300.0  # nobody is asked about any contract for this long after a refusal, or three failures in a row
_contracts: dict[str, str] = {}  # NG=F -> NGG27.NYM, the contract its newest bar belonged to when last read
_own_closes: dict[str, tuple] = {}  # NG=F -> (its newest bar, that bar's open, ask again from, what its contract closed at the session before)
_lookups = {"until": 0.0, "failed": 0, "refused": 0}  # paused until; failures in a row; refusals so far (tools/snapshot.py counts them)
_contract_pool = ThreadPoolExecutor(max_workers=6)  # its jobs only ask the provider, and wait on no other job


def _contract_days(symbol: str, name: str) -> dict | None:
    """The contract's newest days, dated as the continuous series is; None if the provider knows no such
    contract. Raises when it refuses or does not answer, and then nobody asks again for a while."""
    if time.time() < _lookups["until"]:
        raise RuntimeError("contract lookups are paused")
    try:
        doc = _http_json("https://query1.finance.yahoo.com/v8/finance/chart/" + urllib.parse.quote(name, safe="") + "?interval=1d&range=5d&includePrePost=false")
    except Exception as e:
        code = getattr(e, "code", 0)
        if code == 404 or (400 <= code < 500 and code != 429 and isinstance(getattr(e, "doc", None), dict)):
            _lookups["failed"] = 0
            return None  # that is an answer
        _lookups["failed"] += 1
        _lookups["refused"] += code == 429
        if code == 429 or _lookups["failed"] >= 3:
            _lookups["until"] = time.time() + CONTRACT_PAUSE
        raise
    _lookups["failed"] = 0
    try:
        return parse_chart(doc, symbol, "1d")
    except Exception:
        return None


def contract_names(symbol: str, meta: dict, day: int) -> list:
    """The contracts it can stand on, the likeliest first: the one its name states ('Natural Gas Feb 27'), then the nearest months."""
    exch, d = meta.get("exchangeName") or "", datetime.fromtimestamp(day, ZoneInfo("UTC"))
    if not exch:
        return []
    months = [(d.month - 1 + k) % 12 + 12 * (d.year + (d.month - 1 + k) // 12) for k in range(7)]
    m = re.search(r"\b(" + "|".join(MONTHS) + r")[a-z]*[ -](?:20)?(\d\d)\b", meta.get("shortName") or "")
    named = [MONTHS.index(m[1]) + 12 * (2000 + int(m[2]))] if m else []
    return [f"{symbol[:-2]}{MONTH_CODES[x % 12]}{x // 12 % 100:02d}.{exch}" for x in [*named, *(x for x in months if x not in named)]]


def _find_own_close(symbol: str, names: list, t: int, o: float, before: int) -> None:
    """Asks for one contract after another until one has the bar (t, o), and keeps what it closed at on `before`."""
    k = _own_closes.get(symbol)
    if k and k[0] == t and abs(k[1] / o - 1) < 1e-6 and time.time() < k[2]:
        return  # answered while this one waited for its turn
    for name in names:
        own = _contract_days(symbol, name)
        if own and own["t"][-1] == t and abs(own["o"][-1] / o - 1) < 1e-6:
            _contracts[symbol] = name
            _own_closes[symbol] = (t, o, time.time() + CONTRACT_KEEP[0], dict(zip(own["t"], own["c"])).get(before))
            return
    _own_closes[symbol] = (t, o, time.time() + CONTRACT_KEEP[1], None)


def own_close(symbol: str, meta: dict, d: dict) -> dict | None:
    """{"t": the newest bar, "c": what its contract closed at the session before}, when that is not the
    close the series has there. An extra: whatever goes wrong with it, the bars are on their way within CONTRACT_WAIT."""
    if len(d["t"]) < 2:
        return None
    t, o, before = d["t"][-1], d["o"][-1], d["t"][-2]
    def kept():  # what is known of this very bar (another contract's would open elsewhere)
        k = _own_closes.get(symbol)
        return k if k and k[0] == t and abs(k[1] / o - 1) < 1e-6 else None
    if not (kept() and time.time() < kept()[2]) and time.time() >= _lookups["until"]:
        names, last = contract_names(symbol, meta, t), _contracts.get(symbol)
        job = _contract_pool.submit(_find_own_close, symbol, [last, *(n for n in names if n != last)] if last else names, t, o, before)
        try:
            job.result(CONTRACT_WAIT)
        except Exception:
            pass  # refused, failed or slow: what was known before stands
    c = kept()[3] if kept() else None
    return {"t": t, "c": c} if c and abs(c / d["c"][-2] - 1) > 1e-4 else None


def blank_days(doc: dict, d: dict) -> list:
    """
    Days a coin or currency traded that its daily series leaves out just before the newest bar. For
    a while after midnight the provider lists the day that has just ended without a price, and puts
    that day's open, high and low on the new day's bar (seen from 2026-12-28 00:00 UTC on): the
    one-day change would be against the close of two days ago.
    """
    T, kind = d["t"], d["meta"]["type"]
    if len(T) < 2 or kind not in ("CRYPTOCURRENCY", "CURRENCY"):
        return []
    if kind == "CRYPTOCURRENCY":  # these trade every day
        gap = range(T[-2] + 86400, T[-1], 86400)
        return list(gap) if len(gap) <= 3 else []
    res, tz = doc["chart"]["result"][0], ZoneInfo(d["meta"]["tz"])
    rows = list(zip(res["timestamp"], res["indicators"]["quote"][0]["close"]))[-6:]
    days = {calendar.timegm(datetime.fromtimestamp(t, tz).date().timetuple()) for t, c in rows if c is None}
    return sorted(x for x in days if T[-2] < x < T[-1])


def fill_blank_days(d: dict, days: list, hourly: dict) -> None:
    """Those days, and the newest one, from the hourly bars, in place. All of them or nothing. Named in
    meta.rebuilt: the last hour's close is not to the cent the one the provider will give the day."""
    by: dict[int, list] = {}
    for i, t in enumerate(hourly["t"]):
        by.setdefault(t // 86400 * 86400, []).append(i)
    if not all(x in by for x in [*days, d["t"][-1]]):
        return
    if d["meta"]["type"] == "CRYPTOCURRENCY" and any(hourly["t"][by[x][-1]] < x + 23 * 3600 for x in days):
        return  # the day's last hour is not there: no close to give it
    d["meta"]["rebuilt"] = list(days)
    for x in [*days, d["t"][-1]]:
        ix, end = by[x], x == d["t"][-1]
        c = d["c"][-1] if end else hourly["c"][ix[-1]]
        bar = {"t": x, "o": hourly["o"][ix[0]], "h": max(c, *(hourly["h"][i] for i in ix)), "l": min(c, *(hourly["l"][i] for i in ix)), "c": c, "a": c, "v": d["v"][-1]}
        for k in ("t", "o", "h", "l", "c", "v", "a"):
            if k in d:
                if end:
                    d[k][-1] = bar[k]
                else:
                    d[k].insert(-1, bar[k])


# How far a pre-market or after-hours print must stand from the prints around it to be left out:
# at least this share of the price (more where there are few prints to judge by), and this many
# times what those prints differ among themselves.
BAD_PRINT, BAD_PRINT_THIN, BAD_PRINT_NOISE = 0.008, 0.02, 8.0
PRINTS_NEAR, PRINTS_SPAN = 5, 3600  # judged by up to five minutes on each side, an hour away at most


def _median(xs: list) -> float:
    a, n = sorted(xs), len(xs)
    return a[n // 2] if n % 2 else (a[n // 2 - 1] + a[n // 2]) / 2


def _borne_out(c: float, held: float, level: float, tol: float) -> bool:
    """Does a print at c agree with the one just before it that one stood away from the level: the same price,
    or nearer to each other than to the level, so off to the same side (a jump does not land on one price)?"""
    gap = abs(c / held - 1)
    return gap <= tol or (abs(held / level - 1) > tol and gap < abs(c / level - 1))


def drop_bad_prints(d: dict) -> dict:
    """
    One-minute bars with the pre-market and after-hours prints that were not the market's price left
    out. The feed passes on trades reported late or at an average: on 2026-12-18 at 17:03 SPY "closed"
    4.9% lower for one minute, between minutes that agree to 0.02%. Measured on 73,000 such minutes of
    55 stocks and funds, about one in 900 is like that; one would be the price on every chart and row
    until the next print, and could set off an alert.

    A minute is left out when its close is outside everything the minutes before it and the minutes
    after it say (a real jump agrees with those after it); an open, high or low like that is cut back
    to the rest of the bar. The newest minute has none after it: one far from those before waits for
    the next print, unless the print before it had already gone the same way (the page holds pushed
    prints to the same rule: stream.js, borneOut). An evening's last print that jumped alone is held
    until the next morning's prints say which it was. Regular hours are not touched.
    """
    T, O, H, L, C, V = (d[x] for x in "tohlcv")
    regular = _regular_fn(d["symbol"])
    out: dict[str, list] = {x: [] for x in "tohlcv"}
    for i, t in enumerate(T):
        o, h, l, c = O[i], H[i], L[i], C[i]
        if not regular(t):
            before = [C[j] for j in range(max(0, i - PRINTS_NEAR), i) if t - T[j] <= PRINTS_SPAN]
            after = [C[j] for j in range(i + 1, min(len(T), i + 1 + PRINTS_NEAR)) if T[j] - t <= PRINTS_SPAN]
            thin = len(before) + len(after) < PRINTS_NEAR
            if before and not after:
                after = C[i + 1:i + 1 + PRINTS_NEAR]  # an evening's last print: the next morning's
            if before or after:
                sides = [(_median(x), x) for x in (before, after) if x]
                noise = _median([abs(x / m - 1) for m, xs in sides for x in xs])
                tol = max(BAD_PRINT_THIN if thin else BAD_PRINT, BAD_PRINT_NOISE * noise)
                top, low = max(m for m, _ in sides) * (1 + tol), min(m for m, _ in sides) * (1 - tol)
                if not low <= c <= top and (after or not _borne_out(c, before[-1], _median(before), tol)):
                    continue
                if low <= c <= top:
                    o = o if low <= o <= top else c
                    h = max(o, c) if h > top else h
                    l = min(o, c) if l < low else l
        for x, v in zip("tohlcv", (t, o, max(h, o, c), min(l, o, c), c, V[i])):
            out[x].append(v)
    return {**d, **out}


def parse_chart(doc: dict, symbol: str, tf: str) -> dict:
    """Turn a provider chart document into Meridian bars. Pure; see tests/test_server.py."""
    interval_sec = {"1m": 60, "5m": 300, "15m": 900, "30m": 1800, "1h": 3600, "1d": 86400}[tf]
    chart = doc.get("chart") or {}
    if chart.get("error"):
        raise RuntimeError(chart["error"].get("description") or "provider error")
    res = (chart.get("result") or [None])[0]
    if not res or not res.get("timestamp"):
        raise RuntimeError("no data for symbol")
    meta = res.get("meta") or {}
    ind = res.get("indicators") or {}
    q = (ind.get("quote") or [{}])[0]
    ts = res["timestamp"]
    O, H, L, C, V = q.get("open"), q.get("high"), q.get("low"), q.get("close"), q.get("volume")
    if not (O and H and L and C):
        raise RuntimeError("no price columns for symbol")
    daily = tf == "1d"
    ADJ = ((ind.get("adjclose") or [{}])[0].get("adjclose")) if daily else None
    tzname = meta.get("exchangeTimezoneName") or "America/New_York"
    try:
        tz = ZoneInfo(tzname)
    except Exception:
        tz = ET
    has_volume = bool(V) and any(x for x in V if x)
    session_end = ((meta.get("currentTradingPeriod") or {}).get("regular") or {}).get("end")
    off_cache: dict[int, int] = {}
    # a stock, fund or coin cannot trade at zero: a zero open, high or low is the provider's blank
    # (early days of a coin, some old rows). For rates, indexes and futures an open, high or low
    # at or below zero is kept as it is. A bar whose CLOSE is zero or negative is left out for
    # every instrument (crude's negative settlement of 20 April 2020 is not in the history): a
    # close at or below zero breaks returns, log scales and every ratio built on it.
    priced = (meta.get("instrumentType") or "") in ("EQUITY", "ETF", "CRYPTOCURRENCY", "MUTUALFUND")
    t_out, o_out, h_out, l_out, c_out, v_out, a_out = [], [], [], [], [], [], []
    for i, t in enumerate(ts):
        o, h, l, c = O[i], H[i], L[i], C[i]
        if o is None or h is None or l is None or c is None or c <= 0:
            continue
        if priced and (o <= 0 or h <= 0 or l <= 0):
            o = o if o > 0 else c
            h = h if h > 0 else max(o, c)
            l = l if l > 0 else min(o, c)
        v = V[i] if V and V[i] is not None else 0
        adj = ADJ[i] if ADJ and i < len(ADJ) and ADJ[i] is not None and ADJ[i] > 0 else c
        if daily:
            # A futures trade date starts at 18:00 the evening before, and the provider stamps the
            # live session with the current time: Sunday 18:20 belongs to Monday's bar.
            lt = calendar.timegm(datetime.fromtimestamp(t, tz).timetuple())
            lt = trade_day(lt) if symbol.endswith("=F") else lt // 86400 * 86400
        else:
            hour = t // 3600  # (a clock change happens inside a UTC day, and coin futures trade through it)
            off = off_cache.get(hour)
            if off is None:
                off = int(datetime.fromtimestamp(t, tz).utcoffset().total_seconds())
                off_cache[hour] = off
            lt = t + off
        # The provider's last intraday row is often not a bar but a snapshot of the latest price:
        #   - stamped inside the bar that is still forming  -> fold it into that bar
        #   - stamped off the grid in a bar that has no row yet (first tick of a new session)
        #                                                   -> it starts that bar
        #   - the closing price restated at the session end (16:00, zero volume, flat)
        #                                                   -> fold it into the final bar
        # A repeat of the same bar (the live session restated) is folded too.
        fold = False
        if t_out:
            if lt <= t_out[-1]:
                if lt < t_out[-1]:
                    continue
                fold = True
            elif not daily and i == len(ts) - 1:
                grid = t_out[-1] + ((lt - t_out[-1]) // interval_sec) * interval_sec
                flat = has_volume and v == 0 and o == h == l == c
                if grid == t_out[-1]:
                    fold = True
                elif flat and lt - t_out[-1] <= interval_sec and (session_end is None or t >= session_end):
                    fold = True  # the close restated one slot after the final bar
                else:
                    lt = grid
        if fold:
            h_out[-1] = max(h_out[-1], _round(h))
            l_out[-1] = min(l_out[-1], _round(l))
            c_out[-1] = _round(c)
            v_out[-1] = max(v_out[-1], int(v)) if lt == t_out[-1] else v_out[-1] + int(v)
            a_out[-1] = _round(adj)
            continue
        t_out.append(lt)
        o_out.append(_round(o))
        h_out.append(_round(max(h, o, c)))
        l_out.append(_round(min(l, o, c)))
        c_out.append(_round(c))
        v_out.append(int(v))
        a_out.append(_round(adj))
    if not t_out:
        raise RuntimeError("no usable bars for symbol")
    out = {
        "symbol": symbol,
        "tf": tf,
        "t": t_out,
        "o": o_out,
        "h": h_out,
        "l": l_out,
        "c": c_out,
        "v": v_out,
        "meta": {
            "name": meta.get("longName") or meta.get("shortName") or symbol,
            "currency": meta.get("currency") or "",
            "exchange": meta.get("fullExchangeName") or meta.get("exchangeName") or "",
            "type": meta.get("instrumentType") or "",
            "tz": tzname,
            # when the provider last saw a trade (true UTC seconds): lets the app say how old the data is
            "asof": meta.get("regularMarketTime"),
            "last": _round(meta["regularMarketPrice"]) if meta.get("regularMarketPrice") else None,  # and its price (official_close)
            "vol": meta.get("regularMarketVolume"),  # what that day has traded so far (put_right)
        },
        "fetched": int(time.time()),
    }
    # Dividend-and-split adjusted close, daily only, and only when it differs from the close.
    if daily and ADJ and any(abs(a_out[i] - c_out[i]) > 1e-9 for i in range(len(c_out))):
        out["a"] = a_out
    return out


# ───────────────────────── Hyperliquid: live markets and the live fill ─────────────────────────
def _hl_candles(coin: str, interval: str, start_s: int, end_s: int) -> list:
    ask = {"type": "candleSnapshot", "req": {"coin": coin, "interval": interval, "startTime": int(start_s) * 1000, "endTime": int(end_s) * 1000}}
    try:
        return _http_json(HL_INFO, ask) or []
    except urllib.error.HTTPError as e:
        if e.code != 429:
            raise
        time.sleep(HL_RETRY)  # over its allowance, which refills all the time: ask once more
        return _http_json(HL_INFO, ask) or []


HL_RETRY = 1.5     # seconds before asking a throttled Hyperliquid again
HL_PAUSE = 5.0     # seconds a failed read speaks for everyone who wanted the same
HL_KEEP = 120.0    # seconds: minutes read this recently stand in when it does not answer


def parse_hl(candles: list, symbol: str, coin: str, tf: str, now: float | None = None) -> dict:
    """Hyperliquid candles -> Meridian bars. These markets never close, so times are plain UTC."""
    now = now or time.time()
    out = {k: [] for k in "tohlcv"}
    for c in candles:
        t = int(c["t"]) // 1000
        if out["t"] and t <= out["t"][-1]:
            continue
        o, h, l, cl = float(c["o"]), float(c["h"]), float(c["l"]), float(c["c"])
        out["t"].append(t); out["o"].append(_round(o)); out["h"].append(_round(max(h, o, cl))); out["l"].append(_round(min(l, o, cl))); out["c"].append(_round(cl)); out["v"].append(float(c.get("v") or 0))
    if not out["t"]:
        raise RuntimeError("no data for symbol")
    forming = now - out["t"][-1] < INTERVAL_SEC[tf]
    return {
        "symbol": symbol, "tf": tf, **out,
        "meta": {"name": f"{coin.split(':')[1]} perpetual (Hyperliquid, live 24/7)", "currency": "USD", "exchange": "Hyperliquid", "type": "PERP", "tz": "UTC",
                 "asof": int(now) if forming else out["t"][-1] + INTERVAL_SEC[tf]},
        "fetched": int(now),
    }


def _fetch_hl(symbol: str, tf: str) -> dict:
    coin, now = hl_coin(symbol), int(time.time())
    return parse_hl(_hl_candles(coin, tf, now - 5000 * INTERVAL_SEC[tf], now), symbol, coin, tf, now)


_proxy_cache: dict[str, tuple[float, int, list]] = {}
_hl_names: tuple[float, list] = (0.0, [])


_proxy_locks: dict[str, threading.Lock] = {}
_proxy_ends: dict[tuple, tuple[float, list]] = {}  # (coin, which stretch) -> (when, rows): see proxy_ends


def _hl_row(c: dict) -> tuple:
    return (int(c["t"]) // 1000, float(c["o"]), float(c["h"]), float(c["l"]), float(c["c"]))


def _proxy_lock(key: str) -> threading.Lock:
    with _locks_guard:
        return _proxy_locks.setdefault(key, threading.Lock())


_proxy_failed: dict[str, tuple[float, Exception]] = {}


def _hl_once(key: str, ask):
    """ask(), unless the same read failed moments ago: then that failure again, at once. Callers hold
    the lock of `key`, so without this each chart waiting for a market would repeat a failing read
    (a 1.5 s retry, or a 12 s timeout) in turn, with its own bars ready all along."""
    bad = _proxy_failed.get(key)
    if bad and time.time() - bad[0] < HL_PAUSE:
        raise bad[1].with_traceback(None)
    try:
        return ask()
    except Exception as e:
        if len(_proxy_failed) > 500:
            _proxy_failed.clear()
        _proxy_failed[key] = (time.time(), e)
        raise


def fund_minutes(m1: dict, start_s: int) -> list:
    """A fund's own 1-minute bars from start_s on as (utc, o, h, l, c), like a live market's candles."""
    wall, out = _wall_fn(m1["meta"].get("tz")), []
    for i in range(len(m1["t"]) - 1, -1, -1):
        w = m1["t"][i]
        u = 2 * w - wall(w)       # by the offset at about that time ...
        u += w - wall(u)          # ... and by the one at that very time
        if u < start_s:
            break
        out.append((u, m1["o"][i], m1["h"][i], m1["l"][i], m1["c"][i]))
    return out[::-1]


def proxy_minutes(coin: str, start_s: int) -> list:
    """1-minute candles of a live market from start_s to now as (utc, o, h, l, c).
    The history is kept and only its last few minutes are re-fetched (at most every 3 s). Requests
    for the same market wait for one another: QQQ, NQ and MNQ need one download, not three."""
    if coin.startswith("yh:"):  # a fund's own prints, kept and refreshed like any other series
        return fund_minutes(get_bars(coin[3:], "x1m"), start_s)
    _proxy_asked[coin] = time.time()
    with _proxy_lock(coin):
        try:
            return _hl_once(coin, lambda: _proxy_minutes(coin, start_s))
        except Exception:
            hit = _proxy_cache.get(coin)
            if hit and hit[1] <= start_s and time.time() - hit[0] < HL_KEEP:
                return hit[2]
            raise


def _stretch(coin: str, part, start: int, end: int, keep: float) -> list:
    """One stretch of a live market's minutes, fetched once and kept for `keep` seconds."""
    key = f"{coin}|{part}"
    with _proxy_lock(key):
        got = _proxy_ends.get((coin, part))
        if not got or time.time() - got[0] >= keep:
            try:
                got = (time.time(), [_hl_row(c) for c in _hl_once(key, lambda: _hl_candles(coin, "1m", start, end))])
            except Exception:
                if got and time.time() - got[0] < HL_KEEP:
                    return got[1]
                raise
            if len(_proxy_ends) > 500:
                _proxy_ends.clear()
            _proxy_ends[(coin, part)] = got
        return got[1]


def proxy_tail(coin: str) -> list:
    now = int(time.time())
    return _stretch(coin, "tail", now - 1800, now + 60, 3)


def proxy_ends(coin: str, last_utc: int) -> list:
    """The two stretches of a live market that a daily chart or a watchlist row needs: around the
    last real print (`last_utc`), for the scale, and the newest minutes, for the price. The live
    price is the same as from the whole path between them (tests/test_server.py), but a weekend's
    path is thousands of candles, and Hyperliquid charts for them: 1,200 units a minute, 20 a
    request plus 1 per 60 candles. Uses the whole path when it is already held or short."""
    now, hit = time.time(), _proxy_cache.get(coin)
    if now - last_utc < 90 * 60 or (hit and hit[1] <= last_utc - 600 and hit[2] and now - hit[2][-1][0] < 90 * 60):
        return proxy_minutes(coin, last_utc - 600)
    _proxy_asked[coin] = now
    anchor = _stretch(coin, last_utc, last_utc - 600, last_utc + 60, 6 * 3600)
    tail = proxy_tail(coin)
    if not tail:  # nothing traded lately: the newest candle is further back
        return proxy_minutes(coin, last_utc - 600)
    return [r for r in anchor if r[0] < tail[0][0]] + tail


def _proxy_minutes(coin: str, start_s: int) -> list:
    hit, now = _proxy_cache.get(coin), time.time()
    if hit and now - hit[0] < 3 and hit[1] <= start_s:
        return hit[2]
    row = _hl_row
    if hit and hit[1] <= start_s and hit[2] and now - hit[2][-1][0] < 4000 * 60:
        fresh = [row(c) for c in _hl_candles(coin, "1m", hit[2][-1][0] - 180, int(now) + 60)]
        cut = fresh[0][0] if fresh else None
        rows = ([r for r in hit[2] if r[0] < cut] + fresh) if fresh else hit[2]
        first = hit[1]
    else:
        rows, cur, first = [], int(start_s), int(start_s)
        for _ in range(4):  # 5000 candles a request
            page = [row(c) for c in _hl_candles(coin, "1m", cur, int(now) + 60)]
            page = [r for r in page if not rows or r[0] > rows[-1][0]]
            rows += page
            if len(page) < 4900 or now - rows[-1][0] < 180:
                break
            cur = rows[-1][0]
    _proxy_cache[coin] = (now, first, rows)
    return rows


def _wall_fn(tzname: str | None):
    try:
        tz = ZoneInfo(tzname or "America/New_York")
    except Exception:
        tz = ET
    cache: dict[int, int] = {}

    def wall(utc: float) -> int:
        hour = int(utc) // 3600  # by the hour, not the day: a clock change happens inside a UTC day
        off = cache.get(hour)
        if off is None:
            off = int(datetime.fromtimestamp(utc, tz).utcoffset().total_seconds())
            cache[hour] = off
        return int(utc) + off

    return wall


def live_anchor(data: dict, tf: str) -> tuple[int, int] | None:
    """(index of the last bar the exchange really traded, wall-clock time its close refers to)."""
    T, V = data["t"], data["v"]
    k = len(T) - 1
    while k >= 0 and not V[k] and (k == 0 or data["o"][k] == data["c"][k] == data["c"][k - 1]):
        k -= 1  # zero-volume rows after the last trade are the old price restated, not trades (a session's first row traded, volume 0 or not)
    if k < 0:
        return None
    asof = data["meta"].get("asof")
    asof_w = _wall_fn(data["meta"].get("tz"))(asof) if asof else None
    if tf == "1d":
        session_close = T[k] + (18 if coin_future(data["symbol"]) else 17) * 3600  # the trade date settles at 17:00
        live = asof_w is not None and trade_day_start(T[k]) <= asof_w < session_close
        return k, (asof_w if live else session_close)
    end = T[k] + INTERVAL_SEC[tf]
    return k, (min(end, asof_w) if asof_w is not None and asof_w >= T[k] else end)


def anchor_from_1m(m1: dict) -> tuple[int, float] | None:
    """(wall-clock time, price) at the close of the last complete 1-minute bar the exchange traded.
    Every timeframe is scaled from this one print, so all of them show the same live price."""
    T, C, V = m1["t"], m1["c"], m1["v"]
    k = len(T) - 1
    while k >= 0 and not V[k]:
        k -= 1
    if k < 0:
        return None
    asof = m1["meta"].get("asof")
    asof_w = _wall_fn(m1["meta"].get("tz"))(asof) if asof else None
    if asof_w is not None and asof_w < T[k] + 60 and k > 0:
        k -= 1  # the newest bar is still forming; its close is not final
    return T[k] + 60, C[k]


def session_end(symbol: str, t: int, tf: str) -> int:
    """Wall-clock time the regular session's last bar (starting at t) ends: the calendar's close,
    not t plus the interval. The provider's hourly stock bars sit on the 09:30 grid, so the last
    one starts at 15:30 and holds half an hour. A bar starting at or after the close keeps its width."""
    if tf == "1d":
        return t + day_close_sec(t, symbol)
    end, close = t + INTERVAL_SEC[tf], (t // 86400) * 86400 + day_close_sec(t, symbol)
    return min(end, close) if t < close else end


def fresh_anchor(anchor, data: dict, k: int, own: int, tf: str):
    """The shared 1-minute anchor, or None when that copy is behind the chart's own bars (the last
    good copy after a failed read, or one read earlier): every projected minute between an old
    anchor and the chart's newest print would put the proxy's range into bars the exchange already
    reported. A current copy's last complete minute ends under a minute before that print."""
    if not anchor:
        return None
    start = trade_day_start(data["t"][k]) if tf == "1d" else data["t"][k]  # where bar k begins
    floor = max(start, own - ANCHOR_SLACK) if data["meta"].get("asof") else start
    return anchor if anchor[0] >= floor else None


def _regular_fn(symbol: str):
    """wall-clock time -> is that minute inside the instrument's regular session (the close excluded)?"""
    w, days = world_session(symbol), {}

    def regular(wt: int) -> bool:
        n = int(wt) // 86400
        if n not in days:
            d = date.fromordinal(719163 + n)
            days[n] = None if d.weekday() >= 5 or (not w and us_holiday(d)) else (w[1], w[2]) if w else (9 * 60 + 30, us_close_min(d))
        span = days[n]
        return span is not None and span[0] <= (int(wt) % 86400) // 60 < span[1]

    return regular


def _merge_minutes(data: dict, k: int, mins: list, tf: str, origin: int | None = None):
    """Fold 1-minute samples (wall, o, h, l, c, v, is_estimate) into `data` after bar k, on data's
    own bar grid; with `origin`, samples from that time on sit on a grid starting there (the bars
    after a close that falls inside bar k's interval), except the minutes of a later regular
    session, which are on data's grid again (an old copy of the series under current minutes:
    sessions close at the same minute of the hour, so one origin serves every stretch). Returns (columns, partial, bars_added, runs)
    where runs lists the [first, last] start times of consecutive added bars made only of estimates."""
    interval, daily = INTERVAL_SEC[tf], tf == "1d"
    regular = _regular_fn(data["symbol"]) if origin is not None and not daily else None
    T, O, H, L, C, V = (list(data[x][: k + 1]) for x in "tohlcv")
    flags: list[bool] = []
    partial = False
    for (wt, o, h, l, c, v, est) in mins:
        o, h, l, c = (_round(x) for x in (o, h, l, c))
        g = origin if origin is not None and wt >= origin and not (regular and regular(wt)) else T[k]
        b = trade_day(wt) if daily else g + ((wt - g) // interval) * interval
        if b <= T[-1]:
            H[-1], L[-1], C[-1] = max(H[-1], h, c), min(L[-1], l, c), c
            V[-1] += v
            if len(T) - 1 == k:
                partial = True
            else:
                flags[-1] = flags[-1] and est
        else:
            T.append(b); O.append(o); H.append(max(h, o, c)); L.append(min(l, o, c)); C.append(c); V.append(v); flags.append(est)
    runs: list[list[int]] = []
    prev = -2
    for j, f in enumerate(flags):
        if not f:
            continue
        t = T[k + 1 + j]
        if runs and prev == j - 1:
            runs[-1][1] = t
        else:
            runs.append([t, t])
        prev = j
    return (T, O, H, L, C, V), partial, len(flags), runs


def splice_live(data: dict, minutes: list, symbol: str, tf: str, coin: str, now: float, anchor: tuple[int, float] | None = None) -> dict:
    """
    Fill the stretch the delayed exchange feed has not published yet with bars projected from a
    live market. `minutes` are that market's 1-minute candles (utc, o, h, l, c), oldest first.

    The projection is  exchange_price(anchor) x proxy(now) / proxy(anchor): the proxy supplies only
    the move since the last real print, so a standing price gap between the two cancels out.
    Pure function; returns `data` untouched when there is nothing to add.
    """
    found = live_anchor(data, tf)
    if not found or not minutes:
        return data
    k, own = found
    anchor = fresh_anchor(anchor, data, k, own, tf)
    anchor, price = anchor if anchor else (own, data["c"][k])
    wall = _wall_fn(data["meta"].get("tz"))
    pm = [(wall(u), o, h, l, c, u) for (u, o, h, l, c) in minutes]
    i = -1
    for j, m in enumerate(pm):
        if m[0] <= anchor - 1:
            i = j
        else:
            break
    if i < 0 or anchor - 1 - pm[i][0] > 180 or not pm[i][4]:
        return data  # the proxy has no candle at the anchor: nothing to scale from
    ratio = price / pm[i][4]
    start = trade_day_start(data["t"][k]) if tf == "1d" else data["t"][k]  # nothing from before bar k may fold into it
    mins = [(wt, ratio * o, ratio * h, ratio * l, ratio * c, 0, True) for (wt, o, h, l, c, u) in pm[i + 1:]
            if wt >= start and session_open(symbol, datetime.fromtimestamp(u, ET), lag=0)]
    (T, O, H, L, C, V), partial, added, runs = _merge_minutes(data, k, mins, tf)
    if not partial and not added:
        return data
    out = dict(data)
    out.update({"t": T, "o": O, "h": H, "l": L, "c": C, "v": V})
    out.pop("a", None)
    out["live"] = {
        "kind": "fill", "src": coin, "from": T[k] if partial else T[k + 1], "partial": partial, "bars": added, "est": runs,
        "anchor": anchor, "anchorAge": int(wall(now) - anchor), "ratio": round(ratio, 6), "asof": int(now), "price": C[-1], "isEst": True,
    }
    return out


def bridge(mins: list, first: int, start: int, end: int, q: float) -> None:
    """mins[first:], estimated between two real prints (`start` to `end`) at the scale of the earlier one.
    By the later one that scale has changed by a factor `q`: bring them there in a straight line, in place."""
    f = lambda t: 1 + (q - 1) * min(1.0, (t - start) / (end - start))
    for i in range(first, len(mins)):
        t, o, h, l, c, v, est = mins[i]
        o, c, mid = o * f(t), c * f(t + 60), f(t + 30)
        mins[i] = (t, o, max(h * mid, o, c), min(l * mid, o, c), c, v, est)


def stock_minutes(rth_end: int, rth_close: float, ext: list, proxy: list, now_wall: int, min_gap: int = 120):
    """
    The 1-minute path of a stock after its regular close, up to now.

    Where the exchange printed outside regular hours (`ext`: (wall, o, h, l, c, v)) that print is
    used as it is. Where it did not - overnight, weekends, a thin pre-market - the minute is
    projected from the live proxy (`proxy`: (wall, o, h, l, c)), scaled to the most recent real
    print before it, so each real print re-anchors the estimate; and the minutes that lead up to
    that print are brought to it (bridge), or it would look like a move of the price. A minute is
    only estimated once `min_gap` seconds have passed without a print.
    Returns (minutes as (wall, o, h, l, c, v, is_estimate), end time of the last real print).
    """
    real = {r[0]: r for r in ext if r[0] >= rth_end}
    pmap = {r[0]: r for r in proxy}
    out, last_t, last_p, ratio, run = [], rth_end, rth_close, None, 0  # run: where the estimates since the last print begin
    m, end = rth_end, (int(now_wall) // 60) * 60
    while m <= end:
        r = real.get(m)
        if r:
            if len(out) > run:
                a = pmap[m][1] if m in pmap else next((pmap[m - b][4] for b in (60, 120, 180) if m - b in pmap), 0)
                if a and r[1]:
                    bridge(out, run, last_t, m, r[1] / (ratio * a))
            out.append((m, r[1], r[2], r[3], r[4], r[5], False))
            last_t, last_p, ratio, run = m + 60, r[4], None, len(out)
        elif pmap and m - last_t >= min_gap - 60 and m in pmap:
            if ratio is None:
                ratio = False
                for back in (60, 120, 180):  # the proxy's close at the last real print
                    a = pmap.get(last_t - back)
                    if a and a[4]:
                        ratio = last_p / a[4]
                        break
            if ratio:
                p = pmap[m]
                out.append((m, ratio * p[1], ratio * p[2], ratio * p[3], ratio * p[4], 0, True))
        m += 60
    return out, last_t


def official_close(data: dict) -> float:
    """The close of a stock's newest session, for a series that ends with it. The last intraday bar misses the
    official one, which the provider states beside the bars, by 1.5 bp in the median and by up to 0.7% on
    the short day of 2026-12-24, each timeframe by another amount. (Far apart: a split, or another unit.)"""
    c, last = data["c"][-1], data["meta"].get("last")
    return last if data["tf"] != "1d" and last and abs(last / c - 1) < 0.05 else c


def splice_ext(data: dict, ext: dict, proxy: list, tf: str, coin: str | None, now: float) -> dict:
    """
    A stock outside regular hours: continue the chart past the close with real extended-hours
    prints and, where there are none, estimates from the live proxy. Daily bars are left alone
    (a daily bar is the regular session); they only gain the indicated price in `live`.
    Pure; `ext` is the stock's 1-minute series including pre- and post-market, `proxy` the live
    market's candles as (utc, o, h, l, c), possibly empty.
    """
    T = data["t"]
    if not T:
        return data
    k, daily = len(T) - 1, tf == "1d"
    wall = _wall_fn(data["meta"].get("tz"))
    rth_end = session_end(data["symbol"], T[k], tf)
    rows = [r for r in zip(ext["t"], ext["o"], ext["h"], ext["l"], ext["c"], ext["v"]) if r[0] >= rth_end]
    pw = [(wall(u), o, h, l, c) for (u, o, h, l, c) in proxy]
    close = official_close(data)
    mins, printed = stock_minutes(rth_end, close, rows, pw, wall(now))
    if not mins:
        return data
    last_real = min(printed, wall(now))  # a print in the minute still forming ends "now"
    live = {"kind": "ext", "src": coin if any(m[6] for m in mins) else None, "anchor": last_real, "anchorAge": int(wall(now) - last_real),
            "asof": int(now), "price": _round(mins[-1][4]), "base": close, "isEst": bool(mins[-1][6]), "partial": False,
            "read": int(ext.get("fetched") or now)}  # when the prints were read: the page re-applies a pushed print newer than that
    # the scale of the newest estimate, or the one the newest print sets (as in stock_minutes), so the page can go
    # on from it with each live trade
    p = next((r for r in reversed(pw) if (r[0] == mins[-1][0] if mins[-1][6] else printed - 180 <= r[0] < printed)), None)
    if p and p[4]:
        live["src"], live["ratio"] = coin, round(mins[-1][4] / p[4], 6)
    out = dict(data)
    if daily:
        out["live"] = {**live, "from": None, "bars": 0, "est": []}
        return out
    (T2, O, H, L, C, V), _partial, added, runs = _merge_minutes(data, k, mins, tf, rth_end)
    out.update({"t": T2, "o": O, "h": H, "l": L, "c": C, "v": V})
    out.pop("a", None)
    out["live"] = {**live, "from": T2[k + 1], "bars": added, "est": runs}
    return out


def add_live(data: dict) -> dict:
    """_add_live, counted: what kind of estimate went onto the response, and how old the newest
    real exchange print was. Never raises: on any failure the exchange bars are returned as they are."""
    out = _add_live(data)
    if out is None:
        M_FILL.inc(outcome="error")
        return data
    lv = out.get("live") if out is not data else None
    if not lv:
        M_FILL.inc(outcome="none")
        return out
    M_FILL.inc(outcome=lv.get("kind") or "fill")
    if lv.get("anchorAge") is not None and (data["symbol"] in LIVE_PROXY or data["symbol"] in STOCK_PROXY):
        _anchor_seen[data["symbol"]] = (time.time(), float(lv["anchorAge"]))
    return out


def _add_live(data: dict) -> dict:
    """Bring a series as close to now as the free sources allow. Never raises; None on failure.
    Futures with a proxy: the ten delayed minutes are projected. Stocks outside regular hours: real
    extended-hours prints, with gaps projected where the stock has a proxy."""
    symbol, tf = data["symbol"], data["tf"]
    try:
        now = time.time()
        wall = _wall_fn(data["meta"].get("tz"))
        def to_utc(w):  # by the offset then, not now: the clocks may have changed over the weekend
            u = int(w - (wall(now) - now))
            return u + int(w - wall(u))
        coin = LIVE_PROXY.get(symbol)
        if coin:
            if not session_open(symbol):  # with the lag: the delayed feed is still ~10 min short of a close just passed
                return data               # (splice_live keeps closed minutes out; shut markets do not ask the proxy)
            found = live_anchor(data, tf)
            if not found:
                return data
            anchor = None
            try:
                anchor = anchor_from_1m(data if tf == "1m" else get_bars(symbol, "1m"))
            except Exception:
                pass  # fall back to this timeframe's own last print
            anchor = fresh_anchor(anchor, data, found[0], found[1], tf)  # an old copy would also ask for hours of proxy
            start = to_utc(anchor[0] if anchor else found[1]) - 300
            if now - start > MAX_PROXY_MINUTES * 60:
                return data
            minutes = proxy_minutes(coin, start)
            if coin.startswith("yh:") and session_open(symbol, lag=0) and not (minutes and now - minutes[-1][0] < 6 * 3600):
                return data  # it trades again and its fund does not yet (Sunday evening): Friday's last print says nothing about now
            out = splice_live(data, minutes, symbol, tf, coin, now, anchor)
            if out is not data and coin.startswith("yh:"):  # as new as the fund's prints: the page moves it on from there
                out["live"]["asof"] = min(out["live"]["asof"], int(get_bars(coin[3:], "x1m").get("fetched") or now))
            return out
        # (abroad nothing prints outside the session but its own closing auction)
        if data["meta"].get("type") in STOCK_TYPES and data["meta"].get("tz") == "America/New_York" and tf in ("1m", "5m", "15m", "30m", "1h", "1d") and data["t"] and (not session_open(symbol, lag=0)
                or (symbol not in STOCK_PROXY and wall(data["meta"].get("asof") or now) // 86400 < wall(now) // 86400)):  # (open, but it has not traded yet: the pre-market's last print stands)
            ext, end = get_bars(symbol, "x1m"), session_end(symbol, data["t"][-1], tf)
            def apart():  # the session's last minute in both, a split apart: one copy is from before it was worked into the history (a crash moves neither)
                last = [c for t, c in zip(ext["t"], ext["c"]) if end - 3600 <= t < end][-1:]
                return bool(last) and not 1 / 1.34 < last[0] / official_close(data) < 1.34
            if apart():
                if now - data.get("fetched", 0) > 60:
                    _mem[(symbol, tf)] = (0.0, data)  # held for half an hour outside the session: due now
                    data = get_bars(symbol, tf)
                if apart():
                    return data
            coin, proxy = STOCK_PROXY.get(symbol), []
            if coin:
                end = session_end(symbol, data["t"][-1], tf)
                start = to_utc(end) - 300
                if now - start <= MAX_PROXY_MINUTES * 60:
                    try:
                        # a daily bar only needs the newest price, scaled at the last real print
                        proxy = proxy_ends(coin, to_utc(max([end] + [t + 60 for t in ext["t"][-1:]]))) if tf == "1d" else proxy_minutes(coin, start)
                    except Exception as e:
                        sys.stderr.write(f"proxy unavailable for {symbol}: {e}\n")
            return splice_ext(data, ext, proxy, tf, coin, now)
    except Exception as e:  # the exchange bars are still good; show them
        sys.stderr.write(f"live fill failed for {symbol}: {e}\n")
        return None  # add_live counts it and returns the exchange bars
    return data


def hl_markets() -> list:
    """Names of Hyperliquid's listed markets (e.g. 'XYZ100'), cached for an hour, for search."""
    global _hl_names
    if time.time() - _hl_names[0] > 3600:
        try:
            meta = _http_json(HL_INFO, {"type": "meta", "dex": "xyz"})
            _hl_names = (time.time(), [u["name"].split(":")[1] for u in meta.get("universe", []) if not u.get("isDelisted")])
        except Exception:
            _hl_names = (time.time() - 3300, _hl_names[1])  # try again in five minutes
    return _hl_names[1]


def prune_cache(root: str = None, max_bytes: int = CACHE_MAX_BYTES, max_age: float = CACHE_MAX_AGE, now: float | None = None) -> tuple[int, int]:
    """Drop cached series nobody has fetched for `max_age` seconds, then the oldest until the cache
    fits in `max_bytes`. Returns (files removed, bytes freed)."""
    root = root or CACHE
    now = time.time() if now is None else now
    files = []
    for dp, _, fns in os.walk(root):
        for fn in fns:
            p = os.path.join(dp, fn)
            try:
                st = os.stat(p)
            except OSError:
                continue
            files.append((st.st_mtime, st.st_size, p))
    files.sort()
    total = sum(sz for _, sz, _ in files)
    removed = freed = 0
    for mt, sz, p in files:
        if now - mt <= max_age and total <= max_bytes:
            break  # sorted oldest first: everything after this is newer
        try:
            os.remove(p)
        except OSError:
            continue
        total -= sz
        removed += 1
        freed += sz
    return removed, freed


def _prune_forever():
    while True:
        try:
            n, b = prune_cache()
            M_PRUNED.inc(n)
            M_PRUNED_B.inc(b)
            if n:
                print(f"cache: removed {n} old files, {b / 1e6:.0f} MB", flush=True)
        except Exception as e:  # never take the server down over housekeeping
            print("cache prune failed:", e, flush=True)
        time.sleep(3600)


@M.collector
def _collect():
    now = time.time()
    M_CACHE_N.set(len(_mem))
    n = b = 0
    for dp, _, fns in os.walk(CACHE):
        for fn in fns:
            try:
                b += os.path.getsize(os.path.join(dp, fn))
                n += 1
            except OSError:
                pass
    M_DISK_B.set(b)
    M_DISK_N.set(n)
    M_PROXY.clear()
    held = {c: rows for (c, part), (_, rows) in list(_proxy_ends.items()) if part == "tail"}
    for coin, (_, _, rows) in list(_proxy_cache.items()):  # whichever copy is newer
        if rows and (not held.get(coin) or rows[-1][0] >= held[coin][-1][0]):
            held[coin] = rows
    for coin, rows in held.items():
        # only proxies ASKED FOR in the last ten minutes: an entry nobody uses any more (a stock's
        # proxy once its regular session opens) would otherwise age for ever and trip the alert.
        # Asked, not fetched: if Hyperliquid stops answering, the gauge must keep growing.
        if rows and now - _proxy_asked.get(coin, 0) <= 600:
            M_PROXY.set(max(0.0, now - rows[-1][0]), coin=coin)
    M_ANCHOR.clear()
    for sym, (seen, age) in list(_anchor_seen.items()):
        if now - seen <= 600:
            M_ANCHOR.set(age, symbol=sym)
    try:
        import resource
        ru = resource.getrusage(resource.RUSAGE_SELF)
        M_CPU.set(ru.ru_utime + ru.ru_stime)
        M_RSS.set(ru.ru_maxrss if sys.platform == "darwin" else ru.ru_maxrss * 1024)  # bytes on macOS, KiB on Linux
    except Exception:
        pass
    M_THREADS.set(threading.active_count())


def _disk_path(symbol: str, tf: str) -> str:
    # one file per symbol: an unsafe character is percent-encoded, never folded onto another symbol's name
    safe = urllib.parse.quote(symbol, safe="=^")
    return os.path.join(CACHE, tf, safe + ".json")


STALE_RETRY = 20.0  # seconds before the provider is asked again after a failed read


def _keep(hit: tuple, ttl: float, symbol: str, tf: str, now: float | None = None) -> float:
    """Seconds a held series answers for: the ttl, but a last good copy served after a failed read
    only until the retry. Kept apart from the ttl, which jumps from 12 s to 1800 s when a session ends:
    a copy read before a session opened or shut says nothing about what came of it, and in the first
    minutes of one the daily bars come without today's, so these are asked for again soon."""
    if hit[1].get("stale"):
        return STALE_RETRY
    if tf == "x1m" or _is_crypto(symbol) or hl_coin(symbol):
        return ttl
    now = time.time() if now is None else now
    was, at = datetime.fromtimestamp(hit[0], ET), datetime.fromtimestamp(now, ET)
    if any(session_open(symbol, was, lag) != session_open(symbol, at, lag) for lag in (0, LAG_MIN)):
        return 0.0
    if tf == "1d" and session_open(symbol, at, 0) and not session_open(symbol, at - timedelta(minutes=LAG_MIN + 5), 0):
        t = hit[1].get("t")
        if t and not symbol.endswith("=F") and t[-1] // 86400 < _wall_fn(hit[1]["meta"].get("tz"))(now) // 86400:
            return min(ttl, 5.0)
    return ttl


def put_right(data: dict, beside) -> dict:
    """An intraday series, just read, with the provider's faults in it put right in place (official.py): a stock's or
    fund's against its official days, a US index's on short days. `beside(tf)`: another series of the same symbol, or None."""
    symbol, meta, stock = data["symbol"], data["meta"], data["meta"].get("type") in STOCK_TYPES
    if data["tf"] not in official.SEC or not data["t"] or not (stock or symbol.startswith("^")):
        return data
    close = lambda t: day_close_sec(t, symbol)
    if meta.get("tz") == "America/New_York":
        official.end_short_days(data, close)
    if stock:
        wall, beside = _wall_fn(meta.get("tz")), lru_cache(None)(beside)
        daily = beside("1d")
        days = official.official(daily, wall(daily["fetched"]), close, data["t"][0] // 86400) if daily and daily.get("t") else {}
        official.hold(data, days, wall(meta["asof"]) // 86400 if meta.get("asof") else None, close, wall(data["fetched"]), beside)
    return data


def _beside(symbol: str, thrifty: bool):
    """Reads another series of a stock for put_right: the copy held here while it is a minute old at most, or else a new
    one. `thrifty`: whatever is held, however old, and no request. Narrower bars and daily ones never ask for wider
    ones, so no two of these can wait for each other."""
    def read(tf):
        hit = _mem.get((symbol, tf))
        if hit and (thrifty or time.time() - hit[0] < 60):
            return hit[1]
        try:
            return None if thrifty else get_bars(symbol, tf)
        except Exception:
            return None
    return read


def get_bars(symbol: str, tf: str, thrifty: bool = False) -> dict:
    """`thrifty`: for one of many (a scan): no second request to put the first one's bars right."""
    if tf not in TF:
        raise RuntimeError(f"unknown timeframe {tf}")
    symbol = symbol.strip().upper()
    if not symbol or len(symbol) > 24:
        raise RuntimeError("bad symbol")
    fetch = _fetch_hl if hl_coin(symbol) else _fetch_yahoo
    key = (symbol, tf)
    ttl = _ttl(symbol, tf)
    now = time.time()
    hit = _mem.get(key)
    if hit and now - hit[0] < _keep(hit, ttl, symbol, tf):
        M_CACHE.inc(result="memory")
        return hit[1]
    with _locks_guard:
        lock = _locks.setdefault(key, threading.Lock())
    with lock:
        hit = _mem.get(key)
        if hit and time.time() - hit[0] < _keep(hit, ttl, symbol, tf):
            M_CACHE.inc(result="memory")  # another thread fetched it while this one waited
            return hit[1]
        path = _disk_path(symbol, tf)
        disk = None
        if not hit and os.path.exists(path):
            try:
                with open(path) as f:
                    disk = json.load(f)
                if disk.get("symbol") != symbol:
                    disk = None  # another symbol's file (names collided before they were encoded): not a copy of this one
                elif (age := time.time() - disk.get("fetched", 0)) < ttl and age < _keep((disk["fetched"], disk), ttl, symbol, tf):
                    _mem[key] = (disk["fetched"], disk)
                    M_CACHE.inc(result="disk")
                    return disk
            except Exception:
                disk = None
        try:
            data = fetch(symbol, tf)
            try:
                put_right(data, _beside(symbol, thrifty))
            except Exception as e:
                print(f"{symbol} {tf}: bars left as the provider gave them: {e!r}", file=sys.stderr)
        except Exception as e:  # serve the last good copy rather than nothing
            old = hit[1] if hit else disk
            if old:
                stale = dict(old)
                stale["stale"] = True
                _mem[key] = (time.time(), stale)  # asked again after STALE_RETRY (_keep)
                M_CACHE.inc(result="stale")
                return stale
            M_CACHE.inc(result="error")
            raise RuntimeError(str(e) or e.__class__.__name__)
        _mem[key] = (time.time(), data)
        M_CACHE.inc(result="fetched")
        try:
            os.makedirs(os.path.dirname(path), exist_ok=True)
            tmp = path + ".tmp"
            with open(tmp, "w") as f:
                json.dump(data, f, separators=(",", ":"))
            os.replace(tmp, path)
        except Exception:
            pass
        return data


def warm(symbol: str, tf: str) -> None:
    """Start fetching what add_live will need besides the symbol's own bars, so that a chart waits
    for the slowest of its requests and not for their sum. add_live asks for the same things
    and finds them done or under way (get_bars and proxy_minutes each fetch a thing once)."""
    symbol = symbol.strip().upper()
    now, stock, future = time.time(), STOCK_PROXY.get(symbol), LIVE_PROXY.get(symbol)

    def quietly(fn, *a):
        try:
            fn(*a)
        except Exception:
            pass  # add_live asks again and reports it
    if tf in official.SEC and symbol and not (symbol[0] == "^" or "=" in symbol or _is_crypto(symbol) or hl_coin(symbol)):
        _side.submit(quietly, get_bars, symbol, "1d")  # a stock's official days (put_right)
    if tf not in TF or tf == "x1m" or not (stock or future):
        return
    shut = not session_open(symbol, lag=0)
    if stock and shut:
        _side.submit(quietly, get_bars, symbol, "x1m")
        if tf != "1d":
            _side.submit(quietly, proxy_minutes, stock, int(us_last_close(now)) - 2 * 3600)  # before the last bar of any timeframe
        elif not extended_hours() and stock not in _proxy_cache:  # overnight and weekends, when proxy_ends reads the ends
            _side.submit(quietly, proxy_tail, stock)
    elif future and session_open(symbol):  # as _add_live: until the delayed feed has caught up with a close
        if tf != "1m":
            _side.submit(quietly, get_bars, symbol, "1m")
        _side.submit(quietly, proxy_minutes, future, int(now) - 3600)


def _trim(data: dict, limit: int, live: bool = True) -> dict:
    # every response is a copy: live fill applied (unless the caller wants exchange bars only),
    # stamped with whether the market is open right now
    out = dict(add_live(data) if live else data)
    data = out
    out["meta"] = {**data.get("meta", {}), "open": session_open(data["symbol"]), **market_day(data["symbol"])}
    if limit <= 0 or len(data["t"]) <= limit:
        return out
    out = dict(out)
    for k in ("t", "o", "h", "l", "c", "v", "a"):
        if k in data:
            out[k] = data[k][-limit:]
    return out


def search(q: str) -> list[dict]:
    url = (
        "https://query2.finance.yahoo.com/v1/finance/search?quotesCount=10&newsCount=0&q="
        + urllib.parse.quote(q)
    )
    out = []
    ql = q.strip().upper().replace("XYZ:", "")
    live = [n for n in hl_markets() if ql and (n.startswith(ql) or (len(ql) >= 3 and ql in n))][:4]
    live.sort(key=lambda n: (n != ql, len(n)))
    hl_rows = [{"symbol": "XYZ:" + n, "name": f"{n} perpetual · live 24/7", "type": "Perp", "exch": "Hyperliquid"} for n in live]
    try:
        doc = _http_json(url)
    except Exception:
        if hl_rows:
            return hl_rows
        raise
    for it in doc.get("quotes", []):
        if not it.get("symbol"):
            continue
        out.append(
            {
                "symbol": it["symbol"],
                "name": it.get("shortname") or it.get("longname") or "",
                "type": it.get("typeDisp") or it.get("quoteType") or "",
                "exch": it.get("exchDisp") or it.get("exchange") or "",
            }
        )
    # an exact name match on a live market goes first; partial matches follow the listed symbols
    exact = [r for r in hl_rows if r["symbol"] == "XYZ:" + ql]
    return exact + out[:8] + [r for r in hl_rows if r not in exact]


class Server(ThreadingHTTPServer):
    daemon_threads = True

    def handle_error(self, request, client_address):
        if not isinstance(sys.exc_info()[1], ConnectionError):  # a page closed or reloaded before its answer was out: no fault
            super().handle_error(request, client_address)


class Handler(SimpleHTTPRequestHandler):
    protocol_version = "HTTP/1.1"

    def __init__(self, *a, **kw):
        super().__init__(*a, directory=WEB, **kw)

    def log_message(self, fmt, *args):
        if "/api/" in str(args[0] if args else ""):  # args[0] is an HTTPStatus on error replies
            sys.stderr.write("%s %s\n" % (self.log_date_time_string(), fmt % args))

    def end_headers(self):
        self.send_header("Cache-Control", "no-store")
        super().end_headers()

    def send_response(self, code, message=None):
        self._code = code
        super().send_response(code, message)

    ROUTES = {"/api/bars": "bars", "/api/batch": "batch", "/api/search": "search", "/api/health": "health", "/api/portfolios": "portfolios", "/metrics": "metrics"}

    def _json(self, obj, code=200):
        body = json.dumps(obj, separators=(",", ":")).encode("utf-8")
        self.send_response(code)
        self.send_header("Content-Type", "application/json; charset=utf-8")
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    def do_GET(self):
        t0, self._code = time.time(), 0
        path = urllib.parse.urlparse(self.path).path
        route = self.ROUTES.get(path) or ("unknown_api" if path.startswith("/api/") else "static")
        try:
            return self._get()
        finally:
            M_HTTP.inc(route=route, code=int(self._code or 0))  # int: an HTTPStatus prints as "HTTPStatus.OK" before Python 3.11
            M_HTTP_T.observe(time.time() - t0, route=route)

    def _get(self):
        u = urllib.parse.urlparse(self.path)
        if u.path == "/metrics":
            body = M.render().encode("utf-8")
            self.send_response(200)
            self.send_header("Content-Type", M.CONTENT_TYPE)
            self.send_header("Content-Length", str(len(body)))
            self.end_headers()
            self.wfile.write(body)
            return
        if not u.path.startswith("/api/"):
            return super().do_GET()
        qs = urllib.parse.parse_qs(u.query)
        # (the holdings are for this computer's own pages: a site that points its name at 127.0.0.1 gets nothing)
        if u.path == "/api/portfolios" and (self.headers.get("Host") or "").rsplit(":", 1)[0] not in ("127.0.0.1", "localhost", "[::1]"):
            return self._json({"error": "not found"}, 404)
        try:
            obj, code = self._answer(u.path, lambda k, d="": (qs.get(k) or [d])[0])
        except Exception as e:
            obj, code = {"error": str(e) or e.__class__.__name__}, 502
        self._json(obj, code)  # not inside the try: that this page has gone is not an error to answer it with

    def _answer(self, path, g):
        if path == "/api/bars":
            if g("tf", "1d") == "x1m":
                raise RuntimeError("unknown timeframe x1m")
            live = g("live", "1") != "0"
            if live:
                warm(g("symbol"), g("tf", "1d"))
            data = get_bars(g("symbol"), g("tf", "1d"))
            return _trim(data, int(g("limit", "0") or 0), live), 200
        if path == "/api/batch":
            syms = [s.strip().upper() for s in g("symbols").split(",") if s.strip()][:150]
            tf = g("tf", "1d")
            if tf == "x1m":
                raise RuntimeError("unknown timeframe x1m")
            limit = int(g("limit", "0") or 0)
            live = g("live", "0") == "1"  # scans read exchange bars; the watchlist asks for live

            def one(s):
                try:
                    if live:
                        warm(s, tf)
                    return s, _trim(get_bars(s, tf, thrifty=True), limit, live), None
                except Exception as e:
                    return s, None, str(e)

            bars, errors = {}, {}
            for s, d, err in _pool.map(one, syms):
                if d is not None:
                    bars[s] = d
                else:
                    errors[s] = err
            return {"bars": bars, "errors": errors}, 200
        if path == "/api/search":
            q = g("q").strip()
            return {"results": search(q) if q else []}, 200
        if path == "/api/portfolios":
            return {"portfolios": portfolio.portfolios()}, 200
        if path == "/api/health":
            return {"ok": True, "cached": len(_mem)}, 200
        return {"error": "not found"}, 404


def main():
    os.makedirs(CACHE, exist_ok=True)
    threading.Thread(target=_prune_forever, daemon=True).start()
    srv = Server(("127.0.0.1", PORT), Handler)
    print(f"Meridian on http://127.0.0.1:{PORT}", flush=True)
    try:
        srv.serve_forever()
    except KeyboardInterrupt:
        pass


if __name__ == "__main__":
    main()
