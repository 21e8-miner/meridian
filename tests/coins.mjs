// node tests/coins.mjs — coins brought up to now from their exchange (web/js/coins.js) and streamed
// from it (web/js/stream.js): which pair, how rows join a series, what happens when a source fails.
import { feedOf, feedName, mergeRows, freshen, recent, note, noted, forget } from '../web/js/coins.js';
import { COIN_FEEDS } from '../web/js/coinfeeds.js';
import { follows, applyTick, Streams, CoinbaseLine, KrakenLine } from '../web/js/stream.js';
import { watchFor, liveCross } from '../web/js/alerts.js';
import { aggregate, getBatch } from '../web/js/data.js';
import { usesVolume, newRuleset, cmp, ind, num } from '../web/js/conditions.js';
import { calcIndicator, IND } from '../web/js/ta.js';
import { check, done } from './fixture.mjs';

const T0 = 1798300800; // 2026-12-26 16:00 UTC, the start of an hour
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
const series = (tf, sec, closes, asof, start = T0) => ({ symbol: 'ZEC-USD', tf, t: closes.map((_, i) => start + i * sec), o: closes.slice(), h: closes.map((c) => c + 1), l: closes.map((c) => c - 1), c: closes.slice(), v: closes.map(() => 7), a: closes.slice(), meta: { tz: 'UTC', type: 'CRYPTOCURRENCY', asof } });

check('ZEC follows Coinbase; a numbered symbol its real pair; a stock, a future, junk and object keys nothing', feedOf('zec-usd') === 'cb:ZEC-USD' && feedOf('SPY') === null && feedOf('NQ=F') === null && feedOf('') === null && feedOf('constructor') === null
  && feedName('cb:ZEC-USD') === 'Coinbase' && feedName('kr:X/USD') === 'Kraken');
check('every feed in the list is well formed', Object.keys(COIN_FEEDS).length > 100 && Object.keys(COIN_FEEDS).every((s) => /^(cb:[A-Z0-9]+-USD|kr:[A-Z0-9]+\/USD)$/.test(feedOf(s))));

// ── rows onto a series ──
{
  const b = series('5m', 300, [100, 101, 102], T0 + 700); delete b.a;
  mergeRows(b, [[T0 + 540, 50, 60, 40, 55, T0 + 600], [T0 + 600, 102, 109, 101, 103, T0 + 660], [T0 + 660, 103, 104, 95, 96, T0 + 720], [T0 + 900, 96, 97, 90, 91, T0 + 960], [T0 + 960, 91, 99, 91, 98, T0 + 1020]], 300, T0 + 700);
  check('a finished bar is left alone; the last takes the range, and the close of what is newer', b.c[1] === 101 && b.h[1] === 102 && b.h[2] === 109 && b.l[2] === 95 && b.c[2] === 96 && b.v[2] === 7);
  check('missing bars are built from the rows, without volume', b.t.length === 4 && b.t[3] === T0 + 900 && same([b.o[3], b.h[3], b.l[3], b.c[3], b.v[3]], [96, 99, 90, 98, 0]));
  const e = series('1m', 60, [100, 101], T0 + 100); delete e.a;
  mergeRows(e, [[T0 + 60, 100, 100.5, 100, 100.2, T0 + 90]], 60, T0 + 100);
  check('a row older than the poll does not take its close back', e.c[1] === 101);
  const g = series('1m', 60, [100, 101, 102], T0 + 190); delete g.a; g.t[2] = T0 + 180; // the 120 s minute is missing
  mergeRows(g, [[T0 + 120, 101, 105, 101, 104, T0 + 180], [T0 + 180, 104, 104, 102, 102, T0 + 200]], 60, T0 + 190);
  check('a minute the poll left out in the middle is put in its place', same(g.t, [T0, T0 + 60, T0 + 120, T0 + 180]) && g.c[2] === 104 && g.v.length === 4 && g.c[3] === 102);
}

