// node tests/status.mjs — the line at the top right (web/js/status.js): what it says of a chart's newest price in
// each state a chart can be in. Fixed times, no network.
import { feedStatus } from '../web/js/status.js';
import { check, done } from './fixture.mjs';

const D = 86400, day = (m, d) => Date.UTC(2026, m - 1, d) / 1000, at = (m, d, h, mi = 0, s = 0) => day(m, d) + (h + 5) * 3600 + mi * 60 + s; // New York time, in winter
const bars = (symbol, tf, last, meta, o = {}) => ({ symbol, tf, t: [last - 300, last], o: [99, 100], h: [99, 100], l: [99, 100], c: [99, 100], v: [1, 1], meta: { tz: 'America/New_York', type: 'EQUITY', open: true, ...meta }, ...o });
const all = () => true, none = () => false, says = (name, b, now, text, o = {}) => { const s = feedStatus(b, o.up || none, now); check(name, s.text === text && s.live === !!o.live && s.late === !!o.late, JSON.stringify(s)); };
const wall = (m, d, h, mi = 0) => day(m, d) + h * 3600 + mi * 60, NOW = at(12, 8, 11, 3, 40); // a Tuesday

// ── a stock ──
says('a stock in its session, on its own prints', bars('KO', '5m', wall(12, 8, 11), { asof: NOW - 2 }, { tick: NOW - 2 }), NOW, 'KO · streaming · latest bar Dec 8 11:00 (4 min ago)', { up: all });
says('... polled, on a feed that runs a quarter of an hour late', bars('KO', '5m', wall(12, 8, 10, 45), { asof: NOW - 900 }), NOW, 'KO · latest bar Dec 8 10:45 (19 min ago) · feed runs 15 min behind');
says('... when no bar has come for longer than that explains', bars('KO', '5m', wall(12, 8, 10, 15), { asof: NOW - 900 }), NOW, 'KO · latest bar Dec 8 10:15 (49 min ago) · feed runs 15 min behind', { late: true });
says('... when the provider does not answer', bars('KO', '1d', day(12, 8), { asof: NOW - 60 }, { stale: true }), NOW, 'KO · provider not answering · latest bar Dec 8, 2026');
says('a future that has just reopened: its last trade is from before the break, which says nothing of the feed', bars('NG=F', '1d', day(12, 8), { type: 'FUTURE', asof: at(12, 8, 16, 57, 40) }), at(12, 8, 18, 5), 'NG=F · latest bar Dec 8, 2026');
says('... nor on a copy read then, however long it is shown', bars('NG=F', '1d', day(12, 8), { type: 'FUTURE', asof: at(12, 8, 16, 59, 59), snapshot: at(12, 8, 18, 8) }), at(12, 8, 18, 40), 'NG=F · shared snapshot 32 min old · latest bar Dec 8, 2026');
says('an index that closed a quarter of an hour ago is not behind', bars('^GSPC', '1d', day(12, 8), { type: 'INDEX', asof: at(12, 8, 16) }), at(12, 8, 16, 15), '^GSPC · latest bar Dec 8, 2026');
says('a minute after the open, yesterday\'s last trade says nothing of the feed', bars('KO', '1d', day(12, 7), { asof: at(12, 7, 16) }), at(12, 8, 9, 31), 'KO · latest bar Dec 7, 2026');
says('overnight, an estimate and what it stands on', bars('SPY', '1d', day(12, 7), { open: false }, { live: { kind: 'ext', src: 'xyz:SP500', isEst: true, ratio: 0.1, asof: at(12, 8, 1) - 9, tick: at(12, 8, 1) - 3, price: 101, base: 100, anchorAge: 5 * 3600 } }), at(12, 8, 1),
  'SPY · overnight estimate via SP500 perp (3 s ago, streaming) 101.00 (+1.00% vs close) · last exchange print 5 h ago', { up: all, live: true });
says('... and a print', bars('UNG', '5m', wall(12, 7, 19, 55), { open: false }, { live: { kind: 'ext', src: null, isEst: false, asof: at(12, 8, 1), print: at(12, 8, 1) - 12, price: 99, base: 100, anchorAge: 5 * 3600 } }), at(12, 8, 1),
  'UNG · overnight · last print 12 s ago, streaming 99.00 (-1.00% vs close)', { up: all, live: true });
says('the session\'s own prints on a copy read before it opened: the market is not closed', bars('^GSPC', '1d', day(12, 7), { type: 'INDEX', open: false, asof: at(12, 7, 16) }, { tick: at(12, 8, 9, 31) - 2, now: { price: 101, at: at(12, 8, 9, 31) - 2, est: false } }), at(12, 8, 9, 31),
  '^GSPC · price now 101.00 · streaming · latest bar Dec 7, 2026', { up: all });
