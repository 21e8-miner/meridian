// Live trades pushed over WebSockets, so a chart moves with every trade instead of waiting for the
// next poll. Coins follow their own exchange (Coinbase or Kraken, see coins.js): the trade price
// itself. Three kinds of chart follow a Hyperliquid market:
//   • a Hyperliquid market charted directly (XYZ:NVDA, XYZ100): the trade price itself;
//   • a delayed future with a live estimate (NQ=F, ES=F, ...): trade x the ratio the estimate uses;
//   • a stock outside regular hours whose newest value is an estimate: the same.
// Everything else Yahoo lists follows Yahoo's own pushed quotes ('yh:' feeds): a stock, index or
// currency moves with each real print (applyPrint), and a coin on neither exchange with each quote.
// The ratio comes from the server (or static.js on the shared page) and is re-anchored on every
// poll, so a tick only ever moves the newest value along the proxy, exactly as the next poll would.
// A tick changes the newest bar only while the clock is still inside it; a new bar arrives with the
// next poll, which stays the source of truth. Pure helpers first (tests import them), then the socket.

import { TF } from './data.js';
import { feedOf, note } from './coins.js';
import { weekKey, monthKey } from './ta.js';

const WS_URL = 'wss://api.hyperliquid.xyz/ws';

// 'XYZ:NVDA' -> 'xyz:NVDA' (as server.py hl_coin), else null.
export function hlCoin(symbol) {
  const s = String(symbol || '').trim();
  return s.slice(0, 4).toLowerCase() === 'xyz:' && s.length > 4 ? 'xyz:' + s.slice(4).toUpperCase() : null;
}

// What live market moves this series, and how: { coin, ratio, kind } or null.
export function follows(b) {
  if (!b || !b.t || !b.t.length) return null;
  const own = hlCoin(b.symbol);
  // (weekly and monthly bars are left to the poll, so they follow nothing: no subscription, no "streaming")
  if (own && b.meta && b.meta.exchange === 'Hyperliquid') return TF[b.tf] && TF[b.tf].sec < 604800 ? { coin: own, ratio: 1, kind: 'native' } : null;
  const spot = b.gap ? null : feedOf(b.symbol); // a series that does not reach the present must not be joined to it
  if (spot) return { coin: spot, ratio: 1, kind: 'spot' };
  if (!b.gap && b.meta && b.meta.type === 'CRYPTOCURRENCY') return { coin: yahooFeed(b.symbol), ratio: 1, kind: 'spot' }; // on neither exchange: Yahoo's own quotes, pushed
  const lv = b.live;
  if (lv && lv.isEst && lv.src && lv.ratio > 0) return { coin: lv.src, ratio: lv.ratio, kind: lv.kind };
  return null;
}

// Apply one trade (price `px` at `atMs`, Unix ms) to series `b` in place. `nowWall` is the clock in
// the series' own time zone (bar times are wall-clock). Returns true if anything changed. A tick no
// newer than the poll that built the series is ignored.
// `candle` is the pushed 1-minute candle ({ t: start ms, o, h, l, c, v }) when there is one: a
// Hyperliquid chart opens its next bar from it instead of waiting for the poll (its bars are
// plain UTC on Hyperliquid's own grid; weekly and monthly bars are left to the poll).
export function applyTick(b, px, atMs, nowWall, candle = null) {
  const f = follows(b);
  if (!f || !(px > 0)) return false;
  const lv = b.live;
  if (lv && atMs / 1000 <= lv.asof) return false; // the poll already holds something as new
  if (!lv && b.meta && b.meta.asof && atMs / 1000 <= b.meta.asof) return false;
  const v = roundPx(px * f.ratio), n = b.t.length;
  if (f.kind === 'native') return nativeTick(b, v, nowWall, candle);
  if (f.kind === 'spot') {
    if (v > b.c[n - 1] * 5 || v < b.c[n - 1] / 5) return false; // a re-denominated or reused ticker, not a move
    // Yahoo's quotes have no candles behind them to fill a hole with: they extend a series only by its very next bar
    const step = TF[b.tf] ? TF[b.tf].sec : 0, when = candle && candle.t ? candle.t / 1000 : nowWall;
    if (f.coin.startsWith('yh:') && step && step < 604800 && Math.floor(when / step) * step > b.t[n - 1] + step) return false;
    if (!(b.tf === '1w' || b.tf === '1mo') ? !nativeTick(b, v, nowWall, candle) : !longTick(b, v, candle ? candle.t / 1000 : nowWall)) return false;
    b.tick = Math.max(b.tick || 0, atMs / 1000);
    return true;
  }
  let changed = false;
  // live is shared by every timeframe built from one series, so `asof` (when the poll built it)
  // stays as it was; the tick's own time goes in `tick`
  if (lv) { lv.price = v; lv.tick = Math.max(lv.tick || 0, Math.floor(atMs / 1000)); changed = true; }
  // Daily (and weekly, monthly) stock bars are the regular session: outside it only live.price
  // moves, drawn dotted. Otherwise the newest bar holds the newest estimate (follows() requires
  // one), so it moves while the clock is still inside it.
  const sec = TF[b.tf] ? TF[b.tf].sec : 0;
  if (!(f.kind === 'ext' && sec >= 86400) && sec && nowWall < b.t[n - 1] + sec) {
    b.c[n - 1] = v;
    if (v > b.h[n - 1]) b.h[n - 1] = v;
    if (v < b.l[n - 1]) b.l[n - 1] = v;
    changed = true;
  }
  return changed;
}

