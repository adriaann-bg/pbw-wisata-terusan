import { Router } from 'express';
import QRCode from 'qrcode';
import { pool, query, getTodayWib, formatDateOnly, isValidDateString, addDays } from '../../config/db.js';
import { hashToken, verifyTokenSignature } from '../../utils/token.js';
import { authenticateJwt, requireRoles } from '../../middleware/auth.js';
import { createRateLimiter } from '../../middleware/rateLimit.js';
import { addSseClient, broadcastSse } from '../../config/sse.js';
import { sendBrevoEmail } from '../../utils/brevo.js';
import { generateEticketPdfBuffer } from '../../utils/pdf.js';
import { escapeHtml, isValidUuid, sendServerError } from '../../utils/security.js';

const router = Router();

const rescheduleLimiter = createRateLimiter({ scope: 'ticket-reschedule', windowMs: 15 * 60 * 1000, max: 10 });
const unitUpdateLimiter = createRateLimiter({ scope: 'ticket-unit-update', windowMs: 5 * 60 * 1000, max: 40 });
const pdfLimiter = createRateLimiter({ scope: 'ticket-pdf', windowMs: 5 * 60 * 1000, max: 20 });
const scanLimiter = createRateLimiter({
  scope: 'scanner-validate',
  windowMs: 60 * 1000,
  max: 60,
  keyFn: (req) => req.user?.id || req.ip
});

function sanitizeHolderName(raw) {
  return String(raw || '')
    .replace(/[\u0000-\u001F\u007F]+/g, '')
    .replace(/\s+/g, ' ')
    .trim();
}

function buildOverrideWaUrl(ticket, waNumber, requestedNewDate = null) {
  const activeDate = formatDateOnly(ticket.active_visit_date);
  const datePart = requestedNewDate ? `, Pengajuan Tanggal Baru: ${requestedNewDate}` : '';
  const text = encodeURIComponent(
    `[KONFIRMASI RE-SCHEDULE / OVERRIDE]\nHalo Admin CS, saya ${ticket.customer_name} (Kode Tiket: ${ticket.ticket_code}, Tanggal Aktif: ${activeDate}${datePart}, Status: ${ticket.ticket_status}) ingin konfirmasi pengajuan perubahan jadwal.`
  );
  return `https://wa.me/${waNumber}?text=${text}`;
}

function evaluateRescheduleEligibility({
  ticket,
  approvedCount,
  hasScannedAny,
  hasPendingRequest,
  todayWib,
  waNumber
}) {
  const activeDate = formatDateOnly(ticket.active_visit_date);
  const minNewDate = addDays(todayWib, 1);
  const maxAutoReschedules = 1;
  const whatsappOverrideUrl = buildOverrideWaUrl(ticket, waNumber);

  // Jika sudah ada minimal 1 sesi wahana yang discan -> blokir pengajuan mandiri, wajib konfirmasi manual CS
  if (hasScannedAny || ['PARTIALLY_USED', 'COMPLETED'].includes(ticket.ticket_status)) {
    return {
      eligible: false,
      can_request_approval: false,
      mode: 'BLOCKED_SCANNED',
      reason:
        'Pengajuan re-schedule tidak dapat dilakukan karena sudah ada sesi wahana yang digunakan (di-scan). Silakan hubungi CS via WhatsApp untuk pengecekan manual.',
      reschedule_count: approvedCount,
      max_reschedules: maxAutoReschedules,
      has_scanned_any: true,
      has_pending_request: hasPendingRequest,
      today_wib: todayWib,
      min_new_date: minNewDate,
      deadline_date: addDays(activeDate, -1),
      whatsapp_override_url: whatsappOverrideUrl
    };
  }

  if (ticket.ticket_status !== 'ACTIVE') {
    return {
      eligible: false,
      can_request_approval: false,
      mode: 'BLOCKED_STATUS',
      reason: `Re-schedule tidak tersedia karena status tiket sudah ${ticket.ticket_status}. Hubungi CS jika ada kendala.`,
      reschedule_count: approvedCount,
      max_reschedules: maxAutoReschedules,
      has_scanned_any: false,
      has_pending_request: hasPendingRequest,
      today_wib: todayWib,
      min_new_date: minNewDate,
      deadline_date: addDays(activeDate, -1),
      whatsapp_override_url: whatsappOverrideUrl
    };
  }

  if (hasPendingRequest) {
    return {
      eligible: false,
      can_request_approval: false,
      mode: 'PENDING_CS_APPROVAL',
      reason:
        'Pengajuan re-schedule Anda sedang menunggu persetujuan (ACC) manual dari CS. Silakan konfirmasi melalui WhatsApp CS di bawah.',
      reschedule_count: approvedCount,
      max_reschedules: maxAutoReschedules,
      has_scanned_any: false,
      has_pending_request: true,
      today_wib: todayWib,
      min_new_date: minNewDate,
      deadline_date: addDays(activeDate, -1),
      whatsapp_override_url: whatsappOverrideUrl
    };
  }

  // Re-schedule ke-2+ atau Hari H -> tetap boleh pilih tanggal baru, tapi masuk antrean ACC manual CS
  if (approvedCount >= maxAutoReschedules) {
    return {
      eligible: true,
      can_request_approval: true,
      mode: 'MANUAL_APPROVAL',
      reason:
        'Batas re-schedule otomatis (1×) sudah digunakan. Anda tetap dapat mengajukan tanggal baru, namun wajib menunggu persetujuan (ACC) manual CS.',
      reschedule_count: approvedCount,
      max_reschedules: maxAutoReschedules,
      has_scanned_any: false,
      has_pending_request: false,
      today_wib: todayWib,
      min_new_date: minNewDate,
      deadline_date: addDays(activeDate, -1),
      whatsapp_override_url: whatsappOverrideUrl
    };
  }

  if (todayWib >= activeDate) {
    return {
      eligible: true,
      can_request_approval: true,
      mode: 'MANUAL_APPROVAL',
      reason:
        'Batas re-schedule otomatis adalah H-1. Untuk jadwal hari ini atau yang terlewat, pengajuan tanggal baru akan masuk persetujuan (ACC) manual CS.',
      reschedule_count: approvedCount,
      max_reschedules: maxAutoReschedules,
      has_scanned_any: false,
      has_pending_request: false,
      today_wib: todayWib,
      min_new_date: minNewDate,
      deadline_date: addDays(activeDate, -1),
      whatsapp_override_url: whatsappOverrideUrl
    };
  }

  // Re-schedule ke-1 & H-1 -> Auto-approve
  return {
    eligible: true,
    can_request_approval: false,
    mode: 'AUTO_APPROVE',
    reason: null,
    reschedule_count: approvedCount,
    max_reschedules: maxAutoReschedules,
    has_scanned_any: false,
    has_pending_request: false,
    today_wib: todayWib,
    min_new_date: minNewDate,
    deadline_date: addDays(activeDate, -1),
    whatsapp_override_url: whatsappOverrideUrl
  };
}

