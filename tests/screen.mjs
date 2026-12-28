// node tests/screen.mjs — screening every symbol at once (web/js/screen.js, tools/screen.mjs): the
// instant answers must be the ones a scan of the downloaded files gives.
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { PRESETS, presetOf, scanLimit, scanBars, matchAgo, screenRow, screenSymbol, uptoBars, mergeScreens, parseAmount, validFilters, passes, rowObject, localDay, isoDay, finalAfter, atomFeed, SCREEN_KEYS, SCREEN_COLS, AGO_DEPTH, yearBars, staleSyms, csvNum } from '../web/js/screen.js';
import { stats, monthsBack, calendarOf } from '../web/js/markets.js';
import { evalRuleset, requiredTfs, cmp, num, ind } from '../web/js/conditions.js';
import { aggregate, sliceBars } from '../web/js/data.js';
import { calcIndicator } from '../web/js/ta.js';
import { screenSite, nextEntries, loadSignals, parseArgs, readSeries, matchingNow as logCounts } from '../tools/screen.mjs';
import { gzipSync } from 'node:zlib';
import { appendAll } from '../web/js/util.js';
import { dailyBars, check, done } from './fixture.mjs';

const daily = dailyBars(3000, 42, 'TEST');
const same = (a, b) => a.length === b.length && a.every((x, i) => x === b[i] || (x !== x && b[i] !== b[i]));

// ── presets are recognised only when unchanged ──
check('every preset is recognised, also after a round trip through storage', Object.entries(PRESETS).every(([k, f]) => presetOf(f()) === k && presetOf(JSON.parse(JSON.stringify(f()))) === k));
{
  const rs = PRESETS['Oversold bounce — RSI crosses back above 30']();
  rs.conds[0].b.value = 25;
  const rs2 = PRESETS['Golden cross — 50 SMA crosses above 200 SMA'](); rs2.conds[0].a.params.len = 20;
  const rs3 = PRESETS['New 52-week high'](); rs3.conds[0].tf = '1w';
  const rs4 = PRESETS['New 52-week high'](); rs4.conds[0].a.offset = 0; rs4.conds[0].b.mult = 1; rs4.conds[0].tf = '';
  const rs5 = PRESETS['Golden cross — 50 SMA crosses above 200 SMA'](); rs5.mode = 'any'; rs5.conds.push(cmp(ind('rsi', { len: 14 }), 'gt', num(50)));
  check('an edited preset is not one (value, parameter, timeframe, an extra condition)', presetOf(rs) === null && presetOf(rs2) === null && presetOf(rs3) === null && presetOf(rs5) === null);
  check('builder defaults (no offset, a multiplier of 1, the chart timeframe) still count as the preset', presetOf(rs4) === 'New 52-week high');
}

// ── the bars a scan reads: the build cuts them the way the Scanner downloads them ──
{
  const rs = PRESETS['Weekly uptrend, daily pullback (multi-timeframe)'](), tfs = requiredTfs(rs, '1d');
  const { base, byTf } = scanBars(rs, '1d', daily);
  // the page: one batch per timeframe, each the newest scanLimit() daily bars, then derived
  const page = new Map(tfs.map((t) => { const lim = scanLimit(tfs, t), d = { ...daily }; for (const k of ['t', 'o', 'h', 'l', 'c', 'v', 'a']) d[k] = daily[k].slice(-lim); return [t, t === '1d' ? d : aggregate(d, t)]; }));
  check('scan cut: 2,600 daily bars when a weekly condition needs years, 800 otherwise', scanLimit(tfs, '1d') === 2600 && scanLimit(['1d'], '1d') === 800 && scanLimit(['1h'], '1h') === 0 && base.t.length === 2600);
  check('scan cut: the build reads exactly the bars the Scanner downloads, at every timeframe', tfs.every((t) => ['t', 'o', 'h', 'l', 'c', 'v'].every((k) => same(byTf.get(t)[k], page.get(t)[k]))));
}
// ── matching: the shared function is the Scanner's old loop ──
{
  let ok = true, any = 0;
  for (const [name, make] of Object.entries(PRESETS)) {
    const rs = make(), { base, byTf } = scanBars(rs, '1d', daily), { mask } = evalRuleset(rs, base, byTf), n = base.t.length;
    for (const within of [1, 3, 10, 50]) {
      let ago = -1; for (let k = 0; k < within && k < n; k++) if (mask[n - 1 - k]) { ago = k; break; }
      if (matchAgo(rs, base, byTf, within) !== ago) { ok = false; console.log('  differs:', name, within); }
      if (ago >= 0) any++;
    }
  }
  check('bars ago of the latest match: the same as the Scanner loop, for every preset and look-back', ok && any > 0);
  check('too little history is not scanned', matchAgo(PRESETS['New 52-week high'](), sliceBars(daily, 2980), new Map(), 5) === -1);
}

// The page's scan of one symbol, written out here on its own (not screen.js's scanBars / matchAgo):
// the newest scanLimit() daily bars per timeframe, derived timeframes aggregated, the rules
// evaluated, the latest match within `within` bars. What the build publishes must equal this.
// (the 52-week preset looks back one calendar year of the series' own bars, counted here by hand)
const yearCount = (b) => { const T = b.t[b.t.length - 1], d = new Date(T * 1000), from = Date.UTC(d.getUTCFullYear() - 1, d.getUTCMonth(), d.getUTCDate()) / 1000; return b.t[0] > from ? 0 : b.t.filter((x) => x >= from).length; };
const pageScan = (rs0, bars, within) => {
  let rs = rs0;
  if (presetOf(rs0) === 'New 52-week high') { const len = yearCount({ t: bars.t.slice(-800) }); if (!len) return -1; rs = JSON.parse(JSON.stringify(rs0)); rs.conds[0].b.params.len = len; }
  const tfs = requiredTfs(rs, '1d');
  const byTf = new Map(tfs.map((t) => { const lim = scanLimit(tfs, t), d = { ...bars }; for (const k of ['t', 'o', 'h', 'l', 'c', 'v']) d[k] = bars[k].slice(-lim); return [t, t === '1d' ? d : aggregate(d, t)]; }));
  const base = byTf.get('1d'), n = base.t.length; if (n < 30) return -1;
  const { mask } = evalRuleset(rs, base, byTf);
  for (let k = 0; k < within && k < n; k++) if (mask[n - 1 - k]) return k;
  return -1;
};
const matchingNow = (bars) => Object.keys(PRESETS).filter((k) => pageScan(PRESETS[k](), bars, 1) === 0).sort();

