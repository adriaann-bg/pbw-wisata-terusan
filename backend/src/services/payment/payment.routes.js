import { Router } from 'express';
import crypto from 'crypto';
import { query } from '../../config/db.js';
import { getDokuConfig } from '../../config/env.js';
import { optionalJwt } from '../../middleware/auth.js';
import { createRateLimiter } from '../../middleware/rateLimit.js';
import {
  checkDokuOrderStatus,
  createDokuCheckout,
  extractDokuPaymentMethod,
  verifyDokuWebhookSignature
} from '../../utils/doku.js';
import { createQrisCharge, verifyWebhookSignature } from '../../utils/qris.js';
import { issueTicketForPaidOrder } from './payment.service.js';
import { sendBrevoEmail } from '../../utils/brevo.js';
import { addSseClient, broadcastSse } from '../../config/sse.js';
import { escapeHtml, isValidUuid, sendServerError } from '../../utils/security.js';

const router = Router();
const STAFF_ROLES = new Set(['SUPER_ADMIN', 'LOKET_UTAMA', 'SUB_LOKET']);

const checkoutLimiter = createRateLimiter({ scope: 'pay-doku-create', windowMs: 5 * 60 * 1000, max: 20 });

function safeEquals(a, b) {
  const sa = String(a || '');
  const sb = String(b || '');
  if (!sa || !sb) return false;
  const ba = Buffer.from(sa, 'utf8');
  const bb = Buffer.from(sb, 'utf8');
  if (ba.length !== bb.length) return false;
  return crypto.timingSafeEqual(ba, bb);
}

function getRequestSessionToken(req) {
  return String(
    req.headers['x-session-token'] || req.body?.session_token || req.query?.session_token || ''
  ).trim();
}

function canAccessOrder(req, order) {
  if (req.user && STAFF_ROLES.has(req.user.role)) return true;
  if (req.user?.id && order.user_id && req.user.id === order.user_id) return true;
  const sessionToken = getRequestSessionToken(req);
  return safeEquals(sessionToken, order.session_token);
}

function getBaseFrontendUrl(req) {
  const envUrl = String(process.env.FRONTEND_URL || process.env.APP_BASE_URL || '').trim();
  if (envUrl) return envUrl.replace(/\/+$/, '');
  if (process.env.NODE_ENV === 'production') {
    return 'https://wisataterusan.adriandev.my.id';
  }
  const proto = req.headers['x-forwarded-proto'] || req.protocol || 'http';
  const host = req.headers['x-forwarded-host'] || req.get('host');
  return `${proto}://${host}`.replace(/\/+$/, '');
}

function buildAddonPaidResponse(order) {
  const redirectUrl = `/admin/loket/pos?addon_paid=1&order_code=${encodeURIComponent(order.order_code)}`;
  return {
    already_paid: true,
    is_addon: true,
    order_id: order.id,
    order_code: order.order_code,
    parent_ticket_id: order.parent_ticket_id || null,
    total_amount: order.total_amount,
    payment_method: order.pos_payment_method || 'DOKU',
    redirect_url: redirectUrl
  };
}

async function handleFailedOrExpiredOrder(order, nextStatus) {
  const updated = await query(
    "UPDATE orders SET payment_status = $1 WHERE id = $2 AND payment_status = 'PENDING' RETURNING id",
    [nextStatus, order.id]
  );
  if (updated.rowCount > 0) {
    try {
      await sendBrevoEmail({
        toEmail: order.customer_email,
        toName: order.customer_name,
        subject: `Pembayaran Pesanan ${order.order_code} ${nextStatus}`,
        htmlContent: `<p>Halo ${escapeHtml(order.customer_name)}, pembayaran pesanan <b>${escapeHtml(order.order_code)}</b> berstatus <b>${nextStatus}</b>. Silakan lakukan pemesanan ulang melalui website.</p>`
      });
    } catch (emailErr) {
      console.error('[BREVO WARN]', emailErr.message);
    }
    broadcastSse(`order:${order.id}`, 'payment_status', { status: nextStatus });
    return true;
  }
  return false;
}

