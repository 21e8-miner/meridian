// node tests/arb.mjs — the Arbitrage view's figures (web/js/arb.js) and the funding it reads (web/js/lighter.js). No network.
import { check, done } from './fixture.mjs';
const mem = new Map();
globalThis.localStorage = { getItem: (k) => (mem.has(k) ? mem.get(k) : null), setItem: (k, v) => mem.set(k, String(v)), removeItem: (k) => mem.delete(k) };
globalThis.document = { createElement: () => ({}), documentElement: { dataset: {} }, addEventListener() {} }; globalThis.window = globalThis; globalThis.addEventListener = () => {};
const A = await import('../web/js/arb.js'), L = await import('../web/js/lighter.js');
const near = (a, b, e = 1e-9) => Math.abs(a - b) <= e;

// a walk that is the same on every run
let seed = 7; const rnd = () => { seed = (seed * 16807) % 2147483647; return seed / 2147483647 - 0.5; };
const NOW = 1798500000 - (1798500000 % 86400) + 3600 * 15, H = 3600, D = 86400;
const series = (step, n, f, end = NOW - (NOW % step)) => { const t = Array.from({ length: n }, (_, i) => end - (n - 1 - i) * step); return { t, c: t.map((_, i) => f(i)) }; };
const walk = (n, vol) => { const w = [0]; for (let i = 1; i < n; i++) w.push(w[i - 1] + rnd() * vol); return w; };