// ── the screening row ──
{
  const row = rowObject(screenRow(daily, 123456789)), b = sliceBars(daily, daily.t.length - 800), n = b.t.length, c = b.c[n - 1];
  const rsi = calcIndicator('rsi', b, { len: 14 }).value[n - 1], hi = calcIndicator('donchian', b, { len: yearCount(b) }).upper[n - 1], sma200 = calcIndicator('sma', b, { len: 200 }).value[n - 1];
  check('row: in SCREEN_COLS order, last close and 1-day change', screenRow(daily).length === SCREEN_KEYS.length && row.last === Number(c.toPrecision(6)) && row.chg === Math.round((c / b.c[n - 2] - 1) * 10000) / 100);
  check('row: RSI and SMA distance read the rule builder\'s own indicators; the 52-week high is the highest high of one calendar year of bars', row.rsi === Math.round(rsi * 100) / 100 && row.s200 === Math.round((c / sma200 - 1) * 10000) / 100 && row.hi52 === Math.round((c / hi - 1) * 10000) / 100 && row.hi52 <= 0 && row.lo52 >= 0);
  const eq = { ...daily, meta: { ...daily.meta, type: 'EQUITY' } }, yen = { ...daily, meta: { ...daily.meta, type: 'EQUITY', currency: 'JPY' } };
  check('row: dollar volume from the summary file when given, else from the bars', row.dv === 123456789 && rowObject(screenRow(eq)).dv > 0 && row.vol === b.v[n - 1]);
  // unknown is blank, not zero: an index, a future, a stock in another currency without a rate
  const unknown = [rowObject(screenRow(daily)), rowObject(screenRow(yen)), rowObject(screenRow(eq, 0))];
  check('row: an unknown dollar volume is blank, so it passes no filter (0 would pass every "at most")', unknown.every((r) => r.dv === null) && unknown.every((r) => !passes(r, validFilters([{ k: 'dv', op: 'lte', v: '1M' }])) && !passes(r, validFilters([{ k: 'dv', op: 'gte', v: '0' }]))));
  const rolled = rowObject(screenRow({ ...daily, meta: { ...daily.meta, type: 'FUTURE', prev: { t: daily.t[daily.t.length - 1], c: c / 1.02 } } }));
  check('row: a future on the day it changes contract: change and gap are against its own previous close', rolled.chg === 2 && rolled.gap === Math.round((b.o[n - 1] / (c / 1.02) - 1) * 10000) / 100 && rolled.last === row.last && rolled.w1 === row.w1);
  check('row: gap and ATR', row.gap === Math.round((b.o[n - 1] / b.c[n - 2] - 1) * 10000) / 100 && row.atr > 0 && row.atr < 20);
  const short = sliceBars(daily, daily.t.length - 40), rs = rowObject(screenRow(short));
  check('row: too little history leaves the long values blank, not wrong', rs.s200 === null && rs.y1 === null && rs.hi52 === null && rs.chg !== null && screenRow(sliceBars(daily, daily.t.length - 1)) === null);
}

// ── what the build publishes for a symbol ──
{
  // two series whose newest bar changes which presets match (found by scanning seeds)
  const noonNY = (day) => day * 86400 + 17 * 3600; // 12:00 New York in winter
  let ok = true, differ = 0, hits = 0;
  for (const seed of [5, 41]) {
    const d = dailyBars(1500, seed, 'S' + seed); d.meta = { ...d.meta, type: 'EQUITY' };
    const n = d.t.length, lastDay = Math.floor(d.t[n - 1] / 86400), prevDay = Math.floor(d.t[n - 2] / 86400);
    const during = screenSymbol(d, { now: noonNY(lastDay) }), after = screenSymbol(d, { now: noonNY(lastDay + 1) });
    const full = matchingNow(d), prior = matchingNow(uptoBars(d, n - 1));
    if (full.join() !== prior.join()) differ++;
    hits += full.length + prior.length;
    // on its own day the newest bar is still forming: the bar before it is the finished one, judged on the history up to it
    ok = ok && during.final.day === prevDay && prevDay < lastDay && during.final.hits.slice().sort().join() === prior.join();
    // the next day it is finished
    ok = ok && after.final.day === lastDay && after.final.hits.slice().sort().join() === full.join();
    ok = ok && Object.values(after.ago).every((a) => a >= 0 && a < AGO_DEPTH) && Object.keys(PRESETS).every((k) => (k in after.ago ? after.ago[k] : -1) === pageScan(PRESETS[k](), d, AGO_DEPTH));
    // a copy read from the provider during the session has a half-day bar, whatever today's date is
    const midSession = lastDay * 86400 + 16 * 3600, afterClose = finalAfter(lastDay, 'EQUITY') + 60;
    ok = ok && screenSymbol(d, { now: noonNY(lastDay + 1), fetched: midSession }).final.day === prevDay && screenSymbol(d, { now: noonNY(lastDay + 1), fetched: midSession }).final.hits.slice().sort().join() === prior.join();
    ok = ok && screenSymbol(d, { now: noonNY(lastDay + 1), fetched: afterClose }).final.day === lastDay;
  }
  check('finished bars: the feed reads the newest bar only once its day is over and the copy was read after that session; matches are a scan\'s on the history up to that bar', ok && differ === 2 && hits > 0, `differ ${differ}, hits ${hits}`);
  const D = Date.UTC(2026, 10, 20) / 864e5, S = Date.UTC(2026, 6, 10) / 864e5, iso = (t) => new Date(t * 1000).toISOString().slice(0, 16);
  check('a session is final half an hour after New York\'s close (winter and summer), a coin\'s day at midnight UTC, a future\'s an hour later, a currency\'s at its own midnight',
    iso(finalAfter(D, 'EQUITY')) === '2026-11-20T21:30' && iso(finalAfter(S, 'ETF')) === '2026-07-10T20:30' && iso(finalAfter(D, 'CRYPTOCURRENCY', 'UTC')) === '2026-11-21T00:00' && iso(finalAfter(D, 'FUTURE')) === '2026-11-20T22:30' && iso(finalAfter(S, 'CURRENCY', 'Europe/London')) === '2026-07-10T23:00');
  // a market elsewhere: Tokyo's day starts 14 hours before New York's
  const lastDay = Math.floor(daily.t[daily.t.length - 1] / 86400), tokyo = { ...daily, meta: { ...daily.meta, tz: 'Asia/Tokyo' } };
  check('a market\'s own calendar decides when its day is over (Tokyo is a day ahead of New York in the evening)', localDay('Asia/Tokyo', lastDay * 86400 + 23 * 3600) === lastDay + 1 && localDay('America/New_York', lastDay * 86400 + 23 * 3600) === lastDay && screenSymbol(tokyo, { now: lastDay * 86400 + 23 * 3600 }).final.day === lastDay);
  check('an unknown time zone falls back to New York', localDay('Not/AZone', noonNY(lastDay)) === lastDay && isoDay(0) === '1970-01-01');
}

