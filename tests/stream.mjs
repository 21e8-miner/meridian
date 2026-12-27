// node tests/stream.mjs — live trades pushed from Hyperliquid (web/js/stream.js): which series
// follow which market, how a trade moves a series, and the socket's subscriptions and reconnects.
import { follows, applyTick, hlCoin, Stream, YahooLine, Streams, readQuote, prints, applyPrint, printRow, heldTo, REGULAR } from '../web/js/stream.js';
import { check, done } from './fixture.mjs';

const near = (a, b, tol = 1e-9) => Math.abs(a - b) <= tol * Math.max(1, Math.abs(b));
// A 5-minute series whose last two bars are estimates; times are wall clock.
const T0 = 1_800_000_000 - (1_800_000_000 % 300);
const series = (extra = {}) => ({
  symbol: 'NQ=F', tf: '5m', t: [T0 - 600, T0 - 300, T0], o: [100, 101, 102], h: [101, 102, 103], l: [99, 100, 101.5], c: [101, 102, 102.5], v: [9, 9, 0],
  meta: { tz: 'America/New_York', open: true }, live: { kind: 'fill', src: 'xyz:XYZ100', ratio: 0.5, isEst: true, asof: 1000, price: 102.5, est: [[T0 - 300, T0]], from: T0 - 300 }, ...extra,
});

check('hlCoin: only XYZ: names, upper-cased the way Hyperliquid lists them', hlCoin('XYZ:nvda') === 'xyz:NVDA' && hlCoin('xyz100') === null && hlCoin('XYZ:') === null && hlCoin('NVDA') === null);
check('follows: a live estimate follows its proxy at its ratio', JSON.stringify(follows(series())) === JSON.stringify({ coin: 'xyz:XYZ100', ratio: 0.5, kind: 'fill' }));
check('follows: a Hyperliquid market follows itself', JSON.stringify(follows({ ...series({ symbol: 'XYZ:NVDA', live: undefined }), meta: { exchange: 'Hyperliquid' } })) === JSON.stringify({ coin: 'xyz:NVDA', ratio: 1, kind: 'native' }));
check('follows: nothing for real prints, a missing ratio or no live at all',
  follows(series({ live: { kind: 'ext', src: null, isEst: false, asof: 1 } })) === null && follows(series({ live: { kind: 'fill', src: 'xyz:X', isEst: true, asof: 1 } })) === null &&
  follows(series({ live: undefined })) === null && follows(null) === null);

