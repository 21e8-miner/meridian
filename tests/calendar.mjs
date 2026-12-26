// node tests/calendar.mjs — the page's US calendar (web/js/calendar.js) and the session helpers
// around it in web/js/static.js. tests/parity.mjs checks both against server.py date by date; these
// are the cases with a story.
import { usHoliday, usEarlyClose, futuresHalt, dayOf, clock, earlyNote } from '../web/js/calendar.js';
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
done('calendar');
