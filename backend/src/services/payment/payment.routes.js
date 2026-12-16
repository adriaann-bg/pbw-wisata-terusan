import { Router } from 'express';
import { query } from '../../config/db.js';
import { createQrisCharge, verifyWebhookSignature } from '../../utils/qris.js';
import { issueTicketForPaidOrder } from './payment.service.js';
import { sendBrevoEmail } from '../../utils/brevo.js';
import { addSseClient, broadcastSse } from '../../config/sse.js';

const router = Router();

// POST /api/payments/qris — Generate kode QRIS Sandbox untuk order PENDING
router.post('/qris', async (req, res) => {
  try {
    const { order_id } = req.body;
    const orderRes = await query('SELECT * FROM orders WHERE id = $1', [order_id]);
    if (orderRes.rowCount === 0) return res.status(404).json({ error: 'Order tidak ditemukan.' });
    const order = orderRes.rows[0];

    if (order.payment_status === 'PAID') {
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
    return res.status(500).json({ error: err.message });
  }
});

// POST /api/payments/webhook — Callback QRIS Gateway (SETTLEMENT / PAID / EXPIRE / FAILED)
router.post('/webhook', async (req, res) => {
  try {
    const { order_id: orderCode, transaction_status, status_code = '200', gross_amount, signature_key } = req.body;
    if (!verifyWebhookSignature({ orderCode, statusCode: status_code, grossAmount: gross_amount, signatureKey: signature_key })) {
      return res.status(403).json({ error: 'Signature webhook tidak valid.' });
    }

    const orderRes = await query('SELECT * FROM orders WHERE order_code = $1', [orderCode]);
    if (orderRes.rowCount === 0) return res.status(404).json({ error: 'Order tidak ditemukan.' });
    const order = orderRes.rows[0];

    const normalized = String(transaction_status || '').toUpperCase();
    if (['SETTLEMENT', 'PAID', 'CAPTURE'].includes(normalized)) {
      await query("UPDATE orders SET payment_status = 'PAID', paid_at = NOW() WHERE id = $1", [order.id]);
      const ticket = await issueTicketForPaidOrder(order.id);
      return res.json({
        status: 'PAID',
        ticket_code: ticket.ticket_code,
        ticket_token: ticket.public_token,
        ticket_url: ticket.ticket_url,
        qr_image_url: ticket.qr_image_url,
        pdf_storage_url: ticket.pdf_storage_url
      });
    }

    if (['EXPIRE', 'EXPIRED', 'FAILED', 'CANCEL', 'DENY'].includes(normalized)) {
      const nextStatus = normalized.includes('EXPIRE') ? 'EXPIRED' : 'FAILED';
      await query('UPDATE orders SET payment_status = $1 WHERE id = $2', [nextStatus, order.id]);
      await sendBrevoEmail({
        toEmail: order.customer_email,
        toName: order.customer_name,
        subject: `Pembayaran Pesanan ${order.order_code} ${nextStatus}`,
        htmlContent: `<p>Halo ${order.customer_name}, pembayaran pesanan <b>${order.order_code}</b> berstatus <b>${nextStatus}</b>. Silakan lakukan pemesanan ulang melalui website.</p>`
      });
      broadcastSse(`order:${order.id}`, 'payment_status', { status: nextStatus });
      return res.json({ status: nextStatus });
    }

    return res.json({ status: 'IGNORED' });
  } catch (err) {
    return res.status(500).json({ error: err.message });
  }
});

// GET /api/payments/stream/:orderId — SSE real-time status pembayaran
router.get('/stream/:orderId', (req, res) => {
  res.setHeader('Content-Type', 'text/event-stream');
  res.setHeader('Cache-Control', 'no-cache');
  res.setHeader('Connection', 'keep-alive');
  res.flushHeaders();
  addSseClient(`order:${req.params.orderId}`, res);
});


// GET /api/payments/order/:orderId — Ambil ringkasan tagihan untuk pembayaran langsung
router.get('/order/:orderId', async (req, res) => {
  try {
    const orderRes = await query('SELECT * FROM orders WHERE id = $1', [req.params.orderId]);
    if (orderRes.rowCount === 0) return res.status(404).json({ error: 'Order tidak ditemukan.' });
    const order = orderRes.rows[0];

    if (order.payment_status === 'PAID') {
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

    return res.json({
      already_paid: false,
      order_id: order.id,
      order_code: order.order_code,
      customer_name: order.customer_name,
      total_amount: order.total_amount
    });
  } catch (err) {
    return res.status(500).json({ error: err.message });
  }
});

export default router;
