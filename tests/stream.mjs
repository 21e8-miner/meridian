// node tests/stream.mjs — live trades pushed from Hyperliquid (web/js/stream.js): which series
// follow which market, how a trade moves a series, and the socket's subscriptions and reconnects.
import { aggregate, own, sliceBars } from '../web/js/data.js';
import { follows, applyTick, hlCoin, Stream, YahooLine, Streams, readQuote, prints, applyPrint, moveBars, catchUp, turned, quoteRow, moveQuote, printRow, heldTo, trading, REGULAR, OVERNIGHT } from '../web/js/stream.js';
import { forget as noTape } from '../web/js/tape.js';
import { spliceLive, liveAnchor } from '../web/js/static.js';
import { check, done, pricing as enc } from './fixture.mjs';

const NVDA = { sym: 'NVDA', type: 'EQUITY' }; // a watchlist row's instrument, as its print rule has it
const near = (a, b, tol = 1e-9) => Math.abs(a - b) <= tol * Math.max(1, Math.abs(b));
// A 5-minute series whose last two bars are estimates; times are wall clock.
const T0 = 1_800_000_000 - (1_800_000_000 % 300);
const OPEN = 1_794_927_600; // Tuesday 2026-11-17, 10:00 in New York: futures are trading
const series = (extra = {}) => ({
  symbol: 'NQ=F', tf: '5m', t: [T0 - 600, T0 - 300, T0], o: [100, 101, 102], h: [101, 102, 103], l: [99, 100, 101.5], c: [101, 102, 102.5], v: [9, 9, 0],
  meta: { tz: 'America/New_York', open: true }, live: { kind: 'fill', src: 'xyz:XYZ100', ratio: 0.5, isEst: true, asof: OPEN + 1000, price: 102.5, est: [[T0 - 300, T0]], from: T0 - 300 }, ...extra,
});

check('hlCoin: only XYZ: names, upper-cased the way Hyperliquid lists them', hlCoin('XYZ:nvda') === 'xyz:NVDA' && hlCoin('xyz100') === null && hlCoin('XYZ:') === null && hlCoin('NVDA') === null);
check('follows: a live estimate follows its proxy at its ratio', JSON.stringify(follows(series())) === JSON.stringify({ coin: 'xyz:XYZ100', ratio: 0.5, kind: 'fill' }));
check('follows: a Hyperliquid market follows itself', JSON.stringify(follows({ ...series({ symbol: 'XYZ:NVDA', live: undefined }), meta: { exchange: 'Hyperliquid' } })) === JSON.stringify({ coin: 'xyz:NVDA', ratio: 1, kind: 'native' }));
check('follows: nothing for real prints, a missing ratio or no live at all',
  follows(series({ live: { kind: 'ext', src: null, isEst: false, asof: 1 } })) === null && follows(series({ live: { kind: 'fill', src: 'xyz:X', isEst: true, asof: 1 } })) === null &&
  follows(series({ live: undefined })) === null && follows(null) === null);

{
  const b = series(), ok = applyTick(b, 210, (OPEN + 2000) * 1000, T0 + 120);
  check('a trade moves the newest estimate: close = trade x ratio, high stretched, earlier bars untouched',
    ok && b.c[2] === 105 && b.h[2] === 105 && b.l[2] === 101.5 && b.c[1] === 102 && b.live.price === 105 && b.live.tick === OPEN + 2000 && b.live.asof === OPEN + 1000);
  applyTick(b, 200, (OPEN + 2001) * 1000, T0 + 130);
  check('a lower trade stretches the low', b.c[2] === 100 && b.l[2] === 100 && b.h[2] === 105);
}
{
  const b = series(), before = JSON.stringify(b);
  const ok = applyTick(b, 210, (OPEN + 1000) * 1000, T0 + 120), { tick, ...live } = b.live;
  check('a trade no newer than the poll changes no price: it is only noted as heard', ok === false && tick === OPEN + 1000 && JSON.stringify({ ...b, live }) === before);
}
{
  const b = series(), ok = applyTick(b, 210, (OPEN + 2000) * 1000, T0 + 300);
  check('once the clock leaves the newest bar only the live price moves (the next poll adds the bar)', ok && b.c[2] === 102.5 && b.live.price === 105 && !b.now);
  // the shared page: a fund's published minutes end with the last build, and its quotes go on
  const r = series({ symbol: 'RTY=F', live: { ...series().live, src: 'yh:IWM', ratio: 10 } }), all = new Streams(() => {}, { WebSocketImpl: null });
  check('a Russell future follows the prints of its fund, a bitcoin future the main Hyperliquid market', follows(r).coin === 'yh:IWM' && all.line('yh:IWM') === all.lines.yh && all.line('BTC') === all.lines.xyz
    && applyTick(r, 21, (OPEN + 2000) * 1000, T0 + 120, { t: (OPEN + 2000) * 1000, hours: 1 }) && r.c[2] === 210);
  check('... and past the end of its bars the price is kept beside them, as an estimate', applyTick(r, 22, (OPEN + 3000) * 1000, T0 + 600, { t: (OPEN + 3000) * 1000, hours: 1 }) && r.c[2] === 210 && r.t.length === 3 && JSON.stringify(r.now) === JSON.stringify({ price: 220, at: OPEN + 3000, est: true }));
}
{
  // Tuesday 17:10: the future shut at 17:00 and its stand-in trades on
  const at = (h, m) => OPEN + (h - 10) * 3600 + m * 60, D = OPEN - 5 * 3600 - 10 * 3600;
  const day = () => series({ tf: '1d', t: [D - 172800, D - 86400, D], live: { ...series().live, asof: at(16, 58) } }), b = day(), before = JSON.stringify(b);
  check('a shut future does not move with its stand-in, which trades on', applyTick(b, 230, at(17, 10) * 1000, D + 17 * 3600 + 600) === false && JSON.stringify(b) === before
    && applyTick(day(), 230, at(16, 59) * 1000, D + 17 * 3600 - 60) && applyTick(day(), 230, at(18, 1) * 1000, D + 18 * 3600 + 60));
  check('... nor at the weekend or on a holiday; everything else trades whenever a print says so', !trading('NQ=F', (OPEN + 4 * 86400) * 1000) && !trading('RTY=F', Date.UTC(2026, 11, 25, 15)) && trading('NVDA', (OPEN + 4 * 86400) * 1000) && trading('ZEC-USD', (OPEN + 4 * 86400) * 1000));
}
{
  const live = series().live, a = series({ live }), w = { ...series({ live }), tf: '1h', t: [T0 - 3600, T0], o: [1, 2], h: [3, 4], l: [0.5, 1], c: [2, 3], v: [0, 0] };
  applyTick(a, 210, (OPEN + 2000) * 1000, T0 + 60); const second = applyTick(w, 210, (OPEN + 2000) * 1000, T0 + 60);
  check('two timeframes sharing one live object both move (the poll time is not overwritten)', second && a.c[2] === 105 && w.c[1] === 105 && w.h[1] === 105);
}
{
  const ext = series({ symbol: 'NVDA', live: { kind: 'ext', src: 'xyz:NVDA', ratio: 2, isEst: true, asof: 1000, price: 1, base: 1, est: [] } });
  const day = { ...ext, tf: '1d', t: [T0 - 86400, T0 - 3600 * 9], o: [1, 2], h: [3, 4], l: [0.5, 1], c: [2, 3], v: [5, 5], live: { ...ext.live } };
  applyTick(ext, 60, 2_000_000, T0 + 60); applyTick(day, 60, 2_000_000, T0 + 60);
  check('outside regular hours: the intraday estimate moves; the daily bar (the session) does not, only its indicated price',
    ext.c[2] === 120 && day.c[1] === 3 && day.h[1] === 4 && day.live.price === 120);
}
{
  const nat = { symbol: 'XYZ:GOLD', tf: '1m', t: [T0], o: [10], h: [11], l: [9], c: [10.5], v: [3], meta: { exchange: 'Hyperliquid', tz: 'UTC', asof: 1000 }, fetched: 1000 };
  check('a Hyperliquid chart takes the trade price itself', applyTick(nat, 12.25, 2_000_000, T0 + 30) && nat.c[0] === 12.25 && nat.h[0] === 12.25);
  check('a bad price is ignored', applyTick(nat, 0, 2_100_000, T0 + 31) === false && applyTick(nat, NaN, 2_100_000, T0 + 31) === false && nat.c[0] === 12.25);
  const cdl = (t, o, h, l, c, v) => ({ t: t * 1000, o: String(o), h: String(h), l: String(l), c: String(c), v: String(v) });
  check('1-minute Hyperliquid chart: the pushed candle replaces the forming bar exactly',
    applyTick(nat, 11, 2_200_000, T0 + 40, cdl(T0, 10, 12.5, 8.5, 11, 7)) && nat.t.length === 1 && nat.o[0] === 10 && nat.h[0] === 12.5 && nat.l[0] === 8.5 && nat.c[0] === 11 && nat.v[0] === 7);
  check('... and a candle of the next minute opens a new bar at once',
    applyTick(nat, 11.5, 2_300_000, T0 + 61, cdl(T0 + 60, 11, 11.5, 11, 11.5, 1)) && nat.t.length === 2 && nat.t[1] === T0 + 60 && nat.c[1] === 11.5 && nat.v[1] === 1);
  check('... while a candle older than the newest bar is ignored', applyTick(nat, 9, 2_400_000, T0 + 62, cdl(T0, 9, 9, 9, 9, 1)) === false && nat.c[0] === 11 && nat.t.length === 2);
  const h1 = { symbol: 'XYZ:GOLD', tf: '1h', t: [T0 - (T0 % 3600)], o: [10], h: [11], l: [9], c: [10], v: [5], meta: { exchange: 'Hyperliquid', tz: 'UTC', asof: 1000 } };
  const next = h1.t[0] + 3600;
  check('hourly Hyperliquid chart: a trade inside the hour moves it; one past the hour opens the next on its UTC grid',
    applyTick(h1, 10.8, 2_000_000, h1.t[0] + 100) && h1.c[0] === 10.8 && applyTick(h1, 10.9, 2_100_000, next + 5) && h1.t.length === 2 && h1.t[1] === next && h1.o[1] === 10.9 && h1.v[1] === 0);
  // 5m: the bar is the one holding the pushed candle's minute, whatever the page's clock says
  const B0 = T0 - (T0 % 300), five = () => ({ symbol: 'XYZ:GOLD', tf: '5m', t: [B0], o: [10], h: [11], l: [9], c: [10], v: [5], meta: { exchange: 'Hyperliquid', tz: 'UTC', asof: 1000 } });
  const f1 = five(), lateOld = applyTick(f1, 10.4, 2_000_000, B0 + 301, cdl(B0 + 240, 10, 10.4, 10, 10.4, 1));
  check('a push for the old bar\'s last minute, handled just after the boundary, closes the old bar and opens none', lateOld && f1.t.length === 1 && f1.c[0] === 10.4);
  const f2 = five(), early = applyTick(f2, 10.6, 2_000_000, B0 + 297, cdl(B0 + 300, 10.6, 10.6, 10.6, 10.6, 1));
  check('a push for the next bar\'s first minute opens it even if the page\'s clock runs a few seconds slow', early && f2.t.length === 2 && f2.t[1] === B0 + 300 && f2.o[1] === 10.6 && f2.c[0] === 10 && f2.h[0] === 11);
  const f3 = five(); f3.t.push(B0 + 300); f3.o.push(10); f3.h.push(10); f3.l.push(10); f3.c.push(10); f3.v.push(0);
  check('a push older than the newest bar is ignored', applyTick(f3, 9, 2_000_000, B0 + 301, cdl(B0 + 240, 9, 9, 9, 9, 1)) === false && f3.c[0] === 10 && f3.c[1] === 10);
  const wk = { ...h1, tf: '1w', t: [0], o: [1], h: [1], l: [1], c: [1], v: [1] };
  check('a weekly or monthly Hyperliquid chart follows nothing (no subscription, no "streaming")', follows(wk) === null && follows({ ...wk, tf: '1mo' }) === null && follows({ ...wk, tf: '1d' }) !== null);
  check('weekly and monthly bars are left to the poll', applyTick(wk, 2, 2_000_000, 9e9) === false && wk.c[0] === 1);
}

// ── the socket, against a stand-in ──
{
  const made = [];
  class FakeWS { constructor(url) { this.url = url; this.readyState = 0; this.sent = []; made.push(this); } send(m) { this.sent.push(JSON.parse(m)); } close() { this.readyState = 3; this.onclose && this.onclose(); } }
  const open = (ws) => { ws.readyState = 1; ws.onopen(); };
  const ticks = [];
  const s = new Stream((c, p, at) => ticks.push([c, p]), { WebSocketImpl: FakeWS });
  s.want(new Set(['xyz:XYZ100', 'xyz:GOLD']));
  check('one socket opens when something is wanted', made.length === 1 && made[0].url === 'wss://api.hyperliquid.xyz/ws');
  open(made[0]);
  const subs = (ws, m, type = 'candle') => ws.sent.filter((x) => x.method === m && x.subscription.type === type).map((x) => x.subscription.coin).sort();
  check('each wanted market is subscribed once, as 1-minute candles and as trades', JSON.stringify(subs(made[0], 'subscribe', 'trades')) === '["xyz:GOLD","xyz:XYZ100"]' && made[0].sent.length === 4 && JSON.stringify(subs(made[0], 'subscribe')) === '["xyz:GOLD","xyz:XYZ100"]' && made[0].sent.every((x) => x.subscription.type === 'trades' || x.subscription.interval === '1m'));
  made[0].onmessage({ data: JSON.stringify({ channel: 'candle', data: { s: 'xyz:GOLD', c: '4100.5', t: 0 } }) });
  made[0].onmessage({ data: JSON.stringify({ channel: 'candle', data: { s: 'xyz:OTHER', c: '1' } }) });
  made[0].onmessage({ data: 'not json' });
  made[0].onmessage({ data: JSON.stringify({ channel: 'pong' }) });
  check('trades of wanted markets reach the page; others, pongs and junk do not', ticks.length === 1 && ticks[0][0] === 'xyz:GOLD' && ticks[0][1] === 4100.5 && s.latest('xyz:GOLD').px === 4100.5);
  s.want(new Set(['xyz:XYZ100', 'xyz:SP500']));
  check('changing what is wanted subscribes the new and drops the old (and its last trade)',
    JSON.stringify(subs(made[0], 'unsubscribe')) === '["xyz:GOLD"]' && subs(made[0], 'subscribe').includes('xyz:SP500') && !s.latest('xyz:GOLD'));
  const realSet = globalThis.setTimeout, waits = []; globalThis.setTimeout = (f, ms) => { waits.push(ms); return 0; };
  try { made[0].close(); s.retry(); } finally { globalThis.setTimeout = realSet; }
  check('a dropped line is retried with growing waits', waits.length >= 2 && waits[1] > waits[0] && !s.connected);
  s.open(); open(made[made.length - 1]);
  check('a new line subscribes everything wanted again', JSON.stringify(subs(made[made.length - 1], 'subscribe')) === '["xyz:SP500","xyz:XYZ100"]');
  clearInterval(s.ping);
  // nothing followed any more: the old subscriptions are dropped, the line stays up
  const live = made[made.length - 1], n0 = made.length;
  s.want(new Set());
  check('wanting nothing unsubscribes everything and forgets the last trades, without closing or reopening',
    JSON.stringify(subs(live, 'unsubscribe')) === '["xyz:SP500","xyz:XYZ100"]' && subs(live, 'unsubscribe', 'trades').length === 2 && s.connected && made.length === n0 && !s.latest('xyz:XYZ100'));
  s.want(new Set(['xyz:GOLD']));
  check('... and wanting something again subscribes on the same line', subs(live, 'subscribe').filter((c) => c === 'xyz:GOLD').length === 1 && made.length === n0);
}
{
  // trades arrive before the candle that includes them: they set the price, the candle fills in the rest
  const made = [], got = [], realNow = Date.now;
  class WS { constructor() { this.readyState = 1; this.sent = []; made.push(this); } send(m) { this.sent.push(m); } close() { this.readyState = 3; } }
  const M = 1798300020000, T = (px, t) => ({ coin: 'xyz:GOLD', px: String(px), time: t }); // M: the start of a minute
  let clock = M + 5000;
  Date.now = () => clock;
  try {
    const s = new Stream((c, px, at, candle) => got.push([px, candle]), { WebSocketImpl: WS });
    s.want(new Set(['xyz:GOLD'])); made[0].onopen(); clearInterval(s.ping);
    const push = (channel, data) => made[0].onmessage({ data: JSON.stringify({ channel, data }) });
    const candle = (t, c, h = c, l = c) => push('candle', { s: 'xyz:GOLD', t, o: '100', h: String(h), l: String(l), c: String(c), v: '3' });
    push('trades', [T(90, M - 90000), T(91, M - 60000)]);
    check('the first message is a snapshot of old trades: it moves nothing', got.length === 0 && !s.latest('xyz:GOLD'));
    candle(M, 100);
    check('... nor does it colour the first candle', got.length === 1 && got[0][0] === 100);
    push('trades', [T(101, M + 4000), T(102, M + 4100)]);
    check('later trades each reach the page, in order, with their own time', got.length === 3 && got[1][0] === 101 && got[2][0] === 102 && got[2][1].t === M + 4100 && s.latest('xyz:GOLD').px === 102);
    clock += 200; candle(M, 101, 101, 99);
    check('a candle trailing a newer trade does not take the price back', got[3][0] === 102 && got[3][1].c === 102 && got[3][1].h === 102 && got[3][1].l === 99);
    clock = M + 60100; push('trades', [T(105, M + 60050)]); candle(M, 103, 104, 99);
    check('... and one for the minute before keeps that minute as it was', got[5][0] === 105 && got[5][1].c === '103' && got[5][1].h === '104');
    clock += 5000; candle(M + 60000, 104);
    check('with no trade lately the candle is the news', got[6][0] === 104 && got[6][1].c === '104');
    push('trades', [T(1, M)]);
    check('a trade older than the last one is ignored', got.length === 7);
    // a trade opens a bar on a native 1-minute chart; the candle then gives it its true range and volume
    const b = { symbol: 'XYZ:GOLD', tf: '1m', t: [M / 1000], o: [100], h: [104], l: [99], c: [103], v: [3], meta: { tz: 'UTC', type: 'PERP', exchange: 'Hyperliquid' } };
    applyTick(b, 105, clock, clock / 1000, { t: M + 60050 });
    const opened = b.t.length === 2 && b.t[1] === M / 1000 + 60 && b.c[1] === 105 && b.v[1] === 0 && b.c[0] === 103;
    applyTick(b, 105, clock, clock / 1000, { t: M + 60000, o: '104.5', h: '105.5', l: '104', c: '105', v: '7' });
    check('a trade opens the new minute on an XYZ: chart and its candle completes it', opened && b.t.length === 2 && b.o[1] === 104.5 && b.h[1] === 105.5 && b.l[1] === 104 && b.v[1] === 7, b);
  } finally { Date.now = realNow; }
}
{
  // the line cannot be opened: asking again during a wait must not cut the wait short
  const made = [], waits = [], fire = [];
  class DeadWS { constructor() { this.readyState = 0; made.push(this); } send() {} close() { this.readyState = 3; this.onclose && this.onclose(); } }
  const realSet = globalThis.setTimeout, realClear = globalThis.clearTimeout;
  globalThis.setTimeout = (f, ms) => { waits.push(ms); fire.push(f); return 0; }; globalThis.clearTimeout = () => {};
  try {
    const s = new Stream(() => {}, { WebSocketImpl: DeadWS });
    s.want(new Set(['xyz:GOLD']));
    for (let i = 0; i < 6; i++) { made[made.length - 1].close(); s.want(new Set(['xyz:GOLD'])); s.want(new Set(['xyz:GOLD'])); fire[fire.length - 1](); }
    check('while a retry is waiting, want() opens nothing: one attempt per wait, and the waits keep growing',
      made.length === 7 && JSON.stringify(waits) === '[1000,2000,4000,8000,16000,30000]', [made.length, waits]);
  } finally { globalThis.setTimeout = realSet; globalThis.clearTimeout = realClear; }
}
{
  // the chart follows bars the stream opened (chart.js tick), as it follows a poll's longer series
  globalThis.window = globalThis.window || { addEventListener() {}, removeEventListener() {}, devicePixelRatio: 1 };
  globalThis.document = globalThis.document || { documentElement: { dataset: {} }, createElement: () => ({ style: {}, append() {}, classList: { add() {}, toggle() {} }, addEventListener() {}, getContext: () => ({}) }), getElementById: () => null, addEventListener() {} };
  const { Chart } = await import('../web/js/chart.js');
  const ch = { bars: null, view: { right: 0, barW: 8, yScale: 1 }, msgEl: {}, inds: [], auto: {}, buildLegend() {}, invalidate() {}, updateLegend() {}, resetView: Chart.prototype.resetView };
  const M0 = T0 - (T0 % 60), mk = (n, asof) => ({ symbol: 'XYZ:NVDA', tf: '1m', t: Array.from({ length: n }, (_, i) => M0 + 60 * i), o: Array(n).fill(10), h: Array(n).fill(11), l: Array(n).fill(9), c: Array(n).fill(10), v: Array(n).fill(1), meta: { exchange: 'Hyperliquid', tz: 'UTC', asof } });
  let n = 100, bars = mk(n, M0 + 60 * (n - 1) + 5);
  Chart.prototype.setBars.call(ch, bars, { keepView: false });
  const margin0 = ch.view.right - (n - 1), margins = [];
  for (let m = 0; m < 10; m++) {
    const tNew = M0 + 60 * n;
    applyTick(bars, 10.2, (tNew + 2) * 1000, tNew + 2, { t: tNew * 1000, o: '10', h: '10.5', l: '9.5', c: '10.2', v: '3' }); Chart.prototype.tick.call(ch); // the stream opens the bar
    margins.push(ch.view.right - (bars.t.length - 1));
    n++; bars = mk(n, tNew + 20); Chart.prototype.setBars.call(ch, bars, { keepView: true });                                                    // then the poll replaces the series
    margins.push(ch.view.right - (n - 1));
  }
  check('bars opened by the stream keep the newest bar in view: the right margin never shrinks', margin0 > 0 && margins.every((x) => x === margin0), [margin0, margins.join()]);
}