// ── the exchanges' candles, on a stand-in fetch ──
const realFetch = globalThis.fetch, realNow = Date.now;
let clock = T0 + 3600, asked = [], answer = null;
Date.now = () => clock * 1000;
globalThis.fetch = async (u) => { u = new URL(u); asked.push(u); if (!answer) throw new Error('offline'); return { ok: true, json: async () => answer(u) }; };
const cbRows = (u) => { // Coinbase: newest first, [time, low, high, open, close, volume]
  const g = Number(u.searchParams.get('granularity')), a = Date.parse(u.searchParams.get('start')) / 1000, z = Date.parse(u.searchParams.get('end')) / 1000, out = [];
  for (let t = Math.ceil(a / g) * g; t <= z; t += g) out.unshift([t, 99, 112, 100, 105 + (t % 3600) / 3600, 1]);
  return out;
};
try {
  answer = cbRows;
  const raw = series('1m', 60, [100, 101, 102], T0 + 150), keep = JSON.stringify(raw), f = await freshen(raw, 60);
  check('a snapshot an hour old is brought up to now, minute by minute', f.t.length === 61 && f.t.every((t, i) => !i || t - f.t[i - 1] === 60) && f.t.at(-1) === T0 + 3600 && f.meta.asof === clock && f.v.at(-1) === 0, [f.t.length, f.meta.asof - T0]);
  check('... on a copy: the exchange bars a backtest reads are as they were', JSON.stringify(raw) === keep && f.c.length === f.t.length && f.a === undefined);
  const n0 = asked.length; await freshen(series('5m', 300, [100, 101], T0 + 3000, T0 + 2700), 300);
  check('another chart of the coin reuses the read', asked.length === n0 && asked[0].pathname === '/products/ZEC-USD/candles');
  clock += 46; await freshen(raw, 60);
  check('... for 45 seconds', asked.length === n0 + 1);
  forget(); asked = []; const d = await freshen(series('1d', 86400, [90, 100], T0 - 5 * 86400, T0 - 16 * 3600 - 6 * 86400), 86400);
  check('days behind: coarser candles, and every missing day', asked.length === 1 && asked[0].searchParams.get('granularity') === '3600' && d.t.length === 7 && d.t.at(-1) === T0 - 16 * 3600, [asked.map(String), d.t.length]);
  forget(); asked = []; const far = await freshen(series('1m', 60, [100, 101], T0 - 86400, T0 - 86460), 60);
  check('a minute chart a day behind cannot be joined: left as it is, and it follows no trades', far.gap === true && far.t.length === 2 && follows(far) === null && asked.length === 0);
  // Kraken
  forget(); asked = []; answer = () => ({ error: [], result: { 'X/USD': [[T0 + 3480, '10', '12', '9', '11', '0', '5', 3], [T0 + 3540, '11', '11', '11', '11', '0', '0', 0], [T0 + 3600, '11', '13', '11', '12', '0', '1', 2]], last: 1 } });
  const k = await recent('kr:X/USD', T0 + 3400, 60, clock);
  check('Kraken: minutes without a trade are not bars, the newest is still forming', same(k.map((r) => r[0]), [T0 + 3480, T0 + 3600]) && k[1][5] === clock && same(k[0].slice(1, 5), [10, 12, 9, 11]) && asked[0].searchParams.get('interval') === '1');
  forget(); answer = () => ({ error: ['EGeneral:Too many requests'] }); let err = '';
  try { await recent('kr:X/USD', T0 + 3400, 60, clock); } catch (e) { err = e.message; }
  check('Kraken: an error in a 200 answer is an error', err.includes('Too many'));

  // the exchange does not answer
  answer = null; forget();
  const near = await freshen(series('1m', 60, [100, 101], clock - 20, Math.floor(clock / 60) * 60 - 60), 60);
  check('exchange down, poll recent: the polled bars, still following trades', near.t.length === 2 && !near.gap && follows(near).coin === 'cb:ZEC-USD');
  const old = await freshen(series('1m', 60, [100, 101], clock - 1200, Math.floor(clock / 60) * 60 - 1260), 60);
  check('exchange down, poll old: marked as not reaching the present', old.gap === true && follows(old) === null);
  // streamed minutes keep what a poll leaves out
  forget(); const M = Math.floor(clock / 60) * 60;
  for (const [px, at] of [[104, M - 50], [107, M - 40], [103, M - 5], [106, M + 1]]) note('cb:ZEC-USD', px, at * 1000);
  note('cb:ZEC-USD', 0, M * 1000);
  check('streamed trades make minutes', same(noted('cb:ZEC-USD').map((r) => r.slice(0, 5)), [[M - 60, 104, 107, 103, 103], [M, 106, 106, 106, 106]]));
  const p = await freshen(series('1m', 60, [100, 101], M - 60, M - 180), 60);
  check('... which fill the minutes a poll does not have yet', same(p.t, [M - 180, M - 120, M - 60, M]) && p.h[2] === 107 && p.c[3] === 106 && p.meta.asof === M + 1);
  note('cb:ZEC-USD', 105, (M + 5) * 1000, true);
  check('a new subscription starts its minutes afresh: what came before may end in a hole', noted('cb:ZEC-USD').length === 1);
  answer = null; const holed = await freshen(series('1m', 60, [100, 101], M - 1800, M - 1920), 60);
  check('... so an old series is not joined across it', holed.gap === true && follows(aggregate({ ...holed, tf: '1h' }, '4h')) === null && follows(aggregate({ ...holed, tf: '1d' }, '1w')) === null);
  answer = (u) => cbRows(u).map((r) => [r[0], r[1] * 50, r[2] * 50, r[3] * 50, r[4] * 50, r[5]]); forget();
  const other = await freshen(series('1m', 60, [100, 101], clock - 300, M - 360), 60);
  check('prices of another order: not the same coin, not joined', other.gap === true && other.t.length === 2);
  const spy = { ...series('1d', 86400, [1, 2], T0), symbol: 'SPY' };
  check('anything but a coin passes through untouched', await freshen(spy, 86400) === spy);
} finally { globalThis.fetch = realFetch; Date.now = realNow; forget(); }

