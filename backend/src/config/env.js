import 'dotenv/config';

const KNOWN_BAD_SECRETS = new Set([
  'dev-jwt-secret-change-in-prod',
  'dev-hmac-secret-change-in-prod',
  'ganti_dengan_secret_jwt_minimal_32_karakter',
  'ganti_dengan_secret_hmac_sha256_minimal_32_karakter'
]);

function readRequiredSecret(name) {
  const val = String(process.env[name] || '').trim();
  if (!val || KNOWN_BAD_SECRETS.has(val) || val.includes('ganti_dengan_')) {
    throw new Error(`Environment variable ${name} wajib diisi dengan nilai rahasia yang valid.`);
  }
  if (val.length < 32) {
    console.warn(`[SECURITY WARN] ${name} sebaiknya minimal 32 karakter.`);
  }
  return val;
}

export function isProduction() {
  return process.env.NODE_ENV === 'production';
}

export function getJwtSecret() {
  return readRequiredSecret('JWT_SECRET');
}

export function getTicketHmacSecret() {
  return readRequiredSecret('TICKET_HMAC_SECRET');
}

export function isSimulatedPaymentAllowed() {
  return process.env.ALLOW_SIMULATED_PAYMENT === 'true';
}

export function isTestTurnstileAllowed() {
  return process.env.ALLOW_TEST_TURNSTILE === 'true' || !isProduction();
}

export function getAllowedOrigins() {
  const candidates = [
    process.env.FRONTEND_URL,
    process.env.APP_BASE_URL,
    process.env.URL,
    process.env.DEPLOY_PRIME_URL,
    ...(process.env.CORS_ALLOWED_ORIGINS || '').split(',')
  ];

  if (isProduction()) {
    candidates.push('https://wisataterusan.adriandev.my.id');
  } else {
    candidates.push('http://localhost:3000', 'http://127.0.0.1:3000');
  }

  const allowed = new Set();
  for (const raw of candidates) {
    const trimmed = String(raw || '').trim();
    if (!trimmed) continue;
    try {
      allowed.add(new URL(trimmed).origin);
    } catch {
      // Abaikan URL tidak valid
    }
  }
  return allowed;
}

export function getDokuConfig() {
  const baseUrl = String(process.env.DOKU_BASE_URL || 'https://api-sandbox.doku.com')
    .trim()
    .replace(/\/+$/, '');
  const clientId = String(process.env.DOKU_CLIENT_ID || '').trim();
  const secretKey = String(process.env.DOKU_SECRET_KEY || '').trim();
  const isConfigured = Boolean(clientId && secretKey);
  return {
    mode: String(process.env.DOKU_MODE || 'sandbox').trim().toLowerCase(),
    baseUrl,
    clientId,
    secretKey,
    isConfigured
  };
}

export function getBrevoConfig() {
  const apiKey = String(process.env.BREVO_API_KEY || '').trim();
  const senderEmail = String(process.env.BREVO_SENDER_EMAIL || 'wisataterusan@adriandev.my.id').trim();
  const senderName = String(process.env.BREVO_SENDER_NAME || 'Wisata Terusan Terpadu').trim();
  const isConfigured = Boolean(apiKey && !apiKey.includes('xxxx'));
  return {
    apiKey,
    senderEmail,
    senderName,
    isConfigured
  };
}