// ── alerts checked on every trade (web/js/alerts.js) ──
{
  const { watchFor, liveCross } = await import('../web/js/alerts.js');
  const fut = series({ live: { ...series().live, asof: 1000 } }), w = watchFor(fut, 1_900_000);
  const { watchFor: wf0 } = await import('../web/js/alerts.js');
  check('an alert on a future with a live estimate watches its proxy at the estimate\'s ratio, from the poll\'s time',
    JSON.stringify(wf0(fut, 1_500_000)) === JSON.stringify({ coin: 'xyz:XYZ100', ratio: 0.5, asof: 1000, at: 1_500_000 }) && w.at > 0);
  const nat = watchFor({ symbol: 'XYZ:GOLD', tf: '1d', t: [T0], o: [1], h: [1], l: [1], c: [1], v: [1], meta: { exchange: 'Hyperliquid', asof: 500 } });
  check('... and one on a Hyperliquid market watches the market itself', nat.coin === 'xyz:GOLD' && nat.ratio === 1 && nat.asof === 500);
  check('a stock\'s overnight estimate and a plain series are not watched (the minute check reads real prints)',
    watchFor(series({ symbol: 'NVDA', live: { kind: 'ext', src: 'xyz:NVDA', ratio: 2, isEst: true, asof: 1 } })) === null && watchFor(series({ live: undefined })) === null);
  const a = { active: true, side: 'below', level: 105 };
  check('a trade that carries the price across the level is a cross', liveCross(a, w, 'xyz:XYZ100', 210.2, 2_000_000) === 'above');
  check('one that leaves it on the same side is not', liveCross(a, w, 'xyz:XYZ100', 209.8, 2_000_000) === null && liveCross({ ...a, side: 'above' }, w, 'xyz:XYZ100', 209.8, 2_000_000) === 'below');
  check('no cross from another market, a trade no newer than the check, a bad price, or an alert that is paused or has no side yet',
    liveCross(a, w, 'xyz:GOLD', 300, 2_000_000) === null && liveCross(a, w, 'xyz:XYZ100', 300, 1_000_000) === null && liveCross(a, w, 'xyz:XYZ100', NaN, 2_000_000) === null &&
    liveCross({ ...a, active: false }, w, 'xyz:XYZ100', 300, 2_000_000) === null && liveCross({ ...a, side: null }, w, 'xyz:XYZ100', 300, 2_000_000) === null && liveCross(a, null, 'xyz:XYZ100', 300, 2_000_000) === null);
}