// ── the watchlist after midnight, on day bars read before it ──
{
  const D0 = Date.UTC(2026, 11, 27) / 1000; let sec = D0 + 600, up = true;
  Date.now = () => sec * 1000; asked = [];
  const day = series('1d', 86400, [790, 800], D0 - 2400, D0 - 2 * 86400);
  globalThis.fetch = async (u) => {
    if (String(u).startsWith('api/health')) return { ok: true, json: async () => ({ ok: true }) };
    if (String(u).startsWith('/api/batch')) return { ok: true, json: async () => ({ bars: { 'ZEC-USD': JSON.parse(JSON.stringify(day)), SPY: { ...JSON.parse(JSON.stringify(day)), symbol: 'SPY' } }, errors: {} }) };
    asked.push(String(u)); if (!up) throw new Error('offline');
    const q = new URL(u).searchParams, g = Number(q.get('granularity')), out = [];
    for (let t = Math.ceil(Date.parse(q.get('start')) / 1000 / g) * g; t <= sec; t += g) out.unshift([t, 799, 822, 800, t < D0 ? 820 : 821, 1]);
    return { ok: true, json: async () => out };
  };
  try {
    forget(); const { bars } = await getBatch(['ZEC-USD', 'SPY'], '1d', { limit: 30, maxAge: 0, live: true }), z = bars.get('ZEC-USD');
    check('a coin\'s row after 00:00 UTC is measured from the day\'s real close, not the last build\'s price', z.t.length === 3 && z.c[1] === 820 && z.c[2] === 821 && bars.get('SPY').t.length === 2 && asked.length === 1, [z.c, asked.length]);
    forget(); up = false; const y = (await getBatch(['ZEC-USD'], '1d', { limit: 30, maxAge: 0, live: true })).bars.get('ZEC-USD');
    check('... and still follows trades if the exchange\'s candles cannot be read', y.c.length === 2 && follows(y) !== null);
    asked = []; sec = D0 - 60; forget(); await getBatch(['ZEC-USD'], '1d', { limit: 30, maxAge: 0, live: true });
    check('... with nothing asked while the bars are today\'s', asked.length === 0);
  } finally { globalThis.fetch = realFetch; Date.now = realNow; forget(); }
}
// ── which rules read volume ──
{
  const b = { ...series('1h', 3600, Array.from({ length: 120 }, (_, i) => 100 + Math.sin(i)), T0) }, m = new Map([['1h', b]]), uses = (id) => usesVolume(newRuleset([cmp(ind(id), 'gt', num(1))]), b, m);
  check('rules that read volume are told from those that do not', ['volume', 'rvol', 'obv', 'mfi', 'vwma'].every((id) => IND.has(id) && uses(id)) && ['rsi', 'sma', 'atr'].every((id) => IND.has(id) && !uses(id)));
}