says('... and without them', bars('^GSPC', '1d', day(12, 7), { type: 'INDEX', open: false, asof: at(12, 7, 16) }), at(12, 8, 9, 31), '^GSPC · market closed · latest bar Dec 7, 2026', { up: all });
says('on a holiday', bars('KO', '1d', day(12, 24), { open: false, holiday: 'Christmas' }), at(12, 25, 11), 'KO · market closed (Christmas) · latest bar Dec 24, 2026');
says('on a short day, until it closes', bars('KO', '1d', day(12, 24), { early: 780, asof: at(12, 24, 11) }), at(12, 24, 11, 1), 'KO · closes early today, 1:00 pm ET · latest bar Dec 24, 2026');

// ── futures and coins ──
const fill = { kind: 'fill', src: 'xyz:XYZ100', isEst: true, ratio: 1, asof: NOW - 40, tick: NOW - 1, anchor: wall(12, 8, 10, 53), anchorAge: 640 }, fut = { type: 'FUTURE', asof: NOW - 640 };
says('a future on its estimate', bars('NQ=F', '5m', wall(12, 8, 11), fut, { live: fill }), NOW, 'NQ=F · live estimate via XYZ100 (1 s ago, streaming) · exchange data to 10:53', { up: all, live: true });
says('... beside the bars of a shared page that end before it, far from the last print', bars('RTY=F', '1d', day(12, 7), fut, { live: { ...fill, src: 'yh:IWM', anchorAge: 7200 }, now: { price: 101, at: NOW, est: true } }), NOW, 'RTY=F · live estimate 101.00 via IWM (1 s ago) · exchange data to 10:53 · rough: last exchange print 2 h ago', { live: true });
says('... on the day it changes contract', bars('NG=F', '1d', day(12, 8), { ...fut, prev: { t: day(12, 8), c: 3.125 } }), NOW, 'NG=F · new contract: its own previous close was 3.125 · latest bar Dec 8, 2026 · feed runs 11 min behind');
says('a coin on its exchange', bars('BTC-USD', '1m', day(12, 8) + 16 * 3600, { type: 'CRYPTOCURRENCY', tz: 'UTC', asof: NOW - 30 }, { tick: NOW - 1 }), NOW, 'BTC-USD · live from Coinbase (last trade 1 s ago, streaming)', { up: all, live: true });
says('... and without it', bars('BTC-USD', '1d', day(12, 8), { type: 'CRYPTOCURRENCY', tz: 'UTC', asof: NOW - 30 }), NOW, 'BTC-USD · latest bar Dec 8, 2026');
says('a Hyperliquid market', bars('XYZ:GOLD', '1d', day(12, 8), { tz: 'UTC', exchange: 'Hyperliquid' }), NOW, 'XYZ:GOLD · streaming · latest bar Dec 8, 2026', { up: all });

// ── the shared page: the age of its copy is one thing, the delay of the feed another ──
says('a copy six minutes old, of a feed ten minutes late', bars('RTY=F', '5m', wall(12, 8, 10, 45), { ...fut, asof: NOW - 960, snapshot: NOW - 360 }), NOW, 'RTY=F · shared snapshot 6 min old · latest bar Dec 8 10:45 (19 min ago) · feed runs 10 min behind');
says('a copy ten minutes old, of a feed that is on time', bars('EURUSD=X', '1d', day(12, 8), { type: 'CURRENCY', tz: 'Europe/London', asof: NOW - 610, snapshot: NOW - 600 }), NOW, 'EURUSD=X · shared snapshot 10 min old · latest bar Dec 8, 2026');
says('a copy read an hour after the close, the next morning', bars('KO', '1d', day(12, 7), { asof: at(12, 7, 16), snapshot: at(12, 7, 17) }), at(12, 8, 9, 45), 'KO · shared snapshot 17 h old · latest bar Dec 7, 2026');
says('Tokyo on Monday morning, on Sunday\'s copy of Friday\'s close', bars('7203.T', '1d', day(12, 4), { tz: 'Asia/Tokyo', asof: at(12, 4, 1, 30), snapshot: at(12, 6, 11) }, { now: { price: 101, at: at(12, 6, 21, 30) } }), at(12, 6, 21, 45), '7203.T · price now 101.00 · shared snapshot 11 h old · latest bar Dec 4, 2026');
done('status');
