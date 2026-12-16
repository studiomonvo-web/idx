'use strict';
/* Demo auth (no server yet): accounts live in localStorage, passwords stored as salted SHA-256.
   This is a placeholder for a real backend later — do NOT reuse real passwords here. */
const DB_KEY = 'idxdesk_users_v1';
const SESS_KEY = 'idxdesk_session_v1';
const NEXT_KEY = 'idxdesk_next';

const loadUsers = () => { try { return JSON.parse(localStorage.getItem(DB_KEY) || '{}'); } catch { return {}; } };
const saveUsers = (u) => localStorage.setItem(DB_KEY, JSON.stringify(u));
const currentUser = () => { try { return JSON.parse(localStorage.getItem(SESS_KEY) || 'null'); } catch { return null; } };

async function hashPassword(password, salt) {
  const input = `${salt}:${password}`;
  if (window.crypto?.subtle) {
    const buf = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(input));
    return [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, '0')).join('');
  }
  // Fallback for non-secure contexts (not crypto-grade; demo only)
  let h = 5381; let out = '';
  for (let r = 0; r < 50; r++) for (const ch of input + out) h = ((h << 5) + h + ch.charCodeAt(0)) >>> 0;
  out = h.toString(16);
  return `fallback:${out}`;
}
const newSalt = () => Math.random().toString(36).slice(2) + Date.now().toString(36);

async function registerUser({ name, email, password }) {
  email = email.trim().toLowerCase();
  if (!name.trim()) throw new Error('Nama lengkap wajib diisi.');
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) throw new Error('Format email belum benar.');
  if (password.length < 8) throw new Error('Password minimal 8 karakter.');
  const users = loadUsers();
  if (users[email]) throw new Error('Email ini sudah terdaftar. Silakan masuk.');
  const salt = newSalt();
  users[email] = { name: name.trim(), salt, passHash: await hashPassword(password, salt), createdAt: new Date().toISOString() };
  saveUsers(users);
  return { email, name: users[email].name };
}
async function loginUser(email, password) {
  email = email.trim().toLowerCase();
  const user = loadUsers()[email];
  if (!user) throw new Error('Akun tidak ditemukan. Daftar dulu yuk.');
  const hash = await hashPassword(password, user.salt);
  if (hash !== user.passHash) throw new Error('Password salah. Coba lagi ya.');
  return { email, name: user.name };
}
async function demoLogin() {
  const email = 'demo@idxdesk.local';
  if (!loadUsers()[email]) await registerUser({ name: 'Pengguna Demo', email, password: 'Demo1234!' });
  return loginUser(email, 'Demo1234!');
}
function afterLogin(user) {
  localStorage.setItem(SESS_KEY, JSON.stringify({ ...user, loginAt: new Date().toISOString() }));
  const next = sessionStorage.getItem(NEXT_KEY) || '/terminal';
  sessionStorage.removeItem(NEXT_KEY);
  location.href = next;
}
function logout() {
  localStorage.removeItem(SESS_KEY);
  renderAuthState();
}

/* ---------- DOM ---------- */
const modal = document.getElementById('authModal');
const loginForm = document.getElementById('loginForm');
const signupForm = document.getElementById('signupForm');

function setTab(tab) {
  document.getElementById('tabLogin').classList.toggle('active', tab === 'login');
  document.getElementById('tabSignup').classList.toggle('active', tab === 'signup');
  loginForm.hidden = tab !== 'login';
  signupForm.hidden = tab !== 'signup';
  for (const id of ['loginError', 'signupError']) document.getElementById(id).hidden = true;
}
function openAuth(tab = 'signup') {
  setTab(tab);
  modal.hidden = false;
  document.body.style.overflow = 'hidden';
  setTimeout(() => document.querySelector(tab === 'login' ? '#loginEmail' : '#suName')?.focus(), 60);
}
function closeAuth() { modal.hidden = true; document.body.style.overflow = ''; }
document.getElementById('authClose')?.addEventListener('click', closeAuth);
modal?.querySelector('[data-close-auth]')?.addEventListener('click', closeAuth);
document.addEventListener('keydown', (e) => { if (e.key === 'Escape' && modal && !modal.hidden) closeAuth(); });
document.getElementById('tabLogin')?.addEventListener('click', () => setTab('login'));
document.getElementById('tabSignup')?.addEventListener('click', () => setTab('signup'));
document.querySelectorAll('[data-switch-tab]').forEach((b) => b.addEventListener('click', () => setTab(b.dataset.switchTab)));
document.querySelectorAll('[data-auth]').forEach((b) => b.addEventListener('click', () => openAuth(b.dataset.auth)));
document.querySelectorAll('[data-gate]').forEach((b) => b.addEventListener('click', () => {
  const user = currentUser();
  if (user) { location.href = b.dataset.next || '/terminal'; return; }
  if (b.dataset.next) sessionStorage.setItem(NEXT_KEY, b.dataset.next);
  openAuth('signup');
}));
document.getElementById('logoutBtn')?.addEventListener('click', logout);

