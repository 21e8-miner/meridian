// node tests/alerts.mjs — when an alert on a stock may tell and when it must not (web/js/alerts.js), at the edges of a
// session, on old copies and on sloping lines. A stand-in page and clock (tests/page.mjs), synthetic bars, no network.
import { check, done } from './fixture.mjs';
import { startAt, now, later } from './page.mjs';
const A = await import('../web/js/alerts.js');
const { newRuleset, cmp, price, num } = await import('../web/js/conditions.js');
const { lineValue } = await import('../web/js/util.js');

const DAY = 86400, TUE = Date.UTC(2026, 11, 15) / 1000, MON = TUE - DAY, NY = 5 * 3600, wall = (d, h, m = 0, s = 0) => d + h * 3600 + m * 60 + s, at = (...a) => wall(...a) + NY;
const said = []; let feed; A.io.notify = (m) => said.push(m); A.io.getBars = async (sym, tf, o) => structuredClone(feed(o || {}));
// bars of `tf` seconds from wall time a to z, all at price p (or p(t))
const run = (a, z, step, p) => { const t = [], c = []; for (let x = a; x < z; x += step) { t.push(x); c.push(typeof p === 'function' ? p(x) : p); } return [t, c]; };
const series = (sym, tf, parts, meta, more = {}) => { const t = parts.flatMap((p) => p[0]), c = parts.flatMap((p) => p[1]); return { symbol: sym, tf, t, o: [...c], h: [...c], l: [...c], c, v: c.map(() => 1), meta: { type: 'EQUITY', tz: 'America/New_York', open: false, ...meta }, ...more }; };
const fresh = (t, f) => { startAt(t); feed = f; A.peek().list.length = 0; said.length = 0; };
const check1 = async () => { await A.tick(); await later(0); }; // (one may be running already: it checks once more after it)
const add = async (f) => { f(); await check1(); return A.peek().list[0]; };
const go = async (t, f) => { startAt(t); if (f) feed = f; await check1(); return A.peek().list[0]; };
const flat = (p) => ({ type: 'hline', pts: [{ t: 0, p }] });
const print = (id, px, hours = 1, t = now()) => A.onTick('yh:' + id, px, t * 1000, { t: t * 1000, hours });

