# Meridian

A local market-analysis workstation: charting with automated technical analysis, a market heat map,
a multi-timeframe scanner, a strategy tester, alerts and paper bots, a JavaScript indicator studio,
a small model lab and seasonality tables. One Python file serves it; the front end is plain ES modules with no build
step and no dependencies.

**Shared page:** https://21e8-miner.github.io/meridian/ — runs in the browser with no install, on
about 9,100 symbols (every US stock over $2B and the liquid smaller ones, ADRs and partnerships
included, the S&P 500 with sectors, about 4,400 ETFs and other funds, 940 stocks from 13 world
indexes, 152 cryptocurrencies, futures, world indexes, currencies) plus Hyperliquid's live markets. Run it locally (below) to chart any symbol.

## Run

```bash
python3 server.py        # http://127.0.0.1:8830  (any Python 3.9+; pass a port to change it)
```

Tests run on deterministic synthetic data, so they need no network and no cache:

```bash
npm test
```

| File | Covers |
| --- | --- |
| `tests/smoke.mjs` | all 66 indicators on daily and 5-minute bars (one value per bar, finite, unchanged when the future is removed), reference values by hand, timeframe aggregation, higher-timeframe alignment, dividend adjustment, automated analysis, how many decimals each kind of market's prices are written with |
| `tests/engine.mjs` | fills, fees, slippage, sizing, stops, targets, trailing and time exits, short side, rule evaluation, multi-timeframe rules, yearly table, parameter sweep, IS/OOS split audit, Monte Carlo resampling, execution cost sensitivity, statistics |
| `tests/formula.mjs` | rules as text: round trips, alternate spellings, error messages |
| `tests/lab.mjs` | model lab: split, embargo, no output on training bars |
| `tests/markets.mjs` | Markets view: period changes by calendar (holidays, month ends, year to date), breadth, treemap layout (areas, bounds, no overlap), tile colors |
| `tests/board.mjs` | Markets view, live: which day a price belongs to, joining it to a year of closes (new session, missed session, a quote that states the wrong previous close, midnight UTC for coins, splits and stock dividends), the turns a long list takes on Yahoo's hundred places, one subscription for all coins |
| `tests/view.mjs` | the Markets view itself, opened on a stand-in page (`tests/page.mjs`) with a clock and sockets of its own: live prices reach the tiles and outlive a change of list and a new build, and the note and tooltip say what they are |
| `tests/status.mjs` | the status line, word for word, in each state a chart can be in: its session, overnight, a holiday, a provider that does not answer, a shared-page copy of some age |
| `tests/arb.mjs` | The Arbitrage view: joining two markets' bars, the figure for each period, which side is dear, the record of earlier stretches using nothing later than each day, funding as yearly rates, the gap to other exchanges |
| `tests/lighter.mjs` | Lighter's markets: the lists, joining its answers into one history, never more requests in a minute than it allows (other tabs counted), a watchlist's rows from one request, a scan from the Scanner's own menu |
| `tests/coins.mjs` | coins live from Coinbase and Kraken: which pair, joining their candles and trades to a polled or snapshot series, coins of a few millionths of a dollar on charts, in rules, backtests and a paper bot, a source that does not answer or hangs, the sockets' messages |
| `tests/stream.mjs` | streamed trades: which charts follow which market, how a trade moves an estimate (ratio, poll time, bar bounds, daily sessions untouched), trades arriving ahead of their candle, new bars from both, subscriptions and reconnects against a stand-in socket; a whole day on the shared page, from the pre-market to the evening, on builds that lag behind it; alerts on trades and minute checks |
| `tests/alerts.mjs` | when a stock's alert may tell and when it must not: around the open and the close, on old copies, on sloping lines, on an exact touch |
| `tests/dates.mjs` | not part of `npm test`; run `npm run test:dates` before a commit: every suite again at seven other dates and time zones (09:29 in New York among them), since a test that leans on today's date would stop the site from publishing later |
| `tests/parity.mjs` | the browser port of the live fill and of the market summary rows gives the same results as the Python (cases written by `tests/make_parity.py`; with `--check` it says whether they are still what the server gives) |
| `tests/chart.mjs` | the real chart and app shell on a stand-in page: a drawn line is where its alert reads it (log scale, the space right of the newest bar), axis and legend labels fine enough to tell apart, the linked crosshair, two loading races, indicators that go with the trades |
| `tests/sites.mjs` | the published data: one symbol's files on several sites, a source that fails, estimates on a snapshot of some age |
| `tests/calendar.mjs` | the page's US calendar: holidays, short days, futures halts, the Good Friday jobs-report session, a foreign stock's own close, time-zone offsets across a clock change |
| `tests/test_server.py` | provider parsing: null rows, stub bars, wall-clock times, duplicate sessions, adjusted closes; market sessions; the live fill (projection maths, agreement across timeframes, market hours); prints far off the market; a coin's blank day after midnight; futures that change contract; the shared-site build (which series are due, across closes, weekends, holidays and a clock change); the metrics (text format, histogram arithmetic, provider failure counting, the `/metrics` endpoint on a live local server) |
| `tests/test_build.py` | the shared-site build: when each market's members are due, which series are read again and which carried over |
| `tests/tape.mjs` | one-minute bars made from pushed trades: growing them onto a polled or published series, what a poll replaces, volumes from the day's total |
| `tests/test_official.py` | a stock's intraday bars held against its official days: running totals in place of a minute's volume, the first bar's open, short days, what is left alone |
| `tests/test_portfolio.py` | your own holdings from a Numbers sheet: the file format, share classes, what has no ticker, a sheet saved again, half saved or missing, and that the server gives them to this computer's own pages only |

## What is in it

