import { Router } from 'express';
import QRCode from 'qrcode';
import { query } from '../../config/db.js';
import { hashToken, verifyTokenSignature } from '../../utils/token.js';
import { authenticateJwt, requireRoles } from '../../middleware/auth.js';
import { addSseClient, broadcastSse } from '../../config/sse.js';
import { sendBrevoEmail } from '../../utils/brevo.js';
import { generateEticketPdfBuffer } from '../../utils/pdf.js';

const router = Router();

// GET /api/tickets/view/:token — Akses E-Tiket terproteksi Tokenized Link (UUIDv4 + HMAC)
router.get('/tickets/view/:token', async (req, res) => {
  try {
    const publicToken = req.params.token;
    if (!verifyTokenSignature(publicToken)) {
      return res.status(403).json({ error: 'Token E-Tiket tidak sah atau telah dimodifikasi.' });
    }
    const tokenHash = hashToken(publicToken);

    const tRes = await query(
      `SELECT dt.*, o.order_code, o.customer_name, o.customer_email, o.customer_phone, o.order_type
       FROM digital_tickets dt
       JOIN orders o ON o.id = dt.order_id
       WHERE dt.token_hash = $1`,
      [tokenHash]
    );
    if (tRes.rowCount === 0) return res.status(404).json({ error: 'E-Tiket tidak ditemukan.' });
    const ticket = tRes.rows[0];

    const quotasRes = await query(
      `SELECT taq.*, a.name AS attraction_name, l.name AS location_name
       FROM ticket_attraction_quotas taq
       JOIN attractions a ON a.id = taq.attraction_id
       JOIN locations l ON l.id = a.location_id
       WHERE taq.ticket_id = $1 ORDER BY l.name, a.name`,
      [ticket.id]
    );

    const waNumber = process.env.WHATSAPP_ADMIN_NUMBER || '6281357012572';
    const attractionList = quotasRes.rows.map((q) => q.attraction_name).join(', ');
    const csText = encodeURIComponent(
      `Halo Customer Care, saya ${ticket.customer_name} (Kode Tiket: ${ticket.ticket_code}, Tanggal: ${String(
        ticket.active_visit_date
      ).slice(0, 10)}, Wahana: ${attractionList}) membutuhkan bantuan.`
    );

    const qrImageDataUrl = await QRCode.toDataURL(publicToken, { width: 240, margin: 1 });

    return res.json({
      ticket,
      qr_image_url: qrImageDataUrl,
      quotas: quotasRes.rows,
      whatsapp_cs_url: `https://wa.me/${waNumber}?text=${csText}`
    });
  } catch (err) {
    return res.status(500).json({ error: err.message });
  }
});

// GET /api/tickets/stream/:token — SSE real-time status pemakaian wahana di layar pengunjung
router.get('/tickets/stream/:token', (req, res) => {
  if (!verifyTokenSignature(req.params.token)) return res.status(403).end();
  res.setHeader('Content-Type', 'text/event-stream');
  res.setHeader('Cache-Control', 'no-cache');
  res.setHeader('Connection', 'keep-alive');
  res.flushHeaders();
  addSseClient(`ticket:${hashToken(req.params.token)}`, res);
});

// POST /api/tickets/:token/reschedule — Ajukan perubahan tanggal + link konfirmasi WhatsApp
router.post('/tickets/:token/reschedule', async (req, res) => {
  try {
    const publicToken = req.params.token;
    if (!verifyTokenSignature(publicToken)) return res.status(403).json({ error: 'Token tidak valid.' });
    const { new_visit_date, reason } = req.body;
    if (!new_visit_date) return res.status(400).json({ error: 'Tanggal kunjungan baru wajib diisi.' });

    const tRes = await query(
      `SELECT dt.*, o.customer_name FROM digital_tickets dt
       JOIN orders o ON o.id = dt.order_id WHERE dt.token_hash = $1`,
      [hashToken(publicToken)]
    );
    if (tRes.rowCount === 0) return res.status(404).json({ error: 'Tiket tidak ditemukan.' });
    const ticket = tRes.rows[0];

    await query(
      `INSERT INTO reschedule_requests (ticket_id, old_visit_date, new_visit_date, reason)
       VALUES ($1, $2, $3, $4)`,
      [ticket.id, ticket.active_visit_date, new_visit_date, reason || 'Permintaan pengunjung']
    );

    const waNumber = process.env.WHATSAPP_ADMIN_NUMBER || '6281357012572';
    const waText = encodeURIComponent(
      `[KONFIRMASI RE-SCHEDULE]\nNama: ${ticket.customer_name}\nKode Tiket: ${ticket.ticket_code}\nTanggal Lama: ${String(
        ticket.active_visit_date
      ).slice(0, 10)}\nTanggal Baru: ${new_visit_date}\nAlasan: ${reason || '-'}`
    );
    return res.json({ message: 'Pengajuan re-schedule tercatat.', whatsapp_confirm_url: `https://wa.me/${waNumber}?text=${waText}` });
  } catch (err) {
    return res.status(500).json({ error: err.message });
  }
});