{
  const b = series(), ok = applyTick(b, 210, 2_000_000, T0 + 120);
  check('a trade moves the newest estimate: close = trade x ratio, high stretched, earlier bars untouched',
    ok && b.c[2] === 105 && b.h[2] === 105 && b.l[2] === 101.5 && b.c[1] === 102 && b.live.price === 105 && b.live.tick === 2000 && b.live.asof === 1000);
  applyTick(b, 200, 2_001_000, T0 + 130);
  check('a lower trade stretches the low', b.c[2] === 100 && b.l[2] === 100 && b.h[2] === 105);
}
{
  const b = series(), before = JSON.stringify(b);
  check('a trade no newer than the poll is ignored', applyTick(b, 210, 1_000_000, T0 + 120) === false && JSON.stringify(b) === before);
}
{
  const b = series(), ok = applyTick(b, 210, 2_000_000, T0 + 300);
  check('once the clock leaves the newest bar only the live price moves (the next poll adds the bar)', ok && b.c[2] === 102.5 && b.live.price === 105);
}
{
  const live = series().live, a = series({ live }), w = { ...series({ live }), tf: '1h', t: [T0 - 3600, T0], o: [1, 2], h: [3, 4], l: [0.5, 1], c: [2, 3], v: [0, 0] };
  applyTick(a, 210, 2_000_000, T0 + 60); const second = applyTick(w, 210, 2_000_000, T0 + 60);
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
  const fut = series(), w = watchFor(fut, 1_900_000);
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
  serve = async () => liveBars(100, now() - 5);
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
}
// ── Yahoo's pushed quotes ──
{
  // two messages as the feed sent them on 2026-12-26
  const ZEC = 'CgdaRUMtVVNEFfboSEQY4IKMzNZoIgNVU0QqA0NDQzApOAFFEANov0iA4uPtAlUOY0xEXa3lRURlADPrwH0Xv0pEsAGA4uPtAtgBBOABgOLj7QLoAYDi4+0C8gEDWkVDgQIAAABA5j1wQYkCAADgv4h8CUL1AgAz68D9AhADaL8=';
  const z = readQuote(ZEC);
  check('a quote of the feed is read: symbol, price, time and session', z && z.id === 'ZEC-USD' && near(z.price, 803.64, 1e-4) && Math.abs(z.time - 1798328913529) < 60000 && z.hours === REGULAR, JSON.stringify(z));
  check('... and anything else is not one', readQuote('') === null && readQuote('!!') === null && readQuote(ZEC.slice(0, 20)) === null && readQuote(btoa('\x0a\x03ABC')) === null);
  // build one: id, price (float), time (sint64 ms), session
  const enc = (id, price, time, hours) => {
    const out = [0x0a, id.length, ...[...id].map((c) => c.charCodeAt(0)), 0x15, ...new Uint8Array(new Float32Array([price]).buffer), 0x18];
    let zz = time * 2; while (zz >= 128) { out.push((zz % 128) + 128); zz = Math.floor(zz / 128); } out.push(zz);
    if (hours) out.push(0x38, hours);
    return btoa(String.fromCharCode(...out));
  };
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
  y.want(new Set(['yh:BTC-USD'])); y.want(new Set());
  check('... and bitcoin is never unsubscribed, wanted or not', !made[0].sent.some((m) => m.unsubscribe && m.unsubscribe.includes('BTC-USD')) && made[0].sent.some((m) => m.unsubscribe && m.unsubscribe.includes('NVDA')));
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
  check('... nor a pre-market or after-hours print on a series of the session', !applyPrint(stock(), 101, (M + 15) * 1000, now, 0) && !applyPrint(stock(), 101, (M + 15) * 1000, now, 2));
  check('... nor a price in another unit', !applyPrint(stock(), 10100, (M + 15) * 1000, now, REGULAR) && !applyPrint(stock(), 1.01, (M + 15) * 1000, now, REGULAR));
  b = stock();
  check('the very next bar is opened by its first print', applyPrint(b, 100.9, (M + 62) * 1000, M + 62, REGULAR) && b.t.length === 3 && b.t[2] === M + 60 && b.o[2] === 100.9 && b.v[2] === 0 && b.c[1] === 100.6);
  check('... but never one further on (a hole)', !applyPrint(stock(), 100.9, (M + 130) * 1000, M + 130, REGULAR));
  const hour = stock({ tf: '1h', t: [M - 3600 + 1800, M + 1800] }); // 09:30-style bars, off the hour
  check('... on the series\' own grid, whatever it is', applyPrint(hour, 100.9, (M + 1800 + 3605) * 1000, M + 1800 + 3605, REGULAR) && hour.t[2] === M + 1800 + 3600);
  const D = Math.floor(T0 / 86400) * 86400, day = () => stock({ tf: '1d', t: [D - 86400, D] });
  b = day();
  check('a daily bar moves on its own day', applyPrint(b, 102, (M + 15) * 1000, D + 40000, REGULAR) && b.c[1] === 102 && b.t.length === 2);
  check('... and yesterday\'s bar is never taken for today\'s', !applyPrint(day(), 102, (M + 15) * 1000, D + 86400 + 34200, REGULAR));

  // outside the session: the extended-hours value, real or estimated
  const ext = () => stock({ tf: '5m', t: [T0 - 300, T0], live: { kind: 'ext', src: 'xyz:NVDA', ratio: 0.5, isEst: true, asof: T0 + 10, price: 100.6, base: 100, anchorAge: 4000 } });
  b = ext();
  check('an after-hours print replaces the estimate, and the estimate would carry on from it',
    applyPrint(b, 101.2, (T0 + 15) * 1000, T0 + 20, 2, (T0 + 16) * 1000) && b.live.price === 101.2 && b.live.isEst === false && near(b.live.ratio, 0.5 * 101.2 / 100.6, 1e-5) && b.live.anchorAge === 1 && b.c[1] === 101.2 && follows(b) === null);
  check('... a session print on it waits for the poll, as does one the poll already holds', !applyPrint(ext(), 101.2, (T0 + 15) * 1000, T0 + 20, REGULAR) && !applyPrint(ext(), 101.2, (T0 + 10) * 1000, T0 + 20, 2));
  b = ext(); b.tf = '1d';
  check('... and daily bars stay the regular session\'s', applyPrint(b, 101.2, (T0 + 15) * 1000, T0 + 20, 0) && b.live.price === 101.2 && b.c[1] === 100.6);

  // the shared page's in-session projection
  const fill = () => stock({ tf: '5m', t: [T0 - 300, T0], live: { kind: 'fill', src: 'xyz:NVDA', ratio: 0.5, isEst: true, asof: T0 + 30, price: 100.6 } });
  b = fill();
  check('a fresh print outranks a projection built after it, and re-anchors it',
    applyPrint(b, 101, (T0 + 15) * 1000, T0 + 20, REGULAR, (T0 + 31) * 1000) && b.c[1] === 101 && near(b.live.ratio, 0.5 * 101 / 100.6, 1e-5) && follows(b).ratio === b.live.ratio && applyTick(b, 202, (T0 + 40) * 1000, T0 + 41) && near(b.c[1], 202 * b.live.ratio, 1e-4));
  check('... a stale one does not', !applyPrint(fill(), 101, (T0 + 15) * 1000, T0 + 20, REGULAR, (T0 + 200) * 1000));
}

