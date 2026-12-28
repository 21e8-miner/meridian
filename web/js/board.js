// Live prices for a list of any length: the Markets view. A chart follows every trade; a heat map of
// five hundred stocks needs each one's newest price every few seconds. Stocks, funds, indexes and
// currencies take turns on Yahoo's feed (stream.js: YahooLine), coins come from their exchanges'
// batched tickers, and a future with a live estimate follows the market that estimate is made from.
//
// A row is { sym, type, p: { t, c, ... }, f }: a year of daily closes and when they were read; days.js
// says where a price goes on it. First what is known of each symbol, then the feed.
import { Streams, trading, REGULAR, yahooFeed } from './stream.js';
import { feedOf, closeOf } from './coins.js';
import { worldSession, sessionOpen, round, tradeDay, tzOffset } from './static.js';
import { DAY, isCoin, isFx, isFuture, dayOf, place } from './days.js';
import { getBatch } from './data.js';
import { prevClose } from './util.js';

const LISTED = ['EQUITY', 'ETF', 'INDEX', 'CURRENCY'];

// The feed that prices a row, or null. (A future has none of its own: Yahoo's are ten minutes late.)
export function feedFor(r) { return isCoin(r) ? feedOf(r.sym) || yahooFeed(r.sym) : LISTED.includes(r.type) ? yahooFeed(r.sym) : null; }

// Puts price `q` on row `r`: its `q` and `s` (stats: the figures shown for a year of closes). False
// when it does not belong there or something newer is shown.
function put(r, q, stats) {
  if (r.q && (q === r.q || (q.day === r.q.day && q.asof < r.q.asof))) return false;
  const p = place(r, q, r.q); if (!p) return false;
  // a coin's day that has just ended is settled now; the prices after this one start from it
  if (isCoin(r) && q.day > r.p.t[r.p.t.length - 1]) { r.p = { ...r.p, c: p.c.slice(0, -1) }; r.f = Math.max(r.f, q.day); }
  r.q = q; r.s = stats(p);
  return true;
}
// The newest price of each symbol, and the close of the day a coin has just ended. They outlive a change
// of list and a rebuild of the summary file: the rows are new then, the prices are not.
export class Held {
  constructor(stats) { this.stats = stats; this.last = new Map(); this.closes = new Map(); }
  // Everything known about row `r`, onto it. True if that changed it.
  onto(r) {
    const c = this.closes.get(r.sym), q = this.last.get(r.sym), closed = !!c && !(r.q && r.q.day > c.day) && put(r, c, this.stats);
    const day = r.p.t[r.p.t.length - 1], on = !!q && put(r, q, this.stats);
    // (a coin's day that its own live price has just ended is as settled as one its exchange was asked about)
    if (on && isCoin(r) && q.day > day && !(c && c.day === day)) this.closes.set(r.sym, { price: r.p.c[r.p.c.length - 1], day, at: q.day - 1, asof: q.day - 1, prev: 0, final: true });
    return on || closed;
  }
  // A price that has just arrived; `r` is the symbol's row, if it is on screen. (A coin's settled close can
  // come after prices of the day that follows it.)
  take(sym, q, r) {
    const had = this.last.get(sym);
    if (q.final) this.closes.set(sym, q);
    if (!had || q.day > had.day || (q.day === had.day && q.asof >= had.asof)) this.last.set(sym, q);
    return !!r && this.onto(r);
  }
}
// `at`, or the end of the last minute before it in which that future traded.
function lastTraded(symbol, at) {
  let u = Math.floor(at / 60) * 60;
  if (trading(symbol, at * 1000)) return at;
  while (at - u < 5 * DAY && !trading(symbol, (u - 1) * 1000)) u -= 60;
  return u;
}
// A browser asked to save data gets no stream of quotes for a list.
export const mayStream = (nav = globalThis.navigator) => !(nav && nav.connection && nav.connection.saveData);

