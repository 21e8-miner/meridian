// node tests/board.mjs — live prices for a whole list (web/js/board.js): which day a price belongs to,
// how it joins a year of closes, the turns a long list takes on Yahoo's hundred seats, the coins' batched
// tickers, and the futures that follow another market. No network.
import { Board, Held, mayStream, feedFor } from '../web/js/board.js';
import { place, dayOf, dayBefore } from '../web/js/days.js';
import { YahooLine, CoinbaseLine, KrakenLine, inOrder } from '../web/js/stream.js';
import { prevClose } from '../web/js/util.js';
import { noted, forget } from '../web/js/coins.js';
import { stats, markOld, sourceNote } from '../web/js/markets.js';
import { check, done } from './fixture.mjs';

const D = 86400, day = (y, m, d) => Date.UTC(y, m - 1, d) / 1000, utc = (y, m, d, h, mi = 0) => Date.UTC(y, m - 1, d, h, mi) / 1000;
const near = (a, b) => Math.abs(a - b) < 1e-9, j = JSON.stringify;

// ── the day of a price ──
const us = { sym: 'AAPL', type: 'EQUITY' }, jp = { sym: '7203.T', type: 'EQUITY' }, fx = { sym: 'EURUSD=X', type: 'CURRENCY' }, coin = { sym: 'ZEC-USD', type: 'CRYPTOCURRENCY' };
check('a price is dated by its own market: New York, Tokyo, London for currencies, UTC for coins',
  dayOf(us, utc(2026, 11, 17, 20, 59)) === day(2026, 11, 17) && dayOf(us, utc(2026, 7, 14, 13, 30)) === day(2026, 7, 14) && dayOf(jp, utc(2026, 11, 17, 0, 1)) === day(2026, 11, 17) && dayOf(jp, utc(2026, 11, 16, 23, 59)) === day(2026, 11, 17)
  && dayOf(fx, utc(2026, 11, 17, 23, 59)) === day(2026, 11, 17) && dayOf(fx, utc(2026, 7, 14, 23, 30)) === day(2026, 7, 15) && dayOf(coin, utc(2026, 7, 14, 23, 59)) === day(2026, 7, 14));
check('the session before: over a weekend, and over a New York holiday where that applies',
  dayBefore(us, day(2026, 11, 16)) === day(2026, 11, 13) && dayBefore(us, day(2026, 11, 27)) === day(2026, 11, 25) && dayBefore(jp, day(2026, 11, 27)) === day(2026, 11, 26));
check('what prices a row: its own feed, a coin\'s exchange, and nothing for a future',
  feedFor(us) === 'yh:AAPL' && feedFor(coin) === 'cb:ZEC-USD' && feedFor({ sym: 'BNB-USD', type: 'CRYPTOCURRENCY' }).endsWith('BNB-USD') && feedFor({ sym: 'NQ=F', type: 'FUTURE' }) === null && feedFor({ sym: 'X', type: 'MUTUALFUND' }) === null);