async function markOrderPaidWithMethod(orderId, paymentMethod) {
  const cleanMethod = String(paymentMethod || 'DOKU').trim().slice(0, 50);
  await query(
    `UPDATE orders
     SET payment_status = 'PAID',
         paid_at = COALESCE(paid_at, NOW()),
         pos_payment_method = $1
     WHERE id = $2 AND payment_status = 'PENDING'`,
    [cleanMethod, orderId]
  );
}

/**
 * Sinkronisasi status order PENDING ke DOKU Status API (fallback jika webhook tertunda)
 */
async function syncPendingDokuOrder(order) {
  if (!order || order.payment_status !== 'PENDING') return order;
  if (!order.qris_reference_id) return order;
  if (!getDokuConfig().isConfigured) return order;

  try {
    const statusInfo = await checkDokuOrderStatus(order.order_code);
    if (!statusInfo) return order;

    if (
      Number.isFinite(statusInfo.amount) &&
      statusInfo.amount > 0 &&
      Math.round(statusInfo.amount) !== Math.round(Number(order.total_amount))
    ) {
      return order;
    }

    if (statusInfo.status === 'SUCCESS') {
      await markOrderPaidWithMethod(order.id, statusInfo.paymentMethod || 'DOKU');
      if (!order.is_addon) {
        await issueTicketForPaidOrder(order.id);
      } else {
        broadcastSse(`order:${order.id}`, 'payment_status', {
          status: 'PAID',
          is_addon: true,
          order_code: order.order_code,
          redirect_url: `/admin/loket/pos?addon_paid=1&order_code=${encodeURIComponent(order.order_code)}`
        });
      }
      const refreshed = await query('SELECT * FROM orders WHERE id = $1', [order.id]);
      return refreshed.rows[0] || { ...order, payment_status: 'PAID', pos_payment_method: statusInfo.paymentMethod };
    }

    if (['FAILED', 'EXPIRED'].includes(statusInfo.status)) {
      await handleFailedOrExpiredOrder(order, statusInfo.status);
      return { ...order, payment_status: statusInfo.status };
    }
  } catch (err) {
    console.warn('[DOKU STATUS SYNC WARN]', err.message);
  }
  return order;
}

// POST /api/payments/doku/create — Buat sesi DOKU Hosted Checkout (QRIS, VA, E-Wallet, Paylater, dll.)
router.post('/doku/create', checkoutLimiter, optionalJwt, async (req, res) => {
  try {
    const { order_id, force_new = false } = req.body || {};
    if (!isValidUuid(order_id)) {
      return res.status(400).json({ error: 'order_id tidak valid.' });
    }

    const orderRes = await query('SELECT * FROM orders WHERE id = $1', [order_id]);
    if (orderRes.rowCount === 0) return res.status(404).json({ error: 'Order tidak ditemukan.' });
    let order = orderRes.rows[0];

    if (!canAccessOrder(req, order)) {
      return res.status(403).json({ error: 'Anda tidak memiliki akses ke pesanan ini.' });
    }

    // Jika sebelumnya sudah ada sesi DOKU, cek status dulu agar tidak double-pay
    if (order.payment_status === 'PENDING' && order.qris_reference_id) {
      order = await syncPendingDokuOrder(order);
    }

    if (order.payment_status === 'PAID') {
      if (order.is_addon) {
        return res.json(buildAddonPaidResponse(order));
      }
      const issued = await issueTicketForPaidOrder(order.id);
      return res.json({
        already_paid: true,
        is_addon: false,
        order_id: order.id,
        order_code: order.order_code,
        total_amount: order.total_amount,
        payment_method: order.pos_payment_method || 'DOKU',
        ticket_code: issued.ticket_code,
        ticket_token: issued.public_token,
        ticket_url: issued.ticket_url,
        qr_image_url: issued.qr_image_url,
        pdf_storage_url: issued.pdf_storage_url
      });
    }

    if (order.payment_status !== 'PENDING') {
      return res.status(400).json({ error: `Pesanan tidak dapat dibayar (status: ${order.payment_status}).` });
    }

    // Cegah duplikasi pembuatan sesi checkout dengan invoice_number sama di DOKU
    if (
      !force_new &&
      order.qris_reference_id &&
      typeof order.qris_payload_url === 'string' &&
      order.qris_payload_url.startsWith('http')
    ) {
      return res.json({
        order_id: order.id,
        order_code: order.order_code,
        is_addon: Boolean(order.is_addon),
        total_amount: order.total_amount,
        payment_url: order.qris_payload_url,
        expired_date: null,
        reference_id: order.qris_reference_id,
        reused: true
      });
    }

    const dokuConfig = getDokuConfig();
    if (!dokuConfig.isConfigured) {
      return res.status(503).json({
        error: 'DOKU belum dikonfigurasi. Isi DOKU_CLIENT_ID dan DOKU_SECRET_KEY di file .env.'
      });
    }

    const sourceParam = order.is_addon ? '&source=pos_addon' : '';
    const callbackUrl = `${getBaseFrontendUrl(req)}/payment?order_id=${encodeURIComponent(order.id)}${sourceParam}`;
    const checkout = await createDokuCheckout({
      orderCode: order.order_code,
      amount: order.total_amount,
      customerName: order.customer_name,
      customerEmail: order.customer_email,
      customerPhone: order.customer_phone,
      callbackUrl
    });

    await query(
      `UPDATE orders
       SET qris_reference_id = $1,
           qris_payload_url = $2,
           pos_payment_method = COALESCE(pos_payment_method, 'DOKU')
       WHERE id = $3`,
      [checkout.requestId, checkout.paymentUrl, order.id]
    );

    return res.json({
      order_id: order.id,
      order_code: order.order_code,
      is_addon: Boolean(order.is_addon),
      total_amount: order.total_amount,
      payment_url: checkout.paymentUrl,
      expired_date: checkout.expiredDate,
      reference_id: checkout.requestId
    });
  } catch (err) {
    return sendServerError(res, err, 'PAY_DOKU_CREATE');
  }
});

