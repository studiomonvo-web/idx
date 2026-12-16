'use strict';
/* IDX Terminal front-end — plain JS, no framework, no AI features. Data from local server API. */
const $ = (s) => document.querySelector(s);
const $$ = (s) => [...document.querySelectorAll(s)];
const esc = (s = '') => String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

const state = { symbol: 'BBCA.JK', label: 'BBCA', name: 'Bank Central Asia', range: '1mo', chart: null, overview: null, hoverIdx: -1 };
const fmtCache = {};
function fmtPrice(v, currency, symbol) {
  if (v == null || isNaN(v)) return '—';
  const key = `${currency || ''}:${symbol === '^JKSE' ? 2 : 0}`;
  if (!fmtCache[key]) {
    const isIdx = (key.split(':')[0] || 'IDR') === 'IDR' || !key.startsWith('IDR');
    fmtCache[key] = new Intl.NumberFormat(isIdx ? 'id-ID' : 'en-US', { maximumFractionDigits: symbol === '^JKSE' ? 2 : (key.startsWith('USD') ? 2 : 0), minimumFractionDigits: symbol === '^JKSE' ? 2 : 0 });
  }
  return fmtCache[key].format(v);
}
const fmtPct = (v) => v == null || isNaN(v) ? '—' : `${v > 0 ? '▲ +' : v < 0 ? '▼ ' : ''}${v.toFixed(2).replace('.', ',')}%`;
const fmtSigned = (v, q) => v == null ? '—' : `${v > 0 ? '+' : ''}${fmtPrice(v, q.currency, q.symbol)} (${fmtPct(q.changePct)})`;
const fmtVol = (v) => {
  if (v == null) return '—';
  if (v >= 1e9) return `${(v / 1e9).toFixed(2).replace(/\.?0+$/, '').replace('.', ',')} M`;
  if (v >= 1e6) return `${(v / 1e6).toFixed(1).replace('.', ',')} jt`;
  if (v >= 1e3) return `${(v / 1e3).toFixed(1).replace('.', ',')} rb`;
  return String(v);
};
const fmtWibTime = (d) => new Date(d).toLocaleTimeString('id-ID', { timeZone: 'Asia/Jakarta', hour12: false });
const fmtWibShort = (d) => new Date(d).toLocaleString('id-ID', { timeZone: 'Asia/Jakarta', day: '2-digit', month: 'short', hour: '2-digit', minute: '2-digit', hour12: false });
function relTime(iso) {
  const diff = Date.now() - new Date(iso).getTime();
  const mins = Math.round(diff / 60000);
  if (mins < 1) return 'baru saja';
  if (mins < 60) return `${mins} mnt lalu`;
  const h = Math.round(mins / 60);
  if (h < 24) return `${h} jam lalu`;
  const d = Math.round(h / 24);
  return d < 30 ? `${d} hari lalu` : fmtWibShort(iso);
}
function showNotice(msg) { const n = $('#notice'); if (!msg) { n.hidden = true; return; } n.textContent = msg; n.hidden = false; }
async function api(pathName) {
  const res = await fetch(pathName, { cache: 'no-store' });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.error || `HTTP ${res.status}`);
  return data;
}

/* ---------- clock & market session (WIB, IDX hours) ---------- */
function wibNow() { return new Date(new Date().toLocaleString('en-US', { timeZone: 'Asia/Jakarta' })); }
function tickClock() {
  const n = wibNow();
  const pad = (x) => String(x).padStart(2, '0');
  $('#clock').textContent = `${pad(n.getHours())}:${pad(n.getMinutes())}:${pad(n.getSeconds())}`;
  const day = n.getDay(); // 0 Sun
  const mins = n.getHours() * 60 + n.getMinutes();
  const inSession = (mins >= 9 * 60 && mins < 11 * 60 + 30) || (mins >= 13 * 60 + 30 && mins < 16 * 60);
  const open = day >= 1 && day <= 5 && inSession;
  const el = $('#marketStatus');
  el.className = `market-status ${open ? 'open' : 'closed'}`;
  el.querySelector('span:last-child').textContent = day === 0 || day === 6 ? 'Bursa Tutup · Akhir Pekan' : open ? 'Bursa Buka' : 'Bursa Tutup';
  el.querySelector('.dot').style.background = open ? '' : 'var(--faint)';
}
setInterval(tickClock, 1000); tickClock();

