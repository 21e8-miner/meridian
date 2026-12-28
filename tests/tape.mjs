// node tests/tape.mjs — the session of a New York stock or fund as the page has heard it (web/js/tape.js), and what charts,
// the watchlist and alerts make of it (stream.js, static.js, alerts.js). Made-up trades at fixed times, no network.
import { listen, leave, drop, forget, tapeOf, hear, grow } from '../web/js/tape.js';
import { YahooLine, catchUp, moveBars, applyTick, applyPrint, quoteRow, printRow, moveQuote, follows, readQuote, REGULAR } from '../web/js/stream.js';
import { aggregate, own, estimateTest } from '../web/js/data.js';
import { feedStatus } from '../web/js/status.js';
import { check, done, pricing as enc } from './fixture.mjs';

const DAY = 86400, MON = Date.UTC(2026, 11, 7) / 1000, FRI = MON - 3 * DAY, TUE = MON + DAY, utc = (w) => w + 5 * 3600, at = (d, h, m = 0, s = 0) => d + h * 3600 + m * 60 + s; // New York's clock, in winter
const SEC = { '1m': 60, '5m': 300, '15m': 900, '30m': 1800, '1h': 3600 }, ALL = [...Object.keys(SEC), '4h', '1d', '1w', '1mo'], K = ['t', 'o', 'h', 'l', 'c'], near = (a, b, e = 1e-9) => Math.abs(a / b - 1) < e;
let seed = 5; const rnd = () => (seed = (seed * 16807) % 2147483647) / 2147483647;
// a day of trades, one every few seconds: [time, price, the day's volume so far]
function session(day, p0, end = 16) { const out = []; let p = p0, vol = 0; for (let w = at(day, 9, 30); w < at(day, end); w += 1 + Math.floor(rnd() * 9)) { p = +(p * (1 + (rnd() - 0.5) * 0.0006)).toFixed(2); vol += 1 + Math.floor(rnd() * 500); out.push([w, p, vol]); } return out; }
function bars(tf, trades) {
  const b = { t: [], o: [], h: [], l: [], c: [], v: [] }, seen = {};
  for (const [w, p, vol] of trades) {
    const d = Math.floor(w / DAY) * DAY, t = SEC[tf] ? at(d, 9, 30) + Math.floor((w - at(d, 9, 30)) / SEC[tf]) * SEC[tf] : d, n = b.t.length - 1, dv = vol - (seen[d] || 0); seen[d] = vol;
    if (b.t[n] === t) { b.h[n] = Math.max(b.h[n], p); b.l[n] = Math.min(b.l[n], p); b.c[n] = p; b.v[n] += dv; } else { b.t.push(t); b.o.push(p); b.h.push(p); b.l.push(p); b.c.push(p); b.v.push(dv); }
  }
  return b;
}
const thu = session(FRI - DAY, 99.8), fri = session(FRI, 100), mon = session(MON, fri[fri.length - 1][1]), close = fri[fri.length - 1][1];
// what the exchange's own series is at a moment, and what a copy read then says of itself
const copy = (tf, upto, over = {}, all = [...thu, ...fri, ...mon]) => {
  const base = tf === '4h' ? '1h' : tf === '1w' || tf === '1mo' ? '1d' : tf, tr = all.filter((x) => x[0] <= upto), [w, last] = tr[tr.length - 1];
  const b = { symbol: 'KO', tf: base, ...bars(base, tr), fetched: utc(upto), meta: { type: 'EQUITY', tz: 'America/New_York', open: true, asof: utc(w), last, ...over } };
  return base === tf ? b : aggregate(b, tf);
};
const play = (from, to, list = mon, sym = 'KO', prev = close) => { for (const [w, p, vol] of list) if (w >= from && w <= to) hear(sym, p, utc(w), { vol, prev }); };
const same = (a, b, keys = K) => keys.every((k) => a[k].length === b[k].length && a[k].every((x, i) => x === b[k][i])), end = (b, k = 'c') => b[k][b[k].length - 1], hm = (t) => new Date(t * 1000).toISOString().slice(11, 16);