// ── a 13:00 close: the screen takes the close from the calendar, as the build does ──
{
  const fri = Date.UTC(2026, 10, 27) / 864e5, iso = (t) => new Date(t * 1000).toISOString().slice(0, 16), et = (h, m) => fri * 86400 + (h + 5) * 3600 + m * 60; // New York is UTC-5 that day
  check('short day (Fri 2026-11-27): final half an hour after the 13:00 close, a future an hour later; Christmas Eve and July 3 (2025) too; a holiday (July 3 2026, Thanksgiving) reads as a full day',
    iso(finalAfter(fri, 'EQUITY')) === '2026-11-27T18:30' && iso(finalAfter(fri, 'FUTURE')) === '2026-11-27T19:30' && iso(finalAfter(Date.UTC(2026, 11, 24) / 864e5, 'ETF')) === '2026-12-24T18:30' && iso(finalAfter(Date.UTC(2026, 6, 3) / 864e5, 'EQUITY')) === '2026-07-03T20:30' && iso(finalAfter(Date.UTC(2025, 6, 3) / 864e5, 'EQUITY')) === '2025-07-03T17:30' && iso(finalAfter(fri - 1, 'EQUITY')) === '2026-11-26T21:30');
  // a US stock whose newest bar is that Friday, read in the build's post-close round (13:30 to about 15:30 ET) and not again
  const d = dailyBars(1500, 5, 'SHORT'); d.meta = { ...d.meta, type: 'EQUITY' };
  const shift = fri * 86400 - d.t[d.t.length - 1]; d.t = d.t.map((t) => t + shift);
  const prevDay = Math.floor(d.t[d.t.length - 2] / 86400), sat = et(12, 0) + 86400, mon = et(9, 0) + 3 * 86400;
  const final = (fetched, now) => screenSymbol(d, { now, fetched }).final.day;
  check('short day: a copy read 13:45 ET holds the finished bar, on Saturday and still on Monday morning (the feed used to skip that close until the next session)', final(et(13, 45), sat) === fri && final(et(13, 45), mon) === fri && final(et(15, 20), sat) === fri, `${isoDay(final(et(13, 45), sat))}`);
  check('short day: a copy read before the close had settled does not (13:20 ET), nor one read at noon', final(et(13, 20), sat) === prevDay && final(et(12, 0), sat) === prevDay && prevDay < fri);
}

// ── the 52-week range is a calendar year of bars, so a coin's is a year too ──
{
  // a coin: a bar every day for 700 days; it peaked at 200 between 320 and 290 days ago and closes at 110, its highest in 252 days
  const N = 700, end = Date.UTC(2026, 11, 20) / 1000, t = [], c = [];
  for (let i = 0; i < N; i++) { const ago = N - 1 - i; t.push(end - ago * 86400); c.push(ago >= 290 && ago <= 320 ? 200 : ago === 0 ? 110 : 100 + (i % 7)); }
  const coin = { symbol: 'COIN-USD', tf: '1d', t, o: c, h: c, l: c, c, v: c.map(() => 5e6), meta: { type: 'CRYPTOCURRENCY', tz: 'UTC' } };
  const row = rowObject(screenRow(coin)), sc = screenSymbol(coin, { now: end + 86400 * 2 }), mk = stats({ t, c }), rs = PRESETS['New 52-week high']();
  check('coin: a year of bars is 365 or 366, a stock\'s about 260 weekdays; under a year of history is none', yearBars(coin) === 366 && yearBars(sliceBars(daily, daily.t.length - 800)) === yearCount(sliceBars(daily, daily.t.length - 800)) && yearBars(sliceBars(daily, daily.t.length - 800)) > 255 && yearBars(sliceBars(coin, N - 300)) === 0, `${yearBars(coin)} ${yearBars(sliceBars(daily, daily.t.length - 800))}`);
  check('coin: "From 52w high" is measured over a calendar year, as the Markets view does (252 bars is 36 weeks of a coin)', row.hi52 === -45 && Math.abs(mk.fromHigh - row.hi52) < 1e-9 && row.lo52 === 10, `screen ${row.hi52}, markets ${mk.fromHigh}`);
  check('coin: "New 52-week high" does not match 45% below the year\'s high, in the build\'s answer or a scan of the file', !('New 52-week high' in sc.ago) && matchAgo(rs, sliceBars(coin, N - 800), new Map(), 5) === -1 && pageScan(rs, coin, 5) === -1);
  const top = { ...coin, c: c.map((x, i) => (i === N - 1 ? 201 : x)) }; top.o = top.h = top.l = top.c;
  check('coin: at a real year high both say so', rowObject(screenRow(top)).hi52 === 0 && screenSymbol(top, { now: end + 86400 * 2 }).ago['New 52-week high'] === 0 && matchAgo(rs, top, new Map(), 1) === 0 && rs.conds[0].b.params.len === 252);
  const young = sliceBars(coin, N - 300);
  check('under a year of history: no 52-week figures and no 52-week match (300 daily bars used to pass for a year)', rowObject(screenRow(young)).hi52 === null && rowObject(screenRow(young)).lo52 === null && matchAgo(rs, { ...young, c: young.c.map((x, i) => (i === 299 ? 500 : x)), h: young.h.map((x, i) => (i === 299 ? 500 : x)) }, new Map(), 1) === -1);
  // the rule as typed (252 bars, not the untouched preset) stays what it says
  const typed = PRESETS['New 52-week high'](); typed.conds.push(cmp(ind('rsi', { len: 14 }), 'gt', num(0)));
  check('an edited rule keeps its 252 bars', matchAgo(typed, coin, new Map(), 1) === 0);
}