/* ---------- sparklines ---------- */
function drawSpark(canvas, data, up) {
  if (!canvas || !data || data.length < 2) return;
  const dpr = window.devicePixelRatio || 1;
  canvas.width = 128; canvas.height = 36;
  const ctx = canvas.getContext('2d'); ctx.scale(dpr, dpr);
  const w = 64, h = 18, min = Math.min(...data), max = Math.max(...data), rng = max - min || 1;
  ctx.beginPath();
  data.forEach((v, i) => { const x = (i / (data.length - 1)) * (w - 2) + 1, y = h - 2 - ((v - min) / rng) * (h - 4); i ? ctx.lineTo(x, y) : ctx.moveTo(x, y); });
  ctx.strokeStyle = up ? '#00d563' : '#ff4545'; ctx.lineWidth = 1.3; ctx.stroke();
}

/* ---------- overview: tape, watchlist, indices, movers ---------- */
function tapeItem(q) {
  const cls = q.changePct > 0 ? 'u' : q.changePct < 0 ? 'd' : '';
  return `<span class="tape-item"><b>${esc(q.label)}</b> ${fmtPrice(q.price, q.currency, q.symbol)} <span class="${cls}">${fmtPct(q.changePct)}</span></span>`;
}
function renderTape(data) {
  const items = [...(data.indices || []), ...(data.watchlist || []).filter((q) => q.symbol !== '^JKSE')].filter((q) => q.price != null);
  const html = items.map(tapeItem).join('');
  $('#tapeTrack').innerHTML = html + html; // duplicated for seamless loop
}
function renderWatchlist(data) {
  const body = $('#watchBody');
  body.innerHTML = data.watchlist.map((q) => {
    const cls = q.changePct > 0 ? 'pct-up' : q.changePct < 0 ? 'pct-down' : 'pct-flat';
    return `<tr data-symbol="${esc(q.symbol)}" data-label="${esc(q.label)}" data-name="${esc(q.name || '')}" class="${q.symbol === state.symbol ? 'selected' : ''}" tabindex="0">
      <td>${esc(q.label)}<div class="small muted" style="font-weight:400;font-family:var(--sans)">${esc(q.name || '')}</div></td>
      <td>${fmtPrice(q.price, q.currency, q.symbol)}</td>
      <td><span class="${cls}">${fmtPct(q.changePct)}</span></td>
      <td><canvas class="spark" width="128" height="36"></canvas></td></tr>`;
  }).join('') || '<tr><td colspan="4" class="muted">Tidak ada data</td></tr>';
  body.querySelectorAll('canvas.spark').forEach((c, i) => drawSpark(c, data.watchlist[i]?.spark, data.watchlist[i]?.changePct >= 0));
  body.querySelectorAll('tr[data-symbol]').forEach((row) => {
    const go = () => selectSymbol(row.dataset.symbol, row.dataset.label, row.dataset.name);
    row.addEventListener('click', go);
    row.addEventListener('keydown', (e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); go(); } });
  });
  const t = fmtWibTime(Date.now());
  $('#watchFresh').textContent = `UPD ${t}`;
  $('#watchSource').textContent = 'Sumber: Yahoo Finance.';
}
function miniRow(q) {
  const cls = q.changePct > 0 ? 'up-text' : q.changePct < 0 ? 'down-text' : 'muted';
  return `<li><span><b>${esc(q.label)}</b> <span class="nm">${esc(q.name || '')}</span></span><span class="val">${fmtPrice(q.price, q.currency, q.symbol)}<br><span class="${cls}">${fmtPct(q.changePct)}</span></span></li>`;
}
function renderIndices(data) {
  $('#indicesList').innerHTML = (data.indices || []).map(miniRow).join('') || '<li class="muted">Tidak ada data</li>';
  $('#idxFresh').textContent = `UPD ${fmtWibTime(Date.now())}`;
  const stocks = (data.watchlist || []).filter((q) => q.price != null && q.changePct != null && q.symbol !== '^JKSE');
  const byPct = [...stocks].sort((a, b) => b.changePct - a.changePct);
  $('#gainers').innerHTML = byPct.slice(0, 5).map(miniRow).join('') || '<li class="muted">—</li>';
  $('#losers').innerHTML = [...byPct].reverse().slice(0, 5).map(miniRow).join('') || '<li class="muted">—</li>';
}
async function loadOverview() {
  try {
    const data = await api('/api/overview');
    state.overview = data;
    renderTape(data); renderWatchlist(data); renderIndices(data);
    showNotice(null);
  } catch (e) {
    showNotice(state.overview ? `Refresh gagal (${e.message}) — menampilkan data terakhir.` : `Gagal memuat data pasar (${e.message}). Periksa koneksi, lalu muat ulang halaman.`);
    if (!state.overview) $('#watchBody').innerHTML = '<tr><td colspan="4" class="muted">Gagal memuat. Muat ulang halaman.</td></tr>';
  }
}

