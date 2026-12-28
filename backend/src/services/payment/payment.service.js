import QRCode from 'qrcode';
import { query, pool, formatDateOnly } from '../../config/db.js';
import { generateTokenizedTicketToken } from '../../utils/token.js';
import { generateEticketPdf } from '../../utils/pdf.js';
import { sendBrevoEmail } from '../../utils/brevo.js';
import { broadcastSse } from '../../config/sse.js';
import { escapeHtml } from '../../utils/security.js';

function formatRupiah(amount) {
  const num = Number(amount || 0);
  if (!Number.isFinite(num)) return 'Rp 0';
  return `Rp ${Math.round(num).toLocaleString('id-ID')}`;
}

function buildDuolingoTicketEmailHtml({
  customerName,
  orderCode,
  ticketCode,
  orderType,
  visitDate,
  totalPax,
  totalAmount,
  tokenizedUrl
}) {
  const safeName = escapeHtml(customerName || 'Sobat Wisata');
  const safeOrderCode = escapeHtml(orderCode || '-');
  const safeTicketCode = escapeHtml(ticketCode || '-');
  const safeType = escapeHtml(String(orderType || 'PASS').toUpperCase());
  const safeDate = escapeHtml(visitDate || '-');
  const safeLink = escapeHtml(tokenizedUrl || '#');
  const safeTotal = escapeHtml(formatRupiah(totalAmount));

  return `
  <!DOCTYPE html>
  <html lang="id">
  <head>
    <meta charset="UTF-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1.0" />
    <title>E-Tiket Wisata Terusan</title>
  </head>
  <body style="margin:0;padding:0;background-color:#F0F9FF;font-family:'Segoe UI',Roboto,Helvetica,Arial,sans-serif;color:#1E293B;">
    <table role="presentation" width="100%" cellspacing="0" cellpadding="0" border="0" style="background-color:#F0F9FF;padding:28px 12px;">
      <tr>
        <td align="center">
          <table role="presentation" width="100%" cellspacing="0" cellpadding="0" border="0" style="max-width:540px;background-color:#FFFFFF;border-radius:20px;border:2px solid #E2E8F0;overflow:hidden;">
            <!-- Header Cerah -->
            <tr>
              <td align="center" style="background-color:#58CC02;padding:26px 24px 22px 24px;border-bottom:4px solid #46A302;">
                <div style="display:inline-block;background-color:#FFFFFF;color:#46A302;font-weight:800;font-size:11px;letter-spacing:1.2px;padding:6px 14px;border-radius:999px;text-transform:uppercase;margin-bottom:10px;">
                  Wisata Terusan • Zoo &amp; Park
                </div>
                <h1 style="margin:0;font-size:24px;line-height:1.25;font-weight:800;color:#FFFFFF;">
                  Tiket Kamu Sudah Siap!
                </h1>
                <p style="margin:6px 0 0 0;font-size:13px;font-weight:600;color:#ECFDF5;">
                  Pembayaran berhasil dikonfirmasi — Have a wild day!
                </p>
              </td>
            </tr>

            <!-- Isi Utama -->
            <tr>
              <td style="padding:26px 24px 22px 24px;">
                <p style="margin:0 0 10px 0;font-size:16px;line-height:1.5;font-weight:700;color:#0F172A;">
                  Halo, ${safeName}!
                </p>
                <p style="margin:0 0 18px 0;font-size:14px;line-height:1.6;color:#475569;">
                  Bukti pembayaran &amp; E-Tiket PDF (ukuran portrait <strong>3,5 &times; 8,5 in</strong>) sudah kami lampirkan pada email ini. Simpan baik-baik untuk ditunjukkan di loket gerbang awal.
                </p>

                <!-- Kartu Kode E-Tiket -->
                <table role="presentation" width="100%" cellspacing="0" cellpadding="0" border="0" style="margin:0 0 18px 0;">
                  <tr>
                    <td align="center" style="background-color:#FFFBEB;border:2px solid #F59E0B;border-radius:16px;padding:18px 14px;">
                      <div style="font-size:11px;font-weight:800;letter-spacing:1.1px;color:#B45309;text-transform:uppercase;margin-bottom:6px;">
                        Kode E-Tiket • ${safeType}
                      </div>
                      <div style="font-family:'Courier New',Courier,monospace;font-size:24px;line-height:1.2;font-weight:900;letter-spacing:2px;color:#0F172A;">
                        ${safeTicketCode}
                      </div>
                    </td>
                  </tr>
                </table>

                <!-- Ringkasan Pesanan -->
                <table role="presentation" width="100%" cellspacing="0" cellpadding="0" border="0" style="margin:0 0 20px 0;background-color:#F8FAFC;border:1px solid #E2E8F0;border-radius:14px;padding:14px 16px;">
                  <tr>
                    <td style="font-size:13px;color:#64748B;padding:4px 0;">No. Pesanan</td>
                    <td align="right" style="font-size:13px;font-weight:700;color:#0F172A;padding:4px 0;">${safeOrderCode}</td>
                  </tr>
                  <tr>
                    <td style="font-size:13px;color:#64748B;padding:4px 0;">Tanggal Kunjungan</td>
                    <td align="right" style="font-size:13px;font-weight:700;color:#0F766E;padding:4px 0;">${safeDate}</td>
                  </tr>
                  <tr>
                    <td style="font-size:13px;color:#64748B;padding:4px 0;">Jumlah Peserta</td>
                    <td align="right" style="font-size:13px;font-weight:700;color:#0F172A;padding:4px 0;">${Number(totalPax)} Pax</td>
                  </tr>
                  <tr>
                    <td style="font-size:13px;color:#64748B;padding:6px 0 2px 0;border-top:1px dashed #CBD5E1;">Total Dibayar</td>
                    <td align="right" style="font-size:15px;font-weight:800;color:#46A302;padding:6px 0 2px 0;border-top:1px dashed #CBD5E1;">${safeTotal}</td>
                  </tr>
                </table>

                <!-- Tombol CTA -->
                <table role="presentation" width="100%" cellspacing="0" cellpadding="0" border="0" style="margin:0 0 20px 0;">
                  <tr>
                    <td align="center">
                      <a href="${safeLink}"
                         style="display:inline-block;width:100%;max-width:360px;box-sizing:border-box;background-color:#1CB0F6;color:#FFFFFF;text-decoration:none;font-size:15px;font-weight:800;text-align:center;padding:14px 20px;border-radius:14px;border-bottom:4px solid #1899D6;">
                        Buka E-Tiket Digital &amp; QR Peserta
                      </a>
                    </td>
                  </tr>
                </table>

                <!-- Panduan Singkat -->
                <table role="presentation" width="100%" cellspacing="0" cellpadding="0" border="0">
                  <tr>
                    <td style="background-color:#EFF6FF;border:1px solid #BFDBFE;border-radius:12px;padding:12px 14px;font-size:12px;line-height:1.6;color:#1E3A8A;">
                      <strong style="color:#0369A1;">Panduan Singkat:</strong><br />
1. Tunjukkan <strong>QR Master</strong> (di PDF lampiran atau halaman E-Tiket) ke <strong>Loket Gerbang Awal</strong> untuk cetak tiket gelang fisik.<br />
2. Gunakan <strong>QR/Barcode Peserta</strong> pada halaman E-Tiket atau gelang untuk masuk tiap wahana.
                    </td>
                  </tr>
                </table>
              </td>
            </tr>

            <!-- Footer -->
            <tr>
              <td align="center" style="background-color:#F8FAFC;border-top:1px solid #E2E8F0;padding:16px 24px;font-size:12px;line-height:1.5;color:#64748B;">
                Non-refundable &bull; Re-schedule mandiri maksimal H-1 (1&times;).<br />
                &copy; ${new Date().getFullYear()} <strong style="color:#0F766E;">Wisata Terusan Terpadu</strong>
              </td>
            </tr>
          </table>
        </td>
      </tr>
    </table>
  </body>
  </html>`;
}

