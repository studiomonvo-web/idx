// Outlier Insight dashboard: hash routing over the 9 sidebar menus, profile
// in localStorage, market data from the same /api/* envelopes as idx, and
// email-marketing/Telegram actions against /api/outlier/* (Resend + Bot API
// keys stay server-side; this page only ever sees "configured" booleans).

const $ = (id) => document.getElementById(id);
const ROUTES = ["dashboard", "trade", "academy", "analysis", "outlook", "ratings", "tools", "webinars", "free-education"];
const loaded = new Set();
let config = null;

const nf = new Intl.NumberFormat("id-ID");
const fmtInt = (v) => (v == null || !Number.isFinite(Number(v)) ? "t/a" : nf.format(Math.round(Number(v))));
const fmtPrice = (v) => (v == null || !Number.isFinite(Number(v)) ? "t/a" : nf.format(Number(v)));
const fmtPct = (v) => (v == null || !Number.isFinite(Number(v)) ? "t/a" : `${Number(v) > 0 ? "+" : ""}${Number(v).toFixed(2).replace(".", ",")}%`);
const fmtNum = (v, d = 1) => (v == null || !Number.isFinite(Number(v)) ? "t/a" : Number(v).toFixed(d).replace(".", ","));
const cls = (v) => (v == null || !Number(v) ? "" : Number(v) > 0 ? "up" : "dn");
const indexPct = (ix) => (ix?.change_pct != null ? ix.change_pct : ix?.price != null && ix?.change != null && ix.price - ix.change ? (ix.change / (ix.price - ix.change)) * 100 : null);
const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));

async function api(path, init) {
  const r = await fetch(path, init);
  const body = await r.json().catch(() => null);
  if (!r.ok) throw new Error(body?.error?.message || `HTTP ${r.status}`);
  return body;
}
const postJson = (path, obj, headers = {}) => api(path, { method: "POST", headers: { "content-type": "application/json", ...headers }, body: JSON.stringify(obj) });

// ---- profile ---------------------------------------------------------------
function profile() {
  try { return JSON.parse(localStorage.getItem("outlier.profile") || "null") || {}; } catch { return {}; }
}
function paintProfile() {
  const p = profile();
  const name = p.name || "Pengguna Outlier";
  $("whoName").textContent = name;
  $("whoEmail").textContent = p.email || "pengguna@outlierinsight.id";
  $("avatar").textContent = name.trim().charAt(0).toUpperCase() || "O";
  $("greetName").textContent = name.split(" ")[0];
}
$("profileBtn").addEventListener("click", () => {
  const p = profile();
  const f = $("profileForm");
  f.elements.name.value = p.name || "";
  f.elements.email.value = p.email || "";
  $("profileDialog").showModal();
});
$("profileCancel").addEventListener("click", () => $("profileDialog").close());
$("profileForm").addEventListener("submit", (e) => {
  e.preventDefault();
  const name = e.target.elements.name.value.trim().slice(0, 80);
  const email = e.target.elements.email.value.trim().slice(0, 254);
  localStorage.setItem("outlier.profile", JSON.stringify({ name, email }));
  paintProfile();
  $("profileDialog").close();
});