/* ---------- main chart ---------- */
const canvas = $('#mainChart'), tip = $('#chartTip');
let chartGeom = null;
function sizeCanvas() {
  const dpr = window.devicePixelRatio || 1;
  const r = canvas.parentElement.getBoundingClientRect();
  canvas.width = Math.max(300, r.width) * dpr; canvas.height = 340 * dpr;
  canvas.style.height = '340px';
  drawChart();
}
function drawChart() {
  const c = state.chart; if (!c || !c.points?.length) return;
  const ctx = canvas.getContext('2d');
  const dpr = window.devicePixelRatio || 1;
  const W = canvas.width / dpr, H = canvas.height / dpr;
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  ctx.clearRect(0, 0, W, H);
  const pts = c.points;
  const padR = 64, padT = 12, padB = 30, volH = 44;
  const plotW = W - padR - 10, plotH = H - padT - padB - volH;
  let min = Infinity, max = -Infinity, vmax = 0;
  pts.forEach((p) => { min = Math.min(min, p.l ?? p.c); max = Math.max(max, p.h ?? p.c); vmax = Math.max(vmax, p.v || 0); });
  const padY = (max - min) * 0.08 || 1; min -= padY; max += padY;
  const X = (i) => 10 + (i / Math.max(1, pts.length - 1)) * plotW;
  const Y = (v) => padT + (1 - (v - min) / (max - min)) * plotH;
  chartGeom = { X, Y, plotW, padT, plotH };
  const up = c.changePct == null ? (pts[pts.length - 1].c >= (c.prevClose ?? pts[0].c)) : c.changePct >= 0;
  const col = up ? '#00d563' : '#ff4545';
  // grid + labels
  ctx.font = '11px ui-monospace, Consolas, monospace'; ctx.textBaseline = 'middle';
  for (let g = 0; g <= 4; g++) {
    const v = min + (max - min) * (g / 4), y = Y(v);
    ctx.strokeStyle = '#262626'; ctx.setLineDash([2, 4]); ctx.beginPath(); ctx.moveTo(10, y); ctx.lineTo(10 + plotW, y); ctx.stroke(); ctx.setLineDash([]);
    ctx.fillStyle = '#8a8a8a'; ctx.fillText(fmtPrice(v, c.currency, c.symbol), 14 + plotW, y);
  }
  // x labels
  ctx.textAlign = 'center';
  for (let g = 0; g <= 4; g++) {
    const i = Math.round((pts.length - 1) * (g / 4)); const p = pts[i];
    const d = new Date(p.t);
    const label = state.range === '1d' ? d.toLocaleTimeString('id-ID', { timeZone: 'Asia/Jakarta', hour: '2-digit', minute: '2-digit', hour12: false })
      : d.toLocaleDateString('id-ID', { timeZone: 'Asia/Jakarta', day: '2-digit', month: 'short' });
    ctx.fillStyle = '#777777'; ctx.fillText(label, X(i), H - 14);
  }
  ctx.textAlign = 'left';
  // volume
  const vTop = padT + plotH + 8;
  pts.forEach((p, i) => { if (!p.v) return; const h = (p.v / vmax) * volH; ctx.fillStyle = (p.c >= (p.o ?? p.c)) ? 'rgba(0,213,99,.45)' : 'rgba(255,69,69,.45)'; ctx.fillRect(X(i) - Math.max(1, plotW / pts.length / 3), vTop + volH - h, Math.max(1.5, plotW / pts.length * 0.6), h); });
  // flat area fill (no gradient) + line
  ctx.beginPath();
  pts.forEach((p, i) => { i ? ctx.lineTo(X(i), Y(p.c)) : ctx.moveTo(X(i), Y(p.c)); });
  ctx.strokeStyle = col; ctx.lineWidth = 1.6; ctx.lineJoin = 'miter'; ctx.stroke();
  ctx.lineTo(X(pts.length - 1), padT + plotH); ctx.lineTo(X(0), padT + plotH); ctx.closePath();
  ctx.fillStyle = up ? 'rgba(0,213,99,.10)' : 'rgba(255,69,69,.10)'; ctx.fill();
  // last price dashed
  const last = pts[pts.length - 1];
  ctx.setLineDash([5, 4]); ctx.strokeStyle = '#ff9e00'; ctx.lineWidth = 1;
  ctx.beginPath(); ctx.moveTo(10, Y(last.c)); ctx.lineTo(10 + plotW, Y(last.c)); ctx.stroke(); ctx.setLineDash([]);
  ctx.fillStyle = col; ctx.beginPath(); ctx.arc(X(pts.length - 1), Y(last.c), 3.5, 0, 7); ctx.fill();
  // hover crosshair
  if (state.hoverIdx >= 0 && state.hoverIdx < pts.length) {
    const i = state.hoverIdx, p = pts[i];
    ctx.strokeStyle = 'rgba(245,166,35,.8)'; ctx.lineWidth = 1;
    ctx.beginPath(); ctx.moveTo(X(i), padT); ctx.lineTo(X(i), padT + plotH + volH + 8); ctx.stroke();
    ctx.fillStyle = '#f5a623'; ctx.beginPath(); ctx.arc(X(i), Y(p.c), 4, 0, 7); ctx.fill();
  }
}
canvas.addEventListener('mousemove', (e) => {
  const c = state.chart; if (!c || !chartGeom) return;
  const r = canvas.getBoundingClientRect(), x = e.clientX - r.left;
  const i = Math.round(((x - 10) / chartGeom.plotW) * (c.points.length - 1));
  if (i < 0 || i >= c.points.length) { tip.hidden = true; state.hoverIdx = -1; drawChart(); return; }
  state.hoverIdx = i; drawChart();
  const p = c.points[i];
  tip.hidden = false;
  tip.innerHTML = `<b>${fmtWibShort(p.t)}</b><br>O ${fmtPrice(p.o, c.currency, c.symbol)} · H ${fmtPrice(p.h, c.currency, c.symbol)}<br>L ${fmtPrice(p.l, c.currency, c.symbol)} · C <b>${fmtPrice(p.c, c.currency, c.symbol)}</b><br><span class="muted">Vol ${fmtVol(p.v)}</span>`;
  const wrapW = canvas.parentElement.clientWidth;
  tip.style.left = `${Math.min(Math.max(8, x + 14), wrapW - 190)}px`;
  tip.style.top = `${Math.max(6, (e.clientY - r.top) - 10)}px`;
});
canvas.addEventListener('mouseleave', () => { tip.hidden = true; state.hoverIdx = -1; drawChart(); });
window.addEventListener('resize', sizeCanvas);