function showFormError(id, msg) { const el = document.getElementById(id); el.textContent = msg; el.hidden = false; }
signupForm?.addEventListener('submit', async (e) => {
  e.preventDefault();
  const name = document.getElementById('suName').value;
  const email = document.getElementById('suEmail').value;
  const pass = document.getElementById('suPass').value;
  const pass2 = document.getElementById('suPass2').value;
  if (pass !== pass2) return showFormError('signupError', 'Konfirmasi password tidak sama.');
  try { afterLogin(await registerUser({ name, email, password: pass })); }
  catch (err) { showFormError('signupError', err.message); }
});
loginForm?.addEventListener('submit', async (e) => {
  e.preventDefault();
  try { afterLogin(await loginUser(document.getElementById('loginEmail').value, document.getElementById('loginPass').value)); }
  catch (err) { showFormError('loginError', err.message); }
});
document.getElementById('demoLoginBtn')?.addEventListener('click', async () => {
  try { afterLogin(await demoLogin()); } catch (err) { showFormError('loginError', err.message); }
});

function renderAuthState() {
  const user = currentUser();
  document.getElementById('authButtons').hidden = !!user;
  const chip = document.getElementById('userChip');
  chip.hidden = !user;
  if (user) {
    document.getElementById('userName').textContent = user.name;
    document.getElementById('userAvatar').textContent = (user.name || 'U').trim().charAt(0).toUpperCase();
  }
  return user;
}
renderAuthState();
if (new URLSearchParams(location.search).get('auth') === 'login') openAuth('login');
if (new URLSearchParams(location.search).get('next') === 'terminal') sessionStorage.setItem(NEXT_KEY, '/terminal');
document.getElementById('year').textContent = new Date().getFullYear();

/* ---------- landing live preview (same public API as the terminal) ---------- */
const fmtIDR = new Intl.NumberFormat('id-ID', { maximumFractionDigits: 0 });
const fmtPctID = (v) => v == null ? '—' : `${v > 0 ? '+' : ''}${v.toFixed(2).replace('.', ',')}%`;
async function loadPreview() {
  try {
    const [overview, chart] = await Promise.all([
      fetch('/api/overview').then((r) => r.json()),
      fetch('/api/chart?symbol=BBCA.JK&range=1mo').then((r) => r.json()).catch(() => null),
    ]);
    const byLabel = Object.fromEntries((overview.watchlist || []).map((q) => [q.label, q]));
    const ihsg = byLabel.IHSG;
    if (ihsg) {
      const el = document.getElementById('heroIhsg');
      el.textContent = `${new Intl.NumberFormat('id-ID', { minimumFractionDigits: 2, maximumFractionDigits: 2 }).format(ihsg.price)} (${fmtPctID(ihsg.changePct)})`;
      el.style.color = ihsg.changePct >= 0 ? '#00d563' : '#ff4545';
    }
    document.querySelectorAll('[data-pv-row]').forEach((row) => {
      const q = byLabel[row.dataset.pvRow]; if (!q) return;
      row.querySelector('.pv-price').textContent = fmtIDR.format(q.price);
      const pct = row.querySelector('.pv-pct');
      pct.textContent = fmtPctID(q.changePct);
      pct.className = `pv-pct ${q.changePct >= 0 ? 'pv-up' : 'pv-down'}`;
    });
    if (chart?.points?.length) drawPreviewChart(chart.points);
  } catch { /* preview is decorative; terminal itself reports source errors */ }
}
function drawPreviewChart(points) {
  const canvas = document.getElementById('previewChart'); if (!canvas) return;
  const ctx = canvas.getContext('2d');
  const W = canvas.width, H = canvas.height, pad = 8;
  const closes = points.map((p) => p.c);
  const min = Math.min(...closes), max = Math.max(...closes), rng = (max - min) || 1;
  const up = closes[closes.length - 1] >= closes[0];
  ctx.clearRect(0, 0, W, H);
  ctx.strokeStyle = '#262626'; ctx.lineWidth = 1;
  for (let i = 1; i < 4; i++) { const y = (H / 4) * i; ctx.beginPath(); ctx.moveTo(0, y); ctx.lineTo(W, y); ctx.stroke(); }
  ctx.beginPath();
  closes.forEach((v, i) => {
    const x = pad + (i / (closes.length - 1)) * (W - pad * 2);
    const y = H - pad - ((v - min) / rng) * (H - pad * 2);
    i ? ctx.lineTo(x, y) : ctx.moveTo(x, y);
  });
  ctx.strokeStyle = up ? '#00d563' : '#ff4545'; ctx.lineWidth = 3; ctx.lineJoin = 'round'; ctx.stroke();
  ctx.lineTo(W - pad, H - pad); ctx.lineTo(pad, H - pad); ctx.closePath();
  ctx.fillStyle = up ? 'rgba(0,213,99,.12)' : 'rgba(255,69,69,.12)'; ctx.fill();
}
loadPreview();
setInterval(loadPreview, 60_000);