// ── real prints pushed by Yahoo: stocks, ETFs, indexes, currencies ──
// Yahoo marks each quote with the session it belongs to (its MarketHoursType).
export const REGULAR = 1;
const PRINT_TYPES = ['EQUITY', 'ETF', 'INDEX', 'CURRENCY'];
export const yahooFeed = (symbol) => 'yh:' + String(symbol).toUpperCase();
// The feed whose prints move this series, or null. (Futures are not here: Yahoo's are ten minutes late.)
export function prints(b) {
  return b && b.t && b.t.length && b.meta && PRINT_TYPES.includes(b.meta.type) && !hlCoin(b.symbol) ? yahooFeed(b.symbol) : null;
}
// Apply one real print (price `px` at `atMs`, session `hours`) to series `b` in place; true if
// anything changed. A print is the exchange's own price, so where the newest value is an estimate
// the print replaces it and the estimate carries on from there (its ratio is re-anchored).
//   • regular session: the newest bar moves while the clock is inside it, and the very next
//     intraday bar is opened (the poll brings its true open and volume);
//   • outside it, a stock's extended-hours value (live.kind 'ext') moves, as a print and no longer
//     an estimate, with the newest intraday bar.
// Anything else (a pre-market print on a series built for the session, or the reverse) is left to
// the next poll, which knows what the series should look like now.
export function applyPrint(b, px, atMs, nowWall, hours, nowMs = Date.now(), whenWall = nowWall, memo = null) {
  if (!prints(b) || !(px > 0) || !(atMs > 0)) return false;
  const lv = b.live, n = b.t.length, sec = TF[b.tf] ? TF[b.tf].sec : 0, v = roundPx(px), at = atMs / 1000;
  const ref = lv && lv.price > 0 ? lv.price : b.c[n - 1];
  if (!sec || !(v < ref * 1.5 && v > ref / 1.5)) return false; // another unit or another listing, not a move
  // a print belongs to the bar holding its own time (`whenWall`), not the one the clock is in when it is handled
  const set = (x) => { b.c[n - 1] = x; if (x > b.h[n - 1]) b.h[n - 1] = x; if (x < b.l[n - 1]) b.l[n - 1] = x; return true; };
  const move = (x = v, w = whenWall) => {
    if (sec >= 604800) return longTick(b, x, w);
    if (w < b.t[n - 1] || w >= b.t[n - 1] + sec) return false;
    return set(x);
  };
  const anchor = (v) => { if (lv.ratio > 0 && lv.price > 0) lv.ratio = Number((lv.ratio * v / lv.price).toFixed(6)); lv.price = v; lv.tick = Math.max(lv.tick || 0, Math.floor(at)); lv.print = Math.floor(at); };
  if (lv && lv.kind === 'ext') {
    if (hours === REGULAR || at <= heldTo(lv)) return false;
    anchor(v); lv.isEst = false; lv.anchorAge = Math.max(0, Math.round(nowMs / 1000 - at));
    if (sec < 86400) move();
    return true;
  }
  if (hours !== REGULAR) return false;
  if (lv) { // the session's newest bars are projected (shared page): a fresh print outranks the projection, whenever that was built
    if (nowMs / 1000 - at > 120) return false;
    // applied again after a rebuild, the print is older than the projection: the estimate carries on
    // from it at the ratio it set when it arrived, and so keeps what the proxy has done since
    const again = at <= lv.asof, r = again && memo && memo.ratio > 0 && lv.ratio > 0 && lv.price > 0 ? memo.ratio : 0;
    const x = r ? roundPx(lv.price / lv.ratio * r) : v;
    if (!move(x, nowWall)) return false; // the newest projected bar holds the newest estimate
    anchor(x);
    if (r) lv.ratio = r; else if (memo && lv.ratio > 0) memo.ratio = lv.ratio;
    return true;
  }
  if (b.meta.asof && at <= b.meta.asof) return false; // the poll already holds it
  const next = b.t[n - 1] + sec;
  if (sec < 86400 && whenWall >= next && whenWall < next + sec) {
    if (pastClose(b, next)) set(v); else push(b, next, v, v, v, v, 0); // the closing print belongs to the session's last bar
    b.tick = Math.max(b.tick || 0, at); return true;
  }
  if (!move()) return false;
  b.tick = Math.max(b.tick || 0, at);
  return true;
}