function renderDetail(q) {
  $('#detailSymbol').textContent = q.label;
  $('#detailName').textContent = q.name || q.symbol;
  $('#detailPrice').textContent = fmtPrice(q.price, q.currency, q.symbol);
  const ch = $('#detailChange');
  ch.textContent = fmtSigned(q.change, q);
  ch.className = `big-change ${q.changePct > 0 ? 'up' : q.changePct < 0 ? 'down' : ''}`;
  $('#detailMeta').textContent = `${q.exchange || ''} · ${q.currency || ''} · ${q.source || ''} · ${q.marketTime ? fmtWibShort(q.marketTime) : ''} WIB`;
  $('#statPrev').textContent = fmtPrice(q.prevClose, q.currency, q.symbol);
  $('#statHigh').textContent = fmtPrice(q.dayHigh, q.currency, q.symbol);
  $('#statLow').textContent = fmtPrice(q.dayLow, q.currency, q.symbol);
  $('#statVol').textContent = fmtVol(q.volume);
  if (q.week52Low != null && q.week52High != null && q.price != null) {
    const pct = Math.min(100, Math.max(0, ((q.price - q.week52Low) / (q.week52High - q.week52Low)) * 100));
    $('#w52Dot').style.left = `${pct}%`;
    $('#stat52Text').textContent = `· ${fmtPrice(q.week52Low, q.currency, q.symbol)} — ${fmtPrice(q.week52High, q.currency, q.symbol)}`;
  }
}
async function loadChart() {
  try {
    const data = await api(`/api/chart?symbol=${encodeURIComponent(state.symbol)}&range=${state.range}`);
    state.chart = data; state.hoverIdx = -1;
    renderDetail(data); sizeCanvas();
  } catch (e) {
    $('#detailMeta').textContent = `Gagal memuat chart (${e.message})`;
  }
}
function selectSymbol(symbol, label, name) {
  state.symbol = symbol; state.label = label || symbol; state.name = name || '';
  $('#detailSymbol').textContent = state.label;
  $$('#watchBody tr').forEach((r) => r.classList.toggle('selected', r.dataset.symbol === symbol));
  loadChart();
}
$$('.ranges button').forEach((b) => b.addEventListener('click', () => {
  $$('.ranges button').forEach((x) => x.classList.remove('active'));
  b.classList.add('active'); state.range = b.dataset.range; loadChart();
}));

