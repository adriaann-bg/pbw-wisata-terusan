import { Router } from 'express';
import bcrypt from 'bcryptjs';
import jwt from 'jsonwebtoken';
import crypto from 'crypto';
import { pool, query } from '../../config/db.js';
import { getJwtSecret } from '../../config/env.js';
import { verifyTurnstileToken } from '../../utils/turnstile.js';
import { sendBrevoEmail } from '../../utils/brevo.js';
import { authenticateJwt } from '../../middleware/auth.js';
import { createRateLimiter } from '../../middleware/rateLimit.js';
import { escapeHtml, isValidEmail, isValidPhone, sendServerError } from '../../utils/security.js';

const router = Router();

let dummyHashPromise = null;
function getDummyHash() {
  if (!dummyHashPromise) {
    dummyHashPromise = bcrypt.hash('timing-guard-placeholder', 10);
  }
  return dummyHashPromise;
}

const registerLimiter = createRateLimiter({
  scope: 'auth-register',
  windowMs: 15 * 60 * 1000,
  max: 5
});

const loginLimiter = createRateLimiter({
  scope: 'auth-login',
  windowMs: 15 * 60 * 1000,
  max: 10,
  keyFn: (req) => `${req.ip}:${String(req.body?.email || '').trim().toLowerCase()}`
});

// Dilonggarkan karena pembatasan utama memakai cooldown bertingkat di database
const forgotLimiter = createRateLimiter({
  scope: 'auth-forgot',
  windowMs: 15 * 60 * 1000,
  max: 20,
  keyFn: (req) => `${req.ip}:${String(req.body?.email || '').trim().toLowerCase()}`,
  message: 'Permintaan terlalu sering dari perangkat ini. Silakan tunggu beberapa menit.'
});

const resetLimiter = createRateLimiter({
  scope: 'auth-reset',
  windowMs: 15 * 60 * 1000,
  max: 10,
  keyFn: (req) => `${req.ip}:${String(req.body?.email || '').trim().toLowerCase()}`
});

function getOtpCooldownSeconds(attemptNumber) {
  if (attemptNumber <= 3) return 60;      // Pengiriman 1–3: 1 menit
  if (attemptNumber <= 5) return 300;     // Pengiriman 4–5: 5 menit
  return 900;                             // Pengiriman 6+: 15 menit
}

function formatDurationId(seconds) {
  const s = Math.max(1, Math.ceil(Number(seconds) || 0));
  if (s >= 60) {
    const m = Math.floor(s / 60);
    const rem = s % 60;
    return rem > 0 ? `${m} menit ${rem} detik` : `${m} menit`;
  }
  return `${s} detik`;
}

function getBaseFrontendUrl(req) {
  const envUrl = String(process.env.FRONTEND_URL || process.env.APP_BASE_URL || '').trim();
  if (envUrl) return envUrl.replace(/\/+$/, '');
  const proto = req.headers['x-forwarded-proto'] || req.protocol || 'http';
  const host = req.headers['x-forwarded-host'] || req.get('host') || 'localhost:3000';
  return `${proto}://${host}`;
}