// ── the feed ──
export class Board {
  // onPrice(symbol, q) for each newer price; q as place() takes it, with `est` naming the market behind an
  // estimate and `final` marking the close of a coin's day that has ended
  constructor(onPrice, o = {}) {
    this.onPrice = onPrice; this.batch = o.getBatch || getBatch; this.closeOf = o.closeOf || closeOf; this.pause = o.pause ?? 400;
    this.rows = []; this.feeds = new Map(); this.futures = new Map(); this.timer = null; this.turn = 0; this.settling = false; this.tried = new Map(); // coin|day -> not to be asked about again before then (s)
    this.lines = new Streams((coin, px, at, k) => this.tick(coin, px, at, k), { ...o, board: true });
  }
  // The rows to keep live, the ones that matter most first; none hangs up.
  follow(rows) {
    this.rows = rows; this.feeds = new Map();
    const here = new Set(rows.map((r) => r.sym)); for (const k of [...this.futures.keys()]) if (!here.has(k)) this.futures.delete(k); // (the others keep moving until they are anchored again)
    for (const r of rows) { const f = feedFor(r); if (f) this.feeds.set(f, [...(this.feeds.get(f) || []), r]); }
    clearInterval(this.timer); this.timer = null;
    if (!rows.length) { this.lines.want([]); this.lines.close(); return; }
    this.ask(); this.anchor(); this.settle();
    this.timer = setInterval(() => { this.ask(); this.settle(); if (++this.turn % 2 === 0) this.anchor(); }, 30000);
  }
  // Only markets that are open have news; the rest would only hold up the line.
  ask(now = Date.now() / 1000) {
    const open = new Map(), ids = [];
    for (const r of this.rows) {
      const f = feedFor(r); if (!f) continue;
      const market = isCoin(r) ? 'coin' : isFx(r) ? 'fx' : worldSession(r.sym) || 'us';
      if (!open.has(market)) open.set(market, isCoin(r) || sessionOpen(r.sym, now));
      if (open.get(market)) ids.push(f);
    }
    for (const m of this.futures.values()) ids.push(m.coin);
    this.lines.want(ids);
  }
  // Futures: today's estimate and what it moves with, as a chart gets them, once a minute.
  async anchor() {
    const rows = this.rows, syms = rows.filter(isFuture).map((r) => r.sym);
    if (!syms.length) return;
    let bars; try { ({ bars } = await this.batch(syms, '1d', { limit: 3, live: true, maxAge: 55000 })); } catch { return; }
    if (rows !== this.rows) return; // another list by now
    this.futures.clear();
    for (const [s, b] of bars) {
      const lv = b.live, n = b.t.length; if (!lv || !lv.isEst || !(lv.ratio > 0) || n < 2) continue;
      const m = { coin: lv.src, ratio: lv.ratio, asof: lv.asof, day: b.t[n - 1], prev: prevClose(b), last: b.c[n - 1] };
      this.futures.set(s, m);
      // (the shared page's estimate on a fund is as old as its last build: a price pushed since goes first)
      const l = this.lines.latest(m.coin), at = lastTraded(s, m.asof);
      if (l && l.at / 1000 > m.asof && trading(s, l.at)) this.move(s, m, l.px, l.at / 1000);
      else this.onPrice(s, { price: m.last, at, asof: at, day: m.day, prev: m.prev, est: m.coin });
    }
    this.ask();
  }
  // The stand-in of future `s` at `px`. From 18:00 New York that is the next trade date's price, measured against
  // the last one before it, whether or not the bars have that date yet.
  move(s, m, px, at) {
    const day = tradeDay(at + tzOffset('America/New_York', at));
    if (day > m.day) { m.prev = m.last; m.day = day; }
    m.last = round(px * m.ratio);
    this.onPrice(s, { price: m.last, at, asof: at, day: m.day, prev: m.prev, est: m.coin });
  }
  // After midnight UTC a coin's new day starts from the close of the day before, which a copy read
  // earlier does not have: its exchange does. One small request a coin, the largest first, about
  // seven a second to Coinbase and two to Kraken (they allow ten, and a few); one that fails is asked
  // again five minutes later. The answer is handed on as the last price of that day, whatever list is
  // shown by then, and place() goes on from there.
  async settle() {
    if (this.settling) return;
    this.settling = true;
    const rows = this.rows, now = Date.now() / 1000, lanes = [[], [], [], []];
    let n = 0;
    for (const r of rows) {
      const feed = isCoin(r) && feedOf(r.sym); if (!feed) continue;
      const day = r.p.t[r.p.t.length - 1], end = day + DAY, key = r.sym + '|' + day;
      if (now < end || now >= end + DAY || r.f >= end - 600 || (r.q && (r.q.day > day || (r.q.day === day && r.q.at >= end - 90))) || now < (this.tried.get(key) || 0)) continue;
      lanes[feed.startsWith('kr:') ? 3 : n++ % 3].push({ sym: r.sym, feed, day, key });
    }
    await Promise.all(lanes.map(async (lane) => {
      for (const { sym, feed, day, key } of lane) {
        if (rows !== this.rows) return; // another list by now: its own turn comes below
        const [close] = await Promise.all([this.closeOf(feed, day).catch(() => 0), new Promise((go) => setTimeout(go, this.pause))]); // (without it the coin waits for the next read)
        this.tried.set(key, close > 0 ? Infinity : Date.now() / 1000 + 300);
        if (close > 0) this.onPrice(sym, { price: close, at: day + DAY - 1, asof: day + DAY - 1, day, prev: 0, final: true });
      }
    }));
    this.settling = false;
    if (rows !== this.rows && this.rows.length) this.settle();
  }
  tick(coin, px, at, k) {
    const own = (k && k.t ? k.t : at) / 1000;
    for (const r of this.feeds.get(coin) || []) {
      if (!isCoin(r) && k.hours !== REGULAR) continue;
      // another market's prices reach both of Yahoo's sources late by the same: what counts is when they were read
      this.onPrice(r.sym, { price: px, at: own, asof: !isCoin(r) && !isFx(r) && worldSession(r.sym) ? Date.now() / 1000 : own, day: dayOf(r, own), prev: (k && k.prev) || 0 });
    }
    for (const [s, m] of this.futures) if (m.coin === coin && at / 1000 > m.asof && trading(s, at)) this.move(s, m, px, at / 1000);
  }
}