// ── the minutes themselves ──
{
  forget(); listen('KO', utc(at(MON, 9, 25)));
  const say = (h, m, s, px, q) => hear('KO', px, utc(at(MON, h, m, s)), q);
  say(9, 29, 59, 69, { vol: 10 }); say(9, 30, 1, 70, { vol: 1000, prev: 69.5 }); say(9, 30, 20, 70.4, { vol: 1500 }); say(9, 30, 50, 70.2, { vol: 1900 }); say(9, 32, 5, 70.3, { vol: 2500 });
  const [a, b] = tapeOf('KO', utc(at(MON, 9, 33))).rows;
  check('trades make minutes: open, high, low, close, and the volume that the day\'s total grew by; nothing from before the open, no bar for a minute without a trade',
    tapeOf('KO', utc(at(MON, 9, 33))).rows.length === 2 && [a.t, a.o, a.h, a.l, a.c, a.v].join() === [at(MON, 9, 30), 70, 70.4, 70, 70.2, 1900].join() && [b.t, b.o, b.h, b.l, b.c, b.v].join() === [at(MON, 9, 32), 70.3, 70.3, 70.3, 70.3, 600].join(), JSON.stringify([a, b]));
  say(9, 33, 1, 70.35, { vol: 2600, hi: 70.9 }); say(9, 33, 9, 70.3, { vol: 2700, lo: 69.8 }); say(9, 34, 2, 70.5, { vol: 2800, hi: 70.9, lo: 69.8 });
  const [c, d] = tapeOf('KO', utc(at(MON, 9, 35))).rows.slice(2);
  check('... a new high or low of the day between two quotes is in the minute that told of it, and not in the next', c.h === 70.9 && c.l === 69.8 && c.c === 70.3 && d.h === 70.5 && d.l === 70.5, JSON.stringify([c, d]));
  say(9, 34, 1, 80); check('... and a quote older than the newest changes nothing', end(tapeOf('KO', utc(at(MON, 9, 35))), 'rows').c === 70.5);
  say(15, 59, 58, 71, { vol: 9000 }); say(16, 0, 2, 71.5, { vol: 50000 }); const z = end(tapeOf('KO', utc(at(MON, 16, 1))), 'rows');
  check('the closing print ends the last minute of the session; the volume of the closing auction is the day\'s, not that minute\'s', z.t === at(MON, 15, 59) && z.c === 71.5 && z.v === 6200 && z.cum === 50000, JSON.stringify(z));
  const XMAS = Date.UTC(2026, 11, 24) / 1000; forget(); listen('KO', utc(at(XMAS, 12, 50))); hear('KO', 71, utc(at(XMAS, 12, 59, 30))); hear('KO', 72, utc(at(XMAS, 13, 0, 1)));
  check('... at 13:00 on a short day', tapeOf('KO', utc(at(XMAS, 13, 1))).rows.length === 1 && tapeOf('KO', utc(at(XMAS, 13, 1))).rows[0].c === 72);
  forget(); listen('KO', utc(at(MON, 11))); say(11, 0, 5, 70, { vol: 5000 }); say(11, 0, 9, 70, { vol: 5200 });
  check('a page opened later knows no volume before its second quote', tapeOf('KO', utc(at(MON, 11, 1))).rows[0].v === 200);
  leave('KO', utc(at(MON, 11, 1))); listen('KO', utc(at(MON, 11, 1, 15))); const held = tapeOf('KO', utc(at(MON, 11, 1, 16)));
  leave('KO', utc(at(MON, 11, 2))); const gone = tapeOf('KO', utc(at(MON, 11, 2, 30))); listen('KO', utc(at(MON, 11, 2, 30)));
  say(11, 2, 40, 70); leave('KO', utc(at(MON, 11, 3))); listen('KO', utc(at(MON, 11, 4))); const fresh = tapeOf('KO', utc(at(MON, 11, 4)));
  check('a line back within seconds goes on with its tape; after a longer break a new one begins', held && held.rows.length === 1 && !gone && fresh.rows.length === 0 && fresh.since === utc(at(MON, 11, 4)));
  forget(); listen('KO', utc(at(FRI - DAY, 9))); play(at(FRI - DAY, 9), at(MON, 10), [...thu, ...fri, ...mon]); const long = tapeOf('KO', utc(at(MON, 10)));
  check('a tape keeps two sessions, and begins where they do', long.rows.length === 800 && long.since === utc(long.rows[0].t) && long.rows[0].day === FRI - DAY && !grow({ ...copy('1d', at(FRI - 2 * DAY, 17), {}, [...session(FRI - 2 * DAY, 100)]) }, utc(at(MON, 10))), JSON.stringify([long.rows.length, hm(long.rows[0].t)]));
}