// ── a price onto the closes ──
const F13 = day(2026, 11, 13), M16 = day(2026, 11, 16), T17 = day(2026, 11, 17), shut = utc(2026, 11, 13, 21, 30); // Friday's copy, read after the close
const row = (o = {}) => ({ sym: 'AAPL', type: 'EQUITY', f: shut, p: { t: [day(2026, 11, 12), F13], c: [100, 102], dv: 5 }, ...o });
const q = (o) => ({ price: 103, day: M16, prev: 102, at: utc(2026, 11, 16, 15), asof: utc(2026, 11, 16, 15), ...o });
let p = place(row(), q());
check('the first print of a new session adds its day', p && j(p.t.slice(-2)) === j([F13, M16]) && j(p.c) === j([100, 102, 103]) && p.dv === 5);
check('... and the one-day change is against the close before', near(stats(p).chg['1D'], (103 / 102 - 1) * 100));
check('... leaving the copy it came from as it was', (() => { const r = row(); place(r, q()); return r.p.c.length === 2 && r.p.c[1] === 102; })());
p = place(row({ f: utc(2026, 11, 13, 18), p: { t: [day(2026, 11, 12), F13], c: [100, 101.2], dv: 5 } }), q());
check('a copy read before that session ended gets its real close first', p && j(p.c) === j([100, 102, 103]) && p.t.length === 3);
p = place(row({ p: { t: [day(2026, 11, 11), day(2026, 11, 12)], c: [99, 100], dv: 5 } }), q());
check('a copy that missed a session gets that session\'s close as well: the change is one day\'s', p && j(p.t.slice(-3)) === j([day(2026, 11, 12), F13, M16]) && j(p.c) === j([99, 100, 102, 103]));
{ // Monday the 23rd is a holiday in Tokyo; Tuesday opens at 00:00 UTC, and its quotes come a quarter of an hour late
  const toy = (f) => row({ sym: '7203.T', f, p: { t: [day(2026, 11, 19), day(2026, 11, 20)], c: [100, 102], dv: 5 } }), qt = (h, m) => q({ day: day(2026, 11, 24), at: utc(2026, 11, 24, h, m) - 900, asof: utc(2026, 11, 24, h, m) }), is = (x) => x && x.t.length === 3 && j(x.c) === j([100, 102, 103]);
  check('... but no session is made up where the closes agree and the copy was read since (a holiday abroad)', is(place(toy(utc(2026, 11, 23, 7)), qt(0, 16))));
  check('... a copy from before that day waits until the quotes are sure of the close they state, 40 minutes in', place(toy(utc(2026, 11, 20, 7)), qt(0, 16)) === null && place(toy(utc(2026, 11, 20, 7)), qt(0, 39)) === null && is(place(toy(utc(2026, 11, 20, 7)), qt(0, 40))));
}
// early in a session a quote can still state the close of two sessions before (Tokyo, 2026-12-28)
check('a close read after its session ended is kept, whatever the quote states', j(place(row(), q({ prev: 100 })).c) === j([100, 102, 103]) && j(place(row(), q({ prev: 101.7 })).c) === j([100, 102, 103]));
const early = row({ f: utc(2026, 11, 13, 18), p: { t: [day(2026, 11, 12), F13], c: [100, 101.2], dv: 5 } });
check('... one read during its session waits for a quote that knows the real one', place(early, q({ prev: 100 })) === null && j(place(early, q({ prev: 102 })).c) === j([100, 102, 103]));
const behind = (f = utc(2026, 11, 13, 15)) => row({ f, p: { t: [day(2026, 11, 11), day(2026, 11, 12)], c: [99, 100], dv: 5 } }), open = (m) => ({ at: utc(2026, 11, 16, 14, 30 + m), asof: utc(2026, 11, 16, 14, 30 + m) });
check('... and so does a copy from before a session it lacks', place(behind(), q({ prev: 99, ...open(5) })) === null && place(behind(), q({ prev: 100, ...open(5) })) === null && j(place(behind(), q(open(5))).c) === j([99, 100, 102, 103]));
check('... for 40 minutes: a close that happens to repeat an older one does not silence the row all day', j(place(behind(), q({ prev: 100, ...open(40) })).c) === j([99, 100, 103]) && j(place(behind(), q({ prev: 99, ...open(40) })).c) === j([99, 100, 99, 103])
  && j(place(early, q({ prev: 100, ...open(40) })).c) === j([100, 100, 103]));