function buildDuolingoOtpEmailHtml({ fullName, otp, resetLink }) {
  const safeName = escapeHtml(fullName || 'Sobat Wisata');
  const safeOtp = escapeHtml(otp);
  const safeLink = escapeHtml(resetLink);

  return `
  <!DOCTYPE html>
  <html lang="id">
  <head>
    <meta charset="UTF-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1.0" />
    <title>Kode OTP Wisata Terusan</title>
  </head>
  <body style="margin:0;padding:0;background-color:#F0F9FF;font-family:'Segoe UI',Roboto,Helvetica,Arial,sans-serif;color:#1E293B;">
    <table role="presentation" width="100%" cellspacing="0" cellpadding="0" border="0" style="background-color:#F0F9FF;padding:28px 12px;">
      <tr>
        <td align="center">
          <table role="presentation" width="100%" cellspacing="0" cellpadding="0" border="0" style="max-width:520px;background-color:#FFFFFF;border-radius:20px;border:2px solid #E2E8F0;overflow:hidden;">
            <!-- Header Cerah -->
            <tr>
              <td align="center" style="background-color:#58CC02;padding:26px 24px 22px 24px;border-bottom:4px solid #46A302;">
                <div style="display:inline-block;background-color:#FFFFFF;color:#46A302;font-weight:800;font-size:12px;letter-spacing:1.2px;padding:6px 14px;border-radius:999px;text-transform:uppercase;margin-bottom:10px;">
                  Wisata Terusan
                </div>
                <h1 style="margin:0;font-size:24px;line-height:1.25;font-weight:800;color:#FFFFFF;">
                  Reset Kata Sandi Kamu
                </h1>
              </td>
            </tr>

            <!-- Isi Utama -->
            <tr>
              <td style="padding:28px 26px 24px 26px;">
                <p style="margin:0 0 12px 0;font-size:16px;line-height:1.5;font-weight:700;color:#0F172A;">
                  Halo, ${safeName}! 👋
                </p>
                <p style="margin:0 0 20px 0;font-size:14px;line-height:1.6;color:#475569;">
                  Kami menerima permintaan untuk mengganti kata sandi akun kamu. Gunakan kode verifikasi 6 digit di bawah ini:
                </p>

                <!-- Kotak Kode OTP (mudah diblok / disalin sekali tap) -->
                <table role="presentation" width="100%" cellspacing="0" cellpadding="0" border="0" style="margin:0 0 18px 0;">
                  <tr>
                    <td align="center" style="background-color:#FFFBEB;border:2px solid #F59E0B;border-radius:16px;padding:20px 14px;">
                      <div style="font-size:11px;font-weight:800;letter-spacing:1.2px;color:#B45309;text-transform:uppercase;margin-bottom:8px;">
                        Kode OTP Kamu (Tap &amp; Salin)
                      </div>
                      <div style="font-family:'Courier New',Courier,monospace;font-size:36px;line-height:1.1;font-weight:900;letter-spacing:10px;color:#0F172A;user-select:all;-webkit-user-select:all;">
                        ${safeOtp}
                      </div>
                    </td>
                  </tr>
                </table>

                <!-- Tombol Aksi Utama (Auto-fill Email & OTP) -->
                <table role="presentation" width="100%" cellspacing="0" cellpadding="0" border="0" style="margin:0 0 20px 0;">
                  <tr>
                    <td align="center">
                      <a href="${safeLink}"
                         style="display:inline-block;width:100%;max-width:340px;box-sizing:border-box;background-color:#1CB0F6;color:#FFFFFF;text-decoration:none;font-size:15px;font-weight:800;text-align:center;padding:14px 20px;border-radius:14px;border-bottom:4px solid #1899D6;">
                        Isi Kode OTP Otomatis &amp; Ganti Password
                      </a>
                    </td>
                  </tr>
                </table>

                <!-- Info Masa Berlaku -->
                <table role="presentation" width="100%" cellspacing="0" cellpadding="0" border="0">
                  <tr>
                    <td style="background-color:#F1F5F9;border-radius:12px;padding:12px 14px;font-size:12px;line-height:1.5;color:#475569;">
                      <strong style="color:#0F172A;">Penting:</strong> Kode ini berlaku selama <strong style="color:#E11D48;">5 menit</strong>. Demi keamanan, jangan bagikan kode ini kepada siapa pun.
                    </td>
                  </tr>
                </table>
              </td>
            </tr>

            <!-- Footer -->
            <tr>
              <td align="center" style="background-color:#F8FAFC;border-top:1px solid #E2E8F0;padding:16px 24px;font-size:12px;line-height:1.5;color:#64748B;">
                Jika kamu tidak merasa meminta reset kata sandi, abaikan saja email ini.<br />
                &copy; ${new Date().getFullYear()} <strong style="color:#0F766E;">Wisata Terusan Terpadu</strong>
              </td>
            </tr>
          </table>
        </td>
      </tr>
    </table>
  </body>
  </html>`;
}

// POST /api/auth/register
router.post('/register', registerLimiter, async (req, res) => {
  try {
    const { full_name, email, password, phone_number, turnstile_token } = req.body || {};
    const turnstile = await verifyTurnstileToken(turnstile_token, req.ip);
    if (!turnstile.success) {
      return res.status(400).json({ error: turnstile.error || 'Verifikasi anti-bot Cloudflare Turnstile gagal.' });
    }

    const cleanName = String(full_name || '').trim();
    const cleanEmail = String(email || '').trim().toLowerCase();
    const cleanPhone = String(phone_number || '').trim();

    if (cleanName.length < 2 || cleanName.length > 100) {
      return res.status(400).json({ error: 'Nama lengkap harus 2–100 karakter.' });
    }
    if (!isValidEmail(cleanEmail)) {
      return res.status(400).json({ error: 'Format email tidak valid.' });
    }
    if (!isValidPhone(cleanPhone)) {
      return res.status(400).json({ error: 'Format nomor telepon tidak valid.' });
    }
    if (typeof password !== 'string' || password.length < 8 || password.length > 72) {
      return res.status(400).json({ error: 'Kata sandi harus terdiri dari 8–72 karakter.' });
    }

    const hash = await bcrypt.hash(password, 10);
    const result = await query(
      `INSERT INTO users (full_name, email, password_hash, phone_number, role)
       VALUES ($1, $2, $3, $4, 'MEMBER')
       RETURNING id, full_name, email, role, phone_number`,
      [cleanName, cleanEmail, hash, cleanPhone]
    );
    const user = result.rows[0];
    const token = jwt.sign(
      { id: user.id, email: user.email, role: user.role },
      getJwtSecret(),
      { algorithm: 'HS256', expiresIn: process.env.JWT_EXPIRES_IN || '1d' }
    );
    return res.status(201).json({ user, token });
  } catch (err) {
    if (err.code === '23505') {
      return res.status(409).json({ error: 'Email sudah terdaftar.' });
    }
    return sendServerError(res, err, 'AUTH_REGISTER');
  }
});

