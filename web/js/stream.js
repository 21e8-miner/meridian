// Live trades pushed over WebSockets, so a chart moves with every trade instead of waiting for the
// next poll. Coins follow their own exchange (Coinbase or Kraken, see coins.js): the trade price
// itself. Three kinds of chart follow a Hyperliquid market:
//   • a Hyperliquid market charted directly (XYZ:NVDA, XYZ100): the trade price itself;
//   • a delayed future with a live estimate (NQ=F, ES=F, ...): trade x the ratio the estimate uses
//     (the Russell and Dow futures the same way, on the prints of the funds IWM and DIA);
//   • a stock outside regular hours whose newest value is an estimate: the same.
// Everything else Yahoo lists follows Yahoo's own pushed quotes ('yh:' feeds): a stock, index or
// currency moves with each real print (applyPrint), and a coin on neither exchange with each quote.
// The ratio comes from the server (or static.js on the shared page) and is re-anchored on every
// poll, so a tick only ever moves the newest value along the proxy, exactly as the next poll would.
// A tick changes the newest bar only while the clock is still inside it; a new bar arrives with the
// next poll, which stays the source of truth. Pure helpers first (tests import them), then the socket.

import { TF } from './data.js';
import { feedOf, feedName, note } from './coins.js';
import { weekKey, monthKey } from './ta.js';
import { sessionOpen, officialClose, dayClose, tradeDay, tzOffset, regularFn } from './static.js';
import { usLastClose } from './calendar.js';
import { dayOf, place } from './days.js';
import { listen, leave, drop, hear, grow } from './tape.js';
import { prevClose, srcName, wallNow } from './util.js';

const WS_URL = 'wss://api.hyperliquid.xyz/ws';

// 'XYZ:NVDA' -> 'xyz:NVDA' (as server.py hl_coin), else null.
export function hlCoin(symbol) {
  const s = String(symbol || '').trim();
  return s.slice(0, 4).toLowerCase() === 'xyz:' && s.length > 4 ? 'xyz:' + s.slice(4).toUpperCase() : null;
}

// What live market moves this series, and how: { coin, ratio, kind } or null. (A stock's estimate goes on
// following its proxy while a real print stands in its place: applyPrint.)
export function follows(b) {
  if (!b || !b.t || !b.t.length) return null;
  const own = hlCoin(b.symbol);
  // (weekly and monthly bars are left to the poll, so they follow nothing: no subscription, no "streaming")
  if (own && b.meta && b.meta.exchange === 'Hyperliquid') return TF[b.tf] && TF[b.tf].sec < 604800 ? { coin: own, ratio: 1, kind: 'native' } : null;
  const spot = b.gap ? null : feedOf(b.symbol); // a series that does not reach the present must not be joined to it
  if (spot) return { coin: spot, ratio: 1, kind: 'spot' };
  if (!b.gap && b.meta && b.meta.type === 'CRYPTOCURRENCY') return { coin: yahooFeed(b.symbol), ratio: 1, kind: 'spot' }; // on neither exchange: Yahoo's own quotes, pushed
  const lv = b.live;
  if (lv && lv.src && lv.ratio > 0) return { coin: lv.src, ratio: lv.ratio, kind: lv.kind };
  return null;
}

// Does this symbol trade at that moment? A future's stand-in goes on when the future shuts (17:00, the
// weekend, a holiday): its trades then say nothing about the future's price. Everything else: yes.
export const trading = (symbol, atMs) => !String(symbol).endsWith('=F') || sessionOpen(symbol, atMs / 1000, 0);

// A price newer than the newest bar and more than a bar beyond it: the shared page's bars end where its
// last build did, and no bar is invented for the stretch between. The chart draws it as a line.
// (`wait`: how many bars from the start of the newest one, 2 leaves the next poll time to bring the next.
// A daily bar, or a longer one, is over with its day.)
function ahead(b, price, atMs, wall, est = false, wait = 2) {
  const sec = TF[b.tf] ? TF[b.tf].sec : 0;
  if (!sec || wall < b.t[b.t.length - 1] + (sec < 86400 ? wait * sec : 86400)) return false;
  b.now = { price, at: atMs / 1000, est };
  return true;
}

// Apply one trade (price `px` at `atMs`, Unix ms) to series `b` in place. `nowWall` is the trade's time on
// the clock of the series' own time zone (bar times are wall-clock). Returns true if anything changed. A
// tick no newer than the poll that built the series moves nothing, unless that ends on a print it has outlived.
// `candle` is the pushed 1-minute candle ({ t: start ms, o, h, l, c, v }) when there is one: a
// Hyperliquid chart opens its next bar from it instead of waiting for the poll (its bars are
// plain UTC on Hyperliquid's own grid; weekly and monthly bars are left to the poll).
export function applyTick(b, px, atMs, nowWall, candle = null) {
  const f = follows(b);
  if (!f || !(px > 0)) return false;
  if (f.kind === 'fill' && !trading(b.symbol, atMs)) return false;
  const lv = b.live, past = !!lv && !lv.isEst && atMs / 1000 - (lv.print || heldTo(lv)) > PRINT_STANDS;
  // The poll already holds something as new; not so where it ends on a real print that had stood its minute when this
  // traded: the estimate had taken over by then, and goes on. (Heard all the same: the chart is streaming.)
  if (lv && atMs / 1000 <= lv.asof && !past) { lv.tick = Math.max(lv.tick || 0, Math.floor(atMs / 1000)); return false; }
  if (!lv && b.meta && b.meta.asof && atMs / 1000 <= b.meta.asof) return false;
  const v = roundPx(px * f.ratio), n = b.t.length;
  if (f.kind === 'native') return nativeTick(b, v, nowWall, candle);
  if (f.kind === 'spot') {
    if (v > b.c[n - 1] * 5 || v < b.c[n - 1] / 5) return false; // a re-denominated or reused ticker, not a move
    // Yahoo's quotes have no candles behind them to fill a hole with: they extend a series only by its very next bar
    const step = TF[b.tf] ? TF[b.tf].sec : 0, when = candle && candle.t ? candle.t / 1000 : nowWall;
    if (f.coin.startsWith('yh:') && step && step < 604800 && Math.floor(when / step) * step > b.t[n - 1] + step) return ahead(b, v, atMs, when);
    if (!(b.tf === '1w' || b.tf === '1mo') ? !nativeTick(b, v, nowWall, candle) : !(holds(b, candle ? candle.t / 1000 : nowWall) && closeAt(b, v))) return false; // (their next bar comes with the poll)
    b.tick = Math.max(b.tick || 0, atMs / 1000);
    return true;
  }
  let changed = false;
  if (lv) {
    polled(lv); lv.px = px;
    if (!lv.isEst) { if (!past) return false; lv.isEst = true; } // a real print stands here: applyPrint
    lv.price = v; lv.tick = Math.max(lv.tick || 0, Math.floor(atMs / 1000)); changed = true; // (`asof` stays: when the poll built it)
  }
  // Daily (and weekly, monthly) stock bars are the regular session: outside it only live.price
  // moves, drawn dotted. Otherwise the newest bar holds the newest estimate (follows() requires
  // one), so it moves while the trade is inside it. (A future's day begins at 18:00 the evening before.)
  const sec = TF[b.tf] ? TF[b.tf].sec : 0, long = sec >= 86400, w = long && b.symbol.endsWith('=F') ? tradeDay(nowWall) : nowWall;
  if (f.kind === 'ext' && long) return changed;
  if (f.kind === 'fill' && ['EQUITY', 'ETF'].includes(b.meta.type) && pastClose(b, nowWall)) { b.now = { price: v, at: atMs / 1000, est: true }; return changed; } // (the first minute after a stock's close: its candles have ended)
  if (sec && (long ? holds(b, w) : w < b.t[n - 1] + sec)) changed = closeAt(b, v);
  else ahead(b, v, atMs, w, true, f.coin.startsWith('yh:') && b.meta && b.meta.snapshot ? 1 : 2); // (an estimate on a fund's prints: on the shared page no poll brings its next bar, only the next build)
  return changed;
}