/* ---------- ticker search ---------- */
let searchTimer = null;
const searchInput = $('#tickerSearch'), searchBox = $('#searchResults');
searchInput.addEventListener('input', () => {
  clearTimeout(searchTimer);
  const q = searchInput.value.trim();
  if (!q) { searchBox.hidden = true; return; }
  searchTimer = setTimeout(async () => {
    try {
      const { items } = await api(`/api/search?q=${encodeURIComponent(q)}`);
      searchBox.innerHTML = items.map((it) => `<button data-sym="${esc(it.symbol)}" data-label="${esc(it.idx)}" data-name="${esc(it.name)}"><span class="s-sym">${esc(it.idx)}</span><span class="s-name">${esc(it.name)}</span></button>`).join('') || '<button disabled>Tidak ditemukan</button>';
      searchBox.hidden = false;
      searchBox.querySelectorAll('button[data-sym]').forEach((b) => b.addEventListener('click', () => {
        selectSymbol(b.dataset.sym, b.dataset.label, b.dataset.name);
        searchBox.hidden = true; searchInput.value = '';
        document.querySelector('.chart-panel').scrollIntoView({ behavior: 'smooth', block: 'center' });
      }));
    } catch { searchBox.hidden = true; }
  }, 250);
});
document.addEventListener('click', (e) => { if (!e.target.closest('.searchbox')) searchBox.hidden = true; });

/* ---------- news ---------- */
async function loadNews() {
  const list = $('#newsList');
  try {
    const { items } = await api('/api/news');
    list.innerHTML = (items || []).slice(0, 18).map((n) =>
      `<li><a href="${esc(n.link)}" target="_blank" rel="noopener">${esc(n.title)}</a><time>${esc(n.source)} · ${relTime(n.published)}</time></li>`).join('')
      || '<li class="muted">Feed berita tidak tersedia saat ini.</li>';
  } catch (e) { list.innerHTML = `<li class="muted">Berita gagal dimuat (${esc(e.message)}).</li>`; }
}

/* ---------- videos ---------- */
const modal = $('#videoModal'), frame = $('#videoFrame');
function openVideo(v) {
  $('#modalTitle').textContent = v.title;
  frame.src = `https://www.youtube-nocookie.com/embed/${encodeURIComponent(v.videoId)}?autoplay=1&rel=0`;
  modal.hidden = false; document.body.style.overflow = 'hidden';
}
function closeVideo() { modal.hidden = true; frame.src = ''; document.body.style.overflow = ''; }
$('#modalClose').addEventListener('click', closeVideo);
modal.querySelector('[data-close]').addEventListener('click', closeVideo);
document.addEventListener('keydown', (e) => { if (e.key === 'Escape' && !modal.hidden) closeVideo(); });
async function loadVideos() {
  const grid = $('#videoGrid');
  try {
    const { items } = await api('/api/videos');
    $('#videoFresh').textContent = items?.length ? `LIVE · ${items.length} video terbaru` : '—';
    if (!items?.length) { grid.innerHTML = '<p class="muted">Feed video tidak tersedia. Kunjungi <a href="https://www.youtube.com/@idx_bei" target="_blank" rel="noopener">kanal resmi IDX di YouTube</a>.</p>'; return; }
    grid.innerHTML = items.map((v, i) =>
      `<button class="video-card" data-idx="${i}"><img loading="lazy" src="${esc(v.thumbnail)}" alt=""><span class="vc-body"><span class="vc-title">${esc(v.title)}</span><span class="vc-meta"><span class="vc-badge">${esc(v.channel)}</span><span>${relTime(v.published)}</span></span></span></button>`).join('');
    grid.querySelectorAll('.video-card').forEach((card) => card.addEventListener('click', () => openVideo(items[Number(card.dataset.idx)])));
  } catch (e) {
    grid.innerHTML = `<p class="muted">Video gagal dimuat (${esc(e.message)}). Kunjungi <a href="https://www.youtube.com/@idx_bei" target="_blank" rel="noopener">kanal resmi IDX</a>.</p>`;
  }
}