// ── the minute check and the trade check together (alerts.js tick / onTick), on stand-in data ──
{
  const A = await import('../web/js/alerts.js');
  const { bus } = await import('../web/js/util.js');
  const said = [], asked = [];
  let saves = 0; bus.on('alerts', () => saves++);
  A.io.notify = (m) => said.push(m);
  const liveBars = (close, asof) => ({ ...series({ live: { kind: 'fill', src: 'xyz:XYZ100', ratio: 0.5, isEst: true, asof, price: close } }), tf: '1d', c: [101, 102, close] });
  // a request the test answers when it chooses
  let gate = null; const held = () => new Promise((res) => { gate = res; });
  let skip = 0; // ms the test lets pass at a stroke
  const realNow = Date.now, began = realNow(); Date.now = () => OPEN * 1000 + (realNow() - began) + skip; // while futures trade, whenever the test is run
  const now = () => Math.floor(Date.now() / 1000);
  let serve = async () => liveBars(100, now() - 5);
  A.io.getBars = (sym, tf, opts) => { asked.push({ sym, tf, ...opts }); return serve(); };
  const settle = async () => { for (let i = 0; i < 20; i++) await Promise.resolve(); };

  A.addPriceAlert('NQ=F', 105); await settle();
  const a = A.peek().list[0];
  check('a new alert takes its side from a fresh read (not a copy up to 50 s old) and watches the market', asked[0].maxAge <= 3000 && a.side === 'below' && [...A.streamCoins()].join() === 'xyz:XYZ100');
  await A.tick(); await settle();
  check('later checks may use the cached copy', asked[asked.length - 1].maxAge === 50000);

  // the trade crosses while the minute check's request is out: one alert, not two
  serve = held; const p = A.tick(); await settle();
  A.onTick('xyz:XYZ100', 212, Date.now());              // 212 x 0.5 = 106, above 105
  gate(liveBars(106, now())); await p; await settle();
  check('a cross seen by a trade while the minute check is in flight fires once', said.length === 1 && /crossed above 105.*live\)$/.test(said[0]) && A.peek().log.length === 1 && !a.active, said);

  // an alert on something no market follows: a quiet minute writes nothing
  serve = async () => ({ ...series({ live: undefined }), symbol: 'SPY', tf: '1d' });
  A.addPriceAlert('SPY', 500); await settle();
  const before = saves; await A.tick(); await settle(); await A.tick(); await settle();
  check('a quiet minute check of an unwatched alert saves and announces nothing', saves === before, [before, saves]);

  // the minute check starts failing: the watch goes, so trades are not judged on an old level
  serve = async () => liveBars(100, now() - 5); skip += 60_000; // (these bars are newer than the trade above)
  A.addPriceAlert('ES=F', 105); await settle();
  const e = A.peek().list[0];
  check('(set-up) the new alert is watched', A.peek().watch.has(e.id) && e.side === 'below');
  serve = async () => { throw new Error('server stopped'); };
  await A.tick(); await settle();
  A.onTick('xyz:XYZ100', 230, Date.now());
  check('a failed minute check drops the watch: a later trade does not fire the alert', !A.peek().watch.has(e.id) && e.active && said.length === 1 && e.error === 'server stopped', said);
  check('a watch older than its limit is not used either', A.liveCross({ active: true, side: 'below', level: 105 }, { coin: 'c', ratio: 1, asof: 0, at: 1_000_000 }, 'c', 200, 1_000_000 + A.WATCH_MAX_AGE + 1) === null
    && A.liveCross({ active: true, side: 'below', level: 105 }, { coin: 'c', ratio: 1, asof: 0, at: 1_000_000 }, 'c', 200, 1_000_000 + A.WATCH_MAX_AGE) === 'above');

  // deleted while its request was out: nothing fires
  serve = held; A.addPriceAlert('GC=F', 105); await settle();
  const g = A.peek().list[0]; g.side = 'below';
  A.peek().list.splice(0, 1); // (the view's Delete replaces the list; either way the alert is gone)
  gate(liveBars(200, now())); await settle(); await settle();
  check('an alert removed while its request was out does not fire', said.length === 1 && g.active, said);

  // 17:05: the future is shut, its stand-in is not
  skip += 60_000; serve = async () => liveBars(100, now() - 5); gate(liveBars(100, now())); for (let i = 0; i < 5; i++) await settle(); // (the rest of the check above)
  A.addPriceAlert('YM=F', 105); for (let i = 0; i < 5; i++) await settle();
  const y = A.peek().list[0], tenOpen = Date.now;
  Date.now = () => tenOpen() + 7 * 3600_000 + 300_000; A.peek().watch.get(y.id).at = Date.now();
  A.onTick('xyz:XYZ100', 230, Date.now());
  const quiet = said.length === 1 && y.active && e.active;
  Date.now = tenOpen; A.peek().watch.get(y.id).at = Date.now(); A.onTick('xyz:XYZ100', 230, Date.now() + 1000);
  check('an alert on a future is not set off by its stand-in while the future is shut', quiet && said.some((m) => m.startsWith('YM=F crossed above')) && !y.active, said);

  // ── the shared page: bars as old as its last build, held against a side that live quotes have set ──
  const all = async () => { for (let i = 0; i < 6; i++) await settle(); };
  const built = () => now() - 900; // read a quarter of an hour ago
  const old = {
    'RTY=F': (px, asof) => ({ symbol: 'RTY=F', tf: '1d', t: [T0 - 86400, T0], o: [2000, 2000], h: [2000, px], l: [2000, 2000], c: [2000, px], v: [1, 1], meta: { type: 'FUTURE', tz: 'America/New_York', open: true, asof: asof - 600 }, live: { kind: 'fill', isEst: true, src: 'yh:IWM', ratio: 10, asof, price: px } }),
    KO: (px, asof, more = {}) => ({ symbol: 'KO', tf: '1d', t: [T0 - 86400, T0], o: [200, 200], h: [200, px], l: [200, 200], c: [200, px], v: [1, 1], meta: { type: 'EQUITY', tz: 'America/New_York', open: true, asof }, ...more }),
  };
  A.peek().list.forEach((x) => { x.active = false; });
  for (const [sym, feed, level, was, live] of [['RTY=F', 'yh:IWM', 2020, 2010, 203.2], ['KO', 'yh:KO', 202, 201, 203.2]]) {
    said.length = 0; skip += 3_600_000 / 4; const at = built(); serve = async () => old[sym](was, at);
    A.addPriceAlert(sym, level); await all();
    const x = A.peek().list[0], first = x.side; // bars this old do not say which side the price is on now
    A.onTick(feed, live, Date.now(), { t: Date.now(), hours: REGULAR });
    const side = x.side; skip += 61_000; await A.tick(); await all(); skip += 61_000; await A.tick(); await all();
    check(`${sym}: bars from the last build do not contradict the side a live quote has set since`, first === null && side === 'above' && x.active && x.side === 'above' && !said.length && near(x.lastPx, sym === 'KO' ? 203.2 : 2032), [first, side, x.side, x.active, said.join(' / ')]);
    // fired on the way down, then re-armed: the same old bars say nothing about it either
    A.onTick(feed, live * 0.99, Date.now(), { t: Date.now(), hours: REGULAR });
    const fired = said.length === 1 && !x.active; x.active = true; x.side = null; x.firedAt = null; // (what Re-arm does)
    await A.tick(); await all(); skip += 61_000; await A.tick(); await all();
    check(`... a re-armed one starts from the newest price known, not from those bars`, fired && x.active && x.side === 'below' && said.length === 1, [fired, x.side, x.active, said.join(' / ')]);
    // a newer build is news again
    const fresh = now(); serve = async () => old[sym](sym === 'KO' ? 204 : 2040, fresh); await A.tick(); await all();
    check('... and bars newer than the last quote are judged again', !x.active && said.length === 2 && / crossed above /.test(said[1]) && !/live\)$/.test(said[1]), said.join(' / '));
  }
  { // the page was reloaded: what the alert was last judged by is kept with it
    said.length = 0; const at = built(); serve = async () => ({ ...old['RTY=F'](2010, at), live: { ...old['RTY=F'](2010, at).live, src: 'yh:DIA' } });
    A.peek().list.unshift({ id: 'kept', kind: 'price', symbol: 'YM=F', price: 2020, active: true, side: 'above', lastPx: 2032, asof: now() - 30, created: 1 });
    await A.tick(); await all(); const x = A.peek().list[0];
    check('after a reload, bars older than the price that set an alert\'s side do not fire it', x.active && x.side === 'above' && !said.length, said.join(' / '));
    x.active = false;
  }
  { // 16:01: the session is over, the last build is from 15:45
    said.length = 0; skip += 600_000; const at = built(); serve = async () => old.KO(201, at); A.addPriceAlert('KO', 202); await all();
    const x = A.peek().list[0]; A.onTick('yh:KO', 203.2, Date.now(), { t: Date.now(), hours: REGULAR });
    const over = { meta: { type: 'EQUITY', tz: 'America/New_York', open: false, asof: at } }, ext = { live: { kind: 'ext', src: null, isEst: false, asof: now() + 61, price: 203, base: 201 } };
    skip += 61_000; serve = async () => old.KO(201, at, over); await A.tick(); await all(); const a1 = x.active;
    serve = async () => old.KO(201, at, { ...over, ...ext }); await A.tick(); await all();
    check('... nor do they once the session has ended, with or without after-hours prints beside them', a1 && x.active && x.side === 'above' && !said.length, [a1, x.side, said.join(' / ')]);
    A.onTick('yh:KO', 150, Date.now(), { t: Date.now(), hours: 2 }); A.addPriceAlert('KO', 202.5); await all();
    const y2 = A.peek().list[0]; check('... and one made then starts from the session\'s last print, not from an after-hours one', y2.side === 'above', y2.side);
    x.active = false; y2.active = false;
  }
  { // at night the polls know nothing of the trades pushed here: 136 to 135.2, and a line at 135.5 that no trade has touched
    said.length = 0; const wall = (s) => s - 5 * 3600, U = now() - 3600, eve = Math.floor((U - 72 * 3600) / 3600) * 3600; // (the last print of the session: three days ago)
    const usd = (perp) => { const asof = now() - 2, last = Math.floor(wall(asof) / 300) * 300; return { symbol: 'USO', tf: '5m', t: [last - 300, last], o: [136, 136], h: [136, 136], l: [136, 136], c: [136, 136], v: [0, 0], meta: { type: 'ETF', tz: 'America/New_York', open: false, asof: eve }, live: { kind: 'ext', src: 'xyz:CL', ratio: 1.7, isEst: true, asof, read: asof, price: perp * 1.7, base: 136, anchor: wall(eve), anchorAge: asof - eve, from: wall(eve), est: [] } }; };
    const trade = { px: 135.2, at: U * 1000, candle: { t: U * 1000, hours: OVERNIGHT }, sure: true, ratio: 1.69, path: [[U, 1.69]] };
    A.io.latest = (c) => (c === 'yh:USO' ? trade : undefined); const cached = usd(80), was = JSON.stringify(cached); serve = async () => cached;
    A.addLineAlert('USO', '5m', { type: 'hline', pts: [{ t: 0, p: 135.5 }] }); await all();
    const x = A.peek().list[0], first = [x.side, x.lastPx]; serve = async () => usd(80); skip += 61_000; await A.tick(); await all();
    check('a line alert is judged by what its chart would show, also when no chart of it is open', first[0] === 'below' && near(first[1], 135.2, 1e-4) && x.active && !said.length, [first, x.side, x.lastPx, said.join(' / ')]);
    check('... and leaves the page\'s copy of the poll as it is', JSON.stringify(cached) === was);
    // a stock without a proxy: its trade is past the end of its bars
    const thin = () => ({ ...usd(80), symbol: 'UNG', t: [wall(eve) - 600, wall(eve) - 300], c: [10.1, 10.15], live: { kind: 'ext', src: null, isEst: false, asof: now() - 2, read: now() - 2, price: 10.15, base: 10.1, anchor: wall(eve), anchorAge: now() - 2 - eve, from: wall(eve) - 600, est: [] } });
    A.io.latest = (c) => (c === 'yh:UNG' ? { ...trade, px: 9.69, ratio: undefined, path: undefined } : undefined); serve = async () => thin();
    A.addLineAlert('UNG', '5m', { type: 'hline', pts: [{ t: 0, p: 9.9 }] }); await all();
    const z = A.peek().list[0]; check('... where that is a trade past the end of its bars too', z.side === 'below' && z.lastPx === 9.69 && z.active, [z.side, z.lastPx]);
    x.active = false; z.active = false; A.io.latest = () => undefined;
  }
  { // by the clock of three December days, on bars of one's own making
    const TUE = Date.UTC(2026, 11, 15) / 1000, FRI = TUE + 3 * 86400, ny = (d, h, m = 0, sec = 0) => d + (h + 5) * 3600 + m * 60 + sec, was = Date.now; let t = 0; Date.now = () => t * 1000;
    A.io.getBars = (sym, tf, o) => serve(sym, tf, o || {});
    const clean = () => { A.peek().list.forEach((x) => { x.active = false; }); said.length = 0; };
    const alert = (over) => { clean(); A.peek().list.unshift({ id: 'k' + t + over.symbol, kind: 'price', active: true, created: 1, ...over }); return A.peek().list[0]; };
    const bars = (symbol, c, asof, { tf = '1d', type = 'EQUITY', open = false, live, now: beside, ...meta } = {}, d = TUE) => ({ symbol, tf, t: tf === '1d' ? [d - 86400, d] : [d + 57000, d + 57300], o: [...c], h: [...c], l: [...c], c: [...c], v: [1, 1], live, meta: { type, tz: 'America/New_York', open, asof, ...meta } });
    const at = async (when) => { t = when; await A.tick(); await all(); };

    // the close itself comes last, whatever was estimated around it
    let x = alert({ symbol: 'NVDA', price: 188, side: 'below', lastPx: 187.94, asof: ny(TUE, 16, 1, 30) });
    serve = async () => bars('NVDA', [180, 188.06], ny(TUE, 16, 0, 1), { live: { kind: 'ext', src: 'xyz:NVDA', isEst: true, ratio: 1, asof: t, price: 188.1, base: 188.06, anchor: TUE + 57600, anchorAge: 60 } }); await at(ny(TUE, 16, 20));
    check('an official close across the level is told, though an estimate made after the bell was not across', !x.active && said.join() === 'NVDA crossed above 188.00 (last 188.06)', said.join(' / '));
    x = alert({ symbol: 'NQ=F', price: 20010, side: 'below', lastPx: 20008.5, asof: ny(FRI, 17, 18) }); serve = async () => bars('NQ=F', [19900, 20012], ny(FRI, 16, 59, 59), { type: 'FUTURE' }, FRI); await at(ny(FRI, 17, 20));
    check('... and so is a future\'s last price of the week', !x.active && said.length === 1 && /^NQ=F crossed above 20,010/.test(said[0]), said.join(' / '));
    x = alert({ symbol: 'NQ=F', price: 20150, side: 'above', lastPx: 20200, asof: ny(FRI, 16, 59, 50) }); serve = async () => bars('NQ=F', [19900, 20000], ny(FRI - 86400, 16, 59, 59), { type: 'FUTURE' }, FRI - 86400); await at(ny(FRI, 17, 1));
    check('... but not the close of a day before, on a copy that has not been read since', x.active && !said.length && x.lastPx === 20200, said.join(' / '));
    x = alert({ symbol: 'NVDA', kind: 'line', tf: '5m', type: 'hline', pts: [{ t: 0, p: 188 }], side: 'above', lastPx: 188.06, asof: ny(TUE, 16, 0, 1) }); serve = async () => bars('NVDA', [187.5, 187.95], ny(TUE, 16, 0, 1), { tf: '5m', last: 188.06 }); await at(ny(TUE, 16, 0, 59) + 5);
    check('... on an intraday chart it is the official one, not the last bar\'s', x.active && !said.length && x.lastPx === 188.06, [x.lastPx, said.join(' / ')]);

    // the network is not back yet: the poll has the 19:59 print and no estimate, dated when it was built
    x = alert({ symbol: 'NVDA', kind: 'line', tf: '5m', type: 'hline', pts: [{ t: 0, p: 177.83 }], side: 'above', lastPx: 178.9, asof: ny(TUE, 21, 59) }); t = ny(TUE, 24, 9);
    serve = async () => bars('NVDA', [177.7, 177.73], ny(TUE, 16, 0, 1), { tf: '5m', live: { kind: 'ext', src: null, isEst: false, asof: t, read: t, price: 177.73, base: 177.5, anchor: TUE + 72000, anchorAge: t - ny(TUE, 20), from: null, est: [] } }); await at(t);
    check('a print of 19:59 is not news at midnight, though nothing newer could be read', x.active && x.side === 'above' && !said.length, said.join(' / '));

    // the shared page projects a stock's session from its perpetual: alerts go by the stock's own prints
    const seen = [], build = ny(TUE, 15, 45), own187 = { open: true }, fill = { ...own187, live: { kind: 'fill', src: 'xyz:NVDA', isEst: true, ratio: 1, asof: ny(TUE, 15, 50), price: 188.03, anchor: 0, anchorAge: 300 } };
    clean(); t = ny(TUE, 15, 50); serve = async (sym, tf, o) => { seen.push(o.live); return bars('NVDA', [180, o.live === false ? 187.8 : 188.03], build, o.live === false ? own187 : fill); };
    A.addPriceAlert('NVDA', 188); await all(); x = A.peek().list[0]; const before = x.side;
    A.onTick('yh:NVDA', 187.8, t * 1000, { t: t * 1000, hours: REGULAR }); t += 5; A.onTick('xyz:NVDA', 188.6, t * 1000); await at(t + 60);
    check('an alert on a stock with a perpetual is not judged on the perpetual during the session', before === null && x.active && x.side === 'below' && !said.length && x.lastPx === 187.8 && [...A.streamCoins()].join() === 'yh:NVDA' && seen.includes(false), [before, x.side, x.lastPx, [...A.streamCoins()], said.join(' / ')]);
    A.onTick('yh:NVDA', 188.05, t * 1000, { t: t * 1000, hours: REGULAR }); check('... it fires on the stock\'s own print', !x.active && /^NVDA crossed above 188.00 \(last 188.05, live\)$/.test(said.join()), said.join(' / '));
    // a sloping line: its level is where the chart draws it now, on the projected bars
    const slope = { type: 'trend', pts: [{ t: TUE + 57000, p: 100 }, { t: TUE + 57300, p: 101 }] }, five = (o) => { const b = bars('NVDA', [187.8, 187.8], build, o.live === false ? { ...own187, tf: '5m' } : { ...fill, tf: '5m' }); if (o.live !== false) for (const k of ['t', 'o', 'h', 'l', 'c', 'v']) b[k].push(k === 't' ? TUE + 57600 : b[k][1]); return b; };
    serve = async (sym, tf, o) => five(o); x = alert({ symbol: 'NVDA', kind: 'line', tf: '5m', ...slope, side: 'above', lastPx: 187.8, asof: t }); await at(t + 60);
    check('... and a sloping line is read at the newest bar on screen, not at the last one published', near(x.level, 102) && x.active, x.level);

    // 16:06, on a build of 15:45
    clean(); t = ny(TUE, 16, 6); serve = async () => bars('PEP', [69, 69.87], ny(TUE, 15, 45), { snapshot: ny(TUE, 15, 46) }); A.addPriceAlert('PEP', 70.5); await all(); x = A.peek().list[0];
    const none = x.side; await at(ny(TUE, 16, 45)); const still = x.side; serve = async () => bars('PEP', [69, 70.83], ny(TUE, 16, 0, 2), { snapshot: ny(TUE, 16, 46) }); await at(ny(TUE, 16, 50));
    check('an alert made after the close waits for a build that has the close', none === null && still === null && x.side === 'above' && x.active && !said.length, [none, still, x.side, said.join(' / ')]);
    clean(); serve = async () => bars('THIN', [9, 10], ny(TUE, 15, 20), { snapshot: ny(TUE, 17, 30) }); t = ny(TUE, 17, 40); A.addPriceAlert('THIN', 10.5); await all(); x = A.peek().list[0];
    const site = x.side; clean(); serve = async () => bars('THIN', [9, 10], ny(TUE, 15, 20)); A.addPriceAlert('THIN', 10.5); await all();
    check('... not if the stock simply did not trade in the last minutes', site === 'below' && A.peek().list[0].side === 'below', [site, A.peek().list[0].side]);

    // 17:03: the fund an estimate follows prints on across the level, and the future has shut
    clean(); t = ny(TUE, 16, 59); serve = async () => bars('RTY=F', [2000, 2010], t - 600, { type: 'FUTURE', open: true, live: { kind: 'fill', isEst: true, src: 'yh:IWM', ratio: 10, asof: t, price: 2010, anchor: 0, anchorAge: 600 } });
    A.addPriceAlert('RTY=F', 2020); await all(); x = A.peek().list[0]; const b17 = await serve(); serve = async () => b17; await at(ny(TUE, 17, 1)); t = ny(TUE, 17, 3); A.onTick('yh:IWM', 203.2, t * 1000, { t: t * 1000, hours: 2 }); await at(t + 5);
    check('a shut future\'s alert is not judged by what its fund does after it, at the minute check either', x.side === 'below' && x.active && !said.length, [x.side, x.active, said.join(' / ')]);

    // 19:31: alerts on a stock that is on no chart and in no list. No poll knows a trade of the night, so the page asks for them
    const { newRuleset, cmp, ind, num } = await import('../web/js/conditions.js'), ask = () => [...A.streamCoins()].join(), only = async (make) => { clean(); t = ny(TUE, 19, 31); await make(); await all(); return [A.peek().list[0], ask()]; };
    serve = async (sym, tf) => { // UNG has no stand-in: its bars end with the evening. USO has one, which makes the bars of the night
      const w = Math.floor((t - 5 * 3600) / 300) * 300, evening = { kind: 'ext', isEst: false, src: null, asof: t, read: t, price: 10.48, base: 10.5, anchor: TUE + 70200, anchorAge: t - ny(TUE, 19, 30), from: TUE + 57600, est: [] };
      if (tf === '1d') return bars(sym, sym === 'USO' ? [137, 136] : [10.6, 10.5], ny(TUE, 16, 0, 1), { type: 'ETF' });
      return sym === 'UNG' ? bars('UNG', [10.5, 10.48], ny(TUE, 16, 0, 1), { tf, type: 'ETF', live: evening }) : { ...bars('USO', [136, 136], ny(TUE, 16, 0, 1), { tf, type: 'ETF', live: { ...evening, src: 'xyz:CL', isEst: true, ratio: 1.7, price: 136, base: 136, est: [[w, w]] } }), t: [w - 300, w] };
    };
    const line1 = { type: 'hline', pts: [{ t: 0, p: 10.43 }] }, below = newRuleset([cmp(ind('sma', { len: 1 }), 'lt', num(135.5))]);
    const [, dayLine] = await only(() => A.addLineAlert('UNG', '1d', line1)), [, dayRule] = await only(() => A.addRuleAlert('USO', '1d', below, false)), [, price] = await only(() => A.addPriceAlert('UNG', 10.43));
    const [rule, ruleAsks] = await only(() => A.addRuleAlert('USO', '5m', below, false)), [ln, lineAsks] = await only(() => A.addLineAlert('UNG', '5m', line1));
    check('the page asks for the trades of a stock whose intraday line or rule it watches at night; a daily bar and a price alert go by the session', lineAsks === 'yh:UNG' && ruleAsks === 'yh:USO' && [dayLine, dayRule, price].join('') === '' && ln.side === 'above', [lineAsks, ruleAsks, dayLine, dayRule, price]);
    const U9 = ny(TUE, 21, 58, 31), night = { 'yh:UNG': { px: 10.4 }, 'yh:USO': { px: 135.2, ratio: 1.69, path: [[U9, 1.69]] } }; rule.active = true;
    A.io.latest = (c) => night[c] && { at: U9 * 1000, candle: { t: U9 * 1000, hours: OVERNIGHT }, sure: true, ...night[c] }; await at(ny(TUE, 21, 59));
    check('... so both are told within the minute, not at four in the morning', !ln.active && !rule.active && said.length === 2 && said.some((m) => m === 'UNG crossed below your line at 10.43 (last 10.40, live)') && said.some((m) => m.startsWith('USO 5m: ')) && ask() === '', said.join(' / '));
    A.io.latest = () => undefined;

    // a fund's first quote, far from everything: an alert on the future estimated from it waits for the next one
    clean(); t = ny(TUE, 20, 5); serve = async () => bars('RTY=F', [2000, 2010], t - 600, { type: 'FUTURE', open: true, live: { kind: 'fill', isEst: true, src: 'yh:IWM', ratio: 10, asof: t - 5, price: 2010, anchor: 0, anchorAge: 600 } });
    A.addPriceAlert('RTY=F', 2030); await all(); x = A.peek().list[0]; const quoted = (px, sure) => { A.io.latest = () => ({ px, at: t * 1000, sure }); A.onTick('yh:IWM', px, t * 1000, { t: t * 1000, hours: OVERNIGHT }); };
    quoted(204, false); const strayed = x.active && !said.length; t += 2; quoted(201.1, true); const calm = x.active && near(x.lastPx, 2011); t += 2; quoted(203.1, true); A.io.latest = () => undefined;
    check('an alert on a future is not set off by a stray quote of the fund it is estimated from', strayed && calm && !x.active && /^RTY=F crossed above 2,030.0/.test(said.join()), [strayed, calm, said.join(' / ')]);

    // a true reload: what a pushed quote made of an alert, read back from storage by a fresh copy of the module
    const kept = {}, had = globalThis.localStorage; globalThis.localStorage = { getItem: (k) => kept[k] ?? null, setItem: (k, v) => { kept[k] = String(v); } };
    for (const [n, how, heardFirst] of [[1, 'the first quote after it was made', false], [2, 'a quote heard before it was made', true]]) {
      clean(); t = ny(TUE + 86400, 9 + n, 52); const sym = heardFirst ? 'KO' : 'PEP', feed = 'yh:' + sym, older = ny(TUE + 86400, 9 + n, 45), quote = () => A.onTick(feed, 70.6, t * 1000, { t: t * 1000, hours: REGULAR });
      serve = async (s2) => bars(s2, [69, 69.9], older, { open: true }, TUE + 86400); if (heardFirst) quote(); A.addPriceAlert(sym, 70.5); await all(); if (!heardFirst) quote();
      x = A.peek().list[0]; const set = x.side, B = await import('../web/js/alerts.js?reload=' + n), told = []; B.io.getBars = (s2, tf, o) => serve(s2, tf, o); B.io.notify = (m) => told.push(m);
      t += 5; await B.tick(); await all(); const y5 = B.peek().list.find((z) => z.id === x.id);
      check(`after a true reload, the side set by ${how} is not contradicted by the last build`, set === 'above' && y5 && y5 !== x && y5.active && y5.side === 'above' && !told.some((m) => m.startsWith(sym)), [set, y5 && y5.side, y5 && y5.active, told.join(' / ')]);
    }
    if (had === undefined) delete globalThis.localStorage; else globalThis.localStorage = had;
    clean(); Date.now = was;
  }
  Date.now = realNow;
}
// ── Yahoo's pushed quotes ──
{
  // two messages as the feed sent them on 2026-12-26
  const ZEC = 'CgdaRUMtVVNEFfboSEQY4IKMzNZoIgNVU0QqA0NDQzApOAFFEANov0iA4uPtAlUOY0xEXa3lRURlADPrwH0Xv0pEsAGA4uPtAtgBBOABgOLj7QLoAYDi4+0C8gEDWkVDgQIAAABA5j1wQYkCAADgv4h8CUL1AgAz68D9AhADaL8=';
  const z = readQuote(ZEC);
  check('a quote of the feed is read: symbol, price, time and session', z && z.id === 'ZEC-USD' && near(z.price, 803.64, 1e-4) && Math.abs(z.time - 1798328913529) < 60000 && z.hours === REGULAR, JSON.stringify(z));
  check('... and anything else is not one', readQuote('') === null && readQuote('!!') === null && readQuote(ZEC.slice(0, 20)) === null && readQuote(btoa('\x0a\x03ABC')) === null);
  const pre = readQuote(enc('NVDA', 131.5, 1_800_000_000_123, 0));
  check('a session left out of the message is the pre-market (zero)', pre.id === 'NVDA' && pre.price === 131.5 && pre.time === 1_800_000_000_123 && pre.hours === 0);

  const made = [];
  class FakeWS { constructor(url) { this.url = url; this.readyState = 0; this.sent = []; made.push(this); } send(m) { this.sent.push(JSON.parse(m)); } close() { this.readyState = 3; this.onclose && this.onclose(); } }
  const got = [], y = new YahooLine((c, px, at, candle) => got.push([c, px, at, candle.hours]), { WebSocketImpl: FakeWS });
  y.want(new Set(['yh:NVDA'])); made[0].readyState = 1; made[0].onopen();
  check('the line subscribes to what is wanted, and to bitcoin as its heartbeat', made[0].url.startsWith('wss://streamer.finance.yahoo.com') && JSON.stringify(made[0].sent) === JSON.stringify([{ subscribe: ['BTC-USD'] }, { subscribe: ['NVDA'] }]));
  const say = (id, px, t, h) => made[0].onmessage({ data: JSON.stringify({ type: 'pricing', message: enc(id, px, t, h) }) });
  const t1 = Date.now() - 3000;
  say('NVDA', 131.5, t1, 1); say('BTC-USD', 50000, t1, 1); say('NVDA', 131.25, t1 - 5000, 1); say('NVDA', 132, t1 + 1000, 2);
  check('quotes reach the page dated by the feed, an older one after a newer is dropped, the heartbeat is not news',
    JSON.stringify(got) === JSON.stringify([['yh:NVDA', 131.5, t1, 1], ['yh:NVDA', 132, t1 + 1000, 2]]), JSON.stringify(got));
  // a late report 5% off the market, between prints that agree
  got.length = 0; let k = 1000; const post = (px, h = 2) => { say('NVDA', px, t1 + (k += 10), h); return got.map((g) => g[1]).join(); };
  check('outside regular hours a print far from the last one waits for a second that agrees with it', post(132.25) === '132.25' && post(125.5) === '132.25' && post(132.5) === '132.25,132.5' && post(125.5) === '132.25,132.5', got);
  check('... a real jump is shown from its second print on', post(125.25) === '132.25,132.5,125.25' && post(125) === '132.25,132.5,125.25,125', got);
  got.length = 0;
  check('... though it does not land on one price', post(140) === '' && post(135) === '135' && post(136) === '135,136', got);
  got.length = 0;
  check('... one far up and one far down bear nothing out', post(150) === '' && post(120) === '' && post(136.25) === '136.25', got);
  got.length = 0; say('NVDA', 160, t1 + (k += 10), 2); const again = t1 + k; say('NVDA', 160, again, 2); say('NVDA', 160, again, 2);
  check('... and an old quote sent again is the same print, not a second one', got.length === 0 && post(161) === '161', got);
  got.length = 0;
  check('... and the regular session\'s prints are all taken as they come', post(132, 1) === '132' && post(125, 1) === '132,125', got);
  { // what a quote is worth on its own, and after the symbol was let go of and asked for again
    const t2 = t1 + 100000, one = (id, px, t, h) => { say(id, px, t, h); const l = y.latest('yh:' + id); return l && [l.px, l.sure].join(); };
    y.want(new Set(['yh:NVDA', 'yh:UNG']));
    const first = one('UNG', 9.75, t2, 4), same = one('UNG', 9.75, t2, 4), second = one('UNG', 9.6875, t2 + 9, 4);
    check('the first quote heard from a symbol stands alone, also when it is sent again; the next one bears it out', first === '9.75,false' && same === '9.75,false' && second === '9.6875,true', [first, same, second]);
    const kept = y.latest('yh:UNG'); kept.ratio = 3; kept.at = 12345; got.length = 0; one('UNG', 9.6875, t2 + 9, 4);
    check('... one sent again is still the same, of the same time, with the ratio noted on it', y.latest('yh:UNG') === kept && got.length === 1 && got[0][2] === 12345, got);
    y.want(new Set(['yh:NVDA'])); y.want(new Set(['yh:NVDA', 'yh:UNG'])); got.length = 0;
    const older = one('UNG', 9.6875, t2 - 50, 4), far = one('UNG', 9.25, t2 + 20, 4), near2 = one('UNG', 9.71875, t2 + 30, 4);
    check('... its newest is still known when it is asked for again, and the next are held against it', kept.px === 9.6875 && older === '9.6875,true' && far === '9.6875,true' && near2 === '9.71875,true' && got.length === 1, [kept && kept.px, older, far, near2, got.length]);
    // hours later the one that is known says nothing about a price far from it: what is shown must (`sure`), or the next one
    const t3 = t2 + 4 * 3600e3, away = one('UNG', 9.25, t3, 4), next = one('UNG', 9.21875, t3 + 1000, 4);
    check('... unless that was long ago: then a price far from it stands alone, as a first one does', away === '9.25,false' && next === '9.21875,true', [away, next]);
    // one that waits, sent again, does not bear itself out, nor does the kept one sent again clear it away
    const held = one('UNG', 9.5, t3 + 2000, 4), twice = one('UNG', 9.5, t3 + 2000, 4); one('UNG', 9.21875, t3 + 1000, 4);
    check('... a kept quote sent again in between does not undo the wait for a second one', held === '9.21875,true' && twice === held && one('UNG', 9.53125, t3 + 4000, 4) === '9.53125,true', [held, twice]);
    // the ratios of a night's prints go from one record to the next
    const a1 = y.latest('yh:UNG'); a1.path = [[1, 2]]; one('UNG', 9.5625, t3 + 5000, 4);
    check('... and each record has what was noted on the ones before it', y.latest('yh:UNG') !== a1 && y.latest('yh:UNG').path === a1.path);
  }
  y.want(new Set(['yh:BTC-USD'])); y.want(new Set());
  check('... and bitcoin is never unsubscribed, wanted or not', !made[0].sent.some((m) => m.unsubscribe && m.unsubscribe.includes('BTC-USD')) && made[0].sent.some((m) => m.unsubscribe && m.unsubscribe.includes('NVDA')));
  made[0].close(); // (its ping timer would keep this process alive for another minute and a half)
  const all = new Streams(() => {}, { WebSocketImpl: FakeWS });
  check('a yh: feed is on Yahoo\'s line', all.line('yh:NVDA') === all.lines.yh && all.line('cb:ZEC-USD') === all.lines.cb && all.line('xyz:NVDA') === all.lines.xyz);
}

