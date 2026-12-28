// node tests/calendar.mjs — the page's US calendar (web/js/calendar.js) and the session helpers
// around it in web/js/static.js. tests/parity.mjs checks both against server.py date by date; these
// are the cases with a story.
import { usLastClose, usHoliday, usEarlyClose, usPhase, futuresHalt, dayOf, clock, earlyNote } from '../web/js/calendar.js';
import * as S from '../web/js/static.js';
import { check, done } from './fixture.mjs';

const at = (iso) => Date.parse(iso) / 1000;
check('holidays and short days, as the exchange keeps them', usHoliday(dayOf(2026, 12, 25)) === 'Christmas' && usHoliday(dayOf(2026, 7, 3)) === 'Independence Day' && usHoliday(dayOf(2026, 12, 24)) === null
  && usEarlyClose(dayOf(2026, 12, 24)) && usEarlyClose(dayOf(2026, 11, 27)) && !usEarlyClose(dayOf(2026, 7, 2)) && !usEarlyClose(dayOf(2021, 12, 24)));
check('futures on a holiday: index, Treasury and currency futures halt at 13:00, energy and metals at 14:30',
  futuresHalt('NQ=F', dayOf(2026, 9, 7)) === 780 && futuresHalt('ZN=F', dayOf(2026, 9, 7)) === 780 && futuresHalt('6E=F', dayOf(2026, 9, 7)) === 780 && futuresHalt('CL=F', dayOf(2026, 9, 7)) === 870 && futuresHalt('GC=F', dayOf(2026, 9, 7)) === 870
  && futuresHalt('ZB=F', dayOf(2026, 12, 24)) === 795 && futuresHalt('SI=F', dayOf(2026, 12, 24)) === 825 && futuresHalt('NQ=F', dayOf(2026, 12, 23)) === null);
check('Good Friday: shut, except until 09:15 for the first group when the jobs report falls on it (first Friday of the month)',
  futuresHalt('ES=F', dayOf(2026, 4, 3)) === 555 && futuresHalt('ES=F', dayOf(2023, 4, 7)) === 555 && futuresHalt('ES=F', dayOf(2021, 4, 2)) === 555 && futuresHalt('CL=F', dayOf(2026, 4, 3)) === 0
  && futuresHalt('ES=F', dayOf(2025, 4, 18)) === 0 && futuresHalt('ES=F', dayOf(2024, 3, 29)) === 0 && futuresHalt('ZN=F', dayOf(2026, 4, 3)) === 555);
// 2026-04-02 is a Thursday (EDT, UTC-4)
check('... so that Thursday evening and Friday morning are open for ES and shut for CL; a plain Good Friday is shut for both',
  S.sessionOpen('ES=F', at('2026-04-03T00:00:00Z'), 0) && S.sessionOpen('ES=F', at('2026-04-03T13:00:00Z'), 0) && !S.sessionOpen('ES=F', at('2026-04-03T13:20:00Z'), 0) && !S.sessionOpen('ES=F', at('2026-04-03T23:00:00Z'), 0)
  && !S.sessionOpen('CL=F', at('2026-04-03T00:00:00Z'), 0) && !S.sessionOpen('CL=F', at('2026-04-03T13:00:00Z'), 0) && !S.sessionOpen('ES=F', at('2025-04-18T00:00:00Z'), 0) && !S.sessionOpen('ES=F', at('2025-04-18T13:00:00Z'), 0));
check('the status note is only shown while the early close is ahead', earlyNote(780, 600) === 'closes early today, 1:00 pm ET' && earlyNote(780, 780) === null && earlyNote(780, 1140) === null && earlyNote(undefined, 600) === null
  && earlyNote(555, 500) === 'closes early today, 9:15 am ET');
check('clock: minutes of the day as a time', clock(0) === '12:00 am' && clock(555) === '9:15 am' && clock(720) === '12:00 pm' && clock(795) === '1:15 pm' && clock(870) === '2:30 pm');
{ // the overnight session leads into a trading day: it opens on Sunday, and on the evening of a holiday
  const w = (y, m, d, h, mi = 0) => dayOf(y, m, d) * 86400 + h * 3600 + mi * 60, is = (list) => list.filter(([want, ...a]) => usPhase(w(...a)) !== want).map(String).join(' | ');
  const week = is([['pre-market', 2026, 12, 21, 4], ['pre-market', 2026, 12, 21, 9, 29], ['after hours', 2026, 12, 21, 16], ['after hours', 2026, 12, 21, 19, 59], ['overnight', 2026, 12, 21, 20], ['overnight', 2026, 12, 22, 3, 59], ['weekend', 2026, 12, 18, 20], ['weekend', 2026, 12, 19, 12], ['weekend', 2026, 12, 20, 19, 59], ['overnight', 2026, 12, 20, 20], ['overnight', 2026, 12, 21, 0]]);
  check('what a time outside the session is called, through a week', week === '', week);
  const feasts = is([['after hours', 2026, 12, 24, 13], ['after hours', 2026, 12, 24, 16, 59], ['holiday', 2026, 12, 24, 17], ['holiday', 2026, 12, 24, 21], ['holiday', 2026, 12, 25, 2], ['holiday', 2026, 12, 25, 12], ['weekend', 2026, 12, 25, 20], ['overnight', 2026, 12, 27, 20], // Christmas, a Friday
    ['after hours', 2026, 11, 25, 18], ['holiday', 2026, 11, 25, 20], ['holiday', 2026, 11, 26, 19], ['overnight', 2026, 11, 26, 20], ['weekend', 2026, 11, 27, 17], // Thanksgiving, and the short Friday after it
    ['holiday', 2027, 1, 17, 20, 30], ['holiday', 2027, 1, 18, 19], ['overnight', 2027, 1, 18, 20]]); // a Monday holiday: nothing opens on Sunday evening
  check('... and around holidays and short days', feasts === '', feasts);
}
// a stock of another market closes by its own clock, whatever the US calendar says about the day
const dec24 = dayOf(2026, 12, 24) * 86400;
check('a daily bar\'s session close: 13:00 for a US stock on a short day, the market\'s own close elsewhere',
  S.dayClose('SPY', dec24) === 13 * 3600 && S.dayClose('SPY', dec24 - 86400) === 16 * 3600 && S.dayClose('7203.T', dec24) === 930 * 60 && S.dayClose('HSBA.L', dec24) === 990 * 60 && S.dayClose('RY.TO', dec24) === 960 * 60);