// ── a coin on neither exchange follows Yahoo's quotes ──
{
  const coin = (tf, t) => ({ symbol: 'LEO-USD', tf, t, o: t.map(() => 0.0245), h: t.map(() => 0.0246), l: t.map(() => 0.0244), c: t.map(() => 0.0245), v: t.map(() => 0), meta: { type: 'CRYPTOCURRENCY', tz: 'UTC', open: true, asof: T0 } });
  let b = coin('1m', [T0 - 60, T0]);
  check('it follows Yahoo', JSON.stringify(follows(b)) === JSON.stringify({ coin: 'yh:LEO-USD', ratio: 1, kind: 'spot' }) && follows({ ...b, gap: true }) === null);
  check('... a quote moves its bar and opens the next', applyTick(b, 0.0247, (T0 + 30) * 1000, T0 + 31, { t: (T0 + 30) * 1000, hours: 1 }) && b.c[1] === 0.0247 && applyTick(b, 0.0248, (T0 + 65) * 1000, T0 + 66, { t: (T0 + 65) * 1000, hours: 1 }) && b.t.length === 3);
  b = coin('1m', [T0 - 60, T0]);
  check('... but never across a hole (the shared page\'s bars are from its last build)', !applyTick(b, 0.0247, (T0 + 1900) * 1000, T0 + 1901, { t: (T0 + 1900) * 1000, hours: 1 }) && b.t.length === 2);
  const D = Math.floor(T0 / 86400) * 86400; b = coin('1d', [D - 86400, D]);
  check('... while its daily bar moves all the same', applyTick(b, 0.0247, (T0 + 1900) * 1000, T0 + 1901, { t: (T0 + 1900) * 1000, hours: 1 }) && b.c[1] === 0.0247);
}