// ── a real print onto a chart (applyPrint) ──
{
  const M = T0, now = M + 20; // 20 s into the newest minute; times are wall clock
  const stock = (extra = {}) => ({ symbol: 'NVDA', tf: '1m', t: [M - 60, M], o: [100, 100.5], h: [100.6, 100.8], l: [99.9, 100.4], c: [100.5, 100.6], v: [5, 2], meta: { type: 'EQUITY', tz: 'America/New_York', open: true, asof: M + 10 }, ...extra });
  check('stocks, ETFs, indexes and currencies listen for their prints; futures, coins and Hyperliquid markets do not',
    prints(stock()) === 'yh:NVDA' && prints(stock({ symbol: '^gspc', meta: { type: 'INDEX' } })) === 'yh:^GSPC' && prints(stock({ meta: { type: 'FUTURE' } })) === null &&
    prints(stock({ meta: { type: 'CRYPTOCURRENCY' } })) === null && prints(stock({ symbol: 'XYZ:NVDA' })) === null && prints(null) === null);
  let b = stock();
  check('a print of the session moves the newest bar', applyPrint(b, 101, (M + 15) * 1000, now, REGULAR) && b.c[1] === 101 && b.h[1] === 101 && b.l[1] === 100.4 && b.tick === M + 15 && b.t.length === 2);
  check('... one the poll already holds does not', !applyPrint(stock(), 101, (M + 10) * 1000, now, REGULAR));
  { const N = M + 3 * 3600, noon = () => stock({ t: [N - 60, N], meta: { ...stock().meta, asof: N + 10 } }); // 11:00: the session is on
    check('... nor a pre-market or after-hours print on a series of the session', !applyPrint(noon(), 101, (N + 15) * 1000, N + 20, 0) && !applyPrint(noon(), 101, (N + 15) * 1000, N + 20, 2) && applyPrint(noon(), 101, (N + 15) * 1000, N + 20, REGULAR)); }
  check('... nor a price in another unit', !applyPrint(stock(), 10100, (M + 15) * 1000, now, REGULAR) && !applyPrint(stock(), 1.01, (M + 15) * 1000, now, REGULAR));
  b = stock();
  check('the very next bar is opened by its first print', applyPrint(b, 100.9, (M + 62) * 1000, M + 62, REGULAR) && b.t.length === 3 && b.t[2] === M + 60 && b.o[2] === 100.9 && b.v[2] === 0 && b.c[1] === 100.6);
  b = stock();
  check('... but never one further on (a hole): the price is kept beside the bars', applyPrint(b, 100.9, (M + 130) * 1000, M + 130, REGULAR) && b.t.length === 2 && b.c[1] === 100.6 && JSON.stringify(b.now) === JSON.stringify({ price: 100.9, at: M + 130, est: false }) && b.tick === M + 130);
  const hour = stock({ tf: '1h', t: [M - 3600 + 1800, M + 1800] }); // 09:30-style bars, off the hour
  check('... on the series\' own grid, whatever it is', applyPrint(hour, 100.9, (M + 1800 + 3605) * 1000, M + 1800 + 3605, REGULAR) && hour.t[2] === M + 1800 + 3600);
  const D = Math.floor(T0 / 86400) * 86400, day = () => stock({ tf: '1d', t: [D - 86400, D] });
  b = day();
  check('a daily bar moves on its own day', applyPrint(b, 102, (M + 15) * 1000, D + 40000, REGULAR) && b.c[1] === 102 && b.t.length === 2);
  b = day();
  check('... and yesterday\'s bar is never taken for today\'s: the price is kept beside it', applyPrint(b, 102, (M + 15) * 1000, D + 86400 + 34200, REGULAR) && b.c[1] === 100.6 && b.t.length === 2 && b.now.price === 102 && !b.now.est, JSON.stringify(b));

  // outside the session: the extended-hours value, real or estimated
  const ext = () => stock({ tf: '5m', t: [T0 - 300, T0], live: { kind: 'ext', src: 'xyz:NVDA', ratio: 0.5, isEst: true, asof: T0 + 10, read: T0 + 5, price: 100.6, base: 100, anchorAge: 4000 } }), stands = (at) => { const x = ext(); x.live.anchorAge = x.live.asof - at; return x; };
  b = ext();
  check('an after-hours print replaces the estimate, and the estimate would carry on from it',
    applyPrint(b, 101.2, (T0 + 15) * 1000, T0 + 20, 2, (T0 + 16) * 1000) && b.live.price === 101.2 && b.live.isEst === false && near(b.live.ratio, 0.5 * 101.2 / 100.6, 1e-5) && b.live.anchorAge === 1 && b.c[1] === 101.2);
  check('... in a minute: until then the print is the price, but what the proxy trades at is noted all along', follows(b).coin === 'xyz:NVDA' && !applyTick(b, 203, (T0 + 40) * 1000, T0 + 41) && b.live.price === 101.2 && !b.live.isEst
    && applyPrint(b, 101.6, (T0 + 45) * 1000, T0 + 46, 2, (T0 + 46) * 1000) && near(b.live.ratio, 101.6 / 203) && applyTick(b, 204, (T0 + 110) * 1000, T0 + 111) && b.live.isEst && near(b.c[1], 204 * 101.6 / 203, 1e-5), [b.live, b.c]);
  check('... a session print on it waits for the poll, and one the poll already holds changes nothing', !applyPrint(ext(), 101.2, (T0 + 15) * 1000, T0 + 20, REGULAR) && !applyPrint(stands(T0 + 4), 101.2, (T0 + 4) * 1000, T0 + 20, 2, (T0 + 20) * 1000) && applyPrint(stands(T0 + 4), 101.2, (T0 + 5) * 1000, T0 + 20, 2, (T0 + 20) * 1000));
  b = ext();
  check('... past the end of the bars the print is kept beside them', applyPrint(b, 101.2, (T0 + 1200) * 1000, T0 + 1200, 2, (T0 + 1201) * 1000) && b.c[1] === 100.6 && b.t.length === 2 && b.live.price === 101.2 && b.now.price === 101.2);
  b = ext(); b.tf = '1d';
  check('... and daily bars stay the regular session\'s', applyPrint(b, 101.2, (T0 + 15) * 1000, T0 + 20, 0, (T0 + 16) * 1000) && b.live.price === 101.2 && b.c[1] === 100.6);

  // the shared page's in-session projection
  const fill = () => stock({ tf: '5m', t: [T0 - 300, T0], live: { kind: 'fill', src: 'xyz:NVDA', ratio: 0.5, isEst: true, asof: T0 + 30, price: 100.6 } });
  b = fill();
  check('a fresh print outranks a projection built after it, and re-anchors it',
    applyPrint(b, 101, (T0 + 15) * 1000, T0 + 20, REGULAR, (T0 + 31) * 1000) && b.c[1] === 101 && near(b.live.ratio, 0.5 * 101 / 100.6, 1e-5) && follows(b).ratio === b.live.ratio && !b.live.isEst);
  // (until 2026-12-28 every trade of the stand-in took over again at once: the price went back and forth between the two every few seconds)
  check('... and is the price for a minute: only then does the estimate go on, from it', !applyTick(b, 202, (T0 + 40) * 1000, T0 + 41) && b.c[1] === 101 && !b.live.isEst && applyTick(b, 202, (T0 + 76) * 1000, T0 + 77) && b.live.isEst && near(b.c[1], 202 * b.live.ratio, 1e-4), [b.c, b.live]);
  check('... a stale one does not', !applyPrint(fill(), 101, (T0 + 15) * 1000, T0 + 20, REGULAR, (T0 + 200) * 1000));
  b = fill(); check('... nor one that belongs to a later bar than the newest', !applyPrint(b, 101, (T0 + 305) * 1000, T0 + 306, REGULAR, (T0 + 306) * 1000) && b.c[1] === 100.6);
}

// ── a coin on neither exchange follows Yahoo's quotes ──
{
  const coin = (tf, t) => ({ symbol: 'LEO-USD', tf, t, o: t.map(() => 0.0245), h: t.map(() => 0.0246), l: t.map(() => 0.0244), c: t.map(() => 0.0245), v: t.map(() => 0), meta: { type: 'CRYPTOCURRENCY', tz: 'UTC', open: true, asof: T0 } });
  let b = coin('1m', [T0 - 60, T0]);
  check('it follows Yahoo', JSON.stringify(follows(b)) === JSON.stringify({ coin: 'yh:LEO-USD', ratio: 1, kind: 'spot' }) && follows({ ...b, gap: true }) === null);
  check('... a quote moves its bar and opens the next', applyTick(b, 0.0247, (T0 + 30) * 1000, T0 + 31, { t: (T0 + 30) * 1000, hours: 1 }) && b.c[1] === 0.0247 && applyTick(b, 0.0248, (T0 + 65) * 1000, T0 + 66, { t: (T0 + 65) * 1000, hours: 1 }) && b.t.length === 3);
  b = coin('1m', [T0 - 60, T0]);
  check('... but never across a hole (the shared page\'s bars are from its last build): the price is kept beside them', applyTick(b, 0.0247, (T0 + 1900) * 1000, T0 + 1901, { t: (T0 + 1900) * 1000, hours: 1 }) && b.t.length === 2 && b.c[1] === 0.0245 && b.now.price === 0.0247);
  const D = Math.floor(T0 / 86400) * 86400; b = coin('1d', [D - 86400, D]);
  check('... while its daily bar moves all the same', applyTick(b, 0.0247, (T0 + 1900) * 1000, T0 + 1901, { t: (T0 + 1900) * 1000, hours: 1 }) && b.c[1] === 0.0247);
}

{ // ... through midnight UTC, on a copy read 34 minutes before it
  const real = Date.now, D0 = Date.UTC(2026, 11, 9) / 1000; let T = D0 - 900; Date.now = () => T * 1000;
  const line = new YahooLine(() => {}, { WebSocketImpl: null }); line.wanted = new Set(['yh:LEO-USD']); line.sync();
  const hear = (px, at) => { T = at; line.receive({ type: 'pricing', message: enc('LEO-USD', px, at * 1000, 1, 11.5) }); };
  const copy = () => ({ symbol: 'LEO-USD', tf: '1d', t: [D0 - 172800, D0 - 86400], o: [11.5, 11.5], h: [11.5, 11.7], l: [11.5, 11.5], c: [11.5, 11.7], v: [1, 1], fetched: D0 - 2040, meta: { type: 'CRYPTOCURRENCY', tz: 'UTC', open: true, asof: D0 - 2040, snapshot: D0 - 2040 } });
  const made = () => quoteRow('LEO-USD', catchUp(own(copy()), (c) => line.latest(c)), (c) => line.latest(c)).q;
  hear(11.8, D0 - 60); hear(11.83, D0 - 5); hear(11.84, D0 + 10); T = D0 + 60; const a = made(); hear(11.85, D0 + 600); T = D0 + 660; const b = made();
  check('... after midnight UTC its row is measured against the last price of the day before, not the copy\'s', near(a.chg, (11.84 / 11.83 - 1) * 100, 1e-3) && near(b.chg, (11.85 / 11.83 - 1) * 100, 1e-3), JSON.stringify([a.chg, b.chg]));
  Date.now = real;
}
{ // a market whose hours are not known (Taipei): its first print of Wednesday, 09:01 there, is Tuesday evening in New York
  const T = Date.UTC(2026, 9, 21, 1, 1) / 1000, D0 = Date.UTC(2026, 9, 20) / 1000, b = { symbol: '2330.TW', tf: '1d', t: [D0 - 86400, D0], o: [1420, 1410], h: [1420, 1410], l: [1420, 1410], c: [1420, 1410], v: [1, 1], fetched: T - 60, meta: { type: 'EQUITY', tz: 'Asia/Taipei', open: false, asof: D0 + 5.5 * 3600 } }, r = quoteRow('2330.TW', b);
  check('a row of a market whose hours are not known starts its day by that market\'s own date', printRow(r.q, r.print, r.follow, 1427, T * 1000, REGULAR, T * 1000, { candle: { prev: 1410 } }) && near(r.q.chg, (1427 / 1410 - 1) * 100, 1e-3), JSON.stringify(r.q));
}
{ // 09:31, the shared page: the perpetual's minute at 16:00 yesterday came after the closing auction
  const D0 = Date.UTC(2026, 9, 14) / 1000, u = (h, m) => D0 + (h + 4) * 3600 + m * 60, b = { symbol: 'NVDA', tf: '1d', t: [D0], o: [180], h: [181], l: [179], c: [180.02], v: [1], meta: { type: 'EQUITY', tz: 'America/New_York', asof: u(16, 0) } };
  const mins = [[u(15, 58), 180, 180, 180, 180], [u(15, 59), 180, 180, 180, 180], [u(16, 0), 180.4, 180.4, 180.4, 180.4], [u(33, 30), 184, 184, 184, 184]], o = spliceLive(b, mins, 'NVDA', '1d', 'xyz:NVDA', u(33, 31), [D0 + 57600, 180.02]);
  check('yesterday\'s official close is not moved by what the perpetual did after it', o.c[0] === 180.02 && o.c.length === 2 && near(o.c[1], 184 * 180.02 / 180, 1e-3), JSON.stringify([o.t, o.c]));
}

