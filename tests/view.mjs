// node tests/view.mjs — the Markets view opened on a stand-in page (tests/page.mjs): that live prices reach
// the tiles, what they outlive, and what the note and the tooltip say of them. The rules themselves are
// tested in tests/board.mjs and tests/markets.mjs; here it is whether the view uses them. No network.
import { execFile } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { check, done } from './fixture.mjs';

const mode = process.argv[2];
if (!mode) { // a page takes over the globals: one each
  await Promise.all(['shared', 'futures', 'evening', 'saving', 'server', 'book'].map((m) => new Promise((end) => {
    execFile(process.execPath, [...process.execArgv, fileURLToPath(import.meta.url), m], (e, out, err) => { process.stdout.write(out); if (e) { process.exitCode = 1; if (!/FAIL/.test(out)) console.log(`FAIL ${m}: ${err}`); } end(); });
  })));
  console.log(process.exitCode ? 'view: FAILED' : 'view: all passed'); process.exit();
}

const { startAt, later, now, quote, site, sockets, reply, markets } = await import('./page.mjs');
const D = 86400, WED = Date.UTC(2026, 11, 9) / 1000, ny = (h, m, s = 0) => WED + (h + 5) * 3600 + m * 60 + s, days = [];
for (let t = WED - 40 * D; t <= WED; t += D) if (![0, 6].includes(new Date(t * 1000).getUTCDay())) days.push(t);
// yesterday's close, today's price in the copy, the price that is pushed
const S = { AAA: [100, 101, 104], BBB: [50, 50.5, 49], CCC: [20, 20.2, 20.6], DDD: [30, 30.3, 30.9], EEE: [10, 10.1, 0] }, closes = ([was, is], ts) => ts.map((t) => (t === WED ? is : t === WED - D ? was : was * 0.98));
const row = (sym, f, ts = days) => ({ d0: ts[0] / D, dd: ts.slice(1).map((t, i) => (t - ts[i]) / D), c: closes(S[sym], ts), dv: 1e8, f });
const stock = (symbol, o = {}) => ({ symbol, name: symbol, type: 'EQUITY', exch: 'NYSE', tier: 1, tfs: ['1d'], sp: 1, ...o });
const push = () => { for (const s of Object.keys(S)) if (S[s][2]) quote(s, S[s][2], S[s][0]); }; // (EEE does not trade)