// POST /api/payments/doku/webhook — Callback resmi DOKU Checkout
router.post('/doku/webhook', async (req, res) => {
  try {
    const rawBody =
      req.rawBody && Buffer.isBuffer(req.rawBody)
        ? req.rawBody.toString('utf8')
        : JSON.stringify(req.body || {});
    const requestTarget = req.originalUrl.split('?')[0] || '/api/payments/doku/webhook';

    const validSig = verifyDokuWebhookSignature({
      headers: req.headers,
      rawBody,
      requestTarget
    });
    if (!validSig) {
      return res.status(403).json({ error: 'Signature webhook DOKU tidak valid.' });
    }

    const invoiceNumber = String(req.body?.order?.invoice_number || '').trim();
    const webhookAmount = Number(req.body?.order?.amount);
    const txStatus = String(req.body?.transaction?.status || '').toUpperCase();
    const dokuMethod = extractDokuPaymentMethod(req.body);

    if (!invoiceNumber) {
      return res.status(400).json({ error: 'order.invoice_number tidak ditemukan.' });
    }

    const orderRes = await query('SELECT * FROM orders WHERE order_code = $1', [invoiceNumber]);
    if (orderRes.rowCount === 0) return res.status(404).json({ error: 'Order tidak ditemukan.' });
    const order = orderRes.rows[0];

    if (
      Number.isFinite(webhookAmount) &&
      Math.round(webhookAmount) !== Math.round(Number(order.total_amount))
    ) {
      return res.status(400).json({ error: 'Nominal pembayaran tidak sesuai.' });
    }

    if (txStatus === 'SUCCESS') {
      if (order.payment_status === 'PENDING') {
        await markOrderPaidWithMethod(order.id, dokuMethod);
      } else if (order.payment_status === 'PAID' && (!order.pos_payment_method || order.pos_payment_method === 'DOKU')) {
        await query('UPDATE orders SET pos_payment_method = $1 WHERE id = $2', [dokuMethod, order.id]);
      }

      if (order.payment_status === 'PENDING' || order.payment_status === 'PAID') {
        if (order.is_addon) {
          broadcastSse(`order:${order.id}`, 'payment_status', {
            status: 'PAID',
            is_addon: true,
            order_code: order.order_code,
            redirect_url: `/admin/loket/pos?addon_paid=1&order_code=${encodeURIComponent(order.order_code)}`
          });
          return res.json({ status: 'PAID', is_addon: true, payment_method: dokuMethod });
        }
        const ticket = await issueTicketForPaidOrder(order.id);
        return res.json({ status: 'PAID', payment_method: dokuMethod, ticket_code: ticket.ticket_code });
      }
      return res.json({ status: 'IGNORED' });
    }

    if (['FAILED', 'EXPIRED'].includes(txStatus)) {
      const updated = await handleFailedOrExpiredOrder(order, txStatus);
      return res.json({ status: updated ? txStatus : 'IGNORED' });
    }

    return res.json({ status: 'IGNORED' });
  } catch (err) {
    return sendServerError(res, err, 'PAY_DOKU_WEBHOOK');
  }
});

