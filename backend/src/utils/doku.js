import crypto from 'crypto';
import { v4 as uuidv4 } from 'uuid';
import { getDokuConfig } from '../config/env.js';

function createUtcTimestamp() {
  return new Date().toISOString().replace(/\.\d{3}Z$/, 'Z');
}

function createDigest(rawBody) {
  return crypto.createHash('sha256').update(rawBody, 'utf8').digest('base64');
}

function buildSignature({ clientId, requestId, requestTimestamp, requestTarget, digest, secretKey }) {
  const parts = [
    `Client-Id:${clientId}`,
    `Request-Id:${requestId}`,
    `Request-Timestamp:${requestTimestamp}`,
    `Request-Target:${requestTarget}`
  ];

  // GET request (cek status) tidak menyertakan komponen Digest
  if (digest !== undefined && digest !== null && digest !== '') {
    parts.push(`Digest:${digest}`);
  }

  const hmac = crypto
    .createHmac('sha256', secretKey)
    .update(parts.join('\n'), 'utf8')
    .digest('base64');

  return `HMACSHA256=${hmac}`;
}

function safeCompare(a, b) {
  const ba = Buffer.from(String(a || ''), 'utf8');
  const bb = Buffer.from(String(b || ''), 'utf8');
  if (!ba.length || ba.length !== bb.length) return false;
  return crypto.timingSafeEqual(ba, bb);
}

/**
 * Normalisasi nomor telepon ke format digit murni agar aman di DOKU
 */
function sanitizeDokuPhone(phone) {
  const digits = String(phone || '').replace(/\D/g, '').slice(0, 16);
  return digits.length >= 6 ? digits : '';
}

/**
 * Normalisasi metode pembayaran dari payload webhook / status API DOKU
 * Contoh hasil: DOKU-VA_MANDIRI, DOKU-DANA, DOKU-KREDIVO, DOKU-ALFAMART, DOKU-QRIS
 */
export function extractDokuPaymentMethod(payload) {
  if (!payload || typeof payload !== 'object') return 'DOKU';

  const channelId = String(payload?.channel?.id || '').trim().toUpperCase();
  const serviceId = String(payload?.service?.id || '').trim().toUpperCase();
  const acquirerId = String(payload?.acquirer?.id || payload?.acquirer?.name || '').trim().toUpperCase();
  const vaChannel = String(
    payload?.virtual_account_info?.channel ||
      payload?.virtual_account_payment?.channel ||
      ''
  )
    .trim()
    .toUpperCase();

  let raw = channelId || vaChannel || '';

  if (!raw) {
    if (serviceId.includes('QRIS')) raw = 'QRIS';
    else if (serviceId.includes('VIRTUAL_ACCOUNT') || serviceId === 'VA') {
      raw = acquirerId ? `VA_${acquirerId}` : 'VIRTUAL_ACCOUNT';
    } else if (serviceId.includes('EMONEY') || serviceId.includes('EWALLET')) {
      raw = acquirerId || 'EMONEY';
    } else if (serviceId.includes('CREDIT_CARD')) {
      raw = 'CREDIT_CARD';
    } else if (serviceId.includes('PEER_TO_PEER') || serviceId.includes('PAYLATER')) {
      raw = acquirerId || 'PAYLATER';
    } else if (serviceId.includes('ONLINE_TO_OFFLINE') || serviceId.includes('O2O')) {
      raw = acquirerId || 'GERAI_RETAIL';
    } else if (acquirerId) {
      raw = acquirerId;
    } else if (serviceId) {
      raw = serviceId;
    }
  }

  if (!raw) return 'DOKU';

  const map = {
    VIRTUAL_ACCOUNT_MANDIRI: 'VA_MANDIRI',
    VIRTUAL_ACCOUNT_BCA: 'VA_BCA',
    VIRTUAL_ACCOUNT_BRI: 'VA_BRI',
    VIRTUAL_ACCOUNT_BNI: 'VA_BNI',
    VIRTUAL_ACCOUNT_PERMATA: 'VA_PERMATA',
    VIRTUAL_ACCOUNT_BSI: 'VA_BSI',
    VIRTUAL_ACCOUNT_CIMB: 'VA_CIMB',
    VIRTUAL_ACCOUNT_DANAMON: 'VA_DANAMON',
    VIRTUAL_ACCOUNT_BTN: 'VA_BTN',
    VIRTUAL_ACCOUNT_DOKU: 'VA_DOKU',
    ONLINE_TO_OFFLINE_ALFA: 'ALFAMART',
    ONLINE_TO_OFFLINE_INDOMARET: 'INDOMARET',
    EMONEY_DANA: 'DANA',
    EMONEY_OVO: 'OVO',
    EMONEY_SHOPEEPAY: 'SHOPEEPAY',
    EMONEY_LINKAJA: 'LINKAJA',
    EMONEY_DOKU: 'DOKU_WALLET',
    PEER_TO_PEER_KREDIVO: 'KREDIVO',
    PEER_TO_PEER_AKULAKU: 'AKULAKU',
    PEER_TO_PEER_INDODANA: 'INDODANA',
    QRIS: 'QRIS',
    CREDIT_CARD: 'CREDIT_CARD'
  };

  const normalized =
    map[raw] ||
    raw
      .replace(/^VIRTUAL_ACCOUNT_/, 'VA_')
      .replace(/^ONLINE_TO_OFFLINE_/, '')
      .replace(/^EMONEY_/, '')
      .replace(/^PEER_TO_PEER_/, '')
      .replace(/[^A-Z0-9]+/g, '_')
      .replace(/^_+|_+$/g, '');

  return normalized ? `DOKU-${normalized}`.slice(0, 50) : 'DOKU';
}