// POST /api/scanner/validate — Validasi Scan QR Real-Time oleh Petugas Scanner (Sequence Diagram)
router.post('/scanner/validate', authenticateJwt, requireRoles('SCANNER', 'SUPER_ADMIN'), async (req, res) => {
  try {
    const { qr_token, attraction_id } = req.body;
    if (!verifyTokenSignature(qr_token)) {
      return res.status(400).json({ valid: false, reason: 'QR Code tidak sah atau rusak.' });
    }
    const tokenHash = hashToken(qr_token);

    const tRes = await query(
      `SELECT dt.*, o.customer_name, o.customer_email FROM digital_tickets dt
       JOIN orders o ON o.id = dt.order_id WHERE dt.token_hash = $1`,
      [tokenHash]
    );
    if (tRes.rowCount === 0) {
      return res.status(400).json({ valid: false, reason: 'Tiket tidak ditemukan di sistem.' });
    }
    const ticket = tRes.rows[0];

    const attrRes = await query('SELECT id, location_id, name FROM attractions WHERE id = $1', [attraction_id]);
    if (attrRes.rowCount === 0) return res.status(404).json({ valid: false, reason: 'Wahana tidak valid.' });
    const attraction = attrRes.rows[0];

    // Cek kecocokan tanggal kunjungan (hari ini)
    const today = new Date().toISOString().slice(0, 10);
    const activeDate = new Date(ticket.active_visit_date).toISOString().slice(0, 10);
    if (activeDate !== today) {
      await query(
        `INSERT INTO scan_logs (ticket_id, attraction_id, location_id, scanner_user_id, scan_result, notes)
         VALUES ($1, $2, $3, $4, 'REJECTED_WRONG_DATE', $5)`,
        [ticket.id, attraction.id, attraction.location_id, req.user.id, `Berlaku: ${activeDate}`]
      );
      return res.status(400).json({ valid: false, reason: `Tanggal kunjungan tidak sesuai (berlaku ${activeDate}).` });
    }

    const qRes = await query(
      'SELECT * FROM ticket_attraction_quotas WHERE ticket_id = $1 AND attraction_id = $2',
      [ticket.id, attraction.id]
    );
    if (qRes.rowCount === 0) {
      await query(
        `INSERT INTO scan_logs (ticket_id, attraction_id, location_id, scanner_user_id, scan_result, notes)
         VALUES ($1, $2, $3, $4, 'REJECTED_INVALID', 'Wahana tidak termasuk dalam paket tiket')`,
        [ticket.id, attraction.id, attraction.location_id, req.user.id]
      );
      return res.status(400).json({ valid: false, reason: 'Wahana ini tidak termasuk dalam paket tiket.' });
    }

    const quota = qRes.rows[0];
    if (quota.usage_status === 'SUDAH_DIGUNAKAN') {
      await query(
        `INSERT INTO scan_logs (ticket_id, attraction_id, location_id, scanner_user_id, scan_result, notes)
         VALUES ($1, $2, $3, $4, 'REJECTED_USED', 'Kuota wahana sudah terpakai')`,
        [ticket.id, attraction.id, attraction.location_id, req.user.id]
      );
      return res.status(400).json({ valid: false, reason: 'Tiket untuk wahana ini SUDAH DIGUNAKAN.' });
    }

    // Valid! Tandai SUDAH_DIGUNAKAN dan catat scan_logs
    await query(
      `UPDATE ticket_attraction_quotas
       SET used_pax = total_pax, usage_status = 'SUDAH_DIGUNAKAN', last_scanned_at = NOW()
       WHERE id = $1`,
      [quota.id]
    );
    await query(
      `INSERT INTO scan_logs (ticket_id, attraction_id, location_id, scanner_user_id, scan_result, notes)
       VALUES ($1, $2, $3, $4, 'SUCCESS', 'Akses diterima')`,
      [ticket.id, attraction.id, attraction.location_id, req.user.id]
    );

    // Cek sisa kuota wahana lain pada tiket ini
    const remRes = await query(
      `SELECT COUNT(*)::int AS remaining FROM ticket_attraction_quotas
       WHERE ticket_id = $1 AND usage_status = 'BELUM_DIGUNAKAN'`,
      [ticket.id]
    );
    const remaining = remRes.rows[0].remaining;
    const nextTicketStatus = remaining === 0 ? 'COMPLETED' : 'PARTIALLY_USED';
    await query('UPDATE digital_tickets SET ticket_status = $1 WHERE id = $2', [nextTicketStatus, ticket.id]);

    // Push real-time update ke layar E-Tiket Pengunjung via SSE
    broadcastSse(`ticket:${tokenHash}`, 'quota_updated', {
      attraction_id: attraction.id,
      attraction_name: attraction.name,
      usage_status: 'SUDAH_DIGUNAKAN',
      ticket_status: nextTicketStatus
    });

    // Jika semua wahana selesai (remaining === 0), jadwalkan email apresiasi Brevo +1 jam
    if (remaining === 0 && !ticket.thank_you_email_sent_at) {
      const scheduledAt = new Date(Date.now() + 60 * 60 * 1000).toISOString();
      await sendBrevoEmail({
        toEmail: ticket.customer_email,
        toName: ticket.customer_name,
        subject: 'Terima Kasih Telah Berkunjung! - Wisata Terusan',
        htmlContent: `<p>Halo <b>${ticket.customer_name}</b>, terima kasih telah menyelesaikan seluruh rangkaian wahana hari ini. Sampai jumpa di kunjungan berikutnya!</p>`,
        scheduledAt
      });
      await query('UPDATE digital_tickets SET thank_you_email_sent_at = NOW() WHERE id = $1', [ticket.id]);
    }

    return res.json({
      valid: true,
      customer_name: ticket.customer_name,
      ticket_code: ticket.ticket_code,
      attraction_name: attraction.name,
      total_pax: quota.total_pax,
      remaining_attractions: remaining
    });
  } catch (err) {
    return res.status(500).json({ error: err.message });
  }
});