// POST /api/auth/login
router.post('/login', loginLimiter, async (req, res) => {
  try {
    const { email, password, turnstile_token } = req.body || {};
    const turnstile = await verifyTurnstileToken(turnstile_token, req.ip);
    if (!turnstile.success) {
      return res.status(400).json({ error: turnstile.error || 'Verifikasi anti-bot Cloudflare Turnstile gagal.' });
    }

    const cleanEmail = String(email || '').trim().toLowerCase();
    if (!isValidEmail(cleanEmail) || typeof password !== 'string' || !password || password.length > 72) {
      return res.status(401).json({ error: 'Email atau kata sandi salah.' });
    }

    const result = await query('SELECT * FROM users WHERE email = $1 AND is_active = TRUE', [cleanEmail]);
    const user = result.rows[0];
    const passwordOk = user
      ? await bcrypt.compare(password, user.password_hash)
      : await bcrypt.compare(password, await getDummyHash()).then(() => false);

    if (!user || !passwordOk) {
      return res.status(401).json({ error: 'Email atau kata sandi salah.' });
    }

    const token = jwt.sign(
      { id: user.id, email: user.email, role: user.role, assigned_counter: user.assigned_counter },
      getJwtSecret(),
      { algorithm: 'HS256', expiresIn: process.env.JWT_EXPIRES_IN || '1d' }
    );
    return res.json({
      token,
      user: {
        id: user.id,
        full_name: user.full_name,
        email: user.email,
        phone_number: user.phone_number,
        role: user.role,
        assigned_counter: user.assigned_counter
      }
    });
  } catch (err) {
    return sendServerError(res, err, 'AUTH_LOGIN');
  }
});

// POST /api/auth/forgot-password — Cek email + cooldown bertingkat + email ala Duolingo
router.post('/forgot-password', forgotLimiter, async (req, res) => {
  try {
    const cleanEmail = String(req.body?.email || '').trim().toLowerCase();
    if (!isValidEmail(cleanEmail)) {
      return res.status(400).json({ error: 'Format email tidak valid. Contoh: nama@email.com' });
    }

    const userRes = await query(
      'SELECT id, full_name, email, is_active FROM users WHERE LOWER(email) = $1 LIMIT 1',
      [cleanEmail]
    );
    if (userRes.rowCount === 0) {
      return res.status(404).json({
        code: 'EMAIL_NOT_FOUND',
        error: 'Email belum terdaftar. Pastikan penulisan email benar atau silakan daftar akun baru.'
      });
    }

    const user = userRes.rows[0];
    if (!user.is_active) {
      return res.status(403).json({
        code: 'ACCOUNT_INACTIVE',
        error: 'Akun dengan email ini sedang dinonaktifkan. Silakan hubungi admin.'
      });
    }

    // Hitung riwayat pengiriman OTP 1 jam terakhir untuk cooldown bertingkat
    const statsRes = await query(
      `SELECT COUNT(*)::int AS sent_count,
              MAX(created_at) AS last_sent_at
       FROM password_otps
       WHERE user_id = $1 AND created_at > NOW() - INTERVAL '1 hour'`,
      [user.id]
    );
    const sentCount = Number(statsRes.rows[0]?.sent_count || 0);
    const lastSentAt = statsRes.rows[0]?.last_sent_at ? new Date(statsRes.rows[0].last_sent_at) : null;

    if (lastSentAt && sentCount > 0) {
      const requiredCooldownSec = getOtpCooldownSeconds(sentCount);
      const elapsedSec = Math.floor((Date.now() - lastSentAt.getTime()) / 1000);
      const remainingSec = requiredCooldownSec - elapsedSec;

      if (remainingSec > 0) {
        return res.status(429).json({
          code: 'OTP_COOLDOWN',
          retry_after_seconds: remainingSec,
          attempts_count: sentCount,
          error: `Tunggu ${formatDurationId(remainingSec)} sebelum mengirim ulang kode OTP.`
        });
      }
    }

    const otp = String(crypto.randomInt(100000, 1000000));
    const otpHash = crypto.createHash('sha256').update(otp).digest('hex');

    await query('UPDATE password_otps SET is_used = TRUE WHERE user_id = $1 AND is_used = FALSE', [user.id]);
    await query(
      `INSERT INTO password_otps (user_id, otp_hash, expires_at)
       VALUES ($1, $2, NOW() + INTERVAL '5 minutes')`,
      [user.id, otpHash]
    );

    const resetLink = `${getBaseFrontendUrl(req)}/forgot-password?email=${encodeURIComponent(user.email)}&otp=${encodeURIComponent(otp)}`;

    await sendBrevoEmail({
      toEmail: user.email,
      toName: user.full_name,
      subject: `Kode OTP Anda: ${otp} — Wisata Terusan`,
      htmlContent: buildDuolingoOtpEmailHtml({
        fullName: user.full_name,
        otp,
        resetLink
      })
    });

    const nextAttemptNumber = sentCount + 1;
    const nextCooldownSec = getOtpCooldownSeconds(nextAttemptNumber);

    return res.json({
      message: `Kode OTP berhasil dikirim ke ${user.email}. Cek inbox atau folder Spam.`,
      attempts_count: nextAttemptNumber,
      retry_after_seconds: nextCooldownSec
    });
  } catch (err) {
    return sendServerError(res, err, 'AUTH_FORGOT');
  }
});