// ── onto the end of a series ──
{
  const bad = [], volume = {};
  for (const tf of ALL) for (let k = 0; k < 14; k++) {
    // a copy cut at any second, heard from the open, from before the copy or up to a few seconds after it, moved on in any number of steps
    const cut = at(MON, 9, 31) + Math.floor(rnd() * 21000), since = k % 3 ? cut - Math.floor(rnd() * 900) : at(MON, 9, 28), to = Math.min(at(MON, 15, 59, 59), cut + Math.floor(rnd() * 9000));
    forget(); listen('KO', utc(since));
    const b = copy(tf, cut), want = copy(tf, to);
    for (const [w, p, vol] of mon) { if (w < since || w > to) continue; hear('KO', p, utc(w), { vol, prev: close }); if (w > cut && rnd() < 0.3) grow(b, utc(w)); }
    grow(b, utc(to));
    if (!same(b, want)) bad.push([tf, k, hm(cut), hm(to)]);
    volume[tf] = Math.max(volume[tf] || 0, ...want.v.map((x, i) => Math.abs((b.v[i] || 0) - x) / x));
  }
  check('a copy taken on with the trades heard since is the exchange\'s own series, bar by bar, on every interval', !bad.length, JSON.stringify(bad.slice(0, 5)));
  check('... with its volume: exact but for the minute in which the copy was read', volume['1d'] === 0 && Object.values(volume).every((x) => x < 0.08), JSON.stringify(volume));

  forget(); listen('KO', utc(at(MON, 10))); play(at(MON, 10), at(MON, 10, 30));
  const b = copy('5m', at(MON, 10, 12)), now = utc(at(MON, 10, 30)), first = grow(b, now), again = grow(b, now), v = b.v.join();
  check('... once: the same trades are not put on twice', first && !again && b.v.join() === v && near(b.meta.asof, utc(mon.filter((x) => x[0] <= at(MON, 10, 30)).pop()[0])) && !b.now);
  check('... the series then knows its newest price and when it was the price; one that stood beside the bars is on them', b.meta.last === end(b) && b.tick === b.meta.asof && (() => { const x = { ...copy('5m', at(MON, 10, 12)), now: { price: 1, at: 1, est: false } }; return grow(x, now) && !x.now; })());
  { // the exchange's newest bar lacks trades that the answer knows of; a line whose newest trade is older than the answer changes no close
    const x = copy('5m', at(MON, 10, 27, 30)), w = copy('5m', at(MON, 10, 30)), i = x.t.length - 1, y = copy('5m', at(MON, 10, 28, 30)); x.h[i] = x.l[i] = x.o[i]; y.c[y.c.length - 1] = 50; y.l[y.l.length - 1] = 49;
    check('... the bar that was open when it was read is gone through from its beginning: it may lack a high or a low', grow(x, now) && same(x, w), JSON.stringify([x.h.slice(-2), w.h.slice(-2)]));
    // (two trades that the exchange's bars leave out, one 70 s before the copy's newest trade and one 250 s before it)
    forget(); listen('KO', utc(at(MON, 10))); play(at(MON, 10), at(MON, 10, 23)); hear('KO', 120, utc(at(MON, 10, 23, 10))); play(at(MON, 10, 23, 11), at(MON, 10, 26)); hear('KO', 110, utc(at(MON, 10, 26, 10))); play(at(MON, 10, 26, 11), at(MON, 10, 27, 20));
    const hour = () => copy('1h', at(MON, 10, 27, 20)), read = (b, h, m, s) => { b.fetched = utc(at(MON, h, m, s)); grow(b, b.fetched + 1); return end(b, 'h'); };
    check('... but only its last three minutes, and nothing in a copy read minutes after its newest trade: those bars are final', read(hour(), 10, 27, 21) === 110 && read(hour(), 10, 40, 0) === end(hour(), 'h'), JSON.stringify([read(hour(), 10, 27, 21), read(hour(), 10, 40, 0), end(hour(), 'h')]));
    forget(); listen('KO', utc(at(MON, 10))); play(at(MON, 10), at(MON, 10, 28)); grow(y, utc(at(MON, 10, 28, 31)));
    check('... and its close stays what the answer said, if that is newer than the newest trade heard', y.heard && end(y) === 50 && end(y, 'l') === 49, JSON.stringify([end(y), end(y, 'l')]));
  }
  { // read at 10:12:41, in a minute heard from 10:12:30 on: 200 of its shares were traded since, half of them after the reading
    forget(); listen('KO', utc(at(MON, 10, 12, 30))); [[31, 1000], [41, 1100], [51, 1200]].forEach(([s, vol]) => hear('KO', 100, utc(at(MON, 10, 12, s)), { vol }));
    const x = { ...copy('1m', at(MON, 10, 12, 41)) }, was = end(x, 'v'); x.meta = { ...x.meta, asof: utc(at(MON, 10, 12, 41)) }; grow(x, utc(at(MON, 10, 12, 52)));
    const more = end(x, 'v') - was; hear('KO', 100, utc(at(MON, 10, 12, 58)), { vol: 1300 }); grow(x, utc(at(MON, 10, 12, 59)));
    check('... of a minute heard in part it gets the volume since it was read, by the time that went by, and then by the day\'s total', more > 80 && more < 120 && end(x, 'v') - was - more === 100, JSON.stringify([more, end(x, 'v') - was]));
    forget(); listen('KO', utc(at(MON, 10))); play(at(MON, 10), at(MON, 10, 30));
  }
  // what the tape cannot join on to is left alone
  const left = (x, t = now) => { const was = JSON.stringify(x); return !grow(x, t) && JSON.stringify(x) === was; };
  check('a series that ends minutes before the first trade heard is left as it is, but for a daily one, whose bar of today takes the price', left(copy('5m', at(MON, 9, 50))) && left(copy('1h', at(MON, 9, 50))) && grow(copy('1d', at(MON, 9, 50)), now) && grow(copy('1w', at(MON, 9, 50)), now));
  check('... and so is one with an estimate at its end, an index, a future and a stock abroad', left({ ...copy('5m', at(MON, 10, 12)), live: { kind: 'fill' } }) && ['INDEX', 'FUTURE', 'CURRENCY'].every((type) => left(copy('5m', at(MON, 10, 12), { type }))) && left(copy('5m', at(MON, 10, 12), { tz: 'Europe/London' })));
  const ahead = copy('5m', at(MON, 10, 40)); check('a series that knows trades the line has missed starts the tape again', !grow(ahead, utc(at(MON, 10, 42))) && tapeOf('KO', utc(at(MON, 10, 42))).rows.length === 0 && tapeOf('KO', utc(at(MON, 10, 42))).since === utc(at(MON, 10, 42)));
  // dividend-adjusted closes go with the closes
  forget(); listen('KO', utc(at(MON, 9))); play(at(MON, 9, 30), at(MON, 9, 45)); const adj = { ...copy('1d', at(FRI, 17)) }; adj.a = adj.c.slice(); const mine = own(adj); grow(mine, utc(at(MON, 9, 45)));
  check('dividend-adjusted closes get the new day too, on a chart\'s own copy only', mine.a.length === 3 && near(mine.a[2], mine.c[2]) && adj.a.length === 2 && adj.c.length === 2);
}