// ── series that have stopped ──
{
  const lastDay = Math.floor(daily.t[daily.t.length - 1] / 86400), sc = screenSymbol(daily, { now: (lastDay + 2) * 86400 });
  check('row: its last value is the day of the bar it was read from; not a column to show or filter on', SCREEN_KEYS[SCREEN_KEYS.length - 1] === 'day' && SCREEN_KEYS.length === SCREEN_COLS.length + 1 && !SCREEN_COLS.some((c) => c.k === 'day') && rowObject(screenRow(daily)).day === lastDay && sc.day === lastDay && sc.row[sc.row.length - 1] === lastDay && validFilters([{ k: 'day', op: 'gte', v: '1' }]).length === 0);
  const today = 20800, kinds = { ROKU: 'stock|US', TECH: 'stock|US', AAPL: 'stock|US', LAG: 'stock|US', WKND: 'stock|US', FIVE: 'stock|US', '7203.T': 'stock|Tokyo', '6758.T': 'stock|Tokyo', 'BTC-USD': 'coin', LONE: 'stock|Elsewhere', NEW: 'stock|US' };
  const days = new Map(Object.entries({ ROKU: today - 49, TECH: today - 24, AAPL: today, LAG: today - 1, WKND: today - 4, FIVE: today - 8, '7203.T': today - 6, '6758.T': today - 6, 'BTC-USD': today + 2, LONE: today - 30, NEW: null }));
  const got = (o) => [...staleSyms(days, (s) => kinds[s], o)].sort().join();
  check('stale: a series weeks (or eight days) behind its kind is; one session behind, or a long weekend, is not; a market shut as a whole is not; unknown days are never judged', got() === 'FIVE,ROKU,TECH');
  check('stale: a symbol alone in its kind is judged by the day the rows were written', got({ built: today + 2 }) === 'FIVE,LONE,ROKU,TECH' && got({ built: today - 25 }) === 'FIVE,ROKU,TECH');
  check('stale: the allowance can be widened by the caller', got({ slack: 4 + 6 }) === 'ROKU,TECH');
  // a whole market back from Easter (five days from bar to bar) or Golden Week (six): the build has re-read one member, the others follow in later builds
  const reopen = (gap) => [...staleSyms(new Map(Object.entries({ 'SAP.DE': today, 'BMW.DE': today - gap, 'ALV.DE': today - gap, AAPL: today, OLD: today - 8 })), (s) => (s.endsWith('.DE') ? 'stock|XETRA' : 'stock|US'), { built: today })].join();
  check('stale: members of a market reopening after five or six days shut, not yet re-read, have not stopped', reopen(5) === 'OLD' && reopen(6) === 'OLD' && reopen(8) === 'BMW.DE,ALV.DE,OLD', `${reopen(5)} / ${reopen(6)}`);
  { const scr = { generated: today * 86400, cols: ['x', 'day'], rows: { AAA: [1, today], BBB: [1, today - 1], GONE: [1, today - 49], 'TOK.T': [1, today - 6], NEW: [1, null] }, presets: { P: { AAA: 0, BBB: 0, GONE: 0, 'TOK.T': 0, NEW: 1 }, Q: { GONE: 0 } } };
    const n = logCounts(scr, [{ symbol: 'AAA', type: 'EQUITY' }, { symbol: 'BBB', type: 'ETF' }, { symbol: 'GONE', type: 'EQUITY' }, { symbol: 'TOK.T', type: 'EQUITY', mkt: 'Nikkei 225' }]);
    check('build log: "matching now" does not count a series that stopped; a market some days behind as a whole still counts', n.P === 3 && n.Q === 0, JSON.stringify(n)); }
  // screen files: one with the day, one written before it was added (the published one today)
  const f1 = { generated: (today + 2) * 86400, cols: SCREEN_KEYS, rows: { AAPL: SCREEN_KEYS.map((k) => (k === 'day' ? today : 1)), ROKU: SCREEN_KEYS.map((k) => (k === 'day' ? today - 49 : 1)) }, presets: { P: { ROKU: 0, AAPL: 0 } } };
  const oldCols = SCREEN_KEYS.filter((k) => k !== 'day'), f0 = { generated: 5, cols: oldCols, rows: { ROKU: oldCols.map(() => 2), ZZZ: oldCols.map(() => 3) }, presets: { P: { ZZZ: 0 } } };
  const m = mergeScreens([f1, f0]), mOld = mergeScreens([f0]);
  check('merge: each symbol\'s bar day is carried; a file written before rows had one reads as unknown and judges nothing, without an error', m.days().get('ROKU') === today - 49 && m.days().get('ZZZ') === null && m.row('ZZZ').day === null && m.row('ZZZ').gap === 3 && [...staleSyms(m.days(), () => 'stock|US', { built: Math.floor(m.generated / 86400) })].join() === 'ROKU' && staleSyms(mOld.days(), () => 'k', { built: 99999 }).size === 0 && mOld.ago('P', 'ZZZ') === 0);
  check('CSV numbers: four decimals, but a price too small for that keeps its digits (a coin at 0.0000071 was written as 0)', csvNum(0.00000712345) === 0.000007123 && csvNum(12.345678) === 12.3457 && csvNum(0.05) === 0.05 && csvNum(0) === 0 && csvNum(-0.0000449) === -0.0000449 && csvNum('AAA') === 'AAA' && csvNum(null) === null);
}

// ── several sites' files -> one view ──
{
  const f1 = { generated: 10, cols: SCREEN_KEYS, rows: { A: SCREEN_KEYS.map((_, i) => i), B: SCREEN_KEYS.map(() => 1) }, presets: { P: { A: 0 }, Q: { B: 2 } } };
  const order = [...SCREEN_KEYS].reverse();
  const f2 = { generated: 20, cols: order, rows: { A: order.map(() => 99), C: order.map((k) => (k === 'rsi' ? 25 : 7)) }, presets: { P: { C: 1, A: 5 } } };
  const m = mergeScreens([f1, f2, null]);
  check('merge: the first site wins a symbol both have; columns are matched by name', m.row('A').rsi === SCREEN_KEYS.indexOf('rsi') && m.row('C').rsi === 25 && m.row('C').last === 7 && m.row('Z') === null && m.size === 3);
  check('merge: preset matches are combined', m.ago('P', 'A') === 0 && m.ago('P', 'C') === 1 && m.ago('Q', 'B') === 2 && m.ago('P', 'B') === undefined && m.has('P') && !m.has('R'));
  check('merge: the build time shown for an answer drawn from several sites is the oldest of them', m.generated === 20 && m.oldest === 10 && mergeScreens([f2]).oldest === 20 && mergeScreens([]).oldest === 0);
}

