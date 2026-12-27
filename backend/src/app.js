import 'dotenv/config';
import express from 'express';
import cors from 'cors';
import fs from 'fs';
import path from 'path';

import { getAllowedOrigins } from './config/env.js';
import authRoutes from './services/auth/auth.routes.js';
import catalogRoutes from './services/catalog/catalog.routes.js';
import paymentRoutes from './services/payment/payment.routes.js';
import ticketingRoutes from './services/ticketing/ticketing.routes.js';
import adminRoutes from './services/admin/admin.routes.js';

const app = express();

app.disable('x-powered-by');
app.set('trust proxy', 1);

const NO_STORE_PATHS = new Set([
  '/ticket',
  '/payment',
  '/riwayat',
  '/history',
  '/auth',
  '/forgot-password',
  '/admin-login',
  '/admin',
  '/dashboard',
  '/scanner'
]);

const ADMIN_MODULES = new Set([
  'loket',
  'transaksi',
  'pengunjung',
  'layanan',
  'keuangan',
  'laporan',
  'master',
  'promo',
  'gerbang',
  'sistem'
]);

function appendQuery(originalUrl, targetPath) {
  const qIndex = originalUrl.indexOf('?');
  const queryStr = qIndex >= 0 ? originalUrl.slice(qIndex) : '';
  return `${targetPath}${queryStr}`;
}

app.use((req, res, next) => {
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('X-Frame-Options', 'DENY');
  res.setHeader('Referrer-Policy', 'no-referrer');
  res.setHeader('Permissions-Policy', 'camera=(self), microphone=(), geolocation=()');
  res.setHeader('Cross-Origin-Opener-Policy', 'same-origin');

  if (req.secure || req.headers['x-forwarded-proto'] === 'https') {
    res.setHeader('Strict-Transport-Security', 'max-age=31536000; includeSubDomains');
  }

  if (
    req.path.startsWith('/api/') ||
    req.path.startsWith('/admin') ||
    NO_STORE_PATHS.has(req.path)
  ) {
    res.setHeader('Cache-Control', 'no-store');
  }
  next();
});

const allowedOrigins = getAllowedOrigins();
app.use(
  cors({
    origin(origin, callback) {
      if (!origin || allowedOrigins.has(origin)) {
        return callback(null, true);
      }
      return callback(null, false);
    },
    methods: ['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS'],
    allowedHeaders: ['Content-Type', 'Authorization', 'X-Session-Token']
  })
);

app.use(express.json({ limit: '100kb' }));

// Sajikan halaman clean URL & redirect URL lama (.html) saat berjalan di server biasa
// (Rute statis /storage dihapus agar PDF tiket tidak bisa diunduh tanpa token HMAC)
if (!process.env.NETLIFY && !process.env.AWS_LAMBDA_FUNCTION_NAME) {
  const frontendDir = path.resolve(process.cwd(), 'frontend');
  const adminDir = path.join(frontendDir, 'admin');

  const cleanPageMap = {
    '/': 'index.html',
    '/pesan': 'index.html',
    '/riwayat': 'history.html',
    '/history': 'history.html',
    '/auth': 'auth.html',
    '/forgot-password': 'forgot-password.html',
    '/admin-login': 'admin-login.html',
    '/admin': 'admin.html',
    '/dashboard': 'admin.html',
    '/scanner': 'scanner.html',
    '/payment': 'payment.html',
    '/ticket': 'ticket.html'
  };

  const legacyRedirectMap = {
    '/index.html': '/',
    '/history.html': '/riwayat',
    '/auth.html': '/auth',
    '/forgot-password.html': '/forgot-password',
    '/admin-login.html': '/admin-login',
    '/admin.html': '/admin',
    '/admin/index.html': '/admin',
    '/scanner.html': '/scanner',
    '/payment.html': '/payment',
    '/ticket.html': '/ticket'
  };

  for (const [legacyPath, targetPath] of Object.entries(legacyRedirectMap)) {
    app.get(legacyPath, (req, res) => {
      return res.redirect(301, appendQuery(req.originalUrl, targetPath));
    });
  }

  for (const [cleanPath, htmlFile] of Object.entries(cleanPageMap)) {
    app.get(cleanPath, (_req, res) => {
      return res.sendFile(path.join(frontendDir, htmlFile));
    });
  }

  // Routing hub subfolder admin: /admin/<modul> & /admin/<modul>/
  app.get(['/admin/:module', '/admin/:module/'], (req, res, next) => {
    const mod = String(req.params.module || '').toLowerCase();
    if (!ADMIN_MODULES.has(mod)) return next();

    const target = path.resolve(adminDir, mod, 'index.html');
    if (!target.startsWith(adminDir + path.sep) || !fs.existsSync(target)) {
      return next();
    }
    return res.sendFile(target);
  });

  // Routing file fitur dalam subfolder admin: /admin/<modul>/<halaman> (dan redirect 301 dari .html)
  app.get('/admin/:module/:page', (req, res, next) => {
    const mod = String(req.params.module || '').toLowerCase();
    const rawPage = String(req.params.page || '');
    if (!ADMIN_MODULES.has(mod)) return next();

    if (rawPage === 'index' || rawPage === 'index.html') {
      return res.redirect(301, appendQuery(req.originalUrl, `/admin/${mod}/`));
    }

    if (rawPage.endsWith('.html')) {
      const slug = rawPage.slice(0, -5);
      if (!/^[a-z0-9-]+$/.test(slug)) return next();
      const target = path.resolve(adminDir, mod, `${slug}.html`);
      if (!target.startsWith(adminDir + path.sep) || !fs.existsSync(target)) {
        return next();
      }
      return res.redirect(301, appendQuery(req.originalUrl, `/admin/${mod}/${slug}`));
    }

    if (!/^[a-z0-9-]+$/.test(rawPage)) return next();
    const target = path.resolve(adminDir, mod, `${rawPage}.html`);
    if (!target.startsWith(adminDir + path.sep) || !fs.existsSync(target)) {
      return next();
    }
    return res.sendFile(target);
  });

  app.use(express.static(frontendDir, { index: false, dotfiles: 'ignore' }));
}

app.get('/cek-tiket', (_req, res) => res.sendFile(path.join(frontendDir, 'cek-tiket.html')));

// 4 Microservice REST API Routes
app.use('/api/auth', authRoutes);
app.use('/api/catalog', catalogRoutes);
app.use('/api', catalogRoutes);
app.use('/api/payments', paymentRoutes);
app.use('/api', ticketingRoutes);
app.use('/api/admin', adminRoutes);

app.get('/api/health', (_req, res) => {
  res.json({ status: 'ok', timestamp: new Date().toISOString() });
});

// Global error handler — hindari kebocoran stack trace / detail internal
app.use((err, _req, res, _next) => {
  if (err?.type === 'entity.parse.failed') {
    return res.status(400).json({ error: 'Format JSON tidak valid.' });
  }
  if (err?.type === 'entity.too.large' || err?.code === 'LIMIT_FILE_SIZE') {
    return res.status(413).json({ error: 'Ukuran data atau file melebihi batas maksimal.' });
  }
  if (err?.code === 'INVALID_FILE_TYPE') {
    return res.status(400).json({ error: err.message });
  }
  console.error('[UNHANDLED ERROR]', err?.message || err);
  return res.status(500).json({ error: 'Terjadi kesalahan pada server.' });
});

export default app;