// ── real prints pushed by Yahoo: stocks, ETFs, indexes, currencies ──
// Yahoo marks each quote with the session it belongs to (its MarketHoursType).
export const REGULAR = 1, OVERNIGHT = 4;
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
//     intraday bar is opened (the poll brings its true open and volume). A New York stock or fund has all of its trades
//     and their volume since the series was read, as far as they have been heard without a break (tape.js);
//   • outside it, a stock's extended-hours value (live.kind 'ext') moves, as a print and no longer
//     an estimate, with the newest intraday bar. From 20:00 to 04:00 New York the trades pushed here are
//     the only ones: charts stop at 20:00, and a poll knows none of them. So the newest one is applied
//     again after every poll. For a minute it is the price; after that, if the stock has a proxy, what it
//     says is where the two stood to each other when it came (`memo.ratio`), and the estimate goes on
//     from there, with the bars estimated since the last print the poll knows brought to it (rescale).
// A series that ends with a session takes the first print from outside it as well (`opened`), and one that shows
// what was printed ahead of a session takes the first print of that. Anything else (a session print where a stand-in
// has made bars of the pre-market, a print from outside the session while it is on) is left to the next poll, which
// knows what the series should look like now. `memo` is the line's own record of the print (YahooLine), where what
// has been found out about it is noted.
export function applyPrint(b, px, atMs, nowWall, hours, nowMs = Date.now(), whenWall = nowWall, memo = null) {
  if (!prints(b) || !(px > 0) || !(atMs > 0)) return false;
  const n = b.t.length, sec = TF[b.tf] ? TF[b.tf].sec : 0, v = roundPx(px), at = atMs / 1000;
  if (!sec) return false;
  const told = hours === REGULAR || (b.live && b.live.kind !== 'ext') ? null : closing(copyOf(b), memo, whenWall);
  if (told) endOfDay(b, told, nowWall);
  let lv = b.live || opened(b, hours, whenWall, nowWall, told);
  const ref = lv && lv.price > 0 ? lv.price : b.c[n - 1];
  if (!(v < ref * 1.5 && v > ref / 1.5)) return false; // another unit or another listing, not a move
  // the first print of a new session, before a poll has its bar: what was printed ahead of it is history
  if (hours === REGULAR && lv && lv.kind === 'ext' && at > (lv.print || 0) && inSession(whenWall) && whenWall >= dayAfter(b)) {
    if (begin(b, nowMs / 1000)) return true;
    if (sec >= 86400 || !lv.src) { delete b.live; delete b.now; lv = undefined; }
  }
  if (lv && (at < (lv.print || 0) || (at === lv.print && v === lv.said))) return false; // sent again (quotes are dated by the second: another price in it is another trade)
  // `live` goes on from the print, or (`go`) from where its proxy has gone since: at the ratio the print sets, or set
  // when it came (`memo.ratio`), with the bars behind it
  const known = !!memo && memo.ratio > 0, onto = (go) => {
    if (lv.ratio > 0 && lv.px > 0) { lv.ratio = known ? memo.ratio : v / lv.px; meeting(memo, at, lv.ratio); }
    lv.price = go ? roundPx(lv.px * lv.ratio) : v;
    lv.print = at; lv.said = v; lv.tick = Math.max(lv.tick || 0, Math.floor(at)); lv.anchorAge = Math.max(0, Math.round(nowMs / 1000 - at));
    rescale(b, (memo && memo.path) || [[at, lv.ratio]], whenWall - at);
    return lv.price;
  };
  // (a print belongs to the bar holding its own time, `whenWall`, not the one the clock is in when it is handled)
  if (lv && lv.kind === 'ext') {
    if (hours === REGULAR || at < polled(lv).held || (at === lv.poll.held && b.live) || unsure(memo, v, ref)) return false; // (a session's own bars know of none in the second it closed)
    const age = nowMs / 1000 - at, old = age > PRINT_STANDS && lv.ratio > 0 && lv.px > 0;
    if (old && !known && age > 2 * PRINT_STANDS) return false; // (a proxy moves little in two minutes)
    if (memo) memo.sure = true; // (taken once, it is not judged again by an estimate that has moved since)
    b.live = lv; lv.isEst = old;
    const x = onto(old), w = old ? nowWall : whenWall;
    if (sec === 3600 && holds(b, w) && pastClose(b, w) && !pastClose(b, b.t[n - 1])) b.now = { price: x, at, est: old }; // (the hour's last bar of the session ends with it)
    else if (sec < 86400 && !(holds(b, w) && closeAt(b, x))) ahead(b, x, atMs, w, old, lv.src || !(hours === OVERNIGHT || b.meta.snapshot) ? 2 : 1); // (1: no poll brings the next bar)
    return true;
  }
  if (hours !== REGULAR) return false;
  if (lv) { // the session's newest bars are projected (shared page): a fresh print outranks the projection, whenever that was built
    if (nowMs / 1000 - at > 120 || !holds(b, nowWall)) return false; // (the newest projected bar holds the newest estimate)
    // It stands its minute, as outside the session. After that the estimate carries on from it, at the ratio it set
    // when it arrived, and so keeps what the proxy has done since
    polled(lv);
    const old = nowMs / 1000 - at > PRINT_STANDS && at <= lv.asof && known && lv.px > 0, x = onto(old);
    lv.isEst = old;
    return closeAt(b, x);
  }
  if (grow(b, nowMs / 1000)) return true;
  if (b.meta.asof && at <= b.meta.asof) return false; // the poll already holds it
  const next = b.t[n - 1] + sec;
  if (sec < 86400 && whenWall >= next && whenWall < next + sec) {
    if (pastClose(b, next)) closeAt(b, v); else push(b, next, v, v, v, v, 0); // the closing print belongs to the session's last bar
    b.tick = Math.max(b.tick || 0, at); return true;
  }
  if (!(holds(b, whenWall) && closeAt(b, v)) && !ahead(b, v, atMs, whenWall)) return false;
  b.tick = Math.max(b.tick || 0, at);
  return true;
}

