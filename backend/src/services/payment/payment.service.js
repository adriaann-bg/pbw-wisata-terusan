import QRCode from 'qrcode';
import { query, pool } from '../../config/db.js';
import { generateTokenizedTicketToken } from '../../utils/token.js';
import { generateEticketPdf } from '../../utils/pdf.js';
import { sendBrevoEmail } from '../../utils/brevo.js';
import { broadcastSse } from '../../config/sse.js';

export async function issueTicketForPaidOrder(orderId) {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const orderRes = await client.query('SELECT * FROM orders WHERE id = $1', [orderId]);
    if (orderRes.rowCount === 0) throw new Error('Order tidak ditemukan.');
    const order = orderRes.rows[0];

    // Cegah penerbitan ganda
    const existing = await client.query('SELECT * FROM digital_tickets WHERE order_id = $1', [order.id]);
    if (existing.rowCount > 0) {
      await client.query('COMMIT');
      const ex = existing.rows[0];
      const frontendUrl = process.env.FRONTEND_URL || 'http://localhost:3000';
      const qrImg = await QRCode.toDataURL(ex.qr_encrypted_payload, { width: 240, margin: 1 });
      return {
        ...ex,
        public_token: ex.qr_encrypted_payload,
        ticket_url: `${frontendUrl}/ticket.html?token=${encodeURIComponent(ex.qr_encrypted_payload)}`,
        qr_image_url: qrImg
      };
    }

    const { publicToken, tokenHash } = generateTokenizedTicketToken();
    const prefix = order.order_type === 'BUNDLING' ? 'BD' : 'CT';
    const ticketCode = `${prefix}-${Date.now().toString().slice(-6)}-${Math.floor(100 + Math.random() * 900)}`;
    const frontendUrl = process.env.FRONTEND_URL || 'http://localhost:3000';
    const tokenizedUrl = `${frontendUrl}/ticket.html?token=${encodeURIComponent(publicToken)}`;

    // Kumpulkan seluruh wahana dari order_items (baik BUNDLING maupun CUSTOM)
    const itemsRes = await client.query('SELECT * FROM order_items WHERE order_id = $1', [order.id]);
    const attractionIds = new Set();

    for (const item of itemsRes.rows) {
      if (item.package_id) {
        const pkgAttrs = await client.query(
          'SELECT attraction_id FROM package_attractions WHERE package_id = $1',
          [item.package_id]
        );
        pkgAttrs.rows.forEach((r) => attractionIds.add(r.attraction_id));
      } else if (item.attraction_id) {
        attractionIds.add(item.attraction_id);
      }
    }

    const ticketRes = await client.query(
      `INSERT INTO digital_tickets (
        order_id, ticket_code, token_hash, qr_encrypted_payload, active_visit_date, ticket_status
      ) VALUES ($1, $2, $3, $4, $5, 'ACTIVE') RETURNING *`,
      [order.id, ticketCode, tokenHash, publicToken, order.visit_date]
    );
    const ticket = ticketRes.rows[0];

    for (const attrId of attractionIds) {
      await client.query(
        `INSERT INTO ticket_attraction_quotas (ticket_id, attraction_id, total_pax, used_pax, usage_status)
         VALUES ($1, $2, $3, 0, 'BELUM_DIGUNAKAN')`,
        [ticket.id, attrId, order.quantity]
      );
    }

    const quotaDetails = await client.query(
      `SELECT taq.total_pax, a.name AS attraction_name, l.name AS location_name
       FROM ticket_attraction_quotas taq
       JOIN attractions a ON a.id = taq.attraction_id
       JOIN locations l ON l.id = a.location_id
       WHERE taq.ticket_id = $1`,
      [ticket.id]
    );

    await client.query('COMMIT');

    // Generate E-Tiket PDF + QR Code lalu kirim email via Brevo
    const pdf = await generateEticketPdf({
      ticketCode,
      customerName: order.customer_name,
      visitDate: order.visit_date instanceof Date ? order.visit_date.toISOString().slice(0, 10) : String(order.visit_date).slice(0, 10),
      qrPayload: publicToken,
      attractions: quotaDetails.rows,
      tokenizedUrl
    });

    await query('UPDATE digital_tickets SET pdf_storage_url = $1, email_sent_at = NOW() WHERE id = $2', [
      pdf.storageUrl,
      ticket.id
    ]);

    const qrImageDataUrl = await QRCode.toDataURL(publicToken, { width: 240, margin: 1 });

    // Kirim email Brevo secara aman agar tidak menghambat tampilan QR tiket instan
    try {
      await sendBrevoEmail({
        toEmail: order.customer_email,
        toName: order.customer_name,
        subject: `E-Tiket Wisata Terusan Anda (${ticketCode})`,
        htmlContent: `<h3>Pembelian Tiket Berhasil!</h3>
          <p>Halo <b>${order.customer_name}</b>, pembayaran pesanan <b>${order.order_code}</b> telah terkonfirmasi.</p>
          <p>Tanggal Kunjungan: <b>${order.visit_date instanceof Date ? order.visit_date.toISOString().slice(0, 10) : String(order.visit_date).slice(0, 10)}</b></p>
          <p><a href="${tokenizedUrl}" style="display:inline-block;padding:10px 18px;background:#0F4C5C;color:#fff;text-decoration:none;border-radius:6px;">Buka E-Tiket Interaktif</a></p>
          <p>File E-Tiket PDF juga terlampir pada email ini.</p>`,
        attachmentBase64: pdf.base64,
        attachmentName: `${ticketCode}.pdf`
      });
    } catch (emailErr) {
      console.error('[BREVO WARN]', emailErr.message);
    }

    broadcastSse(`order:${order.id}`, 'payment_status', {
      status: 'PAID',
      ticket_code: ticketCode, order_type: order.order_type,
      ticket_url: tokenizedUrl,
      ticket_token: publicToken,
      qr_image_url: qrImageDataUrl,
      pdf_storage_url: pdf.storageUrl
    });

    return {
      ...ticket,
      public_token: publicToken,
      ticket_url: tokenizedUrl,
      qr_image_url: qrImageDataUrl,
      pdf_storage_url: pdf.storageUrl
    };
  } catch (err) {
    await client.query('ROLLBACK');
    throw err;
  } finally {
    client.release();
  }
}