check('... and a fund without a trade that day (its copy was read after it) is heard at once', j(place(behind(shut), q({ prev: 100.03, ...open(1) })).c) === j([99, 100, 103]) && place(behind(shut - 1), q({ prev: 100.03, ...open(1) })) === null);
const tk = (f) => ({ sym: '6857.T', type: 'EQUITY', f, p: { t: [day(2026, 12, 24), day(2026, 12, 25)], c: [27225, 26625], dv: 5 } }), first = { price: 26530, day: day(2026, 12, 28), prev: 27225, at: utc(2026, 12, 28, 0, 1), asof: utc(2026, 12, 28, 0, 16) };
check('... by each market\'s own hours: Friday\'s copy of a Tokyo stock is final from 16:00 there', near(stats(place(tk(utc(2026, 12, 25, 7)), first)).chg['1D'], (26530 / 26625 - 1) * 100) && place(tk(utc(2026, 12, 25, 6, 59)), first) === null);
check('... on the day it splits those first quotes, which cannot know, say nothing: the price does', [2, 10, 0.1, 1.25, 1.1].every((k) => place(tk(utc(2026, 12, 25, 7)), { ...first, price: 26530 / k }) === null)
  && near(stats(place(tk(utc(2026, 12, 25, 7)), { ...first, price: 26625 * 1.06 })).chg['1D'], 6), j([2, 10, 0.1, 1.25, 1.1].map((k) => place(tk(utc(2026, 12, 25, 7)), { ...first, price: 26530 / k }))));
{ // Tuesday morning, and nothing has been read since Friday. Friday closed at 26,625, Monday at 27,400
  const tue = (m, prev) => ({ price: 27450, day: day(2026, 12, 29), prev, at: utc(2026, 12, 29, 0, m) - 900, asof: utc(2026, 12, 29, 0, m) }), was = (f, t, c) => ({ sym: '6857.T', type: 'EQUITY', f, p: { t, c, dv: 5 } }), W23 = day(2026, 12, 23), T24 = day(2026, 12, 24), F25 = day(2026, 12, 25);
  const during = was(utc(2026, 12, 25, 1), [T24, F25], [27225, 26700]), older = was(utc(2026, 12, 24, 7), [W23, T24], [27000, 27225]), after = was(utc(2026, 12, 25, 7), [T24, F25], [27225, 26625]), pct = (p) => p && +stats(p).chg['1D'].toFixed(3), right = +((27450 / 27400 - 1) * 100).toFixed(3);
  check('... a copy that cannot tell which close they state, Friday\'s or Monday\'s, leaves the day to quotes that are sure of it', [during, older].every((r) => place(r, tue(16, 26625)) === null && place(r, tue(23, 27400)) === null && pct(place(r, tue(41, 27400))) === right), j([during, older].map((r) => [16, 41].map((m) => pct(place(r, tue(m, m < 20 ? 26625 : 27400)))))));
  check('... one that has Friday\'s close can tell: it goes on as soon as they state another', place(after, tue(16, 26625)) === null && pct(place(after, tue(23, 27400))) === right, j([pct(place(after, tue(16, 26625))), pct(place(after, tue(23, 27400)))]));
}
check('without the close it is against, a new day is left to the next read', place(row(), q({ prev: 0 })) === null);
const splits = [2, 1.5, 4 / 3, 1.25, 1.1, 1.05, 1.03, 1.02, 1.01].map((k) => place(row({ p: { t: [day(2026, 11, 12), F13], c: [98.7, 102], dv: 5 } }), q({ price: 103 / k, prev: 102 / k })));
check('... as is a split the copy does not know of yet, small ones and stock dividends included', splits.every((x) => x === null), j(splits));
check('... but not a last trade a little off the official close', j(place(row(), q({ prev: 102.4 })).c) === j([100, 102, 103]));
const today = (o = {}) => row({ f: utc(2026, 11, 16, 14, 50), p: { t: [F13, M16], c: [102, 102.5], dv: 5 }, ...o });
p = place(today(), q());
check('on the day of the newest close the price takes its place', p && j(p.c) === j([102, 103]) && p.t.length === 2);
check('... unless the closes were read after it', place(today({ f: utc(2026, 11, 16, 15, 0) }), q()) === null && place(today({ f: utc(2026, 11, 16, 15, 5) }), q()) === null);
{ // Yahoo's futures are ten minutes late: a copy read at 15:00 holds the price of 14:50
  const nq = { sym: 'RTY=F', type: 'FUTURE', f: utc(2026, 11, 16, 15), p: { t: [F13, M16], c: [2400, 2410], dv: 0 } }, e = (m) => q({ price: 2420, prev: 2400, at: utc(2026, 11, 16, 14, m), asof: utc(2026, 11, 16, 14, m), est: 'yh:IWM' });
  check('an estimate newer than what a future\'s copy can know takes its place, though that was read after it', j(place(nq, e(55)).c) === j([2400, 2420]) && place(nq, e(50)) === null && place(nq, e(45)) === null);
}
check('yesterday\'s quote, sent again this morning, changes nothing', place(today(), q({ day: F13, asof: utc(2026, 11, 16, 15) })) === null);
check('a price in another unit is refused', place(today(), q({ price: 10300, prev: 0 })) === null && place(today(), q({ price: 1.03, prev: 1.02 })) === null);
check('... a real collapse is not: its previous close agrees', j(place(today(), q({ price: 31 })).c) === j([102, 31]) && place(today(), q({ price: 31, prev: 0 })) === null);
{
  const fr = { sym: 'EURUSD=X', type: 'CURRENCY', f: utc(2026, 11, 15, 23), p: { t: [F13, day(2026, 11, 15)], c: [1.07, 1.071], dv: 0 } };
  p = place(fr, q({ price: 1.072, prev: 1.0705 }));
  check('a currency\'s Sunday evening becomes Monday\'s bar, as the feed\'s own history has it', p && j(p.t) === j([F13, M16]) && j(p.c) === j([1.07, 1.072]));
}
{ // a future on the day it changes contract keeps the close its change is against, for that day only
  const gas = { sym: 'NG=F', type: 'FUTURE', f: utc(2026, 11, 16, 3), p: { t: [F13, M16], c: [3.444, 2.991], dv: 0, prev: { t: M16, c: 3.125 } } };
  p = place(gas, q({ price: 3, prev: 3.125, est: 'xyz:NATGAS' }));
  const n = place(gas, q({ price: 3.03, prev: 2.99, day: T17, at: utc(2026, 11, 17, 3), asof: utc(2026, 11, 17, 3), est: 'xyz:NATGAS' }));
  check('a future that has just changed contract moves against its own previous close, and the next day against that day\'s', p && prevClose(p) === 3.125 && n && prevClose(n) === 2.99, j([p, n]));
}
// coins: a day ends at midnight UTC, and only a price from then is its close
const M = utc(2026, 11, 17, 0), zec = (f, c = 700) => ({ sym: 'ZEC-USD', type: 'CRYPTOCURRENCY', f, p: { t: [F13 + 2 * D, M16], c: [690, c], dv: 9 } });
const z = (o) => ({ price: 712, day: T17, prev: 0, at: M + 20, asof: M + 20, ...o });
p = place(zec(M - 3000), z(), { price: 710, day: M16, at: M - 5 });
check('a coin\'s new day starts from the last price seen before midnight UTC', p && j(p.c) === j([690, 710, 712]) && p.t[2] === T17);
check('... or from a copy read just before it', j(place(zec(M - 300), z()).c) === j([690, 700, 712]));
check('... otherwise the day waits for the next read, rather than show a change against an hour-old price', place(zec(M - 3000), z()) === null && place(zec(M - 3000), z(), { price: 710, day: M16, at: M - 900 }) === null);
check('... as does a coin whose copy is two days old, and a reused ticker', place(zec(M - 300), z({ day: T17 + D })) === null && place(zec(M - 9000), z({ day: M16, price: 7 })) === null);