// The session itself in place of what was printed and estimated ahead of it, if its trades have been heard from the open on.
function begin(b, now) {
  const { live, now: beside, ...out } = b, from = live.from == null ? Infinity : live.from;
  let k = b.t.length; while (k > 0 && b.t[k - 1] >= from) k--;
  for (const c of ['t', 'o', 'h', 'l', 'c', 'v']) out[c] = b[c].slice(0, k);
  if (!k || !grow(out, now)) return false;
  Object.assign(b, out); delete b.live; delete b.now;
  return true;
}

// One trade or quote onto series `b`, if `coin` is something it listens to. `memo`: the line's record of it.
export function moveBars(b, coin, px, at, candle, memo, now = Date.now()) {
  const f = follows(b), tz = b && b.meta && b.meta.tz;
  if (f && f.coin === coin) return !(b.live && f.kind === 'fill' && (polled(b.live), unsure(memo, px, b.live.px))) && applyTick(b, px, at, wallNow(tz, at), candle);
  return prints(b) === coin && applyPrint(b, px, at, wallNow(tz, now), candle.hours, now, wallNow(tz, at), memo);
}
// A series just polled (a copy of it: data.js, own), brought up to the newest trades already seen: `latest(coin)`.
export function catchUp(b, latest, now = Date.now()) {
  if (!b.live && !grow(b, now / 1000)) today(b);
  const f = follows(b), pr = prints(b), mine = pr && latest(pr), last = mine && mine.session;
  if (last && (last.at !== mine.at || (b.live && b.live.kind === 'ext'))) endOfDay(b, last, wallNow(b.meta.tz, now));
  // (a poll dates its newest print by the end of its minute. The line knows the second, from which it stands, and
  // where the proxy stood then)
  const lv = b.live, held = mine && lv && lv.kind === 'ext' && !lv.isEst && !lv.print ? heldTo(lv) : 0, at = held ? mine.at / 1000 : 0;
  if (at > held - 60 && at <= held && at > 0 && mine.candle.hours !== REGULAR && roundPx(mine.px) === lv.price) { polled(lv); lv.print = at; lv.said = lv.price; if (lv.ratio > 0 && mine.ratio > 0) lv.ratio = mine.ratio; }
  for (const coin of [f && f.coin, pr]) {
    const l = coin && latest(coin); if (!l) continue;
    for (const x of l.sure === false && l.was ? [l.was, l] : [l]) { // (the newest quote may be a stray one: YahooLine)
      if (x.eve && f && f.kind === 'spot') moveBars(b, coin, x.eve.px, x.eve.at, x.eve.candle, x, now); // (a coin's day ended there)
      const q = x.shut && !trading(b.symbol, x.at) ? x.shut : x; // (a fund prints on when the future estimated from it has shut)
      moveBars(b, coin, q.px, q.at, q.candle, x, now);
    }
  }
  if (mine && !b.live && mine.candle.hours === REGULAR && mine.at / 1000 <= b.meta.asof) b.tick = Math.max(b.tick || 0, mine.at / 1000); // (the answer has it already: it streams all the same)
  return b;
}
// In the first seconds of a session (up to 14 on 2026-12-28) an answer states today's price, and when it was the price,
// while its bars still end with the day before: the price goes beside them, or onto a weekly or monthly bar.
function today(b) {
  const m = b.meta, w = m && m.asof > 0 && m.last > 0 && ['EQUITY', 'ETF', 'INDEX'].includes(m.type) ? wallNow(m.tz, m.asof * 1000) : 0, last = b.t[b.t.length - 1], c = b.c[b.c.length - 1];
  if (!w || !(Math.floor(w / 86400) > Math.floor(last / 86400)) || !(m.last < c * 1.5 && m.last > c / 1.5)) return;
  if (!(TF[b.tf].sec > 86400 && holds(b, w) && closeAt(b, m.last))) ahead(b, m.last, m.asof * 1000, w, false, 1);
}
// The close of the session just over (`s`: { px, at }), onto a copy read before it: the newest build of the shared
// page can be a quarter of an hour short of it, and whatever comes after is measured against it.
function endOfDay(b, s, nowWall) {
  const lv = b.live, at = s.at / 1000, w = wallNow(b.meta.tz, s.at), day = Math.floor(w / 86400) * 86400, close = day + dayClose(b.symbol, day), px = roundPx(s.px);
  const was = lv ? lv.base : b.c[b.c.length - 1], daily = TF[b.tf].sec >= 86400, k = px / was;
  if (at <= (b.meta.asof || 0) || nowWall < close || (lv && (lv.kind !== 'ext' || usLastClose(nowWall) !== close)) || !(k < 1.5 && k > 1 / 1.5)) return;
  if (daily && holds(b, w)) { closeAt(b, px); b.meta = { ...b.meta, last: px, asof: at }; }
  if (!lv) return;
  if (lv.isEst && !lv.print && lv.anchor === close && Math.abs(k - 1) > 1e-6) { // no print since: the estimate stands on the close
    const off = w - at, end = close - off, from = lv.short ? lv.short - off : end; // (`short`: where the copy stopped, and its stand-in took over)
    lv.ratio *= k; lv.price = roundPx(lv.price * k); if (lv.poll) lv.poll.ratio *= k;
    if (!daily) stretch(b, from, from, (t) => (t >= end ? k : 1 + ((k - 1) * (t - from)) / (end - from)), off);
  }
  lv.base = px;
}
// The close that a print from outside the session is measured against, where the copy it goes onto (`meta`, its price
// `last`, the close of the day before it) was read before that close: the closing print, if it was heard; else what
// the quote itself says it was (its price less its change), unless that is the day before's; else the last one heard
// of the session. { px, at }, or null: the copy has it.
function closing({ meta, last, before }, memo, whenWall) {
  if (!memo || meta.tz !== 'America/New_York' || !(meta.asof > 0)) return null;
  const shut = nyUtc(usLastClose(whenWall)), s = memo.session, says = memo.candle ? memo.candle.prev : 0, off = (x) => Math.abs(says / x - 1);
  if (meta.asof >= shut) return null;
  if (s && s.at / 1000 >= shut) return s;
  return says > 0 && before > 0 && off(s ? s.px : last) <= off(before) ? { px: says, at: shut * 1000 } : s || null;
}
// What `closing` needs of a series.
function copyOf(b) {
  const n = b.t.length, day = Math.floor(b.t[n - 1] / 86400), sec = TF[b.tf] ? TF[b.tf].sec : 0;
  let i = n - 1; while (i >= 0 && Math.floor(b.t[i] / 86400) === day) i--;
  return { meta: b.meta, last: (b.live && b.live.base) || b.c[n - 1], before: sec > 86400 ? b.meta.before || 0 : i < 0 ? 0 : sec === 86400 ? prevClose(b) : b.c[i] };
}
// Does a print of session `hours` find a series built for the other kind (the pre-market's at 9:30)? Then a poll is due.
export const turned = (b, coin, hours) => prints(b) === coin && (hours === REGULAR) === !!(b.live && b.live.kind === 'ext');