// The prints a poll certainly holds end when its extended-hours minutes were read (`read`), which is
// before it was built (`asof`); a print older than a minute is left to the estimate again.
export const heldTo = (lv) => Math.max(Math.min(lv.asof, lv.read == null ? lv.asof : lv.read), lv.asof - 60);
// Is wall time `t` at or after the close of the series' session, where that is known (New York's stocks and indexes)?
function pastClose(b, t) {
  const m = b.meta, close = m.early || (m.tz === 'America/New_York' && m.type !== 'CURRENCY' ? 960 : 0);
  return close > 0 && (((t % 86400) + 86400) % 86400) / 60 >= close;
}

// The same for a watchlist row: quote `q` ({ last, chg, spark, est, note }), its print rule `w`
// ({ regular, base, asof, fresh, day }) and, where an estimate runs beside it, that rule `f`
// ({ coin, ratio, asof }) with the line it listens to. A row built for the regular session takes
// the session's prints while its newest daily bar (`day`) is still today's; a row showing an
// extended-hours value takes the prints outside it.
export function printRow(q, w, f, lines, px, atMs, hours, nowWall, nowMs = Date.now()) {
  const at = atMs / 1000;
  if (!q || !w || !(px > 0) || at <= w.asof || (hours === REGULAR) !== w.regular || !(px < q.last * 1.5 && px > q.last / 1.5)) return false;
  if (w.regular && nowWall >= w.day + 86400) return false;
  if (w.fresh && nowMs / 1000 - at > 120) return false;
  const l = f && lines.latest(f.coin), me = lines.latest(w.coin), memo = me && me.at === atMs ? me : null;
  if (f) {
    // (a projected row built after the print: on from the print at the ratio it set, as applyPrint)
    if (w.fresh && memo && memo.ratio > 0 && at <= f.asof) { f.ratio = memo.ratio; if (l && l.px > 0) px = l.px * f.ratio; }
    else if (l && l.px > 0) { f.ratio = px / l.px; if (memo) memo.ratio = f.ratio; }
    f.asof = Math.max(f.asof, at);
  }
  q.last = px; q.chg = (px / w.base - 1) * 100; q.spark = [...q.spark.slice(0, -1), px];
  if (!w.regular) { q.est = false; q.note = 'Latest extended-hours print; change is against the last close'; }
  else if (q.est) { q.est = false; q.note = 'Latest print'; } // (the next trade of its market makes it an estimate again)
  return true;
}

