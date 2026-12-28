"""
A stock's intraday bars, held against its official days. Standard library only; no requests and no clock in here.

The provider's intraday rows have faults that its daily bars do not have. Measured 2026-12-28, on seven days of
one-minute and sixty days of five-minute bars of 40 large US names:

  - A minute's volume is now and then the volume of the whole day so far: on 45 days in 100, and up to fifteen
    times in one. Wider bars are made of the minutes and have it too, until the provider corrects them, most of them overnight.
  - The day's first bar opens at a later price (its own close, in a third of them): by more than 0.1% on one day in
    eight, by up to 2.4%.
  - On a day that closes at 13:00 there is a bar stamped 13:00. It opens at the closing price and goes on into the
    after-hours trades. In hourly bars it is the 12:30 one, which is missing; so is the last one or five minutes' bar
    of half the stocks.

end_short_days() deals with the last of these from the rows alone, hold() with the others. What cannot be told for
certain is left as it came.
"""
from __future__ import annotations

from statistics import median

SEC = {"1m": 60, "5m": 300, "15m": 900, "30m": 1800, "1h": 3600}
OVER = 1.02      # a day's rows together have at most this much of its official volume: 0.6 to 1.0 of it, as a rule
SETTLED = 1800   # seconds after the close from which a daily bar is final
SAME = 0.02      # an official close further than this from the last bar's is of another unit, or from before a split


def _last_slot(tf: str) -> int:
    """When the last bar of a day that ends at 13:00 starts, in seconds from midnight (hourly bars start at half past)."""
    return 45000 if tf == "1h" else 46800 - SEC[tf]


def end_short_days(data: dict, close) -> None:
    """The rows from 13:00 on, of a US stock, fund or index, on a day its market closed then: the one at 13:00 is the
    day's last bar where that is missing, or else leaves it its volume and its closing price. `close(t)`: that day's close,
    in seconds from midnight."""
    T, slot, index, gone = data["t"], _last_slot(data["tf"]), data["meta"].get("type") == "INDEX", set()
    O, H, L, C, V = (data[k] for k in "ohlcv")
    for i, t in enumerate(T):
        if t % 86400 < 46800 or close(t) != 46800:
            continue
        if t % 86400 == 46800:
            end = C[i] if index else O[i]  # an index is still being settled in there, a share is not
            if not (i and T[i - 1] == t - 46800 + slot):
                T[i] = t - 46800 + slot
                if not index and data["tf"] != "1h":
                    H[i] = L[i] = C[i] = end
                continue
            C[i - 1], H[i - 1], L[i - 1], V[i - 1] = end, max(H[i - 1], end), min(L[i - 1], end), V[i - 1] + V[i]
        gone.add(i)
    if gone:
        for k in "tohlcv":
            data[k][:] = [x for i, x in enumerate(data[k]) if i not in gone]