| Area | What it does |
| --- | --- |
| **Charts** | Candles, hollow, Heikin-Ashi, OHLC bars, line, area. 1m to monthly; intraday charts of an open market refresh every 15 seconds. Prices are written in the steps their market trades in (1.0681 for the euro, 2.955 for natural gas). Log scale, volume, volume-by-price. 1, 2 or 4 charts side by side. 66 built-in indicators, each of which can be computed on a higher timeframe and overlaid. Right-click a bar to anchor a VWAP there. Optional dividend-adjusted prices. Drawing tools: trendline, ray, horizontal line, rectangle, Fibonacci, note, measure; points snap to the nearest open/high/low/close (hold Alt for free placement). Drawings are saved per symbol. Crosshairs are linked across charts; drag the price axis to zoom it, arrow keys pan. |
| **Markets** | A whole list at once: heat map grouped by sector (color = change over 1 day to 1 year, area = dollar volume or equal), advancers and decliners, share above the 50- and 200-day averages, 52-week closing highs and lows, a table per sector, strongest and weakest. Prices move while you watch ([how](#the-markets-view-live)). Click a tile to open its chart, a sector to zoom into it. |
| **Auto analysis** | Trendlines through swing pivots (with touch counts and break detection), support / resistance zones, Fibonacci retracement of the dominant swing, 20 candlestick patterns, chart patterns (double top / bottom, head & shoulders, triangles, wedges, channels, rectangle), open gaps. A side panel lists what was found plus a multi-timeframe trend table. |
| **Scanner** | Filters on daily values (change over 1 day to 1 year, dollar and relative volume, RSI, distance from the 50 and 200 SMA and the 52-week range, ATR, gap), then conditions built by pointing and clicking or typed as text (`close > sma(200) and rsi(14) < 30 @1w`): indicator vs indicator or value, crosses, candlestick patterns, auto-analysis signals, each on its own timeframe. Built-in lists, any watchlist, or the markets of the Lighter exchange ([how](#lighters-markets)). Ten presets. Results save to a watchlist or CSV. On the shared page the filters and the presets run on every symbol at once (below). |
| **Strategy Tester** | Entry and exit rules from the same builder, long or short, stop / target / trailing stop / time exit, fees and slippage. Report with equity vs buy & hold, drawdown, a year-by-year table, trade list (CSV export), trades drawn on the chart. Dividends included by default. **Stress test** audits the 70 / 30 in-sample vs out-of-sample split, runs 1,000 deterministic Monte Carlo resamples (return & drawdown distributions, equity fan, block-bootstrap Sharpe 95% CI), and traces execution cost sensitivity to the exact breakeven friction. **Sweep a setting** runs a range of values for any number in the strategy and shows in-sample next to out-of-sample. Runs one symbol or a whole list. |
| **Alerts & Bots** | Price-level alerts, alerts on a line you drew (right-click the chart), multi-factor rule alerts. Price and line alerts fire on the trade that crosses: on coins, futures with an estimate and `XYZ:` markets at any time, on stocks during their session. Paper bots track a tested strategy forward from the moment of deployment. |
| **Indicator Studio** | Write indicators in JavaScript. Saved scripts work on charts and inside scan, strategy and alert conditions. |
| **Model Lab** | Logistic regression or boosted stumps predicting "up more than X% in N bars" from indicator inputs. Fitted on the first 70% of history, scored on the last 30% with an embargo between them. A saved model becomes an indicator. |
| **Seasonality** | Month-by-year return grid, per-month averages and hit rates, day-of-week returns. |
| **Arbitrage** | Lighter's perpetual markets against each other. *Pairs*: markets that move together, and how far the ratio of their prices stands from its own average over a day, three days, a week, a month and three months at once, with how often earlier stretches came back. *Funding*: each market's funding now and averaged over 8 hours, a day and a week, the same market's funding on Binance, Bybit and Hyperliquid as Lighter reports it, and the perpetual's premium to its index. Statistical readings, not locked-in profits: no spread, slippage or fee is counted. The 40 busiest markets of a list are read (Lighter takes 60 requests a minute). |
| **Checklists** | Any saved rule set can be checked condition by condition against the chart you are looking at. |
| **Links** | The address names what is on screen (`#/chart/NQ=F/5m`, `#/markets`); the 🔗 button copies it. Layouts, drawings and indicators stay in each browser. |
| **Touch** | On a phone or tablet one finger pans, draws and moves the crosshair; two fingers pinch to zoom. |
| **Backup** | The ⇅ button exports everything saved in the browser to one file and restores it. |

## How it avoids fooling you

- Indicators never read the future; `tests/smoke.mjs` proves it for every one by truncating history.
- A higher-timeframe value reaches a lower-timeframe bar only after the higher bar has closed. A
  higher-timeframe *cross* counts once, on the bar where that higher bar closes; a higher-timeframe
  *state* (above, below) holds until the next higher bar closes.
- Indicator settings are clamped to their allowed range, so a negative length cannot read ahead.
- Backtest signals are read at a bar's close and filled at the next bar's open. A stop and a target
  inside the same bar resolve as the stop; a bar that opens through either level fills at the open.
- Auto-analysis scan signals build their trendlines and zones from bars before the latest one.
- The Model Lab reports the test period only, next to the do-nothing baseline. A saved model is
  blank before its test period began, so a backtest cannot grade it on the data it learned from.
- A parameter sweep never shows a best value without its out-of-sample result beside it.
- Backtests use total-return prices by default, so buy & hold is not understated by missing dividends.

## Near-real-time futures

Yahoo's free futures data is ten minutes late (measured 2026-11-15). Meridian closes that gap for
the contracts below by projecting the missing minutes from something that trades the same thing live:
a Hyperliquid market, around the clock, or for the Russell and the Dow the prints of the fund on the
same index, which Yahoo has in real time from 04:00 to 20:00 New York.

    estimate(now) = last exchange print x proxy(now) / proxy(at that print)

The proxy only supplies the move since the last real print, so a standing price difference between
the two markets cancels. Every timeframe is scaled from the same last complete 1-minute exchange
bar, so they all show the same live price. Estimated bars are shaded on the chart, tagged
`LIVE EST`, carry zero volume, and are replaced by exchange bars as those arrive. Charts showing
an estimate refresh every 5 seconds.

| Future | Live proxy | Projection error, 10 min ahead (median / 90th pct) | Showing the 10-min-old price instead |
| --- | --- | --- | --- |
| `NQ=F`, `MNQ=F` | `XYZ100` | 0.8 bp / 2.3 bp (about 2 / 6 NQ points) | 8.6 bp / 26.7 bp |
| `ES=F`, `MES=F` | `SP500` | 0.6 bp / 1.6 bp | 4.6 bp / 15.7 bp |
| `GC=F` | `GOLD` | 1.5 bp / 3.9 bp | 6.7 bp / 19.1 bp |
| `SI=F` | `SILVER` | 1.7 bp / 4.6 bp | 11.8 bp / 34.7 bp |
| `CL=F` | `CL` | 1.8 bp / 4.9 bp | 11.2 bp / 33.2 bp |
| `BZ=F` | `BRENTOIL` | 2.9 bp / 7.6 bp | 12.6 bp / 35.5 bp |
| `RTY=F`, `M2K=F` | prints of `IWM` | 0.5 bp / 2.2 bp | 4.1 bp / 12.6 bp |
| `YM=F`, `MYM=F` | prints of `DIA` | 0.6 bp / 2.4 bp | 4.0 bp / 12.1 bp |
| `BTC=F` | Bitcoin | 2.9 bp / 9.2 bp | 24.3 bp / 74.3 bp |
| `ETH=F` | Ether | 3.8 bp / 9.9 bp | 22.1 bp / 79.4 bp |

Measured on 1,900 to 3,100 one-minute bars per contract (about 250 for the last two). Contracts where
the proxy did not beat the delayed price by at least 4x are left on the delayed feed (natural gas,
copper, platinum, palladium, heating oil, gasoline, Treasuries, currencies, grains, Nikkei; checked
again 2026-12-27).

What to keep in mind:

- It is an estimate of the exchange price, not the exchange price. Alerts, bots and scans read it
  like any other bar.
- It is weakest right after a closure. Across a weekend the projection was 43 bp off at the reopen
  (the perpetual carries its own weekend premium); the status line says "rough" until the exchange
  has printed again.
- It stops when the future does: in the break from 17:00 to 18:00, over a weekend or an early halt,
  trades of the market it follows no longer move it. The Russell and the Dow have none overnight,
  or on Sunday evening, when their funds do not trade.
- Coin futures (`BTC=F`, `ETH=F` and the like) have no such break and trade on through the weekend. The
  feed has their Friday evening and their Sunday but no Saturday (seen on 2026-12-27), so an estimate is
  drawn for the first two. All of it belongs to Monday's daily bar, as at the exchange.
- The live markets can also be charted directly, with real volume and no estimate involved: type
  `XYZ100`, or any `XYZ:` name (`XYZ:SP500`, `XYZ:GOLD`, `XYZ:NVDA`, …). They trade 24/7.
- Other symbols need no estimate while they trade: coins follow their own exchange, stocks, indexes and
  currencies Yahoo's pushed quotes (both below). The status line at the top right always says what
  the active chart is showing: live estimate (green), delayed, market closed, or amber when a market is
  open but no new bars have arrived.

### Lighter's markets

The Scanner's list menu has a section for the [Lighter](https://docs.lighter.xyz/trading/api) exchange: its 40 most traded
perpetual contracts, one list for each kind (crypto, US stocks and funds, Asian stocks, commodities, currencies,
private companies) and one of them all, as Lighter lists them that hour. The page reads them itself from Lighter's
public API, so they work the same locally and on the shared page.

- A symbol is written `LIGHTER:BTC` or `LIGHTER:NVDA`, and works wherever a symbol is typed: charts, watchlists,
  alerts, backtests. Prices and volume are Lighter's own contracts', not the stock exchange's or Yahoo's.
- Lighter answers 60 requests a minute and one market's bars are one request, so scans are paced at 45 a minute and
  leave the rest for an open chart. The 40 most traded take seconds; all of them (215 in December 2026) about four
  minutes the first time. Hourly and longer bars are then reused for ten minutes.
- A scan reads the newest 500 bars, a chart up to 2,000. The exchange opened in 2025, so a monthly scan finds nothing.
- Charts are read again every few seconds and do not follow each trade. Its spot pairs are left out. A contract that
  never traded is named as having no data.

### When a future changes contract

A continuous future (`NG=F`) goes from one contract to the next every month or quarter, and its history
then sets the new contract's bar beside the old one's close. Natural gas showed -13.2% on 2026-12-28:
4.3% was the fall, the rest the step from January gas to February's. The server finds the contract the
newest bar belongs to (`NGG27.NYM`) and reads that contract's own previous close; the chart's legend,
the watchlist, the Markets view and the Scanner measure the day's change and gap against it, and the
status line says so. The bars are not adjusted: the step stays in the history, and in every change
over a week or more.

### Stocks outside regular hours

A stock chart continues past the 16:00 close. Where the exchange printed in the pre-market or
after hours (04:00–20:00 ET on trading days, to 17:00 after a 13:00 close) those prints are shown as they are; that works for every
stock. Where there are no prints — overnight, weekends, a thin pre-market — 42 stocks and ETFs
are filled in from the Hyperliquid perpetual on the same name, scaled to the last real print, so
each new print re-anchors the estimate. Estimated bars are faded; the stretch is shaded and
labelled "outside regular hours". Daily bars are never changed (a daily bar is the regular
session): the latest print or estimate is drawn as a dotted line instead, and the watchlist shows
it with a dot beside the price. Its change is against the official close on every timeframe; an intraday
chart's last bar ends a little off it (1.5 bp in the median).

Late reports and average-price trades also reach the feed outside regular hours, up to 5% off the
market and gone a minute later. A print is left out when it stands off the prints on both sides of it
by at least 0.8% and by eight times what those differ among themselves (`drop_bad_prints`). The newest
print has nothing after it yet: one that far off waits for the next, and both are shown if that one
went the same way. The last print of an evening waits for the next morning's.

An estimate starts at the ratio of the print before it, and by the next print that ratio has moved: 6 bp from
20:00 to 04:00 on a median night, 25 bp on one in ten. The bars in between are drawn from the one ratio to the
other in a straight line, so none of it looks like a move of the price at 04:00. (With an hour of real prints
hidden from it, over a month of 17 names, that was 3.4 bp off in the median, against 3.9 bp when the first ratio
was held.) An estimated bar can therefore shift a little when the next print comes.

From 20:00 to 04:00, Sunday evening to Friday morning, US stocks also trade in an overnight session. Yahoo
leaves those trades out of its charts but pushes them to the page, so the newest one is kept there and put
back after every refresh. For the first minute it is the price; after that it is what the perpetual's estimate
goes on from, and the bars before it are brought to it as above. On 2026-12-27, the evening after a long
weekend, estimates scaled to Thursday's last print were 8 bp off the next overnight trade (median of 16 names,
the worst 56 bp), and 2 bp off when scaled to the overnight trade before it. A stock without a perpetual shows
its newest overnight trade as a dotted line beside its bars, on every timeframe. A page opened during the night
knows a stock's overnight price from its first trade after that, and once the pre-market's own prints arrive,
at 04:00, the night's bars rest on those and the evening's again.

Measured against a week of real extended-hours prints, reading the estimate one minute before the
next real print arrived (15 liquid names):

| Stretch with no prints | Estimate error (median / worst) | Holding the last print |
| --- | --- | --- |
| 10 minutes | 6.9 bp across the list (NVDA 2.3, SPY 1.2, QQQ 1.3) | 18.9 bp |
| Overnight, 20:00 → 04:00 | 9.5 bp / 42 bp | 75 bp / 314 bp |
| Weekend, Fri 20:00 → Mon 04:00 | 14 bp / 27 bp | 55 bp / 612 bp |

A name is only given a proxy if the 10-minute projection beat holding the last print by 40% or
more on a perp trading at least $1M a day; 56 other listed names failed that and get real prints
only. Backtests, the model lab and seasonality always read exchange bars only.

`tools/proxy_check.py` repeats both tests on the newest data (Hyperliquid keeps about 3.5 days of
1-minute candles) for any `SYMBOL=COIN` pair, or for its own list of candidates. Its run on
2026-11-22 added PLTR (8.8 bp projected against 20.4 held), CBRS (16.7 / 33.1) and SKHX
(29.3 / 48.9). It rejected GME, BABA, LLY, NFLX, ARM, BE, AMAT, TLT, LITE and BB (gain or volume too
low), and did not have enough prints to judge COST, IBM, STRC, QCOM or EWZ. No left-out future
passed: natural gas 3.0x, copper 2.8x, platinum 2.9x, Nikkei 2.1x, palladium 1.8x, heating oil
0.8x. On the euro, yen and pound futures the old price is only 1.5–1.8 bp off ten minutes later, and
the perpetual did no better.

### Holidays and short days

The US calendar is built in, by rule (`server.py`: `us_holidays`, `us_early_close`; the page's copy
is `web/js/calendar.js`): the stock market's holidays, and its 13:00 closes on the day after
Thanksgiving, July 3 and December 24. Checked on 2026-12-24 against ten years of SPY, the rule names
every weekday without a daily bar (95 of 95) and every short session in two years of hourly bars
(7 of 7). So on a holiday a stock chart says "market closed (Christmas)" and shows a "holiday"
estimate instead of waiting for a session that will not come, and on a short day after-hours
prints and estimates start at 13:00 rather than 16:00.

Futures follow CME's holiday hours as far as they are certain: shut from the evening before
through 18:00 on Christmas, New Year's Day and Good Friday; an early halt until 18:00 on the other
holidays (13:00 for stock-index, Treasury and currency futures, 14:30 for energy and metals); 13:15
and 13:45 on a short day. When Good Friday is the first Friday of the month the jobs report comes
out that morning, and the first group trades from Thursday evening until 09:15 (2015, 2021, 2023,
2026; the provider's bars show ES trading that Thursday evening in 2026 and not in 2025). No live
estimate is drawn while a future is shut. Not modelled: the grains' own holiday hours, spot
currencies (thin, but they trade), other countries' holidays (a stock of another market keeps its
own closing time whatever the US calendar says), and closures nobody can know in advance (a day
of mourning is added to the list when it is announced).

### Faults in the provider's intraday bars

Yahoo's intraday bars of stocks and funds have faults that its daily bars do not have, so they are held against
those (`official.py`; measured 2026-12-28 on 40 large US names):

- A minute's volume is sometimes the volume of the whole day so far: on 107 of 240 stock-days, and wider bars inherit
  it. Such a minute gets back a volume in keeping with the minutes around it, and a wider bar the sum of its minutes.
  On 78 of the 240 days the minutes added up to more than the official volume; afterwards on none.
- The first bar of the day opens more than 0.1% off the official open on one day in eight: it gets the official one.
- On a day that closes at 13:00 there is a bar stamped 13:00 that runs into the after-hours trades: it ends the day at
  the official close instead.

A repaired minute's volume is an estimate; the day's total is not touched. What cannot be told for certain stays as it
came: thin and foreign stocks keep some of these faults, coins, futures and currencies do not have them. A scan of many
symbols uses only the daily bars already at hand.

### Streaming

Charts that follow a Hyperliquid market — an `XYZ:` chart, a future's live estimate, a stock's
overnight or weekend estimate — and watchlist rows on one take every trade as it happens, over
Hyperliquid's WebSocket (`web/js/stream.js`), on the local app and the shared page alike. A trade
moves the newest bar by the same ratio the last poll used, so it shows what the next poll would; the
polls (every 5 s for estimates) still re-anchor to the exchange and add the next bar. An `XYZ:`
chart opens its next bar as soon as something trades in the new minute. Two feeds are read for each
market: its trades, which set the price, and its 1-minute candles, which arrive about 0.14 s later
(median) and complete the bar (volume, exact range). The status line adds
"streaming" while the line is up. If it drops, it reconnects with growing waits and the polls carry
on as before. The indicators on the chart go with the trades: a bar a trade opens has its values at once,
and the newest bar's follow a few times a second. Trendlines, levels and patterns wait for the poll. A tab in the background keeps its streams (and its price in the tab's title) but polls only
when another session opens; on coming back to it everything is refreshed at once.

Stocks, ETFs, indexes and currencies follow their own prints, pushed by Yahoo's quote feed (the
same line serves the coins no exchange here lists). In the regular session a print moves the newest
bar and opens the next intraday one; before and after it, a print replaces the extended-hours value,
and where that was an estimate the estimate carries on from the print. Daily bars stay the regular
session's. On the shared page this is the only thing newer than the last build for most symbols, so
there it moves a watchlist row and today's daily bar. Intraday charts of New York stocks and funds go further: the
page makes one-minute bars of the trades it hears (`web/js/tape.js`), so it has every bar since it was opened, and the
status line says "live trades since" when that was. An estimate stands in only after a minute without a trade. When the newest
build is from before the open, the first print of the session starts the new day: a row's change is
measured against the close just before it, and the daily chart shows the price beside its bars until a
build has the new one. When it is from before the close, the closing print is kept, and what follows is
measured against that; a page that did not hear it takes the close from the first after-hours quote, which
states it. Futures are not on this feed: Yahoo's are ten minutes late. *Stock prints have been watched live
in Tokyo and in New York's overnight, pre-market and opening hours (2026-12-28), not yet at its close.*

After more than half an hour without one, a print over 0.8% from the last waits for a second to bear it out,
so one bad quote moves neither the chart nor an alert; a real jump shows with the next print.

Yahoo serves the first hundred symbols a connection asks for and silently ignores the rest. A page that
follows more takes turns: charts, alerts and the first names of the watchlist keep their places, and
each of the others gives its place up once it has quoted.

Price and drawn-line alerts on a coin, a future with a live estimate or an `XYZ:` market are checked on
every trade as well as once a minute, and say "live" when a trade set them off. An alert on a stock
is checked on its own prints during the regular session, never on a perpetual's trades, which are not
prints of the stock. Its minute check reads the session's close, the official one once it is published,
for a price alert, and for a line alert the bars of the chart the line was drawn on; outside regular
hours on an intraday chart those include the estimate, brought up to the newest trade the page has seen
as the chart itself is, and the alert says "an estimate" if it fires on one. An alert made after the close, when the shared
page's newest build is from before it, takes its side from the next build. If the minute check cannot be
read (the server stopped, the network down), trades stop counting after about three minutes rather than
being judged against an old level.

A sloping line is read on the bar the price belongs to. One drawn on pre-market or after-hours bars goes on
from where it stood, bar by bar, once those bars leave the chart at the open; the chart itself then draws
that line from what is left between its ends, much steeper, so the two differ. A rule alert looks at every
bar since its last check, not only the newest.

### Coins

Yahoo's coin prices are right but late: 5 to 20 s behind, then polled, and on the shared page as old
as the last build. So a coin's chart, watchlist row and alerts follow the exchange itself
(`web/js/coins.js`): every trade is pushed from Coinbase, or Kraken for coins Coinbase does not list,
within about 0.05 s, and the bars between the last polled one and now are read from the same
exchange's candles. History stays Yahoo's; the two agree to a few hundredths of a percent. Bars added
from an exchange carry no volume, because one exchange's is not comparable with Yahoo's total, until
the poll (on the shared page, the next build) replaces them, so a rule alert that uses volume reads
only Yahoo's bars. Scans and backtests do not use any of this. The status line says "live from
Coinbase".

`tools/coin_feeds.py --write` makes the list of pairs. Different coins share tickers, so a pair is used
only if its price is within 1% of Yahoo's for the symbol and it trades enough. Coins without such a
pair (about a quarter of the list, mostly small or listed elsewhere) take Yahoo's quotes as they are
pushed instead of waiting for the poll: still a few seconds behind the trade, and for the quietest
coins a minute or more apart. The browser connects to Coinbase, Kraken and Yahoo directly, without
an account, only while something on screen or an alert follows a market there.

For a while after midnight UTC, Yahoo lists a coin's finished day without a price and puts its range on
the new one, which made the day's change run from the close of two days before. The server rebuilds
both days from the hourly bars.

Yahoo keeps six decimals. For a coin worth a few millionths of a dollar (SHIB, PEPE, BONK, FLOKI) that
leaves one or two figures: it closes at 0.000003 day after day, and a real move shows as nothing or as a
jump. The newest 290 or so bars of such a coin are therefore read whole from its exchange, for charts,
watchlist rows, the Markets view, scans, alerts and backtests alike, and a paper bot's from its first day
on. Older bars are still Yahoo's; a backtest that reaches back to them says so. While the exchange does
not answer, rule alerts, bots and scans leave the coin alone instead of judging it by one figure.

### Your own portfolio in the Markets view (local app only)

Put a file `portfolios.local.json` beside `server.py`, naming one or more Apple Numbers sheets:

    {"My book": "~/Documents/Book.numbers"}

Each becomes a list, "Portfolio: My book". The sheet needs a heading row with Symbol (or Symbol/CUSIP, Ticker) and
Market Value; Name and Security Type are used if they are there. Tiles are as large as the positions, and a figure
"Portfolio" gives the change by value of what is held now (not what was earned: trades, dividends and interest are not in it).
Bonds and private holdings have no price here; the note says how many there are and what share of the value.
The sheet is read where it lies, and again after you save it. It is never copied or published: git ignores the settings
file, the server answers only pages on this computer, and the shared page has no such list. Prices are asked for by
ticker, as for any list, so the data providers see the tickers, never the amounts.

### The Markets view, live

While the view is on screen, its tiles, breadth and tables follow the market (`web/js/board.js`): coins
from Coinbase and Kraken, each in one subscription for the whole list; stocks, funds, indexes and
currencies from Yahoo's pushed quotes while their exchange is open (New York in real time, others 15 to
20 minutes late, as Yahoo has them); and the futures above from their estimates, which the tooltip
says. Lists longer than Yahoo's hundred places take turns, the largest by dollar volume first. The line
under the title counts how many prices are live. Tiles keep their places while their colors change, and
the tables keep their order while the pointer is on them. Nothing is followed while the view is hidden
or when the browser asks to save data.