// GET /api/tickets/view/:token — Minimasi PII + kirim QR Master & QR/Barcode Sub per peserta
router.get('/tickets/view/:token', async (req, res) => {
  try {
    const publicToken = req.params.token;
    if (!verifyTokenSignature(publicToken)) {
      return res.status(403).json({ error: 'Token E-Tiket tidak sah atau telah dimodifikasi.' });
    }
    const tokenHash = hashToken(publicToken);

    const tRes = await query(
      `SELECT dt.id, dt.ticket_code, dt.active_visit_date, dt.ticket_status, dt.pdf_storage_url,
              o.order_code, o.customer_name, o.order_type, o.quantity
       FROM digital_tickets dt
       JOIN orders o ON o.id = dt.order_id
       WHERE dt.token_hash = $1`,
      [tokenHash]
    );
    if (tRes.rowCount === 0) return res.status(404).json({ error: 'E-Tiket tidak ditemukan.' });
    const row = tRes.rows[0];
    const ticket = {
      ticket_code: row.ticket_code,
      order_code: row.order_code,
      order_type: row.order_type,
      quantity: row.quantity,
      customer_name: row.customer_name,
      active_visit_date: formatDateOnly(row.active_visit_date),
      ticket_status: row.ticket_status,
      pdf_storage_url: row.pdf_storage_url
    };

    const [quotasRes, rsRes, unitsRes, unitUsagesRes] = await Promise.all([
      query(
        `SELECT taq.total_pax, taq.used_pax, taq.usage_status,
                a.name AS attraction_name, l.name AS location_name
         FROM ticket_attraction_quotas taq
         JOIN attractions a ON a.id = taq.attraction_id
         JOIN locations l ON l.id = a.location_id
         WHERE taq.ticket_id = $1 ORDER BY l.name, a.name`,
        [row.id]
      ),
      query(
        `SELECT id,
                TO_CHAR(old_visit_date, 'YYYY-MM-DD') AS old_visit_date,
                TO_CHAR(new_visit_date, 'YYYY-MM-DD') AS new_visit_date,
                reason, status, requested_at, processed_at
         FROM reschedule_requests
         WHERE ticket_id = $1
         ORDER BY requested_at DESC`,
        [row.id]
      ),
      query(
        `SELECT id, unit_number, unit_code, holder_name
         FROM ticket_units
         WHERE ticket_id = $1
         ORDER BY unit_number ASC`,
        [row.id]
      ),
      query(
        `SELECT uau.unit_id, uau.usage_status, uau.scanned_at, uau.is_addon,
                a.name AS attraction_name, l.name AS location_name
         FROM unit_attraction_usages uau
         JOIN ticket_units tu ON tu.id = uau.unit_id
         JOIN attractions a ON a.id = uau.attraction_id
         JOIN locations l ON l.id = a.location_id
         WHERE tu.ticket_id = $1
         ORDER BY l.name, a.name, uau.scanned_at ASC NULLS LAST, uau.id ASC`,
        [row.id]
      )
    ]);

    const hasScannedAny = unitUsagesRes.rows.some((u) => u.usage_status === 'SUDAH_DIGUNAKAN');
    const approvedRows = rsRes.rows.filter((r) => r.status === 'APPROVED');
    const pendingRow = rsRes.rows.find((r) => r.status === 'PENDING_WA_CONFIRM') || null;

    const usagesByUnit = new Map();
    for (const u of unitUsagesRes.rows) {
      if (!usagesByUnit.has(u.unit_id)) usagesByUnit.set(u.unit_id, []);
      usagesByUnit.get(u.unit_id).push({
        attraction_name: u.attraction_name,
        location_name: u.location_name,
        usage_status: u.usage_status,
        scanned_at: u.scanned_at,
        is_addon: Boolean(u.is_addon)
      });
    }

    const units = await Promise.all(
      unitsRes.rows.map(async (u) => ({
        id: u.id,
        unit_number: u.unit_number,
        unit_code: u.unit_code,
        holder_name: u.holder_name,
        qr_image_url: await QRCode.toDataURL(u.unit_code, {
          width: 240,
          margin: 2,
          errorCorrectionLevel: 'M'
        }),
        attractions: usagesByUnit.get(u.id) || []
      }))
    );

    const waNumber = process.env.WHATSAPP_ADMIN_NUMBER || '6281357012572';
    const attractionList = quotasRes.rows.map((q) => q.attraction_name).join(', ');
    const csText = encodeURIComponent(
      `Halo Customer Care, saya ${ticket.customer_name} (Kode Tiket: ${ticket.ticket_code}, Tanggal: ${ticket.active_visit_date}, Wahana: ${attractionList}) membutuhkan bantuan.`
    );

    const todayWib = getTodayWib();
    const rescheduleHistory = rsRes.rows.map((r) => ({
      ...r,
      old_schedule_status: r.status === 'APPROVED' ? 'NONAKTIF_DIGANTI' : r.status
    }));

    const rescheduleInfo = {
      ...evaluateRescheduleEligibility({
        ticket,
        approvedCount: approvedRows.length,
        hasScannedAny,
        hasPendingRequest: Boolean(pendingRow),
        todayWib,
        waNumber
      }),
      last_reschedule: approvedRows[0] || null,
      pending_reschedule: pendingRow
        ? {
            ...pendingRow,
            whatsapp_confirm_url: buildOverrideWaUrl(ticket, waNumber, pendingRow.new_visit_date)
          }
        : null,
      history: rescheduleHistory
    };

    const qrImageDataUrl = await QRCode.toDataURL(publicToken, {
      width: 260,
      margin: 2,
      errorCorrectionLevel: 'M'
    });

    return res.json({
      ticket,
      qr_image_url: qrImageDataUrl,
      units,
      quotas: quotasRes.rows,
      reschedule_info: rescheduleInfo,
      whatsapp_cs_url: `https://wa.me/${waNumber}?text=${csText}`
    });
  } catch (err) {
    return sendServerError(res, err, 'TICKET_VIEW');
  }
});