// The prints a poll certainly holds end with the last one its value stands on (`anchorAge` before it was
// built at `asof`), or when its extended-hours minutes were read (`read`), if that was earlier.
export const heldTo = (lv) => (lv.poll ? lv.poll.held : Math.min(lv.asof - (lv.anchorAge || 0), lv.read == null ? lv.asof : lv.read));
// What the poll said, noted before trades and prints move `live` on; and in `px` what the proxy trades at: at
// the poll, then at each trade. (Every chart, row and alert moves a copy of its own: data.js, own.)
function polled(lv) {
  if (!lv.poll) { lv.poll = { held: heldTo(lv), ratio: lv.ratio || 0, est: !!lv.isEst }; lv.px = lv.ratio > 0 && lv.price > 0 ? lv.price / lv.ratio : 0; }
  return lv.poll;
}
const PRINT_STANDS = 60; // seconds a print is the price, where there is an estimate to go on with
// The first quote heard from a stock, or from a fund that a future is estimated from, far from what is shown (from what
// the estimate stands on): the next one will tell (see borneOut).
const unsure = (memo, px, shown) => !!memo && memo.sure === false && odd(px, shown);
// A New York stock or fund that shows its close goes on from there with a print from outside the session: one that
// came after the last close, for as long as none of the next session has. (The time of the print decides:
// `meta.open` includes twenty minutes for a delayed feed.)
const inSession = regularFn('SPY'), dayAfter = (b) => (Math.floor(wallNow(b.meta.tz, (b.meta.asof || 0) * 1000) / 86400) + 1) * 86400;
const goesOn = (m, hours, whenWall, nowWall) => hours !== REGULAR && m.tz === 'America/New_York' && ['EQUITY', 'ETF'].includes(m.type) && !inSession(whenWall) && whenWall >= usLastClose(nowWall);
function opened(b, hours, whenWall, nowWall, told) {
  if (!goesOn(b.meta, hours, whenWall, nowWall)) return undefined;
  const c = told ? roundPx(told.px) : officialClose(b);
  return { kind: 'ext', src: null, from: null, partial: false, bars: 0, est: [], asof: b.meta.asof || 0, anchorAge: 0, price: c, base: c, isEst: false };
}

// ── estimates between two prints ──
// An estimate starts at the ratio of the print before it, and by the next print that ratio has changed: by a few
// hundredths of a percent in an hour, by half a percent over a weekend. Beside that print the bars before it would
// look like a move of the price. So they are drawn from one ratio to the other, in a straight line, as server.py
// (bridge) does for the prints it knows. Prints pushed here come after those: `path`, on their record, has the
// ratio of each as [time, ratio], half a minute apart or more.
function meeting(memo, at, ratio) {
  if (!memo || memo.ratio > 0) return;
  memo.ratio = ratio;
  const p = memo.path || (memo.path = []), n = p.length;
  if (n > 1 && p[n - 1][0] - p[n - 2][0] < 30) p.pop();
  while (p.length && at - p[0][0] > 43200) p.shift();
  p.push([at, ratio]);
}
function scaleAt(knots, t) {
  let i = knots.length - 1;
  if (t >= knots[i][0]) return knots[i][1];
  while (i > 0 && knots[i - 1][0] > t) i--;
  if (!i) return knots[0][1];
  const [a, x] = knots[i - 1], [z, y] = knots[i];
  return x + ((y - x) * (t - a)) / (z - a);
}
// The bars of `b` after the last print its poll holds, from the scale they stand on (`knots`) to that of `path`.
// (A poll that ends with a print has none.) `off`: the exchange's clock less UTC.
function rescale(b, path, off) {
  const lv = b.live, sec = TF[b.tf].sec, from = lv.anchor - off, r = lv.poll.ratio;
  if (sec >= 86400 || !(from > 0) || !lv.poll.est || !(r > 0) || !(lv.ratio > 0)) return;
  const was = b.knots || [[from, r]], now = [was[0], ...path.filter((k) => k[0] > from)];
  let k = 1; while (k < was.length && was[k] === now[k]) k++; // the same up to here
  b.knots = now;
  stretch(b, was[k - 1][0], from, (t) => scaleAt(now, t) / scaleAt(was, t), off);
}
// The bars of `b` that end after `since`, times f(t). One that begins before `from` also holds real prints: it
// keeps its range and moves its close. (An hour's last bar of the session ends with it, where the next begins.)
function stretch(b, since, from, f, off) {
  const sec = TF[b.tf].sec;
  for (let i = b.t.length - 1, next = Infinity; i >= 0; i--) {
    const s = b.t[i] - off, end = Math.min(s + sec, next), mid = f((s + end) / 2);
    if (!(end > since)) break;
    next = s;
    b.c[i] = roundPx(b.c[i] * f(end));
    if (s >= from) { b.o[i] = roundPx(b.o[i] * f(s)); b.h[i] = roundPx(b.h[i] * mid); b.l[i] = roundPx(b.l[i] * mid); }
    b.h[i] = Math.max(b.h[i], b.o[i], b.c[i]); b.l[i] = Math.min(b.l[i], b.o[i], b.c[i]);
  }
}
// Is wall time `t` at or after the close of the series' session, where that is known (New York's stocks and indexes)?
function pastClose(b, t) {
  const m = b.meta, close = m.early || (m.tz === 'America/New_York' && m.type !== 'CURRENCY' ? 960 : 0);
  return close > 0 && (((t % 86400) + 86400) % 86400) / 60 >= close;
}

