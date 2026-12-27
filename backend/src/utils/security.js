const UUID_REGEX = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const EMAIL_REGEX = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;
const PHONE_REGEX = /^\+?[0-9\s-]{8,20}$/;

export function escapeHtml(val) {
  return String(val ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

export function isValidUuid(val) {
  return typeof val === 'string' && UUID_REGEX.test(val.trim());
}

export function isValidEmail(val) {
  const s = String(val || '').trim();
  return s.length > 3 && s.length <= 254 && EMAIL_REGEX.test(s);
}

export function isValidPhone(val) {
  const s = String(val || '').trim();
  return PHONE_REGEX.test(s);
}

export function maskEmail(email) {
  const [local, domain] = String(email || '').split('@');
  if (!local || !domain) return '***';
  const head = local.slice(0, 1);
  return `${head}***@${domain}`;
}

export function sendServerError(res, err, context = 'API') {
  console.error(`[${context} ERROR]`, err?.message || err);
  return res.status(500).json({ error: 'Terjadi kesalahan pada server. Silakan coba lagi.' });
}