// ── the next session ──
{
  const now = utc(at(MON, 9, 31, 30)), start = (since = at(MON, 9)) => { forget(); listen('KO', utc(since)); play(at(MON, 9, 30), at(MON, 9, 31, 30)); };
  start(); const got = ALL.map((tf) => { const b = copy(tf, at(FRI, 17)); return [tf, grow(b, now) && same(b, copy(tf, at(MON, 9, 31, 30)))]; });
  check('the session begins on a copy that ends with the day before, with its first trade, on every interval but the weekly and monthly', got.every(([tf, ok]) => ok === !(tf === '1w' || tf === '1mo')), JSON.stringify(got));
  const no = (b) => { const was = JSON.stringify(b); return !grow(b, now) && JSON.stringify(b) === was; };
  start(at(MON, 9, 31)); check('... not if it was heard from a minute later on', no(copy('5m', at(FRI, 17))));
  start(); check('... nor on one that lacks the end of that day', no(copy('5m', at(FRI, 12))) && no(copy('1d', at(FRI, 12))));
  start(); check('... nor on one that lacks a whole session in between', no(copy('5m', at(FRI, 9))) && no(copy('1d', at(FRI, 9))));
  start(); const split = copy('5m', at(FRI, 17)); for (const k of ['o', 'h', 'l', 'c']) split[k] = split[k].map((x) => x * 1.1); split.meta.last *= 1.1; const untold = { ...split, meta: { ...split.meta } }; delete untold.meta.last;
  check('... nor after a small split it does not know of, whether it says what the close was or not', !grow(split, now) && !grow(untold, now));
  start(); const newer = copy('5m', at(FRI, 17)), top = close * 1.01; newer.meta = { ...newer.meta, asof: utc(at(MON, 9, 31, 40)), last: top }; check('... the answer\'s own price is newer than the line\'s: it is the close of the new bar', grow(newer, utc(at(MON, 9, 31, 41))) && end(newer) === top && end(newer, 'h') === top && newer.meta.last === top && newer.meta.asof === utc(at(MON, 9, 31, 40)));
  { // the shared page, open since the evening before: its file ends then
    start(); const b = { ...copy('5m', at(FRI, 17)) }; b.meta = { ...b.meta, snapshot: utc(at(FRI, 17)) }; grow(b, now); const say = (more) => feedStatus({ ...b, tick: now - 1 }, () => true, now + more, at(MON, 9, 31, 30) + Math.floor(more)).text;
    check('... and says since when its bars are the trades themselves, whatever part of a second it is', say(0) === say(0.7) && / · live trades since 09:30 · /.test(say(0)), JSON.stringify([say(0), say(0.7)]));
    delete b.meta.snapshot; check('... which goes without saying on the local page', !/since/.test(say(0)), say(0));
  }
  // Yahoo's last hourly row of a short day holds trades from after the close (NVDA on 2026-12-24: 0.7% off), and a build of the shared page does not say what the close was
  start(); const hour = copy('1h', at(FRI, 17)); hour.c[hour.c.length - 1] *= 0.993; hour.l[hour.l.length - 1] *= 0.993; delete hour.meta.last; const day = copy('1d', at(FRI, 17)); day.c[day.c.length - 1] *= 0.993; delete day.meta.last;
  check('... but on an intraday one whose last bar misses the official close by a little; a daily close has to be right', grow(hour, now) && end(hour, 't') === at(MON, 9, 30) && !grow(day, now));
  // a chart with the pre-market on it: the first trade of the session takes its place, with a stand-in or without one
  for (const [name, src] of [['a stock', null], ['a stock with a perpetual', 'xyz:KO']]) {
    const b = copy('5m', at(FRI, 17)), n = b.t.length; for (const m of [20, 25]) { b.t.push(at(MON, 9, m)); for (const k of ['o', 'h', 'l', 'c']) b[k].push(101); b.v.push(0); }
    b.live = { kind: 'ext', src, isEst: false, ratio: 0.5, px: 202, asof: utc(at(MON, 9, 29, 50)), read: utc(at(MON, 9, 29, 50)), price: 101, base: close, from: at(FRI, 16), est: [], anchorAge: 9 }; b.now = { price: 101, at: utc(at(MON, 9, 29, 58)), est: false };
    start(); const l = { px: end(mon.filter((x) => x[0] <= at(MON, 9, 31, 30)).map((x) => x[1]), 'length') }, w = at(MON, 9, 31, 30), px = mon.filter((x) => x[0] <= w).pop()[1];
    check(`the first trade of a session clears the pre-market off the chart of ${name} and opens the bar of 9:30`, l && applyPrint(b, px, utc(w) * 1000, w, REGULAR, utc(w) * 1000, w) && !b.live && !b.now && b.t.length === n + 1 && end(b, 't') === at(MON, 9, 30) && end(b) === px, JSON.stringify([b.t.slice(-3).map(hm), b.c.slice(-3), b.live]));
  }
}