// One quote of Yahoo's feed: base64 of a protobuf message (PricingData). Only what is used is read:
// 1 id (string), 2 price (float), 3 time (sint64, ms), 7 session (enum). Returns null if it is not one.
export function readQuote(b64) {
  let buf;
  try { const s = atob(b64); buf = new Uint8Array(s.length); for (let i = 0; i < s.length; i++) buf[i] = s.charCodeAt(i); } catch { return null; }
  const out = { id: '', price: 0, time: 0, hours: -1 };
  let i = 0;
  const varint = () => { let r = 0, m = 1; for (;;) { if (i >= buf.length) throw new Error('short'); const x = buf[i++]; r += (x & 127) * m; if (x < 128) return r; m *= 128; } };
  try {
    while (i < buf.length) {
      const key = varint(), field = Math.floor(key / 8), wire = key % 8;
      if (wire === 0) { const x = varint(); if (field === 3) out.time = x % 2 ? -(x + 1) / 2 : x / 2; else if (field === 7) out.hours = x; }
      else if (wire === 5) { if (i + 4 > buf.length) throw new Error('short'); if (field === 2) out.price = new DataView(buf.buffer, i, 4).getFloat32(0, true); i += 4; }
      else if (wire === 1) i += 8;
      else if (wire === 2) { const len = varint(); if (i + len > buf.length) throw new Error('short'); if (field === 1) out.id = String.fromCharCode(...buf.subarray(i, i + len)); i += len; }
      else return null;
    }
  } catch { return null; }
  if (out.hours < 0) out.hours = 0; // proto3 leaves a zero out: PRE_MARKET
  return out.id && out.price > 0 && out.time > 0 ? out : null;
}

function nativeTick(b, v, nowUtc, candle) {
  const n = b.t.length, last = b.t[n - 1], sec = TF[b.tf] ? TF[b.tf].sec : 0;
  if (b.tf === '1m' && candle && candle.t >= 0 && candle.o != null) { // a whole candle; a single trade ({ t } only) is placed below
    const ct = Math.floor(candle.t / 1000), bar = [+candle.o, +candle.h, +candle.l, +candle.c, +candle.v || 0].map((x, i) => (i < 4 ? roundPx(x) : x));
    if (ct < last || !bar.slice(0, 4).every((x) => x > 0)) return false;
    if (ct > last) push(b, ct, ...bar);
    else { b.o[n - 1] = bar[0]; b.h[n - 1] = Math.max(bar[1], bar[3]); b.l[n - 1] = Math.min(bar[2], bar[3]); b.c[n - 1] = bar[3]; b.v[n - 1] = bar[4]; }
    return true;
  }
  if (!sec || sec >= 604800) return false;
  // the bar a trade belongs to is the one holding its candle's minute, not the one the page's clock
  // is in when the push is handled (late by a moment, or re-applied after a poll, or a slow clock)
  const at = candle && candle.t >= 0 ? Math.floor(candle.t / 1000) : nowUtc, bucket = Math.floor(at / sec) * sec;
  if (bucket > last) { push(b, bucket, v, v, v, v, 0); return true; }
  if (bucket < last) return false;
  b.c[n - 1] = v;
  if (v > b.h[n - 1]) b.h[n - 1] = v;
  if (v < b.l[n - 1]) b.l[n - 1] = v;
  return true;
}
// Weekly and monthly bars start on the first day they hold, so the calendar decides; the next one comes with the poll.
function longTick(b, v, at) {
  const n = b.t.length - 1, key = b.tf === '1w' ? weekKey : monthKey;
  if (key(at) !== key(b.t[n])) return false;
  b.c[n] = v; if (v > b.h[n]) b.h[n] = v; if (v < b.l[n]) b.l[n] = v;
  return true;
}
function push(b, t, o, h, l, c, v) { b.t.push(t); b.o.push(o); b.h.push(h); b.l.push(l); b.c.push(c); b.v.push(v); }

function roundPx(x) {
  const a = Math.abs(x), d = a >= 1000 ? 2 : a >= 1 ? 4 : a >= 0.01 ? 6 : 8;
  return Number(x.toFixed(d));
}