// ── a watchlist row: what it shows and what moves it (quoteRow, moveQuote) ──
{
  const DAY = 86400, D = Date.UTC(2026, 11, 28) / 1000, at = (d, h, m = 0) => Date.UTC(2026, 11, d, h + 5, m); // New York's clock, December 2026
  const daily = (symbol, c, meta, extra = {}) => ({ symbol, tf: '1d', t: [D - 5 * DAY, D - 4 * DAY, D].slice(-c.length), o: c, h: c, l: c, c, v: c.map(() => 1), meta: { tz: 'America/New_York', type: 'FUTURE', asof: at(28, 9) / 1000, ...meta }, ...extra });
  const pct = (a, b) => (a / b - 1) * 100, prev = (c) => ({ prev: { t: D, c } });
  const ng = quoteRow('NG=F', daily('NG=F', [3.543, 3.444, 2.991], prev(3.125)));
  check('watchlist: a future that has just changed contract is measured against the new contract\'s own close', near(ng.q.chg, pct(2.991, 3.125)) && ng.q.last === 2.991 && ng.follow === null && ng.print === null && near(quoteRow('NG=F', daily('NG=F', [3.543, 3.444, 2.991], {})).q.chg, pct(2.991, 3.444)));
  const live = { kind: 'fill', src: 'xyz:XYZ100', isEst: true, ratio: 1.01, asof: at(28, 16, 40) / 1000 }, row = () => quoteRow('NQ=F', daily('NQ=F', [28000, 28100, 28500], prev(28350), { live }));
  let r = row();
  check('... and so is every trade that moves it', moveQuote(r.q, r.follow, 28300, at(28, 16, 50)) && near(r.q.last, 28583) && near(r.q.chg, pct(28583, 28350)) && r.q.est === true && r.q.note === 'Live estimate via XYZ100' && r.q.spark.length === 3, JSON.stringify(r));
  r = row();
  check('... while the future is shut its stand-in\'s trades are not its price', !moveQuote(r.q, r.follow, 28300, at(28, 17, 10)) && r.q.last === 28500 && !moveQuote(r.q, r.follow, 28300, at(28, 16, 39)) && moveQuote(r.q, r.follow, 28300, at(28, 18, 1)), JSON.stringify(r));
  const btc = quoteRow('BTC=F', daily('BTC=F', [47165, 49375, 49800], {}, { live: { ...live, src: 'BTC', ratio: 1, asof: at(27, 13, 55) / 1000 } }));
  check('... a bitcoin future moves on a Sunday afternoon and on a Friday evening, not on a Saturday', !moveQuote(btc.q, { ...btc.follow, asof: 0 }, 49900, at(26, 12)) && moveQuote(btc.q, btc.follow, 49900, at(27, 14, 5)) && near(btc.q.chg, pct(49900, 49375)) && moveQuote(btc.q, { ...btc.follow, asof: 0 }, 49900, at(18, 20)), JSON.stringify(btc));
  const nv = quoteRow('NVDA', daily('NVDA', [180, 182], { type: 'EQUITY' }, { live: { kind: 'ext', src: 'xyz:NVDA', isEst: true, ratio: 0.5, asof: 100, read: 90, price: 185 } }));
  check('... a stock outside its hours shows its latest value against the close, and moves with its prints and its perpetual', near(nv.q.chg, pct(185, 182)) && nv.q.spark.length === 3 && nv.print.coin === 'yh:NVDA' && !nv.print.regular && nv.print.base === 182 && nv.follow.coin === 'xyz:NVDA' && nv.follow.base === 182 && nv.follow.estNote === nv.q.note && /^Estimate via NVDA perp/.test(nv.q.note), JSON.stringify(nv));
  const zec = quoteRow('ZEC-USD', { ...daily('ZEC-USD', [800, 810, 820], { type: 'CRYPTOCURRENCY', tz: 'UTC' }), fetched: 5 });
  check('... a coin starts a new day at midnight UTC, against the day just ended', zec.follow.next === D + DAY && moveQuote(zec.q, zec.follow, 830, (D + 15 * 3600) * 1000) && near(zec.q.chg, pct(830, 810)) && moveQuote(zec.q, zec.follow, 840, (D + DAY + 1) * 1000) && near(zec.q.chg, pct(840, 830)) && zec.q.spark.length === 4, JSON.stringify(zec));
  check('... one bar is no row', quoteRow('X', daily('X', [1], {})) === null);
}

// ── a Russell chart of the shared page, once the clock has left its newest bar ──
{
  const T = Date.UTC(2026, 11, 29, 11, 15) / 1000; // Tuesday 11:15, exchange time (the bars' own clock)
  const b = (snapshot, src = 'yh:IWM') => ({ symbol: 'RTY=F', tf: '15m', t: [T - 900, T], o: [2700, 2700], h: [2701, 2701], l: [2699, 2699], c: [2700, 2700], v: [1, 0], meta: { type: 'FUTURE', tz: 'America/New_York', open: true, ...(snapshot ? { snapshot: T } : {}) }, live: { kind: 'fill', src, ratio: 10, isEst: true, asof: T + 5 * 3600 + 60, price: 2700 } });
  const tick = (x) => applyTick(x, 271, (T + 5 * 3600 + 960) * 1000, T + 960), shared = b(true), local = b(false), hl = b(true, 'xyz:XYZ100');
  check('its price goes on beside the bars at once: no poll will bring the next bar', tick(shared) && shared.now && shared.now.price === 2710 && shared.c[1] === 2700 && shared.t.length === 2, JSON.stringify(shared));
  check('... with a server, or a live market to ask, the next bar is a poll away', tick(local) && !local.now && tick(hl) && !hl.now, JSON.stringify([local.now, hl.now]));
}

// ── a real print onto a watchlist row (printRow) ──
{
  const D = Math.floor(T0 / 86400) * 86400;
  const row = () => ({ last: 100, chg: 0, spark: [99, 100], est: false, note: '' });
  let q = row();
  check('a session print moves a session row, against the previous close',
    printRow(q, { regular: true, base: 99, asof: T0, day: D, row: NVDA }, undefined, 101, (T0 + 5) * 1000, REGULAR) && q.last === 101 && near(q.chg, (101 / 99 - 1) * 100) && q.spark[1] === 101);
  check('... nor a print the poll holds, nor one out of session',
    !printRow(row(), { regular: true, base: 99, asof: T0 + 5, day: D, row: NVDA }, undefined, 101, (T0 + 5) * 1000, REGULAR) &&
    !printRow(row(), { regular: true, base: 99, asof: T0, day: D, row: NVDA }, undefined, 101, (T0 + 5) * 1000, 2));
  const w = { regular: false, base: 100, asof: T0, day: D, row: NVDA }, f = { coin: 'xyz:NVDA', ratio: 0.39, px: 250, asof: T0, base: 100, estNote: 'Estimate via NVDA perp' };
  q = { ...row(), est: true, note: 'Estimate via NVDA perp' };
  check('an after-hours print replaces a row\'s estimate, which carries on from the print',
    printRow(q, w, f, 101, (T0 + 5) * 1000, 2, (T0 + 6) * 1000) && q.est === false && q.note.startsWith('Latest extended-hours print') && near(f.ratio, 101 / 250) && f.asof === T0 + 5);
  check('... in a minute: until then the print is the price, but what the proxy trades at is noted all along', !moveQuote(q, f, 255, (T0 + 30) * 1000) && q.last === 101 && !q.est
    && printRow(q, w, f, 102, (T0 + 40) * 1000, 2, (T0 + 41) * 1000) && near(f.ratio, 102 / 255) && moveQuote(q, f, 256, (T0 + 101) * 1000) && near(q.last, 256 * 102 / 255) && q.est && q.note === 'Estimate via NVDA perp', [q, f]);
  check('... one sent again changes nothing', !printRow(q, w, f, 102, (T0 + 40) * 1000, 2, (T0 + 102) * 1000) && q.est);
  check('a projected row takes only a fresh print', !printRow(row(), { regular: true, base: 99, asof: 0, fresh: true, day: D, row: NVDA }, undefined, 101, (T0 + 5) * 1000, REGULAR, (T0 + 200) * 1000) &&
    printRow(row(), { regular: true, base: 99, asof: 0, fresh: true, day: D, row: NVDA }, undefined, 101, (T0 + 5) * 1000, REGULAR, (T0 + 20) * 1000));
  { // the shared page in the session: a print, its stand-in moves on, and Yahoo sends the print again
    const again = { px: 101, at: (T0 + 5) * 1000, candle: { t: (T0 + 5) * 1000, hours: REGULAR }, sure: true }, r = row(), w1 = { regular: true, base: 99, asof: 0, fresh: true, day: D, row: NVDA }, f1 = { coin: 'xyz:NVDA', ratio: 0.4, px: 250, base: 99, asof: T0, estNote: 'Live estimate via NVDA' };
    const p1 = () => printRow(r, w1, f1, 101, (T0 + 5) * 1000, REGULAR, (T0 + 20) * 1000, again);
    check('... which is the price for a minute, as on a chart; and the same one sent again does not set it back', p1() && !r.est && r.note === '' && !moveQuote(r, f1, 251, (T0 + 10) * 1000) && r.last === 101 && moveQuote(r, f1, 252, (T0 + 70) * 1000) && r.est && near(r.last, 252 * 101 / 250) && !p1() && near(r.last, 252 * 101 / 250), r);
    const built = { symbol: 'NVDA', tf: '1d', t: [D - 86400, D], o: [99, 100], h: [99, 100], l: [99, 100], c: [99, 100], v: [1, 1], meta: { type: 'EQUITY', tz: 'America/New_York', open: true, asof: T0 - 600 }, live: { kind: 'fill', src: 'xyz:NVDA', isEst: true, ratio: 0.4, asof: T0, price: 100, anchor: 0, anchorAge: 600, from: D } };
    applyPrint(built, 101, (T0 + 5) * 1000, D + 40000, REGULAR, (T0 + 6) * 1000, D + 40000, again); applyTick(built, 252, (T0 + 70) * 1000, D + 40065);
    const late = quoteRow('NVDA', built), was = late.q.last;
    check('... nor a row made from a series that has it already', near(was, 252 * 101 / 250) && !printRow(late.q, late.print, late.follow, 101, (T0 + 5) * 1000, REGULAR, (T0 + 20) * 1000, again) && late.q.last === was, [was, late.q.last]);
  }
}