// A watchlist row from the daily bars just read: its quote `q`, and what moves it from here on: `print`, its
// rule for Yahoo's pushed prints (printRow), and `follow`, for the trades of the market it moves with (moveQuote).
// With `latest`, a session print already heard whose day the bars do not have yet is on it.
export function quoteRow(symbol, b, latest = null) {
  const n = b.c.length; if (n < 2) return null;
  const lv = b.live, ext = lv && lv.kind === 'ext' && lv.price, f = follows(b), pr = prints(b), base = ext ? lv.base || b.c[n - 1] : prevClose(b);
  if (lv) polled(lv);
  // outside regular hours a stock shows its latest extended print or estimate, against the close
  const est = !lv ? '' : ext ? ESTIMATE(lv.src) : `Live estimate via ${srcName(lv.src)}`;
  const q = ext ? { last: lv.price, chg: (lv.price / base - 1) * 100, spark: [...b.c, lv.price], note: lv.isEst ? est : AFTER_HOURS, est: !!lv.isEst }
    : { last: b.c[n - 1], chg: (b.c[n - 1] / base - 1) * 100, spark: b.c, note: lv ? (lv.isEst ? est : '') : f && f.kind === 'spot' ? `Live from ${feedName(f.coin)}` : '', est: !!lv && !!lv.isEst };
  const seen = b.now ? 0 : Math.max(b.tick || 0, (lv && lv.print) || 0); // (the newest print the bars have; one of a later day is beside them)
  const future = !!f && f.kind === 'fill' && symbol.endsWith('=F'), next = !f ? 0 : future ? nyUtc(b.t[n - 1] + 64800) : f.kind === 'spot' || f.kind === 'native' ? b.t[n - 1] + 86400 : 0;
  const r = {
    q,
    print: pr ? { coin: pr, regular: !ext, base, asof: Math.max(seen, lv ? (ext ? heldTo(lv) : 0) : b.meta.asof || 0), said: !seen ? undefined : lv && lv.print === seen ? lv.said : b.c[n - 1], fresh: !!lv && !ext, day: b.t[n - 1], copy: copyOf(b), row: { sym: symbol, type: b.meta.type, tz: b.meta.tz, p: { t: b.t, c: b.c }, f: b.fetched || b.meta.snapshot || Date.now() / 1000 } } : null,
    follow: f ? { coin: f.coin, ratio: f.ratio, px: lv ? lv.px : 0, stood: lv && !lv.isEst ? lv.print || heldTo(lv) : 0, base, asof: lv ? lv.asof : b.meta.asof || b.fetched || 0, close: b.c[n - 1], next, future: future ? symbol : '', estNote: est } : null,
  };
  if (future && b.now) moveQuote(q, r.follow, lv.px, b.now.at * 1000); // (from 18:00 New York on, before the poll has the new bar)
  const l = pr && latest && latest(pr), s = l && l.session, p = r.print;
  if (s) printRow(q, p, r.follow, s.px, s.at, REGULAR, Date.now(), s.at === l.at ? l : s);
  if (l && lv && !ext && l.sure !== false && l.candle.hours !== REGULAR && pastClose(b, wallNow(b.meta.tz, Date.now()))) printRow(q, p, r.follow, l.px, l.at, l.candle.hours, Date.now(), l); // (the first minute after the close: the bars are still the session's)
  // today's price from the answer itself, on a row that would still show the day before's change (`today`)
  if (p && b.now && b.now.at === b.meta.asof && p.day === b.t[n - 1]) { p.asof = 0; if (!printRow(q, p, r.follow, b.now.price, b.now.at * 1000, REGULAR, Date.now(), { candle: { prev: b.c[n - 1] } })) p.asof = b.meta.asof; }
  return r;
}
const nyUtc = (wall) => wall - tzOffset('America/New_York', wall + 18000);
const AFTER_HOURS = 'Latest extended-hours print; change is against the last close', ESTIMATE = (src) => `Estimate via ${srcName(src)} perp; change is against the last close`;
// One trade onto a watchlist row. Round-the-clock markets start a new day at 00:00 UTC, futures at 18:00 New York
// (`next`): the change is then against the day just ended, before the poll brings the new bar.
export function moveQuote(q, w, px, at, candle, memo = null) {
  if (!q || at / 1000 <= w.asof || (w.future && (!trading(w.future, at) || (w.px > 0 && unsure(memo, px, w.px))))) return false; // (a shut future's stand-in trades on)
  w.px = px;
  if (w.stood && at / 1000 - w.stood <= PRINT_STANDS) return false; // a real print stands here (as in applyTick)
  const v = px * w.ratio; w.stood = 0;
  if (w.next && (candle && candle.t ? candle.t : at) / 1000 >= w.next) { w.base = w.close; w.next = 0; q.spark = [...q.spark, v]; }
  if (w.next) w.close = v;
  if (w.estNote) { q.est = true; q.note = w.estNote; } // (a print may have stood here)
  q.last = v; q.chg = (v / w.base - 1) * 100; q.spark = [...q.spark.slice(0, -1), v];
  return true;
}
// A print that has just come, onto such a row: quote `q` ({ last, chg, spark, est, note }), its print rule `w`
// ({ regular, base, asof, said, fresh, day, copy, row }) and, where an estimate runs beside it, that rule `f`. A row
// built for the regular session takes the session's prints while its newest daily bar (`day`) is still today's; a
// row showing an extended-hours value takes the prints outside it. The first session print of a later day
// starts that day, whichever the row was built for, and the first one from outside the session turns a row that shows
// its close, as it does the chart (`opened`). (What was printed before the row was built is in it already: the series
// it is made from is brought up to date first, by applyPrint.)
export function printRow(q, w, f, px, atMs, hours, nowMs = Date.now(), memo = null) {
  const at = atMs / 1000, v = roundPx(px);
  if (!q || !w || !(px > 0) || at < w.asof || (at === w.asof && (w.said === undefined || v === w.said)) || !(px < q.last * 1.5 && px > q.last / 1.5)) return false;
  const day = hours === REGULAR ? dayOf(w.row, at) : w.day;
  if (day > w.day) { // what its change is against: the rule of the Markets view (days.js)
    const p = place(w.row, { price: px, day, prev: (memo && memo.candle && memo.candle.prev) || 0, at, asof: at });
    if (!p) return false;
    w.row = { ...w.row, p }; w.base = p.c[p.c.length - 2]; w.day = day; w.asof = at; w.said = v; w.regular = true; w.fresh = false;
    q.last = px; q.chg = (px / w.base - 1) * 100; q.spark = p.c; q.est = false; q.note = '';
    if (f) f.asof = Infinity; // (what it followed outside the session is left alone until the bars are read again)
    return true;
  }
  if (day < w.day || (hours === REGULAR && !w.regular)) return false;
  if (nowMs / 1000 - at > (hours !== REGULAR ? (f ? PRINT_STANDS : Infinity) : w.fresh ? 120 : Infinity)) return false; // too old to be the price beside an estimate
  if (hours !== REGULAR) {
    const { copy } = w, whenWall = wallNow('America/New_York', atMs), turns = w.regular;
    if ((turns && !(copy && goesOn(copy.meta, hours, whenWall, wallNow('America/New_York', nowMs)))) || unsure(memo, px, q.last)) return false;
    if (memo) memo.sure = true;
    const told = copy ? closing(copy, memo, whenWall) : null, from = turns ? q.last : w.base, c = told && told.px < from * 1.5 && told.px > from / 1.5 ? roundPx(told.px) : from;
    if (turns) { q.spark = [...q.spark.slice(0, -1), c, px]; w.regular = w.fresh = false; if (f) f.estNote = ESTIMATE(f.coin); }
    w.base = c; if (f) f.base = c;
  }
  if (f && f.px > 0 && f.asof < Infinity) { f.ratio = memo && memo.ratio > 0 ? memo.ratio : px / f.px; meeting(memo, at, f.ratio); f.asof = Math.max(f.asof, at); f.stood = at; } // as applyPrint
  w.asof = at; w.said = v; // (sent again, it must not take back what its stand-in has done since)
  q.last = px; q.chg = (px / w.base - 1) * 100; q.spark = [...q.spark.slice(0, -1), px];
  q.est = false; q.note = w.regular ? '' : AFTER_HOURS; // (a minute without another, and a trade of its market makes it an estimate again)
  return true;
}