// PATCH /api/tickets/:token/units/:unitId — Edit nama peserta/pemegang gelang (berbasis capability token)
router.patch('/tickets/:token/units/:unitId', unitUpdateLimiter, async (req, res) => {
  try {
    const publicToken = req.params.token;
    const unitId = req.params.unitId;
    if (!verifyTokenSignature(publicToken)) {
      return res.status(403).json({ error: 'Token E-Tiket tidak sah.' });
    }
    if (!isValidUuid(unitId)) {
      return res.status(400).json({ error: 'ID unit peserta tidak valid.' });
    }
    const cleanHolderName = sanitizeHolderName(req.body?.holder_name);
    if (cleanHolderName.length < 2 || cleanHolderName.length > 100) {
      return res.status(400).json({ error: 'Nama peserta harus 2–100 karakter.' });
    }

    const tokenHash = hashToken(publicToken);
    const tRes = await query('SELECT id, ticket_status FROM digital_tickets WHERE token_hash = $1', [tokenHash]);
    if (tRes.rowCount === 0) {
      return res.status(404).json({ error: 'E-Tiket tidak ditemukan.' });
    }
    if (tRes.rows[0].ticket_status === 'EXPIRED') {
      return res.status(400).json({ error: 'Nama peserta tidak dapat diubah karena tiket sudah kedaluwarsa.' });
    }

    const updateRes = await query(
      `UPDATE ticket_units
       SET holder_name = $1
       WHERE id = $2 AND ticket_id = $3
       RETURNING id, unit_number, unit_code, holder_name`,
      [cleanHolderName, unitId, tRes.rows[0].id]
    );
    if (updateRes.rowCount === 0) {
      return res.status(404).json({ error: 'Unit peserta tidak ditemukan pada tiket ini.' });
    }

    broadcastSse(`ticket:${tokenHash}`, 'units_updated', {
      unit_id: updateRes.rows[0].id,
      holder_name: updateRes.rows[0].holder_name
    });

    return res.json({
      message: 'Nama peserta berhasil diperbarui.',
      unit: updateRes.rows[0]
    });
  } catch (err) {
    return sendServerError(res, err, 'TICKET_UNIT_UPDATE');
  }
});

// GET /api/tickets/stream/:token
router.get('/tickets/stream/:token', (req, res) => {
  if (!verifyTokenSignature(req.params.token)) return res.status(403).end();
  res.setHeader('Content-Type', 'text/event-stream');
  res.setHeader('Cache-Control', 'no-cache, no-transform');
  res.setHeader('Connection', 'keep-alive');
  res.setHeader('X-Accel-Buffering', 'no');
  res.flushHeaders();
  addSseClient(`ticket:${hashToken(req.params.token)}`, res);
});