// ── a day on the shared page, whose newest build is always some minutes old ──
{
  const DAY = 86400, MON = Date.UTC(2026, 11, 7) / 1000, TUE = MON + DAY, ny = (d, h, m = 0, s = 0) => d + (h + 5) * 3600 + m * 60 + s, pct = (a, b) => (a / b - 1) * 100;
  const real = Date.now; let T = 0; Date.now = () => T * 1000;
  const line = new YahooLine(() => {}, { WebSocketImpl: null }), hear = (id, px, at, hours, prev) => { T = Math.max(T, at); line.receive({ type: 'pricing', message: enc(id, px, at * 1000, hours, prev) }); return line.latest('yh:' + id); };
  line.wanted = new Set(['KO', 'NVDA', 'IWM', 'GBPUSD=X', 'UNG', 'SPLT', 'TLT', 'EEM', 'RIG', 'GPOR', 'AMD', 'DIA'].map((x) => 'yh:' + x)); line.sync(); noTape(); // (none of these days has been heard from its open on: tests/tape.mjs has those that have)
  const latest = (c) => line.latest(c);
  const days = (sym, c, { tf = '1d', type = 'EQUITY', read, asof, t = [MON - 3 * DAY, MON], live, ...meta }) => ({ symbol: sym, tf, t, o: [...c], h: [...c], l: [...c], c: [...c], v: c.map(() => 1), fetched: read, live, meta: { type, tz: 'America/New_York', asof, snapshot: read, open: false, ...meta } });
  const row = (b) => quoteRow(b.symbol, catchUp(own(b), latest), latest), shown = (r) => `${r.q.last.toFixed(2)} ${r.q.chg.toFixed(2)}%`;
  const push = (r, id, px, at, hours, prev) => { const m = hear(id, px, at, hours, prev); return printRow(r.q, r.print, r.follow, m.px, m.at, hours, T * 1000, m); };

  // 09:29: Monday's close, and a pre-market print on it
  T = ny(TUE, 9, 29); const closed = { read: ny(TUE, 9, 16), asof: ny(MON, 16, 0, 2) };
  const pre = { kind: 'ext', src: null, isEst: false, asof: T, read: closed.read, price: 70.91, base: 70.7, anchor: TUE + 9 * 3600 + 900, anchorAge: 840 };
  let r = row(days('KO', [70, 70.7], { ...closed, live: pre }));
  check('09:29: a row shows the pre-market print against Monday\'s close', shown(r) === '70.91 0.30%' && !r.print.regular, shown(r));
  hear('KO', 70.93, ny(TUE, 9, 29, 30), 0, 70.7); const early = catchUp(own(days('KO', [70, 70.7], { ...closed, live: pre })), latest);
  check('... and on the daily chart it is the extended-hours value, not a price of a new day', near(early.live.price, 70.93, 1e-6) && !early.now && early.c[1] === 70.7, JSON.stringify([early.live, early.now]));
  check('09:30: the first session print starts the new day at once, against the same close', push(r, 'KO', 71.05, ny(TUE, 9, 30, 1), REGULAR, 70.7) && near(r.q.chg, pct(71.05, 70.7), 1e-4) && r.q.spark.length === 3 && r.q.note === '' && r.print.day === TUE, JSON.stringify(r.q));
  check('... and the next ones move it on', push(r, 'KO', 71.2, ny(TUE, 9, 30, 9), REGULAR, 70.7) && near(r.q.chg, pct(71.2, 70.7), 1e-4) && r.q.spark.length === 3 && !printRow(r.q, r.print, r.follow, 71.3, ny(TUE, 9, 30, 10) * 1000, 2), JSON.stringify(r.q));
  { // a stock that opens exactly where it closed: a new day all the same, on a row made after its first print too
    hear('DIA', 490, ny(TUE, 9, 30, 2), REGULAR, 490); const flat = days('DIA', [485, 490], { ...closed, type: 'ETF', open: true }), made = row(flat);
    check('... at yesterday\'s very close, too: unchanged on the day, not still up by yesterday\'s gain', shown(made) === '490.00 0.00%' && made.q.spark.length === 3 && made.print.day === TUE, [shown(made), made.q.spark, made.print.day]); }
  { // a stock with a perpetual: from the open on, its own prints
    const p = row(days('NVDA', [177, 178], { ...closed, live: { ...pre, src: 'xyz:NVDA', isEst: true, ratio: 0.5, price: 178.5, base: 178 } })), est = moveQuote(p.q, p.follow, 358, ny(TUE, 9, 29, 59) * 1000) && near(p.q.last, 179);
    check('... which a perpetual no longer moves', est && p.q.est && push(p, 'NVDA', 180, ny(TUE, 9, 30, 1), REGULAR, 178) && !p.q.est && !moveQuote(p.q, p.follow, 370, ny(TUE, 9, 30, 2) * 1000) && p.q.last === 180, JSON.stringify(p.q));
  }
  // 09:31: the row is made again from a copy that still ends with Monday
  T = ny(TUE, 9, 31); const copy = days('KO', [70, 70.7], { ...closed, open: true }), day = catchUp(own(copy), latest);
  hear('KO', 71.06, ny(TUE, 9, 31, 1), REGULAR, 70.7); r = row(copy);
  check('09:31: made again from a copy that ends with Monday, it stays on the newest print', near(r.q.chg, pct(71.06, 70.7), 1e-4) && near(r.q.last, 71.06, 1e-6), JSON.stringify(r.q));
  check('... the daily chart keeps Monday\'s bar as it is, with the price beside it', day.t.length === 2 && day.c[1] === 70.7 && near(day.now.price, 71.2, 1e-6) && !day.now.est, JSON.stringify(day.now));
  const wk = catchUp(own({ ...copy, tf: '1w', t: [MON - 7 * DAY, MON] }), latest), nextWeek = catchUp(own({ ...copy, tf: '1w', t: [MON - 14 * DAY, MON - 7 * DAY] }), latest);
  check('... a weekly bar takes it in, unless a new week has begun', near(wk.c[1], 71.06, 1e-6) && !wk.now && nextWeek.c[1] === 70.7 && near(nextWeek.now.price, 71.06, 1e-6), JSON.stringify([wk.c, wk.now, nextWeek.c, nextWeek.now]));
  r = row(days('KO', [70, 70.2], { read: ny(MON, 15, 45), asof: ny(MON, 15, 45), open: true }));
  check('... a copy read before Monday\'s close leaves that close to the quote', near(r.q.chg, pct(71.06, 70.7), 1e-4), JSON.stringify(r.q));
  hear('SPLT', 80.5, ny(TUE, 9, 31, 2), REGULAR, 80); r = row(days('SPLT', [99, 100], { ...closed, open: true }));
  check('... a split the copy does not know of waits for a new copy', shown(r) === '100.00 1.01%' && !push(r, 'SPLT', 80.6, ny(TUE, 9, 31, 3), REGULAR, 80), shown(r));
  // Sunday evening's bar of a currency becomes Monday's (its days are London's)
  hear('GBPUSD=X', 1.305, Date.UTC(2026, 11, 7, 0, 5) / 1000, REGULAR, 1.3); const fx = row(days('GBPUSD=X', [1.3, 1.302], { type: 'CURRENCY', tz: 'Europe/London', t: [MON - 3 * DAY, MON - DAY], read: MON - 1800, asof: MON - 1800, open: true }));
  check('... and a currency\'s Monday is measured against Friday, not against Sunday evening', near(fx.q.chg, pct(1.305, 1.3), 1e-4), JSON.stringify(fx.q));

  // 16:01: the build is from 15:45, the closing print came a quarter of an hour later, and after-hours prints follow it
  const late = { read: ny(TUE, 15, 46), asof: ny(TUE, 15, 45) }, two = [MON, TUE];
  hear('KO', 72.1, ny(TUE, 16, 0, 1), REGULAR, 70.7); hear('KO', 72.15, ny(TUE, 16, 0, 40), 2, 70.7); T = ny(TUE, 16, 1);
  r = row(days('KO', [70.7, 71.4], { ...late, t: two }));
  check('16:01: what follows the close is measured against the closing print, not against the last build', near(r.q.last, 72.15, 1e-6) && near(r.q.chg, pct(72.15, 72.1), 1e-4) && !r.q.est, JSON.stringify(r.q));
  const ko = catchUp(own(days('KO', [70.7, 71.4], { ...late, t: two })), latest), ko5 = catchUp(own(days('KO', [71.3, 71.4], { ...late, tf: '5m', t: [TUE + 56400, TUE + 56700] })), latest);
  check('... the finished day\'s candle ends with it too, and so does an intraday chart\'s figure', near(ko.c[1], 72.1, 1e-6) && near(ko.h[1], 72.1, 1e-6) && near(ko.live.base, 72.1, 1e-6) && near(ko5.live.base, 72.1, 1e-6) && ko5.c[1] === 71.4, JSON.stringify([ko.c, ko.live, ko5.live]));
  // a stock with a perpetual: its estimate stands on the close, and moves with it
  const est = (tf, over = {}) => ({ kind: 'ext', src: 'xyz:NVDA', isEst: true, ratio: 0.5, asof: ny(TUE, 16, 1), read: late.read, price: 180.18, base: 180, anchor: TUE + 57600, anchorAge: 60, from: TUE + 57600, est: [], ...over });
  hear('NVDA', 181.8, ny(TUE, 16, 0, 1), REGULAR, 178); T = ny(TUE, 16, 1);
  const nv = catchUp(own(days('NVDA', [178, 180], { ...late, t: two, live: est('1d') })), latest), nv5 = catchUp(own(days('NVDA', [180, 180.18], { ...late, tf: '5m', t: [TUE + 57300, TUE + 57600], live: est('5m') })), latest);
  check('... an estimate made from the last build moves with the close', nv.c[1] === 181.8 && nv.live.base === 181.8 && near(nv.live.price, 180.18 * 1.01, 1e-6) && near(nv.live.ratio, 0.505, 1e-9), JSON.stringify(nv.live));
  check('... with the bars it made', nv5.c[0] === 180 && near(nv5.c[1], 180.18 * 1.01, 1e-6) && near(nv5.o[1], 180.18 * 1.01, 1e-6) && nv5.live.base === 181.8, JSON.stringify([nv5.c, nv5.o, nv5.live]));
  catchUp(nv5, latest); check('... once', near(nv5.c[1], 180.18 * 1.01, 1e-6), nv5.c);
  const has = catchUp(own(days('NVDA', [178, 181.79], { read: ny(TUE, 16, 20), asof: ny(TUE, 16, 0, 3), t: two, live: est('1d', { base: 181.79, price: 182 }) })), latest);
  check('... a copy that has the close keeps its own', has.c[1] === 181.79 && has.live.base === 181.79 && has.live.price === 182, JSON.stringify(has.live));

  const on = catchUp(own(days('NVDA', [178, 180], { ...late, t: two, live: est('1d', { anchor: TUE + 57660, price: 182 }) })), latest);
  check('... and an estimate that stands on a print after the close stays where it is', on.live.price === 182 && on.live.ratio === 0.5 && on.live.base === 181.8, JSON.stringify(on.live));

  // 17:07: a stock without a perpetual prints once every few minutes; the build knows an older print
  hear('UNG', 10.02, ny(TUE, 16, 50), 2, 10); hear('UNG', 9.45, ny(TUE, 17, 7, 2), 2, 10); hear('UNG', 9.4, ny(TUE, 17, 7, 10), 2, 10); T = ny(TUE, 17, 11);
  const thin = (tf, t, c) => days('UNG', c, { type: 'ETF', read: ny(TUE, 17, 0), asof: ny(TUE, 16, 0, 1), tf, t, live: { kind: 'ext', src: null, isEst: false, asof: T, read: ny(TUE, 17, 0), price: 10.02, base: 10, anchor: TUE + 60600, anchorAge: T - ny(TUE, 16, 50), from: TUE + 57600, est: [] } });
  const u1 = catchUp(own(thin('1d', two, [10.1, 10])), latest), u5 = catchUp(own(thin('5m', [TUE + 57300, TUE + 60300], [10, 10.02])), latest); r = row(thin('1d', two, [10.1, 10]));
  check('17:11: its newest print stands until there is a newer one, four minutes later too', near(u1.live.price, 9.4, 1e-6) && near(u5.live.price, 9.4, 1e-6) && !u1.live.isEst && near(r.q.last, 9.4, 1e-6) && near(r.q.chg, -6, 1e-4) && r.q.note.startsWith('Latest extended-hours print'), JSON.stringify([u1.live, r.q]));

  // 17:03: the Russell future has shut at 17:00; the fund it is estimated from prints on
  const rty = (read, c, t = two, tf = '1d') => days('RTY=F', c, { type: 'FUTURE', read, asof: read - 600, t, tf, open: true, live: { kind: 'fill', isEst: true, src: 'yh:IWM', ratio: 10, asof: read, price: c[1], anchor: 0, anchorAge: 600, from: 0, est: [] } });
  hear('IWM', 196.01, ny(TUE, 16, 59, 58), 2, 200); hear('IWM', 197, ny(TUE, 17, 1), 2, 200); hear('IWM', 197.5, ny(TUE, 17, 3), 2, 200);
  r = row(rty(ny(TUE, 16, 45), [2000, 1980])); const f1 = catchUp(own(rty(ny(TUE, 16, 45), [2000, 1980])), latest);
  check('17:03: a future estimated from a fund keeps the fund\'s last price from before it shut', near(r.q.last, 1960.1, 1e-4) && near(r.q.chg, pct(1960.1, 2000), 1e-4) && near(f1.c[1], 1960.1, 1e-4), JSON.stringify([r.q, f1.c]));
  const f5 = catchUp(own(rty(ny(TUE, 16, 45), [1980, 1980], [TUE + 60600, TUE + 60900], '5m')), latest);
  check('... in the bar it was printed in', near(f5.c[1], 1960.1, 1e-4) && f5.c[0] === 1980 && !f5.now, JSON.stringify([f5.c, f5.now]));
  // 18:00: the next trade date begins, on a build from the one before
  r = row(rty(ny(TUE, 17, 15), [2000, 1960])); const d1 = own(rty(ny(TUE, 17, 15), [2000, 1960])), w1 = own({ ...rty(ny(TUE, 17, 15), [2000, 1960]), tf: '1w', t: [MON - 7 * DAY, MON] });
  const q = hear('IWM', 197, ny(TUE, 18, 0, 20), 2, 200), go = (b) => moveBars(b, 'yh:IWM', q.px, q.at, q.candle, q);
  check('18:00: its row starts the new day against the one just ended', moveQuote(r.q, r.follow, q.px, q.at, q.candle) && near(r.q.last, 1970, 1e-6) && near(r.q.chg, pct(1970, 1960), 1e-4) && r.q.spark.length === 3, JSON.stringify(r.q));
  check('... the finished day\'s candle stays, with the price beside it; the week\'s goes on', go(d1) && d1.c[1] === 1960 && near(d1.now.price, 1970, 1e-6) && d1.now.est && go(w1) && near(w1.c[1], 1970, 1e-6) && !w1.now, JSON.stringify([d1.c, d1.now, w1.c]));
  r = row(rty(ny(TUE, 17, 15), [2000, 1960]));
  check('... and a row made after that trade, as it is every minute, is in the new day too', near(r.q.last, 1970, 1e-6) && near(r.q.chg, pct(1970, 1960), 1e-4) && r.q.spark.length === 3 && !r.follow.next, JSON.stringify(r.q));
  hear('IWM', 198, ny(TUE + DAY, 10), REGULAR, 200); check('... and once the future trades again nothing older is kept for it', line.latest('yh:IWM').shut === undefined);

  // the first minute after the close, on a copy read before it; a thin stock's evening; the hour's last bar
  { const M = TUE + 14 * DAY, meta = { read: ny(M, 15, 46), asof: ny(M, 15, 45), open: true }, two = [M - DAY, M], c1 = (id, tf, t, c, o = {}) => days(id, c, { ...meta, tf, t, ...o }); line.wanted = new Set([...line.wanted, 'yh:RIGX', 'yh:WEEK', 'yh:PFE', 'yh:AMZN']); line.sync();
    const fill = (tf, t, c) => c1('AMZN', tf, t, c, { live: { kind: 'fill', src: 'xyz:AMZN', isEst: true, ratio: 1, asof: ny(M, 15, 59, 50), price: c[1], anchor: M + 56700, anchorAge: 860, from: M + 56700, partial: true, bars: 0, est: [] } });
    hear('AMZN', 210, ny(M, 16, 0, 1), REGULAR, 205); T = ny(M, 16, 0, 32);
    const up = [fill('1d', two, [205, 210]), fill('1h', [M + 52200, M + 55800], [209, 210])].map((b) => { const x = own(b), did = applyTick(x, 220.5, T * 1000, M + 57632); return [did, x.c[1], x.now && x.now.price]; });
    check('16:00:32: a stand-in that moves on after the close leaves the finished candles alone', up.every(([did, c, n]) => did && c === 210 && n === 220.5), JSON.stringify(up));
    hear('AMZN', 220.5, ny(M, 16, 0, 33), 2, 210); hear('AMZN', 220.6, ny(M, 16, 0, 35), 2, 210); T = ny(M, 16, 0, 45); const again = row(fill('1d', two, [205, 210]));
    check('... and a row made again in that minute keeps the after-hours price', shown(again) === '220.60 5.05%' && /^Latest extended-hours/.test(again.q.note), [shown(again), again.q.note]);
    hear('PFE', 26.41, ny(M, 16, 0, 1), REGULAR, 26); hear('PFE', 24.8, ny(M, 16, 8, 30), 2, 26.41); hear('PFE', 24.75, ny(M, 16, 8, 40), 2, 26.41); T = ny(M, 16, 9);
    const hour = catchUp(own(c1('PFE', '1h', [M + 52200, M + 55800], [26.3, 26.41])), latest);
    check('16:09: the hourly bar of 15:30 has ended at 16:00; what is printed after it stands beside it', hour.c[1] === 26.41 && hour.l[1] === 26.41 && near(hour.now.price, 24.75, 1e-6) && near(hour.live.price, 24.75, 1e-6), JSON.stringify([hour.c, hour.now]));
    hear('RIGX', 40, ny(M, 16, 0, 1), REGULAR, 39); hear('RIGX', 36.1, ny(M, 16, 12), 2, 40); const one = latest('yh:RIGX').px; hear('RIGX', 36, ny(M, 16, 32, 30), 2, 40); r = row(c1('RIGX', '1d', two, [39, 40]));
    check('16:32: the second far print bears out the first, however long after the close', near(one, 40, 1e-6) && shown(r) === '36.00 -10.00%', [one, shown(r)]);
    hear('WEEK', 26.45, ny(M, 16, 6), 2, 26.6); T = ny(M, 16, 7); const day2 = () => c1('WEEK', '1d', two, [26, 26.1]), wk = catchUp(own(aggregate(day2(), '1w')), latest), dy = catchUp(own(day2()), latest); // (the closing print was not heard)
    check('a weekly chart takes the close a quote states, as the daily does', [wk, dy].every((b) => b.live && near(b.live.base, 26.6, 1e-5) && near(b.c[b.c.length - 1], 26.6, 1e-5)), JSON.stringify([wk.live, wk.c, dy.live, dy.c]));
    const b5 = c1('AMZN', '5m', [M + 56700, M + 57000], [209, 210], { asof: ny(M, 15, 50) }), an = liveAnchor(b5, '5m'); check('a copy whose newest trade falls on the first second of its bar reaches that second, not the bar\'s end', an[1] === M + 57000, JSON.stringify(an)); }

  // ── Wednesday: what a check of the night's code found ──
  const WED = TUE + DAY, both = [TUE, WED], build = { read: ny(WED, 15, 46), asof: ny(WED, 15, 45), open: true }; // (the feed counts as open until 16:20)
  const chart = (sym, tf, c, over = {}) => catchUp(own(days(sym, c, { ...build, tf, t: tf === '5m' ? [WED + 56400, WED + 56700] : both, ...over })), latest);
  // 09:28: a print of the pre-market on a page whose copy has none. The session begins, and nothing trades for a while
  const tlt = { read: ny(WED, 9, 16), asof: ny(TUE, 16, 0, 1), type: 'ETF', t: [MON, TUE] };
  hear('TLT', 88.4, ny(WED, 9, 27), 0, 90); hear('TLT', 88.5, ny(WED, 9, 28), 0, 90); T = ny(WED, 9, 34);
  const quiet = catchUp(own(days('TLT', [91, 90], { ...tlt, open: true })), latest), quiet5 = catchUp(own(days('TLT', [90.1, 90], { ...tlt, open: true, tf: '5m', t: [TUE + 57000, TUE + 57300] })), latest);
  r = row(days('TLT', [91, 90], { ...tlt, open: true }));
  check('09:34: until something trades, the newest print of the pre-market stands, not yesterday\'s close', near(quiet.live.price, 88.5, 1e-6) && near(quiet5.now.price, 88.5, 1e-6) && shown(r) === '88.50 -1.67%', [quiet.live, quiet5.now, shown(r)]);
  const first = hear('TLT', 88.2, ny(WED, 9, 35, 10), REGULAR, 90), took = [quiet, quiet5].map((b) => moveBars(b, 'yh:TLT', first.px, first.at, first.candle, first));
  check('... and the first trade takes its place on the chart at once, whatever its bars\' length', took.every(Boolean) && !quiet.live && !quiet5.live && near(quiet.now.price, 88.2, 1e-6) && near(quiet5.now.price, 88.2, 1e-6) && quiet.c[1] === 90 && !quiet.now.est, [quiet.now, quiet5.now]);
  { // with a server the pre-market's bars are on the chart up to 9:25, and the session's first one follows them
    const b = days('EEM', [50, 50.2], { tf: '5m', type: 'ETF', t: [WED + 33600, WED + 33900], asof: ny(TUE, 16), live: { kind: 'ext', src: null, isEst: false, asof: ny(WED, 9, 29, 58), read: ny(WED, 9, 29, 58), anchorAge: 28, price: 50.2, base: 49 } }); b.now = { price: 50.3, at: ny(WED, 9, 29, 59), est: false };
    const q0 = hear('EEM', 50.5, ny(WED, 9, 30, 1), REGULAR, 49);
    check('... which opens the bar of 9:30', moveBars(b, 'yh:EEM', q0.px, q0.at, q0.candle, q0) && !b.live && !b.now && b.t[2] === WED + 34200 && near(b.c[2], 50.5, 1e-6) && b.c[1] === 50.2, [b.t, b.c, b.now]);
    const withPerp = days('NVDA', [180, 180.2], { tf: '5m', t: [WED + 33600, WED + 33900], asof: ny(TUE, 16), live: { kind: 'ext', src: 'xyz:NVDA', ratio: 0.5, isEst: true, asof: ny(WED, 9, 29, 58), anchorAge: 28, price: 180.2, base: 181.8, est: [[WED + 33900, WED + 33900]] } });
    check('... (a chart with estimated bars waits for the poll, a few seconds away)', !applyPrint(withPerp, 180.5, ny(WED, 9, 30, 1) * 1000, WED + 34201, REGULAR) && withPerp.live.isEst);
  }

  // 15:59: a row of the session; the closing print; then the first print after the close
  T = ny(WED, 15, 59); r = row(days('RIG', [5, 5.1], { ...build, t: both }));
  push(r, 'RIG', 5.2, ny(WED, 16, 0, 1), REGULAR, 5); const before = shown(r);
  const turnsNow = push(r, 'RIG', 5.19, ny(WED, 16, 0, 20), 2, 5.2), at20 = shown(r); hear('RIG', 4.7, ny(WED, 16, 0, 30), 2, 5.2);
  check('16:00: a row turns to the after-hours price with the first print after the close, against the closing print', before === '5.20 4.00%' && turnsNow && at20 === '5.19 -0.19%' && !r.print.regular && r.q.spark.length === 3 && r.q.note.startsWith('Latest extended-hours print') && push(r, 'RIG', 4.72, ny(WED, 16, 0, 40), 2, 5.2) && shown(r) === '4.72 -9.23%', [before, at20, r.q]);
  T = ny(WED, 16, 1); const rig = [chart('RIG', '1d', [5, 5.1]), chart('RIG', '5m', [5.12, 5.1])];
  check('... and so do its charts, from the first minute on', rig.every((b) => near(b.live.price, 4.72, 1e-6) && near(b.live.base, 5.2, 1e-6)), rig.map((b) => b.live));

  { // the same on the shared page, whose row is an estimate until then: no print of the session was heard, so the quote says what the close was
    const at20 = { ...hear('EEM', 50.5, ny(WED, 16, 0, 20), 2, 50.4), session: undefined }, one = quoteRow('EEM', own(days('EEM', [49, 50.2], { ...build, type: 'ETF', t: both, live: { kind: 'fill', src: 'xyz:EEM', isEst: true, ratio: 1, asof: ny(WED, 15, 59, 50), price: 50.2, anchor: 0, anchorAge: 600, from: WED } })));
    check('... a row estimated during the session too, with the note and the stand-in of after hours', printRow(one.q, one.print, one.follow, at20.px, at20.at, 2, ny(WED, 16, 0, 21) * 1000, at20) && near(one.q.chg, pct(50.5, 50.4), 1e-3) && /^Latest extended-hours print/.test(one.q.note) && !moveQuote(one.q, one.follow, 50.6, ny(WED, 16, 0, 50) * 1000) && moveQuote(one.q, one.follow, 50.6, ny(WED, 16, 1, 30) * 1000) && /^Estimate via EEM perp/.test(one.q.note) && near(one.q.chg, pct(one.q.last, 50.4), 1e-3), one.q); }

  // 16:05: a page just opened has not heard the closing print. The first quote after the close says what it was
  hear('EEM', 50.3, ny(WED, 16, 5), 2, 50.4); T = ny(WED, 16, 5, 2);
  // (the page of this test heard EEM at 9:30: one that has heard nothing of the session keeps no such print)
  const say = (over) => { const m = { ...latest('yh:EEM'), session: undefined, ...over }; return { m, on: (b) => catchUp(own(b), () => m) }; };
  const told = say(), eem = days('EEM', [49, 50], { ...build, type: 'ETF', t: both }), eem5 = { ...eem, tf: '5m', t: [TUE + 57300, WED + 56700] }, a1 = told.on(eem), a5 = told.on(eem5), ar = quoteRow('EEM', told.on(eem));
  check('16:05: with no closing print heard, the change is against the close the quote itself states', [a1, a5].every((b) => near(b.live.base, 50.4, 1e-5) && near(b.live.price, 50.3, 1e-6)) && near(a1.c[1], 50.4, 1e-5) && near(ar.q.chg, pct(50.3, 50.4), 1e-3), [a1.live, a5.live, ar.q]);
  const old = say({ candle: { ...told.m.candle, prev: 49 } }), o1 = old.on(eem), o5 = old.on(eem5);
  check('... unless that is the close of the day before', o1.live.base === 50 && o5.live.base === 50 && o1.c[1] === 50, [o1.live, o5.live]);
  const wkly = told.on({ ...eem, tf: '1w', t: [MON - 7 * DAY, MON] }); check('... (a weekly bar cannot tell which it is, and stays)', wkly.live.base === 50, wkly.live);
  const afterClose = say({}).on({ ...eem, c: [49, 50.41], meta: { ...eem.meta, asof: ny(WED, 16, 0, 2) } }); check('... and a copy that has the close keeps its own', afterClose.live.base === 50.41 && afterClose.c[1] === 50.41, afterClose.live);
  { // an estimate from a copy that stops at 15:45, taken to the close by its stand-in (static.js, toClose): the closing print sets it right, from where the copy ends
    hear('NVDA', 183.6, ny(WED, 16, 0, 1), REGULAR, 181.8); T = ny(WED, 16, 2);
    const b = own(days('NVDA', [180, 181, 182, 182.2], { ...build, tf: '5m', t: [WED + 56400, WED + 56700, WED + 57300, WED + 57600], live: est('5m', { asof: T, price: 182.2, base: 182, ratio: 0.5, anchor: WED + 57600, short: WED + 56700, from: WED + 56700 }) })); catchUp(b, latest);
    const k = 183.6 / 182, part = (w) => 1 + ((k - 1) * (w - WED - 56700)) / 900;
    check('... an estimate that ran up to the close is brought to the closing print, little by little', b.c[0] === 180 && near(b.c[1], 181 * part(WED + 57000), 1e-5) && near(b.c[2], 183.6, 1e-5) && near(b.c[3], 182.2 * k, 1e-5) && near(b.live.price, 182.2 * k, 1e-5) && near(b.live.base, 183.6, 1e-6), [b.c, b.live]);
    const hour = own(days('NVDA', [180, 182, 182.2], { ...build, tf: '1h', t: [WED + 52200, WED + 55800, WED + 57600], live: est('1h', { asof: T, price: 182.2, base: 182, ratio: 0.5, anchor: WED + 57600 }) })); catchUp(hour, latest);
    check('... on an hourly chart the bar of 15:30 ends at 16:00, where the next begins: what follows the close does not move it', hour.c[1] === 182 && near(hour.c[2], 182.2 * k, 1e-5), hour.c);
  }

  // a stock that prints twice an hour: 0.7% below its close, accepted. Then one far off, after forty minutes
  hear('GPOR', 165.3, ny(WED, 17), 2, 166.48); hear('GPOR', 165.31, ny(WED, 17, 0, 20), 2, 166.48);
  const gp = days('GPOR', [167, 166.48], { read: ny(WED, 16, 30), asof: ny(WED, 16, 0, 1), t: both }), view = () => { const b = catchUp(own(gp), latest); return `${b.live ? b.live.price.toFixed(2) : 'close'} ${shown(row(gp)).split(' ')[0]}`; }, v0 = view(), shot = catchUp(own(gp), latest);
  const far = hear('GPOR', 163.5, ny(WED, 17, 41), 2, 166.48);
  check('17:41: one print far off after a long silence does not undo the ones accepted before', v0 === '165.31 165.31' && !moveBars(shot, 'yh:GPOR', far.px, far.at, far.candle, far) && view() === '165.31 165.31', [v0, view()]);
  hear('GPOR', 165.2, ny(WED, 17, 43), 2, 166.48); check('... the next one, back near them, is taken at once: the other was a stray', view() === '165.20 165.20', view());
  hear('GPOR', 163.5, ny(WED, 18, 20), 2, 166.48); const v1 = view(); hear('GPOR', 163.6, ny(WED, 18, 22), 2, 166.48);
  check('... and where the next one bears it out, that is the price', v1 === '165.20 165.20' && view() === '163.60 163.60', [v1, view()]);
  hear('GPOR', 161.5, ny(WED, 19), 2, 166.48); const v2 = view(); hear('GPOR', 159.6, ny(WED, 19, 2), 2, 166.48);
  check('... also where it goes further the same way: a jump does not land on one price', v2 === '163.60 163.60' && view() === '159.60 159.60', [v2, view()]);

  // two trades in one second (quotes are dated by the second)
  T = ny(WED, 18, 30); r = row(days('AMD', [470, 468], { read: ny(WED, 16, 30), asof: ny(WED, 16, 0, 1), t: both })); const amd = chart('AMD', '5m', [468, 468], { read: ny(WED, 16, 30), asof: ny(WED, 16, 0, 1), open: false }), sec = ny(WED, 18, 30, 5);
  for (const px of [470, 470.5]) { const m = hear('AMD', px, sec, 2, 468); moveBars(amd, 'yh:AMD', m.px, m.at, m.candle, m); printRow(r.q, r.print, r.follow, m.px, m.at, 2, T * 1000, m); }
  const same = latest('yh:AMD'); check('two trades of one second: the second is the price, on the chart and in the list', amd.live.price === 470.5 && r.q.last === 470.5 && !moveBars(amd, 'yh:AMD', same.px, same.at, same.candle, same) && !printRow(r.q, r.print, r.follow, same.px, same.at, 2, T * 1000, same), [amd.live, r.q]);

  // a poll that ends with a real print tells the scale it sets: a minute later the estimate goes on from it
  T = ny(WED, 18, 41, 30); const printed = (tf) => days('NVDA', [183.6, 184], { tf, t: tf === '1d' ? both : [WED + 67200, WED + 67200 + 60], read: T, asof: ny(WED, 16, 0, 2), live: { kind: 'ext', src: 'xyz:NVDA', ratio: 0.5, isEst: false, asof: T, read: T, anchorAge: 30, price: 184, base: 183.6, anchor: WED + 67260, from: WED + 57600, est: [] } });
  const tick = (b, px, at) => moveBars(b, 'xyz:NVDA', px, at * 1000, null, undefined, at * 1000);
  const d2 = own(printed('1d')), l2 = quoteRow('NVDA', own(printed('1d')));
  check('18:41: after a poll that ends with a print, the print stands for a minute, then its stand-in goes on from it', !tick(d2, 369, ny(WED, 18, 41, 50)) && d2.live.price === 184 && tick(d2, 369, ny(WED, 18, 42, 1)) && d2.live.price === 184.5 && d2.live.isEst
    && !moveQuote(l2.q, l2.follow, 369, ny(WED, 18, 41, 50) * 1000) && l2.q.last === 184 && moveQuote(l2.q, l2.follow, 369, ny(WED, 18, 42, 1) * 1000) && l2.q.last === 184.5 && l2.q.est && /^Estimate via NVDA/.test(l2.q.note), [d2.live, l2.q]);
  const its = { ...hear('NVDA', 184, ny(WED, 18, 40, 5), 2, 183.6), ratio: 0.501 }, d3 = catchUp(own(printed('1d')), (c) => (c === 'yh:NVDA' ? its : undefined));
  check('... counted from the second it was printed in, where the page has heard it, and from where its stand-in stood then', d3.live.price === 184 && d3.live.print === ny(WED, 18, 40, 5) && tick(d3, 368, ny(WED, 18, 41, 31)) && near(d3.live.price, 368 * 0.501, 1e-6), d3.live);
  { // (2026-12-28, 04:06: SPY's chart went back from its estimate to a print 69 seconds old at every poll, until the next trade)
    const heardAt = (at) => (c) => (c === 'yh:NVDA' ? its : c === 'xyz:NVDA' ? { px: 368, at: at * 1000, candle: null } : undefined), then = (at, tf = '1d') => catchUp(own(printed(tf)), heardAt(at));
    const after = then(ny(WED, 18, 41, 10)), five = then(ny(WED, 18, 41, 10), '5m'), before = then(ny(WED, 18, 41)), listed = quoteRow('NVDA', then(ny(WED, 18, 41, 10)), heardAt(ny(WED, 18, 41, 10)));
    check('... and a poll after that minute does not put the old print back: what its stand-in traded at since is the newer', near(after.live.price, 368 * 0.501, 1e-6) && after.live.isEst && near(five.live.price, 368 * 0.501, 1e-6) && near(five.c[1], 368 * 0.501, 1e-6)
      && near(listed.q.last, 368 * 0.501, 1e-6) && listed.q.est && /^Estimate via NVDA/.test(listed.q.note), [after.live, five.live, listed.q]);
    check('... within it, the print is what stands', before.live.price === 184 && !before.live.isEst, before.live);
    const cold = (at) => catchUp(own(printed('1d')), (c) => (c === 'xyz:NVDA' ? { px: 368, at: at * 1000, candle: null } : undefined)); // the print itself not heard: known by the end of its minute
    check('... nor does one that was only polled, by the end of its minute', cold(ny(WED, 18, 41, 29)).live.price === 184 && !cold(ny(WED, 18, 41, 29)).live.isEst, cold(ny(WED, 18, 41, 29)).live);
    const est1 = catchUp(own({ ...printed('1d'), live: { ...printed('1d').live, isEst: true, price: 184.3 } }), heardAt(ny(WED, 18, 41, 28)));
    check('a trade the poll already holds changes no price, but the chart is still streaming', est1.live.price === 184.3 && est1.live.tick === ny(WED, 18, 41, 28) && before.live.tick === ny(WED, 18, 41), [est1.live, before.live]);
  }

  // a fund that a future is estimated from: the first quote heard, far from what the estimate stands on, may be a stray one
  T = ny(WED, 20, 1); const ym = days('YM=F', [49000, 49100], { type: 'FUTURE', read: ny(WED, 19, 59), asof: ny(WED, 19, 49), t: [WED, WED + DAY], open: true, live: { kind: 'fill', isEst: true, src: 'yh:DIA', ratio: 100, asof: ny(WED, 19, 59), price: 49100, anchor: 0, anchorAge: 600, from: 0, est: [] } });
  r = row(ym); const live = own(ym), odd = hear('DIA', 485, ny(WED, 20, 1), 4, 490), onRow = (m) => moveQuote(r.q, r.follow, m.px, m.at, m.candle, m), onChart = (m) => moveBars(live, 'yh:DIA', m.px, m.at, m.candle, m);
  const no = [onChart(odd), onRow(odd), live.c[1], r.q.last], ok = (hear('DIA', 491.1, ny(WED, 20, 1, 5), 4, 490), hear('DIA', 491.2, ny(WED, 20, 1, 9), 4, 490));
  check('a stray print of a fund does not move the future estimated from it', no.join() === 'false,false,49100,49100' && onChart(ok) && onRow(ok) && near(live.c[1], 49120, 1e-5) && near(r.q.last, 49120, 1e-5), [no, live.c, r.q]);
  Date.now = real;
}