For a stock, a fund or an index, a new session's change is measured from the close this page has, if
that was read after the session ended. A quote states a previous close of its own, but early in a
session it can be the one before that (for the first 20 minutes in Tokyo on 2026-12-28), so it is used
only where the page has none, and one that could be that old waits until 40 minutes in. On the day of a
split or a stock dividend a symbol waits for bars that know of it. The watchlist follows the same rule
(`web/js/days.js`). Currencies and
futures are measured from the previous close that comes with their price, a coin's new day from its
exchange's close at midnight UTC.

### How fast the data arrives

A chart needs up to three requests: its own bars, the extended-hours (or 1-minute) bars, and the
live market. They are made at the same time, so the chart waits for the slowest and not for the sum
(`warm` in `server.py` and `web/js/static.js`). The local server keeps its connections to the
providers open and asks for compressed answers. A daily chart or a watchlist row outside market
hours reads two short stretches of the live market, around the last real print and the newest
minutes (`proxy_ends`), instead of every minute between; the price is the same, and a weekend's
watchlist stays inside Hyperliquid's limit (1,200 units a minute; a request costs 20 plus a charge
for the number of candles). If it does refuse, it is asked once more after a second and a half, and
minutes read in the last two minutes stand in.

## The shared page

`tools/snapshot.py` builds a static copy of the app: `web/` plus recent exchange history. A GitHub
Actions job (`.github/workflows/pages.yml`) rebuilds and publishes it about every quarter of an
hour while US stocks are printing (weekdays 04:00–20:00 New York: a run takes a few minutes, then
waits seven and a half before booking the next) and every half hour otherwise.
GitHub's own scheduler starts runs late or not at all when it is busy, so each run books the next
one itself and the schedule only restarts that chain if it stops; disabling the workflow stops
it. A
static page cannot fetch the exchange feed itself, so between builds the page keeps itself current
in the browser: it reads Hyperliquid directly and applies the same projection as the server
(`web/js/static.js`, a port of the server code that `tests/parity.mjs` checks against it on about
40,000 shared cases, market hours included).