// POST /api/payments/qris — Kompatibilitas lama (QRIS)
router.post('/qris', optionalJwt, async (req, res) => {
  try {
    const { order_id } = req.body || {};
    if (!isValidUuid(order_id)) {
      return res.status(400).json({ error: 'order_id tidak valid.' });
    }
    const orderRes = await query('SELECT * FROM orders WHERE id = $1', [order_id]);
    if (orderRes.rowCount === 0) return res.status(404).json({ error: 'Order tidak ditemukan.' });
    const order = orderRes.rows[0];

    if (!canAccessOrder(req, order)) {
      return res.status(403).json({ error: 'Anda tidak memiliki akses ke pesanan ini.' });
    }

    if (order.payment_status === 'PAID') {
      if (order.is_addon) {
        return res.json(buildAddonPaidResponse(order));
      }
      const issued = await issueTicketForPaidOrder(order.id);
      return res.json({
        already_paid: true,
        order_id: order.id,
        order_code: order.order_code,
        total_amount: order.total_amount,
        ticket_code: issued.ticket_code,
        ticket_token: issued.public_token,
        ticket_url: issued.ticket_url,
        qr_image_url: issued.qr_image_url,
        pdf_storage_url: issued.pdf_storage_url
      });
    }

    if (order.payment_status !== 'PENDING') {
      return res.status(400).json({ error: `Pesanan tidak dapat dibayar (status: ${order.payment_status}).` });
    }

    const charge = await createQrisCharge({
      orderCode: order.order_code,
      grossAmount: order.total_amount,
      customerName: order.customer_name,
      customerEmail: order.customer_email
    });

    await query('UPDATE orders SET qris_reference_id = $1, qris_payload_url = $2 WHERE id = $3', [
      charge.referenceId,
      charge.qrImageDataUrl,
      order.id
    ]);

    return res.json({
      order_id: order.id,
      order_code: order.order_code,
      total_amount: order.total_amount,
      qris_reference_id: charge.referenceId,
      qr_image_url: charge.qrImageDataUrl,
      simulated: Boolean(charge.simulated)
    });
  } catch (err) {
    return sendServerError(res, err, 'PAY_QRIS');
  }
});

// POST /api/payments/simulate — Dinonaktifkan (wajib melalui DOKU)
router.post('/simulate', (_req, res) => {
  return res.status(403).json({
    error: 'Mode simulasi pembayaran telah dinonaktifkan. Gunakan pembayaran resmi via DOKU.'
  });
});