// ── overnight (20:00 to 04:00 New York): trades are pushed, but no poll ever holds them ──
{
  const DAY = 86400, H = 3600, NY = 5 * H, NIGHT = Date.UTC(2026, 11, 27, 20, 16) / 1000, U = NIGHT + NY, thu = Date.UTC(2026, 11, 24) / 1000; // Sunday 20:16 in New York; the last session was Thursday's
  const poll = (tf, now, px, perp) => ({ symbol: perp ? 'USO' : 'UNG', tf, t: tf === '1d' ? [thu - DAY, thu] : [now - (now % 300) - NY - 300, now - (now % 300) - NY], o: [px, px], h: [px, px], l: [px, px], c: [px, px], v: [9, 9], meta: { type: 'ETF', tz: 'America/New_York', open: false, asof: U - 3 * DAY },
    live: { kind: 'ext', base: px, asof: now, read: now - 20, anchorAge: now - (U - 75 * H), price: px, ...(perp ? { src: 'xyz:CL', isEst: true, ratio: px / perp } : { src: null, isEst: false }) } });
  const put = (b, px, at, now, memo, hours = OVERNIGHT) => applyPrint(b, px, at * 1000, now - NY, hours, now * 1000, at - NY, memo);
  const tick = (b, perp, at) => applyTick(b, perp, at * 1000, at - NY); // a trade of the proxy
  const said = (over = {}) => ({ at: U * 1000, sure: true, ...over }); // the line's record of a quote
  // no proxy: the print stands until a newer one
  let memo = said(), b = poll('1d', U + 600, 10.15);
  check('overnight: a stock\'s newest trade stands after a poll that knows only Thursday\'s, ten minutes old or not', put(b, 9.69, U, U + 600, memo) && b.live.price === 9.69 && !b.live.isEst && b.live.anchorAge === 600 && b.c[1] === 10.15);
  b = poll('1d', U + 8 * H, 10.15); b.live.anchorAge = 60; b.live.price = 9.8; // 04:15, a pre-market print of 04:14 in the poll
  check('... until the pre-market\'s first print is in it', !put(b, 9.69, U, U + 8 * H, memo) && b.live.price === 9.8);
  { // a chart whose last bar is the evening's, hours ago: nothing will bring the next one
    const hour = { ...poll('1h', U, 10.15), t: [thu + 18 * H, thu + 19 * H] }, ten = () => { const x = poll('5m', U + 8 * H, 10.15); x.live.anchorAge = 60; return x; }; // (ten: 04:15, the pre-market's bars come with the poll)
    const shut = { ...hour, live: undefined, now: undefined, meta: { ...hour.meta, last: 10.17 } };
    check('... against the official close, where the last bar of its timeframe misses it', put(shut, 9.69, U, U + 1, said()) && shut.live.base === 10.17 && shut.c[1] === 10.15, shut.live);
    const soon = { ...hour, now: undefined, live: { ...hour.live, asof: thu + 20 * H + NY, read: thu + 20 * H + NY, anchorAge: 60 } }, five = thu + 20 * H + NY + 300; // 20:05, the bar of 19:00 being the last
    check('... from the end of the last bar on', put(soon, 9.69, five, five + 1, said({ at: five * 1000 })) && soon.now && soon.now.price === 9.69 && soon.c[1] === 10.15);
    check('... and is drawn beside the bars of an intraday chart, whatever its bars\' length', put(hour, 9.69, U, U + 1, said()) && hour.t.length === 2 && hour.c[1] === 10.15 && hour.now.price === 9.69 && !hour.now.est && ['30m', '4h'].every((tf) => { const x = { ...hour, tf, t: [thu + 15 * H, thu + 16 * H], now: undefined, live: poll('1h', U, 10.15).live }; put(x, 9.69, U, U + 1, said()); return x.now && x.now.price === 9.69; }));
    const x = ten(); x.live.asof = x.live.read = U + 8 * H; applyPrint(x, 9.8, (x.t[1] + NY + 301) * 1000, x.t[1] + 301, 0, (x.t[1] + NY + 301) * 1000, x.t[1] + 301, said());
    check('... where a poll will bring the bar, it is left to it', x.live.price === 9.8 && !x.now);
  }
  { // no print since the close, no proxy: the poll has no `live` at all
    const bare = (over = {}) => ({ ...poll('1d', U, 10.15), live: undefined, ...over }), meta = bare().meta;
    b = bare(); check('... also where the poll knows no extended-hours value to put it on', put(b, 9.69, U, U + 600, said()) && b.live.price === 9.69 && b.live.base === 10.15 && b.live.kind === 'ext' && !b.live.isEst && b.c[1] === 10.15 && prints(b) === 'yh:UNG' && quoteRow('UNG', b).q.last === 9.69);
    const pre = (over) => { const x = bare(over); return put(x, 9.69, U, U + 1, said(), 0); };
    check('... and so for a print of the pre-market, with a server or on the shared page', pre() && pre({ meta: { ...meta, snapshot: U - 900 } }));
    check('... an index and a stock of another country have no such value', ['INDEX', 'CURRENCY'].every((type) => !put(bare({ meta: { ...meta, type } }), 9.69, U, U + 1, said())) && !put(bare({ meta: { ...meta, tz: 'Asia/Tokyo' } }), 9.69, U, U + 1, said()));
    // Monday: the print's own time decides, not that the feed counts as open from 9:25 to 16:20
    const mon = (h, m, s = 0) => thu + 4 * DAY + (h + 5) * H + m * 60 + s, at = (h, m, now, open = true) => put(bare({ meta: { ...meta, open } }), 9.69, mon(h, m), now, said(), 0);
    check('... nor has a market that is trading; what was printed before it opened stands until something has traded', at(9, 26, mon(9, 26, 1)) && at(9, 29, mon(9, 31)) && !at(9, 31, mon(9, 31, 1)) && !at(9, 29, mon(16, 0, 30)));
  }
  // with one: it is the price for a minute, then the scale
  memo = said(); b = poll('5m', U - 1, 136, 80); tick(b, 80.1, U - 0.2); // the estimate has 1.70 to the barrel
  check('... with a proxy it is the price when it comes', put(b, 135.2, U, U + 1, memo) && b.live.price === 135.2 && !b.live.isEst && near(memo.ratio, 135.2 / 80.1) && b.c[1] === 135.2);
  b = poll('5m', U + 30, 137.7, 81);
  check('... and after a poll half a minute later, at the ratio it came with', put(b, 135.2, U, U + 31, memo) && b.live.price === 135.2 && !b.live.isEst && b.live.ratio === memo.ratio);
  b = poll('5m', U + 900, 137.7, 81);
  check('... a quarter of an hour later the estimate goes on from it: what the proxy trades at now, at that ratio', put(b, 135.2, U, U + 900, memo) && b.live.isEst && near(b.live.price, 81 * 135.2 / 80.1, 1e-6) && b.live.ratio === memo.ratio && b.live.anchorAge === 900 && b.c[1] === b.live.price && JSON.stringify(follows(b)) === JSON.stringify({ coin: 'xyz:CL', ratio: memo.ratio, kind: 'ext' }));
  check('... and with each trade of the proxy', tick(b, 82, U + 905) && near(b.live.price, 82 * memo.ratio, 1e-6));
  b = poll('5m', U + 900, 137.7, 81);
  check('... without a known ratio an old print says nothing', !put(b, 135.2, U, U + 900, said()) && b.live.price === 137.7);
  { // trades 40 s apart while the proxy climbs 1.5%: each must be held against what the proxy trades at then
    const path = []; b = poll('5m', U - 1, 136, 80); let was = 0, last = null;
    for (let i = 0; i <= 60; i++) {
      const at = U + i * 10, perp = 80 * (1 + 0.00025 * i); tick(b, perp, at);
      if (i % 4 === 0) { last = said({ at: at * 1000, path }); put(b, perp * 1.69, at, at + 0.5, last); was = Math.max(was, Math.abs(last.ratio / 1.69 - 1)); }
    }
    check('... trades less than a minute apart are each measured by the proxy\'s price at the time', was < 1e-6 && follows(b).coin === 'xyz:CL', was);
    b = poll('5m', U + 660, 81.2 * 1.7, 81.2);
    check('... so the estimate that goes on from the last of them is right', put(b, 81.2 * 1.69, U + 600, U + 661, last) && near(b.live.price, 81.2 * 1.69, 1e-6) && b.live.isEst, b.live.price);
  }
  // the first quote heard may be a stray one
  b = poll('1d', U + 5, 10.15);
  check('... the first one heard, far from what is shown, waits for another; near it, it is taken', !put(b, 9.69, U, U + 5, said({ sure: false })) && put(b, 10.12, U, U + 5, said({ sure: false })) && put(b, 9.69, U + 2, U + 5, said({ at: (U + 2) * 1000 })));
  b = poll('5m', U - 1, 136, 80); catchUp(b, (c) => (c === 'xyz:CL' ? { px: 80.1, at: U * 1000 - 200, candle: {} } : said({ px: 135.2, candle: { t: U * 1000, hours: OVERNIGHT } })), (U + 1) * 1000);
  check('... a poll older than both is brought up to the proxy\'s trade first, which the print is then held against', b.live.price === 135.2 && near(b.live.ratio, 135.2 / 80.1), b.live);
  memo = said({ sure: false }); put(poll('5m', U, 136, 80), 135.5, U, U + 1, memo); b = poll('5m', U + 900, 138.4, 81.4); // since then the proxy has gone 1.7% up
  check('... once: taken, it is not judged again by an estimate that has moved since', put(b, 135.5, U, U + 900, memo) && near(b.live.price, 81.4 * 135.5 / 80, 1e-6), b.live);

  // the estimated bars stand at Thursday's scale in every poll: beside the trade they would be a jump of the newest bar.
  // They are drawn from Thursday's ratio to the trade's in a straight line.
  const night = NIGHT - (NIGHT % H), A = thu + 17 * H; // the poll's last print: Thursday 17:00
  const hourly = (tail = 137.7) => { // the hours from 16:00 to 20:00, at 1.70 to the barrel throughout
    const px = [137.2, 137, 136.8, 136.6, tail], t = px.map((_, i) => night + (i - 4) * H);
    return { ...poll('1h', U + 900, tail, 81), t, o: px.map((p) => p - 0.1), h: px.map((p) => p + 0.2), l: px.map((p) => p - 0.3), c: [...px], v: px.map(() => 0), live: { ...poll('1h', U + 900, tail, 81).live, anchor: A } };
  };
  const line = (w) => (w >= NIGHT ? 1.68 : 1.7 + ((1.68 - 1.7) * (w - A)) / (NIGHT - A)) / 1.7, tol = 2e-6, later = U + 900, was = hourly(), all = (x) => JSON.stringify([x.o, x.h, x.l, x.c]);
  const straight = (x, upTo = 5) => x.t.slice(0, upTo).every((t, i) => near(x.o[i], was.o[i] * line(t), tol) && near(x.c[i], i === 4 ? 81 * 1.68 : was.c[i] * line(t + H), tol) && near(x.h[i], was.h[i] * line(t + H / 2), tol) && near(x.l[i], was.l[i] * line(t + H / 2), tol));
  const path = [[U, 1.68]]; memo = said({ ratio: 1.68, path }); b = hourly();
  check('overnight, intraday: the bars estimated since Thursday\'s last print go from its scale to the one of the night\'s newest trade, in a straight line', put(b, 135.2, U, later, memo) && straight(b) && b.c[3] < was.c[3] * 0.9905, [b.o, b.h, b.l, b.c]);
  const once = all(b);
  check('... once, however often the trade is applied', !put(b, 135.2, U, later, memo) && all(b) === once);
  check('... the next one leaves them as they are and only moves on what comes after it', put(b, 136.89, later, later + 1, said({ at: later * 1000, path })) && straight(b, 4) && near(b.o[4], was.o[4] * line(night), tol) && near(b.live.ratio, 1.69) && b.c[4] === 136.89 && path.length === 2, [b.o, b.c]);
  b = hourly(); b.live.asof = later + 60;
  check('... and a later poll comes out the same with both', put(b, 136.89, later, later + 61, { at: later * 1000, ratio: 1.69, path }) && straight(b, 4) && near(b.o[4], was.o[4] * line(night), tol) && near(b.c[4], 81 * 1.69, tol));
  { // the page caches one copy of a poll, and makes 4h bars of the hourly ones
    const one = hourly(), four = aggregate(one, '4h'), cached = JSON.stringify([one, four]), mine = [own(one), own(four), own(sliceBars(one, 2))]; memo = said({ ratio: 1.68, path: [[U, 1.68]] });
    const moved = mine.every((x) => put(x, 135.2, U, later, memo)), ends = mine.map((x) => x.c[x.c.length - 1]);
    check('... each chart, row and alert on a copy of its own: what is cached stays as it was polled', moved && JSON.stringify([one, four]) === cached && ends.every((x) => near(x, 81 * 1.68, tol)) && mine[1].t.length === 2 && near(mine[1].c[0], was.c[3] * line(night), tol), ends);
  }
  b = hourly(); b.live.anchor = night + 60; put(b, 135.2, U, later, said({ ratio: 1.68, path: [[U, 1.68]] })); // as a 4h bar from 16:00 holds the evening's prints, and the first hours of the night
  check('... a bar that also holds real prints keeps them: only its close moves', b.o[4] === was.o[4] && b.h[4] === was.h[4] && near(b.c[4], 81 * 1.68, tol) && b.l[4] === Math.min(was.l[4], b.c[4]) && b.c[3] === was.c[3], [b.o, b.h, b.l, b.c]);
  b = hourly(); b.live.anchor = night - H; put(b, 135.2, U, later, said({ ratio: 1.68, path: [[night + NY - 3 * H, 1.6], [U, 1.68]] }));
  check('... a trade from before the poll\'s last print has no say in what comes after that', b.c[2] === was.c[2] && b.o[3] === was.o[3] && near(b.c[3], was.c[3] * (1.7 - (0.02 * H) / (NIGHT - night + H)) / 1.7, tol), [b.o, b.c]);
  { const level = hourly(); for (const k of ['o', 'h', 'l', 'c']) level[k] = level[k].map(() => 136); put(level, 135.2, U, later, said({ ratio: 1.68, path: [[U, 1.68]] }));
    check('... an estimated bar that did not move still spans its open and close when it is tilted', level.t.every((_, i) => level.h[i] >= Math.max(level.o[i], level.c[i]) && level.l[i] <= Math.min(level.o[i], level.c[i])) && level.o[1] > level.c[1], [level.o, level.h, level.l, level.c]); }
  { const knots = [], see = poll('5m', U - 1, 136, 80); for (const s of [0, 10, 20, 30, 45, 61, 75]) put(see, 135 + s / 100, U + s, U + s + 0.5, said({ at: (U + s) * 1000, path: knots }));
    check('... of a run of trades the page keeps the scale every half minute or so, and always the newest', JSON.stringify(knots.map((k) => k[0] - U)) === '[0,30,61,75]' && near(knots[3][1], 135.75 / 80), JSON.stringify(knots)); }
  b = hourly(); check('... the same for a print of the pre-market or the evening', applyPrint(b, 135.2, U * 1000, later - NY, 0, later * 1000, U - NY, said({ ratio: 1.68, path: [[U, 1.68]] })) && straight(b));

  // the same on a watchlist row: from the daily bars just polled, brought up to what has been heard
  const row = (now, px, perp, m, hl) => quoteRow(perp ? 'USO' : 'UNG', catchUp(poll('1d', now, px, perp), (c) => (c === 'xyz:CL' ? hl : m), now * 1000)), D = NIGHT - (NIGHT % DAY);
  const heard = (px, over = {}) => said({ px, candle: { t: U * 1000, hours: OVERNIGHT }, ...over }), prt = (r, m, now) => printRow(r.q, r.print, r.follow, m.px, m.at, OVERNIGHT, now * 1000, m);
  let r = row(U + 600, 10.15, 0, heard(9.69));
  check('overnight, watchlist: the newest trade stands after a poll', r.q.last === 9.69 && near(r.q.chg, (9.69 / 10.15 - 1) * 100) && !r.q.est && r.q.note.startsWith('Latest extended-hours print'), JSON.stringify(r));
  memo = heard(9.69, { sure: false }); r = row(U + 5, 10.15);
  const nigh = heard(10.12, { sure: false });
  check('... a first quote far off waits for another', !prt(r, memo, U + 5) && !memo.sure && r.q.last === 10.15 && prt(r, nigh, U + 5) && r.q.last === 10.12 && nigh.sure);
  memo = heard(135.2); r = row(U - 1, 136, 80); moveQuote(r.q, r.follow, 80.1, U * 1000 - 200);
  check('... with a proxy: the price as it comes, at a ratio of its own', prt(r, memo, U + 1) && r.q.last === 135.2 && !r.q.est && near(memo.ratio, 135.2 / 80.1) && near(r.follow.ratio, memo.ratio) && JSON.stringify(memo.path) === JSON.stringify([[U, memo.ratio]]));
  check('... from which the proxy\'s trades move it on after a minute', !moveQuote(r.q, r.follow, 80.5, (U + 3) * 1000) && r.q.last === 135.2 && moveQuote(r.q, r.follow, 80.6, (U + 61) * 1000) && near(r.q.last, 80.6 * memo.ratio) && r.q.est);
  r = row(U + 30, 137.7, 81, memo, { px: 81.05, at: (U + 30.5) * 1000, candle: {} });
  check('... while it stands, a poll changes neither the price nor what the proxy is known to trade at', r.q.last === 135.2 && !r.q.est && r.follow.px === 81.05 && r.follow.stood === U && !moveQuote(r.q, r.follow, 81.1, (U + 40) * 1000) && moveQuote(r.q, r.follow, 81.1, (U + 61) * 1000) && near(r.q.last, 81.1 * memo.ratio), JSON.stringify(r));
  r = row(U + 900, 137.7, 81, memo, { px: 79, at: (U + 100) * 1000, candle: {} });
  check('... and a later one does not undo it', r.q.est && near(r.q.last, 81 * memo.ratio, 1e-6) && near(r.follow.ratio, memo.ratio) && /^Estimate via CL/.test(r.q.note) && near(r.q.chg, (r.q.last / 137.7 - 1) * 100), JSON.stringify(r));
  r = row(U + 900, 137.7, 81);
  check('... without a known ratio an old print says nothing there either', !prt(r, heard(135.2), U + 900) && r.q.last === 137.7 && r.q.est && near(r.follow.ratio, 1.7));
  memo = heard(135.2); r = row(U - 1, 136, 80);
  check('... with no trade of the proxy seen yet, its price is the poll\'s', prt(r, memo, U + 1) && near(memo.ratio, 135.2 / 80));

  // which session a print belongs to, and which one the series was built for
  const day = { ...poll('1d', U, 136, 80), live: undefined }, eve = poll('1d', U, 136, 80);
  check('a print of the session on a pre-market series, or the reverse, says that a poll is due', turned(eve, 'yh:USO', REGULAR) && turned(day, 'yh:USO', 2) && !turned(eve, 'yh:USO', OVERNIGHT) && !turned(day, 'yh:USO', REGULAR) && !turned(eve, 'xyz:CL', REGULAR) && !turned(null, 'yh:USO', REGULAR)
    && !turned({ ...day, live: { kind: 'fill', isEst: true, src: 'xyz:CL', ratio: 1.7 } }, 'yh:USO', REGULAR)); // (the shared page's projection of the session)
}