/* ---------- learning: goto chart, glossary, quiz ---------- */
$$('[data-goto-chart]').forEach((b) => b.addEventListener('click', () => {
  const sym = b.dataset.gotoChart;
  selectSymbol(sym, sym.replace(/\.JK$/, '').replace(/^\^/, 'IHSG'), sym);
  document.querySelector('.chart-panel').scrollIntoView({ behavior: 'smooth', block: 'center' });
}));
const GLOSSARY = [
  ['IHSG', 'Indeks Harga Saham Gabungan — rata-rata tertimbang semua saham BEI.'],
  ['Lot', 'Satuan transaksi saham IDX: 1 lot = 100 lembar.'],
  ['Tick Size', 'Langkah harga minimum, tergantung level harga saham (mis. Rp5 untuk saham Rp500–2.000).'],
  ['ARA / ARB', 'Auto Reject Atas/Bawah — batas kenaikan/penurunan maksimum dalam satu hari.'],
  ['PER', 'Price to Earnings Ratio: harga saham dibagi EPS. Ukuran valuasi terhadap laba.'],
  ['PBV', 'Price to Book Value: harga dibagi nilai buku per lembar.'],
  ['ROE', 'Return on Equity: laba bersih dibagi ekuitas — efisiensi modal pemegang saham.'],
  ['EPS', 'Earning Per Share: laba bersih per lembar saham.'],
  ['Dividen Yield', 'Dividen per lembar dibagi harga saham, dalam persen.'],
  ['Cum Date / Ex Date', 'Tanggal terakhir berhak dividen / tanggal mulai tidak berhak (harga biasanya terkoreksi sebesar dividen).'],
  ['Support', 'Level harga yang berulang kali menahan penurunan.'],
  ['Resistance', 'Level harga yang berulang kali menahan kenaikan.'],
  ['Moving Average', 'Rata-rata harga N hari; MA20 & MA50 populer untuk membaca tren.'],
  ['Order Book', 'Daftar antrean beli/jual (bid/offer) pada suatu harga.'],
  ['KSEI', 'Kustodian Sentral Efek Indonesia — lembaga penyimpanan & penyelesaian efek.'],
  ['BEI / IDX', 'Bursa Efek Indonesia, pengelola pasar saham Indonesia.'],
];
function renderGlossary(q = '') {
  const items = GLOSSARY.filter(([t, d]) => !q || t.toLowerCase().includes(q) || d.toLowerCase().includes(q));
  $('#glossaryList').innerHTML = items.map(([t, d]) => `<li><b>${esc(t)}</b> — <span>${esc(d)}</span></li>`).join('') || '<li class="muted">Tidak ada istilah cocok.</li>';
}
$('#glossarySearch').addEventListener('input', (e) => renderGlossary(e.target.value.trim().toLowerCase()));
renderGlossary();

