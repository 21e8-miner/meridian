// Which trading day a price belongs to, and what the change of that day is measured against: one rule
// for the tiles of the Markets view (board.js) and the rows of the watchlist (stream.js).
//
// A row is { sym, type, p: { t, c, ... }, f }: daily closes and when they were read. A price goes onto
// the bar of its own day, so every figure is computed as if that bar had just been read.
import { worldSession, tzOffset } from './static.js';
import { usHoliday, usCloseMin, weekday } from './calendar.js';

export const DAY = 86400;
export const isCoin = (r) => r.type === 'CRYPTOCURRENCY', isFx = (r) => r.type === 'CURRENCY', isFuture = (r) => r.type === 'FUTURE';

// The day a price of time `at` (UTC seconds) belongs to, as that market's daily bars are dated.
export function dayOf(r, at) {
  const zone = isFx(r) ? 'Europe/London' : (worldSession(r.sym) || [r.tz || 'America/New_York'])[0];
  return Math.floor((isCoin(r) ? at : at + tzOffset(zone, at)) / DAY) * DAY;
}
// The session before that day (holidays are known for New York only).
export function dayBefore(r, day) {
  const us = !isFx(r) && !worldSession(r.sym);
  let n = day / DAY - 1;
  while (weekday(n) >= 5 || (us && usHoliday(n))) n--;
  return n * DAY;
}

const near = (a, b, k) => a < b * k && a > b / k;
const utcOf = (r, wall) => wall - tzOffset((worldSession(r.sym) || [r.tz || 'America/New_York'])[0], wall);
// Was the copy read after that day's session had ended, the closing auction and the feed's delay included?
const settled = (r, day) => { const w = worldSession(r.sym); return r.f >= utcOf(r, day + (w ? w[2] : usCloseMin(day / DAY)) * 60) + 1800; };
// Is that session old enough for its quotes to know the close before it?
const SURE = 2400, underway = (r, q) => { const w = worldSession(r.sym); return q.asof >= utcOf(r, q.day + (w ? w[1] : 570) * 60) + SURE; };
const FUTURES_LATE = 600; // Yahoo's futures are ten minutes late: what a copy of one holds was the price that long before it was read
/**
 * The row's daily closes with price `q` on them, or null when it does not belong there.
 *   q = { price, day, prev: the close its change is against (0: not known), at: its own time,
 *         asof: until when it is known to have been the newest price }
 *   was = the price placed on this row before it, if any
 * On the day of the newest close it takes that close's place, unless the closes were read later than
 * it. A later day gets a bar of its own, and the close before it is
 *   • for a future or a currency, the one that comes with its price;
 *   • for a stock, fund or index the copy's, if that was read after its session ended; else the one
 *     the quote states, for the copy may have been read during that session or have missed it
 *     altogether. A quote can be wrong about it early in a session (until 20 minutes after Tokyo opened
 *     on 2026-12-28, every one still stated the close of two sessions before), so one that would
 *     agree with that, or that nothing here can check, waits until 40 minutes in;
 *   • for a coin, the price at midnight UTC.
 */
export function place(r, q, was = null) {
  const { t, c } = r.p, n = c.length, last = t[n - 1], px = q.price;
  if (!n || !(px > 0) || !(q.day >= last)) return null;
  const known = q.prev > 0;
  if (q.day === last) {
    if (!(q.asof > r.f - (isFuture(r) ? FUTURES_LATE : 0))) return null;
    // the same instrument in the same unit: its own previous close agrees, or the price is near the last one
    if (!near(px, c[n - 1], isCoin(r) ? 5 : known && n > 1 && near(q.prev, c[n - 2], 1.02) ? 20 : 1.5)) return null;
    return { ...r.p, c: [...c.slice(0, -1), px] };
  }
  if (isCoin(r)) { // days follow each other without a break; the close is the price at midnight UTC, if anything saw it
    const end = last + DAY, close = was && was.day === last && was.at >= end - 90 ? was.price : r.f >= end - 600 ? c[n - 1] : 0;
    if (q.day !== end || !close || !near(px, close, 5)) return null;
    return { ...r.p, t: [...t, q.day], c: [...c.slice(0, -1), close, px] };
  }
  if (isFx(r) && weekday(last / DAY) === 6) return near(px, c[n - 1], 1.5) ? { ...r.p, t: [...t.slice(0, -1), q.day], c: [...c.slice(0, -1), px] } : null; // Sunday evening's bar becomes Monday's
  if (!known || !near(q.prev, c[n - 1], 1.34)) return null; // (a split these closes do not know of yet)
  const on = (close, ...more) => ({ ...r.p, t: [...t, ...more, q.day], c: [...c.slice(0, more.length ? n : -1), close, px] });
  if (isFx(r) || isFuture(r)) return on(q.prev); // (a future's comes with its own bars)
  const missed = dayBefore(r, q.day), says = (x) => near(q.prev, x, 1.0005), stale = n > 1 && says(c[n - 2]) && !says(c[n - 1]);
  // (a quote further off knows of a small split or a stock dividend; one behind the times cannot, but its price shows a large one)
  if (missed === last && settled(r, last)) return (stale ? near(px, c[n - 1], 1.08) : near(q.prev, c[n - 1], 1.005)) ? on(c[n - 1]) : null;
  // abroad, only a settled copy that lacks a single session tells which close a quote behind the times would state
  const blind = !!worldSession(r.sym) && missed !== last && !(settled(r, last) && dayBefore(r, missed) === last);
  if ((stale || (blind && !says(c[n - 1]))) && !underway(r, q)) return null; // the next quotes will know better
  if (missed === last) return on(q.prev);
  if (!says(c[n - 1])) return on(q.prev, missed);
  // it agrees with the copy, which has no bar for the session before: that was a holiday abroad or a day
  // without a trade, if the copy was read after it; else perhaps the quote is behind
  return settled(r, missed) || underway(r, q) ? on(c[n - 1]) : null;
}
