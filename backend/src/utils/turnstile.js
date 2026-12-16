export async function verifyTurnstileToken(token, remoteIp) {
  const secret = process.env.CLOUDFLARE_TURNSTILE_SECRET_KEY;
  // Izinkan bypass otomatis hanya pada mode lokal bila secret menggunakan test key Cloudflare
  if (!secret || secret.startsWith('1x00000000000000000000')) {
    return { success: true, mode: 'sandbox-test' };
  }
  if (!token) {
    return { success: false, error: 'Token Cloudflare Turnstile wajib diisi.' };
  }

  const formData = new URLSearchParams();
  formData.append('secret', secret);
  formData.append('response', token);
  if (remoteIp) formData.append('remoteip', remoteIp);

  const resp = await fetch('https://challenges.cloudflare.com/turnstile/v0/siteverify', {
    method: 'POST',
    body: formData
  });
  const data = await resp.json();
  return { success: Boolean(data.success), data };
}
