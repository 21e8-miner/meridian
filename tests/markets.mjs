// node tests/markets.mjs — the Markets view's arithmetic: period changes by calendar, breadth,
// the treemap layout and tile colors. (Pack parity with tools/snapshot.py is in tests/parity.mjs.)
import { stats, monthsBack, median, breadth, treemap, tileRgb, packFromBars, decodePack, calendarOf, markOld, tileName, weighted } from '../web/js/markets.js';
import { seasonTable } from '../web/js/seasonality.js';
import { prevClose } from '../web/js/util.js';
import { dailyBars, check, done } from './fixture.mjs';

const D = 86400, day = (y, m, d) => Date.UTC(y, m - 1, d) / 1000;
// weekdays from 2025-06-02 to 2026-11-13, skipping two holidays; close = 100 + bar index
const t = [], c = [];
for (let x = day(2025, 6, 2); x <= day(2026, 11, 13); x += D) {
  const wd = new Date(x * 1000).getUTCDay();
  if (wd === 0 || wd === 6 || x === day(2026, 11, 6) || x === day(2025, 12, 31)) continue;
  t.push(x); c.push(100 + t.length - 1);
}
const at = (y, m, d) => c[t.indexOf(day(y, m, d))], n = c.length, last = c[n - 1];
const pk = (tt, cc) => { const k = tt.findIndex((x) => x >= tt[tt.length - 1] - 375 * D); return { t: tt.slice(k), c: cc.slice(k), dv: 1e6 }; };
const s = stats(pk(t, c)), near = (a, b) => Math.abs(a - b) < 1e-9;
check('1 day: against the bar before', near(s.chg['1D'], (last / c[n - 2] - 1) * 100));
check('1 week: the close seven calendar days back, or the last one before it (a holiday)', near(s.chg['1W'], (last / at(2026, 11, 5) - 1) * 100));
check('1 month: same day a month back, or the session before a weekend', near(s.chg['1M'], (last / at(2026, 10, 13) - 1) * 100));
check('3 and 6 months', near(s.chg['3M'], (last / at(2026, 8, 13) - 1) * 100) && near(s.chg['6M'], (last / at(2026, 5, 13) - 1) * 100));
check('year to date: from the last close of the previous year', near(s.chg.YTD, (last / at(2025, 12, 30) - 1) * 100));
check('1 year', near(s.chg['1Y'], (last / at(2025, 11, 13) - 1) * 100));
check('month ends clamp: a month before March 31 is the end of February', monthsBack(day(2026, 3, 31), 1) === day(2026, 2, 28) && monthsBack(day(2024, 3, 31), 1) === day(2024, 2, 29) && monthsBack(day(2026, 1, 15), 3) === day(2025, 10, 15) && monthsBack(day(2026, 11, 13), 12) === day(2025, 11, 13));
check('a rising series is above both averages and at its 52-week closing high', s.above50 === true && s.above200 === true && s.atHigh && !s.atLow && near(s.fromHigh, 0));
{ const f = stats(pk(t, c.map((x) => 1000 - x))); check('a falling series: below both, at its low', f.above50 === false && f.above200 === false && f.atLow && !f.atHigh && f.fromHigh < 0); }
{ const sh = stats({ t: t.slice(-30), c: c.slice(-30), dv: 5 }); check('short history: long periods and averages are blank, not wrong', sh.chg['1Y'] !== sh.chg['1Y'] && sh.chg['3M'] !== sh.chg['3M'] && sh.chg['1W'] === sh.chg['1W'] && sh.above50 === null && sh.above200 === null && !sh.atHigh && sh.fromHigh !== sh.fromHigh); }
{ const one = stats({ t: [day(2026, 11, 13)], c: [5], dv: 0 }); check('a single bar gives no changes', Object.values(one.chg).every((x) => x !== x)); }
// seven-day instruments use the same calendar rules
{ const tt = [], cc = []; for (let x = day(2025, 10, 1); x <= day(2026, 11, 15); x += D) { tt.push(x); cc.push(50 + tt.length); } const z = stats(pk(tt, cc)); check('every-day series: 1 week is seven bars', near(z.chg['1W'], (cc[cc.length - 1] / cc[cc.length - 8] - 1) * 100) && near(z.chg['1Y'], (cc[cc.length - 1] / cc[tt.indexOf(day(2025, 11, 15))] - 1) * 100)); }