// ── the socket ──
// One connection; `want(coins)` sets which markets to follow (subscribing and unsubscribing the
// difference). Each trade calls onTick(coin, price, timeMs, candle). Reconnects with backoff; pings so
// the server does not drop an idle line (it closes after 60 s of silence).
export class Stream {
  constructor(onTick, { url = WS_URL, WebSocketImpl = globalThis.WebSocket } = {}) {
    this.onTick = onTick; this.url = url; this.WS = WebSocketImpl;
    this.wanted = new Set(); this.subbed = new Set(); this.last = new Map();
    this.trade = new Map(); // coin -> newest trade on this line { px, t, at }; an entry without px: its opening snapshot is still to come
    this.ws = null; this.backoff = 1000; this.timer = null; this.waiting = false; this.ping = null; this.lastMsg = 0;
  }
  get connected() { return !!this.ws && this.ws.readyState === 1; }
  // Newest trade seen for a coin: { px, at } or undefined.
  latest(coin) { return this.last.get(coin); }
  want(coins) {
    this.wanted = new Set(coins);
    if (!this.WS) return;
    if (this.connected) this.sync(); // drops what is no longer wanted, even when nothing is
    if (!this.wanted.size || this.ws || this.waiting) return; // nothing to open for, or open(ing), or a retry is waiting its turn
    this.open();
  }
  open() {
    clearTimeout(this.timer); this.waiting = false;
    let ws;
    try { ws = new this.WS(this.url); } catch { return this.retry(); }
    this.ws = ws; this.subbed = new Set(); this.trade.clear();
    ws.onopen = () => {
      this.backoff = 1000; this.lastMsg = Date.now(); this.hello(); this.sync();
      clearInterval(this.ping);
      this.ping = setInterval(() => {
        if (Date.now() - this.lastMsg > 75000) { try { ws.close(); } catch { /* reopened below */ } return; }
        try { if (this.pingMsg) ws.send(JSON.stringify(this.pingMsg)); } catch { /* onclose handles it */ }
      }, 30000);
    };
    ws.onmessage = (e) => {
      this.lastMsg = Date.now();
      let m; try { m = JSON.parse(e.data); } catch { return; }
      this.receive(m);
    };
    ws.onclose = () => { if (this.ws === ws) { this.ws = null; clearInterval(this.ping); this.retry(); } };
    ws.onerror = () => { try { ws.close(); } catch { /* closed already */ } };
  }
  // What Hyperliquid says and how it is spoken to; the coin exchanges below differ only in this.
  get pingMsg() { return { method: 'ping' }; }
  hello() { /* nothing to say first */ }
  receive(m) {
    if (!m.data) return;
    if (m.channel === 'trades') return this.trades(m.data);
    if (m.channel !== 'candle') return;
    let c = m.data, px = Number(c.c);
    const coin = c.s, at = Date.now(); // the push is the trade; the candle's own times are its bounds
    if (!(px > 0) || !this.wanted.has(coin)) return;
    // candles trail the trades by a moment: one arriving just after a newer trade must not take
    // the price back to the trade before it
    const last = this.trade.get(coin);
    if (last && last.px && at - last.at < 1500 && last.t >= Number(c.t)) {
      px = last.px;
      if (last.t < Number(c.t) + 60000) c = { ...c, c: px, h: Math.max(Number(c.h), px), l: Math.min(Number(c.l), px) };
    }
    this.last.set(coin, { px, at, candle: c });
    this.onTick(coin, px, at, c);
  }
  // Trades reach us about 0.14 s before the candle that includes them (median, measured 2026-12-26),
  // so they set the price and the candles fill in the rest (volume, a bar's exact high and low).
  // The first message for a market is a snapshot of old trades: not news.
  trades(list) {
    const at = Date.now();
    for (const x of list) {
      const coin = x.coin, px = Number(x.px), t = Number(x.time), last = this.trade.get(coin);
      if (!last || !(px > 0) || !this.wanted.has(coin)) continue;
      if (last.px === undefined) { if (x === list[list.length - 1]) this.trade.set(coin, { px: 0, t, at: 0 }); continue; }
      if (t < last.t) continue;
      const candle = { t };
      this.trade.set(coin, { px, t, at }); this.last.set(coin, { px, at, candle });
      this.onTick(coin, px, at, candle);
    }
  }
  retry() {
    clearTimeout(this.timer); this.waiting = false;
    if (!this.wanted.size) return;
    this.waiting = true;
    this.timer = setTimeout(() => this.open(), this.backoff);
    this.backoff = Math.min(30000, this.backoff * 2);
  }
  sync() {
    const send = (method, coin) => { for (const m of this.asks(method, coin)) { try { this.ws.send(JSON.stringify(m)); } catch { /* reconnect resubscribes */ } } };
    for (const c of this.wanted) if (!this.subbed.has(c)) { this.trade.set(c, {}); send('subscribe', c); this.subbed.add(c); }
    for (const c of [...this.subbed]) if (!this.wanted.has(c)) { send('unsubscribe', c); this.subbed.delete(c); this.last.delete(c); this.trade.delete(c); }
  }
  asks(method, coin) { return [{ type: 'candle', coin, interval: '1m' }, { type: 'trades', coin }].map((subscription) => ({ method, subscription })); }
}

