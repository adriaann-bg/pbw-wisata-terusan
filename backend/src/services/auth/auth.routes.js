import { Router } from 'express';
import bcrypt from 'bcryptjs';
import jwt from 'jsonwebtoken';
import crypto from 'crypto';
import { query } from '../../config/db.js';
import { verifyTurnstileToken } from '../../utils/turnstile.js';
import { sendBrevoEmail } from '../../utils/brevo.js';
import { authenticateJwt } from '../../middleware/auth.js';

const router = Router();
const JWT_SECRET = process.env.JWT_SECRET || 'dev-jwt-secret-change-in-prod';

// POST /api/auth/register (Member Ringkas + Cloudflare Turnstile)
router.post('/register', async (req, res) => {
  try {
    const { full_name, email, password, phone_number, turnstile_token } = req.body;
    const turnstile = await verifyTurnstileToken(turnstile_token, req.ip);
    if (!turnstile.success) {
      return res.status(400).json({ error: 'Verifikasi anti-bot Cloudflare Turnstile gagal.' });
    }
    if (!full_name || !email || !password || !phone_number) {
      return res.status(400).json({ error: 'Semua field wajib diisi.' });
    }

    const hash = await bcrypt.hash(password, 10);
    const result = await query(
      `INSERT INTO users (full_name, email, password_hash, phone_number, role)
       VALUES ($1, $2, $3, $4, 'MEMBER')
       RETURNING id, full_name, email, role, phone_number`,
      [full_name, email.toLowerCase(), hash, phone_number]
    );
    const user = result.rows[0];
    const token = jwt.sign({ id: user.id, email: user.email, role: user.role }, JWT_SECRET, {
      expiresIn: process.env.JWT_EXPIRES_IN || '1d'
    });
    return res.status(201).json({ user, token });
  } catch (err) {
    if (err.code === '23505') {
      return res.status(409).json({ error: 'Email sudah terdaftar.' });
    }
    return res.status(500).json({ error: err.message });
  }
});

// POST /api/auth/login (Member & Staf + Cloudflare Turnstile)
router.post('/login', async (req, res) => {
  try {
    const { email, password, turnstile_token } = req.body;
    const turnstile = await verifyTurnstileToken(turnstile_token, req.ip);
    if (!turnstile.success) {
      return res.status(400).json({ error: 'Verifikasi anti-bot Cloudflare Turnstile gagal.' });
    }

    const result = await query('SELECT * FROM users WHERE email = $1 AND is_active = TRUE', [
      String(email || '').toLowerCase()
    ]);
    const user = result.rows[0];
    if (!user || !(await bcrypt.compare(password, user.password_hash))) {
      return res.status(401).json({ error: 'Email atau kata sandi salah.' });
    }

    const token = jwt.sign(
      { id: user.id, email: user.email, role: user.role, assigned_counter: user.assigned_counter },
      JWT_SECRET,
      { expiresIn: process.env.JWT_EXPIRES_IN || '1d' }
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
    return res.status(500).json({ error: err.message });
  }
});

// POST /api/auth/forgot-password (Kirim OTP 6 digit berbatas waktu 5 menit via Brevo)
router.post('/forgot-password', async (req, res) => {
  try {
    const { email } = req.body;
    const userRes = await query('SELECT id, full_name, email FROM users WHERE email = $1', [
      String(email || '').toLowerCase()
    ]);
    if (userRes.rowCount === 0) {
      return res.json({ message: 'Jika email terdaftar, kode OTP telah dikirim.' });
    }
    const user = userRes.rows[0];
    const otp = String(crypto.randomInt(100000, 999999));
    const otpHash = crypto.createHash('sha256').update(otp).digest('hex');

    await query(
      `INSERT INTO password_otps (user_id, otp_hash, expires_at)
       VALUES ($1, $2, NOW() + INTERVAL '5 minutes')`,
      [user.id, otpHash]
    );

    await sendBrevoEmail({
      toEmail: user.email,
      toName: user.full_name,
      subject: 'Kode OTP Pemulihan Kata Sandi - Wisata Terusan',
      htmlContent: `<p>Halo <b>${user.full_name}</b>,</p>
        <p>Kode OTP Anda adalah: <strong style="font-size:22px;letter-spacing:4px;">${otp}</strong></p>
        <p>Kode ini berlaku selama <b>5 menit</b>. Jangan bagikan kepada siapa pun.</p>`
    });

    return res.json({ message: 'Kode OTP 6 digit telah dikirim ke email Anda.' });
  } catch (err) {
    return res.status(500).json({ error: err.message });
  }
});

// POST /api/auth/reset-password (Validasi OTP & simpan password baru)
router.post('/reset-password', async (req, res) => {
  try {
    const { email, otp, new_password } = req.body;
    const otpHash = crypto.createHash('sha256').update(String(otp || '')).digest('hex');

    const otpRes = await query(
      `SELECT po.id, po.user_id FROM password_otps po
       JOIN users u ON u.id = po.user_id
       WHERE u.email = $1 AND po.otp_hash = $2 AND po.is_used = FALSE AND po.expires_at > NOW()
       ORDER BY po.created_at DESC LIMIT 1`,
      [String(email || '').toLowerCase(), otpHash]
    );
    if (otpRes.rowCount === 0) {
      return res.status(400).json({ error: 'Kode OTP tidak valid atau sudah kedaluwarsa.' });
    }

    const newHash = await bcrypt.hash(new_password, 10);
    await query('UPDATE users SET password_hash = $1 WHERE id = $2', [newHash, otpRes.rows[0].user_id]);
    await query('UPDATE password_otps SET is_used = TRUE WHERE id = $1', [otpRes.rows[0].id]);

    return res.json({ message: 'Kata sandi berhasil diperbarui. Silakan login.' });
  } catch (err) {
    return res.status(500).json({ error: err.message });
  }
});

router.get('/me', authenticateJwt, (req, res) => {
  res.json({ user: req.user });
});

export default router;