// POST /api/payments/webhook — Kompatibilitas lama
router.post('/webhook', async (req, res) => {
  try {
    const { order_id: orderCode, transaction_status, status_code = '200', gross_amount, signature_key } = req.body || {};
    if (!verifyWebhookSignature({ orderCode, statusCode: status_code, grossAmount: gross_amount, signatureKey: signature_key })) {
      return res.status(403).json({ error: 'Signature webhook tidak valid.' });
    }

    const orderRes = await query('SELECT * FROM orders WHERE order_code = $1', [String(orderCode || '')]);
    if (orderRes.rowCount === 0) return res.status(404).json({ error: 'Order tidak ditemukan.' });
    const order = orderRes.rows[0];

    const webhookAmount = Number(gross_amount);
    if (!Number.isFinite(webhookAmount) || Math.round(webhookAmount) !== Math.round(Number(order.total_amount))) {
      return res.status(400).json({ error: 'Nominal pembayaran tidak sesuai.' });
    }

    const normalized = String(transaction_status || '').toUpperCase();
    if (['SETTLEMENT', 'PAID', 'CAPTURE'].includes(normalized)) {
      if (order.payment_status === 'PENDING') {
        await query(
          "UPDATE orders SET payment_status = 'PAID', paid_at = NOW() WHERE id = $1 AND payment_status = 'PENDING'",
          [order.id]
        );
      }
      if (order.payment_status === 'PENDING' || order.payment_status === 'PAID') {
        if (order.is_addon) {
          broadcastSse(`order:${order.id}`, 'payment_status', {
            status: 'PAID',
            is_addon: true,
            order_code: order.order_code,
            redirect_url: `/admin/loket/pos?addon_paid=1&order_code=${encodeURIComponent(order.order_code)}`
          });
          return res.json({ status: 'PAID', is_addon: true });
        }
        const ticket = await issueTicketForPaidOrder(order.id);
        return res.json({ status: 'PAID', ticket_code: ticket.ticket_code });
      }
      return res.json({ status: 'IGNORED' });
    }

    if (['EXPIRE', 'EXPIRED', 'FAILED', 'CANCEL', 'DENY'].includes(normalized)) {
      const nextStatus = normalized.includes('EXPIRE') ? 'EXPIRED' : 'FAILED';
      const updated = await handleFailedOrExpiredOrder(order, nextStatus);
      return res.json({ status: updated ? nextStatus : 'IGNORED' });
    }

    return res.json({ status: 'IGNORED' });
  } catch (err) {
    return sendServerError(res, err, 'PAY_WEBHOOK');
  }
});

// GET /api/payments/stream/:orderId — SSE status pembayaran terproteksi session_token
router.get('/stream/:orderId', optionalJwt, async (req, res) => {
  try {
    const orderId = req.params.orderId;
    if (!isValidUuid(orderId)) return res.status(400).end();

    const orderRes = await query('SELECT * FROM orders WHERE id = $1', [orderId]);
    if (orderRes.rowCount === 0) return res.status(404).end();
    if (!canAccessOrder(req, orderRes.rows[0])) {
      return res.status(403).end();
    }

    res.setHeader('Content-Type', 'text/event-stream');
    res.setHeader('Cache-Control', 'no-cache');
    res.setHeader('Connection', 'keep-alive');
    res.flushHeaders();
    addSseClient(`order:${orderId}`, res);
  } catch {
    return res.status(500).end();
  }
});

// GET /api/payments/order/:orderId
router.get('/order/:orderId', optionalJwt, async (req, res) => {
  try {
    const orderId = req.params.orderId;
    if (!isValidUuid(orderId)) {
      return res.status(400).json({ error: 'order_id tidak valid.' });
    }
    const orderRes = await query('SELECT * FROM orders WHERE id = $1', [orderId]);
    if (orderRes.rowCount === 0) return res.status(404).json({ error: 'Order tidak ditemukan.' });
    let order = orderRes.rows[0];

    if (!canAccessOrder(req, order)) {
      return res.status(403).json({ error: 'Anda tidak memiliki akses ke detail pesanan ini.' });
    }

    // Sinkronkan status langsung ke DOKU jika masih PENDING dan sudah pernah membuat sesi DOKU
    if (order.payment_status === 'PENDING' && order.qris_reference_id) {
      order = await syncPendingDokuOrder(order);
    }

    if (order.payment_status === 'PAID') {
      if (order.is_addon) {
        return res.json(buildAddonPaidResponse(order));
      }
      const issued = await issueTicketForPaidOrder(order.id);
      return res.json({
        already_paid: true,
        is_addon: false,
        order_id: order.id,
        order_code: order.order_code,
        total_amount: order.total_amount,
        payment_method: order.pos_payment_method || 'DOKU',
        ticket_code: issued.ticket_code,
        ticket_token: issued.public_token,
        ticket_url: issued.ticket_url,
        qr_image_url: issued.qr_image_url,
        pdf_storage_url: issued.pdf_storage_url
      });
    }

    return res.json({
      already_paid: false,
      is_addon: Boolean(order.is_addon),
      order_id: order.id,
      order_code: order.order_code,
      customer_name: order.customer_name,
      total_amount: order.total_amount,
      payment_status: order.payment_status,
      payment_method: order.pos_payment_method || null,
      doku_configured: getDokuConfig().isConfigured
    });
  } catch (err) {
    return sendServerError(res, err, 'PAY_ORDER');
  }
});

export default router;