// ── a rule alert on a coin ──
{
  const A = await import('../web/js/alerts.js'), real = { ...A.io }, reads = [], said = [];
  const polled = series('5m', 300, Array.from({ length: 60 }, () => 100), T0), live = { ...polled, v: [...polled.v.slice(0, -1), 0] };
  A.io.getBars = async (s, tf, o) => { reads.push(o.live); return o.live === false ? polled : live; }; A.io.notify = (m) => said.push(m);
  try {
    A.addRuleAlert('ZEC-USD', '5m', newRuleset([cmp(ind('volume'), 'lt', num(5))]), false); await new Promise((r) => setTimeout(r, 20));
    check('a volume rule reads the polled bars, not the added ones without volume', said.length === 0 && reads.at(-1) === false, said);
    reads.length = 0; A.addRuleAlert('ZEC-USD', '5m', newRuleset([cmp(ind('sma', { len: 5 }), 'lt', num(5))]), false); await new Promise((r) => setTimeout(r, 20));
    check('... any other rule reads the live ones', reads.includes(undefined));
  } finally { Object.assign(A.io, real); }
}

// ── a trade onto a chart ──
{
  const m = series('5m', 300, [100, 101], T0 + 400); const at = (T0 + 500) * 1000;
  check('a trade moves the bar it falls in', applyTick(m, 110, at, T0 + 500, { t: at }) && m.c[1] === 110 && m.h[1] === 110 && m.t.length === 2 && m.tick === T0 + 500);
  check('... opens the next one', applyTick(m, 90, at + 200000, 0, { t: at + 200000 }) && m.t.length === 3 && m.t[2] === T0 + 600 && m.v[2] === 0);
  check('... and is ignored if the poll is newer, or the price is another coin\'s', !applyTick(m, 91, (T0 + 300) * 1000, 0, { t: at }) && !applyTick(m, 9000, at + 210000, 0, { t: at + 210000 }));
  const week = { ...series('1w', 604800, [100, 101], T0), t: [Date.UTC(2026, 11, 14) / 1000, Date.UTC(2026, 11, 21) / 1000] };
  check('a weekly bar moves until its Sunday ends; the next week is left to the poll', applyTick(week, 120, (T0 + 60) * 1000, 0, { t: Date.UTC(2026, 11, 27, 23) }) && week.c[1] === 120 && !applyTick(week, 130, (T0 + 1e6) * 1000, 0, { t: Date.UTC(2026, 11, 28) }) && week.t.length === 2);
  const day = series('1d', 86400, [100, 101], T0, Date.UTC(2026, 11, 25) / 1000), w = watchFor(day, (T0 + 5) * 1000);
  check('a coin\'s alert is judged on every trade', w.coin === 'cb:ZEC-USD' && liveCross({ active: true, side: 'below', level: 105 }, w, 'cb:ZEC-USD', 106, (T0 + 6) * 1000) === 'above');
}