// ── which rows are behind, once some have live prices ──
{
  const open = utc(2026, 11, 16, 14, 30), r = (sym, t, f, live) => ({ sym, type: 'EQUITY', exch: 'NYSE', f, q: live ? { at: live, asof: live } : null, s: { t } });
  const rows = [r('A', M16, shut, open + 1), r('B', F13, open - 240, null), r('C', F13, shut, null), r('D', F13, open + 600, null)];
  check('once one stock has printed today, those not heard from yet are behind', markOld(rows) === 2 && j(rows.map((x) => x.old)) === j([false, true, true, false]), j(rows.map((x) => x.old)));
  // Tokyo: the first prints of 09:00 reach the feed at 09:15, so a copy read at 09:10 cannot have the new day
  const nine = utc(2026, 11, 17, 0), t = (sym, d, f, live, own) => ({ sym, type: 'EQUITY', exch: 'Tokyo', f, q: live ? { at: nine + 1, asof: live } : null, p: { t: [own || d], c: [1] }, s: { t: d } });
  const jpx = [t('A.T', T17, nine - 7200, nine + 901, M16), t('B.T', M16, nine + 600, null), t('C.T', M16, nine + 1500, null)];
  check('... in Tokyo from when the feed had the new day, not from when it began', markOld(jpx) === 1 && j(jpx.map((x) => x.old)) === j([false, true, false]), j(jpx.map((x) => x.old)));
  // a copy that already had today's bar says when it was there to be read, however late its live price came
  const early2 = [t('A.T', T17, nine + 1200, nine + 9000, T17), t('B.T', M16, nine + 1800, null)];
  check('... or from when the first copy with its bar was read', markOld(early2) === 0 && !early2[1].old);
}

