// node tests/stream.mjs — live trades pushed from Hyperliquid (web/js/stream.js): which series
// follow which market, how a trade moves a series, and the socket's subscriptions and reconnects.
import { follows, applyTick, hlCoin, Stream } from '../web/js/stream.js';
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
  const subs = (ws, m) => ws.sent.filter((x) => x.method === m).map((x) => x.subscription.coin).sort();
  check('each wanted market is subscribed once, as 1-minute candles', JSON.stringify(subs(made[0], 'subscribe')) === '["xyz:GOLD","xyz:XYZ100"]' && made[0].sent.every((x) => x.subscription.type === 'candle' && x.subscription.interval === '1m'));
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
    JSON.stringify(subs(live, 'unsubscribe')) === '["xyz:SP500","xyz:XYZ100"]' && s.connected && made.length === n0 && !s.latest('xyz:XYZ100'));
  s.want(new Set(['xyz:GOLD']));
  check('... and wanting something again subscribes on the same line', subs(live, 'subscribe').filter((c) => c === 'xyz:GOLD').length === 1 && made.length === n0);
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
done('stream');