check('median', median([3, 1, 2]) === 2 && median([4, 1, 2, 3]) === 2.5 && median([NaN, 5]) === 5 && median([]) !== median([]));
{ const rows = [1, -2, 0, NaN, 4].map((x, i) => ({ s: { chg: { '1D': x }, above50: i < 2 ? true : i === 2 ? false : null, above200: null, atHigh: i === 4, atLow: false } })), b = breadth(rows, '1D');
  check('breadth: a row can be left out of the period (not read yet this session)', breadth(rows, '1D', (r) => (r.s.atHigh ? NaN : r.s.chg['1D'])).n === 3);
  check('breadth counts only what has a value', b.n === 4 && b.up === 2 && b.down === 1 && b.median === 0.5 && near(b.above50, (2 / 3) * 100) && b.above200 !== b.above200 && b.highs === 1 && b.lows === 0); }

// treemap: areas in proportion, inside the box, no overlaps, nothing lost
{ const items = [50, 30, 12, 5, 2, 1, 0.4, 0, 20, 8].map((v, i) => ({ v, i })), W = 640, H = 380, r = treemap(items, 10, 20, W, H), tot = items.reduce((q, it) => q + it.v, 0);
  check('treemap: one tile per positive item', r.length === 9);
  check('treemap: area is proportional to value', r.every((b) => Math.abs((b.w * b.h) / (W * H) - b.item.v / tot) < 1e-9));
  check('treemap: tiles stay inside the box', r.every((b) => b.x >= 10 - 1e-9 && b.y >= 20 - 1e-9 && b.x + b.w <= 10 + W + 1e-6 && b.y + b.h <= 20 + H + 1e-6));
  let overlap = false; for (let a = 0; a < r.length; a++) for (let b = a + 1; b < r.length; b++) { const p = r[a], q = r[b]; if (Math.min(p.x + p.w, q.x + q.w) - Math.max(p.x, q.x) > 1e-6 && Math.min(p.y + p.h, q.y + q.h) - Math.max(p.y, q.y) > 1e-6) overlap = true; }
  check('treemap: tiles do not overlap', !overlap);
  const eq = treemap(Array.from({ length: 12 }, () => ({ v: 1 })), 0, 0, 400, 300); check('treemap: equal items come out near square', eq.every((b) => Math.max(b.w / b.h, b.h / b.w) < 1.6));
  check('treemap: empty and degenerate inputs', treemap([], 0, 0, 10, 10).length === 0 && treemap([{ v: 1 }], 0, 0, 0, 10).length === 0); }

{ const mid = [40, 50, 60], up = [0, 200, 100], dn = [220, 80, 70];
  check('tile color: no change and no data are the neutral gray', String(tileRgb(0, 3, mid, up, dn)) === String(mid) && String(tileRgb(NaN, 3, mid, up, dn)) === String(mid));
  check('tile color: full color at and beyond the scale', String(tileRgb(3, 3, mid, up, dn)) === String(up) && String(tileRgb(99, 3, mid, up, dn)) === String(up) && String(tileRgb(-3, 3, mid, up, dn)) === String(dn));
  const a = tileRgb(1, 3, mid, up, dn), b = tileRgb(2, 3, mid, up, dn); check('tile color: deepens with the size of the move', a[1] > mid[1] && b[1] > a[1] && b[1] < up[1]); }