// GET /api/reports/summary — Laporan Manajemen Terintegrasi (Pengunjung, Keuangan, Kanal, Kepadatan, & Tren Waktu)
router.get('/reports/summary', authenticateJwt, requireRoles('SUPER_ADMIN', 'LOKET_UTAMA', 'SUB_LOKET'), async (_req, res) => {
  try {
    const [finance, channels, traffic, daily, weekly, monthly, yearly] = await Promise.all([
      query(`SELECT
               COUNT(*)::int AS total_orders,
               COALESCE(SUM(quantity), 0)::int AS total_visitors,
               COALESCE(SUM(subtotal_amount), 0)::numeric AS gross_revenue,
               COALESCE(SUM(discount_amount), 0)::numeric AS total_discount,
               COALESCE(SUM(total_amount), 0)::numeric AS net_revenue
             FROM orders WHERE payment_status = 'PAID'`),
      query(`SELECT sales_channel, COUNT(*)::int AS orders_count, COALESCE(SUM(total_amount), 0)::numeric AS revenue
             FROM orders WHERE payment_status = 'PAID' GROUP BY sales_channel`),
      query(`SELECT a.name AS attraction_name, COUNT(sl.id)::int AS scan_count
             FROM attractions a
             LEFT JOIN scan_logs sl ON sl.attraction_id = a.id AND sl.scan_result = 'SUCCESS'
             GROUP BY a.id, a.name ORDER BY scan_count DESC`),
      query(`SELECT TO_CHAR(visit_date, 'YYYY-MM-DD') AS label,
                    COALESCE(SUM(quantity), 0)::int AS visitors,
                    COALESCE(SUM(total_amount), 0)::numeric AS revenue
             FROM orders WHERE payment_status = 'PAID'
             GROUP BY visit_date ORDER BY visit_date ASC LIMIT 30`),
      query(`SELECT TO_CHAR(DATE_TRUNC('week', visit_date), 'IYYY-"W"IW') AS label,
                    COALESCE(SUM(quantity), 0)::int AS visitors,
                    COALESCE(SUM(total_amount), 0)::numeric AS revenue
             FROM orders WHERE payment_status = 'PAID'
             GROUP BY DATE_TRUNC('week', visit_date) ORDER BY DATE_TRUNC('week', visit_date) ASC LIMIT 24`),
      query(`SELECT TO_CHAR(DATE_TRUNC('month', visit_date), 'YYYY-MM') AS label,
                    COALESCE(SUM(quantity), 0)::int AS visitors,
                    COALESCE(SUM(total_amount), 0)::numeric AS revenue
             FROM orders WHERE payment_status = 'PAID'
             GROUP BY DATE_TRUNC('month', visit_date) ORDER BY DATE_TRUNC('month', visit_date) ASC LIMIT 24`),
      query(`SELECT TO_CHAR(DATE_TRUNC('year', visit_date), 'YYYY') AS label,
                    COALESCE(SUM(quantity), 0)::int AS visitors,
                    COALESCE(SUM(total_amount), 0)::numeric AS revenue
             FROM orders WHERE payment_status = 'PAID'
             GROUP BY DATE_TRUNC('year', visit_date) ORDER BY DATE_TRUNC('year', visit_date) ASC LIMIT 10`)
    ]);
    return res.json({
      finance: finance.rows[0],
      channels: channels.rows,
      attraction_traffic: traffic.rows,
      visitor_trends: {
        daily: daily.rows,
        weekly: weekly.rows,
        monthly: monthly.rows,
        yearly: yearly.rows
      }
    });
  } catch (err) {
    return res.status(500).json({ error: err.message });
  }
});