// One quote of Yahoo's feed: base64 of a protobuf message (PricingData). Only what is used is read:
// 1 id (string), 2 price (float), 3 time (sint64, ms), 7 session (enum), 9 the day's volume (sint64), 10 and 11 its high
// and low (floats, sent when one of them moves), 12 change (float), which gives `prev`, the close the change is
// against (0 when the message has no change). Null if it is not one.
export function readQuote(b64) {
  let buf;
  try { const s = atob(b64); buf = new Uint8Array(s.length); for (let i = 0; i < s.length; i++) buf[i] = s.charCodeAt(i); } catch { return null; }
  const out = { id: '', price: 0, time: 0, hours: -1, prev: 0, vol: 0, hi: 0, lo: 0 };
  let chg = null; // (a stock that has not moved says so with an explicit zero)
  let i = 0;
  const varint = () => { let r = 0, m = 1; for (;;) { if (i >= buf.length) throw new Error('short'); const x = buf[i++]; r += (x & 127) * m; if (x < 128) return r; m *= 128; } };
  try {
    while (i < buf.length) {
      const key = varint(), field = Math.floor(key / 8), wire = key % 8;
      if (wire === 0) { const x = varint(); if (field === 3) out.time = x % 2 ? -(x + 1) / 2 : x / 2; else if (field === 7) out.hours = x; else if (field === 9 && x % 2 === 0) out.vol = x / 2; }
      else if (wire === 5) { if (i + 4 > buf.length) throw new Error('short'); if ([2, 10, 11, 12].includes(field)) { const x = new DataView(buf.buffer, i, 4).getFloat32(0, true); if (field === 2) out.price = x; else if (field === 12) chg = x; else if (x > 0) out[field === 10 ? 'hi' : 'lo'] = roundPx(x); } i += 4; }
      else if (wire === 1) i += 8;
      else if (wire === 2) { const len = varint(); if (i + len > buf.length) throw new Error('short'); if (field === 1) out.id = String.fromCharCode(...buf.subarray(i, i + len)); i += len; }
      else return null;
    }
  } catch { return null; }
  if (out.hours < 0) out.hours = 0; // proto3 leaves a zero out: PRE_MARKET
  if (chg !== null) out.prev = roundPx(out.price - chg);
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
  return bucket === last && closeAt(b, v);
}
// Is time `w` (as the bars' times are written) inside the newest bar? Weekly and monthly ones start on the
// first day they hold, so the calendar decides.
function holds(b, w) {
  const t = b.t[b.t.length - 1], sec = TF[b.tf] ? TF[b.tf].sec : 0, key = b.tf === '1w' ? weekKey : monthKey;
  return sec >= 604800 ? key(w) === key(t) : w >= t && w < t + sec;
}
// The newest bar closes at `v` now.
function closeAt(b, v) {
  const n = b.t.length - 1;
  b.c[n] = v; if (v > b.h[n]) b.h[n] = v; if (v < b.l[n]) b.l[n] = v;
  return true;
}
function push(b, t, o, h, l, c, v) { b.t.push(t); b.o.push(o); b.h.push(h); b.l.push(l); b.c.push(c); b.v.push(v); }

