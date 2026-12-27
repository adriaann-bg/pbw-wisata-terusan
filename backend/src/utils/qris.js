import crypto from 'crypto';
import QRCode from 'qrcode';
import { isSimulatedPaymentAllowed } from '../config/env.js';

export async function createQrisCharge({ orderCode, grossAmount, customerName, customerEmail }) {
  const serverKey = process.env.QRIS_SANDBOX_SERVER_KEY;
  const baseUrl = process.env.QRIS_SANDBOX_BASE_URL || 'https://api.sandbox.midtrans.com/v2';

  if (serverKey && !serverKey.includes('xxxx')) {
    const auth = Buffer.from(`${serverKey}:`).toString('base64');
    const resp = await fetch(`${baseUrl}/charge`, {
      method: 'POST',
      headers: {
        Authorization: `Basic ${auth}`,
        'Content-Type': 'application/json',
        Accept: 'application/json'
      },
      body: JSON.stringify({
        payment_type: 'qris',
        transaction_details: {
          order_id: orderCode,
          gross_amount: Math.round(Number(grossAmount))
        },
        customer_details: {
          first_name: customerName,
          email: customerEmail
        }
      }),
      signal: AbortSignal.timeout(10000)
    });
    const data = await resp.json();
    if (!resp.ok) {
      throw new Error(data.status_message || 'Gagal membuat tagihan QRIS Sandbox.');
    }
    const qrAction = data.actions?.find((a) => a.name === 'generate-qr-code');
    return {
      referenceId: data.transaction_id || orderCode,
      qrString: data.qr_string || qrAction?.url || orderCode,
      qrImageDataUrl: qrAction?.url || (await QRCode.toDataURL(data.qr_string || orderCode))
    };
  }

  if (!isSimulatedPaymentAllowed()) {
    throw new Error('Gateway QRIS belum dikonfigurasi.');
  }

  const referenceId = `QRIS-SB-${orderCode}`;
  const qrString = `00020101021226580014ID.WISATATERUSAN.SANDBOX0215${referenceId}5406${Math.round(grossAmount)}5802ID5914WISATA TERUSAN6304`;
  const qrImageDataUrl = await QRCode.toDataURL(qrString);
  return { referenceId, qrString, qrImageDataUrl, simulated: true };
}

// Fail-closed: wajib ada secret valid & signature_key cocok (constant-time)
export function verifyWebhookSignature({ orderCode, statusCode, grossAmount, signatureKey }) {
  const secret = String(process.env.QRIS_WEBHOOK_SECRET || process.env.QRIS_SANDBOX_SERVER_KEY || '').trim();
  if (
    !secret ||
    secret.includes('xxxx') ||
    secret.includes('ganti_dengan_') ||
    typeof signatureKey !== 'string' ||
    !signatureKey.trim() ||
    grossAmount === undefined ||
    grossAmount === null
  ) {
    return false;
  }

  const raw = `${String(orderCode || '')}${String(statusCode || '')}${String(grossAmount)}${secret}`;
  const expected = crypto.createHash('sha512').update(raw).digest('hex');
  const provided = signatureKey.trim().toLowerCase();
  const expBuf = Buffer.from(expected, 'utf8');
  const provBuf = Buffer.from(provided, 'utf8');
  if (expBuf.length !== provBuf.length) return false;
  return crypto.timingSafeEqual(expBuf, provBuf);
}