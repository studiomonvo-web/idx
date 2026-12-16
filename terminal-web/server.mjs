// IDX Terminal — local server (no dependencies, no API keys)
// Proxies Yahoo Finance chart API + CNBC Indonesia RSS + YouTube channel RSS.
// Run: node server.mjs   ->  http://localhost:4173
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.dirname(fileURLToPath(import.meta.url));
const PUBLIC = path.join(ROOT, 'public');
const PORT = Number(process.env.PORT || 4173);
const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124 Safari/537.36';

// Watchlist (Yahoo symbols). `.JK` = IDX. Indices/commodities have no suffix.
export const WATCHLIST = [
  { symbol: '^JKSE', label: 'IHSG', name: 'IDX Composite' },
  { symbol: 'BBCA.JK', label: 'BBCA', name: 'Bank Central Asia' },
  { symbol: 'BBRI.JK', label: 'BBRI', name: 'Bank Rakyat Indonesia' },
  { symbol: 'BMRI.JK', label: 'BMRI', name: 'Bank Mandiri' },
  { symbol: 'BBNI.JK', label: 'BBNI', name: 'Bank Negara Indonesia' },
  { symbol: 'TLKM.JK', label: 'TLKM', name: 'Telkom Indonesia' },
  { symbol: 'ASII.JK', label: 'ASII', name: 'Astra International' },
  { symbol: 'AMMN.JK', label: 'AMMN', name: 'Amman Mineral' },
  { symbol: 'ADRO.JK', label: 'ADRO', name: 'Adaro Energy' },
  { symbol: 'GOTO.JK', label: 'GOTO', name: 'GoTo Gojek Tokopedia' },
  { symbol: 'INCO.JK', label: 'INCO', name: 'Vale Indonesia' },
  { symbol: 'ANTM.JK', label: 'ANTM', name: 'Aneka Tambang' },
  { symbol: 'MEDC.JK', label: 'MEDC', name: 'Medco Energi' },
  { symbol: 'KLBF.JK', label: 'KLBF', name: 'Kalbe Farma' },
  { symbol: 'ICBP.JK', label: 'ICBP', name: 'Indofood CBP' },
  { symbol: 'UNTR.JK', label: 'UNTR', name: 'United Tractors' },
  { symbol: 'ACES.JK', label: 'ACES', name: 'Ace Hardware Indonesia' },
  { symbol: 'EMTK.JK', label: 'EMTK', name: 'Elang Mahkota Teknologi' },
  { symbol: 'TPIA.JK', label: 'TPIA', name: 'Chandra Asri Pacific' },
  { symbol: 'BRPT.JK', label: 'BRPT', name: 'Barito Pacific' },
];
export const INDICES = [
  { symbol: '^JKSE', label: 'IHSG', name: 'Indonesia' },
  { symbol: '^IXIC', label: 'NASDAQ', name: 'AS' },
  { symbol: '^GSPC', label: 'S&P 500', name: 'AS' },
  { symbol: '^N225', label: 'NIKKEI', name: 'Jepang' },
  { symbol: '^HSI', label: 'HANG SENG', name: 'Hong Kong' },
  { symbol: '^STI', label: 'STI', name: 'Singapura' },
  { symbol: 'USDIDR=X', label: 'USD/IDR', name: 'Rupiah' },
  { symbol: 'GC=F', label: 'EMAS', name: 'Gold futures' },
  { symbol: 'CL=F', label: 'MINYAK', name: 'WTI crude' },
  { symbol: 'BTC-USD', label: 'BTC', name: 'Bitcoin' },
];
// Official IDX YouTube channels (RSS feeds are public, no key needed)
const VIDEO_CHANNELS = [
  { id: 'UCXyfYHdOPLUgxMndSwf9tHg', label: 'IDX BEI' },
  { id: 'UCQA6NejSxQguRkD3L8eXHzA', label: 'IDX CHANNEL' },
];
const NEWS_FEEDS = [
  { url: 'https://www.cnbcindonesia.com/market/rss', source: 'CNBC Indonesia' },
  { url: 'https://www.cnbcindonesia.com/entrepreneur/rss', source: 'CNBC Indonesia' },
];