// ── what is known outlives the rows it was shown on ──
{
  const e = M - D, mk = (f = M - 3000, o = {}) => ({ sym: 'ZEC-USD', type: 'CRYPTOCURRENCY', f, p: { t: [e - D, e], c: [690, 700], dv: 9 }, ...o }), pct = (r) => r.s && r.s.chg['1D'];
  const px = (price, sec, o = {}) => ({ price, day: T17, prev: 0, at: M + sec, asof: M + sec, ...o }), close = { price: 710, day: e, prev: 0, at: M - 1, asof: M - 1, final: true };
  const h = new Held(stats), a = mk();
  check('after midnight UTC a price of the new day waits for the close it is against', !h.take('ZEC-USD', px(712, 20), a) && !a.q && h.take('ZEC-USD', close, a) && near(pct(a), (712 / 710 - 1) * 100) && a.q.price === 712, j([a.q, a.s]));
  const b = mk(M - 2000), c = mk(M - 1000); h.take('ZEC-USD', px(713, 30), a);
  check('... a list opened again, or a summary file from before midnight, goes on from both at once', h.onto(b) && b.q.price === 713 && near(pct(b), (713 / 710 - 1) * 100) && h.onto(c) && near(pct(c), (713 / 710 - 1) * 100));
  check('... also when the answer came while another list was shown', (() => { const g = new Held(stats); g.take('ZEC-USD', px(712, 20), undefined); g.take('ZEC-USD', close, undefined); const r = mk(); return g.onto(r) && r.q.price === 712 && near(pct(r), (712 / 710 - 1) * 100); })());
  check('... and prices keep coming', h.take('ZEC-USD', px(720, 40), c) && c.q.price === 720 && !h.take('ZEC-USD', px(1, 41, { price: 0 }), c));
  { // a coin on neither exchange: nobody to ask, but its own last price before midnight was on screen
    const okb = (f = M - 1740, o = { t: [e - D, e], c: [100, 110] }) => ({ sym: 'OKB-USD', type: 'CRYPTOCURRENCY', f, p: { ...o, dv: 9 } }), g = new Held(stats), r1 = okb(), r2 = okb(), r3 = okb(M + 1800, { t: [e - D, e, T17], c: [100, 110.9, 112.5] }), up = (x, y) => (x / y - 1) * 100;
    g.take('OKB-USD', px(111, -20, { day: e }), r1); g.take('OKB-USD', px(112, 400), r1);
    const first = pct(r1), back = g.onto(r2) && pct(r2); g.take('OKB-USD', px(113, 500), r2); const on = pct(r2); g.take('OKB-USD', px(113.2, 1900), r3);
    check('... a close that a coin\'s own last price gave it is kept as well: the next list or summary file goes on from it', near(first, up(112, 111)) && near(back, up(112, 111)) && near(on, up(113, 111)), j([first, back, on]));
    check('... until a copy that has the real one is read', near(pct(r3), up(113.2, 110.9)), pct(r3));
  }
  // an estimate made for the last build, read again every minute, does not undo what has been heard since
  const f = { sym: 'RTY=F', type: 'FUTURE', f: utc(2026, 11, 16, 14, 50), p: { t: [F13, M16], c: [2400, 2405], dv: 0 } }, w = new Held(stats), est = (price, m, s = 0) => q({ price, prev: 2400, at: utc(2026, 11, 16, 15, m) + s, asof: utc(2026, 11, 16, 15, m) + s, est: 'yh:IWM' });
  w.take('RTY=F', est(2410, 0), f); w.take('RTY=F', est(2432, 14, 58), f); const again = w.take('RTY=F', est(2410, 0), f);
  check('an older estimate does not take the place of a newer one', !again && f.q.price === 2432 && f.s.last === 2432 && w.last.get('RTY=F').price === 2432);
}
check('a browser set to save data opens no stream for a list', !mayStream({ connection: { saveData: true } }) && mayStream({ connection: { saveData: false } }) && mayStream({}) && mayStream(undefined));
{ // the line under the title
  const now = utc(2026, 11, 16, 20, 59), live = (at) => ({ f: now - 3600, q: { at, asof: at } }), rows = [live(now), live(now - 5), { f: now - 3600 }];
  check('the note says how many are live, and stops saying so when their prices stop', /^Live: 2 of 3\. The rest /.test(sourceNote(rows, { now, built: now })) && !/Live/.test(sourceNote(rows, { now: now + 200, built: now })) && /^Exchange quotes as of /.test(sourceNote(rows, { now: now + 200, built: now })), sourceNote(rows, { now, built: now }));
  const late = { f: now - 3600, q: { at: now - 900, asof: now } };
  check('... delayed quotes are called that', /^Delayed quotes as they arrive, about 15 min behind the exchange: 1 of 1\.$/.test(sourceNote([late], { now })) && /^Live: 1 of 2; 1 more on quotes about 15 min behind\.$/.test(sourceNote([live(now), late], { now })));
  { // a time of another day comes with its date: the publishing job has stopped, or it is the weekend
    const at = (s) => ({ f: s }), on = (s) => new Date(s * 1000).toLocaleDateString([], { weekday: 'short', month: 'short', day: 'numeric' }), noon = (d) => new Date(2026, 11, d, 12).getTime() / 1000, note = (f, n, o = {}) => sourceNote([at(f), at(f + 60)], { now: n, shared: true, built: f, ...o });
    const two = note(noon(10), noon(12)), eve = note(noon(11) + 16200, noon(12)), same = note(noon(12) - 600, noon(12)), served = note(noon(10), noon(12), { shared: false }), live2 = sourceNote([{ f: noon(10), q: { at: noon(12), asof: noon(12) } }, at(noon(10))], { now: noon(12), shared: true });
    check('the note names the day of figures that are not today\'s, and then says nothing of a quarter of an hour', two.includes(on(noon(10))) && !/15 min/.test(two) && eve.includes(on(noon(11))) && served.includes(on(noon(10))) && live2.includes(on(noon(10))) && !/15 min/.test(live2), j([two, eve, live2]));
    check('... today\'s come with the time alone', !same.includes(on(noon(12))) && /up to 15 minutes late/.test(same), same);
  }
}

// what the page asks for, in the order it matters: the charts, the alerts, then the lists
check('the charts and alerts come before a long watchlist, and nothing is named twice', j([...inOrder(['yh:SPY', null, 'yh:QQQ', undefined], new Set(['yh:IBM']), ['yh:A', 'yh:SPY', 'yh:B'], new Set(['cb:ZEC-USD']))]) === j(['yh:SPY', 'yh:QQQ', 'yh:IBM', 'yh:A', 'yh:B', 'cb:ZEC-USD']) && inOrder([], new Set()).size === 0);