// POST /api/tickets/:token/reschedule — 2 tahap (Auto-Approve H-1 pertama / Pending ACC CS ke-2+ & Hari H)
router.post('/tickets/:token/reschedule', rescheduleLimiter, async (req, res) => {
  const client = await pool.connect();
  let inTx = false;
  try {
    const publicToken = req.params.token;
    if (!verifyTokenSignature(publicToken)) {
      return res.status(403).json({ error: 'Token tidak valid.' });
    }
    const { new_visit_date, reason } = req.body || {};
    const normalizedNewDate = formatDateOnly(new_visit_date);
    if (!isValidDateString(normalizedNewDate)) {
      return res.status(400).json({ error: 'Format tanggal kunjungan baru tidak valid (gunakan YYYY-MM-DD).' });
    }
    const cleanReason = reason ? String(reason).trim().slice(0, 300) : 'Re-schedule mandiri pengunjung';

    const tokenHash = hashToken(publicToken);
    const waNumber = process.env.WHATSAPP_ADMIN_NUMBER || '6281357012572';

    await client.query('BEGIN');
    inTx = true;

    const tRes = await client.query(
      `SELECT dt.*, o.customer_name, o.payment_status
       FROM digital_tickets dt
       JOIN orders o ON o.id = dt.order_id
       WHERE dt.token_hash = $1
       FOR UPDATE OF dt`,
      [tokenHash]
    );
    if (tRes.rowCount === 0) {
      await client.query('ROLLBACK');
      inTx = false;
      return res.status(404).json({ error: 'Tiket tidak ditemukan.' });
    }

    const ticket = tRes.rows[0];
    if (ticket.payment_status !== 'PAID') {
      await client.query('ROLLBACK');
      inTx = false;
      return res.status(400).json({ error: 'Re-schedule hanya tersedia untuk tiket dengan pembayaran lunas.' });
    }

    const oldVisitDate = formatDateOnly(ticket.active_visit_date);
    const todayWib = getTodayWib();
    const minNewDate = addDays(todayWib, 1);

    const [rsCountRes, pendingRes, scannedRes] = await Promise.all([
      client.query(
        `SELECT COUNT(*)::int AS cnt FROM reschedule_requests
         WHERE ticket_id = $1 AND status = 'APPROVED'`,
        [ticket.id]
      ),
      client.query(
        `SELECT id FROM reschedule_requests
         WHERE ticket_id = $1 AND status = 'PENDING_WA_CONFIRM'
         LIMIT 1`,
        [ticket.id]
      ),
      client.query(
        `SELECT 1 FROM unit_attraction_usages uau
         JOIN ticket_units tu ON tu.id = uau.unit_id
         WHERE tu.ticket_id = $1 AND uau.usage_status = 'SUDAH_DIGUNAKAN'
         LIMIT 1`,
        [ticket.id]
      )
    ]);

    const approvedCount = rsCountRes.rows[0].cnt;
    const hasPendingRequest = pendingRes.rowCount > 0;
    const hasScannedAny = scannedRes.rowCount > 0;

    const eligibility = evaluateRescheduleEligibility({
      ticket,
      approvedCount,
      hasScannedAny,
      hasPendingRequest,
      todayWib,
      waNumber
    });

    if (!eligibility.eligible) {
      await client.query('ROLLBACK');
      inTx = false;
      return res.status(400).json({
        error: eligibility.reason,
        mode: eligibility.mode,
        whatsapp_override_url: eligibility.whatsapp_override_url
      });
    }

    if (normalizedNewDate < minNewDate) {
      await client.query('ROLLBACK');
      inTx = false;
      return res.status(400).json({
        error: `Tanggal pengganti minimal H+1 dari hari ini (${minNewDate}). Hari ini dan tanggal sebelumnya tidak dapat dipilih.`,
        whatsapp_override_url: eligibility.whatsapp_override_url
      });
    }

    if (normalizedNewDate === oldVisitDate) {
      await client.query('ROLLBACK');
      inTx = false;
      return res.status(400).json({
        error: 'Tanggal kunjungan baru tidak boleh sama dengan tanggal kunjungan saat ini.'
      });
    }

    const whatsappConfirmUrl = buildOverrideWaUrl(ticket, waNumber, normalizedNewDate);

    // Tahap 2: Manual Approval CS (Re-schedule ke-2+ atau Hari H)
    if (eligibility.mode === 'MANUAL_APPROVAL') {
      const insertPending = await client.query(
        `INSERT INTO reschedule_requests (ticket_id, old_visit_date, new_visit_date, reason, status)
         VALUES ($1, $2, $3, $4, 'PENDING_WA_CONFIRM')
         RETURNING id`,
        [ticket.id, oldVisitDate, normalizedNewDate, `[PENDING ACC CS] ${cleanReason}`]
      );

      await client.query('COMMIT');
      inTx = false;

      return res.json({
        message: `Pengajuan re-schedule (${oldVisitDate} → ${normalizedNewDate}) berhasil dikirim dan menunggu persetujuan (ACC) manual dari CS. Silakan konfirmasi via tombol WhatsApp CS di bawah.`,
        auto_approved: false,
        pending_approval: true,
        request_id: insertPending.rows[0].id,
        old_visit_date: oldVisitDate,
        new_visit_date: normalizedNewDate,
        ticket_status: ticket.ticket_status,
        whatsapp_confirm_url: whatsappConfirmUrl
      });
    }

    // Tahap 1: Auto-Approve (Re-schedule ke-1 & maks H-1)
    await client.query(
      `INSERT INTO reschedule_requests (ticket_id, old_visit_date, new_visit_date, reason, status, processed_note, processed_at)
       VALUES ($1, $2, $3, $4, 'APPROVED', 'Auto-approved (Re-schedule pertama H-1)', NOW())`,
      [ticket.id, oldVisitDate, normalizedNewDate, cleanReason]
    );

    await client.query(
      'UPDATE digital_tickets SET active_visit_date = $1 WHERE id = $2',
      [normalizedNewDate, ticket.id]
    );

    await client.query('COMMIT');
    inTx = false;

    broadcastSse(`ticket:${tokenHash}`, 'reschedule_updated', {
      old_visit_date: oldVisitDate,
      active_visit_date: normalizedNewDate
    });

    return res.json({
      message: `Re-schedule berhasil dan otomatis disetujui! Jadwal lama (${oldVisitDate}) dinonaktifkan dan diperbarui menjadi ${normalizedNewDate}.`,
      auto_approved: true,
      pending_approval: false,
      old_visit_date: oldVisitDate,
      new_visit_date: normalizedNewDate,
      ticket_status: ticket.ticket_status
    });
  } catch (err) {
    if (inTx) await client.query('ROLLBACK');
    return sendServerError(res, err, 'TICKET_RESCHEDULE');
  } finally {
    client.release();
  }
});