// ── a real print onto a watchlist row (printRow) ──
{
  const D = Math.floor(T0 / 86400) * 86400, lines = { latest: () => ({ px: 250 }) };
  const row = () => ({ last: 100, chg: 0, spark: [99, 100], est: false, note: '' });
  let q = row();
  check('a session print moves a session row, against the previous close',
    printRow(q, { regular: true, base: 99, asof: T0, day: D }, undefined, lines, 101, (T0 + 5) * 1000, REGULAR, D + 40000) && q.last === 101 && near(q.chg, (101 / 99 - 1) * 100) && q.spark[1] === 101);
  check('... not once the newest daily bar is yesterday\'s, nor a print the poll holds, nor one out of session',
    !printRow(row(), { regular: true, base: 99, asof: T0, day: D }, undefined, lines, 101, (T0 + 5) * 1000, REGULAR, D + 86400 + 100) &&
    !printRow(row(), { regular: true, base: 99, asof: T0 + 5, day: D }, undefined, lines, 101, (T0 + 5) * 1000, REGULAR, D + 40000) &&
    !printRow(row(), { regular: true, base: 99, asof: T0, day: D }, undefined, lines, 101, (T0 + 5) * 1000, 2, D + 40000));
  q = { ...row(), est: true, note: 'Estimate via NVDA perp' }; const f = { coin: 'xyz:NVDA', ratio: 0.39, asof: T0 };
  check('an after-hours print replaces a row\'s estimate, which carries on from the print',
    printRow(q, { regular: false, base: 100, asof: T0, day: D }, f, lines, 101, (T0 + 5) * 1000, 2, D + 70000) && q.est === false && q.note.startsWith('Latest extended-hours print') && near(f.ratio, 101 / 250) && f.asof === T0 + 5);
  check('a projected row takes only a fresh print', !printRow(row(), { regular: true, base: 99, asof: 0, fresh: true, day: D }, undefined, lines, 101, (T0 + 5) * 1000, REGULAR, D + 40000, (T0 + 200) * 1000) &&
    printRow(row(), { regular: true, base: 99, asof: 0, fresh: true, day: D }, undefined, lines, 101, (T0 + 5) * 1000, REGULAR, D + 40000, (T0 + 20) * 1000));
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
  const ext = (read) => stock({ tf: '5m', t: [T0 - 300, T0], live: { kind: 'ext', src: 'xyz:NVDA', ratio: 0.5, isEst: true, asof: T0 + 6, read, price: 100.7, base: 100, anchorAge: 4000 } });
  check('a print newer than the read behind a poll is applied again after it', heldTo(ext(T0 - 2).live) === T0 - 2 && applyPrint(ext(T0 - 2), 102, (T0 + 4) * 1000, T0 + 7, 0, (T0 + 7) * 1000, T0 + 4));
  check('... one the read holds is not, nor one older than a minute (the shared page\'s minutes were read long ago)', !applyPrint(ext(T0 - 2), 102, (T0 - 3) * 1000, T0 + 7, 0, (T0 + 7) * 1000, T0 - 3) && heldTo(ext(T0 - 5000).live) === T0 - 54 && heldTo(ext(undefined).live) === T0 + 6);
  // a print applied again after a rebuild of the shared page's projection keeps what the proxy did since
  const fill = (price, asof) => stock({ tf: '5m', t: [T0 - 300, T0], c: [100.5, price], h: [100.6, 200], l: [99.9, 50], live: { kind: 'fill', src: 'xyz:NVDA', ratio: 0.5, isEst: true, asof, price } });
  const memo = {}; b = fill(99.5, T0 + 1); // perp at 199
  applyPrint(b, 100, (T0 + 5) * 1000, T0 + 6, REGULAR, (T0 + 6) * 1000, T0 + 5, memo);
  const r0 = b.live.ratio; b = fill(103, T0 + 100); // rebuilt: perp at 206
  check('a print replayed onto a newer projection re-anchors it without cancelling the proxy\'s move',
    near(memo.ratio, 100 / 199, 1e-5) && applyPrint(b, 100, (T0 + 5) * 1000, T0 + 101, REGULAR, (T0 + 101) * 1000, T0 + 5, memo) && near(b.c[1], 206 * r0, 1e-4) && b.live.ratio === r0, [b.c[1], b.live.ratio, r0]);
  // a projected row's real print is not called an estimate
  const q = { last: 100, chg: 0, spark: [99, 100], est: true, note: 'Live estimate via NVDA' };
  check('a real print on a projected row is labelled a print', printRow(q, { coin: 'yh:NVDA', regular: true, base: 99, asof: 0, fresh: true, day: D }, undefined, { latest: () => undefined }, 101, (T0 + 5) * 1000, REGULAR, D + 40000, (T0 + 20) * 1000) && q.est === false && q.note === 'Latest print');
}
done('stream');