// ── a hundred seats ──
class Feed { // Yahoo as it behaves: the first hundred symbols asked for are served, the rest ignored
  constructor(url) { this.url = url; this.readyState = 0; this.on = new Set(); this.asked = new Set(); this.max = 0; this.sent = 0; Feed.all.push(this); }
  send(m) { m = JSON.parse(m); this.sent++; for (const s of m.unsubscribe || []) this.on.delete(s); for (const s of m.subscribe || []) { this.asked.add(s); if (this.on.size < 100) this.on.add(s); else this.over = true; } this.max = Math.max(this.max, this.on.size); }
  close() { this.readyState = 3; if (this.onclose) this.onclose(); }
  up() { this.readyState = 1; this.onopen(); return this; }
}
Feed.all = [];
const varint = (x) => { const o = []; do { let b = x % 128; x = Math.floor(x / 128); if (x) b += 128; o.push(b); } while (x); return o; }, f32 = (x) => [...new Uint8Array(new Float32Array([x]).buffer)];
const quote = (id, px, tMs, hours, chg = 0, zero = false) => JSON.stringify({ type: 'pricing', message: btoa(String.fromCharCode(0x0a, id.length, ...[...id].map((c) => c.charCodeAt(0)), 0x15, ...f32(px), 0x18, ...varint(tMs * 2), ...(hours ? [0x38, hours] : []), ...(chg || zero ? [0x65, ...f32(chg)] : []))) });
{
  const names = Array.from({ length: 260 }, (_, i) => 'S' + i), heard = new Map(), line = new YahooLine((c, px, at, k) => heard.set(c, [px, k.prev]), { WebSocketImpl: Feed, board: true });
  line.want(names.map((s) => 'yh:' + s)); const ws = Feed.all[Feed.all.length - 1].up();
  const t0 = Date.now(), say = (s) => ws.onmessage({ data: quote(s, 100, t0, 1, 2) });
  check('a long list sits down in the order it was given, as many as there are seats', ws.on.size === 100 && ws.on.has('S0') && ws.on.has('S98') && !ws.on.has('S99') && ws.on.has('BTC-USD'));
  for (let i = 0; i < 60; i++) say('S' + i);
  line.shift(t0 + 500);
  check('those that have quoted make room for those still waiting', !ws.on.has('S0') && !ws.on.has('S59') && ws.on.has('S60') && ws.on.has('S99') && ws.on.has('S158') && !ws.on.has('S159'));
  line.shift(t0 + 3900); const kept = ws.on.has('S60'); line.shift(t0 + 4100);
  check('... and one that stays quiet gives up its seat after four seconds', kept && !ws.on.has('S60') && ws.on.has('S197'));
  for (let k = 0, t = t0 + 4100; k < 12; k++) { for (const s of [...ws.on]) say(s); line.shift(t += 500); }
  check('everyone gets a turn, never more than a hundred at once', heard.size === 260 && !ws.over && ws.max === 100, `${heard.size} heard`);
  check('... and a quote says which close its change is against', j(heard.get('yh:S5')) === j([100, 98]));
  ws.onmessage({ data: quote('S5', 100, t0 + 1, 1, 0, true) });
  check('... an unchanged one its own price: its explicit zero is not a missing change', j(heard.get('yh:S5')) === j([100, 100]) && (ws.onmessage({ data: quote('S5', 100, t0 + 2, 1) }), j(heard.get('yh:S5')) === j([100, 0])));
  line.want(names.slice(0, 40).map((s) => 'yh:' + s));
  check('a list that fits keeps every seat', ws.on.size === 41 && (line.shift(t0 + 60000), ws.on.size === 41) && line.shifts === null);
  line.want([]); line.close();
  check('a line nothing is wanted from can hang up, and stays down', !line.connected && !line.ws && !line.waiting);
}
{ // the app's own line: what is asked for first (charts, alerts) never gives up its seat
  const line = new YahooLine(() => {}, { WebSocketImpl: Feed }), names = Array.from({ length: 150 }, (_, i) => 'yh:W' + i);
  line.want(names); const ws = Feed.all[Feed.all.length - 1].up(), t0 = Date.now();
  let always = true, seen = new Set(ws.on);
  for (let k = 1; k <= 20; k++) { for (const s of ws.on) ws.onmessage({ data: quote(s, 10, t0, 1) }); line.shift(t0 + k * 500); for (let i = 0; i < 50; i++) if (!ws.on.has('W' + i)) always = false; for (const s of ws.on) seen.add(s); }
  check('a watchlist of 150: the first fifty stay, the others take turns', always && names.every((n) => seen.has(n.slice(3))) && !ws.over);
  line.want(['yh:NEW', ...names]);
  check('... and a chart opened now gets its seat at once', ws.on.has('NEW') && !ws.over);
  line.want([]); line.close();
}

{ // a dropped connection: the new one has served nobody yet
  const line = new YahooLine(() => {}, { WebSocketImpl: Feed, board: true }), names = Array.from({ length: 130 }, (_, i) => 'yh:R' + i), count = () => Feed.all.length;
  line.want(names); const first = Feed.all[count() - 1].up(), n = count(); line.backoff = 1; first.close();
  await new Promise((r) => setTimeout(r, 20)); const second = Feed.all[count() - 1].up();
  check('after a reconnect every seat is asked for again', count() === n + 1 && second !== first && second.on.size === 100 && second.on.has('R0') && second.on.has('BTC-USD'), `${second.on.size} on`);
  // the view is left while a line waits to reconnect
  line.backoff = 1; second.close(); const waits = line.waiting; line.want([]); line.close();
  await new Promise((r) => setTimeout(r, 20));
  check('a line that is let go while it waits to reconnect does not come back', waits && count() === n + 1 && !line.ws && !line.waiting, `${count() - n - 1} opened`);
  line.want(['yh:R1']); check('... and one that is wanted again does', count() === n + 2 && !!line.ws); line.want([]); line.close();
}

