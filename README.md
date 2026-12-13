# Sistem Ticketing Wisata Terusan (Proyek PBW)

Arsitektur **Monorepo Microservice** untuk sistem pemesanan, pembayaran QRIS Sandbox, penerbitan E-Tiket terenkripsi, dan pemindaian QR gerbang wahana secara *real-time*.

## Daftar Port Layanan Lokal
- **Frontend (React/Vite):** `http://localhost:5173`
- **Auth & User Service:** `http://localhost:4001`
- **Catalog & Order Service:** `http://localhost:4002`
- **Payment & Notification Service:** `http://localhost:4003`
- **Ticketing & Gate Scanner Service:** `http://localhost:4004`

## Setup Awal
1. Salin file `.env.example` menjadi `.env` di masing-masing folder service dan `frontend/`.
2. Isi kredensial Neon PostgreSQL, Brevo API, QRIS Sandbox, dan Cloudflare Turnstile.
3. Jalankan `npm install` dan `npm run dev` pada masing-masing direktori layanan.
