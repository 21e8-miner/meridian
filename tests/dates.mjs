// npm run test:dates — every suite of `npm test` again, as if on other days and in other time zones.
// The unattended site build runs `npm test` first, so a test that leans on today's date stops both sites from
// publishing on the day it turns false. Run this before a commit. It is not part of `npm test`: there it
// would stop them on an earlier day still.
import { spawn } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { availableParallelism } from 'node:os';

const DAY = 86400e3, now = Date.now(), next = (dow, h, m) => { const d = new Date(now); d.setUTCHours(h, m, 5, 0); while (d.getUTCDay() !== dow || +d < now) d.setTime(+d + DAY); return +d; };
const preOpen = () => [13, 14].map((h) => next(2, h, 29)).find((t) => new Intl.DateTimeFormat('en-US', { timeZone: 'America/New_York', hour: 'numeric', hour12: false }).format(t) === '09' || new Intl.DateTimeFormat('en-US', { timeZone: 'America/New_York', hour: 'numeric', hour12: false }).format(t) === '9');
const WHEN = [
  [next(1, 14, 31), 'America/New_York'], [next(6, 18, 0), 'Asia/Tokyo'], [next(4, 1, 0), 'UTC'], // Monday's open, a Saturday, a Wednesday evening
  [preOpen(), 'Europe/Paris'], // 09:29 in New York: what is a price of the pre-market, what of the session
  [now + 45 * DAY, 'Europe/London'], [now + 200 * DAY, 'America/Los_Angeles'], [now + 400 * DAY, 'Asia/Kolkata'],
];
const JS = 'data:text/javascript,' + encodeURIComponent(`const off = Number(process.env.CLOCK) - Date.now(), D = Date;
  globalThis.Date = class extends D { constructor(...a) { if (a.length) super(...a); else super(D.now() + off); } static now() { return D.now() + off; } };`);
const PY = `
import datetime, os, runpy, sys, time
real, gm, lt, D, A = time.time, time.gmtime, time.localtime, datetime.datetime, datetime.date
off = float(os.environ['CLOCK']) / 1000 - real()
time.time = lambda: real() + off
time.gmtime = lambda s=None: gm(time.time() if s is None else s)
time.localtime = lambda s=None: lt(time.time() if s is None else s)
class DT(D):
    @classmethod
    def now(cls, tz=None): return cls.fromtimestamp(time.time(), tz)
class DA(A):
    @classmethod
    def today(cls): return cls.fromtimestamp(time.time())
datetime.datetime, datetime.date = DT, DA
sys.argv = sys.argv[1:]; sys.path[0] = 'tests'
runpy.run_path(sys.argv[0], run_name='__main__')
`;
const suites = [...JSON.parse(readFileSync(new URL('../package.json', import.meta.url))).scripts.test.matchAll(/(node|python3) (tests\/\S+)((?: --\S+)*)/g)];
const jobs = suites.flatMap(([, bin, file, more]) => WHEN.map(([at, tz]) => ({ bin, file, more: more.split(' ').filter(Boolean), at, tz })));
const run = ({ bin, file, more, at, tz }) => new Promise((done) => {
  const p = spawn(bin, bin === 'node' ? ['--import', JS, file, ...more] : ['-c', PY, file, ...more], { cwd: new URL('..', import.meta.url), env: { ...process.env, CLOCK: String(at), TZ: tz } });
  let out = ''; p.stdout.on('data', (d) => (out += d)); p.stderr.on('data', (d) => (out += d));
  p.on('close', (code) => done(code ? out.split('\n').filter((l) => /FAIL|Error/.test(l)).slice(0, 5).join('\n') || `exit ${code}` : ''));
});
let failed = 0;
await Promise.all(Array.from({ length: Math.max(2, Math.floor(availableParallelism() / 2)) }, async () => {
  for (let j; (j = jobs.shift());) { const bad = await run(j); if (bad) { failed++; console.log(`${j.file} at ${new Date(j.at).toISOString()} in ${j.tz}:\n${bad}`); } }
}));
console.log(failed ? `dates: ${failed} FAILED` : `dates: all passed (${suites.length} suites at ${WHEN.length} other times)`);
process.exit(failed ? 1 : 0);
