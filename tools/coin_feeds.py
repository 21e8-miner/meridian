#!/usr/bin/env python3
"""
Which exchange pair each coin's chart follows live: writes web/js/coinfeeds.js.

    python3 tools/coin_feeds.py            # print what it finds
    python3 tools/coin_feeds.py --write    # and write the file

Coinbase first (Yahoo's coin prices agree with it to a few basis points), Kraken for coins it does
not list. Tickers are reused by unrelated coins, so a pair is taken only if its last price is within
1% of Yahoo's for the symbol, and only if it trades enough to be worth following. Run it again now
and then: pairs are listed and delisted.
"""
import json, os, re, sys, time, urllib.parse, urllib.request
from concurrent.futures import ThreadPoolExecutor

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
OUT = os.path.join(ROOT, "web", "js", "coinfeeds.js")
TOLERANCE = 0.01
MIN_DOLLARS = {"cb": 5_000, "kr": 20_000}  # traded on the pair in the last 24 hours (Yahoo quotes Coinbase's own thin pairs)


def get(url):
    for n in range(4):
        try:
            with urllib.request.urlopen(urllib.request.Request(url, headers={"User-Agent": "Mozilla/5.0"}), timeout=20) as r:
                return json.loads(r.read())
        except Exception:
            if n == 3:
                raise
            time.sleep(2 * (n + 1))


def coinbase():
    """base -> (feed id, last price, dollars a day)"""
    online = {p["id"] for p in get("https://api.exchange.coinbase.com/products") if p["status"] == "online" and p["quote_currency"] == "USD" and not p.get("trading_disabled")}
    out = {}
    for pid, s in get("https://api.exchange.coinbase.com/products/stats").items():
        d = s.get("stats_24hour") or {}
        if pid in online and float(d.get("last") or 0) > 0:
            out[pid[:-4]] = ("cb:" + pid, float(d["last"]), float(d["last"]) * float(d.get("volume") or 0))
    return out


def kraken():
    alias, out = {"XBT": "BTC", "XDG": "DOGE"}, {}
    pairs = get("https://api.kraken.com/0/public/AssetPairs")["result"]
    ticks = get("https://api.kraken.com/0/public/Ticker")["result"]
    for key, p in pairs.items():
        ws = p.get("wsname") or ""
        if p.get("status") == "online" and ws.endswith("/USD") and key in ticks:
            base, t = ws[:-4], ticks[key]
            base = alias.get(base, base)
            out[base] = (f"kr:{base}/USD", float(t["c"][0]), float(t["c"][0]) * float(t["v"][1]))
    return out


def yahoo(symbols):
    out, chunks = {}, [symbols[i:i + 20] for i in range(0, len(symbols), 20)]

    def one(c):
        try:
            return get("https://query1.finance.yahoo.com/v8/finance/spark?range=1d&interval=5m&symbols=" + urllib.parse.quote(",".join(c)))
        except Exception as e:
            sys.stderr.write(f"yahoo: {c[0]}..: {e}\n")
            return {}
    with ThreadPoolExecutor(2) as pool:
        for doc in pool.map(one, chunks):
            for s, v in doc.items():
                closes = [x for x in (v or {}).get("close") or [] if x]
                if closes and time.time() - v["timestamp"][-1] < 3600:
                    out[s] = closes[-1]
    return out


def choose(symbols, prices, feeds):
    """symbol -> feed id: the first of `feeds` whose pair trades and agrees with the symbol's price."""
    out = {}
    for s in symbols:
        base, ref = re.sub(r"\d{3,}$", "", s[:-4]), prices.get(s)
        for f in feeds:
            hit = f.get(s[:-4]) or f.get(base)
            if ref and hit and abs(hit[1] / ref - 1) <= TOLERANCE and hit[2] >= MIN_DOLLARS[hit[0][:2]]:
                out[s] = hit[0]
                break
    return out


def main():
    with open(os.path.join(ROOT, "web", "universe.json")) as f:
        listed = set(re.findall(r'"([A-Z0-9]+-USD)"', f.read()))
    cb, kr = coinbase(), kraken()
    symbols = sorted(listed | {b + "-USD" for b in (*cb, *kr) if re.fullmatch(r"[A-Z0-9]+", b)})
    prices = yahoo(symbols)
    got = choose(symbols, prices, [cb, kr])
    print(f"{len(symbols)} symbols, {len(prices)} priced by Yahoo; {len(got)} followed ({sum(v.startswith('cb') for v in got.values())} Coinbase, {sum(v.startswith('kr') for v in got.values())} Kraken)")
    print("listed coins without a feed:", " ".join(sorted(listed - set(got))))
    if len(got) < 100:
        sys.exit("too few: a source did not answer; nothing written")
    if "--write" in sys.argv:
        # a feed named after its symbol is written as its exchange alone
        short = {s: (v[:2] if v[3:].replace("/", "-") == s else v) for s, v in got.items()}
        body = ",\n".join(f"  {json.dumps(s)}: {json.dumps(v)}" for s, v in sorted(short.items()))
        with open(OUT, "w") as f:
            f.write("// Written by tools/coin_feeds.py: the exchange pair each coin's chart follows live. 'cb' is Coinbase's\n"
                    "// pair of the same name, 'kr' Kraken's; a full id where the names differ.\nexport const COIN_FEEDS = {\n" + body + ",\n};\n")
        print("wrote", OUT)


if __name__ == "__main__":
    main()