if (mode === 'shared') {
  site.symbols = [stock('AAA'), stock('BBB'), stock('DDD'), stock('EEE'), stock('CCC', { type: 'ETF', sp: 0 }), ...['SHIB-USD', 'BONK-USD', 'BTC-USD'].map((s) => stock(s, { type: 'CRYPTOCURRENCY', exch: 'CCC', sp: 0 }))];
  const all7 = Array.from({ length: 40 }, (_, k) => WED - (39 - k) * D), shib = (t) => (t === WED ? 3.4e-6 : t === WED - D ? 3.47e-6 : 3.12e-6), coin = (c, f) => ({ d0: all7[0] / D, dd: all7.slice(1).map(() => 1), c: all7.map(c), dv: 1e8, f });
  const figure = (t) => (t === WED ? 3.4e-6 : Math.round(shib(t) * 1e6) / 1e6), rowsOfCoins = (f) => Object.assign(site.rows, { 'SHIB-USD': coin(figure, f), 'BONK-USD': coin(figure, f), 'BTC-USD': coin((t) => (t === WED ? 90900 : 90000), f) });
  site.candles['SHIB-USD'] = all7.map((t) => [t, shib(t) * 0.99, shib(t) * 1.01, shib(t), shib(t), 1]).reverse(); // (none for the second)
  const build = (f, late = {}) => { rowsOfCoins(f); for (const s of Object.keys(S)) site.rows[s] = row(s, f); for (const s in late) site.rows[s] = row(s, late[s], days.slice(0, -1)); site.generated = f + 240; };
  build(ny(10, 30), { DDD: ny(8, 0) }); startAt(ny(10, 40)); // (DDD's copy is from before the open)
  const v = await markets('S&P 500 (4)');
  check('a list opens on the figures of the last build; a copy from before the session is gray, and counted', v.tile('AAA') === '+1.00%' && v.tile('DDD') === 'gray' && /^Exchange quotes read .* 1 symbol has no bar for the newest session yet/.test(v.note()), [v.tile('AAA'), v.tile('DDD'), v.note()].join(' | '));
  await later(3); push(); await later(3);
  const all = () => [v.tile('AAA'), v.tile('BBB'), v.tile('DDD')].join(' '), live = '+4.00% -2.00% +3.00%';
  check('live prices reach the tiles, the gray one too', all() === live && v.note().startsWith('Live: 3 of 4.') && /price of /.test(v.tip('AAA')), `${all()} | ${v.note()} | ${v.tip('AAA')}`);
  await v.pick('ETFs (1)'); await later(10); const other = v.tile('CCC'); await v.pick('S&P 500 (4)'); await later(1);
  check('they outlive a look at another list', other === '+1.00%' && all() === live, `${other} | ${all()}`);
  const old = v.tile('EEE'); S.EEE[1] = 10.2; build(ny(10, 36), { DDD: ny(8, 0) }); await later(65);
  check('... and a new build, which is noticed by itself: its copies are older than they are, and news for what has not traded', all() === live && old === '+1.00%' && v.tile('EEE') === '+2.00%', `${all()} | ${old} ${v.tile('EEE')}`);
  // a coin at a few millionths: the summary file has 0.000003 for yesterday, its exchange 0.00000347
  await v.pick('Crypto (3)'); await later(2);
  check('a coin of a few millionths is measured against its exchange\'s close; without that it keeps the file\'s, and other coins are left alone', v.tile('SHIB-USD') === '-2.02%' && v.tile('BONK-USD') === '+13.3%' && v.tile('BTC-USD') === '+1.00%', ['SHIB-USD', 'BONK-USD', 'BTC-USD'].map(v.tile).join());
  const feed = sockets.find((s) => s.url.includes('coinbase') && s.readyState === 1), trade = (px) => feed.onmessage({ data: JSON.stringify({ type: 'ticker', product_id: 'SHIB-USD', price: String(px), time: new Date(now() * 1000).toISOString() }) });
  if (feed) { trade(3.609e-6); await later(3); }
  check('... and its trades move the tile from there', !!feed && v.tile('SHIB-USD') === '+4.01%', `${feed ? 'fed' : 'no feed'} ${v.tile('SHIB-USD')}`);
  await v.pick('ETFs (1)'); await later(3); await v.pick('Crypto (3)'); await later(3);
  check('... which it still does after another list', v.tile('SHIB-USD') === '+4.01%', v.tile('SHIB-USD'));
  site.candles['BONK-USD'] = site.candles['SHIB-USD']; await later(310);
  check('... and one whose exchange did not answer is asked for again at a later look', v.tile('BONK-USD') === '-2.02%', v.tile('BONK-USD'));
  await v.pick('S&P 500 (4)'); await later(3);
  await v.hide(true); const deaf = !quote('AAA', 105, 100); await v.hide(false); await later(3); const back = quote('AAA', 105, 100); await later(3);
  check('a page that is not on screen follows nothing, and goes on when it is', deaf && back && v.tile('AAA') === '+5.00%', [deaf, back, v.tile('AAA')].join());
  await later(300);
  check('when the prices stop, the note stops calling them live by itself', v.note().startsWith('Exchange quotes read'), v.note());
} else if (mode === 'futures') { // the Russell future on its fund, whose copy was read twenty seconds before its own
  const at = ny(10, 30, 40), series = (symbol, tf, t, c, meta, fetched) => ({ symbol, tf, t, o: c, h: c, l: c, c, v: t.map(() => 1), meta: { tz: 'America/New_York', ...meta }, fetched });
  const mins = Array.from({ length: 60 }, (_, k) => WED + (9 * 60 + 31 + k) * 60);
  site.symbols = [stock('RTY=F', { type: 'FUTURE', exch: 'CME', sp: 0 }), stock('IWM', { type: 'ETF', sp: 0, tfs: ['1m'] })]; site.live = { 'RTY=F': 'yh:IWM' };
  site.files['1d/RTY=F'] = series('RTY=F', '1d', days, closes([2000, 2010], days), { type: 'FUTURE', asof: at - 600 }, at);
  site.files['1m/IWM'] = series('IWM', '1m', mins, mins.map((_, k) => (k < 50 ? 200 : 202)), { type: 'ETF' }, at - 20);
  S['RTY=F'] = [2000, 2010]; site.rows['RTY=F'] = { ...row('RTY=F', at), dv: 0 }; site.generated = at + 200; startAt(ny(10, 36));
  const v = await markets('Futures (1)'); await later(2);
  check('a future shows its estimate as soon as it is there, and the tooltip calls it that, though the exchange\'s copy was read later', v.tile('RTY=F') === '+1.51%' && /estimate via IWM, /.test(v.tip('RTY=F')), `${v.tile('RTY=F')} | ${v.tip('RTY=F')}`);
  quote('IWM', 204, 200); await later(2);
  check('... and moves with the market behind it', v.tile('RTY=F') === '+2.51%' && /^Live: 1 of 1, all estimated/.test(v.note()), `${v.tile('RTY=F')} | ${v.note()}`);
} else if (mode === 'evening') { // 18:00: the next trade date begins, and no build has a bar for it yet
  const read = ny(17, 40), series = (symbol, tf, t, c, meta, fetched) => ({ symbol, tf, t, o: c, h: c, l: c, c, v: t.map(() => 1), meta: { tz: 'America/New_York', ...meta }, fetched });
  const mins = Array.from({ length: 60 }, (_, k) => WED + (16 * 60 + 40 + k) * 60);
  site.symbols = [stock('RTY=F', { type: 'FUTURE', exch: 'CME', sp: 0 }), stock('IWM', { type: 'ETF', sp: 0, tfs: ['1m', 'x1m'] })]; site.live = { 'RTY=F': 'yh:IWM' };
  site.files['1d/RTY=F'] = series('RTY=F', '1d', days, closes([2000, 2100], days), { type: 'FUTURE', asof: ny(16, 58, 30) }, read);
  for (const tf of ['1m', 'x1m']) site.files[tf + '/IWM'] = series('IWM', tf, mins, mins.map(() => 210), { type: 'ETF' }, read);
  S['RTY=F'] = [2000, 2100]; site.rows['RTY=F'] = { ...row('RTY=F', read), dv: 0 }; site.generated = read + 200; startAt(ny(17, 58));
  const v = await markets('Futures (1)'); await later(2); const eve = v.tile('RTY=F');
  await later(ny(18, 0, 20) - now()); quote('IWM', 209.5, 200, now() - 1, 2); quote('IWM', 209.5, 200, now(), 2); await later(3); const first = v.tile('RTY=F'); await later(70);
  check('18:00: a tile starts the new day against the one just ended, and stays there when the figures are read again', eve === '+5.00%' && first === '-0.24%' && v.tile('RTY=F') === '-0.24%', [eve, first, v.tile('RTY=F'), v.note()].join(' | '));
} else if (mode === 'saving') { // (and the shared page never asks for a portfolio)
  Object.defineProperty(globalThis, 'navigator', { value: { connection: { saveData: true } }, configurable: true });
  site.symbols = [stock('AAA'), stock('BBB')]; for (const s of ['AAA', 'BBB']) site.rows[s] = row(s, ny(10, 30)); site.generated = ny(10, 34); startAt(ny(10, 40));
  const v = await markets('S&P 500 (2)'); await later(40);
  check('a browser set to save data gets the last build\'s figures and opens no stream', v.tile('AAA') === '+1.00%' && sockets.length === 0 && !(globalThis.askedFor || []).some((u) => u.includes('portfolio')), `${v.tile('AAA')}, ${sockets.length} sockets`);
} else if (mode === 'book') { // your own holdings, from the local server's reading of a sheet
  document.documentElement.dataset.backend = 'server'; const files = globalThis.fetch, asked = [];
  const sheet = (held, saved) => ({ held: held.map(([sym, value]) => ({ sym, name: sym, value })), total: 1000, unpriced: { n: 2, value: 50 }, saved });
  let books = { Mine: sheet([['AAA', 600], ['BBB', 300], ['GONE', 50]], ny(9, 0)), Lost: { error: 'No such file or directory' } };
  globalThis.fetch = async (url) => {
    const u = String(url); asked.push(u); if (u.startsWith('api/health')) return reply({ ok: true }); if (u.startsWith('api/portfolios')) return books ? reply({ portfolios: books }) : files('none');
    if (!u.startsWith('/api/batch')) return files(url);
    const bars = (s) => { const c = closes(S[s], days); return { symbol: s, tf: '1d', t: days, o: c, h: c, l: c, c, v: c.map(() => 1e6), meta: { type: 'EQUITY', name: s, tz: 'America/New_York', currency: 'USD' }, fetched: Math.floor(now()) - 20 }; };
    const syms = new URL(u, 'http://x').searchParams.get('symbols').split(','); return reply({ bars: Object.fromEntries(syms.filter((s) => S[s]).map((s) => [s, bars(s)])), errors: {} });
  };
  startAt(ny(10, 40)); const v = await markets('Portfolio: Mine'); await later(2);
  check('a portfolio is a list of its own: tiles as large as the positions, its change by value, and what has no price said', v.tile('AAA') === '+1.00%' && v.share('AAA') > 1.9 * v.share('BBB') && v.stat() === 'Portfolio · 1D+1.00%by value, 90% of it counted'
    && / 3 without a price here .*10\.0% of the value/.test(v.note()) && /\$600 held · 60\.00% of the portfolio/.test(v.tip('AAA')), [v.tile('AAA'), v.share('AAA') / v.share('BBB'), v.stat(), v.note(), v.tip('AAA')].join(' | '));
  push(); await later(3); check('... and it moves with live prices', v.tile('AAA') === '+4.00%' && v.stat().startsWith('Portfolio · 1D+1.92%'), v.stat());
  books = { Mine: sheet([['AAA', 100], ['CCC', 850]], ny(10, 41)) }; await later(620);
  check('a sheet that has been saved again is read again', v.tile('BBB') === 'no tile' && v.share('CCC') > v.share('AAA') && / 2 without a price/.test(v.note()), `${v.tile('BBB')} ${v.note()}`);
  books = null; await later(620); check('... and the last reading stays when the server does not answer', v.share('CCC') > v.share('AAA') && / 2 without/.test(v.note()), v.note());
  books = { Lost: { error: 'No such file or directory' } }; const w = await markets('Portfolio: Lost'); check('a sheet that is not there is said to be', /cannot be read: No such file/.test(w.text()), w.text().slice(-200));
  books = { Lost: { error: 'macOS has not let Meridian open it yet', wait: true } }; await w.pick('Portfolio: Lost'); await later(1); const asks = w.text(); books = { Lost: sheet([['AAA', 950]], ny(9, 0)) }; await later(12);
  check('one that macOS is still asking about says so, and opens by itself once it may', /not let Meridian open it/.test(asks) && w.tile('AAA') !== 'no tile', [asks.slice(-90), w.tile('AAA')].join(' | '));
} else { // with a server: bars come through the page's own cache, minutes after they were read
  document.documentElement.dataset.backend = 'server'; const files = globalThis.fetch;
  globalThis.fetch = async (url) => {
    const u = String(url); if (u.startsWith('api/health')) return reply({ ok: true });
    if (!u.startsWith('/api/batch')) return files(url);
    const bars = (s) => { const c = closes(S[s], days); return { symbol: s, tf: '1d', t: days, o: c, h: c, l: c, c, v: c.map(() => 1e6), meta: { type: 'EQUITY', name: s, tz: 'America/New_York', currency: 'USD' }, fetched: Math.floor(now()) - 20 }; };
    return reply({ bars: Object.fromEntries(new URL(u, 'http://x').searchParams.get('symbols').split(',').map((s) => [s, bars(s)])), errors: {} });
  };
  startAt(ny(10, 40)); const v = await markets('Watchlist: one', { one: ['AAA', 'BBB'], two: ['CCC'] }); await later(60);
  push(); await later(3); const was = v.tile('AAA'); await v.pick('Watchlist: two'); await later(20); await v.pick('Watchlist: one'); await later(2);
  check('with a server, a list opened again keeps its live prices: the page\'s own copies are as old as they are', was === '+4.00%' && v.tile('AAA') === '+4.00%' && v.tile('BBB') === '-2.00%', [was, v.tile('AAA'), v.tile('BBB')].join());
}
done(`view, ${mode}`);
process.exit();