// GET /api/tickets/pdf/:token — Generate & kirim PDF E-Tiket langsung (kompatibel Netlify Functions)
router.get('/tickets/pdf/:token', async (req, res) => {
  try {
    const publicToken = req.params.token;
    if (!verifyTokenSignature(publicToken)) {
      return res.status(403).json({ error: 'Token E-Tiket tidak sah.' });
    }
    const tokenHash = hashToken(publicToken);
    const tRes = await query(
      `SELECT dt.*, o.customer_name FROM digital_tickets dt
       JOIN orders o ON o.id = dt.order_id WHERE dt.token_hash = $1`,
      [tokenHash]
    );
    if (tRes.rowCount === 0) return res.status(404).json({ error: 'E-Tiket tidak ditemukan.' });
    const ticket = tRes.rows[0];

    const quotasRes = await query(
      `SELECT taq.total_pax, a.name AS attraction_name, l.name AS location_name
       FROM ticket_attraction_quotas taq
       JOIN attractions a ON a.id = taq.attraction_id
       JOIN locations l ON l.id = a.location_id
       WHERE taq.ticket_id = $1`,
      [ticket.id]
    );

    const frontendUrl = process.env.FRONTEND_URL || 'http://localhost:3000';
    const pdfBuffer = await generateEticketPdfBuffer({
      ticketCode: ticket.ticket_code,
      customerName: ticket.customer_name,
      visitDate: ticket.active_visit_date instanceof Date
        ? ticket.active_visit_date.toISOString().slice(0, 10)
        : String(ticket.active_visit_date).slice(0, 10),
      qrPayload: publicToken,
      attractions: quotasRes.rows,
      tokenizedUrl: `${frontendUrl}/ticket.html?token=${encodeURIComponent(publicToken)}`
    });

    res.setHeader('Content-Type', 'application/pdf');
    res.setHeader('Content-Disposition', `inline; filename="${ticket.ticket_code}.pdf"`);
    return res.send(pdfBuffer);
  } catch (err) {
    return res.status(500).json({ error: err.message });
  }
});

export default router;