// A coin's spot trades. `last` is the exchange's own time for the trade, which decides its bar; the
// first message after subscribing is the last trade so far, possibly long ago, and is dated so.
class SpotLine extends Stream {
  spot(coin, price, time, fresh) {
    const px = Number(price), t = Date.parse(time), seen = this.trade.get(coin);
    if (!(px > 0) || !(t > 0) || !seen || !this.wanted.has(coin) || (seen.t && t < seen.t)) return;
    const at = fresh && seen.t ? Date.now() : Math.min(t, Date.now()), candle = { t };
    this.trade.set(coin, { px, t, at }); this.last.set(coin, { px, at, candle });
    if (fresh || !seen.t) note(coin, px, t, !seen.t);
    this.onTick(coin, px, at, candle);
  }
}
export class CoinbaseLine extends SpotLine {
  constructor(onTick, o = {}) { super(onTick, { url: 'wss://ws-feed.exchange.coinbase.com', ...o }); }
  get pingMsg() { return null; }
  // a heartbeat a second from one busy pair tells a quiet market from a dead line
  hello() { try { this.ws.send(JSON.stringify({ type: 'subscribe', product_ids: ['BTC-USD'], channels: ['heartbeat'] })); } catch { /* onclose handles it */ } }
  // one pair a message: a pair Coinbase no longer lists fails the whole message it is in
  asks(method, coin) { return [{ type: method, product_ids: [coin.slice(3)], channels: ['ticker'] }]; }
  receive(m) { if (m.type === 'ticker') this.spot('cb:' + m.product_id, m.price, m.time, true); }
}
export class KrakenLine extends SpotLine {
  constructor(onTick, o = {}) { super(onTick, { url: 'wss://ws.kraken.com/v2', ...o }); }
  asks(method, coin) { return [{ method, params: { channel: 'trade', symbol: [coin.slice(3)], ...(method === 'subscribe' ? { snapshot: true } : {}) } }]; }
  receive(m) {
    if (m.channel !== 'trade' || !Array.isArray(m.data)) return;
    const list = m.type === 'snapshot' ? m.data.slice(-1) : m.data;
    for (const x of list) this.spot('kr:' + x.symbol, x.price, x.timestamp, m.type !== 'snapshot');
  }
}

// Yahoo's quotes: one message a quote, each dated by Yahoo (a few seconds behind the exchange for
// coins, measured 2026-12-26). The time decides whether the poll already holds it.
export class YahooLine extends Stream {
  constructor(onTick, o = {}) { super(onTick, { url: 'wss://streamer.finance.yahoo.com/?version=2', ...o }); }
  get pingMsg() { return null; }
  // bitcoin never stops quoting: it tells a closed market from a dead line
  hello() { try { this.ws.send(JSON.stringify({ subscribe: [BEAT] })); } catch { /* onclose handles it */ } }
  asks(method, coin) { return method === 'unsubscribe' && coin === 'yh:' + BEAT ? [] : [{ [method]: [coin.slice(3)] }]; }
  receive(m) {
    const q = m.type === 'pricing' && typeof m.message === 'string' ? readQuote(m.message) : null;
    if (!q) return;
    const coin = 'yh:' + q.id, seen = this.trade.get(coin);
    if (!seen || !this.wanted.has(coin) || (seen.t && q.time < seen.t)) return;
    const at = Math.min(q.time, Date.now()), candle = { t: q.time, hours: q.hours };
    this.trade.set(coin, { px: q.price, t: q.time, at }); this.last.set(coin, { px: q.price, at, candle });
    this.onTick(coin, q.price, at, candle);
  }
}
const BEAT = 'BTC-USD';

// Every line behind one face: a market's id says which it is on ('cb:', 'kr:', 'yh:', else Hyperliquid's 'xyz:').
export class Streams {
  constructor(onTick, o = {}) { this.lines = { xyz: new Stream(onTick, o), cb: new CoinbaseLine(onTick, o), kr: new KrakenLine(onTick, o), yh: new YahooLine(onTick, o) }; }
  line(coin) { return this.lines[String(coin).split(':')[0]] || this.lines.xyz; }
  connected(coin) { return this.line(coin).connected; }
  latest(coin) { return this.line(coin).latest(coin); }
  want(coins) { const all = [...coins]; for (const l of Object.values(this.lines)) l.want(all.filter((c) => this.line(c) === l)); }
}