// ── filters ──
check('filter values: plain numbers, exponents, K/M/B, signs, commas and dollar signs', parseAmount('10M') === 1e7 && parseAmount('1.5k') === 1500 && parseAmount('-3') === -3 && parseAmount('2,500,000') === 2.5e6 && parseAmount('$5B') === 5e9 && parseAmount('.5') === 0.5 && parseAmount('1e3') === 1000 && parseAmount('2.5E-1') === 0.25 && Number.isNaN(parseAmount('abc')) && Number.isNaN(parseAmount('')) && Number.isNaN(parseAmount(null)) && Number.isNaN(parseAmount('e3')));
{
  const fs = validFilters([{ k: 'rsi', op: 'lte', v: '30' }, { k: 'dv', op: 'gte', v: '10M' }, { k: 'nope', op: 'gte', v: 1 }, { k: 'rsi', op: 'eq', v: 1 }, { k: 'rsi', op: 'gte', v: '' }]);
  check('filters: unknown fields, operators and blank values are dropped', fs.length === 2);
  check('filters: every one must pass, and a blank value passes none', passes({ rsi: 28, dv: 2e7 }, fs) && !passes({ rsi: 31, dv: 2e7 }, fs) && !passes({ rsi: 28, dv: 5e6 }, fs) && !passes({ rsi: null, dv: 2e7 }, fs) && !passes(null, fs) && passes({ rsi: 30, dv: 1e7 }, fs));
}

