// The line at the top right: what the active chart is actually showing, where its newest price comes from
// and how old it is.
import { fmtPrice, fmtPct, fmtStamp, fmtTime, srcName, wallNow } from './util.js';
import { TF, isIntraday } from './data.js';
import { follows, prints } from './stream.js';
import { feedName } from './coins.js';
import { earlyNote, usPhase } from './calendar.js';
import { sessionOpen } from './static.js';

const span = (s) => (s < 90 ? `${Math.max(0, Math.round(s))} s` : s < 5400 ? `${Math.round(s / 60)} min` : s < 172800 ? `${Math.round(s / 3600)} h` : `${Math.round(s / 86400)} days`);
// How late the feed itself runs (s), by the last trade it knew of when the bars were read; the age of the shared
// page's copy is told apart from it. NaN when that says nothing, because the market shut in between: the copy was
// read after a close, or in the first minutes of a session, when the last trade is still the one before's.
function feedLag(b, nowUtc) {
  const read = b.meta.snapshot || nowUtc;
  for (let u = read; u > b.meta.asof; u -= 600) if (!sessionOpen(b.symbol, u, 0)) return NaN;
  return b.meta.open ? read - b.meta.asof : NaN;
}
// { text, live: its newest price is a live one, late: the market is open and bars are missing that the feed's delay
// does not explain }. `connected(feed)` says whether that line is up. The provider's "last trade" time alone is not
// trusted: for futures it reads ten minutes ago even when no bar of the session has been published yet.
export function feedStatus(b, connected, nowUtc = Date.now() / 1000, nowWall = wallNow(b.meta.tz, nowUtc * 1000)) {
  const n = b.t.length, intr = isIntraday(b.tf), barAge = nowWall - b.t[n - 1], lag = nowUtc - b.meta.asof;
  const parts = [b.symbol], ago = (s) => span(Math.max(0, s)) + ' ago';
  if (b.stale) parts.push('provider not answering');
  const roll = b.tf === '1d' && b.meta.prev;
  if (roll && roll.t === b.t[n - 1]) parts.push(`new contract: its own previous close was ${fmtPrice(roll.c, b.symbol)}`);
  const f = follows(b), streamed = !!f && connected(f.coin) && b.live && b.live.tick > nowUtc - 60;
  const lvAge = (lv) => ago(nowUtc - Math.max(lv.asof, lv.tick || 0)) + (streamed ? ', streaming' : '');
  if (b.live && b.live.kind === 'ext') {
    // a stock outside regular hours: the newest value is a real extended-hours print or an estimate
    const lv = b.live, phase = usPhase(nowWall), age = ago(lv.print ? nowUtc - lv.print : lv.anchorAge);
    const chg = lv.base ? ` ${fmtPrice(lv.price, b.symbol)} (${fmtPct((lv.price / lv.base - 1) * 100)} vs close)` : '';
    if (lv.isEst) parts.push(`${phase} estimate via ${srcName(lv.src)} perp (${lvAge(lv)})${chg}`, `last exchange print ${age}`);
    else parts.push(`${phase} · last print ${age}${lv.print > nowUtc - 60 ? ', streaming' : ''}${chg}`);
    return { text: parts.join(' · '), late: false, live: true };
  }
  if (b.live) {
    // the newest bars are projected from a live market; say so, and say how far the real data reaches
    if (!b.live.isEst) parts.push(`last trade ${ago(nowUtc - Math.max(b.live.print || 0, b.tick || 0))}, streaming`, `bars since ${fmtTime(b.live.anchor)} estimated via ${srcName(b.live.src)} perp`);
    else parts.push(`live estimate${b.now ? ' ' + fmtPrice(b.now.price, b.symbol) : ''} via ${srcName(b.live.src)} (${lvAge(b.live)})`); // (the bars of a shared page can end before the present)
    if (b.live.isEst) parts.push(`exchange data to ${fmtTime(b.live.anchor)}`);
    if (b.live.anchorAge > 1800) parts.push(`rough: last exchange print ${ago(b.live.anchorAge)}`);
    return { text: parts.join(' · '), late: false, live: true };
  }
  // (Yahoo's line stays up on its heartbeat: there, only a quote that reached this chart counts)
  if (f && f.kind === 'spot' && connected(f.coin) && (!f.coin.startsWith('yh:') || b.tick > nowUtc - 300)) {
    parts.push(`live from ${feedName(f.coin)} (last ${f.coin.startsWith('yh:') ? 'quote' : 'trade'} ${ago(nowUtc - Math.max(b.tick || 0, b.meta.asof || 0))}, streaming)`);
    return { text: parts.join(' · '), late: false, live: true };
  }
  if (f && f.kind === 'native' && connected(f.coin)) parts.push('streaming');
  if (b.now) parts.push(`price now ${fmtPrice(b.now.price, b.symbol)}`); // newer than the shared page's bars
  const pr = prints(b), going = !!pr && b.tick > nowUtc - 60 && connected(pr); // real prints pushed by Yahoo
  if (going) parts.push('streaming');
  if (!b.meta.open && !going) parts.push(b.meta.holiday ? `market closed (${b.meta.holiday})` : 'market closed');
  else { const note = earlyNote(b.meta.early, Math.floor((((nowWall % 86400) + 86400) % 86400) / 60)); if (note) parts.push(note); }
  // the shared page's file, taken on with the trades this page has heard since (static.js, taped)
  if (b.filled) parts.push(`${fmtTime(b.filled.from)}–${fmtTime(b.filled.to)} estimated via ${srcName(b.filled.src)} perp, live trades since`);
  else if (b.heard && b.meta.snapshot) parts.push(`live trades since ${fmtTime(b.heard.from)}`);
  else if (b.meta.snapshot) parts.push(`shared snapshot ${span(Math.max(0, nowUtc - b.meta.snapshot))} old`);
  parts.push(intr ? `latest bar ${fmtStamp(b.t[n - 1], true).replace(/^(\w+ \d+), \d+ /, '$1 ')} (${ago(barAge)})` : `latest bar ${fmtStamp(b.t[n - 1], false)}`);
  const behind = feedLag(b, nowUtc);
  if (behind > 120) parts.push(`feed runs ${span(behind)} behind`);
  // open market, yet the newest bar is far older than the feed's delay explains
  const late = !!b.meta.open && intr && barAge > (lag > 0 ? lag : 0) + 3 * TF[b.tf].sec + 120;
  return { text: parts.join(' · '), late, live: false };
}