// ---------- tiny cache ----------
const cache = new Map();
async function cached(key, ttlMs, fn) {
  const hit = cache.get(key);
  if (hit && Date.now() - hit.at < ttlMs) return hit.value;
  const value = await fn();
  cache.set(key, { at: Date.now(), value });
  return value;
}
async function fetchText(url, timeoutMs = 15000) {
  const res = await fetch(url, {
    headers: { 'User-Agent': UA, Accept: 'application/json,text/xml,text/html,*/*' },
    signal: AbortSignal.timeout(timeoutMs),
  });
  if (!res.ok) throw new Error(`HTTP ${res.status} ${url}`);
  return res.text();
}
async function fetchJSON(url) { return JSON.parse(await fetchText(url)); }

// ---------- Yahoo ----------
const RANGE_INTERVAL = {
  '1d': '1m', '5d': '15m', '1mo': '1d', '3mo': '1d', '6mo': '1d', '1y': '1d', '5y': '1wk', 'max': '1mo',
};
function yahooChartUrl(symbol, range = '1mo', interval) {
  const i = interval || RANGE_INTERVAL[range] || '1d';
  return `https://query2.finance.yahoo.com/v8/finance/chart/${encodeURIComponent(symbol)}?range=${range}&interval=${i}&includePrePost=false`;
}
function summarize(symbol, label, name, payload, range = '1mo') {
  const r = payload?.chart?.result?.[0];
  if (!r) throw new Error(`no data for ${symbol}`);
  const m = r.meta || {};
  const q = r.indicators?.quote?.[0] || {};
  const price = m.regularMarketPrice ?? null;
  // Daily change must be vs the previous trading day, NOT chartPreviousClose
  // (that is the close before the *requested range*, e.g. a month ago).
  // For daily-interval ranges the previous day's close is closes[-2];
  // for intraday ranges (1d/5d) Yahoo's chartPreviousClose is correct.
  const dailyCloses = (q.close || []).filter((v) => v != null);
  const prevClose = (RANGE_INTERVAL[range] === '1d' && dailyCloses.length >= 2)
    ? dailyCloses[dailyCloses.length - 2]
    : (m.chartPreviousClose ?? m.previousClose ?? null);
  const change = price != null && prevClose != null ? price - prevClose : null;
  const closes = (q.close || []).filter((v) => v != null);
  return {
    symbol, label: label || symbol.replace(/\.JK$/, '').replace(/^\^/, ''), name: name || '',
    currency: m.currency || '', price, prevClose, change,
    changePct: change != null && prevClose ? (change / prevClose) * 100 : null,
    dayHigh: m.regularMarketDayHigh ?? null, dayLow: m.regularMarketDayLow ?? null,
    week52High: m.fiftyTwoWeekHigh ?? null, week52Low: m.fiftyTwoWeekLow ?? null,
    volume: m.regularMarketVolume ?? null,
    marketTime: m.regularMarketTime ? m.regularMarketTime * 1000 : null,
    exchange: m.exchangeName || '', timezone: m.timezone || 'Asia/Jakarta',
    spark: closes.slice(-30),
    fetchedAt: new Date().toISOString(),
    source: 'Yahoo Finance',
  };
}
async function quoteFor(item, range = '1mo') {
  try {
    const payload = await fetchJSON(yahooChartUrl(item.symbol, range));
    return summarize(item.symbol, item.label, item.name, payload, range);
  } catch (e) {
    return { ...item, price: null, change: null, changePct: null, error: String(e.message || e), spark: [], source: 'Yahoo Finance', fetchedAt: new Date().toISOString() };
  }
}
async function mapLimit(items, limit, fn) {
  const out = new Array(items.length); let idx = 0;
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, async () => {
    while (idx < items.length) { const i = idx++; out[i] = await fn(items[i]); }
  }));
  return out;
}
async function getOverview() {
  const [watchlistQuotes, indexQuotes] = await Promise.all([
    cached('overview-watch', 60_000, () => mapLimit(WATCHLIST, 6, (it) => quoteFor(it, '1mo'))),
    cached('overview-idx', 60_000, () => mapLimit(INDICES, 6, (it) => quoteFor(it, '1mo'))),
  ]);
  return { watchlist: watchlistQuotes, indices: indexQuotes, fetchedAt: new Date().toISOString() };
}
async function getChart(symbol, range) {
  return cached(`chart:${symbol}:${range}`, 45_000, async () => {
    const payload = await fetchJSON(yahooChartUrl(symbol, range));
    const r = payload?.chart?.result?.[0];
    if (!r) throw new Error(`no chart data for ${symbol}`);
    const q = r.indicators?.quote?.[0] || {};
    const ts = r.timestamp || [];
    const points = ts.map((t, i) => ({
      t: t * 1000, o: q.open?.[i] ?? null, h: q.high?.[i] ?? null,
      l: q.low?.[i] ?? null, c: q.close?.[i] ?? null, v: q.volume?.[i] ?? null,
    })).filter((p) => p.c != null);
    const meta = summarize(symbol, undefined, '', payload, range);
    return { ...meta, range, points, fetchedAt: new Date().toISOString() };
  });
}
// ---------- universe search (bundled repo data) ----------
let universeCache = null;
function loadUniverse() {
  if (universeCache) return universeCache;
  try {
    const csv = fs.readFileSync(path.join(ROOT, '..', 'data', 'universe.csv'), 'utf8');
    universeCache = csv.split(/\r?\n/).filter((l) => l && !l.startsWith('#') && !l.startsWith('symbol,'))
      .map((l) => { const [symbol, ...rest] = l.split(','); return { idx: symbol.trim(), name: rest.join(',').trim() }; })
      .filter((u) => u.idx);
  } catch { universeCache = []; }
  return universeCache;
}
// ---------- news / video RSS ----------
const stripTags = (s = '') => s.replace(/<!\[CDATA\[|\]\]>/g, '').replace(/<[^>]+>/g, ' ').replace(/&nbsp;|&#160;/g, ' ').replace(/&amp;/g, '&').replace(/&quot;/g, '"').replace(/&#39;|&apos;/g, "'").replace(/\s+/g, ' ').trim();
const pick = (xml, tag) => { const m = xml.match(new RegExp(`<${tag}[^>]*>([\\s\\S]*?)</${tag}>`)); return m ? stripTags(m[1]) : ''; };
function parseRssItems(xml, source) {
  return xml.split(/<item>/).slice(1).map((chunk) => ({
    title: pick(chunk, 'title'), link: pick(chunk, 'link'),
    published: pick(chunk, 'pubDate'), summary: pick(chunk, 'description').slice(0, 280), source,
  })).filter((n) => n.title && n.link);
}
async function getNews() {
  const results = await Promise.allSettled(NEWS_FEEDS.map(async (f) => parseRssItems(await fetchText(f.url), f.source)));
  const items = results.filter((r) => r.status === 'fulfilled').flatMap((r) => r.value);
  items.sort((a, b) => new Date(b.published) - new Date(a.published));
  return { items: items.slice(0, 30), fetchedAt: new Date().toISOString() };
}
function parseYouTubeFeed(xml, channelLabel) {
  return xml.split(/<entry>/).slice(1).map((chunk) => {
    const videoId = pick(chunk, 'yt:videoId') || (chunk.match(/videos\.xml[^"]*|watch\?v=([\w-]{6,})/)?.[1] ?? '');
    const thumb = chunk.match(/<media:thumbnail[^>]*url="([^"]+)"/)?.[1] || (videoId ? `https://i.ytimg.com/vi/${videoId}/hqdefault.jpg` : '');
    return {
      videoId, title: pick(chunk, 'title'),
      link: chunk.match(/<link[^>]*href="([^"]+)"/)?.[1] || (videoId ? `https://www.youtube.com/watch?v=${videoId}` : ''),
      published: pick(chunk, 'published'),
      thumbnail: thumb, channel: pick(chunk, 'name') || channelLabel,
    };
  }).filter((v) => v.videoId && v.title);
}
async function getVideos() {
  const results = await Promise.allSettled(VIDEO_CHANNELS.map(async (ch) =>
    parseYouTubeFeed(await fetchText(`https://www.youtube.com/feeds/videos.xml?channel_id=${ch.id}`), ch.label)));
  // Take up to 6 per channel first: IDX Channel uploads many times a day and
  // would otherwise push the (less frequent) official BEI education videos out.
  const perChannel = results.filter((r) => r.status === 'fulfilled').map((r) => r.value.slice(0, 6));
  const items = perChannel.flat();
  items.sort((a, b) => new Date(b.published) - new Date(a.published));
  return { items: items.slice(0, 12), fetchedAt: new Date().toISOString() };
}
// ---------- http ----------
const MIME = { '.html': 'text/html; charset=utf-8', '.css': 'text/css; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.svg': 'image/svg+xml', '.json': 'application/json' };
function sendJson(res, obj, status = 200) {
  const body = JSON.stringify(obj);
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
  res.end(body);
}
const SYMBOL_RE = /^[\w.\-^=]{1,24}$/;
async function handleApi(req, res, url) {
  try {
    if (url.pathname === '/api/health') return sendJson(res, { ok: true, fetchedAt: new Date().toISOString() });
    if (url.pathname === '/api/overview') return sendJson(res, await getOverview());
    if (url.pathname === '/api/chart') {
      const symbol = url.searchParams.get('symbol') || 'BBCA.JK';
      const range = url.searchParams.get('range') || '1mo';
      if (!SYMBOL_RE.test(symbol) || !(range in RANGE_INTERVAL)) return sendJson(res, { error: 'invalid symbol/range' }, 400);
      return sendJson(res, await getChart(symbol, range));
    }
    if (url.pathname === '/api/news') return sendJson(res, await cached('news', 300_000, getNews));
    if (url.pathname === '/api/videos') return sendJson(res, await cached('videos', 900_000, getVideos));
    if (url.pathname === '/api/search') {
      const q = (url.searchParams.get('q') || '').trim().toUpperCase();
      if (q.length < 1) return sendJson(res, { items: [] });
      const items = loadUniverse().filter((u) => u.idx.includes(q) || u.name.toUpperCase().includes(q)).slice(0, 12)
        .map((u) => ({ symbol: `${u.idx}.JK`, idx: u.idx, name: u.name }));
      return sendJson(res, { items });
    }
    return sendJson(res, { error: 'not found' }, 404);
  } catch (e) {
    return sendJson(res, { error: String(e.message || e), fetchedAt: new Date().toISOString() }, 502);
  }
}
const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, `http://localhost:${PORT}`);
  if (url.pathname.startsWith('/api/')) return handleApi(req, res, url);
  const rel = url.pathname === '/' ? 'index.html'
    : (url.pathname === '/terminal' || url.pathname === '/app') ? 'terminal.html'
    : url.pathname.replace(/^\//, '');
  const file = path.join(PUBLIC, rel);
  if (!file.startsWith(PUBLIC) || !fs.existsSync(file) || fs.statSync(file).isDirectory()) {
    res.writeHead(404, { 'Content-Type': 'text/plain' }); return res.end('Not found');
  }
  res.writeHead(200, { 'Content-Type': MIME[path.extname(file)] || 'application/octet-stream' });
  fs.createReadStream(file).pipe(res);
});
server.listen(PORT, () => console.log(`IDX Terminal running at http://localhost:${PORT}`));