// ---- routing + progress ------------------------------------------------------
function visited() {
  try { return new Set(JSON.parse(localStorage.getItem("outlier.visited") || "[]")); } catch { return new Set(); }
}
function paintProgress(route) {
  const v = visited();
  const pct = Math.round((v.size / ROUTES.length) * 100);
  $("progressFill").style.width = `${pct}%`;
  $("progressBar").setAttribute("aria-valuenow", String(pct));
  $("progressNote").textContent = `${v.size} dari ${ROUTES.length} menu sudah dibuka${route && route !== "dashboard" ? ` — terakhir: ${route}` : ""}.`;
}
function route() {
  const r = (location.hash.replace(/^#\/?/, "") || "dashboard").toLowerCase();
  const view = ROUTES.includes(r) ? r : "dashboard";
  document.querySelectorAll("[data-view]").forEach((s) => { s.hidden = s.dataset.view !== view; });
  document.querySelectorAll("#menu a").forEach((a) => {
    if (a.dataset.route === view) a.setAttribute("aria-current", "page"); else a.removeAttribute("aria-current");
  });
  const v = visited(); v.add(view);
  localStorage.setItem("outlier.visited", JSON.stringify([...v]));
  paintProgress(view);
  window.scrollTo({ top: 0 });
  const loaders = { analysis: loadAnalysis, outlook: loadOutlook, ratings: loadRatings };
  if (loaders[view] && !loaded.has(view)) { loaded.add(view); loaders[view]().catch((e) => console.error(e)); }
}
window.addEventListener("hashchange", route);

// ---- config: Telegram link + configured flags --------------------------------
async function loadConfig() {
  try {
    config = (await api("/api/outlier/config")).data;
    const url = config.telegram?.botUrl;
    for (const id of ["telegramLink", "telegramLinkTrade"]) {
      const a = $(id);
      if (url) { a.href = url; a.textContent = "Buka Telegram Bot →"; }
      else { a.removeAttribute("href"); a.textContent = "Bot Telegram belum diatur admin"; }
    }
    $("telegramStatus").textContent = config.telegram?.configured
      ? `Bot aktif${config.telegram.botUsername ? ` (@${config.telegram.botUsername})` : ""} — kirim /start lalu /subscribe <email>.`
      : "TELEGRAM_BOT_TOKEN belum diatur di Worker (wrangler secret put). Panel admin di bawah bisa mengeceknya.";
  } catch (e) {
    $("telegramStatus").textContent = `Status bot tidak terbaca: ${e.message}`;
  }
}

// ---- market band --------------------------------------------------------------
function stockRows(rows, col = "change_pct") {
  return (rows || []).slice(0, 5).map((q) => `<tr><td><b>${esc(q.symbol)}</b> <span class="muted">${esc(q.name || "")}</span></td><td>${fmtPrice(q.price)}</td><td class="${cls(q[col])}">${fmtPct(q[col])}</td></tr>`).join("");
}
async function loadMarketBand() {
  try {
    const envl = await api("/api/market");
    const m = envl.data;
    const ix = m.index || {};
    $("marketBandText").innerHTML =
      `IHSG <b>${fmtPrice(ix.price)}</b> <span class="${cls(indexPct(ix))}">${fmtPct(indexPct(ix))}</span> · ` +
      `Naik ${fmtInt(m.advancing)} · Turun ${fmtInt(m.declining)} · Tetap ${fmtInt(m.unchanged)} <span class="small muted">(snapshot ${esc(m.refreshed_at || "")}, ${esc(envl.provider || "")} — lihat menu Outlook)</span>`;
  } catch (e) {
    $("marketBandText").textContent = `Snapshot pasar tidak tersedia saat ini: ${e.message}`;
  }
}

// ---- subscribe + webinar -------------------------------------------------------
$("subscribeForm").addEventListener("submit", async (e) => {
  e.preventDefault();
  const out = $("subscribeResult");
  const name = e.target.elements.name.value.trim();
  const email = e.target.elements.email.value.trim();
  if (name) localStorage.setItem("outlier.profile", JSON.stringify({ ...profile(), name, email }));
  out.className = "result"; out.textContent = "Mengirim…";
  try {
    const r = await postJson("/api/outlier/subscribe", { email, name: name || undefined, source: "dashboard" });
    const d = r.data;
    out.textContent = d.email_status === "sent"
      ? `Tersimpan (${d.subscriber.status}). Cek inbox ${email} untuk konfirmasi dari Resend.`
      : d.email_status === "already_confirmed" ? "Alamat ini sudah terkonfirmasi. Terima kasih!"
      : `Tersimpan sebagai pending, tapi email konfirmasi belum terkirim (${d.error || "RESEND_API_KEY belum diatur"}).`;
    paintProfile();
  } catch (err) { out.className = "result err"; out.textContent = err.message; }
});
document.querySelectorAll(".webinar-form").forEach((form) => {
  form.addEventListener("submit", async (e) => {
    e.preventDefault();
    const out = form.querySelector(".result");
    out.className = "result"; out.textContent = "Mendaftar…";
    try {
      const r = await postJson("/api/outlier/webinar/register", {
        name: form.elements.name.value.trim(), email: form.elements.email.value.trim(),
        topic: form.elements.topic.value, source: "webinars",
      });
      out.textContent = r.data.email_status === "sent"
        ? "Terdaftar. Email balasan dari Resend sedang dalam perjalanan ke inbox kamu."
        : "Pendaftaran tersimpan. Email balasan menyusul begitu Resend aktif (admin sudah dinotifikasi via Telegram).";
    } catch (err) { out.className = "result err"; out.textContent = err.message; }
  });
});

// ---- analysis ------------------------------------------------------------------
const VERDICT_ID = { undervalued: "Murah (undervalued)", fair: "Wajar (fair)", overvalued: "Mahal (overvalued)", insufficient_data: "Data kurang" };
const badgeCls = (label) => (label === "undervalued" ? "good" : label === "overvalued" ? "bad" : label === "insufficient_data" ? "mid" : "mid");
function kv(k, v, extra = "") { return `<div class="cell"><div class="k">${esc(k)}</div><div class="v ${extra}">${v}</div></div>`; }
async function loadAnalysis(symbolRaw) {
  const symbol = (symbolRaw || $("analysisSymbol").value || "BBCA").trim().toUpperCase().replace(/\.JK$/, "");
  const status = $("analysisStatus"), box = $("analysisResult");
  status.className = "result"; status.textContent = `Membaca ${symbol} dari API idx…`;
  const settle = (p) => p.then((ok) => ({ ok })).catch((err) => ({ err }));
  const [q, f, t, ret, news] = await Promise.all([
    settle(api(`/api/quote?symbols=${encodeURIComponent(symbol)}`)),
    settle(api(`/api/fundamental?symbol=${encodeURIComponent(symbol)}`)),
    settle(api(`/api/technical?symbol=${encodeURIComponent(symbol)}`)),
    settle(api(`/api/returns?symbols=${encodeURIComponent(symbol)}`)),
    settle(api(`/api/news?symbol=${encodeURIComponent(symbol)}&limit=5`)),
  ]);
  if (q.err && f.err) { status.className = "result err"; status.textContent = `Tidak bisa membaca ${symbol}: ${(q.err || f.err).message}`; box.innerHTML = ""; return; }
  const quote = q.ok?.data?.[0] || {};
  const fund = f.ok?.data || {};
  const tech = t.ok?.data || {};
  const v = fund.verdict || {};
  const sig = tech.signal || {};
  const val = fund.valuation || {}, div = fund.dividend || {};
  const win = (ret.ok?.data?.[0]?.returns) || {};
  const winHtml = ["1w", "1mo", "3mo", "6mo", "1y", "3y", "5y"].filter((k) => win[k] != null).map((k) => kv(`Return ${k}`, fmtPct(win[k]), cls(win[k]))).join("");
  const newsItems = (news.ok?.data?.items || news.ok?.data?.headlines || []);
  const src = [q.ok, f.ok, t.ok].find(Boolean);
  status.textContent = `Sumber: ${src.provider}, diambil ${src.fetched_at}${src.stale ? " (stale)" : ""}${(src.warnings || []).length ? ` · ${(src.warnings || [])[0]}` : ""}`;
  box.innerHTML = `
    <h3 style="margin:4px 0 0">${esc(symbol)} <span class="muted" style="font-size:15px;font-weight:500">${esc(quote.name || fund.name || "")}</span></h3>
    <div class="kv">
      ${kv("Harga", fmtPrice(quote.price ?? tech.price))}
      ${kv("Perubahan", fmtPct(quote.change_pct), cls(quote.change_pct))}
      ${kv("P/E trailing", fmtNum(val.pe_trailing))}
      ${kv("P/B", fmtNum(val.price_to_book, 2))}
      ${kv("Div yield", div.yield_pct != null ? `${fmtNum(div.yield_pct)}%` : "t/a")}
      ${kv("Verdict", `<span class="badge ${badgeCls(v.label)}">${esc(VERDICT_ID[v.label] || v.label || "t/a")}</span> <span class="small">skor ${v.score ?? "t/a"}</span>`)}
      ${kv("Sinyal teknikal", `${esc(sig.label || "t/a")} <span class="small">skor ${sig.score ?? "t/a"}</span>`)}
      ${kv("RSI 14", fmtNum(tech.rsi14, 0))}
      ${winHtml}
    </div>
    ${(v.reasons || []).length ? `<div class="panel"><h3>Alasan verdict fundamental</h3><ul class="check">${v.reasons.slice(0, 6).map((r) => `<li>${esc(r)}</li>`).join("")}</ul></div>` : ""}
    ${(sig.reasons || []).length ? `<div class="panel"><h3>Alasan sinyal teknikal</h3><ul class="check">${sig.reasons.slice(0, 6).map((r) => `<li>${esc(r)}</li>`).join("")}</ul></div>` : ""}
    ${newsItems.length ? `<div class="panel"><h3>Berita terbaru</h3><ul class="check">${newsItems.map((n) => `<li><a href="${esc(n.url)}" target="_blank" rel="noopener">${esc(n.title)}</a> <span class="muted small">${esc(n.source || "")} · ${esc(n.published || "")}</span></li>`).join("")}</ul></div>` : ""}`;
}
$("analysisForm").addEventListener("submit", (e) => { e.preventDefault(); loadAnalysis(); });

// ---- outlook --------------------------------------------------------------------
async function loadOutlook() {
  const box = $("outlookResult");
  try {
    const envl = await api("/api/market");
    const m = envl.data, ix = m.index || {};
    const news = await api("/api/news?limit=8").catch(() => null);
    const items = news?.data?.items || [];
    box.innerHTML = `
      <div class="kv">
        ${kv("IHSG", fmtPrice(ix.price))}
        ${kv("Perubahan IHSG", fmtPct(indexPct(ix)), cls(indexPct(ix)))}
        ${kv("Saham naik", fmtInt(m.advancing), "up")}
        ${kv("Saham turun", fmtInt(m.declining), "dn")}
        ${kv("Tetap", fmtInt(m.unchanged))}
        ${kv("Terakhir diperbarui", `<span style="font-size:14px">${esc(m.refreshed_at || "")}</span>`)}
      </div>
      <div class="cols2">
        <div class="panel"><h3>Naik tertinggi (kapitalisasi &gt; 1T)</h3><div class="tblwrap"><table><tr><th>Saham</th><th>Harga</th><th>%</th></tr>${stockRows(m.gainers)}</table></div></div>
        <div class="panel"><h3>Turun terdalam</h3><div class="tblwrap"><table><tr><th>Saham</th><th>Harga</th><th>%</th></tr>${stockRows(m.losers)}</table></div></div>
      </div>
      <div class="panel"><h3>Teramai menurut nilai transaksi</h3><div class="tblwrap"><table><tr><th>Saham</th><th>Harga</th><th>%</th></tr>${stockRows(m.most_active)}</table></div></div>
      ${items.length ? `<div class="panel"><h3>Berita pasar terbaru</h3><ul class="check">${items.map((n) => `<li><a href="${esc(n.url)}" target="_blank" rel="noopener">${esc(n.title)}</a> <span class="muted small">${esc(n.source || "")}</span></li>`).join("")}</ul></div>` : ""}
      <p class="muted small">Sumber: ${esc(envl.provider)} lewat snapshot idx · ${esc(envl.fetched_at)}${envl.stale ? " · stale" : ""}</p>`;
  } catch (e) {
    box.innerHTML = `<p class="result err">Outlook tidak tersedia: ${esc(e.message)}</p>`;
  }
}

// ---- ratings ---------------------------------------------------------------------
const WATCHLIST = ["BBCA", "BBRI", "BMRI", "TLKM", "ASII", "GOTO", "ADRO", "ITMG"];
function starsFor(v) {
  if (!v || v.label === "insufficient_data") return `<span class="muted">data kurang</span>`;
  const n = v.score >= 3 ? 5 : v.score >= 1 ? 4 : v.score > -1 ? 3 : v.score >= -3 ? 2 : 1;
  return `<span class="stars" aria-label="${n} dari 5 bintang">${"★".repeat(n)}<span style="opacity:.3">${"★".repeat(5 - n)}</span></span>`;
}
async function loadRatings() {
  const box = $("ratingsResult");
  const settle = (p) => p.then((ok) => ({ ok })).catch((err) => ({ err }));
  const rows = await Promise.all(WATCHLIST.map(async (s) => {
    const [q, f] = await Promise.all([
      settle(api(`/api/quote?symbols=${s}`)),
      settle(api(`/api/fundamental?symbol=${s}`)),
    ]);
    return { s, quote: q.ok?.data?.[0] || {}, fund: f.ok?.data || {}, err: f.err || q.err };
  }));
  const okRows = rows.filter((r) => r.fund.verdict);
  if (!okRows.length) { box.innerHTML = `<p class="result err">Ratings tidak tersedia: ${esc(rows.find((r) => r.err)?.err?.message || "data kosong")}</p>`; return; }
  const trs = okRows.map(({ s, quote, fund }) => {
    const v = fund.verdict, val = fund.valuation || {}, div = fund.dividend || {};
    return `<tr><td><b>${esc(s)}</b> <span class="muted">${esc(quote.name || fund.name || "")}</span></td>
      <td>${fmtPrice(quote.price)}</td><td class="${cls(quote.change_pct)}">${fmtPct(quote.change_pct)}</td>
      <td><span class="badge ${badgeCls(v.label)}">${esc(VERDICT_ID[v.label] || v.label)}</span> <span class="muted">skor ${v.score} · ${v.inputs_available} input</span></td>
      <td>${starsFor(v)}</td><td>${fmtNum(val.pe_trailing)}</td><td>${fmtNum(val.price_to_book, 2)}</td>
      <td>${div.yield_pct != null ? `${fmtNum(div.yield_pct)}%` : "t/a"}</td>
      <td style="text-align:left;max-width:340px"><span class="muted">${esc((v.reasons || []).slice(0, 2).join(" · "))}</span></td></tr>`;
  }).join("");
  box.innerHTML = `<div class="panel" style="margin-top:0"><div class="tblwrap"><table>
    <tr><th>Saham</th><th>Harga</th><th>%</th><th>Verdict</th><th>Rating</th><th>P/E</th><th>P/B</th><th>Yield</th><th>Alasan utama</th></tr>
    ${trs}</table></div>
    <p class="muted small">Rating bintang diturunkan dari skor verdict fundamental idx (sedang untuk label wajar), bukan opini analis. Klik Analysis untuk bedah satu saham ${WATCHLIST.map((s) => `<a href="#/analysis" data-sym="${s}">${s}</a>`).join(" · ")}.</p></div>`;
  box.querySelectorAll("[data-sym]").forEach((a) => a.addEventListener("click", () => { $("analysisSymbol").value = a.dataset.sym; loaded.delete("analysis"); }));
}

// ---- admin panel ------------------------------------------------------------------
const adminHeaders = () => ({ "x-admin-token": $("adminToken").value.trim() });
const adminOut = (obj) => { $("adminOut").textContent = typeof obj === "string" ? obj : JSON.stringify(obj, null, 2); };
async function adminCall(label, fn) {
  try { adminOut(`${label}…`); adminOut(await fn()); }
  catch (e) { adminOut(`${label} GAGAL: ${e.message}\n(pastikan ADMIN_TOKEN benar dan permission token sudah di-set)`); }
}
$("adminHealth").addEventListener("click", () => adminCall("Cek koneksi", () => api("/api/outlier/admin/health", { headers: adminHeaders() })));
$("adminStats").addEventListener("click", () => adminCall("Statistik", () => api("/api/outlier/admin/stats", { headers: adminHeaders() })));
$("adminTestEmail").addEventListener("click", () => {
  const to = prompt("Kirim email test Resend ke alamat:");
  if (to) adminCall("Test Resend", () => postJson("/api/outlier/admin/resend/test", { to: to.trim() }, adminHeaders()));
});
$("adminTestTelegram").addEventListener("click", () => adminCall("Test Telegram", () => postJson("/api/outlier/admin/telegram/test", {}, adminHeaders())));
let lastCampaignId = null;
$("campDraft").addEventListener("click", () => adminCall("Simpan draft", async () => {
  const r = await postJson("/api/outlier/admin/campaigns", { subject: $("campSubject").value.trim(), text: $("campBody").value }, adminHeaders());
  lastCampaignId = r.data.id;
  $("campIdText").textContent = `Draft campaign #${r.data.id} tersimpan di D1.`;
  return r;
}));
$("campSend").addEventListener("click", () => {
  if (!lastCampaignId) { adminOut("Belum ada draft. Klik \"Simpan sebagai draft\" dulu, subject & isi wajib diisi."); return; }
  adminCall("Kirim campaign", () => postJson(`/api/outlier/admin/campaigns/${lastCampaignId}/send`, {}, adminHeaders()));
});

// ---- boot --------------------------------------------------------------------
paintProfile();
route();
loadConfig();
loadMarketBand();