export async function issueTicketForPaidOrder(orderId) {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const orderRes = await client.query('SELECT * FROM orders WHERE id = $1 FOR UPDATE', [orderId]);
    if (orderRes.rowCount === 0) throw new Error('Order tidak ditemukan.');
    const order = orderRes.rows[0];
    const visitDateStr = formatDateOnly(order.visit_date);

    // =========================================================================
    // CABANG ADD-ON: Aktifkan kuota wahana ke tiket induk (tanpa tiket baru)
    // =========================================================================
    if (order.is_addon && order.parent_ticket_id) {
      const parentRes = await client.query(
        'SELECT * FROM digital_tickets WHERE id = $1 FOR UPDATE',
        [order.parent_ticket_id]
      );
      if (parentRes.rowCount === 0) {
        throw new Error('Tiket induk untuk Add-On tidak ditemukan.');
      }
      const parentTicket = parentRes.rows[0];
      const redirectUrl = `/admin/loket/pos?addon_paid=1&order_code=${encodeURIComponent(order.order_code)}`;

      // Guard idempotensi agar webhook / polling ganda tidak menambah kuota 2x
      const alreadyApplied = await client.query(
        'SELECT 1 FROM unit_attraction_usages WHERE source_order_id = $1 LIMIT 1',
        [order.id]
      );

      if (alreadyApplied.rowCount === 0) {
        const addonItemsRes = await client.query(
          'SELECT attraction_id, quantity FROM order_items WHERE order_id = $1 AND attraction_id IS NOT NULL',
          [order.id]
        );
        const unitsRes = await client.query(
          'SELECT id FROM ticket_units WHERE ticket_id = $1 ORDER BY unit_number ASC',
          [parentTicket.id]
        );

        const addonQty = Math.max(1, Number(order.quantity) || 1);
        for (const item of addonItemsRes.rows) {
          const itemQty = Math.max(1, Number(item.quantity) || addonQty);
          const existingQuota = await client.query(
            'SELECT id FROM ticket_attraction_quotas WHERE ticket_id = $1 AND attraction_id = $2 LIMIT 1',
            [parentTicket.id, item.attraction_id]
          );
          if (existingQuota.rowCount > 0) {
            await client.query(
              `UPDATE ticket_attraction_quotas
               SET total_pax = total_pax + $1, usage_status = 'BELUM_DIGUNAKAN'
               WHERE id = $2`,
              [itemQty, existingQuota.rows[0].id]
            );
          } else {
            await client.query(
              `INSERT INTO ticket_attraction_quotas (ticket_id, attraction_id, total_pax, used_pax, usage_status)
               VALUES ($1, $2, $3, 0, 'BELUM_DIGUNAKAN')`,
              [parentTicket.id, item.attraction_id, itemQty]
            );
          }

          // Insert baris BARU setiap kali beli ulang agar riwayat setiap sesi wahana tercatat terpisah
          for (const unit of unitsRes.rows) {
            await client.query(
              `INSERT INTO unit_attraction_usages (unit_id, attraction_id, usage_status, source_order_id, is_addon)
               VALUES ($1, $2, 'BELUM_DIGUNAKAN', $3, TRUE)`,
              [unit.id, item.attraction_id, order.id]
            );
          }
        }

        if (parentTicket.ticket_status === 'COMPLETED') {
          await client.query(
            "UPDATE digital_tickets SET ticket_status = 'PARTIALLY_USED' WHERE id = $1",
            [parentTicket.id]
          );
        }
      }

      await client.query('COMMIT');

      broadcastSse(`order:${order.id}`, 'payment_status', {
        status: 'PAID',
        is_addon: true,
        order_code: order.order_code,
        ticket_code: parentTicket.ticket_code,
        redirect_url: redirectUrl
      });

      return {
        is_addon: true,
        order_code: order.order_code,
        ticket_code: parentTicket.ticket_code,
        ticket_status: parentTicket.ticket_status,
        active_visit_date: formatDateOnly(parentTicket.active_visit_date),
        redirect_url: redirectUrl
      };
    }

    // Cegah penerbitan ganda (aman dari race condition berkat FOR UPDATE)
    const existing = await client.query('SELECT * FROM digital_tickets WHERE order_id = $1', [order.id]);
    if (existing.rowCount > 0) {
      await client.query('COMMIT');
      const ex = existing.rows[0];
      const frontendUrl = process.env.FRONTEND_URL || (process.env.NODE_ENV === 'production' ? 'https://wisataterusan.adriandev.my.id' : 'http://localhost:3000');
      const qrImg = await QRCode.toDataURL(ex.qr_encrypted_payload, { width: 240, margin: 1 });
      return {
        ticket_code: ex.ticket_code,
        ticket_status: ex.ticket_status,
        pdf_storage_url: ex.pdf_storage_url,
        active_visit_date: formatDateOnly(ex.active_visit_date),
        public_token: ex.qr_encrypted_payload,
        ticket_url: `${frontendUrl}/ticket?token=${encodeURIComponent(ex.qr_encrypted_payload)}`,
        qr_image_url: qrImg
      };
    }

    const { publicToken, tokenHash } = generateTokenizedTicketToken();
    const prefix = order.order_type === 'BUNDLING' ? 'BD' : 'CT';
    const ticketCode = `${prefix}-${Date.now().toString().slice(-6)}-${Math.floor(100 + Math.random() * 900)}`;
    const frontendUrl = process.env.FRONTEND_URL || (process.env.NODE_ENV === 'production' ? 'https://wisataterusan.adriandev.my.id' : 'http://localhost:3000');
    const tokenizedUrl = `${frontendUrl}/ticket?token=${encodeURIComponent(publicToken)}`;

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
      [order.id, ticketCode, tokenHash, publicToken, visitDateStr]
    );
    const ticket = ticketRes.rows[0];

    // Ringkasan kuota wahana per tiket
    for (const attrId of attractionIds) {
      await client.query(
        `INSERT INTO ticket_attraction_quotas (ticket_id, attraction_id, total_pax, used_pax, usage_status)
         VALUES ($1, $2, $3, 0, 'BELUM_DIGUNAKAN')`,
        [ticket.id, attrId, order.quantity]
      );
    }

    // Penerbitan unit tiket/gelang terpisah per peserta (QR Sub & Barcode Sub)
    const totalQty = Math.max(1, Number(order.quantity) || 1);
    for (let i = 1; i <= totalQty; i++) {
      const unitCode = `${ticketCode}-U${String(i).padStart(2, '0')}`;
      const holderName = i === 1 ? order.customer_name : `Tamu ${i} - ${order.customer_name}`;
      const unitRes = await client.query(
        `INSERT INTO ticket_units (ticket_id, unit_number, unit_code, holder_name)
         VALUES ($1, $2, $3, $4) RETURNING id`,
        [ticket.id, i, unitCode, holderName]
      );
      const unitId = unitRes.rows[0].id;

      for (const attrId of attractionIds) {
        await client.query(
          `INSERT INTO unit_attraction_usages (unit_id, attraction_id, usage_status)
           VALUES ($1, $2, 'BELUM_DIGUNAKAN')`,
          [unitId, attrId]
        );
      }
    }

    const quotaDetails = await client.query(
      `SELECT taq.total_pax, a.name AS attraction_name, l.name AS location_name
       FROM ticket_attraction_quotas taq
       JOIN attractions a ON a.id = taq.attraction_id
       JOIN locations l ON l.id = a.location_id
       WHERE taq.ticket_id = $1
       ORDER BY l.name, a.name`,
      [ticket.id]
    );

    await client.query('COMMIT');

    const pdf = await generateEticketPdf({
      ticketCode,
      orderCode: order.order_code,
      customerName: order.customer_name,
      customerEmail: order.customer_email,
      visitDate: visitDateStr,
      qrPayload: publicToken,
      attractions: quotaDetails.rows,
      tokenizedUrl,
      orderType: order.order_type,
      totalPax: totalQty,
      subtotalAmount: order.subtotal_amount,
      discountAmount: order.discount_amount,
      totalAmount: order.total_amount,
      paymentStatus: order.payment_status
    });

    await query('UPDATE digital_tickets SET pdf_storage_url = $1, email_sent_at = NOW() WHERE id = $2', [
      pdf.storageUrl,
      ticket.id
    ]);

    const qrImageDataUrl = await QRCode.toDataURL(publicToken, { width: 240, margin: 1 });

    try {
      await sendBrevoEmail({
        toEmail: order.customer_email,
        toName: order.customer_name,
        subject: `E-Tiket & Bukti Pembayaran Anda (${ticketCode})`,
        htmlContent: buildDuolingoTicketEmailHtml({
          customerName: order.customer_name,
          orderCode: order.order_code,
          ticketCode,
          orderType: order.order_type,
          visitDate: visitDateStr,
          totalPax: totalQty,
          totalAmount: order.total_amount,
          tokenizedUrl
        }),
        attachmentBase64: pdf.base64,
        attachmentName: `Bukti-Tiket-${ticketCode}.pdf`
      });
    } catch (emailErr) {
      console.error('[BREVO WARN]', emailErr.message);
    }

    broadcastSse(`order:${order.id}`, 'payment_status', {
      status: 'PAID',
      ticket_code: ticketCode,
      order_type: order.order_type,
      ticket_url: tokenizedUrl,
      ticket_token: publicToken,
      qr_image_url: qrImageDataUrl,
      pdf_storage_url: pdf.storageUrl
    });

    return {
      ticket_code: ticket.ticket_code,
      ticket_status: ticket.ticket_status,
      active_visit_date: formatDateOnly(ticket.active_visit_date),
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