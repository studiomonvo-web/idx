# IDX/DESK Terminal

Web app gaya terminal Bloomberg untuk pasar Indonesia — dibangun di atas repo
[`idx`](https://github.com/fzn0x/idx) (Rust CLI/MCP + data universe & brokers yang
dibundel). Folder ini **standalone**: server Node tanpa dependensi, tidak mengubah
kode Rust maupun Cloudflare Worker yang sudah ada.

## Menjalankan

```sh
cd terminal-web
node server.mjs        # atau: npm start
# buka http://localhost:4173  -> landing page (public)
# daftar / masuk (demo lokal, tanpa server) -> full access di http://localhost:4173/terminal
```

Rute: `/` landing page, `/terminal` (alias `/app`) terminal Bloomberg-style.
Terminal terkunci gate client-side: tanpa sesi login di localStorage, pengunjung
dilempar balik ke landing dengan form login terbuka. Akun demo tersimpan lokal
(password SHA-256 + salt) — belum ke server, jangan pakai password penting.
Ada tombol **Masuk Demo 1-Klik** di form login untuk lihat-lihat tanpa daftar.

Port bisa diganti: `PORT=8080 node server.mjs`. Tidak ada API key, tidak ada
fitur AI — semua data dari endpoint publik.

## Apa saja isinya

| Bagian | Sumber data (live) |
|---|---|
| Ticker tape, watchlist (20 emiten), indeks global, gainers/losers | Yahoo Finance chart API (`query2.finance.yahoo.com`), % perubahan terhadap close hari bursa sebelumnya |
| Chart interaktif OHLCV + volume + crosshair, rentang 1D–5Y, posisi 52 minggu | Yahoo Finance chart API per simbol (termasuk simbol apa pun dari pencarian) |
| Pencarian emiten (955 emiten) | `../data/universe.csv` milik repo idx |
| Berita pasar | RSS CNBC Indonesia (market + entrepreneur), 30 judul terbaru |
| Video | RSS YouTube kanal resmi **Indonesia Stock Exchange (@idx_bei)** & **IDX Channel**; klik kartu → embed `youtube-nocookie` |
| Learning | 6 modul (IHSG, lot/tick, fundamental, teknikal, dividen, risiko), glossary yang bisa dicari, kuis interaktif — tombol "coba di terminal" melompat ke chart emiten terkait |

Refresh otomatis: kutipan & chart tiap 60 detik, berita tiap 5 menit, video
di-cache 15 menit di server. Status sesi bursa (Senin–Jumat 09.00–11.30 & 13.30–16.00 WIB)
ditampilkan di header bersama jam WIB live.

## Endpoint API (format JSON)

- `GET /api/overview` — watchlist + indeks dengan harga, perubahan harian, sparkline 30 hari
- `GET /api/chart?symbol=BBCA.JK&range=1mo` — OHLCV points (range: `1d 5d 1mo 3mo 6mo 1y 5y max`)
- `GET /api/news` — berita CNBC terbaru
- `GET /api/videos` — video terbaru kedua kanal IDX
- `GET /api/search?q=GOTO` — cari emiten di universe IDX
- `GET /api/health`

Simbol IDX memakai sufiks `.JK` (mis. `BBCA.JK`); indeks: `^JKSE`, `^IXIC`, `^GSPC`,
`^N225`, `^HSI`, `^STI`; komoditas: `USDIDR=X`, `GC=F`, `CL=F`, `BTC-USD`.

## Struktur

```
server.mjs            proxy + cache + static server (Node >=18, zero deps)
public/index.html     landing page publik (hero, materi, fitur, harga, FAQ)
public/landing.css    tema landing hitam + kuning, headline display besar
public/auth.js        signup/login demo (localStorage), modal auth, preview live hero
public/terminal.html  layout terminal + video + learning (route /terminal, gated)
public/styles.css     tema Bloomberg Terminal untuk halaman terminal
public/app.js         chart canvas, tape, watchlist, modal video, glossary, kuis
```

## Catatan

- Harga bersifat *delayed* sesuai kebijakan sumber (Yahoo Finance). Bukan rekomendasi investasi.
- Repo idx versi Rust tetap bisa dipakai seperti biasa (`cargo run`, `idx mcp`, dsb.) — terminal web ini hanya membaca `data/universe.csv` darinya.