export async function createDokuCheckout({
  orderCode,
  amount,
  customerName,
  customerEmail,
  customerPhone,
  callbackUrl
}) {
  const config = getDokuConfig();
  if (!config.isConfigured) {
    throw new Error('Kredensial DOKU (DOKU_CLIENT_ID & DOKU_SECRET_KEY) belum dikonfigurasi di .env.');
  }

  const requestTarget = '/checkout/v1/payment';
  const requestId = uuidv4();
  const requestTimestamp = createUtcTimestamp();

  const cleanPhone = sanitizeDokuPhone(customerPhone);
  const cleanEmail = String(customerEmail || '').trim();
  const cleanCallbackUrl = String(callbackUrl || '').trim();

  const customer = {
    name: String(customerName || 'Pengunjung').trim().slice(0, 100) || 'Pengunjung'
  };
  if (cleanEmail) customer.email = cleanEmail;
  if (cleanPhone) customer.phone = cleanPhone;

  const orderPayload = {
    amount: Math.round(Number(amount)),
    invoice_number: String(orderCode).trim(),
    auto_redirect: true
  };
  if (cleanCallbackUrl) {
    orderPayload.callback_url = cleanCallbackUrl;
  }

  const payload = {
    order: orderPayload,
    payment: {
      payment_due_date: 15
    },
    customer
  };

  const rawBody = JSON.stringify(payload);
  const digest = createDigest(rawBody);
  const signature = buildSignature({
    clientId: config.clientId,
    requestId,
    requestTimestamp,
    requestTarget,
    digest,
    secretKey: config.secretKey
  });

  const resp = await fetch(`${config.baseUrl}${requestTarget}`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Accept: 'application/json',
      'Client-Id': config.clientId,
      'Request-Id': requestId,
      'Request-Timestamp': requestTimestamp,
      Signature: signature
    },
    body: rawBody,
    signal: AbortSignal.timeout(12000)
  });

  const data = await resp.json().catch(() => ({}));
  if (!resp.ok) {
    const errMsg =
      data?.error?.message ||
      data?.message?.[0] ||
      data?.message ||
      `DOKU Checkout gagal (HTTP ${resp.status}).`;
    throw new Error(errMsg);
  }

  const paymentUrl = data?.response?.payment?.url || '';
  if (!paymentUrl) {
    throw new Error('Respons DOKU tidak mengembalikan URL halaman pembayaran.');
  }

  return {
    paymentUrl,
    requestId,
    invoiceNumber: data?.response?.order?.invoice_number || orderCode,
    expiredDate: data?.response?.payment?.expired_date || null
  };
}

/**
 * Cek status transaksi langsung ke API DOKU (Orders Status API)
 * Berguna saat redirect balik dari DOKU ke frontend atau bila webhook terlambat.
 */
export async function checkDokuOrderStatus(invoiceNumber) {
  const config = getDokuConfig();
  if (!config.isConfigured || !invoiceNumber) return null;

  const requestTarget = `/orders/v1/status/${encodeURIComponent(String(invoiceNumber))}`;
  const requestId = uuidv4();
  const requestTimestamp = createUtcTimestamp();

  const signature = buildSignature({
    clientId: config.clientId,
    requestId,
    requestTimestamp,
    requestTarget,
    digest: null,
    secretKey: config.secretKey
  });

  const resp = await fetch(`${config.baseUrl}${requestTarget}`, {
    method: 'GET',
    headers: {
      Accept: 'application/json',
      'Client-Id': config.clientId,
      'Request-Id': requestId,
      'Request-Timestamp': requestTimestamp,
      Signature: signature
    },
    signal: AbortSignal.timeout(10000)
  });

  if (!resp.ok) return null;
  const data = await resp.json().catch(() => null);
  if (!data) return null;

  const txStatus = String(data?.transaction?.status || '').toUpperCase();
  return {
    status: txStatus,
    amount: Number(data?.order?.amount),
    paymentMethod: extractDokuPaymentMethod(data),
    raw: data
  };
}

export function verifyDokuWebhookSignature({ headers, rawBody, requestTarget }) {
  const config = getDokuConfig();
  if (!config.isConfigured) return false;

  const clientId = String(headers['client-id'] || headers['Client-Id'] || '').trim();
  const requestId = String(headers['request-id'] || headers['Request-Id'] || '').trim();
  const requestTimestamp = String(headers['request-timestamp'] || headers['Request-Timestamp'] || '').trim();
  const providedSignature = String(headers['signature'] || headers['Signature'] || '').trim();

  if (!clientId || !requestId || !requestTimestamp || !providedSignature) {
    return false;
  }
  if (!safeCompare(clientId, config.clientId)) {
    return false;
  }

  const digest = createDigest(rawBody);
  const expectedSignature = buildSignature({
    clientId,
    requestId,
    requestTimestamp,
    requestTarget,
    digest,
    secretKey: config.secretKey
  });

  return safeCompare(providedSignature, expectedSignature);
}