const QUIZ = [
  { q: 'IHSG naik 1% dalam sehari. Artinya…', opts: ['Semua saham pasti naik', 'Rata-rata tertimbang saham BEI naik 1% — saham tertentu bisa saja turun', 'Seluruh investor untung'], a: 1, why: 'IHSG adalah indeks tertimbang kapitalisasi; saham jumbo sangat memengaruhi, tetapi emiten kecil bisa bergerak berlawanan.' },
  { q: 'Harga saham Rp570/lembar. Berapa modal minimum untuk 1 lot (sebelum fee)?', opts: ['Rp570', 'Rp5.700', 'Rp57.000'], a: 2, why: '1 lot = 100 lembar, jadi 570 × 100 = Rp57.000.' },
  { q: 'PER sebuah saham 7× dan saham sejenis 18×. Kesimpulan yang benar…', opts: ['Pasti undervalued, langsung beli', 'Relatif lebih murah terhadap laba, tapi bisa karena laba sedang turun atau pasar pesimis — perlu cek fundamentalnya', 'PER rendah selalu berarti rugi'], a: 1, why: 'PER rendah adalah sinyal untuk diteliti, bukan vonis. Bandingkan dengan tren laba dan kualitas bisnisnya.' },
  { q: 'Pada ex-date dividen, harga saham biasanya…', opts: ['Selalu naik sebesar dividen', 'Tidak berubah sama sekali', 'Terkoreksi kurang lebih sebesar dividen per lembar'], a: 2, why: 'Agar pembeli setelah ex-date tidak ikut menerima dividen yang sudah dijanjikan ke pemegang sebelumnya, harga menyesuaikan.' },
  { q: 'Agar satu saham yang anjlok tidak menghabiskan portofolio, prinsip paling mendasar adalah…', opts: ['Selalu all-in pada saham favorit', 'Batasi risiko per posisi (mis. ±1–2% modal) dan diversifikasi antar-sektor', 'Sering-sering averaging down tanpa batas'], a: 1, why: 'Pembatasan risiko per posisi + diversifikasi adalah fondasi manajemen risiko, sebelum soal untung.' },
];
let quizIdx = 0, quizScore = 0;
function renderQuiz() {
  const box = $('#quizBody');
  $('#quizScore').textContent = quizIdx > 0 || quizScore ? `Skor ${quizScore}/${QUIZ.length}` : '';
  if (quizIdx >= QUIZ.length) {
    box.innerHTML = `<p class="quiz-q">${quizScore >= 4 ? 'Mantap — fondasi kamu solid.' : quizScore >= 2 ? 'Lumayan. Baca ulang modul yang belum dikuasai, lalu coba lagi.' : 'Awal yang bagus untuk belajar. Kerjakan modul 01–06 lalu coba lagi.'}</p><p class="quiz-why">Skor akhir: <b>${quizScore}/${QUIZ.length}</b></p><button class="quiz-next" id="quizRestart">Ulangi Kuis</button>`;
    $('#quizRestart').addEventListener('click', () => { quizIdx = 0; quizScore = 0; renderQuiz(); });
    return;
  }
  const item = QUIZ[quizIdx];
  box.innerHTML = `<p class="muted small">Pertanyaan ${quizIdx + 1}/${QUIZ.length}</p><p class="quiz-q">${esc(item.q)}</p>
    <div class="quiz-opts">${item.opts.map((o, i) => `<button class="quiz-opt" data-i="${i}">${esc(o)}</button>`).join('')}</div>
    <div class="quiz-why" id="quizWhy" hidden></div><button class="quiz-next" id="quizNext" hidden>${quizIdx === QUIZ.length - 1 ? 'Lihat Hasil' : 'Pertanyaan Berikutnya'}</button>`;
  box.querySelectorAll('.quiz-opt').forEach((btn) => btn.addEventListener('click', () => {
    const picked = Number(btn.dataset.i), correct = picked === item.a;
    if (correct) quizScore++;
    box.querySelectorAll('.quiz-opt').forEach((b, i) => { b.disabled = true; if (i === item.a) b.classList.add('correct'); else if (i === picked) b.classList.add('wrong'); });
    const why = $('#quizWhy'); why.hidden = false; why.innerHTML = `<b>${correct ? 'Benar.' : 'Kurang tepat.'}</b> ${esc(item.why)}`;
    $('#quizNext').hidden = false; $('#quizScore').textContent = `Skor ${quizScore}/${QUIZ.length}`;
  }));
  $('#quizNext').addEventListener('click', () => { quizIdx++; renderQuiz(); });
}
renderQuiz();

/* ---------- boot + refresh loops ---------- */
loadOverview(); loadChart(); loadNews(); loadVideos();
setInterval(loadOverview, 60_000);
setInterval(loadChart, 60_000);
setInterval(loadNews, 5 * 60_000);