// ── the sockets ──
{
  const made = [], got = [];
  class WS { constructor(url) { this.url = url; this.readyState = 0; this.sent = []; made.push(this); } send(m) { this.sent.push(JSON.parse(m)); } close() { this.readyState = 3; } }
  const s = new Streams((coin, px, at, c) => got.push([coin, px, at, c.t]), { WebSocketImpl: WS }), up = (x) => { x.readyState = 1; x.onopen(); };
  s.want(new Set(['cb:ZEC-USD', 'cb:ETH-USD', 'kr:X/USD', 'xyz:GOLD']));
  check('each exchange has its own line', same(made.map((x) => x.url).sort(), ['wss://api.hyperliquid.xyz/ws', 'wss://ws-feed.exchange.coinbase.com', 'wss://ws.kraken.com/v2']));
  made.forEach(up); for (const l of Object.values(s.lines)) clearInterval(l.ping);
  const by = (x) => made.find((m) => m.url.includes(x)), cb = by('coinbase'), kr = by('kraken'), say = (x, m) => x.onmessage({ data: JSON.stringify(m) });
  check('Coinbase: one pair a message, plus a heartbeat', same(cb.sent, [{ type: 'subscribe', product_ids: ['BTC-USD'], channels: ['heartbeat'] }, { type: 'subscribe', product_ids: ['ZEC-USD'], channels: ['ticker'] }, { type: 'subscribe', product_ids: ['ETH-USD'], channels: ['ticker'] }]));
  check('Kraken: trades with their last one so far', same(kr.sent, [{ method: 'subscribe', params: { channel: 'trade', symbol: ['X/USD'], snapshot: true } }]));
  const now = Date.now(), iso = (t) => new Date(t).toISOString();
  say(cb, { type: 'ticker', product_id: 'ZEC-USD', price: '800.5', time: iso(now - 50000) });
  check('the first message is the last trade so far, dated when it happened', same(got[0], ['cb:ZEC-USD', 800.5, now - 50000, now - 50000]));
  say(cb, { type: 'ticker', product_id: 'ZEC-USD', price: '801', time: iso(now - 30) });
  say(cb, { type: 'ticker', product_id: 'ZEC-USD', price: '799', time: iso(now - 9000) });
  say(cb, { type: 'ticker', product_id: 'SOL-USD', price: '1', time: iso(now) }); say(cb, { type: 'heartbeat', product_id: 'BTC-USD' }); say(cb, { type: 'error', message: 'x' });
  check('later trades count from now; older ones, other pairs and heartbeats do not', got.length === 2 && got[1][1] === 801 && got[1][2] >= now && got[1][3] === now - 30 && s.latest('cb:ZEC-USD').px === 801);
  say(kr, { channel: 'trade', type: 'snapshot', data: [{ symbol: 'X/USD', price: 9, timestamp: iso(now - 8000) }, { symbol: 'X/USD', price: 10, timestamp: iso(now - 7000) }] });
  say(kr, { channel: 'trade', type: 'update', data: [{ symbol: 'X/USD', price: 11, timestamp: iso(now - 20) }, { symbol: 'X/USD', price: 12, timestamp: iso(now - 20) }] });
  check('Kraken: the newest of the snapshot, then every trade', same(got.slice(2).map((g) => g[1]), [10, 11, 12]) && got[2][2] === now - 7000);
  check('connected is asked per market', s.connected('cb:ZEC-USD') && ((kr.readyState = 3), !s.connected('kr:X/USD')) && s.connected('xyz:GOLD'));
  s.want(new Set(['cb:ETH-USD']));
  check('what is no longer wanted is dropped from its own line', same(cb.sent.at(-1), { type: 'unsubscribe', product_ids: ['ZEC-USD'], channels: ['ticker'] }) && !s.latest('cb:ZEC-USD') && made.length === 3);
  check('lines can stand alone', new CoinbaseLine(() => {}).pingMsg === null && new KrakenLine(() => {}).pingMsg.method === 'ping');
  forget();
}
// ── an alert set on bars far behind the market takes its side from the first fresh quote ──
{
  const A = await import('../web/js/alerts.js'), real = { ...A.io }, said = [], nowS = Math.floor(Date.now() / 1000);
  const bars = (age) => ({ symbol: 'KO', tf: '1d', t: [nowS - 86400, nowS - 3600], o: [100, 100], h: [100, 100], l: [100, 100], c: [100, 100], v: [1, 1], meta: { type: 'EQUITY', open: true, asof: nowS - age } });
  A.peek().list.splice(0); // (alerts of the tests above)
  let age = 2400; A.io.getBars = async () => bars(age); A.io.notify = (m) => said.push(m);
  const settle = () => new Promise((r) => setTimeout(r, 20));
  try {
    A.addPriceAlert('KO', 103); await settle();
    const a = A.peek().list[0];
    check('bars 40 minutes behind do not decide the side', a.side === null && A.peek().watch.get(a.id).coin === 'yh:KO');
    A.onTick('yh:KO', 105, Date.now(), { hours: 1 });
    check('... the first fresh quote does, without firing', a.side === 'above' && a.active && said.length === 0, said);
    A.onTick('yh:KO', 102, Date.now() + 1000, { hours: 1 });
    check('... and a later cross fires', !a.active && said.length === 1 && /crossed below/.test(said[0]), said);
    age = 5; A.addPriceAlert('KO', 103); await settle();
    check('fresh bars decide it at once, as before', A.peek().list[0].side === 'below');
    A.peek().list.splice(0, 2);
  } finally { Object.assign(A.io, real); }
}
done('coins');