{ // the bars both have, and returns only across bars that follow each other
  const a = { t: [0, H, 2 * H, 3 * H, 5 * H], c: [10, 11, 12, 13, 15] }, b = { t: [H, 2 * H, 4 * H, 5 * H], c: [5, 6, 7, 8] }, j = A.join(a, b, H);
  check('join: only the bars both markets have; a return only where the bar before is there too', j.t.join() === [H, 2 * H, 5 * H].join() && near(j.s[0], Math.log(11 / 5)) && Number.isNaN(j.ra[0]) && near(j.ra[1], Math.log(12 / 11)) && near(j.rb[1], Math.log(6 / 5)) && Number.isNaN(j.ra[2]) && !A.join(a, undefined, H).t.length, JSON.stringify(j));
}
{ // two markets on one walk, one of which jumps 3% in the last six hours; a third on a walk of its own
  const w = walk(500, 0.01), own = walk(500, 0.01), n1 = walk(500, 0.002), n2 = walk(500, 0.002), wd = walk(400, 0.03), od = walk(400, 0.03);
  const hour = new Map([['LIGHTER:AAA', series(H, 500, (i) => 100 * Math.exp(w[i] + n1[i] * 0.2 + (i >= 494 ? 0.03 : 0)))], ['LIGHTER:BBB', series(H, 500, (i) => 50 * Math.exp(w[i] + n2[i] * 0.2))], ['LIGHTER:CCC', series(H, 500, (i) => 20 * Math.exp(own[i]))]]);
  const day = new Map([['LIGHTER:AAA', series(D, 400, (i) => 100 * Math.exp(wd[i] + (i === 399 ? 0.03 : 0)))], ['LIGHTER:BBB', series(D, 400, (i) => 50 * Math.exp(wd[i] + Math.sin(i / 3) * 0.004))], ['LIGHTER:CCC', series(D, 400, (i) => 20 * Math.exp(od[i]))]]);
  const rows = A.scanPairs(hour, day, { now: NOW, minCorr: 0.7 }), r = rows[0];
  check('pairs: the two on one walk are found, the stranger is not paired with either', rows.length === 1 && r.a === 'LIGHTER:AAA' && r.b === 'LIGHTER:BBB' && r.corr > 0.9 && r.by === 'daily', JSON.stringify(rows.map((x) => [x.a, x.b, x.corr])));
  check('... the one that jumped is dear on every period, most of all on the shortest', r.rich === 'LIGHTER:AAA' && r.cheap === 'LIGHTER:BBB' && r.n >= 3 && A.PERIODS.every(([id]) => r.z[id] > 1.5), JSON.stringify(r.z) + r.n);
  const flip = A.scanPairs(new Map([...hour].reverse()), new Map([...day].reverse()), { now: NOW, minCorr: 0.7 })[0];
  check('... and named the same way whichever comes first', flip.rich === 'LIGHTER:AAA' && near(flip.z['1D'], -r.z['1D'], 1e-9), JSON.stringify(flip.z));
  check('a pair whose newest common bar is old has no figure; nor has a period that is mostly missing', Number.isNaN(A.zNow(A.join(hour.get('LIGHTER:AAA'), hour.get('LIGHTER:BBB'), H), 24, H, NOW + 3 * H))
    && Number.isNaN(A.zNow(A.join(series(H, 100, (i) => 10 + i), series(H, 100, (i) => 5 + (i % 7)), H), 168, H, NOW)) && Number.isNaN(A.corr(A.join(series(H, 20, (i) => 10 + i), series(H, 20, (i) => 5 + (i % 7)), H))));
  const none = A.scanPairs(hour, new Map(), { now: NOW, minCorr: 0.7 })[0];
  check('before the daily bars are in: hourly periods only, correlation from hourly returns, no record yet', none.by === 'hourly' && none.z['1W'] > 1.5 && Number.isNaN(none.z['1M']) && none.rec === null, JSON.stringify(none));
}
{ // the record: flat, then out to 5 and back within the horizon; then out for good
  const flat = (i) => (i % 2 ? 0.01 : -0.01), s = Array.from({ length: 140 }, (_, i) => (i >= 50 && i < 55 ? 5 : i >= 100 ? 8 + i * 0.5 : flat(i))), jn = { t: s.map((_, i) => i * D), s };
  const rec = A.record(jn, 30, 20), cut = A.record({ t: jn.t.slice(0, 112), s: s.slice(0, 112) }, 30, 20);
  check('record: a stretch that came back counts as one; one that never did counts against', rec.seen === 2 && rec.back === 1, JSON.stringify(rec));
  check('... and one whose time has not run out yet is not counted either way (nothing later than each day is used)', cut.seen === 1 && cut.back === 1, JSON.stringify(cut));
}
{ // funding: percent an hour -> a year; averages by the clock
  const hist = Array.from({ length: 180 }, (_, i) => ({ t: NOW - (179 - i) * H, r: i >= 172 ? 0.002 : i >= 156 ? -0.001 : 0.0012 })), st = A.fundingStats(hist, NOW);
  check('funding: 0.002% an hour is 17.52% a year; a day\'s average mixes what was paid each way', near(st.h8, 17.52, 1e-9) && near(st.d1, A.yearly((8 * 0.002 - 16 * 0.001) / 24), 1e-9) && st.w1 > 0 && Number.isNaN(A.fundingStats(hist.slice(-30), NOW).w1) && Number.isNaN(A.fundingStats([], NOW).h8), JSON.stringify(st));
  const v = A.venues({ lighter: 0.000096, binance: 0.00006, bybit: -0.0001 }), solo = A.venues({ lighter: 0.0001 });
  check('... per 8 hours on each exchange -> a year, and the exchange furthest from Lighter', near(v.lighter, 10.512, 1e-9) && v.far.on === 'bybit' && near(v.far.gap, 0.000196 * 1095 * 100, 1e-9) && solo.far === null && A.venues({ lighter: 0.0005, bybit: 0, binance: 0.0004 }).far.on === 'binance' && A.venues({ lighter: 0.0005, bybit: 0 }).far === null && A.venues(undefined).far === null, JSON.stringify(v));
  check('premium: mark against index in basis points', near(A.premiumBp({ mark: 100.1, index: 100 }), 10, 1e-6) && Number.isNaN(A.premiumBp({ mark: 0, index: 5 })) && Number.isNaN(A.premiumBp(undefined)));
}
{ // what lighter.js reads for it
  let ms = NOW * 1000; const asked = [];
  L.io.now = () => ms; L.io.wait = async (d) => { ms += d; };
  L.io.fetch = async (u) => { asked.push(u.split('/v1/')[1]); const ok = (j) => ({ status: 200, ok: true, json: async () => ({ code: 200, ...j }) });
    if (u.includes('orderBookDetails')) return ok({ order_book_details: [{ symbol: 'BTC', market_id: 1, status: 'active', last_trade_price: 50000, daily_quote_token_volume: 9e6, strategy_index: 2, mark_price: '50010', index_price: '50000' }] });
    if (u.includes('funding-rates')) return ok({ funding_rates: [{ market_id: 1, exchange: 'lighter', symbol: 'BTC', rate: 0.000096 }, { market_id: 1, exchange: 'binance', symbol: 'BTC', rate: 0.00006 }, { market_id: 9, exchange: 'bybit', symbol: 'ETH', rate: 'x' }] });
    return ok({ fundings: [{ timestamp: NOW - H, rate: '0.0012', direction: 'long' }, { timestamp: NOW - 2 * H, rate: '0.0030', direction: 'short' }] }); };
  const r = await L.fundingNow(), hist = await L.fundingHistory('LIGHTER:BTC'), again = await L.fundingHistory('lighter:btc'), mk = (await L.markets()).by.get('BTC');
  check('lighter: every exchange\'s funding in one request; a market\'s own history oldest first, signed by who paid, and kept', r.get('BTC').lighter === 0.000096 && r.get('BTC').binance === 0.00006 && !r.has('ETH')
    && hist.map((x) => x.r).join() === '-0.003,0.0012' && again === hist && asked.filter((x) => x.startsWith('fundings')).length === 1 && /market_id=1&resolution=1h/.test(asked.find((x) => x.startsWith('fundings'))) && near(A.premiumBp(mk), 2, 1e-6), JSON.stringify([[...r], hist, asked]));
  let err = ''; try { await L.fundingHistory('LIGHTER:NOPE'); } catch (e) { err = e.message; } check('... and a market Lighter does not have says so', /not a market/.test(err), err);
}
done('arb');