// ── coins in one subscription each ──
{
  forget();
  const got = [], a = new CoinbaseLine((c, px, at, k) => got.push([c, px, k.t]), { WebSocketImpl: Feed, board: true }), sent = [];
  a.want(['cb:ZEC-USD', 'cb:BTC-USD']); const ws = Feed.all[Feed.all.length - 1]; ws.send = (m) => sent.push(JSON.parse(m)); ws.up();
  check('Coinbase: one batched subscription for the whole list', sent.length === 2 && j(sent[1]) === j({ type: 'subscribe', product_ids: ['ZEC-USD', 'BTC-USD'], channels: ['ticker_batch'] }));
  const t = Date.now() - 2000; for (const [px, k] of [[700, 0], [701, 1000]]) ws.onmessage({ data: JSON.stringify({ type: 'ticker', product_id: 'ZEC-USD', price: String(px), time: new Date(t + k).toISOString() }) });
  check('... its prices arrive with the time of their trade, and build no minutes for the charts', j(got) === j([['cb:ZEC-USD', 700, t], ['cb:ZEC-USD', 701, t + 1000]]) && noted('cb:ZEC-USD').length === 0);
  a.want([]); a.close();
  const kr = [], b = new KrakenLine((c, px) => kr.push([c, px]), { WebSocketImpl: Feed, board: true }), said = [];
  b.want(['kr:TRX/USD', 'kr:XMR/USD']); const w2 = Feed.all[Feed.all.length - 1]; w2.send = (m) => said.push(JSON.parse(m)); w2.up();
  w2.onmessage({ data: JSON.stringify({ channel: 'ticker', type: 'snapshot', data: [{ symbol: 'TRX/USD', last: 0.31, timestamp: new Date().toISOString() }] }) });
  check('Kraken: the same, on its ticker channel', said.length === 1 && j(said[0].params) === j({ channel: 'ticker', symbol: ['TRX/USD', 'XMR/USD'], event_trigger: 'trades', snapshot: true }) && j(kr) === j([['kr:TRX/USD', 0.31]]));
  b.want([]); b.close();
}

