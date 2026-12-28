// The US market calendar: the New York Stock Exchange's holidays and 13:00 closes, by rule, and what
// CME's futures do on those days. The same rules as server.py (us_holidays, us_early_close,
// futures_halt), where they are checked against history; tests/parity.mjs compares the two.
// A day is a count of days from 1970-01-01, so Math.floor(wallClockSeconds / 86400) is one.

export const dayOf = (y, m, d) => Math.floor(Date.UTC(y, m - 1, d) / 86400000);
export const weekday = (n) => (((n + 3) % 7) + 7) % 7; // Monday = 0; 1970-01-01 was a Thursday
const ymd = (n) => { const x = new Date(n * 86400000); return [x.getUTCFullYear(), x.getUTCMonth() + 1, x.getUTCDate()]; };

const SPECIAL = new Map([[dayOf(2018, 12, 5), 'Day of mourning'], [dayOf(2025, 1, 9), 'Day of mourning']]);

function easter(y) {
  const a = y % 19, b = Math.floor(y / 100), c = y % 100, d = Math.floor(b / 4), e = b % 4, f = Math.floor((b + 8) / 25);
  const g = Math.floor((b - f + 1) / 3), h = (19 * a + b - d - g + 15) % 30, i = Math.floor(c / 4), k = c % 4;
  const l = (32 + 2 * e + 2 * i - h - k) % 7, m = Math.floor((a + 11 * h + 22 * l) / 451), x = h + l - 7 * m + 114;
  return dayOf(y, Math.floor(x / 31), (x % 31) + 1);
}
// The n-th given weekday (Monday = 0) of a month; n = -1 for the last.
function nth(y, m, wd, n) {
  if (n < 0) { const d = dayOf(y, m + 1, 1) - 1; return d - ((weekday(d) - wd + 7) % 7); }
  const d = dayOf(y, m, 1);
  return d + ((wd - weekday(d) + 7) % 7) + 7 * (n - 1);
}
// A holiday on a Saturday is kept the Friday before, one on a Sunday the Monday after.
const observed = (d) => (weekday(d) === 5 ? d - 1 : weekday(d) === 6 ? d + 1 : d);

const years = new Map();
// Map of day -> name: the days the US stock market is shut in year y.
export function usHolidays(y) {
  let h = years.get(y);
  if (h) return h;
  h = new Map();
  if (weekday(dayOf(y, 1, 1)) !== 5) h.set(observed(dayOf(y, 1, 1)), "New Year's Day"); // a Saturday one is not made up
  h.set(nth(y, 1, 0, 3), 'Martin Luther King Jr. Day');
  h.set(nth(y, 2, 0, 3), "Presidents' Day");
  h.set(easter(y) - 2, 'Good Friday');
  h.set(nth(y, 5, 0, -1), 'Memorial Day');
  if (y >= 2022) h.set(observed(dayOf(y, 6, 19)), 'Juneteenth');
  h.set(observed(dayOf(y, 7, 4)), 'Independence Day');
  h.set(nth(y, 9, 0, 1), 'Labor Day');
  h.set(nth(y, 11, 3, 4), 'Thanksgiving');
  h.set(observed(dayOf(y, 12, 25)), 'Christmas');
  for (const [d, n] of SPECIAL) if (ymd(d)[0] === y) h.set(d, n);
  years.set(y, h);
  return h;
}
// The holiday's name if the US stock market is shut that day, else null.
export const usHoliday = (n) => usHolidays(ymd(n)[0]).get(n) || null;
// Does the US stock market close at 13:00 that day? The day after Thanksgiving, and July 3 and
// December 24 when they are trading days.
export function usEarlyClose(n) {
  if (weekday(n) >= 5 || usHoliday(n)) return false;
  const [y, m, d] = ymd(n);
  return n === nth(y, 11, 3, 4) + 1 || (m === 7 && d === 3) || (m === 12 && d === 24);
}
export const usCloseMin = (n) => (usEarlyClose(n) ? 13 * 60 : 16 * 60);
// Seconds from a daily bar's time (midnight of its day, wall clock) to that session's close.
export const dayCloseSec = (t) => usCloseMin(Math.floor(t / 86400)) * 60;

// The most recent close of a US session at or before wall-clock second w (server.py: us_last_close).
export function usLastClose(w) {
  for (let n = Math.floor(w / 86400); ; n--) {
    const c = n * 86400 + usCloseMin(n) * 60;
    if (weekday(n) < 5 && !usHoliday(n) && c <= w) return c;
  }
}

// What a time of day outside the regular session is called, at wall-clock second w. The overnight session runs
// from 20:00 to 04:00 into a trading day, so Sunday evening has one and Friday evening has none. After a 13:00
// close prints run to 17:00, and no session follows (those days come before a holiday or a weekend).
export function usPhase(w) {
  const n = Math.floor(w / 86400), m = Math.floor((w - n * 86400) / 60), trades = (d) => weekday(d) < 5 && !usHoliday(d);
  const end = usEarlyClose(n) ? 17 * 60 : 20 * 60;
  if (trades(n) && m >= 4 * 60 && m < end) return m < usCloseMin(n) ? 'pre-market' : 'after hours';
  const d = m >= end ? n + 1 : n;
  return trades(d) && (m < 4 * 60 || m >= 20 * 60) ? 'overnight' : usHoliday(d) ? 'holiday' : 'weekend';
}

const FULL = ['Christmas', "New Year's Day", 'Good Friday'];
const EARLY_HALT_FUTURES = ['ES', 'NQ', 'YM', 'RTY', 'MES', 'MNQ', 'MYM', 'M2K', 'NKD', // stock indexes
  'ZT', 'ZF', 'ZN', 'TN', 'ZB', 'UB',                                                    // Treasuries
  '6A', '6B', '6C', '6E', '6J', '6M', '6N', '6S'];                                       // currencies
// The minute of New York day n from which a holiday shuts this future until 18:00, else null:
// 0 on Christmas, New Year's Day and Good Friday; an early halt on the other holidays (13:00 for
// stock-index, interest-rate and currency futures, 14:30 for energy and metals); 13:15 and 13:45 on
// a 13:00 stock-market close. A Good Friday that is the first Friday of its month is the jobs
// report's morning: the first group trades until 09:15.
export function futuresHalt(symbol, n) {
  const name = usHoliday(n), first = EARLY_HALT_FUTURES.includes(symbol.slice(0, -2).toUpperCase());
  if (name === 'Good Friday' && first && ymd(n)[2] <= 7) return 9 * 60 + 15;
  if (FULL.includes(name)) return 0;
  if (name && !SPECIAL.has(n)) return first ? 13 * 60 : 14 * 60 + 30;
  if (usEarlyClose(n)) return first ? 13 * 60 + 15 : 13 * 60 + 45;
  return null;
}

// 795 -> '1:15 pm'
export const clock = (m) => `${((Math.floor(m / 60) + 11) % 12) + 1}:${String(m % 60).padStart(2, '0')} ${m < 720 ? 'am' : 'pm'}`;
// What the status line says about a short day: only while the early close is still ahead (a future
// is open again that evening, and `early` stands for the whole New York day).
export const earlyNote = (early, nyMinute) => (early && nyMinute < early ? `closes early today, ${clock(early)} ET` : null);
