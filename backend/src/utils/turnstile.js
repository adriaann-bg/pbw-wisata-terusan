import { isTestTurnstileAllowed } from '../config/env.js';

export async function verifyTurnstileToken(token, remoteIp) {
  const secret = String(process.env.CLOUDFLARE_TURNSTILE_SECRET_KEY || '').trim();

  if (!secret || secret.startsWith('1x00000000000000000000')) {
    if (isTestTurnstileAllowed()) {
      return { success: true, mode: 'sandbox-test' };
    }
    return { success: false, error: 'Konfigurasi anti-bot belum diatur.' };
  }

  if (!token || typeof token !== 'string') {
    return { success: false, error: 'Token Cloudflare Turnstile wajib diisi.' };
  }

  try {
    const formData = new URLSearchParams();
    formData.append('secret', secret);
    formData.append('response', token);
    if (remoteIp) formData.append('remoteip', remoteIp);

    const resp = await fetch('https://challenges.cloudflare.com/turnstile/v0/siteverify', {
      method: 'POST',
      body: formData,
      signal: AbortSignal.timeout(8000)
    });
    const data = await resp.json();
    return { success: Boolean(data.success) };
  } catch (err) {
    console.error('[TURNSTILE ERROR]', err?.message || err);
    return { success: false, error: 'Verifikasi anti-bot gagal terhubung.' };
  }
}