{ // a stock whose published bars know nothing of the pre-market; the page has heard it at 53.2
  const shut = () => series('ADM', '5m', [run(wall(MON, 9, 30), wall(MON, 16), 300, 52)], { asof: at(MON, 16, 0, 1), last: 52, snapshot: at(MON, 16, 20) });
  fresh(at(TUE, 9), shut); let a = await add(() => A.addLineAlert('ADM', '5m', flat(52.6)));
  Object.assign(a, { side: 'above', lastPx: 53.2, asof: at(TUE, 8, 59) }); await go(at(TUE, 9, 1));
  check('a line alert judged by a pre-market print is not judged by yesterday\'s close afterwards', a.active && a.side === 'above' && !said.length, [a.side, said]);
}
{ // a new line alert in the last minute before the open, on a fresh pre-market price
  const ext = (px, t) => () => series('PFE', '5m', [run(wall(MON, 9, 30), wall(MON, 16), 300, 24), run(wall(TUE, 8), wall(TUE, 9, 30), 300, px)], { asof: at(MON, 16, 0, 1), last: 24 }, { fetched: t, live: { kind: 'ext', src: null, isEst: false, asof: t, read: t, price: px, base: 24, anchor: wall(TUE, 9, 29), anchorAge: 5, from: wall(TUE, 8), est: [] } });
  fresh(at(TUE, 9, 29, 20), ext(24.1, at(TUE, 9, 29, 18))); const a = await add(() => A.addLineAlert('PFE', '5m', flat(24.3)));
  check('09:29: a new line alert takes its side from the pre-market price', a.side === 'below', a.side);
  const open = () => series('PFE', '5m', [run(wall(MON, 9, 30), wall(MON, 16), 300, 24), run(wall(TUE, 9, 30), wall(TUE, 9, 31), 300, 24.5)], { open: true, asof: at(TUE, 9, 30, 40) }, { fetched: at(TUE, 9, 30, 40) });
  await go(at(TUE, 9, 30, 41), open); check('... and tells of the gap through its level at the open', !a.active && /crossed above your line at 24.30/.test(said[0]), said);
}
for (const log of [false, true]) { // a ray over two pre-market bars, a cent a bar; those bars leave the chart at the open
  const D = [run(wall(MON, 9, 30), wall(MON, 16), 300, 110)], pre = run(wall(TUE, 4), wall(TUE, 9, 20), 300, 110.2), ray = { type: 'ray', pts: [{ t: wall(TUE, 8), p: 109.6 }, { t: wall(TUE, 9), p: 109.72 }] };
  const before = () => series('DIS', '5m', [...D, pre], { asof: at(MON, 16, 0, 1), last: 110 }, { fetched: now(), live: { kind: 'ext', src: null, isEst: false, asof: now(), read: now(), price: 110.2, base: 110, anchor: wall(TUE, 9, 19), anchorAge: 5, from: wall(TUE, 4), est: [] } });
  fresh(at(TUE, 9, 19, 30), before); const a = await add(() => A.addLineAlert('DIS', '5m', ray, log)), drawn = lineValue(before().t, { ...ray, log }, before().t.length - 1, log), first = a.level;
  const after = (n) => () => series('DIS', '5m', [...D, run(wall(TUE, 9, 30), wall(TUE, 9, 30) + n * 300, 300, 110.2)], { open: true, asof: now() - 2 }, { fetched: now() });
  await go(at(TUE, 9, 36), after(2)); const l2 = a.level; A.peek().list[0] = JSON.parse(JSON.stringify(a)); const b = await go(at(TUE, 10, 26), after(12));
  check(`a sloping line drawn on pre-market bars goes on from where it stood, bar by bar${log ? ' (log scale)' : ''}`, Math.abs(first - drawn) < 1e-9 && Math.abs(l2 - drawn - 0.02) < 2e-3 && Math.abs(b.level - drawn - 0.12) < 2e-3 && b.active && !said.length, [drawn, first, l2, b.level, said]);
  const was = JSON.stringify(b.run), saves = []; const set = localStorage.setItem; localStorage.setItem = (k, v) => { saves.push(k); set(k, v); }; await go(at(TUE, 10, 27)); localStorage.setItem = set;
  check('... and is not saved again at a check without a new bar', JSON.stringify(b.run) === was && !saves.some((k) => /alert/i.test(k)), saves);
}
{ // the shared page: bars end with the build, the price is live. The line is read where the price is
  const rise = (t) => 80 + ((t - wall(TUE, 9, 30)) / 300) * 0.05, ray = { type: 'ray', pts: [{ t: wall(TUE, 9, 30), p: 80 }, { t: wall(TUE, 10, 30), p: 80.6 }] };
  const built = () => series('CL', '5m', [run(wall(MON, 9, 30), wall(MON, 16), 300, 79), run(wall(TUE, 9, 30), wall(TUE, 11, 15), 300, (t) => rise(t) - 0.4)], { open: true, asof: at(TUE, 11, 14, 50), snapshot: at(TUE, 11, 15) });
  fresh(at(TUE, 11, 15, 30), built); const a = await add(() => A.addLineAlert('CL', '5m', ray)); print('CL', 80.7, 1, at(TUE, 11, 15, 31)); const side = a.side;
  startAt(at(TUE, 11, 32)); await check1(); print('CL', rise(wall(TUE, 11, 30)) - 0.05, 1, at(TUE, 11, 32, 5));
  check('a sloping line is read on the bar the price belongs to, not on the last published one', side === 'below' && a.active && Math.abs(a.level - rise(wall(TUE, 11, 30))) < 1e-9 && !said.length, [side, a.level, rise(wall(TUE, 11, 30)), said]);
}
{ // Yahoo's line is silent: the side comes from what the chart shows, not from a build half an hour old
  const raw = () => series('AMD', '1d', [[[MON, TUE], [200, 201]]], { open: true, asof: at(TUE, 13), snapshot: at(TUE, 13, 1) });
  const both = (o) => (o.live === false ? raw() : { ...raw(), c: [200, 203], live: { kind: 'fill', src: 'xyz:AMD', isEst: true, ratio: 1, asof: now(), price: 203, anchor: wall(TUE, 13), anchorAge: 600, from: TUE, partial: true, bars: 0, est: [] } });
  fresh(at(TUE, 13, 10), both); const a = await add(() => A.addPriceAlert('AMD', 202)), none = a.side; await go(at(TUE, 13, 12)); const side = a.side;
  await go(at(TUE, 13, 20), (o) => (o.live === false ? { ...raw(), c: [200, 203], meta: { ...raw().meta, asof: at(TUE, 13, 15), snapshot: at(TUE, 13, 16) } } : both(o)));
  check('without a quote for 90 s a new alert takes its side from the price on the chart', none === null && side === 'above' && a.active && !said.length, [none, side, said]);
}
{ // a thin stock: its last trade is eight minutes old, the poll a second
  const bars = () => series('WINA', '1d', [[[MON, TUE], [309, 310]]], { open: true, asof: at(TUE, 10, 52, 10) }, { fetched: now() - 1 });
  fresh(at(TUE, 11), bars); const a = await add(() => A.addPriceAlert('WINA', 308)), side = a.side; startAt(at(TUE, 11, 0, 40)); print('WINA', 306);
  check('a new alert on a quiet stock is on at once where the bars are fresh', side === 'above' && /crossed below 308/.test(said[0]), [side, said]);
  const closed = () => series('ADM', '1d', [[[MON - 3 * DAY, MON], [51, 52]]], { open: true, asof: at(MON, 16, 0, 1), snapshot: at(TUE, 9, 16) });
  fresh(at(TUE, 9, 28, 30), closed); const b = await add(() => A.addPriceAlert('ADM', 52.6)), s = b.side; startAt(at(TUE, 9, 30, 2)); print('ADM', 53.2);
  check('... and before the open it waits from the close, so that the open can cross it', s === 'below' && /crossed above 52.60/.test(said[0]), [s, said]);
}
{ // Tokyo's quotes come 20 minutes late: at 15:33 the chart still shows 15:13
  const T0 = Date.UTC(2026, 11, 15) / 1000, jst = (h, m, s = 0) => T0 + h * 3600 + m * 60 + s - 9 * 3600;
  const bars = () => series('9984.T', '1d', [[[T0 - DAY, T0], [5990, 6000]]], { tz: 'Asia/Tokyo', open: true, asof: jst(15, 13, 30) }, { fetched: now() - 1 });
  fresh(jst(15, 33, 30), bars); const a = await add(() => A.addPriceAlert('9984.T', 6025));
  check('a feed that runs late: an alert made just after the close takes the side the chart shows', a.side === 'below', a.side);
}
{ // Yahoo's prices are 32-bit
  const bars = (p, id = 'KO') => () => series(id, '1d', [[[MON, TUE], [70, p]]], { open: true, asof: at(TUE, 11) }, { fetched: now() });
  fresh(at(TUE, 11, 0, 5), bars(70.3)); const a = await add(() => A.addPriceAlert('KO', 70.1)); print('KO', Math.fround(70.1), 1, at(TUE, 11, 0, 6)); const touched = said.length, on = a.active;
  check('a price that comes down to exactly the level has not crossed it', on && touched === 0, said);
  fresh(at(TUE, 11, 0, 5), bars(69.9, 'JNJ')); await add(() => A.addPriceAlert('JNJ', 70.1)); print('JNJ', Math.fround(70.1), 1, at(TUE, 11, 0, 6));
  check('... one that comes up to it has', /crossed above 70.10/.test(said[0]), said);
}
{ // a rule that came true on a bar which has closed since the last check
  const bars = (n) => () => series('GE', '5m', [run(wall(TUE, 9, 30), wall(TUE, 11, 10), 300, 100), run(wall(TUE, 11, 10), wall(TUE, 11, 10) + n * 300, 300, 101)], { open: true, asof: now() - 1 }, { fetched: now() }), rule = newRuleset([cmp(price(), 'xup', num(100.5))]);
  fresh(at(TUE, 11, 9, 47), bars(0)); const a = await add(() => A.addRuleAlert('GE', '5m', rule, true)); await go(at(TUE, 11, 15, 47), bars(2)); const once = said.length; await go(at(TUE, 11, 16, 47), bars(2));
  check('a cross that completed between two checks is told, once', once === 1 && said.length === 1, [a.error, said]);
  fresh(at(TUE, 11, 30), bars(4)); await add(() => A.addRuleAlert('GE', '5m', rule, true)); check('... one from before the alert was made is not', !said.length, said);
}
{ // the shared page at 09:31: no build has a bar of today yet
  const old = () => series('MCD', '5m', [run(wall(MON, 9, 30), wall(MON, 16), 300, 306)], { open: true, asof: at(MON, 16, 0, 1), snapshot: at(TUE, 9, 16) }), rule = newRuleset([cmp(price(), 'gt', num(303))]);
  fresh(at(TUE, 9, 31), old); const a = await add(() => A.addRuleAlert('MCD', '5m', rule, false)), none = said.length;
  await go(at(TUE, 9, 50), () => { const b = old(); for (const k of ['t', 'o', 'h', 'l', 'c', 'v']) b[k].push(k === 't' ? wall(TUE, 9, 30) : 304); b.meta.snapshot = at(TUE, 9, 46); return b; });
  check('a rule is not judged by yesterday\'s last bar once the session has begun, but by the first of today', none === 0 && said.length === 1 && !a.active, [none, said, a.error]);
}
{ // the evening: the build was read at 17:20 at 303, the stock fell to 300 at 17:30, the alert at 301.5 is made at 17:35
  const eve = () => series('MCD', '5m', [run(wall(TUE, 9, 30), wall(TUE, 16), 300, 306), run(wall(TUE, 16), wall(TUE, 17, 20), 300, 303)], { asof: at(TUE, 16, 0, 1), last: 306, snapshot: at(TUE, 17, 20) }, { live: { kind: 'ext', src: null, isEst: false, asof: at(TUE, 17, 20), read: at(TUE, 17, 20), price: 303, base: 306, anchor: wall(TUE, 17, 19), anchorAge: 30, from: wall(TUE, 16), est: [] } });
  fresh(at(TUE, 17, 35), eve); const a = await add(() => A.addLineAlert('MCD', '5m', flat(301.5))), none = a.side, asks = A.streamCoins().has('yh:MCD');
  const b = () => { const x = eve(); Object.assign(x.live, { price: 300, print: at(TUE, 17, 35, 14), said: 300 }); x.c[x.c.length - 1] = 300; return x; }; await go(at(TUE, 17, 36), b);
  check('... an alert made in the evening on an old copy waits for a print to say which side the price is on', none === null && asks && a.side === 'below' && !said.length, [none, asks, a.side, said]);
}
{ // between 9:25 and 9:30 the copy counts as open while its value is still the pre-market's
  const b = series('KO', '5m', [run(wall(MON, 9, 30), wall(MON, 16), 300, 70)], { open: true, asof: at(MON, 16, 0, 1) }, { live: { kind: 'ext', src: null, isEst: false, price: 70.4, base: 70, asof: at(TUE, 9, 26), est: [] } }), w = A.watchFor(b, at(TUE, 9, 26) * 1000);
  check('an alert is ready for the session\'s first trade before it opens', w && w.coin === 'yh:KO' && w.regular === true, w);
}
done('alerts');