export function roundPx(x) {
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
    if (!this.wanted.size) return;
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
    const add = [...this.wanted].filter((c) => !this.subbed.has(c)), drop = [...this.subbed].filter((c) => !this.wanted.has(c));
    for (const c of add) { this.trade.set(c, {}); this.subbed.add(c); }
    this.say('subscribe', add); this.say('unsubscribe', drop);
    for (const c of drop) { this.subbed.delete(c); this.last.delete(c); this.trade.delete(c); }
  }
  say(method, coins) { if (coins.length) for (const m of this.asks(method, coins)) { try { this.ws.send(JSON.stringify(m)); } catch { /* reconnect resubscribes */ } } }
  asks(method, coins) { return coins.flatMap((coin) => [{ type: 'candle', coin, interval: '1m' }, { type: 'trades', coin }].map((subscription) => ({ method, subscription }))); }
  // Hang up; only for a line nothing is wanted from (`want` opens it again). One waiting to reconnect stops waiting.
  close() { clearTimeout(this.timer); this.waiting = false; if (this.ws) { try { this.ws.close(); } catch { /* closed already */ } } }
}

// A coin's spot trades. `last` is the exchange's own time for the trade, which decides its bar; the
// first message after subscribing is the last trade so far, possibly long ago, and is dated so.
// With `board` a line carries a whole list instead (board.js): each pair's newest price about once a
// second, in one subscription. Those are not every trade, so they build no minutes for the charts.
class SpotLine extends Stream {
  constructor(onTick, o) { super(onTick, o); this.board = !!o.board; }
  spot(coin, price, time, fresh) {
    const px = Number(price), t = Date.parse(time), seen = this.trade.get(coin);
    if (!(px > 0) || !(t > 0) || !seen || !this.wanted.has(coin) || (seen.t && t < seen.t)) return;
    const at = fresh && seen.t ? Date.now() : Math.min(t, Date.now()), candle = { t };
    this.trade.set(coin, { px, t, at }); this.last.set(coin, { px, at, candle });
    if (!this.board && (fresh || !seen.t)) note(coin, px, t, !seen.t);
    this.onTick(coin, px, at, candle);
  }
}
export class CoinbaseLine extends SpotLine {
  constructor(onTick, o = {}) { super(onTick, { url: 'wss://ws-feed.exchange.coinbase.com', ...o }); }
  get pingMsg() { return null; }
  // a heartbeat a second from one busy pair tells a quiet market from a dead line
  hello() { try { this.ws.send(JSON.stringify({ type: 'subscribe', product_ids: ['BTC-USD'], channels: ['heartbeat'] })); } catch { /* onclose handles it */ } }
  // one pair a message: a pair Coinbase no longer lists fails the whole message it is in (not in the batched channel)
  asks(method, coins) {
    const ids = coins.map((c) => c.slice(3));
    return this.board ? [{ type: method, product_ids: ids, channels: ['ticker_batch'] }] : ids.map((id) => ({ type: method, product_ids: [id], channels: ['ticker'] }));
  }
  receive(m) { if (m.type === 'ticker') this.spot('cb:' + m.product_id, m.price, m.time, true); }
}
export class KrakenLine extends SpotLine {
  constructor(onTick, o = {}) { super(onTick, { url: 'wss://ws.kraken.com/v2', ...o }); }
  asks(method, coins) {
    const ids = coins.map((c) => c.slice(3)), snap = method === 'subscribe' ? { snapshot: true } : {};
    return this.board ? [{ method, params: { channel: 'ticker', symbol: ids, event_trigger: 'trades', ...snap } }] : ids.map((id) => ({ method, params: { channel: 'trade', symbol: [id], ...snap } }));
  }
  receive(m) {
    if (!Array.isArray(m.data)) return;
    if (m.channel === 'ticker') { for (const x of m.data) this.spot('kr:' + x.symbol, x.last, x.timestamp, m.type !== 'snapshot'); return; }
    if (m.channel !== 'trade') return;
    const list = m.type === 'snapshot' ? m.data.slice(-1) : m.data;
    for (const x of list) this.spot('kr:' + x.symbol, x.price, x.timestamp, m.type !== 'snapshot');
  }
}