// POST /api/auth/reset-password
router.post('/reset-password', resetLimiter, async (req, res) => {
  const client = await pool.connect();
  let inTx = false;
  try {
    const { email, otp, new_password } = req.body || {};
    const cleanEmail = String(email || '').trim().toLowerCase();
    const cleanOtp = String(otp || '').trim();

    if (!isValidEmail(cleanEmail)) {
      return res.status(400).json({ error: 'Format email tidak valid.' });
    }
    if (!/^\d{6}$/.test(cleanOtp)) {
      return res.status(400).json({ error: 'Kode OTP harus berupa 6 digit angka.' });
    }
    if (typeof new_password !== 'string' || new_password.length < 8 || new_password.length > 72) {
      return res.status(400).json({ error: 'Kata sandi baru harus terdiri dari 8–72 karakter.' });
    }

    const otpHashHex = crypto.createHash('sha256').update(cleanOtp).digest('hex');

    await client.query('BEGIN');
    inTx = true;

    const otpRes = await client.query(
      `SELECT po.id, po.user_id, po.otp_hash FROM password_otps po
       JOIN users u ON u.id = po.user_id
       WHERE LOWER(u.email) = $1 AND u.is_active = TRUE AND po.is_used = FALSE AND po.expires_at > NOW()
       ORDER BY po.created_at DESC LIMIT 1
       FOR UPDATE OF po`,
      [cleanEmail]
    );
    if (otpRes.rowCount === 0) {
      await client.query('ROLLBACK');
      inTx = false;
      return res.status(400).json({ error: 'Kode OTP tidak ditemukan atau sudah kedaluwarsa. Silakan minta kode baru.' });
    }

    const storedBuf = Buffer.from(String(otpRes.rows[0].otp_hash), 'utf8');
    const providedBuf = Buffer.from(otpHashHex, 'utf8');
    if (storedBuf.length !== providedBuf.length || !crypto.timingSafeEqual(storedBuf, providedBuf)) {
      await client.query('ROLLBACK');
      inTx = false;
      return res.status(400).json({ error: 'Kode OTP salah. Periksa kembali 6 digit kode di email Anda.' });
    }

    const newHash = await bcrypt.hash(new_password, 10);
    await client.query('UPDATE users SET password_hash = $1 WHERE id = $2', [newHash, otpRes.rows[0].user_id]);
    await client.query('UPDATE password_otps SET is_used = TRUE WHERE user_id = $1 AND is_used = FALSE', [
      otpRes.rows[0].user_id
    ]);

    await client.query('COMMIT');
    inTx = false;
    return res.json({ message: 'Kata sandi berhasil diperbarui! Silakan login dengan kata sandi baru Anda.' });
  } catch (err) {
    if (inTx) await client.query('ROLLBACK');
    return sendServerError(res, err, 'AUTH_RESET');
  } finally {
    client.release();
  }
});

router.get('/me', authenticateJwt, (req, res) => {
  res.json({
    user: {
      id: req.user.id,
      email: req.user.email,
      role: req.user.role,
      assigned_counter: req.user.assigned_counter || null
    }
  });
});

export default router;