The data set has four tiers, so it can be wide without flooding the provider with requests:

| Tier | Symbols | History | Refreshed |
| --- | --- | --- | --- |
| Core | 184: everything with a live proxy; grains, meats, softs, metals, energy, currency and crypto futures; US and world indexes; 16 currency pairs; 20 cryptocurrencies; the main ETFs; mega caps | 1m, 5m (15m and 30m are built from it), hourly, 10 years daily | every build |
| Extended | 1,075: the rest of the S&P 500 and other followed stocks, with sectors; every ETF or listed trust that trades at least $50M a day (VGT, VYM, PHYS, ...); about 100 more chosen funds; and every WisdomTree, Cambria and Alpha Architect fund (`web/universe.json`) | 1-minute (about four sessions), 5-minute (about four weeks; 15m and 30m are built from it), hourly (about 10 months), 10 years daily | on a rolling basis: 1- and 5-minute bars within about 30 minutes, daily and hourly within about an hour while the market is open, once more after the close, not at all overnight or at weekends |
| Crypto | 132 more coins (152 with the core's): the largest by market cap (CoinGecko) that trade at least $1M a day by the provider's own dollar volume, each matched to the Yahoo ticker with the same price (several coins share a symbol; a ticker is listed once) | 1-minute (about a day), 5-minute, hourly, daily | like extended, but around the clock: crypto never closes |
| Broad | 7,706: every other US-listed common stock over $2B market cap, American depositary shares and partnership units included (preferreds, notes, warrants and SPAC units are not); smaller ones (from $200M, or with no market cap on the list, as closed-end funds have, or a second share class such as LEN-B) that trade at least $1M a day; every other US ETF or listed trust that trades at least $250K a day, and every fund of 34 issuers (Vanguard, iShares, SPDR, Schwab, Invesco, First Trust, ProShares, Direxion, Global X, ARK, JPMorgan, Dimensional, Fidelity, Avantis, VanEck, ...) that trades at all; and the members of 13 world indexes (FTSE 100, DAX 40, CAC 40, AEX, IBEX 35, FTSE MIB, SMI, OMX Stockholm 30, Nikkei 225, Hang Seng, S&P/TSX 60, S&P/ASX 200, NIFTY 50) from their Wikipedia articles. Each issuer and each index has a list of its own in the Scanner and Markets (sectors for stocks are Nasdaq's, mapped onto the GICS names, so rougher) | 1-minute (about four sessions), 5-minute (about two weeks; 15m and 30m are built from it), hourly (about 8 months), 10 years daily; the daily, 5- and 1-minute history on a site of its own (below) | 1- and 5-minute within about an hour, daily within about 90 minutes, hourly within about two hours while the market is open |

Every refresh asks for the last few bars only and joins them onto the carried history; if the two
disagree on any shared bar (a split or dividend restated the history), the history is a week old,
or it does not reach as far back as is now kept, the whole series is fetched again.

A build fetches only the extended series that are due and carries the others over from the last
published build, which the job downloads as it was uploaded (reading it back through the public
site would spend the site's bandwidth allowance on its own upkeep; that route is only the fallback).
Nothing else is stored. A symbol the provider stops answering for keeps its last published history,
and a build that would lose a real share of what is published stops instead of replacing it.

**Two sites.** GitHub Pages allows 1 GB a site, so the broad tier's daily, 5- and 1-minute history is
published separately, at https://21e8-miner.github.io/meridian-data/ (repository `21e8-miner/meridian-data`,
built by the same `tools/snapshot.py --part=broad`; its workflow is kept here as
`data-site/pages.yml`); its hourly history is on the main site. The main site's catalog names the
data site as a shard and the page merges the two, taking each timeframe of a symbol from whichever
site has it; if the data site cannot be read, what is on it is left out and everything else works
(the page says so instead of claiming the symbol has no such history). Each site starts a build
from its own previous build and, failing that, from its own published copy, never the other's.
More shards can be added the same way, and a build that would publish more than a site may hold
stops instead. Files are published in a compact form (bar times as gaps in the largest step that
divides them, the dividend adjustment as runs of a factor), about 30% smaller than plain columns,
and gzip-compressed on top (`<symbol>.json.gz`): Pages counts a site's size as stored, so this
gives each site about three times the room. The page inflates them itself (the browser's
`DecompressionStream`: Chrome 80, Safari 16.4, Firefox 113 or newer). A build copies a carried,
unchanged file's bytes rather than compressing it again, so only refreshed series cost time.

Foreign stocks are priced in their own currency; the Markets view converts their dollar volume
with the core currency pairs. Whether a world market is open is told by its own hours (Tokyo,
Hong Kong, London, the euro-area exchanges, Stockholm, Zurich, Sydney, Mumbai, Toronto, Seoul;
lunch breaks count as open and holidays are not known). World markets are refreshed on the US schedule, so a market that
has closed has its final bar within the day. Script and stylesheet addresses carry a build
version, so a browser never runs a mix of two builds' code.

What differs from running locally: only the listed symbols have history (plus any `XYZ:` or `LIGHTER:`
market); symbols outside the core keep about four sessions of one-minute bars (broad ones two weeks of
five-minute bars) and have no live estimate; a scan with
conditions other than an unchanged preset downloads about 0.13 MB per symbol that passes its
filters, the first time; and exchange prints are as old as that series' last refresh (the
status line says how old) with estimates bridging to now where a proxy exists. The Markets view
reads a year of daily closes per symbol from one file for the core and extended lists, and a
second, larger one only when a list includes broad symbols.

**Screening every symbol at once.** A scan of every shared symbol would download over a gigabyte
of history, so each build answers the common questions in advance: after the snapshot,
`tools/screen.mjs` runs the page's own code (`web/js/screen.js`, the same indicators and rule
evaluator) over every daily file the site publishes, save those of coins under $0.0001, which the page
scans itself, and writes `data/screen.json`, about 1 MB for every shared symbol across both sites: each symbol's filter values, and for every preset how many
bars ago it last matched (the newest ten bars). The Scanner answers filters, and an unchanged
preset on the daily timeframe, from those files in a fraction of a second; other conditions are
scanned from downloaded history, for the symbols that passed the filters only. `tests/screen.mjs`
checks that the instant answers equal a scan of the files, and they were compared on 900 real
symbols for every preset (no differences).