// Yahoo's quotes: one message a quote, at most one a second for each symbol, each dated by Yahoo (a few
// seconds behind the exchange for coins, measured 2026-12-26). The time decides whether the poll
// already holds it.
// A connection serves the first hundred symbols asked for and silently ignores the rest (measured
// 2026-12-27), so a longer list takes turns: the first `pinned` keep their seats (the charts and
// alerts, which are asked for first), and each of the others gives its seat up once it has quoted, or
// after TURN without a quote, to the one that has waited longest.
const SEATS = 99;  // the heartbeat has the hundredth
const TURN = 4000, SHIFT = 500; // ms
export class YahooLine extends Stream {
  constructor(onTick, o = {}) {
    super(onTick, { url: 'wss://streamer.finance.yahoo.com/?version=2', ...o });
    this.pinned = o.board ? 0 : 50; this.seats = new Map(); this.queue = new Set(); this.shifts = null; this.board = !!o.board;
  }
  // The trades of whatever has a seat go on tape, for the bars of the charts (the Markets view needs none).
  taped(coin) { return !this.board && !/[=^.]|-USD$/.test(coin); }
  retry() { for (const c of this.seats.keys()) if (this.taped(c)) leave(c.slice(3), this.lastMsg / 1000); super.retry(); }
  want(coins) { super.want(coins); if (this.wanted.size <= SEATS) { clearInterval(this.shifts); this.shifts = null; } }
  open() { this.seats.clear(); super.open(); }
  sync() {
    // (the newest quote is kept for when the symbol is asked for again: overnight no poll has it)
    for (const c of [...this.trade.keys()]) if (!this.wanted.has(c)) this.trade.delete(c);
    for (const c of this.wanted) if (!this.trade.has(c)) { const l = this.last.get(c); this.trade.set(c, l ? { px: l.px, t: l.candle.t } : {}); }
    this.queue = new Set([...[...this.wanted].filter((c) => !this.queue.has(c)), ...[...this.queue].filter((c) => this.wanted.has(c))]); // newcomers first
    this.fixed = new Set([...this.wanted].slice(0, this.wanted.size > SEATS ? this.pinned : SEATS));
    this.shift();
    clearInterval(this.shifts); this.shifts = null;
    if (this.wanted.size > SEATS) this.shifts = setInterval(() => { if (this.connected) this.shift(); }, SHIFT);
  }
  // Who leaves and who sits down.
  shift(now = Date.now()) {
    const off = [], on = [];
    const rise = (c) => { this.seats.delete(c); off.push(c); if (this.taped(c)) drop(c.slice(3)); };
    for (const c of [...this.seats.keys()]) if (!this.wanted.has(c)) rise(c);
    // as many may leave as are left standing; the seats a pinned symbol lacks are freed at once
    let standing = this.wanted.size - SEATS, must = [...this.fixed].filter((c) => !this.seats.has(c)).length - (SEATS - this.seats.size);
    for (const [c, s] of [...this.seats]) {
      if (standing <= 0) break;
      if (this.fixed.has(c) || !(must > 0 || s.quoted || now - s.at > TURN)) continue;
      rise(c); this.queue.delete(c); this.queue.add(c); standing--; must--;
    }
    for (const c of [...this.fixed, ...this.queue]) {
      if (this.seats.size >= SEATS) break;
      if (!this.seats.has(c)) { this.seats.set(c, { at: now, quoted: false }); on.push(c); if (this.taped(c)) listen(c.slice(3), now / 1000); }
    }
    this.say('unsubscribe', off); this.say('subscribe', on);
  }
  get pingMsg() { return null; }
  // bitcoin never stops quoting: it tells a closed market from a dead line
  hello() { try { this.ws.send(JSON.stringify({ subscribe: [BEAT] })); } catch { /* onclose handles it */ } }
  asks(method, coins) { const ids = coins.map((c) => c.slice(3)).filter((s) => method === 'subscribe' || s !== BEAT); return ids.length ? [{ [method]: ids }] : []; }
  receive(m) {
    const q = m.type === 'pricing' && typeof m.message === 'string' ? readQuote(m.message) : null;
    if (!q) return;
    const coin = 'yh:' + q.id, seen = this.trade.get(coin), had = this.last.get(coin), seat = this.seats.get(coin);
    if (!seen || !this.wanted.has(coin) || (seen.t && q.time < seen.t)) return;
    // Yahoo sends a quote again every few minutes. It stays what it is, with what has been noted on it (`memo` in
    // applyPrint), and says nothing about one that waits (`held`).
    if (had && had.candle.t === q.time && had.px === q.price) { if (seat) seat.quoted = true; return this.onTick(coin, had.px, had.at, had.candle); }
    // Outside regular hours a print far from the one before waits for a second that went the same way. Where that one
    // is long past there is nothing to hold it against but what is shown (`sure`: applyPrint and printRow look). Until
    // it is borne out, the newest that was taken stays with it (`was`), and one back at that price shows it was a stray.
    const was = had && had.sure === false ? had.was : had, known = !!was && was !== had && (!odd(q.price, was.px) || borneOut(q.price, had.px, was.px));
    const far = !!seen.px && odd(q.price, seen.px) && !known, held = far && q.hours !== REGULAR && q.time - seen.t < LONG_PAST;
    const bears = far && !!seen.held && !(q.time === seen.heldAt && q.price === seen.held) && borneOut(q.price, seen.held, seen.px);
    if (held && !bears) { seen.held = q.price; seen.heldAt = q.time; return; }
    const at = Math.min(q.time, Date.now()), candle = { t: q.time, hours: q.hours, prev: q.prev }, now = { px: q.price, at, candle };
    if (seat) seat.quoted = true;
    this.trade.set(coin, { px: q.price, t: q.time, at });
    // Two older quotes are kept with the newest (catchUp): the last of the regular session, and the last from before the
    // index futures shut, for those estimated from a fund (IWM, DIA), which prints on.
    const session = q.hours === REGULAR ? now : had && had.session, open = q.hours === REGULAR || trading('ES=F', at), past = was || had;
    const shut = open || !past ? undefined : trading('ES=F', past.at) ? { px: past.px, at: past.at, candle: past.candle } : past.shut;
    const eve = past && Math.floor(q.time / 864e5) > Math.floor(past.candle.t / 864e5) ? { px: past.px, at: past.at, candle: past.candle } : past && past.eve; // (and before midnight UTC, for a coin)
    const sure = q.hours === REGULAR || bears || (!!seen.px && !far);
    this.last.set(coin, { ...now, session, shut, eve, sure, path: had ? had.path : undefined, ...(sure ? {} : { was }) });
    if (q.hours === REGULAR && this.taped(coin)) hear(q.id, roundPx(q.price), q.time / 1000, q);
    this.onTick(coin, q.price, at, candle);
  }
}
const BEAT = 'BTC-USD', LONG_PAST = 1800e3; // ms
// Late reports and average-price trades reach the feed outside regular hours, up to 5% off the market
// (server.py: drop_bad_prints, which cleans the polled minutes the same way).
const ODD_PRINT = 0.008;
const odd = (a, b) => Math.abs(a / b - 1) > ODD_PRINT;
// Does print `a` bear out `held`, the one before it, which stood far from the price `from`? If the two agree, or
// are nearer to each other than to `from` (so off to the same side of it): a jump does not land on one price.
const borneOut = (a, held, from) => !odd(a, held) || Math.abs(a / held - 1) < Math.abs(a / from - 1);

// Everything a page listens to, what matters most first: Yahoo's line keeps a seat for the first names it
// is given and lets the others take turns.
export const inOrder = (...lists) => new Set(lists.flatMap((x) => [...x]).filter(Boolean));

// Every line behind one face: a market's id says which it is on ('cb:', 'kr:', 'yh:', else Hyperliquid's 'xyz:').
export class Streams {
  constructor(onTick, o = {}) { this.lines = { xyz: new Stream(onTick, o), cb: new CoinbaseLine(onTick, o), kr: new KrakenLine(onTick, o), yh: new YahooLine(onTick, o) }; }
  line(coin) { return this.lines[String(coin).split(':')[0]] || this.lines.xyz; }
  connected(coin) { return this.line(coin).connected; }
  latest(coin) { return this.line(coin).latest(coin); }
  want(coins) { const all = [...coins]; for (const l of Object.values(this.lines)) l.want(all.filter((c) => this.line(c) === l)); }
  close() { for (const l of Object.values(this.lines)) l.close(); }
}