// ── the build step, on a small site ──
const dir = mkdtempSync(join(tmpdir(), 'meridian-screen-'));
try {
  const bars = {};
  const site = (name, syms) => {
    const out = join(dir, name); mkdirSync(join(out, 'data', '1d'), { recursive: true });
    const cat = { symbols: [], file: {} }, pack = { s: {} };
    for (const [sym, opts] of Object.entries(syms)) {
      if (opts.raw) { cat.symbols.push(opts.raw); continue; }
      const d = dailyBars(opts.n || 1500, opts.seed, sym); d.meta = { ...d.meta, tz: opts.tz || 'America/New_York', type: opts.type || 'EQUITY' };
      if (opts.shift) d.t = d.t.map((t) => t + opts.shift * 86400);
      if (opts.fetched) d.fetched = opts.fetched(d);
      if (opts.scale) for (const k of ['o', 'h', 'l', 'c']) d[k] = d[k].map((x) => x * opts.scale);
      bars[sym] = d;
      cat.symbols.push({ symbol: sym, tfs: opts.tfs || ['1d'], type: opts.type || 'EQUITY', ...(opts.mkt ? { mkt: opts.mkt, cur: 'JPY' } : {}) });
      cat.file[sym] = sym.replace(/[^A-Za-z0-9._-]/g, '_');
      if (!opts.tfs || opts.tfs.includes('1d')) writeFileSync(join(out, 'data', '1d', cat.file[sym] + (opts.gz ? '.json.gz' : '.json')), opts.gz ? gzipSync(JSON.stringify(d)) : JSON.stringify(d));
      pack.s[sym] = { dv: opts.dv || 0 };
    }
    writeFileSync(join(out, 'data', 'catalog.json'), JSON.stringify(cat));
    writeFileSync(join(out, 'data', 'stamp.json'), JSON.stringify({ generated: 1234 }));
    writeFileSync(join(out, 'data', 'pack.json'), JSON.stringify(pack));
    return out;
  };
  const lastDay = Math.floor(dailyBars(1500, 1).t[1499] / 86400);
  const now = (lastDay + 2) * 86400 + 17 * 3600;   // two days after the fixtures' last bar
  const US = ['AAA', 'BBB', 'CCC', 'DDD'];
  const main = site('main', {
    AAA: { seed: 1, dv: 5e6, gz: true }, BBB: { seed: 2, dv: 9e7, type: 'ETF' }, CCC: { seed: 41, dv: 3e6 }, DDD: { seed: 5, dv: 2e6, gz: true },
    HOUR: { seed: 3, tfs: ['1h'] }, '7203.T': { seed: 4, mkt: 'Nikkei 225', tz: 'Asia/Tokyo', shift: 1 }, BAD: { seed: 7 },
    STRAY: { seed: 12, shift: 1 },                                        // one US symbol with a bar a day later than the rest
    HALF: { seed: 6, fetched: (d) => Math.floor(d.t[1499] / 86400) * 86400 + 16 * 3600 }, // last read at 11:00 New York on its newest day
    NOTFS: { raw: { symbol: 'NOTFS', type: 'EQUITY' } },                  // a damaged catalog entry
    'SHIB-USD': { seed: 8, type: 'CRYPTOCURRENCY', tz: 'UTC', scale: 1e-8 }, 'BTC-USD': { seed: 9, type: 'CRYPTOCURRENCY', tz: 'UTC' }, // the page scans the first itself
  });
  writeFileSync(join(main, 'data', '1d', 'BAD.json'), '{not json');
  const r = screenSite(main, now), screened = Object.keys(r.screen.rows).sort().join();
  check('build: compressed (.json.gz) and plain files are both read', readSeries(join(main, 'data', '1d'), 'AAA').c.length === 1500 && readSeries(join(main, 'data', '1d'), 'BBB').c.length === 1500);
  check('build: every symbol with daily history here is screened, but for a coin whose closes have one figure; an unreadable file or a damaged catalog entry is passed over, not fatal', screened === '7203.T,AAA,BBB,BTC-USD,CCC,DDD,HALF,STRAY' && r.failed === 1 && r.screen.rows.AAA.length === SCREEN_KEYS.length && r.screen.generated === 1234, `${screened} failed ${r.failed}`);
  check('build: each row ends with the day of its newest bar (a series that stopped is told from a current one by it)', r.screen.cols[r.screen.cols.length - 1] === 'day' && r.screen.rows.AAA[SCREEN_KEYS.indexOf('day')] === lastDay && r.screen.rows.STRAY[SCREEN_KEYS.indexOf('day')] === lastDay + 1);
  check('build: dollar volume comes from the summary file, and presets are listed by name', r.screen.rows.BBB[SCREEN_KEYS.indexOf('dv')] === 9e7 && Object.keys(r.screen.presets).join() === Object.keys(PRESETS).join() && r.screen.cols.join() === SCREEN_KEYS.join());
  // A. every symbol x preset, both directions: what is published (or absent) is what a scan of that file gives
  let pairs = 0, nowHits = 0; const diff = [];
  for (const name of Object.keys(PRESETS)) for (const s of [...US, '7203.T', 'STRAY', 'HALF']) {
    const want = pageScan(PRESETS[name](), bars[s], AGO_DEPTH), got = s in r.screen.presets[name] ? r.screen.presets[name][s] : -1;
    pairs++; if (want === 0) nowHits++; if (want !== got) diff.push(`${s}/${name.slice(0, 14)}: scan ${want}, published ${got}`);
  }
  check('build: for every symbol and preset the published answer, or its absence, is what a scan of the file gives', diff.length === 0 && nowHits >= 4 && pairs === 70, `${pairs} pairs, ${nowHits} matching now; ${diff.slice(0, 3).join(' | ')}`);
  // B. the feed's session and its matches
  let hits = 0; const wrong = [];
  for (const name of Object.keys(PRESETS)) {
    const want = US.filter((s) => pageScan(PRESETS[name](), bars[s], 1) === 0).sort(), got = [...(r.screen.final.presets[name] || [])].sort();
    hits += want.length; if (want.join() !== got.join()) wrong.push(`${name.slice(0, 14)}: scan [${want}], feed [${got}]`);
  }
  check('build: the feed\'s session is the finished day most US stocks are on: one symbol a day ahead, or a market abroad, does not move it', r.screen.final.date === isoDay(lastDay));
  check('build: the session\'s matches are what a scan finds on each US symbol\'s finished bar; a symbol on another day, or last read mid-session, is left out', wrong.length === 0 && hits >= 4 && !Object.values(r.screen.final.presets).flat().some((s) => ['7203.T', 'STRAY', 'HALF'].includes(s)), `${hits} hits; ${wrong.slice(0, 3).join(' | ')}`);
  check('build: within a preset the feed lists the most traded first', r.screen.final.presets['Testing an auto support zone'].join() === 'CCC' && (() => { const all = mergeScreens([r.screen]); return Object.values(r.screen.final.presets).every((l) => l.every((s, i) => i === 0 || (all.row(l[i - 1]).dv || 0) >= (all.row(s).dv || 0))); })());

  // the feed: an entry once every site has screened the same close
  const date = r.screen.final.date, other = { cols: SCREEN_KEYS, rows: { ZZZ: SCREEN_KEYS.map((k) => (k === 'dv' ? 1e9 : 1)) }, final: { date, presets: { 'New 52-week high': ['ZZZ'] } } };
  const mine = { ...r.screen, final: { date, presets: { 'New 52-week high': ['AAA', 'BBB'] } } };
  const waiting = nextEntries([], mine, [{ ...other, final: { ...other.final, date: '2001-01-01' } }], now), unread = nextEntries([], mine, [null], now);
  check('feed: waits while the data site has not screened the same close (or cannot be read), remembering what this site had', !waiting.added && waiting.entries.length === 0 && waiting.waiting === date && !unread.added && waiting.pending.date === date && waiting.pending.presets['New 52-week high'].join() === 'BBB,AAA');
  const one = nextEntries([{ date: '2001-01-01', added: 1, presets: {} }], mine, [other], now);
  check('feed: then adds that session once, newest first, the most traded symbols first across sites', one.added && one.entries.length === 2 && one.entries[0].date === date && one.entries[0].presets['New 52-week high'].join() === 'ZZZ,BBB,AAA' && one.entries[0].added === Math.floor(now) && one.pending === null);
  const again = nextEntries(one.entries, mine, [other], now + 600);
  check('feed: a session already there is not added again, and is left alone while nothing changed; at most 30 are kept', !again.added && again.entries === one.entries && nextEntries(Array.from({ length: 40 }, (_, i) => ({ date: `2000-01-${String(i % 28 + 1).padStart(2, '0')}`, added: 1, presets: {} })), mine, [], now).entries.length === 30);
  const late = nextEntries(one.entries, { ...mine, final: { date, presets: { 'New 52-week high': ['AAA', 'BBB', 'CCC'] } } }, [other], now + 900);
  check('feed: while a session is still the newest, its entry follows the data (a series refreshed late): same place and "added" time, "updated" moves', !late.added && late.entries.length === 2 && late.entries[0].date === date && late.entries[0].added === Math.floor(now) && late.entries[0].updated === Math.floor(now + 900) && late.entries[0].presets['New 52-week high'].includes('CCC'));
  check('feed: an older session reported by a site (it fell behind) changes nothing', (() => { const x = nextEntries(one.entries, { ...mine, final: { date: '2000-12-31', presets: {} } }, [{ ...other, final: { date: '2000-12-31', presets: {} } }], now); return !x.added && x.entries === one.entries; })());
  // a session the sites never agreed on is not skipped: it is added from this site alone when the next one arrives
  const next = '2099-01-02', moved = nextEntries(one.entries.slice(1), { ...mine, final: { date: next, presets: { 'New 52-week high': ['DDD'] } } }, [{ ...other, final: { date: next, presets: {} } }], now + 86400, waiting.pending);
  check('feed: a session the sites never agreed on is added from this site alone, marked, when the next one arrives', moved.added && moved.entries[0].date === next && moved.entries[1].date === date && moved.entries[1].partial === true && moved.entries[1].presets['New 52-week high'].join() === 'BBB,AAA' && moved.entries[2].date === '2001-01-01' && moved.pending === null);
  check('feed: a pending session that did get its entry is not added twice', nextEntries(one.entries, { ...mine, final: { date: next, presets: {} } }, [{ ...other, final: { date: next, presets: {} } }], now + 86400, waiting.pending).entries.filter((e) => e.date === date).length === 1);
  const xml = atomFeed([{ date: '2026-11-20', added: 1795000000, updated: 1795003600, presets: { 'New 52-week high': ['A&B', '<X>'], 'Golden cross — 50 SMA crosses above 200 SMA': ['GC'] } }, { date: '2026-11-19', added: 1794900000, presets: {}, partial: true }], 'https://example.org/m/');
  check('feed: Atom, one entry per session with its own id, everything escaped, the time of the last change, a partial session marked', xml.startsWith('<?xml') && (xml.match(/<entry>/g) || []).length === 2 && xml.includes('<id>https://example.org/m/signals.xml#2026-11-20</id>') && xml.includes('A&amp;amp;B') && !xml.includes('<X>') && xml.includes('3 matches') && xml.includes('No preset matched') && xml.includes('#/chart/GC/1d') && xml.includes(`<updated>${new Date(1795003600e3).toISOString().replace('.000Z', 'Z')}</updated>`) && xml.includes('(main site only)'));
  // the feed's history: from the previous build's files, else the published site; an unreadable site must not become an empty feed
  mkdirSync(join(dir, 'prev', 'data'), { recursive: true }); writeFileSync(join(dir, 'prev', 'data', 'signals.json'), JSON.stringify({ entries: [{ date: 'x' }], pending: { date: 'y' } }));
  const calls = [];
  const fromPrev = await loadSignals({ prev: join(dir, 'prev'), site: 'https://s/', now: 5 }, async () => { calls.push(1); return {}; });
  const none = await loadSignals({ prev: join(dir, 'nothing'), site: 'https://s/', now: 5 }, async () => { throw new Error('HTTP 404 for x'); });
  const fromSite = await loadSignals({ prev: null, site: 'https://s/', now: 5 }, async (u) => ({ entries: [{ date: u }] }));
  let threw = '', tries = 0; try { await loadSignals({ prev: null, site: 'https://s/', now: 5 }, async () => { tries++; throw new Error('HTTP 503 for x'); }); } catch (e) { threw = e.message; }
  check('feed history: the previous build\'s file first; none yet is an empty feed; a site that cannot be read is an error after three tries, never an empty feed', fromPrev.entries[0].date === 'x' && fromPrev.pending.date === 'y' && calls.length === 0 && none.entries.length === 0 && fromSite.entries[0].date.startsWith('https://s/data/signals.json') && tries === 3 && /could not be read/.test(threw) && (await loadSignals({ prev: null, site: null, now: 5 })).entries.length === 0);
  check('arguments: part, previous build, site and data site', JSON.stringify(parseArgs(['_x', '--part=main', '--prev=p', '--shard=https://d/', '--site=https://s/', '--now=5'])) === JSON.stringify({ out: '_x', part: 'main', prev: 'p', site: 'https://s/', shard: 'https://d/', now: 5 }));
} finally { rmSync(dir, { recursive: true, force: true }); }
// the Scanner's panel is put together with appendAll: nothing-to-show entries are left out
{
  const got = [], el = { append: (...xs) => got.push(...xs) };
  appendAll(el, 'a', null, false, ['b', [null, 'c']], undefined, 0);
  check('appendAll leaves out null, false and undefined (DOM append would write "null"), keeps 0 and nested entries', got.join() === 'a,b,c,0');
}