// the pack is the tail of the bars
{ const b = dailyBars(900); b.meta.type = 'EQUITY'; const p = packFromBars(b), n9 = b.t.length; let sum = 0; for (let i = n9 - 21; i < n9 - 1; i++) sum += b.c[i] * b.v[i];
  check('pack: about a year of closes, ending at the newest bar', p.t[p.t.length - 1] === b.t[n9 - 1] && p.c[p.c.length - 1] === b.c[n9 - 1] && p.t[0] >= b.t[n9 - 1] - 375 * D && b.t[n9 - p.t.length - 1] < b.t[n9 - 1] - 375 * D);
  check('pack: dollar volume is the 20 bars before the newest', p.dv === Math.floor(sum / 20 + 0.5));
  let vs = 0; for (let i = n9 - 21; i < n9 - 1; i++) vs += b.v[i];
  check('pack: a stock priced in another currency has no dollar figure here (the shared summary converts it)', packFromBars({ ...b, meta: { type: 'EQUITY', currency: 'JPY' } }).dv === 0 && packFromBars({ ...b, meta: { type: 'EQUITY', currency: 'USD' } }).dv === p.dv);
  check('pack: crypto volume is already dollars; other kinds have no dollar figure', packFromBars({ ...b, meta: { type: 'CRYPTOCURRENCY' } }).dv === Math.floor(vs / 20 + 0.5) && ['INDEX', 'FUTURE', 'CURRENCY', undefined].every((k) => packFromBars({ ...b, meta: { type: k } }).dv === 0));
  const row = { d0: p.t[0] / D, dd: p.t.slice(1).map((x, i) => (x - p.t[i]) / D), c: p.c, dv: p.dv, f: 7 }, back = decodePack(row);
  check('pack: decoding restores the dates', JSON.stringify(back.t) === JSON.stringify(p.t) && back.f === 7 && back.dv === p.dv); }

// ── "not read yet this session": only against rows on the same calendar, and only a copy that predates the newer bar ──
{
  const fri = day(2026, 12, 25), thu = fri - D, sun = fri + 2 * D, at0 = 1798340000;
  const row = (sym, type, exch, t0, f = at0, more = {}) => ({ sym, type, exch, f, s: { t: t0 }, ...more });
  const olds = (rows) => { const n = markOld(rows); return n === rows.filter((r) => r.old).length ? rows.filter((r) => r.old).map((r) => r.sym).join() : 'count differs'; };
  // one build read them all: Tokyo traded on Christmas, New York did not; coin futures trade on through a weekend
  check('old: an index abroad a day ahead does not gray the US indexes (the list as published, read in one build)', olds([row('^GSPC', 'INDEX', 'SNP', thu), row('^NDX', 'INDEX', 'Nasdaq GIDS', thu), row('^DJI', 'INDEX', 'DJI', thu), row('^FTSE', 'INDEX', 'FTSE Index', thu), row('^N225', 'INDEX', 'Osaka', fri)]) === '');
  check('old: coin futures with a newer bar do not gray the other futures, nor one currency the rest', olds([row('ES=F', 'FUTURE', 'CME', fri), row('CL=F', 'FUTURE', 'NY Mercantile', fri), row('KC=F', 'FUTURE', 'ICE Futures', thu), row('BTC=F', 'FUTURE', 'CME', sun), row('ETH=F', 'FUTURE', 'CME', sun)]) === ''
    && olds([row('EURUSD=X', 'CURRENCY', 'CCY', fri, at0), row('USDJPY=X', 'CURRENCY', 'CCY', fri + D, at0 + 40), row('USDINR=X', 'CURRENCY', 'CCY', fri, at0 + 90)]) === '');
  check('old: with a server (every row read at once, no index named) a stock abroad does not gray the US ones', olds([row('AAPL', 'EQUITY', 'NasdaqGS', thu), row('MSFT', 'EQUITY', 'NasdaqGS', thu), row('7203.T', 'EQUITY', 'Tokyo', fri)]) === '');
  // the wider list is refreshed in turns: a copy from before the session changed is old, on whichever US exchange or fund venue
  const turns = [row('NEW', 'EQUITY', 'NYSE', fri, at0), row('WAIT', 'EQUITY', 'NasdaqGM', thu, at0 - 7200), row('FUND', 'ETF', 'NYSEArca', thu, at0 - 5400), row('HALT', 'EQUITY', 'NasdaqGS', thu, at0 + 600), row('SAME', 'EQUITY', 'NYSE', thu, at0 - 100), row('LATE', 'ETF', 'Cboe US', fri, at0 + 3000)];
  check('old: a copy read before the newer session was first seen is old; one read with or after a holder of it is not (it has no such session)', olds(turns) === 'WAIT,FUND' && markOld(turns) === 2);
  { const rows = [row('NEW', 'EQUITY', 'NYSE', fri, at0), row('ROKU', 'EQUITY', 'NasdaqGS', fri - 49 * D, at0 + 600), row('MON', 'EQUITY', 'NYSE', fri - 4 * D, at0 + 600)];
    check('old: a series that stopped weeks ago is old however lately it was read, and is told apart; four days (a long weekend) is not that', olds(rows) === 'ROKU' && rows[1].stopped === true && !rows[0].stopped && !rows[2].stopped); }
  // a market back from Easter (five days from bar to bar) or Golden Week (six): one member re-read by this build, the others still the copies of the build before
  for (const gap of [5, 6]) { const rows = [row('SAP.DE', 'EQUITY', 'XETRA', fri, at0), row('BMW.DE', 'EQUITY', 'XETRA', fri - gap * D, at0 - 7200), row('ALV.DE', 'EQUITY', 'XETRA', fri - gap * D, at0 - 5400), row('DEAD.DE', 'EQUITY', 'XETRA', fri - 8 * D, at0 + 600)];
    check(`old: members of a market reopening after ${gap} days shut are not read yet, not stopped; eight days behind is`, olds(rows) === 'BMW.DE,ALV.DE,DEAD.DE' && !rows[1].stopped && !rows[2].stopped && rows[3].stopped === true, rows.map((r) => `${r.sym}:${r.stopped}`).join()); }
  check('old: a row with no read time cannot be shown to be current', olds([row('A', 'EQUITY', 'NYSE', fri), row('B', 'EQUITY', 'NYSE', thu, null)]) === 'B');
  check('calendars: US venues are one, coins and their futures each keep their own days, an exchange not listed stands alone',
    calendarOf({ sym: 'SPY', type: 'ETF', exch: 'NYSEArca' }) === calendarOf({ sym: 'KO', type: 'EQUITY', exch: 'NYSE' }) && calendarOf({ sym: '^GSPC', type: 'INDEX', exch: 'SNP' }) === calendarOf({ sym: '^VIX', type: 'INDEX', exch: 'Cboe Indices' })
    && calendarOf({ sym: '^GSPC', type: 'INDEX', exch: 'SNP' }) !== calendarOf({ sym: '^N225', type: 'INDEX', exch: 'Osaka' }) && calendarOf({ sym: 'BTC=F', type: 'FUTURE', exch: 'CME' }) !== calendarOf({ sym: 'ES=F', type: 'FUTURE', exch: 'CME' })
    && calendarOf({ sym: 'GC=F', type: 'FUTURE', exch: 'COMEX' }) === calendarOf({ sym: 'ZN=F', type: 'FUTURE', exch: 'CBOT' }) && calendarOf({ sym: 'BTC-USD', type: 'CRYPTOCURRENCY', exch: 'CCC' }) !== calendarOf({ sym: 'EURUSD=X', type: 'CURRENCY', exch: 'CCY' })
    && calendarOf({ sym: 'X', type: 'EQUITY', exch: 'Somewhere' }) !== calendarOf({ sym: 'KO', type: 'EQUITY', exch: 'NYSE' }) && calendarOf({ sym: '7203.T', type: 'EQUITY', exch: 'Tokyo', mkt: 'Nikkei 225' }) === calendarOf({ sym: '7203.T', type: 'EQUITY', exch: 'Tokyo' }));
}