**Daily signals feed.** The main site's build also keeps `signals.xml`, an Atom feed with one entry
per US session: what each preset matched at that close, across both sites, most traded first.
A bar counts as that session's only if its day is over where the market is and the copy was read
from the provider after the session ended (a series last refreshed mid-session is left out rather
than reported from a half-day bar). The session is the one most US stocks are on, and it is added
once both sites have screened it, shortly after midnight New York time; while it is the newest
entry it follows series that were refreshed late. If the two sites never agree on a session within
its day, it is added from the main site alone and marked so. Subscribe in any feed reader:
https://21e8-miner.github.io/meridian/signals.xml

**Tests gate publishing.** Both workflows run `npm test` before building; a commit that fails them
is not published, and the sites keep their last good build until a later run passes.

To change the lists, edit `tools/make_universe.py` or feed it newer input files (its docstring
says where each comes from) and run it. The liquidity cutoffs need `tools/liquidity_probe.py`
first, which measures each candidate's dollar volume with one small request (about 11 minutes for
7,000 symbols); and the world indexes and coins come from `tools/fetch_lists.py` (also probed before use); `CORE` in `tools/snapshot.py` is the list refreshed in full on every build, with the longest intraday history and extended-hours prints.

## Monitoring with Prometheus

The local server publishes its own health at `http://127.0.0.1:8830/metrics` in Prometheus' text
format (`metrics.py`, standard library only). `monitoring/prometheus.yml` scrapes it and loads
`monitoring/alerts.yml`:

