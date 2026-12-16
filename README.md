# Sistem Ticketing Wisata Terusan Terintegrasi (PBW 3B1)

Implementasi arsitektur **4 Microservice Logis (REST API)**, **Neon PostgreSQL**, **Brevo Email API**, **QRIS Sandbox + Webhook**, **Cloudflare Turnstile**, **Tokenized Link (UUIDv4 + HMAC-SHA256)**, dan **Real-Time QR Scanner (`html5-qrcode` + SSE)**.

## Struktur Proyek
- `database/schema.sql` — 14 tabel relasional sesuai ERD (Neon PostgreSQL).
- `database/seed.sql` — Data awal destinasi, wahana, paket bundling, promo, dan akun default.
- `backend/src/config/` — Koneksi pooled Neon PostgreSQL (`db.js`) & helper SSE real-time (`sse.js`).
- `backend/src/utils/` — Tokenization HMAC-SHA256 (`token.js`), generator E-Tiket PDF (`pdf.js`), integrasi Brevo (`brevo.js`), Turnstile (`turnstile.js`), dan QRIS Sandbox (`qris.js`).
- `backend/src/services/` — 4 modul layanan logis:
  1. `auth/` — Autentikasi, RBAC, Turnstile, OTP Lupa Password via Brevo.
  2. `catalog/` — Katalog wisata/wahana, kalkulator custom, promo, Guest Checkout, Kasir Loket, Bulk Import CSV.
  3. `payment/` — Generate QRIS Sandbox, Webhook Settlement/Expired, penerbitan E-Tiket PDF & email Brevo.
  4. `ticketing/` — View E-Tiket bertoken, pengajuan Re-schedule + WA, Validasi Scan QR real-time + email apresiasi (+1 jam), dan Laporan Manajemen.
- `frontend/` — Antarmuka responsif (Katalog & Checkout, Pembayaran QRIS, E-Tiket Interaktif, Portal Scanner HP, Auth + Turnstile, Dashboard Admin/Loket).

## Cara Menjalankan
1. Salin `.env.example` menjadi `.env` dan isi kredensial Neon PostgreSQL, Brevo, Cloudflare Turnstile, serta QRIS Sandbox.
2. Instal dependensi:
   ```bash
   npm install
   ```
3. Jalankan migrasi & seeding ke Neon PostgreSQL:
   ```bash
   npm run db:migrate
   npm run db:seed
   ```
4. Jalankan server:
   ```bash
   npm run dev
   ```
5. Buka `http://localhost:3000` di browser.