// ── seasonality: a true median, and no part-month at the start of the history ──
{
  // weekdays 2016-12-19 .. 2026-12-24, flat but for: January of 2017..2026 closes +1..+10 % on its last bar, and +5 % on 2016-12-28
  const tt = [], jan = new Map();
  for (let x = day(2016, 12, 19); x <= day(2026, 12, 24); x += D) { const d = new Date(x * 1000), wd = d.getUTCDay(); if (wd === 0 || wd === 6) continue; tt.push(x); if (d.getUTCMonth() === 0) jan.set(d.getUTCFullYear(), tt.length - 1); }
  const stepAt = new Map([...jan].map(([y, i]) => [i, 1 + (y - 2016) / 100])); stepAt.set(tt.indexOf(day(2016, 12, 28)), 1.05);
  let f = 1; const cc = tt.map((_, i) => { if (stepAt.has(i)) f *= stepAt.get(i); return 100 * f; });
  const st = seasonTable(tt, cc, 20);
  check('seasonality: the median of an even number of years is the mean of the two middle ones', near(st.avg[0], 5.5) && Math.abs(st.med[0] - 5.5) < 1e-9 && st.per[0].length === 10, `median ${st.med[0]}`);
  check('seasonality: the part-month the history starts in is not a month or a year', !st.ret.has(2016 * 12 + 11) && st.firstY === 2017 && st.lastY === 2026 && st.per[11].length === 10 && st.per.every((a) => a.length === 10), `first year ${st.firstY}, Decembers ${st.per[11].length}`);
  check('seasonality: a month is measured from the previous month\'s last close', Math.abs(st.ret.get(2017 * 12) - 1) < 1e-9 && Math.abs(st.ret.get(2020 * 12) - 4) < 1e-9 && Math.abs(st.ret.get(2017 * 12 + 1)) < 1e-9 && st.med[5] === 0);
  const few = seasonTable(tt, cc, 3);
  check('seasonality: only the years asked for are counted; an odd count has a middle value; nothing from an empty history', few.firstY === 2024 && few.per[0].join() === [10, 9, 8].map((k) => st.ret.get((2016 + k) * 12)).join() && Math.abs(few.med[0] - 9) < 1e-9 && seasonTable([], []).ret.size === 0 && seasonTable([day(2026, 1, 5)], [5]).per.every((a) => !a.length));
}
check('a tile says the symbol as people know it', ['HYPE32196-USD', 'SN51-USD', 'BTC-USD', 'NFT9816-USD'].map((x) => tileName(x, 'CRYPTOCURRENCY')).join() === 'HYPE,SN51,BTC,NFT' && tileName('NQ=F', 'FUTURE') === 'NQ' && tileName('EURUSD=X', 'CURRENCY') === 'EURUSD' && tileName('BRK-B', 'EQUITY') === 'BRK-B' && tileName('7203.T', 'EQUITY') === '7203.T' && tileName('^GSPC', 'INDEX') === '^GSPC');
{ // a continuous future on the day it changes contract: natural gas, 2026-12-28
  const t = [23, 24, 28].map((d) => day(2026, 12, d)), b = { t, o: [3.5, 3.5, 3.017], h: [3.6, 3.6, 3.02], l: [3.4, 3.4, 2.98], c: [3.543, 3.444, 2.991], v: [9, 9, 9], meta: { type: 'FUTURE', prev: { t: t[2], c: 3.125 } } };
  const p = packFromBars(b), one = (x) => stats(x).chg['1D'].toFixed(2);
  check('a new contract is measured against its own previous close', prevClose(b) === 3.125 && prevClose(b, 1) === 3.543 && prevClose(b, 0) !== prevClose(b, 0) && one(p) === '-4.29', one(p));
  check('... from the summary file as well', one(decodePack({ d0: t[0] / D, dd: [1, 4], c: b.c, dv: 0, f: 7, pv: 3.125 })) === '-4.29' && one(decodePack({ d0: t[0] / D, dd: [1, 4], c: b.c, dv: 0, f: 7 })) === '-13.15');
  const later = { ...b, t: [...t, day(2026, 12, 29)], c: [...b.c, 3.01] };
  check('... and the next day against the bar before, as always', prevClose(later) === 2.991 && !('prev' in packFromBars({ ...later, v: [9, 9, 9, 9] })));
}
{ // in the afternoon: a fund's price of the day is not out yet, however lately it was asked for
  const D = 86400, r = (sym, type, t) => ({ sym, type, exch: type === 'MUTUALFUND' ? 'Nasdaq' : 'NYSE', f: 100 * D, s: { t } }), day = (t) => { const x = [r('SPY', 'ETF', 100 * D), r('FUND', 'MUTUALFUND', t), r('CASH', 'MONEYMARKET', 98 * D)]; markOld(x); return x.filter((y) => y.old).map((y) => y.sym).join(); };
  check('a mutual fund without a price for the session is left out of the day, and back once it has one', day(99 * D) === 'FUND' && day(100 * D) === '', [day(99 * D), day(100 * D)]);
}
{ // 600 of one that rose 20%, 300 of one that fell 25%, 100 sold short that fell 50%, 50 without a figure, of 1000 in all
  const w = weighted([[600, 20], [300, -25], [-100, -50], [50, NaN], [0, 900]].map(([worth, x]) => ({ worth, x })), (r) => r.x, 1000);
  check('a portfolio\'s change is what its shares are worth against what the same shares were, short ones too', Math.abs(w.chg - (800 / 700 - 1) * 100) < 1e-9 && w.part === 0.8 && Number.isNaN(weighted([], () => 1, 0).chg), JSON.stringify(w));
}
done('markets');