// ── the Scanner itself, mounted on a stand-in page with a server behind it: a series that stopped is left out ──
{
  class Txt { constructor(t) { this.nodeType = 3; this.textContent = t; } }
  class El {
    constructor(tag) { this.nodeType = 1; this.tag = tag; this.kids = []; this.style = {}; this.dataset = {}; this.listeners = {}; this.className = ''; this.classList = { contains: () => false, add() {}, remove() {}, toggle() {} }; }
    append(...k) { for (const x of k) this.kids.push(typeof x === 'string' ? new Txt(x) : x); }
    appendChild(x) { this.append(x); return x; }
    addEventListener(n, f) { (this.listeners[n] ||= []).push(f); }
    click() { for (const f of this.listeners.click || []) f({ target: this }); }
    setAttribute() {} remove() {}
    get firstChild() { return this.kids[0] || null; }
    removeChild(x) { this.kids = this.kids.filter((k) => k !== x); }
    set textContent(v) { this.kids = v === '' ? [] : [new Txt(String(v))]; }
    get textContent() { return this.kids.map((k) => k.textContent).join(''); }
    all(out = []) { for (const k of this.kids) if (k instanceof El) { out.push(k); k.all(out); } return out; }
    querySelectorAll(sel) { return this.all().filter((e) => (sel[0] === '.' ? e.className.split(' ').includes(sel.slice(1)) : e.tag === sel)); }
    querySelector(sel) { return this.querySelectorAll(sel)[0] || null; }
  }
  const mem = new Map();
  globalThis.document = { createElement: (t) => new El(t), createTextNode: (t) => new Txt(String(t)), documentElement: new El('html'), body: new El('body'), addEventListener() {}, hidden: false };
  globalThis.localStorage = { getItem: (k) => (mem.has(k) ? mem.get(k) : null), setItem: (k, v) => mem.set(k, String(v)), removeItem: (k) => mem.delete(k) };
  globalThis.window = globalThis; globalThis.addEventListener = () => {};
  // five current series on three calendars, one that ended seven weeks ago, and a coin priced far below a cent
  const end = Date.UTC(2026, 11, 24) / 1000;
  const mk = (sym, seed, last, meta) => { const d = dailyBars(900, seed, sym), sh = last - d.t[899]; d.t = d.t.map((t) => t + sh); d.meta = { name: sym, type: 'EQUITY', exchange: 'NYSE', currency: 'USD', tz: 'America/New_York', ...meta }; return d; };
  const series = { AAA: mk('AAA', 1, end), BBB: mk('BBB', 2, end, { exchange: 'NasdaqGS' }), CCC: mk('CCC', 3, end - 86400), GONE: mk('GONE', 4, end - 49 * 86400), 'TOK.T': mk('TOK.T', 5, end - 6 * 86400, { exchange: 'Tokyo' }), 'SHIB-USD': mk('SHIB-USD', 6, end, { type: 'CRYPTOCURRENCY', exchange: 'CCC' }) };
  for (const k of ['o', 'h', 'l', 'c']) series['SHIB-USD'][k] = series['SHIB-USD'][k].map((x) => x * 1e-7);
  const realNow = Date.now; Date.now = () => (end + 4 * 86400) * 1000; // (a very cheap coin's bars are read from its exchange as far back from now as one request reaches)
  const realFetch = globalThis.fetch, RealBlob = globalThis.Blob, realUrl = [URL.createObjectURL, URL.revokeObjectURL];
  globalThis.fetch = async (url) => {
    const u = decodeURIComponent(String(url)); let b = {};
    if (u.includes('api/health')) b = { ok: true }; else if (u.includes('universe.json')) b = { sectors: [], stocks: {} };
    else if (u.includes('exchange.coinbase.com')) { if (!u.includes('/SHIB-USD/')) return { ok: false, status: 503, json: async () => ({}) }; const d = series['SHIB-USD']; // (it has the candles of this one only)
      b = d.t.map((t, i) => [t, d.l[i], d.h[i], d.o[i], d.c[i], 1]).filter((r) => r[0] * 1000 >= Date.parse(new URL(u).searchParams.get('start'))).reverse(); }
    else if (u.includes('/api/batch')) { const syms = /symbols=([^&]*)/.exec(u)[1].split(','); b = { bars: Object.fromEntries(syms.filter((x) => series[x]).map((x) => [x, series[x]])), errors: {} }; }
    return { ok: true, status: 200, json: async () => b };
  };
  let csv = '';
  globalThis.Blob = class extends RealBlob { constructor(parts, o) { super(parts, o); csv = parts.join(''); } };
  URL.createObjectURL = () => 'blob:x'; URL.revokeObjectURL = () => {};
  const wait = (ms) => new Promise((r) => setTimeout(r, ms));
  const { api } = await import('../web/js/api.js'), scanner = await import('../web/js/scanner.js'), { price } = await import('../web/js/conditions.js');
  api.watchlists = () => ({ L: Object.keys(series) });
  const scan = async (cfg) => {
    localStorage.setItem('meridian.scan.cfg', JSON.stringify({ tf: '1d', universe: 'Watchlist: L', within: 1, filters: [], rs: { mode: 'all', conds: [] }, ...cfg }));
    const root = new El('div'); scanner.mount(root);
    await wait(60);
    root.querySelectorAll('button').find((b) => b.textContent === 'Run scan').click();
    for (let k = 0; k < 100 && !/match(es)? in /.test(root.textContent); k++) await wait(20);
    const tbl = root.querySelector('table');
    return { root, text: root.textContent, syms: tbl ? tbl.querySelectorAll('tr').slice(1).map((tr) => tr.kids[0].textContent).sort().join() : '' };
  };
  const anyClose = { mode: 'all', conds: [cmp(price('close'), 'gt', num(0))] }, kept = 'AAA,BBB,CCC,SHIB-USD,TOK.T';
  const byFilter = await scan({ filters: [{ k: 'chg', op: 'gte', v: '-100' }] });
  check('Scanner: a filter does not read a bar seven weeks old as today\'s; the symbol is left out and named, a market a few days behind as a whole is kept', byFilter.syms === kept && /5 matches in 6 symbols · 1 left out \(series stopped\)/.test(byFilter.text) && /stopped some sessions ago: GONE/.test(byFilter.text), byFilter.syms);
  byFilter.root.querySelectorAll('button').find((b) => b.textContent === 'Export CSV').click();
  const shib = (csv.split('\n').find((l) => l.startsWith('SHIB-USD,')) || '').split(',')[1];
  check('Scanner: the exported price of a coin far below a cent is its price, not 0', Number(shib) > 0 && Math.abs(Number(shib) / series['SHIB-USD'].c[899] - 1) < 1e-3, shib);
  const byRule = await scan({ rs: anyClose }), weekly = await scan({ tf: '1w', rs: anyClose });
  check('Scanner: conditions scanned from downloaded history do not report it as matching now, on daily or weekly bars', byRule.syms === kept && /1 left out/.test(byRule.text) && weekly.syms === kept && /1 left out/.test(weekly.text), `${byRule.syms} / ${weekly.syms}`);
  const both = await scan({ rs: anyClose, filters: [{ k: 'last', op: 'gte', v: '0' }] });
  check('Scanner: filters and conditions together', both.syms === kept && /stopped some sessions ago: GONE/.test(both.text), both.syms);
  // weekly and monthly bars are dated at their start: a series nine days gone is in last week's bar, one seven weeks gone in last month's
  series.GONE9 = mk('GONE9', 7, end - 9 * 86400);
  const wk = await scan({ tf: '1w', rs: anyClose }), mo = await scan({ tf: '1mo', rs: anyClose });
  check('Scanner: a weekly scan leaves out a series that stopped nine days ago, a monthly one a series that stopped seven weeks ago (judged by their daily bars)', wk.syms === kept && mo.syms === kept && /2 left out/.test(wk.text) && /2 left out/.test(mo.text) && /stopped some sessions ago: (GONE, GONE9|GONE9, GONE)/.test(mo.text), `${wk.syms} / ${mo.syms}`);
  delete series.GONE9;
  // a condition's own timeframe counts only when it is above the scan's: the column says which bars the value is from
  const heads = async (tf, c) => (await scan({ tf, rs: { mode: 'all', conds: [c] } })).root.querySelectorAll('th').map((th) => th.textContent.replace(/ [▾▴]$/, '')).join('|');
  const hLow = await heads('1d', cmp(price('close'), 'gt', num(0), '1h')), hHigh = await heads('1d', cmp(price('close'), 'gt', num(0), '1w')), hSame = await heads('1w', cmp(price('close'), 'gt', num(0), '1d'));
  const tagged = (hd) => hd.split('|').filter((x) => / (1h|D|W|M)$/.test(x)).join();
  check('Scanner: a value column is tagged with a timeframe only when the condition really reads a higher one', tagged(hLow) === '' && tagged(hSame) === '' && tagged(hHigh).endsWith(' W') && !tagged(hHigh).includes(','), `${hLow} / ${hHigh} / ${hSame}`);
  { const ng = mk('NG=F', 8, end, { type: 'FUTURE', exchange: 'NY Mercantile' }), c = ng.c; c[898] = 3.444; c[899] = 2.991; ng.meta.prev = { t: end, c: 3.125 }; series['NG=F'] = ng;
    const row = async (cfg) => (await scan({ rs: anyClose, ...cfg })).root.querySelector('table').querySelectorAll('tr').find((tr) => tr.kids[0].textContent === 'NG=F').textContent, day = await row({}), week = await row({ tf: '1w' });
    check('Scanner: a future on the day it changes contract shows the new contract\'s own change; its week is measured as ever', day.includes('-4.29%') && !week.includes('-4.29%'), `${day} / ${week}`);
    delete series['NG=F']; }
  series['BONK-USD'] = { ...series['SHIB-USD'], symbol: 'BONK-USD' };
  const rule = await scan({ rs: anyClose }), filter = await scan({ filters: [{ k: 'chg', op: 'gte', v: '-100' }] }); delete series['BONK-USD'];
  check('Scanner: a very cheap coin whose exchange does not answer is not judged by prices of one figure, and is named', [rule, filter].every((r) => r.syms === kept && /1 had no data/.test(r.text) && /No data for: BONK-USD/.test(r.text)), `${rule.syms} / ${filter.syms} / ${filter.text.slice(-300)}`);
  delete series.GONE;
  const clean = await scan({ filters: [{ k: 'chg', op: 'gte', v: '-100' }] });
  check('Scanner: with nothing stopped, nothing is said about it', clean.syms === kept && !/left out|stopped/i.test(clean.text));
  Date.now = realNow; globalThis.fetch = realFetch; globalThis.Blob = RealBlob; [URL.createObjectURL, URL.revokeObjectURL] = realUrl;
}
done('screen');
