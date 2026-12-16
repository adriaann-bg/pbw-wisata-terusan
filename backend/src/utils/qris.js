import crypto from 'crypto';
import QRCode from 'qrcode';

/**
 * Integrasi QRIS Sandbox. Jika kredensial Midtrans/Gateway belum diisi,
 * menghasilkan payload QRIS simulasi yang siap diuji lewat endpoint webhook.
 */
export async function createQrisCharge({ orderCode, grossAmount, customerName, customerEmail }) {
  const serverKey = process.env.QRIS_SANDBOX_SERVER_KEY;
  const baseUrl = process.env.QRIS_SANDBOX_BASE_URL || 'https://api.sandbox.midtrans.com/v2';

  if (serverKey && !serverKey.includes('xxxx')) {
    const auth = Buffer.from(`${serverKey}:`).toString('base64');
    const resp = await fetch(`${baseUrl}/charge`, {
      method: 'POST',
      headers: {
        'Authorization': `Basic ${auth}`,
        'Content-Type': 'application/json',
        'Accept': 'application/json'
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
      })
    });
    const data = await resp.json();
    if (!resp.ok) {
      throw new Error(data.status_message || 'Gagal membuat tagihan QRIS Sandbox');
    }
    const qrAction = data.actions?.find((a) => a.name === 'generate-qr-code');
    return {
      referenceId: data.transaction_id || orderCode,
      qrString: data.qr_string || qrAction?.url || orderCode,
      qrImageDataUrl: qrAction?.url || (await QRCode.toDataURL(data.qr_string || orderCode))
    };
  }

  // Fallback simulasi sandbox lokal untuk pengujian end-to-end
  const referenceId = `QRIS-SB-${orderCode}`;
  const qrString = `00020101021226580014ID.WISATATERUSAN.SANDBOX0215${referenceId}5406${Math.round(grossAmount)}5802ID5914WISATA TERUSAN6304`;
  const qrImageDataUrl = await QRCode.toDataURL(qrString);
  return { referenceId, qrString, qrImageDataUrl, simulated: true };
}

export function verifyWebhookSignature({ orderCode, statusCode, grossAmount, signatureKey }) {
  const secret = process.env.QRIS_WEBHOOK_SECRET || process.env.QRIS_SANDBOX_SERVER_KEY || '';
  if (!secret || secret.includes('xxxx') || !signatureKey) return true; // Sandbox dev mode
  const raw = `${orderCode}${statusCode}${grossAmount}${secret}`;
  const expected = crypto.createHash('sha512').update(raw).digest('hex');
  return expected === signatureKey;
}