```bash
brew install prometheus
prometheus --config.file=monitoring/prometheus.yml
```

Then open http://localhost:9090. What is measured:

| Metric | What it says |
| --- | --- |
| `meridian_upstream_requests_total{provider, outcome}` and `_duration_seconds` | every request to Yahoo and Hyperliquid: ok, no_data (the provider's own "no such symbol" / "outside my window" answers), throttled, http_error, timeout, network_error; and how long it took |
| `meridian_cache_lookups_total{result}` | where each series came from: memory, disk, fetched, stale (provider failed, last good copy served), error |
| `meridian_live_fill_total{outcome}` | live estimates put on a response: fill (delayed futures), ext (stocks outside regular hours), none, error |
| `meridian_live_anchor_age_seconds{symbol}` | how old the newest real exchange print was when a live estimate was last built (proxied symbols, last 10 minutes) |
| `meridian_proxy_last_candle_age_seconds{coin}` | how old the newest Hyperliquid candle is for each live proxy in use |
| `meridian_http_requests_total{route, code}` and `_duration_seconds` | the app's own requests |
| `meridian_cache_disk_bytes`, `_files`, `meridian_cache_series`, `meridian_cache_pruned_*` | cache size and housekeeping |
| `meridian_process_*`, `meridian_threads`, `meridian_start_time_seconds`, `meridian_build_info` | the process |

The alert rules: server down, a provider throttling or failing, stale copies being served, a live
proxy with no recent candles, an exchange feed that has gone quiet, slow answers. The server
listens on 127.0.0.1 only, so Prometheus must run on the same machine. The shared page has no
server, so it has no metrics.

## Rules as text

The text box above every rule builder shows the same rule the rows do; edit either.

```
close > sma(200) and rsi(2) < 10
sma(50) crosses above sma(200)
close > sma(30) @1w and macd crosses above macd.signal
volume > 1.5 * volume(20).avg[1]        multiplier, and [n] = n bars ago
candle(hammer, 3) or candle(any_bull)    pattern within the last 3 bars
auto(break_res)                          scans and alerts only
```

Indicators are named by id (`sma`, `bb`, `macd`, …) with their settings in order; a second output
is written `bb(20, 2).lower`. A timeframe is `@1w` or `on weekly`. One rule set uses only `and` or
only `or`.

## Limits

- **Data** is Yahoo's public chart feed through the local server, cached in `~/Library/Caches/meridian` (set `MERIDIAN_CACHE` to move it). The cache keeps itself under 512 MB and drops series not fetched for two weeks. History goes
  back 7 days for 1-minute bars, 60 days for 5–30 minute bars and about two years for hourly bars.
  US-listed stocks, ETFs, indexes, futures, currencies and crypto pairs work; there are no options,
  fundamentals, filings or news.
- A bar whose close is zero or negative is left out for every instrument (crude oil's negative
  settlement of 20 April 2020 is not in the history): returns, log scales and ratios cannot use
  it. Opens, highs and lows at or below zero are kept for futures, rates and indexes; a zero
  open, high or low on a stock, fund or coin is the provider's blank and is filled from the bar.
- **Alerts and bots run in the browser tab.** Close the tab and they stop. Nothing is sent to a broker.
- Everything you save (layouts, watchlists, drawings, rules, scripts, models) lives in this browser's
  local storage. Use the backup button to keep a copy or move it.
- There is no AI assistant; that needs a model API key and is not wired up.

## Layout

```
server.py            static files, cached price proxy, live fill for futures (/api/bars, /api/batch, /api/search)
web/js/ta.js         indicator math and registry
web/js/auto.js       pivots, trendlines, zones, Fibonacci, candlestick and chart patterns
web/js/chart.js      canvas chart
web/js/data.js       fetch, cache, derived timeframes, higher-timeframe alignment
metrics.py           Prometheus metrics registry and text format    monitoring/  scrape config, alert rules
web/js/static.js     data backend for the shared page: snapshot + live fill in the browser
web/js/coins.js      coins brought up to now from their exchange; coinfeeds.js is the list of pairs (tools/coin_feeds.py)
web/js/stream.js     trades and quotes pushed from Hyperliquid, Coinbase, Kraken and Yahoo (WebSocket)
web/js/status.js     the status line: where the active chart's newest price comes from and how old it is
web/js/calendar.js   US market holidays and 13:00 closes, by rule (the page's copy of server.py's)
tools/proxy_check.py measures whether a Hyperliquid market or a fund's prints are a good live proxy for a future or stock
web/js/markets.js    Markets view: breadth, heat map, sector table, movers
web/js/board.js      its live prices: which feed, and what is known of each symbol
web/js/days.js       which day a price belongs to and the close its change is against (Markets, watchlist)
tools/shared_page.py runs this checkout's page on the published site's data, to try a change before it ships
web/universe.json    stock list with sectors (written by tools/make_universe.py)
tools/snapshot.py    builds the shared site (four tiers, rolling refresh)
tools/screen.mjs     screens every symbol a built site publishes; the daily signals feed
web/js/screen.js     screening row, presets, instant answers (page and build share it)
web/js/conditions.js rule model, evaluator and builder UI      web/js/formula.js  rules as text
web/js/engine.js     backtest engine        web/js/sim.js   rules -> engine glue
web/js/research.js   yearly breakdown, parameter sweep, IS/OOS split audit, Monte Carlo & cost sensitivity
web/js/app.js        shell, panels, toolbar, watchlist, analysis panel
web/js/{scanner,backtest,alerts,studio,lab,seasonality}.js   the other views
```