// POST /api/scanner/validate — Hanya menerima QR/Barcode Sub (unit_code), mendukung multi-sesi wahana
router.post('/scanner/validate', authenticateJwt, requireRoles('SCANNER', 'SUPER_ADMIN'), scanLimiter, async (req, res) => {
  const client = await pool.connect();
  let inTx = false;
  try {
    const rawCode = String(req.body?.qr_token || '').trim();
    const attraction_id = req.body?.attraction_id;

    if (!rawCode) {
      return res.status(400).json({ valid: false, reason: 'Kode QR/Barcode kosong.' });
    }
    if (!isValidUuid(attraction_id)) {
      return res.status(400).json({ valid: false, reason: 'Wahana tidak valid.' });
    }

    const looksLikeMasterToken =
      /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\.[0-9a-f]+$/i.test(rawCode);

    if (looksLikeMasterToken || (rawCode.includes('.') && verifyTokenSignature(rawCode))) {
      return res.status(400).json({
        valid: false,
        reason: 'QR yang dipindai adalah QR Master (hanya untuk loket). Silakan geser ke bawah di E-Tiket dan pindai QR/Barcode Peserta.'
      });
    }

    if (rawCode.startsWith('http') || rawCode.includes('token=')) {
      return res.status(400).json({
        valid: false,
        reason: 'Yang dipindai adalah tautan halaman web, bukan QR/Barcode Peserta.'
      });
    }

    const unitCodeNormalized = rawCode.toUpperCase();
    if (!/^[A-Z0-9-]{6,60}$/.test(unitCodeNormalized)) {
      return res.status(400).json({ valid: false, reason: 'Format QR/Barcode peserta tidak valid.' });
    }

    await client.query('BEGIN');
    inTx = true;

    const uRes = await client.query(
      `SELECT tu.id AS unit_id, tu.unit_code, tu.holder_name,
              dt.id AS ticket_id, dt.ticket_code, dt.token_hash, dt.active_visit_date,
              dt.ticket_status, dt.thank_you_email_sent_at,
              o.customer_name, o.customer_email, o.payment_status
       FROM ticket_units tu
       JOIN digital_tickets dt ON dt.id = tu.ticket_id
       JOIN orders o ON o.id = dt.order_id
       WHERE UPPER(tu.unit_code) = $1
       FOR UPDATE OF tu, dt`,
      [unitCodeNormalized]
    );
    if (uRes.rowCount === 0) {
      await client.query('ROLLBACK');
      inTx = false;
      return res.status(400).json({ valid: false, reason: 'Tiket peserta (gelang) tidak ditemukan.' });
    }
    const unit = uRes.rows[0];

    const attrRes = await client.query('SELECT id, location_id, name FROM attractions WHERE id = $1', [attraction_id]);
    if (attrRes.rowCount === 0) {
      await client.query('ROLLBACK');
      inTx = false;
      return res.status(404).json({ valid: false, reason: 'Wahana tidak valid.' });
    }
    const attraction = attrRes.rows[0];

    if (unit.payment_status !== 'PAID') {
      await client.query(
        `INSERT INTO scan_logs (ticket_id, unit_id, attraction_id, location_id, scanner_user_id, scan_result, notes)
         VALUES ($1, $2, $3, $4, $5, 'REJECTED_INVALID', $6)`,
        [unit.ticket_id, unit.unit_id, attraction.id, attraction.location_id, req.user.id, `Pembayaran: ${unit.payment_status}`]
      );
      await client.query('COMMIT');
      inTx = false;
      return res.status(400).json({ valid: false, reason: `Pembayaran tiket belum lunas (status: ${unit.payment_status}).` });
    }

    if (unit.ticket_status === 'COMPLETED') {
      await client.query(
        `INSERT INTO scan_logs (ticket_id, unit_id, attraction_id, location_id, scanner_user_id, scan_result, notes)
         VALUES ($1, $2, $3, $4, $5, 'REJECTED_USED', 'Seluruh wahana pada tiket sudah digunakan')`,
        [unit.ticket_id, unit.unit_id, attraction.id, attraction.location_id, req.user.id]
      );
      await client.query('COMMIT');
      inTx = false;
      return res.status(400).json({ valid: false, reason: 'Seluruh akses wahana pada tiket ini sudah habis digunakan.' });
    }

    if (!['ACTIVE', 'PARTIALLY_USED'].includes(unit.ticket_status)) {
      await client.query(
        `INSERT INTO scan_logs (ticket_id, unit_id, attraction_id, location_id, scanner_user_id, scan_result, notes)
         VALUES ($1, $2, $3, $4, $5, 'REJECTED_INVALID', $6)`,
        [unit.ticket_id, unit.unit_id, attraction.id, attraction.location_id, req.user.id, `Status tiket: ${unit.ticket_status}`]
      );
      await client.query('COMMIT');
      inTx = false;
      return res.status(400).json({ valid: false, reason: `Tiket tidak aktif (status: ${unit.ticket_status}).` });
    }

    const today = getTodayWib();
    const activeDate = formatDateOnly(unit.active_visit_date);
    if (activeDate !== today) {
      await client.query(
        `INSERT INTO scan_logs (ticket_id, unit_id, attraction_id, location_id, scanner_user_id, scan_result, notes)
         VALUES ($1, $2, $3, $4, $5, 'REJECTED_WRONG_DATE', $6)`,
        [unit.ticket_id, unit.unit_id, attraction.id, attraction.location_id, req.user.id, `Berlaku: ${activeDate}`]
      );
      await client.query('COMMIT');
      inTx = false;
      return res.status(400).json({ valid: false, reason: `Tanggal kunjungan tidak sesuai (berlaku ${activeDate}).` });
    }

    // Prioritaskan baris BELUM_DIGUNAKAN agar pembelian ulang (ke-2, ke-3, dst.) tidak tertimpa baris lama
    const usageRes = await client.query(
      `SELECT * FROM unit_attraction_usages
       WHERE unit_id = $1 AND attraction_id = $2
       ORDER BY CASE WHEN usage_status = 'BELUM_DIGUNAKAN' THEN 0 ELSE 1 END,
                scanned_at ASC NULLS FIRST,
                id ASC
       FOR UPDATE`,
      [unit.unit_id, attraction.id]
    );
    if (usageRes.rowCount === 0) {
      await client.query(
        `INSERT INTO scan_logs (ticket_id, unit_id, attraction_id, location_id, scanner_user_id, scan_result, notes)
         VALUES ($1, $2, $3, $4, $5, 'REJECTED_INVALID', 'Wahana tidak termasuk dalam paket tiket')`,
        [unit.ticket_id, unit.unit_id, attraction.id, attraction.location_id, req.user.id]
      );
      await client.query('COMMIT');
      inTx = false;
      return res.status(400).json({ valid: false, reason: 'Wahana ini tidak termasuk dalam paket tiket.' });
    }

    const usage = usageRes.rows.find((r) => r.usage_status === 'BELUM_DIGUNAKAN');
    if (!usage) {
      await client.query(
        `INSERT INTO scan_logs (ticket_id, unit_id, attraction_id, location_id, scanner_user_id, scan_result, notes)
         VALUES ($1, $2, $3, $4, $5, 'REJECTED_USED', 'Akses wahana peserta sudah terpakai')`,
        [unit.ticket_id, unit.unit_id, attraction.id, attraction.location_id, req.user.id]
      );
      await client.query('COMMIT');
      inTx = false;
      return res.status(400).json({
        valid: false,
        reason: `${unit.holder_name} (${unit.unit_code}) SUDAH masuk wahana ini.`
      });
    }

    await client.query(
      `UPDATE unit_attraction_usages
       SET usage_status = 'SUDAH_DIGUNAKAN', scanned_at = NOW()
       WHERE id = $1`,
      [usage.id]
    );

    await client.query(
      `UPDATE ticket_attraction_quotas
       SET used_pax = LEAST(total_pax, used_pax + 1),
           usage_status = CASE
             WHEN LEAST(total_pax, used_pax + 1) >= total_pax THEN 'SUDAH_DIGUNAKAN'::usage_status_enum
             ELSE 'BELUM_DIGUNAKAN'::usage_status_enum
           END,
           last_scanned_at = NOW()
       WHERE ticket_id = $1 AND attraction_id = $2`,
      [unit.ticket_id, attraction.id]
    );

    await client.query(
      `INSERT INTO scan_logs (ticket_id, unit_id, attraction_id, location_id, scanner_user_id, scan_result, notes)
       VALUES ($1, $2, $3, $4, $5, 'SUCCESS', $6)`,
      [unit.ticket_id, unit.unit_id, attraction.id, attraction.location_id, req.user.id, `Peserta: ${unit.holder_name}`]
    );

    const remRes = await client.query(
      `SELECT COUNT(*)::int AS remaining
       FROM unit_attraction_usages uau
       JOIN ticket_units tu ON tu.id = uau.unit_id
       WHERE tu.ticket_id = $1 AND uau.usage_status = 'BELUM_DIGUNAKAN'`,
      [unit.ticket_id]
    );
    const remaining = remRes.rows[0].remaining;
    const nextTicketStatus = remaining === 0 ? 'COMPLETED' : 'PARTIALLY_USED';
    await client.query('UPDATE digital_tickets SET ticket_status = $1 WHERE id = $2', [nextTicketStatus, unit.ticket_id]);

    const shouldSendThanks = remaining === 0 && !unit.thank_you_email_sent_at;
    if (shouldSendThanks) {
      await client.query('UPDATE digital_tickets SET thank_you_email_sent_at = NOW() WHERE id = $1', [unit.ticket_id]);
    }

    await client.query('COMMIT');
    inTx = false;

    broadcastSse(`ticket:${unit.token_hash}`, 'quota_updated', {
      unit_id: unit.unit_id,
      unit_code: unit.unit_code,
      attraction_id: attraction.id,
      attraction_name: attraction.name,
      usage_status: 'SUDAH_DIGUNAKAN',
      ticket_status: nextTicketStatus
    });

    if (shouldSendThanks) {
      const scheduledAt = new Date(Date.now() + 60 * 60 * 1000).toISOString();
      sendBrevoEmail({
        toEmail: unit.customer_email,
        toName: unit.customer_name,
        subject: 'Terima Kasih Telah Berkunjung! - Wisata Terusan',
        htmlContent: `<p>Halo <b>${escapeHtml(unit.customer_name)}</b>, terima kasih telah menyelesaikan seluruh rangkaian wahana hari ini. Sampai jumpa di kunjungan berikutnya!</p>`,
        scheduledAt
      }).catch((emailErr) => {
        console.error('[BREVO WARN]', emailErr.message);
      });
    }

    return res.json({
      valid: true,
      customer_name: unit.customer_name,
      holder_name: unit.holder_name,
      unit_code: unit.unit_code,
      ticket_code: unit.ticket_code,
      attraction_name: attraction.name,
      remaining_attractions: remaining
    });
  } catch (err) {
    if (inTx) await client.query('ROLLBACK');
    return sendServerError(res, err, 'SCANNER_VALIDATE');
  } finally {
    client.release();
  }
});