// ── the line that hears it ──
const realNow = Date.now; let T = 0; Date.now = () => T * 1000;
class WS { constructor() { this.readyState = 1; } send() {} close() {} }
const lines = []; // (none may keep the process alive)
function open(syms, onTick = () => {}, o = {}) { const l = new YahooLine(onTick, { WebSocketImpl: WS, ...o }); lines.push(l); l.want(syms.map((s) => 'yh:' + s)); l.ws.onopen(); return l; }
const tell = (l, sym, px, w, hours = REGULAR, prev = close, more = {}) => { T = Math.max(T, utc(w)); l.lastMsg = T * 1000; l.receive({ type: 'pricing', message: enc(sym, px, utc(w) * 1000, hours, prev, more) }); };
try {
  const q = readQuote(enc('KO', 70.25, 1.8e12, REGULAR, 70, { vol: 123456789, hi: 70.3, lo: 69.95 }));
  check('a quote is read with the day\'s volume, high and low', q.vol === 123456789 && q.hi === 70.3 && q.lo === 69.95 && near(q.prev, 70, 1e-6) && readQuote(enc('KO', 70.25, 1.8e12, REGULAR)).vol === 0, q);
  forget(); T = utc(at(MON, 9, 29)); const l = open(['KO', '^GSPC', 'LEO-USD', 'EURUSD=X']);
  check('a tape begins for a stock the line listens to, not for an index, a coin or a currency', !!tapeOf('KO') && !['^GSPC', 'LEO-USD', 'EURUSD=X'].some((s) => tapeOf(s)));
  tell(l, 'KO', 100.1, at(MON, 9, 29, 50), 0); tell(l, 'KO', 100.2, at(MON, 9, 30, 2), REGULAR, close, { vol: 500 }); tell(l, 'KO', 100.4, at(MON, 9, 30, 8), REGULAR, close, { vol: 700, hi: 100.5 }); tell(l, 'KO', 100.3, at(MON, 16, 0, 40), 2);
  const r = tapeOf('KO').rows; check('... which has the trades of the session only', r.length === 1 && [r[0].o, r[0].h, r[0].l, r[0].c, r[0].v].join() === '100.2,100.5,100.2,100.4,700', r);
  l.want(['yh:^GSPC']); check('... and ends when nothing needs the stock any more', !tapeOf('KO'));
  T = utc(at(TUE, 10)); const l2 = open(['KO']); tell(l2, 'KO', 100, at(TUE, 10, 0, 5)); T += 300; l2.ws.onclose(); check('a connection that went silent and closed has heard nothing since its last message', !tapeOf('KO'));
  { // a poll's copy of 10:12 at 10:30, a chart that has not been told of any trade since, and one that has them all already
    forget(); T = utc(at(MON, 9, 25)); const l3 = open(['KO']); for (const [w, p, vol] of mon) if (w <= at(MON, 10, 30)) tell(l3, 'KO', p, w, REGULAR, close, { vol });
    const latest = (c) => l3.last.get(c), got = latest('yh:KO'), a = catchUp(copy('5m', at(MON, 10, 12)), latest), b = copy('5m', at(MON, 10, 12)), want = copy('5m', at(MON, 10, 30));
    check('a series just read is brought up to the present with every trade since', same(a, want), JSON.stringify([a.t.length, want.t.length]));
    check('... and so is a chart by the next trade, whatever it has missed', moveBars(b, 'yh:KO', got.px, got.at, got.candle, got) && same(b, want), JSON.stringify([b.t.length, want.t.length]));
    T = utc(at(MON, 10, 30, 20)); const c = catchUp(copy('1d', at(MON, 10, 30, 20)), latest), st = feedStatus(c, () => true, T, at(MON, 10, 30, 20)).text; check('... an answer that has them all is streamed all the same', !c.heard && / · streaming · /.test(st), st);
    for (const [w, p, vol] of mon) if (w > at(MON, 10, 30)) tell(l3, 'KO', p, w, REGULAR, close, { vol });
    const shut = mon[mon.length - 1][1] * 1.001; tell(l3, 'KO', shut, at(MON, 16, 0, 2), REGULAR, close); tell(l3, 'KO', shut * 1.002, at(MON, 16, 0, 30), 2, shut);
    // both dated 16:00:02: the session's own bars hold the closing print, and not the trade outside it
    const twin = catchUp(copy('1d', at(MON, 15, 41)), latest); delete twin.live; twin.meta = { ...twin.meta, asof: utc(at(MON, 16, 0, 2)) };
    check('... a trade after hours in the very second of the closing print counts', moveBars(twin, 'yh:KO', shut * 1.001, utc(at(MON, 16, 0, 2)) * 1000, { hours: 2, prev: shut }, {}, T * 1000) && twin.live && near(twin.live.price, shut * 1.001, 1e-4), JSON.stringify(twin.live));
    const eve = catchUp(copy('5m', at(MON, 15, 41)), latest), day5 = copy('5m', at(MON, 16)), n = day5.t.length;
    check('... and a copy from before the close gets the rest of the session, though the newest trade is one after it', eve.live && eve.live.kind === 'ext' && eve.t.slice(0, n).join() === day5.t.join() && near(eve.c[n - 1], shut, 1e-4) && near(eve.live.price, shut * 1.002, 1e-4), JSON.stringify([n, eve.t.length, eve.c.slice(-3), shut, eve.live]));
  }
  forget(); T = utc(at(TUE, 10)); const b = open(['KO'], () => {}, { board: true }); check('the Markets view\'s own line keeps no tapes', !tapeOf('KO') && !!b);

  // ── the first seconds of a session: the answer knows today's price, its bars still end with the day before ──
  {
    forget(); T = utc(at(MON, 9, 30, 9)); const m0 = { type: 'EQUITY', asof: utc(at(MON, 9, 30)), last: 101, open: true }, mk = (tf, over = {}) => ({ ...copy(tf, at(FRI, 17)), fetched: T, meta: { ...copy(tf, at(FRI, 17)).meta, ...m0, ...over } });
    const quiet = () => undefined, five = catchUp(mk('5m'), quiet), day = catchUp(mk('1d'), quiet), week = catchUp(mk('1w'), quiet), index = catchUp(mk('1d', { type: 'INDEX' }), quiet), row = quoteRow('KO', catchUp(mk('1d'), quiet), quiet), pct = (101 / close - 1) * 100;
    check('9:30:09: a chart whose answer has no bar of today yet shows today\'s price, not the close of the day before', [five, day, index].every((x) => x.now && x.now.price === 101 && !x.now.est && end(x) === close), JSON.stringify([five.now, day.now, index.now]));
    check('... a weekly bar of a new week is left alone, and the row has today\'s change', week.now && week.now.price === 101 && row.q.last === 101 && near(row.q.chg, pct, 1e-6) && row.q.spark.length === 3 && row.print.day === MON && !row.q.est, JSON.stringify([week.now, row.q]));
    const wed = MON + 2 * DAY, mid = { ...copy('1w', at(MON, 16)), meta: { ...copy('1w', at(MON, 16)).meta, asof: utc(at(wed, 9, 30)), last: 102 } }; T = utc(at(wed, 9, 30, 9)); catchUp(mid, quiet); check('... one of a week under way takes the price in', end(mid) === 102 && !mid.now);
    T = utc(at(MON, 9, 30, 9)); const far = catchUp(mk('1d', { last: 10 }), quiet); check('... a price in another unit, or after a split, is not one', !far.now);
    check('... coins, futures and currencies have days of their own', ['CRYPTOCURRENCY', 'FUTURE', 'CURRENCY'].every((type) => !catchUp(mk('1d', { type }), quiet).now));
    // the next trade moves both on, and the same one again changes nothing
    const px = 101.5, t = at(MON, 9, 30, 11); T = utc(t); check('... and the next trade moves both on', moveBars(day, 'yh:KO', px, T * 1000, { t: T * 1000, hours: REGULAR, prev: close }) && day.now.price === px && printRow(row.q, row.print, row.follow, px, T * 1000, REGULAR, T * 1000, { candle: { prev: close } }) && row.q.last === px && row.q.spark.length === 3, [day.now, row.q]);
  }
  { // an alert on a line is judged by today's price, at the time it was the price
    const A = await import('../web/js/alerts.js'), realIo = { ...A.io }, said = [], settle = () => new Promise((ok) => setImmediate(() => setImmediate(ok)));
    try {
      T = utc(at(MON, 9, 29)); const flat = (over) => { const b = copy('5m', at(FRI, 17)); return { ...b, meta: { ...b.meta, ...over } }; };
      A.io.notify = (m) => said.push(m); A.io.latest = () => undefined; A.peek().list.length = 0;
      let serve = flat({ asof: utc(at(FRI, 16)), last: close, open: true }); A.io.getBars = async () => serve;
      const lv = close * 1.004; A.addPriceAlert('KO', lv); await settle(); await A.tick(); const a = A.peek().list[0]; a.side = 'above'; a.asof = utc(at(MON, 9, 29)); a.lastPx = close * 1.006; // (the pre-market stood above it)
      T = utc(at(MON, 9, 30, 9)); serve = flat({ asof: utc(at(MON, 9, 30)), last: close * 1.007, open: true }); await A.tick();
      check('... and an alert is not set off by the close of the day before, dated as if it were today\'s price', a.active && !said.length && near(a.lastPx, close * 1.007, 1e-6), JSON.stringify([said, a.lastPx, close]));
    } finally { Object.assign(A.io, realIo); A.peek().list.length = 0; }
  }

  // ── the shared page: a file that ends minutes ago, and what the page has heard since ──
  {
    const enc8 = (v) => ({ ok: true, status: 200, json: async () => v, arrayBuffer: async () => new TextEncoder().encode(JSON.stringify(v)).buffer }), miss = { ok: false, status: 404, json: async () => ({}), arrayBuffer: async () => new ArrayBuffer(0) }, realFetch = globalThis.fetch, warn = console.warn;
    const TFS = ['1m', '5m', '15m', '1h', '1d'], asked = [];
    // the stand-in trades at twice the stock's price, and from `drift` on 0.4% dearer
    const candles = (drift = Infinity) => { const m = bars('1m', mon); return m.t.map((t, i) => { const k = t >= drift ? 2.008 : 2; return { t: utc(t) * 1000, o: String(m.o[i] * k), h: String(m.h[i] * k), l: String(m.l[i] * k), c: String(m.c[i] * k), v: '1' }; }); };
    let n = 0; const site = async (upto, { perp = true, drift, over = {} } = {}) => {
      const files = {}; for (const tf of ['1m', '5m', '1h', '1d']) { const b = copy(tf, upto); delete b.meta.last; delete b.meta.open; files[`data/${tf}/KO.json`] = { ...b, ...over }; }
      globalThis.fetch = async (u, o) => { u = String(u).split('?')[0]; asked.push(u); if (/hyperliquid/.test(u)) { const r = JSON.parse(o.body).req; return enc8(candles(drift).filter((c) => c.t >= r.startTime && c.t <= T * 1000)); }
        if (u === 'data/stamp.json') return enc8({ generated: utc(upto) + 60, catalog: 'c' }); if (u === 'data/catalog.json') return enc8({ live: {}, stocks: perp ? { KO: 'xyz:KO' } : {}, symbols: [{ symbol: 'KO', tfs: ['1m', '5m', '1h', '1d'], tier: 1 }], file: { KO: 'KO' } }); return files[u] ? enc8(files[u]) : miss; };
      const S = await import('../web/js/static.js?tape=' + ++n); await S.init(); return S; };
    const all = async (S, live = true) => Object.fromEntries(await Promise.all(TFS.map(async (tf) => [tf, await S.bars('KO', tf, live)]))), now = at(MON, 10, 40), CUT = at(MON, 10, 5, 30), truth = (tf) => copy(tf, now);
    console.warn = () => {};
    try {
      for (const perp of [true, false]) {
        T = utc(now); forget(); listen('KO', utc(at(MON, 9, 25))); play(at(MON, 9, 30), now); asked.length = 0;
        const S = await site(CUT, { perp }), got = await all(S), kept = await all(S, false);
        check(`a page open since before the build: its charts are the exchange's own series up to now${perp ? '; the stock\'s perpetual is not even asked' : ', for a stock without a perpetual too'}`, TFS.every((tf) => !got[tf].live && !got[tf].filled && same(got[tf], truth(tf))) && (!perp || !asked.some((u) => /hyperliquid/.test(u))), JSON.stringify(TFS.map((tf) => [tf, !!got[tf].live, same(got[tf], truth(tf))])));
        check('... what tests and scans read is the file as it was published', TFS.every((tf) => same(kept[tf], copy(tf, CUT)) && !kept[tf].heard));
        const st = feedStatus({ ...own(got['5m']), meta: { ...got['5m'].meta, open: true }, tick: T - 2 }, () => true, T, now).text; check('... and the line says since when it is the trades themselves', st === 'KO · streaming · live trades since 10:05 · latest bar Dec 7 10:35 (5 min ago)', st);
      }
      // nothing has traded since the file was read
      T = utc(at(MON, 10, 7)); forget(); listen('KO', utc(at(MON, 9, 25))); play(at(MON, 9, 30), at(MON, 10, 5, 20)); asked.length = 0;
      const calm = await all(await site(CUT)); check('... a stock that has not traded since the build is not estimated either: the page would have heard', TFS.every((tf) => !calm[tf].live && !calm[tf].filled && same(calm[tf], copy(tf, CUT))) && !asked.some((u) => /hyperliquid/.test(u)), JSON.stringify(TFS.map((tf) => [tf, !!calm[tf].live])));
      // opened at 10:20:10 on a file that ends at 10:05:30
      const late = (drift, perp = true) => { T = utc(now); forget(); listen('KO', utc(at(MON, 10, 20, 10))); play(at(MON, 10, 20, 10), now); return site(CUT, { perp, drift }); };
      let got = await all(await late()); const est = (tf) => got[tf].filled.est.map((r) => r.map(hm).join('–')).join(), real = (tf) => { const b = got[tf], w = truth(tf), t = SEC[tf] ? at(MON, 10, 21) : 0; return b.t.every((x, i) => x === w.t[i] && (x < t || (near(b.o[i], w.o[i]) && near(b.h[i], w.h[i]) && near(b.l[i], w.l[i]) && b.c[i] === w.c[i]))); };
      check('a page opened after the build: what it has not heard is filled from the stand-in, and from then on the bars are the trades', TFS.every((tf) => !got[tf].live && got[tf].t.length === truth(tf).t.length && real(tf) && end(got[tf]) === end(truth(tf))), JSON.stringify(TFS.map((tf) => [tf, got[tf].t.length, truth(tf).t.length, real(tf)])));
      check('... only the bars without a trade are marked as estimates', est('1m') === '10:06–10:19' && est('5m') === '10:10–10:15' && est('15m') === '' && est('1h') === '' && !got['1d'].filled && estimateTest(got['5m'])(got['5m'].t.indexOf(at(MON, 10, 15))) && !estimateTest(got['5m'])(got['5m'].t.indexOf(at(MON, 10, 20))), JSON.stringify(TFS.map((tf) => got[tf].filled && est(tf))));
      const say = feedStatus({ ...own(got['1m']), tick: T - 2 }, () => true, T, now).text; check('... and the line says which stretch that is', say === 'KO · streaming · 10:05–10:20 estimated via KO perp, live trades since · latest bar Dec 7 10:39 (60 s ago)', say);
      got = await all(await late(at(MON, 10, 12))); const i = got['1m'].t.indexOf(at(MON, 10, 19)), w = truth('1m');
      check('... a stand-in that has drifted off meanwhile is led to the first trade: no step where the two meet', near(got['1m'].c[i], w.c[i], 5e-4) && near(got['1m'].c[got['1m'].t.indexOf(at(MON, 10, 6))], w.c[w.t.indexOf(at(MON, 10, 6))], 1e-3), JSON.stringify([5, 6, 7, 10, 11, 12, 13, 18, 19, 20].map((m) => { const k = got['1m'].t.indexOf(at(MON, 10, m)); return [m, +((got['1m'].c[k] / w.c[k] - 1) * 1e4).toFixed(1)]; })));
      got = await all(await late(undefined, false)); check('... without a stand-in an intraday chart keeps the end of its file, and the price goes beside it', ['1m', '5m', '1h'].every((tf) => same(got[tf], copy(tf, CUT)) && !got[tf].heard) && end(got['1d']) === end(truth('1d')));
      // after the close: the tape has the closing print
      T = utc(at(MON, 16, 4)); forget(); listen('KO', utc(at(MON, 15, 30))); play(at(MON, 15, 30), at(MON, 16)); hear('KO', 103, utc(at(MON, 16, 0, 1)), { vol: 9e6, prev: close });
      const S = await site(at(MON, 15, 45, 30), { perp: false }), eve = await all(S); check('minutes after the close, on a file from before it: the day ends with the closing print', TFS.every((tf) => end(eve[tf]) === 103 && (tf === '1d' || eve[tf].t.length === copy(tf, at(MON, 16)).t.length)) && end(eve['1d'], 'v') === 9e6, JSON.stringify(TFS.map((tf) => [tf, end(eve[tf]), eve[tf].t.length])));
    } finally { globalThis.fetch = realFetch; console.warn = warn; }
  }

  // ── a session projected from a stand-in (the shared page, before the tape has anything): a real trade is the price for a minute ──
  {
    const t0 = at(MON, 10, 6), fill = () => ({ ...copy('5m', t0), live: { kind: 'fill', src: 'xyz:KO', isEst: true, ratio: 0.5, px: 200, asof: utc(t0), price: 100, anchor: at(MON, 9, 50), anchorAge: 960, from: at(MON, 9, 50), est: [[at(MON, 9, 50), at(MON, 10, 5)]] } });
    forget(); T = utc(t0); let b = fill(); b.c[b.c.length - 1] = 100; let flips = 0, was = 'real'; const px = [];
    for (let s = 1; s <= 200; s++) { // a trade of the stock at 20 s and at 50 s, one of its stand-in every second
      T = utc(t0 + s); const print = s === 20 ? 100.6 : s === 50 ? 100.7 : 0;
      if (print) applyPrint(b, print, T * 1000, t0 + s, REGULAR, T * 1000, t0 + s); applyTick(b, 200 + s / 100, T * 1000, t0 + s); const now = b.live.isEst ? 'est' : 'real'; if (s > 19 && now !== was) { flips++; was = now; } px.push(end(b));
    }
    check('a real trade stands for a minute, however often its stand-in trades, and then the estimate goes on from it', flips === 1 && px[49] === 100.7 && px[108] === 100.7 && b.live.isEst && near(end(b), 202 * b.live.ratio, 1e-6) && near(b.live.ratio, 100.7 / 200.5, 1e-3), JSON.stringify([flips, px[49], px[108], px[199], b.live.ratio]));
    b = fill(); b.meta.asof = utc(at(MON, 9, 50)); T = utc(t0 + 5); applyPrint(b, 100.6, T * 1000, t0 + 5, REGULAR, T * 1000, t0 + 5); T += 3;
    const said = feedStatus(b, () => true, T, t0 + 8).text; check('... the line says so, not that it is an estimate', said === 'KO · last trade 3 s ago, streaming · bars since 09:50 estimated via KO perp' && follows(b).coin === 'xyz:KO', said);
    const r = quoteRow('KO', b, null); check('... and so does its row', !r.q.est && r.q.note === '' && !moveQuote(r.q, r.follow, 210, (T + 20) * 1000) && r.q.last === end(b) && moveQuote(r.q, r.follow, 210, (T + 70) * 1000) && r.q.est && /^Live estimate/.test(r.q.note), r);
  }
} finally { Date.now = realNow; for (const l of lines) { l.wanted.clear(); l.close(); clearInterval(l.ping); clearInterval(l.shifts); clearTimeout(l.timer); } }
done('tape');