// ── the board ──
{
  const real = Date.now, clock = (s) => { Date.now = () => s * 1000; };
  clock(utc(2026, 11, 16, 15)); // Monday, 10:00 in New York; Tokyo is shut
  const got = [], live = { t: [F13, M16], c: [20000, 20100], live: { isEst: true, src: 'xyz:XYZ100', ratio: 1.002, asof: Date.now() / 1000 - 30 } }, plain = { t: [F13, M16], c: [4, 4.1] }, asked = [];
  const b = new Board((s, x) => got.push([s, x]), { WebSocketImpl: Feed, getBatch: async (syms, tf, o) => { asked.push([syms, tf, o.live]); return { bars: new Map([['NQ=F', live], ['HG=F', plain]]) }; } });
  let want = []; b.lines.want = (c) => { want = [...c]; };
  const rows = [us, jp, { ...coin, f: Date.now() / 1000, p: { t: [M16], c: [700] } }, { sym: 'NQ=F', type: 'FUTURE' }, { sym: 'HG=F', type: 'FUTURE' }];
  b.follow(rows); await new Promise((r) => setTimeout(r));
  check('it listens to the markets that are open, and to what a future\'s estimate moves with', j(want) === j(['yh:AAPL', 'cb:ZEC-USD', 'xyz:XYZ100']) && j(asked) === j([[['NQ=F', 'HG=F'], '1d', true]]));
  check('an estimated future starts from its estimate; one without gets nothing', got.length === 1 && got[0][0] === 'NQ=F' && got[0][1].price === 20100 && got[0][1].est === 'xyz:XYZ100' && got[0][1].day === M16 && got[0][1].prev === 20000);
  { // the estimate is read again a minute later; a trade pushed since it was made is newer
    got.length = 0; const at = Date.now(); b.lines.latest = (c) => (c === 'xyz:XYZ100' ? { px: 20090, at } : undefined); await b.anchor();
    const newer = got[0]; b.lines.latest = () => ({ px: 19000, at: at - 60_000 }); got.length = 0; await b.anchor(); b.lines.latest = () => undefined;
    check('... and when it is read again a trade heard since goes first, at the new ratio', newer[1].price === 20130.18 && newer[1].asof === at / 1000 && newer[1].at === at / 1000 && got[0][1].price === 20100, j([newer, got]));
  }
  got.length = 0; const now = Date.now();
  b.tick('xyz:XYZ100', 20090, now, { t: now }); b.tick('yh:AAPL', 230, now, { t: now - 900, hours: 1, prev: 228 }); b.tick('yh:AAPL', 231, now, { t: now, hours: 2, prev: 230 });
  check('trades move it on at the estimate\'s ratio; a stock takes the session\'s prints only', got.length === 2 && near(got[0][1].price, 20130.18) && got[1][1].price === 230 && got[1][1].day === M16 && got[1][1].at === (now - 900) / 1000 && got[1][1].asof === got[1][1].at, j(got));
  got.length = 0; clock(utc(2026, 11, 16, 22, 10)); b.tick('xyz:XYZ100', 21000, Date.now(), {});
  check('... and nothing moves a future while it is shut (17:10)', got.length === 0);
  { // the last estimate of the day is read again every minute: it is as old as the future's last trade
    const at = async (u) => { clock(u); live.live.asof = u - 2; got.length = 0; await b.anchor(); return got[0][1]; }, shut2 = await at(utc(2026, 11, 16, 22, 10)), sat = await at(utc(2026, 11, 21, 17)), open2 = await at(utc(2026, 11, 16, 21, 58));
    const nq2 = { sym: 'NQ=F', type: 'FUTURE', f: utc(2026, 11, 16, 21, 45), q: shut2 };
    check('... nor is its last estimate called live then', shut2.at === utc(2026, 11, 16, 22) && shut2.asof === shut2.at && sat.at === utc(2026, 11, 20, 22) && open2.at === utc(2026, 11, 16, 21, 58) - 2 && !/Live/.test(sourceNote([nq2], { now: utc(2026, 11, 16, 22, 10) })), j([shut2, sat, open2]));
  }
  got.length = 0; clock(utc(2026, 11, 17, 1)); b.ask(); // Tuesday 10:00 in Tokyo
  b.tick('yh:7203.T', 3500, Date.now(), { t: Date.now() - 1200_000, hours: 1, prev: 3400 });
  check('Tokyo in its own hours; its late prices count from when they were read', want.includes('yh:7203.T') && !want.includes('yh:AAPL') && got.length === 1 && got[0][1].day === T17 && got[0][1].asof === Date.now() / 1000 && got[0][1].at === Date.now() / 1000 - 1200);
  // just after midnight UTC, on copies read before it
  clock(M + 300); got.length = 0; const askedFor = [], rowOf = (sym, f, o = {}) => ({ sym, type: 'CRYPTOCURRENCY', f, p: { t: [F13 + 2 * D, M16], c: [690, 700], dv: 9 }, ...o });
  const c1 = rowOf('ZEC-USD', M - 3000), c2 = rowOf('BTC-USD', M - 200), c3 = rowOf('TRX-USD', M - 3000, { q: { price: 1, day: M16, at: M - 20 } }), c4 = rowOf('ETH-USD', M - 3000), c5 = rowOf('LINK-USD', M - 3000);
  b.pause = 0; b.closeOf = async (feed, d) => { askedFor.push([feed, d]); if (feed === 'cb:ETH-USD') throw new Error('429'); return feed === 'cb:LINK-USD' ? 0 : 711; };
  b.onPrice = (s, x) => { got.push([s, x]); const r = [c1, c2, c3, c4, c5].find((y) => y.sym === s); if (r) r.q = x; };
  b.follow([c1, c2, c3, c4, c5]); for (let i = 0; i < 12; i++) await new Promise((r) => setTimeout(r));
  check('after midnight UTC a coin whose copy lacks yesterday\'s close asks its exchange for it, once', j(askedFor) === j([['cb:ZEC-USD', M16], ['cb:ETH-USD', M16], ['cb:LINK-USD', M16]]) && got.length === 1 && got[0][0] === 'ZEC-USD', j([askedFor, got]));
  check('... and its new day goes on from that close', j(place(c1, z({ at: M + 300, asof: M + 300 }), c1.q).c) === j([690, 711, 712]));
  await b.settle(); check('... nobody is asked twice', askedFor.length === 3 && got[0][1].final === true);
  clock(M + 700); await b.settle(); check('... but one that could not be read is, five minutes later', j(askedFor.slice(3).map((x) => x[0])) === j(['cb:ETH-USD', 'cb:LINK-USD']), j(askedFor.slice(3)));
  { // the list changes while the answer is on its way: it is still told, once, and the new list has its own turn
    const c6 = rowOf('SOL-USD', M - 3000), c7 = rowOf('XRP-USD', M - 3000), c8 = rowOf('SOL-USD', M - 2000); let go; got.length = 0; askedFor.length = 0;
    b.closeOf = (feed, d) => { askedFor.push(feed); return feed === 'cb:SOL-USD' && !go ? new Promise((r) => { go = r; }) : Promise.resolve(80); };
    b.follow([c6]); await new Promise((r) => setTimeout(r)); b.follow([c8, c7]); go(77); for (let i = 0; i < 12; i++) await new Promise((r) => setTimeout(r));
    check('an answer that comes after the list has changed is still used, and not asked for again', j(askedFor) === j(['cb:SOL-USD', 'cb:XRP-USD']) && j(got.map((x) => [x[0], x[1].price])) === j([['SOL-USD', 77], ['XRP-USD', 80]]), j([askedFor, got.map((x) => x[0])]));
  }
  b.follow([]);
  check('an empty list hangs up', want.length === 0 && b.timer === null && b.futures.size === 0);
  Date.now = real;
}
done('board');