def official(daily: dict, seen: float, close, since: int = 0) -> dict:
    """{day number: (open, high, low, close, volume)} of a daily series that was read at wall-clock time `seen`, from day
    `since` on. Of a day that was not over by then, the open alone."""
    out = {}
    for i in range(len(daily["t"]) - 1, -1, -1):
        t = daily["t"][i]
        if t // 86400 < since:
            break
        done = seen >= t + close(t) + SETTLED
        out[t // 86400] = (daily["o"][i], daily["h"][i], daily["l"][i], daily["c"][i], daily["v"][i]) if done else (daily["o"][i], None, None, None, None)
    return out


def _one_day(rows: list, times: float, low: float, far: float) -> list:
    """A day's volumes, oldest first, where each that is the day's running total has been given its own back. It has to
    come to that total (`low` of it to 1.3 times), and to `times` as much as is usual around it. What it is above the
    total is its own, and cannot be much either, unless it is `far` beyond all others."""
    out, total = list(rows), 0
    for k, x in enumerate(rows):
        if total and low * total <= x <= 1.3 * total:
            near = [y for y in out[max(0, k - 3):k] + out[k + 1:k + 7] if y < x / 2][:6]  # (its neighbours can have it as well)
            usual, own = median(near) if near else x, x - total  # (nothing to tell it by: left alone)
            if x > times * usual and (own <= 0.03 * total + 3 * usual or x > far * usual):
                out[k], total = max(1, int(min(max(own, usual / 2), 2 * usual))), x
                continue
        total += out[k]
    return out


# How sure to be. Without an official volume that the day exceeds: only of a row that comes to the total almost
# exactly and is far beyond its neighbours. With one, something is wrong for certain: each next one goes further.
CERTAIN = (20, 0.995, float("inf"))
WRONG = (CERTAIN, (8, 0.97, float("inf")), (3, 0.95, 20), (3, 0.85, 20))


def own_volumes(rows: list, full: float | None) -> list:
    """A day's volumes with the running totals in them replaced; `full` is what the day had, or has had so far."""
    if not full or sum(rows) <= OVER * full:
        return _one_day(rows, *CERTAIN)
    best = rows
    for how in WRONG:
        got = _one_day(rows, *how)
        best = got if sum(got) < sum(best) else best
        if sum(best) <= OVER * full:
            break
    return best


def _from_finer(data: dict, i: int, j: int, finer: dict, more: float, now: float) -> list | None:
    """The volumes of bars i to j, one day of `data`, from the narrower bars they are made of. That copy may be older:
    `more` has been traded since it was read, up to wall-clock time `now`. None: it does not have the day."""
    T, sec, wide, day = finer["t"], SEC[finer["tf"]], SEC[data["tf"]], data["t"][i] // 86400
    a = len(T)
    while a and T[a - 1] // 86400 >= day:
        a -= 1
    rows = [(t, v) for t, v in zip(T[a:], finer["v"][a:]) if t // 86400 == day]
    if not rows or rows[0][0] >= data["t"][i] + wide or not a:  # (its first day may be cut)
        return None
    out, k = [0] * (j - i), 0
    for t, v in rows:
        while k + 1 < j - i and t >= data["t"][i + k + 1]:
            k += 1
        out[k] += v
    if more > 0:
        end = rows[-1][0] + sec
        late = [max(0, min(now, t + wide) - max(end - sec, t)) for t in data["t"][i:j]]
        for k, x in enumerate(late):
            out[k] += int(more * x / sum(late)) if sum(late) else 0
    return out


def hold(data: dict, days: dict, today: int, close, now: float, finer=None) -> None:
    """Put `data`, an intraday series of a stock or fund, right in place. `days`: official(). `today`: the day of the newest
    trade, which has had `meta.vol` so far, at wall-clock time `now`. `finer(tf)`: the same stock's narrower bars, held already, or None."""
    T, O, H, L, C, V = (data[k] for k in "tohlcv")
    tf, total, i, n = data["tf"], data["meta"].get("vol"), 0, len(T)
    while i < n:
        j, day = i, T[i] // 86400
        while j < n and T[j] // 86400 == day:
            j += 1
        first, high, low, last, full = days.get(day) or (None,) * 5
        if last and min(abs(last / C[j - 1] - 1), abs(last / O[j - 1] - 1)) > SAME:  # (a short day's last hour closes after hours)
            first = high = low = last = full = None
        full = total if day == today and total else full

        rows = own_volumes(V[i:j], full) if tf in ("1m", "5m") else V[i:j]
        short = close(T[i]) == 46800 and T[j - 1] % 86400 == _last_slot(tf)
        blank = short and tf == "1h" and not rows[-1]  # the provider gives that bar no volume
        if full and finer and tf != "1m" and (blank or sum(rows) > OVER * full):
            f = finer("1m" if day == today or tf == "5m" else "5m")
            got = _from_finer(data, i, j, f, total - (f["meta"].get("vol") or total) if day == today else 0, now) if f else None
            if got and sum(got) < sum(rows):
                rows = [max(1, x) if y else 0 for x, y in zip(got, rows)]
            if got and blank:
                rows[-1] = got[-1]
        V[i:j] = rows

        if first and (i or T[i] % 86400 <= 34200) and abs(first / O[i] - 1) < 0.05:  # (the series may begin inside its first day)
            O[i], H[i], L[i] = first, max(H[i], first), min(L[i], first)
        if last:
            if short:
                C[j - 1] = last  # an hourly one's own is from after the close
            for k in range(i, j):
                H[k], L[k] = max(O[k], C[k], min(H[k], high)), min(O[k], C[k], max(L[k], low))
        i = j