// ── alerts on a stock's own prints ──
{
  const { watchFor, liveCross } = await import('../web/js/alerts.js');
  const b = { symbol: 'NVDA', tf: '1d', t: [T0], o: [1], h: [1], l: [1], c: [100], v: [1], meta: { type: 'EQUITY', open: true, asof: 500 } };
  const w = watchFor(b, 1_000_000);
  check('an alert on a stock in its session watches the stock\'s own prints', w && w.coin === 'yh:NVDA' && w.ratio === 1 && w.asof === 500 && w.regular === true);
  check('... not when the market is closed or the newest value is an estimate', watchFor({ ...b, meta: { ...b.meta, open: false } }) === null && watchFor({ ...b, live: { kind: 'ext', src: 'xyz:NVDA', ratio: 2, isEst: true, asof: 1 } }) === null);
  const a = { active: true, side: 'below', level: 105 };
  check('... a session print across the level is a cross, a pre-market one is not', liveCross(a, w, 'yh:NVDA', 106, 1_000_500, REGULAR) === 'above' && liveCross(a, w, 'yh:NVDA', 106, 1_000_500, 0) === null && liveCross(a, w, 'yh:NVDA', 106, 1_000_500) === null);
}
// ── what an independent review of the pushed prints found ──
{
  const M = T0;
  const stock = (extra = {}) => ({ symbol: 'NVDA', tf: '1m', t: [M - 60, M], o: [100, 100.5], h: [100.6, 100.8], l: [99.9, 100.4], c: [100.5, 100.6], v: [5, 2], meta: { type: 'EQUITY', tz: 'America/New_York', open: true, asof: M + 10 }, ...extra });
  // a print belongs to the bar holding its own time, not the one the clock is in when it is handled
  let b = stock();
  check('a print handled after its minute ended still lands in its own bar', applyPrint(b, 100.7, (M + 58) * 1000, M + 61, REGULAR, (M + 61) * 1000, M + 58) && b.t.length === 2 && b.c[1] === 100.7);
  b = stock({ tf: '15m', t: [M - 900, M] });
  check('... a delayed exchange\'s prints never open a bar at the clock\'s time', applyPrint(b, 100.7, (M + 90) * 1000, M + 990, REGULAR, (M + 990) * 1000, M + 90) && b.t.length === 2 && b.c[1] === 100.7);
  check('... and a print from before the newest bar is left alone', !applyPrint(stock({ meta: { type: 'EQUITY', tz: 'America/New_York', open: true, asof: M - 100 } }), 100.7, (M - 5) * 1000, M + 3, REGULAR, (M + 3) * 1000, M - 5));
  // the closing print belongs to the session's last bar
  const D = Math.floor(T0 / 86400) * 86400, at = (h, m, s = 0) => D + h * 3600 + m * 60 + s;
  b = stock({ t: [at(15, 58), at(15, 59)] });
  check('the closing print is folded into the last bar, not opened as a 16:00 one', applyPrint(b, 100.9, 2e12, at(16, 0, 3), REGULAR, undefined, at(16, 0, 2)) && b.t.length === 2 && b.c[1] === 100.9);
  b = stock({ tf: '30m', t: [at(12, 0), at(12, 30)], meta: { type: 'EQUITY', tz: 'America/New_York', open: true, asof: 5, early: 780 } });
  check('... at 13:00 on a short day too', applyPrint(b, 100.9, 2e12, at(13, 0, 3), REGULAR, undefined, at(13, 0, 1)) && b.t.length === 2 && b.c[1] === 100.9);
  b = stock({ t: [at(15, 57), at(15, 58)] });
  check('... while 15:59 still opens', applyPrint(b, 100.9, 2e12, at(15, 59, 3), REGULAR, undefined, at(15, 59, 2)) && b.t.length === 3);
  // outside the session, a poll built from minutes read earlier does not undo a newer print
  const ext = (read, age = 0) => stock({ tf: '5m', t: [T0 - 300, T0], live: { kind: 'ext', src: null, isEst: false, asof: T0 + 6, read, price: 100.7, base: 100, anchorAge: age } });
  check('a print newer than the read behind a poll is applied again after it', heldTo(ext(T0 - 2).live) === T0 - 2 && applyPrint(ext(T0 - 2), 102, (T0 + 4) * 1000, T0 + 7, 0, (T0 + 7) * 1000, T0 + 4));
  check('... one the read holds is not', !applyPrint(ext(T0 - 2), 102, (T0 - 3) * 1000, T0 + 7, 0, (T0 + 7) * 1000, T0 - 3) && heldTo(ext(undefined).live) === T0 + 6);
  // a print applied again after a rebuild of the shared page's projection keeps what the proxy did since
  const fill = (price, asof) => stock({ tf: '5m', t: [T0 - 300, T0], c: [100.5, price], h: [100.6, 200], l: [99.9, 50], live: { kind: 'fill', src: 'xyz:NVDA', ratio: 0.5, isEst: true, asof, price } });
  const memo = {}; b = fill(99.5, T0 + 1); // perp at 199
  applyPrint(b, 100, (T0 + 5) * 1000, T0 + 6, REGULAR, (T0 + 6) * 1000, T0 + 5, memo);
  const r0 = b.live.ratio; b = fill(103, T0 + 100); // rebuilt: perp at 206
  check('a print replayed onto a newer projection re-anchors it without cancelling the proxy\'s move',
    near(memo.ratio, 100 / 199, 1e-5) && applyPrint(b, 100, (T0 + 5) * 1000, T0 + 101, REGULAR, (T0 + 101) * 1000, T0 + 5, memo) && near(b.c[1], 206 * r0, 1e-4) && b.live.ratio === r0 && b.live.isEst, [b.c[1], b.live.ratio, r0]);
  b = fill(103, T0 + 50);
  check('... once it has been the price for its minute', applyPrint(b, 100, (T0 + 5) * 1000, T0 + 51, REGULAR, (T0 + 51) * 1000, T0 + 5, memo) && b.c[1] === 100 && b.live.ratio === r0 && !b.live.isEst, [b.c[1], b.live.ratio]);
  // a projected row's real print is not called an estimate
  const q = { last: 100, chg: 0, spark: [99, 100], est: true, note: 'Live estimate via NVDA' };
  check('a real print on a projected row is a price of the session like any other', printRow(q, { coin: 'yh:NVDA', regular: true, base: 99, asof: 0, fresh: true, day: D, row: NVDA }, undefined, 101, (T0 + 5) * 1000, REGULAR, (T0 + 20) * 1000) && q.est === false && q.note === '');
}
done('stream');
