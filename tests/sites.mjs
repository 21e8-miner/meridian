// node tests/sites.mjs — the shared page's data set split over several sites (web/js/static.js:
// mergeSites): one symbol's timeframes can come from different sites, lists are unions.
import { mergeSites, kept, readJsonBytes, fetchSeries } from '../web/js/static.js';
import { gzipSync } from 'node:zlib';
import { check, done } from './fixture.mjs';

const DATA = 'https://example.github.io/meridian-data/';
const main = {
  symbols: [{ symbol: 'SPY', tfs: ['1m', '5m', '1h', '1d', 'x1m'], tier: 1 }, { symbol: 'VGT', tfs: ['1h'], tier: 3, sector: 2 }, { symbol: 'KO', tfs: ['5m', '1h', '1d'], tier: 2 }],
  file: { SPY: 'SPY', VGT: 'VGT', KO: 'KO' }, families: { Vanguard: ['VOO', 'VGT'] }, indexes: {}, shards: [{ base: DATA }],
};
const data = {
  symbols: [{ symbol: 'VGT', tfs: ['1d'], tier: 3 }, { symbol: 'AAL', tfs: ['1d'], tier: 3, sector: 6 }, { symbol: 'KO', tfs: ['1d'], tier: 3 }],
  file: { VGT: 'VGT', AAL: 'AAL', KO: 'KO' }, families: { Vanguard: ['VGT', 'VHT'], Cambria: ['TAIL'] }, indexes: { 'Nikkei 225': { country: 'Japan', members: ['7203.T'] } },
};
const ix = mergeSites([['', main], [DATA, data]]);
const vgt = ix.by.get('VGT');
check('a symbol on two sites is listed once', ix.symbols.filter((s) => s.symbol === 'VGT').length === 1 && ix.symbols.length === 4);
check('its timeframes are combined, in order, each read from the site that has it', vgt.tfs.join() === '1h,1d' && vgt.bases['1h'] === '' && vgt.bases['1d'] === DATA);
check('the first site wins a timeframe both have', ix.by.get('KO').bases['1d'] === '' && ix.by.get('KO').tfs.join() === '5m,1h,1d');
check('a symbol only on the data site is read from there', ix.by.get('AAL').bases['1d'] === DATA && ix.file.AAL === 'AAL');
check('a sector missing on one site is taken from the other', vgt.sector === 2);
check('fund families and indexes are the union of every site\'s', ix.families.Vanguard.join() === 'VOO,VGT,VHT' && ix.families.Cambria.join() === 'TAIL' && ix.indexes['Nikkei 225'].members.join() === '7203.T');
check('the catalogs read are not changed by merging', main.symbols[1].tfs.join() === '1h' && main.families.Vanguard.length === 2 && !('bases' in main.symbols[1]));
check('this page\'s own settings are kept', ix.shards.length === 1);
check('what a symbol has, in words', kept(['1h', '1d']) === 'daily and hourly history' && kept(['1d']) === 'daily history' && kept(['5m', '1h', '1d']) === 'daily, hourly and five-minute history' && kept(['1m', '5m', '1h', '1d']) === 'daily, hourly, five-minute and one-minute history');
// series files: gzip-compressed on sites built since that change, plain before
{
  const doc = { symbol: 'X', t0: 5, step: 60, dt: [1, 2], c: [1.5, 2, 2.5], enc: 1 }, plain = Buffer.from(JSON.stringify(doc)), gz = gzipSync(plain);
  const a = await readJsonBytes(gz), b = await readJsonBytes(plain), c = await readJsonBytes(gzipSync(gz)), d = await readJsonBytes(gz.buffer.slice(gz.byteOffset, gz.byteOffset + gz.length));
  check('a series file reads the same compressed, plain, compressed twice on the way, or as a raw buffer', [a, b, c, d].every((x) => JSON.stringify(x) === JSON.stringify(doc)));
  const seen = [], site = (files, status = 404) => async (url) => { seen.push(url); const f = files[url.split('?')[0]]; return f ? { ok: true, status: 200, arrayBuffer: async () => f } : { ok: false, status }; };
  const one = await fetchSeries('D/1d/AAL', true, '?g=7', site({ 'D/1d/AAL.json.gz': gz }));
  check('a compressed site: the .json.gz file is read, with the query kept', JSON.stringify(one) === JSON.stringify(doc) && seen.join() === 'D/1d/AAL.json.gz?g=7');
  seen.length = 0;
  const two = await fetchSeries('D/1d/AAL', true, '', site({ 'D/1d/AAL.json': plain }));
  check('a page holding a catalog from before the switch still finds the file under its other name', JSON.stringify(two) === JSON.stringify(doc) && seen.join() === 'D/1d/AAL.json.gz,D/1d/AAL.json');
  seen.length = 0;
  check('no file under either name: null', (await fetchSeries('D/1d/ZZZ', false, '', site({}))) === null && seen.join() === 'D/1d/ZZZ.json,D/1d/ZZZ.json.gz');
  let threw = ''; try { await fetchSeries('D/1d/AAL', true, '', site({}, 503)); } catch (e) { threw = e.message; }
  check('a server error is reported, not taken for a missing file', threw === 'HTTP 503');
}
// ── the page against two sites, with a stand-in for fetch ──
// Each scenario gets its own copy of the module (its caches are module state).
const DSITE = 'https://d.test/';
const series = (sym, closes, tf = '1d') => ({ symbol: sym, tf, t: closes.map((_, i) => 86400 * (20000 + i)), o: closes, h: closes, l: closes, c: closes, v: closes.map(() => 5), meta: { tz: 'America/New_York', type: 'EQUITY' }, fetched: 1 });
function world() {
  const w = {
    log: [], mainUp: true, dataUp: true, packBroadFails: false,
    main: { gen: 1000, files: { '1d/SPY': series('SPY', [1, 2, 3]), '1h/AAL': series('AAL', [7, 8], '1h') } },
    data: { gen: 500, files: { '1d/AAL': series('AAL', [10, 11, 12]), '5m/AAL': series('AAL', [10, 10.5], '5m') } },
    extra: [], live: {}, stocks: {}, rows: [], hl: () => [],
  };
  const cat = (site) => site === w.main
    ? { gz: 1, live: w.live, stocks: w.stocks, shards: [{ base: DSITE }], symbols: [{ symbol: 'SPY', tfs: ['1d'], tier: 1 }, { symbol: 'AAL', tfs: ['1h'], tier: 3 }, ...w.rows, ...w.extra.map((s) => ({ symbol: s, tfs: ['1d'], tier: 2 }))], file: Object.fromEntries(['SPY', 'AAL', ...w.rows.map((r) => r.symbol), ...w.extra].map((s) => [s, s])) }
    : { gz: 1, symbols: [{ symbol: 'AAL', tfs: ['5m', '1d'], tier: 3 }], file: { AAL: 'AAL' } };
  const json = (v) => ({ ok: true, status: 200, json: async () => v, arrayBuffer: async () => new TextEncoder().encode(JSON.stringify(v)).buffer });
  const miss = (status = 404) => ({ ok: false, status, json: async () => { throw new Error('no body'); }, arrayBuffer: async () => new ArrayBuffer(0) });
  w.fetch = async (url, opts) => {
    if (String(url) === 'https://api.hyperliquid.xyz/info') { const q = JSON.parse(opts.body).req; w.log.push(`HL:${q.coin}:${q.startTime / 1000}`); return json(w.hl(q).filter((c) => c.t >= q.startTime && c.t <= q.endTime)); } // the live market's candles
    const u = String(url), isData = u.startsWith(DSITE), site = isData ? w.data : w.main, path = (isData ? u.slice(DSITE.length) : u).split('?')[0];
    w.log.push((isData ? 'D:' : 'M:') + path);
    if (!(isData ? w.dataUp : w.mainUp)) throw new TypeError('Failed to fetch');
    if (path === 'data/stamp.json') return json({ generated: site.gen, catalog: 'c' + (isData ? 'd' : 'm') + w.extra.length });
    if (path === 'data/catalog.json') return json(cat(site));
    if (path === 'data/pack.json') return json({ generated: w.main.gen, s: { SPY: { d0: 1, dd: [], c: [3], dv: 9 } } });
    if (path === 'data/pack-broad.json') return isData && !w.packBroadFails ? json({ generated: w.data.gen, s: { AAL: { d0: 1, dd: [], c: [12], dv: 4 } } }) : miss(isData ? 503 : 404);
    const m = /^data\/(\w+)\/(.+)\.json\.gz$/.exec(path), f = m && site.files[`${m[1]}/${decodeURIComponent(m[2])}`];
    if (m && !f && w.extra.includes(m[2]) && m[1] === '1d' && !isData) { const b = gzipSync(JSON.stringify(series(m[2], [1, 2]))); return { ok: true, status: 200, arrayBuffer: async () => b.buffer.slice(b.byteOffset, b.byteOffset + b.length) }; }
    if (!f) return miss();
    const b = gzipSync(JSON.stringify(f));
    return { ok: true, status: 200, arrayBuffer: async () => b.buffer.slice(b.byteOffset, b.byteOffset + b.length) };
  };
  return w;
}
const realFetch = globalThis.fetch;
try {
  // 1. both sites up; then each rebuilds on its own
  {
    const w = world(); globalThis.fetch = w.fetch;
    const S = await import('../web/js/static.js?scenario=rebuilds');
    await S.init();
    check('two sites: a symbol\'s timeframes are read from whichever site has them', S.tfs('AAL').join() === '5m,1h,1d' && (await S.bars('AAL', '1d', false)).c.join() === '10,11,12' && (await S.bars('AAL', '1h', false)).c.join() === '7,8' && w.log.includes('D:data/1d/AAL.json.gz') && w.log.includes('M:data/1h/AAL.json.gz'));
    // the data site publishes a new build; the main site has not
    w.data.gen = 600; w.data.files['1d/AAL'] = series('AAL', [10, 11, 12, 13]);
    await S.init();
    check('a file on the data site is read again when the data site rebuilds, without waiting for the main site', (await S.bars('AAL', '1d', false)).c.join() === '10,11,12,13');
    const before = w.log.filter((x) => x === 'D:data/1d/AAL.json.gz').length;
    w.main.gen = 1100; w.main.files['1d/SPY'] = series('SPY', [1, 2, 3, 4]);
    await S.init();
    check('and is not read again when only the main site rebuilds; the main site\'s own file is', (await S.bars('AAL', '1d', false)).c.length === 4 && w.log.filter((x) => x === 'D:data/1d/AAL.json.gz').length === before && (await S.bars('SPY', '1d', false)).c.join() === '1,2,3,4');
    // the Markets summary: what it is made of must show in its key
    const p1 = await S.pack(true);
    w.data.gen = 700; await S.init(); const p2 = await S.pack(true);
    w.packBroadFails = true; w.data.gen = 800; await S.init(); const p3 = await S.pack(true);
    w.packBroadFails = false; const p4 = await S.pack(true);
    check('Markets summary: its key changes when the data site rebuilds though the main build time does not', p1.s.AAL && p1.generated === p2.generated && p1.key !== p2.key && !p1.partial);
    check('Markets summary: a part that cannot be read is marked, and reading it later gives a different key', p3.partial === true && !p3.s.AAL && /x/.test(p3.key) && p4.s.AAL && !p4.partial && p4.key !== p3.key && (await S.pack(false)).key === undefined);
  }
  // 2. the data site cannot be read when the page opens
  {
    const w = world(); w.dataUp = false; globalThis.fetch = w.fetch;
    const warn = console.warn; console.warn = () => {};
    const S = await import('../web/js/static.js?scenario=down');
    await S.init();
    { const mine = await S.bars('SPY', '1d', true); mine.c[mine.c.length - 1] = 999; mine.t.push(mine.t[mine.t.length - 1] + 86400); mine.c.push(999);
      check('a chart\'s series is its own: what pushed quotes write into it never reaches the kept file', (await S.bars('SPY', '1d', false)).c.join() === '1,2,3' && (await S.bars('SPY', '1d', true)).c.join() === '1,2,3'); }
    let err = null; try { await S.bars('AAL', '1d', false); } catch (e) { err = e; }
    check('data site down: everything on the main site still works', (await S.bars('SPY', '1d', false)).c.join() === '1,2,3' && S.tfs('AAL').join() === '1h' && (await S.bars('AAL', '1h', false)).c.join() === '7,8');
    check('data site down: a timeframe kept there is refused with the real reason, not "this symbol only has ..."', err && err.code === 'down' && /second site that cannot be read/.test(err.message));
    let err2 = null; try { await S.bars('SPY', '5m', false); } catch (e) { err2 = e; }
    check('data site down: a main-site symbol missing a timeframe still says so plainly (the chart falls back to daily on that)', err2 && err2.code === 'tf');
    w.dataUp = true; await S.init();
    check('data site back: its timeframes return', S.tfs('AAL').join() === '5m,1h,1d' && (await S.bars('AAL', '1d', false)).c.join() === '10,11,12');
    // read once, then down: a file there fails with the same plain reason
    w.dataUp = false; w.data.gen = 900; await S.init();
    let err3 = null; try { await S.bars('AAL', '5m', false); } catch (e) { err3 = e; }
    console.warn = warn;
    check('data site down after it was read: its files fail with the same reason, not a bare network error', err3 && err3.code === 'down');
  }
  // 3. a scan of everything must not keep every series in memory
  {
    const w = world(); w.extra = Array.from({ length: 900 }, (_, i) => 'X' + i); globalThis.fetch = w.fetch;
    const S = await import('../web/js/static.js?scenario=memory');
    await S.init();
    const r = await S.batch(w.extra, '1d', 0, false);
    check('memory: after reading 900 series the page keeps at most 600 decoded ones, and can still read any of them', Object.keys(r.bars).length === 900 && S.cachedSeries() <= 600 && S.cachedSeries() >= 500 && (await S.bars('X3', '1d', false)).c.join() === '1,2');
  }
  // the live fill on the shared page (static.js: addLive), at a fixed time; 2026-11-17 is a Tuesday in EST
  {
    const W = (h, m = 0) => Date.UTC(2026, 10, 17, h, m) / 1000, U = (wall) => wall + 5 * 3600; // exchange wall-clock seconds, and back to UTC
    const fut = (ts, closes, asof, tf = '5m') => ({ symbol: 'NQ=F', tf, t: ts, o: closes, h: closes.map((c) => c + 1), l: closes.map((c) => c - 1), c: closes, v: ts.map(() => 10), meta: { tz: 'America/New_York', type: 'FUTURE', asof }, fetched: 1 });
    const candles = (from, n, f) => Array.from({ length: n }, (_, k) => { const [o, h, l, c] = f(k); return { t: (from + 60 * k) * 1000, o: String(o), h: String(h), l: String(l), c: String(c), v: '1' }; });
    const realNow = Date.now, warn = console.warn;
    const page = async (name, setup, now) => { const w = world(); setup(w); globalThis.fetch = w.fetch; Date.now = () => now * 1000; const S = await import('../web/js/static.js?scenario=' + name); await S.init(); return [S, w]; };
    const hl = (w) => w.log.filter((x) => x.startsWith('HL:'));
    console.warn = () => {};
    try {
      // a future minutes after its 17:00 close: the delayed feed is still short of it, so the estimate stays
      const late = (w) => { w.live = { 'NQ=F': 'xyz:XYZ100' }; w.rows = [{ symbol: 'NQ=F', tfs: ['5m'], tier: 1 }]; w.main.files['5m/NQ=F'] = fut([W(16, 40), W(16, 45), W(16, 50)], [20000, 20000, 20000], U(W(16, 54)) + 30);
        w.hl = () => candles(U(W(16, 0)), 100, (k) => [20100 + k, 20101 + k, 20099 + k, 20101 + k]).filter((c) => c.t <= Date.now()); };
      const res = [];
      for (const [name, now] of [['close-1', U(W(16, 59))], ['close0', U(W(17, 0))], ['close5', U(W(17, 5))], ['close9', U(W(17, 9))]]) { const [S] = await page(name, late, now); res.push(await S.bars('NQ=F', '5m')); }
      check('futures, minutes after the 17:00 close: the estimate bar of 16:55 stays on the chart, and nothing is estimated inside the break',
        res.every((r) => r.live && r.t[r.t.length - 1] === W(16, 55)) && res[2].c[res[2].c.length - 1] === res[1].c[res[1].c.length - 1] && res[2].c[res[2].c.length - 1] > 20000, JSON.stringify(res.map((r) => [(r.t[r.t.length - 1] - W(16, 50)) / 60, r.c[r.c.length - 1], !!r.live])));
      // a snapshot published after the lag has run out, with the whole session in it (last trade 16:59:59)
      const full = (w) => { late(w); w.main.files['5m/NQ=F'] = fut([W(16, 45), W(16, 50), W(16, 55)], [20000, 20000, 20000], U(W(17, 0)) - 1); };
      const [S2, w2] = await page('close25', full, U(W(17, 25))), r2 = await S2.bars('NQ=F', '5m');
      const [S3, w3] = await page('weekend', late, U(W(12, 0)) + 4 * 86400), r3 = await S3.bars('NQ=F', '5m'); // Saturday noon
      const [S3b] = await page('close5-full', full, U(W(17, 5))), r3b = await S3b.bars('NQ=F', '5m');
      check('futures: once the feed has caught up, and at the weekend, the live market is not asked at all', !r2.live && r2.t.length === 3 && hl(w2).length === 0 && !r3.live && hl(w3).length === 0 && !r3b.live && r3b.t.length === 3, JSON.stringify([hl(w2), hl(w3), !!r3b.live]));
      // the published snapshot is rebuilt every quarter of an hour or so: one read at 17:04 is still short of the close when the lag runs out
      const gap = [];
      for (const [name, now] of [['close19', U(W(17, 19))], ['close25-short', U(W(17, 25))], ['close40', U(W(17, 40))], ['reopen', U(W(18, 30))]]) { const [S, w] = await page(name, (x) => { late(x); x.hl = () => candles(U(W(16, 0)), 160, (k) => [20100 + k, 20101 + k, 20099 + k, 20101 + k]).filter((c) => c.t <= Date.now()); }, now); gap.push([await S.bars('NQ=F', '5m'), hl(w).length]); }
      check('futures, a snapshot still short of the close after the lag has run out: the 16:55 estimate stays until a snapshot that reaches the close is read, the same one at 17:19, 17:25 and 17:40',
        gap.slice(0, 3).every(([r, n]) => r.live && r.live.kind === 'fill' && n > 0 && r.t.length === 4 && r.t[3] === W(16, 55) && r.c[3] === gap[0][0].c[3]) && gap[0][0].c[3] > 20000, JSON.stringify(gap.map(([r, n]) => [(r.t[r.t.length - 1] - W(16, 50)) / 60, r.c[r.c.length - 1], !!r.live, n])));
      check('futures, the same snapshot once the evening session has opened: filled on from its last print, across the break and with nothing inside it',
        gap[3][0].live && gap[3][0].t.slice(3).join() === [W(16, 55), W(18, 0), W(18, 5), W(18, 10), W(18, 15), W(18, 20), W(18, 25), W(18, 30)].join(), JSON.stringify(gap[3][0].t.slice(3).map((t) => (t - W(17, 0)) / 60)));
      const fri = (w) => { late(w); w.main.files['5m/NQ=F'] = fut([W(16, 40), W(16, 45), W(16, 50)].map((t) => t + 3 * 86400), [20000, 20000, 20000], U(W(16, 54)) + 30 + 3 * 86400);
        w.hl = () => candles(U(W(16, 0)) + 3 * 86400, 100, (k) => [20100 + k, 20101 + k, 20099 + k, 20101 + k]); };
      const [S3c] = await page('weekend-short', fri, U(W(12, 0)) + 4 * 86400), r3c = await S3c.bars('NQ=F', '5m');
      check('futures, Saturday, a snapshot short of Friday\'s close: the last minutes of the week are still on the chart', r3c.live && r3c.t.length === 4 && r3c.t[3] === W(16, 55) + 3 * 86400 && r3c.c[3] > 20000, JSON.stringify([r3c.t.length, !!r3c.live]));
      // the same rule for hourly bars built from minutes (mergeMinutes): an old copy of the hourly series under current minutes
      { const S = await import('../web/js/static.js'), M0 = W(9, 30) - 86400, c16 = W(16, 0);
        const hs = { symbol: 'NVDA', tf: '1h', t: Array.from({ length: 7 }, (_, i) => M0 + 3600 * i), o: Array(7).fill(100), h: Array(7).fill(100.5), l: Array(7).fill(99.5), c: Array(7).fill(100), v: Array(7).fill(1000), meta: { tz: 'America/New_York', type: 'EQUITY' }, fetched: 1 };
        const rows = [...Array.from({ length: 30 }, (_, i) => [W(9, 0) + 60 * i, 101, 101.1, 100.9, 101, 10]), ...Array.from({ length: 390 }, (_, i) => [W(9, 30) + 60 * i, 105, 105.1, 104.9, 105, 1000]), ...Array.from({ length: 10 }, (_, i) => [c16 + 60 * i, 106, 106.1, 105.9, 106, 10])];
        const ext = Object.fromEntries('tohlcv'.split('').map((key, i) => [key, rows.map((r) => r[i])]));
        const o = S.spliceExt(hs, ext, [], '1h', null, U(W(16, 12)));
        check('an old hourly copy under current minutes: the next session\'s bars start at 09:30 ... 15:30, the pre-market before and the after-hours after in bars of their own',
          o.t.slice(7).join() === [W(9, 0), ...Array.from({ length: 7 }, (_, i) => W(9, 30) + 3600 * i), c16].join() && o.v.slice(7).join() === [300, 60000, 60000, 60000, 60000, 60000, 60000, 30000, 100].join() && o.l[8] === 104.9, JSON.stringify([o.t.slice(7).map((t) => (t - c16) / 3600), o.v.slice(7)])); }
      // a 1-minute file that ends long before the chart's own bars (an older copy): its anchor is not used
      const old = (w) => { w.live = { 'NQ=F': 'xyz:XYZ100' }; w.rows = [{ symbol: 'NQ=F', tfs: ['1m', '5m'], tier: 1 }];
        w.main.files['5m/NQ=F'] = fut([W(13, 50), W(13, 55), W(14, 0)], [20000, 20000, 20000], U(W(14, 4)) + 10);
        w.main.files['1m/NQ=F'] = fut([W(12, 27), W(12, 28), W(12, 29)], [20000, 20000, 20000], U(W(12, 30)) + 30, '1m');
        w.hl = () => candles(U(W(12, 20)), 115, (k) => [20100, 20100, k >= 20 && k < 30 ? 19800 : 20095, 20100]); }; // a dip from 12:40 to 12:50
      const [S4, w4] = await page('old-anchor', old, U(W(14, 14))), r4 = await S4.bars('NQ=F', '5m');
      check('an old 1-minute copy: the 14:00 bar keeps its low, the fill starts at the chart\'s own last print, and two hours of the live market are not asked for',
        r4.live && r4.live.anchor === W(14, 4) + 10 && Math.min(...r4.l) >= 19990 && r4.t[2] === W(14, 0) && hl(w4).every((x) => Number(x.split(':').pop()) >= U(W(13, 0))), JSON.stringify([r4.l.slice(0, 3), r4.live && r4.live.anchor, hl(w4)]));
      // the Russell future on its fund's published prints: the session's minutes and those after the close are two files
      const etf = (sym, tf, t, c, fetched) => ({ symbol: sym, tf, t, o: c, h: c, l: c, c, v: t.map(() => 1), meta: { tz: 'America/New_York', type: 'ETF' }, fetched });
      const small = (at0) => (w) => { w.live = { 'RTY=F': 'yh:IWM' }; w.rows = [{ symbol: 'RTY=F', tfs: ['5m'], tier: 1 }, { symbol: 'IWM', tfs: ['1m', 'x1m'], tier: 1 }];
        w.main.files['5m/RTY=F'] = { ...fut([at0 - 600, at0 - 300, at0], [2100, 2100, 2100], U(at0 + 240) + 10), symbol: 'RTY=F' };
        const mins = Array.from({ length: 40 }, (_, k) => at0 - 1500 + 60 * k), px = mins.map((t) => (t < at0 + 300 ? 210 : 212.1)), cut = mins.findIndex((t) => t >= W(16, 0)), k = cut < 0 ? 40 : cut;
        w.main.files['1m/IWM'] = etf('IWM', '1m', mins.slice(0, k), px.slice(0, k), U(at0 + 840) - 20); w.main.files['x1m/IWM'] = etf('IWM', 'x1m', mins.slice(k), px.slice(k), U(at0 + 840)); };
      const [S7, w7] = await page('fund', small(W(11, 0)), U(W(11, 50))), r7 = await S7.bars('RTY=F', '5m');
      check('a Russell future on the shared page: filled from its fund\'s published prints to the time of the build, without asking Hyperliquid',
        r7.live && r7.live.src === 'yh:IWM' && r7.t[r7.t.length - 1] === W(11, 10) && Math.abs(r7.c[r7.c.length - 1] - 2121) < 1e-6 && hl(w7).length === 0 && r7.live.asof === U(W(11, 14)) - 20 && r7.live.anchorAge === 46 * 60 - 10, JSON.stringify([r7.t.slice(3).map((t) => (t - W(11, 0)) / 60), r7.live]));
      const [S8] = await page('fund-after', small(W(15, 55)), U(W(16, 12))), r8 = await S8.bars('RTY=F', '5m');
      check('... after 16:00 from the prints after the close, joined to the session\'s', r8.live && r8.t[r8.t.length - 1] === W(16, 5) && Math.abs(r8.c[r8.c.length - 1] - 2121) < 1e-6, JSON.stringify([r8.t.slice(3).map((t) => (t - W(15, 55)) / 60), r8.live && r8.live.price]));
      // Friday 16:59 and the fund's prints up to 19:59, seen on Sunday evening: the future trades again, the fund does not
      const week = (d, n = 195) => (w) => { const F = W(16, 55) + d * 86400, mins = Array.from({ length: n }, (_, k) => F - 600 + 60 * k); // (n: up to 19:59)
        w.live = { 'RTY=F': 'yh:IWM' }; w.rows = [{ symbol: 'RTY=F', tfs: ['5m'], tier: 1 }, { symbol: 'IWM', tfs: ['1m', 'x1m'], tier: 1 }];
        w.main.files['5m/RTY=F'] = { ...fut([F - 600, F - 300, F], [2100, 2100, 2100], U(F + 210)), symbol: 'RTY=F', fetched: U(F + 4 * 3600) }; // (its last trade 16:58:30: the fund has a minute more)
        w.main.files['1m/IWM'] = etf('IWM', '1m', [], [], U(F + 4 * 3600)); w.main.files['x1m/IWM'] = etf('IWM', 'x1m', mins, mins.map((t) => (t < F + 300 ? 210 : 212.1)), U(F + 3 * 3600 + 600)); };
      const sun = []; for (const m of [66, 180]) { const [S] = await page('fund-sunday' + m, week(3), U(W(16, 55) + 5 * 86400 + m * 60)); sun.push(await S.bars('RTY=F', '5m')); }
      check('... Friday\'s last print of the fund is no estimate on Sunday evening, when the future trades again and the fund does not', sun.every((r) => !r.live && r.t.length === 3 && r.c[2] === 2100), JSON.stringify(sun.map((r) => r.live && r.live.price)));
      const [S8b] = await page('fund-evening', week(1, 90), U(W(16, 55) + 86400 + 80 * 60)), r8b = await S8b.bars('RTY=F', '5m');
      check('... on a weekday evening its prints after 18:00 are', r8b.live && r8b.t[r8b.t.length - 1] === W(18, 10) + 86400 && Math.abs(r8b.c[r8b.c.length - 1] - 2121) < 1e-6, JSON.stringify([r8b.t.length, r8b.live]));
      // ... in the first minutes after the open: the delayed future still ends before it, where the session's file has nothing of today
      const open = (lead) => (w) => { w.live = { 'RTY=F': 'yh:IWM' }; w.rows = [{ symbol: 'RTY=F', tfs: ['5m'], tier: 1 }, { symbol: 'IWM', tfs: ['1m', 'x1m', '5m'], tier: 1 }];
        w.main.files['5m/RTY=F'] = { ...fut([W(9, 10), W(9, 15), W(9, 20)], [2100, 2100, 2100], U(W(9, 21)) + 10), symbol: 'RTY=F' };
        const yday = Array.from({ length: 10 }, (_, k) => W(15, 50) - 86400 + 60 * k), pre = Array.from({ length: 30 }, (_, k) => W(9, 0) + 60 * k);
        w.main.files['1m/IWM'] = etf('IWM', '1m', [...yday, W(9, 30), W(9, 31)], [...yday.map(() => 208), 212.1, 212.1], U(W(9, 32)));
        w.main.files['x1m/IWM'] = lead ? etf('IWM', 'x1m', pre, pre.map((t) => (t < W(9, 25) ? 210 : 212.1)), U(W(9, 32))) : etf('IWM', 'x1m', [], [], U(W(9, 32))); };
      const [S9] = await page('fund-open', open(true), U(W(9, 40))), r9 = await S9.bars('RTY=F', '5m');
      check('... and from the half hour before the open, which the build keeps for it, until the future\'s own bars have caught up', r9.live && r9.t.slice(2).join() === [W(9, 20), W(9, 25), W(9, 30)].join() && r9.c[2] === 2100 && Math.abs(r9.c[4] - 2121) < 1e-6, JSON.stringify([r9.t.map((t) => (t - W(9, 0)) / 60), r9.c]));
      const [S10] = await page('fund-open-without', open(false), U(W(9, 40))), r10 = await S10.bars('RTY=F', '5m');
      check('... (without it the only price to scale from is yesterday\'s)', !r10.live || Math.abs(r10.c[r10.c.length - 1] - 2121) > 1, JSON.stringify([r10.t.length, r10.c]));
      // the fund's own chart does not show that half hour
      const own = (w) => { w.rows = [{ symbol: 'IWM', tfs: ['5m', 'x1m'], tier: 1 }]; w.main.files['5m/IWM'] = etf('IWM', '5m', [W(15, 50), W(15, 55)], [212, 212], U(W(16, 5)));
        w.main.files['x1m/IWM'] = etf('IWM', 'x1m', [W(9, 0), W(9, 29), W(16, 1), W(16, 6)], [205, 206, 213, 214], U(W(16, 7))); };
      const [S11] = await page('fund-own', own, U(W(16, 12))), r11 = await S11.bars('IWM', '5m');
      check('... which the fund\'s own chart after the close leaves out', r11.t.join() === [W(15, 50), W(15, 55), W(16, 0), W(16, 5)].join() && r11.c.join() === '212,212,213,214' && Math.min(...r11.l) === 212, JSON.stringify([r11.t.map((t) => (t - W(16, 0)) / 60), r11.c]));
      const j = S11.joinMinutes(etf('A', '1m', [100, 400], [1, 2]), etf('A', 'x1m', [40, 100, 460], [7, 8, 9]));
      check('two files of minutes are joined by time, the session\'s own first', j.t.join() === '40,100,400,460' && j.c.join() === '7,1,2,9' && j.v.length === 4);
      // CME's bitcoin future at the weekend: 2026-11-20 is a Friday
      const btc = (tf, ts, closes, asof, read) => (w) => { w.live = { 'BTC=F': 'BTC' }; w.rows = [{ symbol: 'BTC=F', tfs: [tf], tier: 1 }]; w.main.files[tf + '/BTC=F'] = { ...fut(ts, closes, asof, tf), symbol: 'BTC=F', fetched: read };
        w.hl = (q) => candles(q.startTime / 1000, 5000, (k) => [90000 + k, 90001 + k, 89999 + k, 90000 + k]).filter((c) => c.t <= Date.now()); };
      const FRI = W(0) + 3 * 86400, SAT = FRI + 86400, SUN = SAT + 86400, MON = SUN + 86400, late5 = [FRI + 85200, FRI + 85500]; // bars of 23:40 and 23:45
      const [T1, v1] = await page('btc-sat', btc('5m', late5, [90000, 90000], U(FRI + 85600), U(SAT + 41000)), U(SAT + 43200)), b1 = await T1.bars('BTC=F', '5m');
      const [T2] = await page('btc-sat-early', btc('5m', late5, [90000, 90000], U(FRI + 85600), U(FRI + 86100)), U(SAT + 43200)), b2 = await T2.bars('BTC=F', '5m');
      check('bitcoin future, Saturday: a copy read after the feed had stopped is all there is, however early a thin market\'s last trade', !b1.live && b1.t.length === 2 && hl(v1).length === 0, JSON.stringify([b1.t.length, !!b1.live, hl(v1)]));
      check('... one read before that is filled to the end of Friday', b2.live && b2.t.join() === [...late5, FRI + 85800, FRI + 86100].join(), JSON.stringify(b2.t.map((t) => (t - FRI) / 60)));
      const [T3] = await page('btc-sun', btc('1d', [W(0) + 2 * 86400, MON], [89000, 90500], U(SUN + 14 * 3600 - 300), U(SUN + 14 * 3600)), U(SUN + 14 * 3600 + 300)), b3 = await T3.bars('BTC=F', '1d');
      check('... on Sunday it is open, and its trades are in Monday\'s bar', b3.live && b3.live.partial && b3.t.join() === [W(0) + 2 * 86400, MON].join() && b3.c[1] !== 90500, JSON.stringify([b3.t.map((t) => (t - FRI) / 86400), b3.c]));
      const [T4] = await page('btc-sun-eve', btc('1d', [W(0) + 2 * 86400, MON], [89000, 90500], U(SUN + 18 * 3600 - 300), U(SUN + 18 * 3600)), U(SUN + 18 * 3600 + 300)), b4 = await T4.bars('BTC=F', '1d');
      check('... as they still are after 18:00', b4.live && b4.t.length === 2 && b4.t[1] === MON, JSON.stringify(b4.t.map((t) => (t - FRI) / 86400)));
      // an hourly stock chart after the close: the provider's last hourly bar starts at 15:30 and holds half an hour
      const hourly = (prints) => (w) => { w.stocks = { NVDA: 'xyz:NVDA' }; w.rows = [{ symbol: 'NVDA', tfs: ['1h', 'x1m'], tier: 1 }];
        w.main.files['1h/NVDA'] = { symbol: 'NVDA', tf: '1h', t: [W(14, 30), W(15, 30)], o: [99.5, 99.8], h: [100, 100.2], l: [99.4, 99.7], c: [99.8, 100], v: [500, 900], meta: { tz: 'America/New_York', type: 'EQUITY' }, fetched: 1 };
        w.main.files['x1m/NVDA'] = { symbol: 'NVDA', tf: 'x1m', t: prints.map((p) => p[0]), o: prints.map((p) => p[1]), h: prints.map((p) => p[2]), l: prints.map((p) => p[3]), c: prints.map((p) => p[4]), v: prints.map((p) => p[5]), meta: { tz: 'America/New_York', type: 'EQUITY' }, fetched: 1 };
        w.hl = () => candles(U(W(13, 0)), 230, (k) => (k < 185 ? [200, 200, 200, 200] : [220, 220, 220, 220])); }; // the proxy rises 10% at 16:05
      const [S5] = await page('hourly', hourly([[W(16, 0), 100.5, 100.6, 100.4, 100.5, 50000], [W(16, 5), 104, 112.1, 104, 112, 100000], [W(16, 20), 108, 108.1, 107.9, 108, 55000], [W(16, 31), 108, 108.1, 107.9, 108, 100000]]), U(W(16, 47))), r5 = await S5.bars('NVDA', '1h');
      check('hourly stock chart after the close: the prints from 16:00 to 16:30 are on it, in a bar that starts at 16:00', r5.t.join() === [W(14, 30), W(15, 30), W(16, 0)].join() && r5.h[2] === 112.1 && r5.v[2] === 305000 && r5.h[1] === 100.2 && r5.live.from === W(16, 0), JSON.stringify([r5.t.map((t) => (t - W(16, 0)) / 60), r5.h, r5.v]));
      const [S6] = await page('hourly-est', hourly([]), U(W(16, 30))), r6 = await S6.bars('NVDA', '1h');
      check('hourly stock chart, no prints: the estimate is scaled from the proxy at the close (16:00), not half an hour after it', r6.live && Math.abs(r6.live.price - 110) < 1e-6 && r6.t[2] === W(16, 0), JSON.stringify(r6.live));
      // the minutes after a close, on files read at 15:45: the close is what the stand-in made of the last quarter of an hour, the same on every timeframe
      const quarter = (over = {}, minutes = 90) => (w) => { w.stocks = { NVDA: 'xyz:NVDA' }; w.rows = [{ symbol: 'NVDA', tfs: ['1m', '5m', '1h', '1d', 'x1m'], tier: 1 }];
        const file = (tf, t, c) => { w.main.files[tf + '/NVDA'] = { symbol: 'NVDA', tf, t, o: c, h: c, l: c, c, v: t.map(() => 1), meta: { tz: 'America/New_York', type: 'EQUITY', asof: U(W(15, 45)) - 2, last: 100, ...over }, fetched: U(W(15, 45)) }; }, flat = (t) => file(...t, t[1].map(() => 100));
        flat(['1m', Array.from({ length: 30 }, (_, k) => W(15, 15) + 60 * k)]); flat(['5m', [W(15, 30), W(15, 35), W(15, 40)]]); flat(['1h', [W(13, 30), W(14, 30), W(15, 30)]]); file('1d', [W(0) - 86400, W(0)], [98, 100]);
        w.main.files['x1m/NVDA'] = { symbol: 'NVDA', tf: 'x1m', t: [], o: [], h: [], l: [], c: [], v: [], meta: { tz: 'America/New_York', type: 'EQUITY' }, fetched: U(W(15, 45)) };
        w.hl = () => candles(U(W(15, 0)), minutes, (k) => { const p = k < 45 ? 200 : k < 60 ? 202 : 204; return [p, p, p, p]; }).filter((c) => c.t <= Date.now()); }; // up 1% at 15:45, another 1% at 16:00
      const after = async (name, now, ...o) => { const [S] = await page(name, quarter(...o), now), out = {}; for (const tf of ['1m', '5m', '15m', '1h', '1d']) out[tf] = await S.bars('NVDA', tf); return out; };
      const at4 = await after('to-close', U(W(16, 4)) + 30), e4 = Object.values(at4), last = (r) => r.c[r.c.length - 1];
      check('four minutes after the close, on files of 15:45: every timeframe has the same close, the same price now and the same change', e4.every((r) => r.live && r.live.kind === 'ext' && r.live.isEst && Math.abs(r.live.base - 101) < 1e-6 && Math.abs(r.live.price - 102) < 1e-6), JSON.stringify(e4.map((r) => r.live && [r.live.base, r.live.price])));
      check('... the day ends at that close, the bars between are there, marked as estimates, and it says where the files ended', last(at4['1d']) === 101 && at4['5m'].t.slice(2).join() === [40, 45, 50, 55, 60].map((m) => W(15, m)).join() && at4['5m'].c.slice(2).join() === '100,101,101,101,102' && at4['1h'].t.slice(2).join() === [W(15, 30), W(16, 0)].join() && at4['1h'].c.slice(2).join() === '101,102'
        && at4['5m'].live.est[0][0] === W(15, 45) && e4.every((r) => r.live.short === W(15, 44)), JSON.stringify([at4['5m'].t.slice(2).map((t) => (t - W(15, 0)) / 60), at4['5m'].c, at4['1h'].c, at4['5m'].live, e4.map((r) => r.live.short - W(15, 0))]));
      const at0 = await after('to-close-0', U(W(16, 1)) + 5, {}, 60);
      check('... until something has traded after the bell, a chart is what it was in the session', Object.values(at0).every((r) => r.live && r.live.kind === 'fill' && Math.abs(last(r) - 101) < 1e-6), JSON.stringify(Object.values(at0).map((r) => r.live && [r.live.kind, last(r)])));
      const whole = await after('to-close-whole', U(W(16, 4)) + 30, { asof: U(W(16, 0)) + 1, last: 100.4 });
      check('... files that have the close keep it', whole['5m'].live.base === 100.4 && whole['1d'].live.base === 100 && Object.values(whole).every((r) => !('short' in r.live)), JSON.stringify(Object.values(whole).map((r) => r.live && [r.live.base, r.live.price, r.live.short])));
    } finally { Date.now = realNow; console.warn = warn; }
  }
  // world markets keep their own hours
  {
    const S = await import('../web/js/static.js');
    const at = (iso) => Date.parse(iso) / 1000;
    check('market hours: Tokyo, London and Sydney by their own clocks; US symbols with a dot or dash are still New York',
      S.sessionOpen('7203.T', at('2026-11-17T01:00:00Z'), 0) && !S.sessionOpen('7203.T', at('2026-11-16T15:30:00Z'), 0) && S.sessionOpen('SPY', at('2026-11-16T15:30:00Z'), 0)
      && S.sessionOpen('HSBA.L', at('2026-11-17T09:00:00Z'), 0) && !S.sessionOpen('HSBA.L', at('2026-11-21T09:00:00Z'), 0) && S.sessionOpen('BHP.AX', at('2026-11-16T23:30:00Z'), 0)
      && S.sessionOpen('^N225', at('2026-11-17T06:20:00Z'), 0) && !S.sessionOpen('^N225', at('2026-11-17T07:00:00Z'), 0)
      && S.worldSession('BRK-B') === null && S.worldSession('DX-Y.NYB') === null && S.worldSession('ADDT-B.ST')[0] === 'Europe/Stockholm');
  }
} finally { globalThis.fetch = realFetch; }
done('sites');