// the clocks change inside a UTC day: an offset read before the change must not be reused after it
{
  const before = at('2026-03-08T05:30:00Z'), after = at('2026-03-08T08:00:00Z'); // 00:30 EST, then 04:00 EDT
  check('time-zone offsets are right on both sides of a clock change, in either order',
    S.tzOffset('America/New_York', before) === -18000 && S.tzOffset('America/New_York', after) === -14400
    && S.tzOffset('America/New_York', at('2026-11-01T05:30:00Z')) === -14400 && S.tzOffset('America/New_York', at('2026-11-01T07:00:00Z')) === -18000);
  // Sunday 18:00 EDT is 22:00 UTC: futures open, with the offset already read that morning
  check('... so futures open on time the Sunday the clocks go forward', S.sessionOpen('NQ=F', at('2026-03-08T22:05:00Z'), 0) && !S.sessionOpen('NQ=F', at('2026-03-08T21:30:00Z'), 0));
}
// what a daily chart or watchlist row downloads from the live market over a weekend
{
  const realFetch = globalThis.fetch, asks = [], now = Math.floor(Date.now() / 1000), last = now - 40 * 3600;
  let quiet = false, refuse = 0;
  globalThis.fetch = async (u, o) => {
    if (refuse-- > 0) return { ok: false, status: 429 };
    const r = JSON.parse(o.body).req, out = []; asks.push([r.startTime / 1000, r.endTime / 1000]);
    if (!(quiet && r.startTime / 1000 > now - 3600)) for (let t = Math.ceil(r.startTime / 60000) * 60; t <= Math.min(now, r.endTime / 1000) && out.length < 5000; t += 60) out.push({ t: t * 1000, o: 1, h: 1, l: 1, c: t % 997 });
    return { ok: true, json: async () => out };
  };
  try {
    const rows = await S.proxyEnds('xyz:ENDS', last), n = asks.length;
    check('proxyEnds: two short requests, around the last print and the newest minutes', n === 2 && rows.length < 60 && rows[0][0] <= last - 540 && rows[rows.length - 1][0] > now - 61 && rows.every((r, i) => !i || r[0] > rows[i - 1][0]), [n, rows.length]);
    await Promise.all([S.proxyEnds('xyz:ENDS', last), S.proxyEnds('xyz:ENDS', last)]);
    check('... kept for the next callers', asks.length === n);
    await S.proxyEnds('xyz:NEAR', now - 1200);
    check('a print of the last hour and a half: one request for the whole path', asks.length === n + 1 && asks[n][0] === now - 1800);
    quiet = true; const q = await S.proxyEnds('xyz:QUIET', last);
    check('nothing traded in the last half hour: the whole path is read', q.length > 2000);
    // throttled: once more, then the minutes read lately
    quiet = false; const realSet = globalThis.setTimeout, realNow = Date.now; globalThis.setTimeout = (f) => { f(); return 0; };
    try {
      refuse = 1; const first = await S.proxyEnds('xyz:THR', last);
      check('throttled once: asked again and answered', first.length > 20);
      Date.now = () => realNow() + 20000; refuse = 99;
      const again = await S.proxyEnds('xyz:THR', last);
      check('still throttled: the minutes of twenty seconds ago stand in', JSON.stringify(again) === JSON.stringify(first));
      Date.now = () => realNow() + 300000; let err = ''; refuse = 99;
      try { await S.proxyEnds('xyz:THR', last); } catch (e) { err = e.message; }
      check('... but not those of five minutes ago', err.includes('429'), err);
      // charts sharing a market share its failure instead of repeating it in turn
      Date.now = () => realNow() + 600000; refuse = 99; asks.length = 0; const before = refuse;
      const all = await Promise.allSettled([1, 2, 3, 4].map(() => S.proxyMinutes('xyz:FAIL', now)));
      check('a failed read is made once for every chart that wanted it', all.every((x) => x.status === 'rejected') && before - refuse === 2, before - refuse);
    } finally { globalThis.setTimeout = realSet; Date.now = realNow; }
  } finally { globalThis.fetch = realFetch; }
}
done('calendar');