// GET /api/reports/summary — Ringkasan kunjungan/omzet (terfilter kanal untuk kasir loket)
router.get(
  '/reports/summary',
  authenticateJwt,
  requireRoles('SUPER_ADMIN', 'MANAJEMEN', 'KEUANGAN', 'MARKETING', 'LOKET_UTAMA', 'SUB_LOKET'),
  async (req, res) => {
    try {
      const params = [];
      const scanParams = [];
      const orderConds = ["payment_status = 'PAID'"];
      const scanConds = ["sl.scan_result = 'SUCCESS'", "o.payment_status = 'PAID'"];

      const isCashier = req.user.role === 'LOKET_UTAMA' || req.user.role === 'SUB_LOKET';
      let effectiveChannel = null;
      if (isCashier) {
        effectiveChannel = req.user.role;
      } else if (
        req.query.channel &&
        ['WEB', 'LOKET_UTAMA', 'SUB_LOKET'].includes(String(req.query.channel).toUpperCase())
      ) {
        effectiveChannel = String(req.query.channel).toUpperCase();
      }

      if (effectiveChannel) {
        params.push(effectiveChannel);
        orderConds.push(`sales_channel = $${params.length}`);
        scanParams.push(effectiveChannel);
        scanConds.push(`o.sales_channel = $${scanParams.length}`);
      }

      const dateFrom = req.query.date_from ? formatDateOnly(req.query.date_from) : null;
      const dateTo = req.query.date_to ? formatDateOnly(req.query.date_to) : null;

      if (dateFrom && isValidDateString(dateFrom)) {
        params.push(dateFrom);
        orderConds.push(`visit_date >= $${params.length}`);
        scanParams.push(dateFrom);
        scanConds.push(`(sl.scanned_at AT TIME ZONE 'Asia/Jakarta')::date >= $${scanParams.length}::date`);
      }
      if (dateTo && isValidDateString(dateTo)) {
        params.push(dateTo);
        orderConds.push(`visit_date <= $${params.length}`);
        scanParams.push(dateTo);
        scanConds.push(`(sl.scanned_at AT TIME ZONE 'Asia/Jakarta')::date <= $${scanParams.length}::date`);
      }

      const orderWhere = `WHERE ${orderConds.join(' AND ')}`;
      const scanWhere = `WHERE ${scanConds.join(' AND ')}`;

      const [finance, channels, traffic, daily, weekly, monthly, yearly] = await Promise.all([
        query(
          `SELECT
             COUNT(*)::int AS total_orders,
             COALESCE(SUM(quantity), 0)::int AS total_visitors,
             COALESCE(SUM(subtotal_amount), 0)::numeric AS gross_revenue,
             COALESCE(SUM(discount_amount), 0)::numeric AS total_discount,
             COALESCE(SUM(total_amount), 0)::numeric AS net_revenue
           FROM orders ${orderWhere}`,
          params
        ),
        query(
          `SELECT sales_channel, COUNT(*)::int AS orders_count, COALESCE(SUM(total_amount), 0)::numeric AS revenue
           FROM orders ${orderWhere} GROUP BY sales_channel`,
          params
        ),
        query(
          `SELECT a.name AS attraction_name, l.name AS location_name, COUNT(fs.attraction_id)::int AS scan_count
           FROM attractions a
           JOIN locations l ON l.id = a.location_id
           LEFT JOIN (
             SELECT sl.attraction_id
             FROM scan_logs sl
             JOIN digital_tickets dt ON dt.id = sl.ticket_id
             JOIN orders o ON o.id = dt.order_id
             ${scanWhere}
           ) fs ON fs.attraction_id = a.id
           GROUP BY a.id, a.name, l.name
           ORDER BY scan_count DESC, a.name ASC`,
          scanParams
        ),
        query(
          `SELECT label, visitors, revenue
           FROM (
             SELECT visit_date AS sort_key,
                    TO_CHAR(visit_date, 'YYYY-MM-DD') AS label,
                    COALESCE(SUM(quantity), 0)::int AS visitors,
                    COALESCE(SUM(total_amount), 0)::numeric AS revenue
             FROM orders ${orderWhere}
             GROUP BY visit_date
             ORDER BY visit_date DESC
             LIMIT 60
           ) t
           ORDER BY sort_key ASC`,
          params
        ),
        query(
          `SELECT label, visitors, revenue
           FROM (
             SELECT DATE_TRUNC('week', visit_date) AS sort_key,
                    TO_CHAR(DATE_TRUNC('week', visit_date), 'IYYY-"W"IW') AS label,
                    COALESCE(SUM(quantity), 0)::int AS visitors,
                    COALESCE(SUM(total_amount), 0)::numeric AS revenue
             FROM orders ${orderWhere}
             GROUP BY DATE_TRUNC('week', visit_date)
             ORDER BY DATE_TRUNC('week', visit_date) DESC
             LIMIT 24
           ) t
           ORDER BY sort_key ASC`,
          params
        ),
        query(
          `SELECT label, visitors, revenue
           FROM (
             SELECT DATE_TRUNC('month', visit_date) AS sort_key,
                    TO_CHAR(DATE_TRUNC('month', visit_date), 'YYYY-MM') AS label,
                    COALESCE(SUM(quantity), 0)::int AS visitors,
                    COALESCE(SUM(total_amount), 0)::numeric AS revenue
             FROM orders ${orderWhere}
             GROUP BY DATE_TRUNC('month', visit_date)
             ORDER BY DATE_TRUNC('month', visit_date) DESC
             LIMIT 24
           ) t
           ORDER BY sort_key ASC`,
          params
        ),
        query(
          `SELECT label, visitors, revenue
           FROM (
             SELECT DATE_TRUNC('year', visit_date) AS sort_key,
                    TO_CHAR(DATE_TRUNC('year', visit_date), 'YYYY') AS label,
                    COALESCE(SUM(quantity), 0)::int AS visitors,
                    COALESCE(SUM(total_amount), 0)::numeric AS revenue
             FROM orders ${orderWhere}
             GROUP BY DATE_TRUNC('year', visit_date)
             ORDER BY DATE_TRUNC('year', visit_date) DESC
             LIMIT 10
           ) t
           ORDER BY sort_key ASC`,
          params
        )
      ]);
      return res.json({
        scoped_channel: effectiveChannel || 'ALL',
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
      return sendServerError(res, err, 'REPORT_SUMMARY');
    }
  }
);

// GET /api/tickets/pdf/:token — PDF Bukti Pembayaran & Pendaftaran (Portrait 3.5 × 8.5 in)
router.get('/tickets/pdf/:token', pdfLimiter, async (req, res) => {
  try {
    const publicToken = req.params.token;
    if (!verifyTokenSignature(publicToken)) {
      return res.status(403).json({ error: 'Token E-Tiket tidak sah.' });
    }
    const tokenHash = hashToken(publicToken);
    const tRes = await query(
      `SELECT dt.id, dt.ticket_code, dt.active_visit_date,
              o.order_code, o.customer_name, o.customer_email, o.order_type,
              o.quantity, o.subtotal_amount, o.discount_amount, o.total_amount, o.payment_status
       FROM digital_tickets dt
       JOIN orders o ON o.id = dt.order_id
       WHERE dt.token_hash = $1`,
      [tokenHash]
    );
    if (tRes.rowCount === 0) return res.status(404).json({ error: 'E-Tiket tidak ditemukan.' });
    const ticket = tRes.rows[0];

    const quotasRes = await query(
      `SELECT taq.total_pax, a.name AS attraction_name, l.name AS location_name
       FROM ticket_attraction_quotas taq
       JOIN attractions a ON a.id = taq.attraction_id
       JOIN locations l ON l.id = a.location_id
       WHERE taq.ticket_id = $1
       ORDER BY l.name, a.name`,
      [ticket.id]
    );

    const frontendUrl = process.env.FRONTEND_URL || (process.env.NODE_ENV === 'production' ? 'https://wisataterusan.adriandev.my.id' : 'http://localhost:3000');
    const pdfBuffer = await generateEticketPdfBuffer({
      ticketCode: ticket.ticket_code,
      orderCode: ticket.order_code,
      customerName: ticket.customer_name,
      customerEmail: ticket.customer_email,
      visitDate: formatDateOnly(ticket.active_visit_date),
      qrPayload: publicToken,
      attractions: quotasRes.rows,
      tokenizedUrl: `${frontendUrl}/ticket?token=${encodeURIComponent(publicToken)}`,
      orderType: ticket.order_type,
      totalPax: ticket.quantity,
      subtotalAmount: ticket.subtotal_amount,
      discountAmount: ticket.discount_amount,
      totalAmount: ticket.total_amount,
      paymentStatus: ticket.payment_status
    });

    const safeFileName = String(ticket.ticket_code || 'tiket').replace(/[^A-Za-z0-9_-]/g, '');
    res.setHeader('Content-Type', 'application/pdf');
    res.setHeader('Content-Disposition', `inline; filename="Bukti-Tiket-${safeFileName}.pdf"`);
    res.setHeader('Cache-Control', 'no-store');
    res.setHeader('X-Content-Type-Options', 'nosniff');
    return res.send(pdfBuffer);
  } catch (err) {
    return sendServerError(res, err, 'TICKET_PDF');
  }
});

export default router;