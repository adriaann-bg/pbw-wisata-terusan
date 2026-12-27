import { Router } from 'express';
import multer from 'multer';
import { parse } from 'csv-parse/sync';
import { query, pool, formatDateOnly, getTodayWib, isValidDateString } from '../../config/db.js';
import { authenticateJwt, optionalJwt, requireRoles } from '../../middleware/auth.js';
import { createRateLimiter } from '../../middleware/rateLimit.js';
import { isValidEmail, isValidPhone, isValidUuid, sendServerError } from '../../utils/security.js';
import { issueTicketForPaidOrder } from '../payment/payment.service.js';

const router = Router();
const MAX_TICKET_QUANTITY = 20;

const ALLOWED_CSV_MIMES = new Set(['text/csv', 'application/csv', 'application/vnd.ms-excel', 'text/plain']);
const upload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 2 * 1024 * 1024, files: 1 },
  fileFilter: (_req, file, cb) => {
    const extOk = String(file.originalname || '').toLowerCase().endsWith('.csv');
    const mimeOk = ALLOWED_CSV_MIMES.has(file.mimetype);
    if (!extOk || !mimeOk) {
      const err = new Error('Hanya file .csv yang diizinkan.');
      err.code = 'INVALID_FILE_TYPE';
      return cb(err, false);
    }
    return cb(null, true);
  }
});

const promoLimiter = createRateLimiter({ scope: 'promo-validate', windowMs: 60 * 1000, max: 15 });
const orderLimiter = createRateLimiter({ scope: 'order-create', windowMs: 5 * 60 * 1000, max: 15 });

const STAFF_CASHIER_ROLES = new Set(['SUPER_ADMIN', 'LOKET_UTAMA', 'SUB_LOKET']);
const VALID_POS_PAYMENT_METHODS = new Set(['CASH', 'QRIS_LOKET', 'DOKU', 'EDC_DEBIT', 'EDC_CREDIT', 'TRANSFER']);

function calculatePromoDiscount(promo, subtotalNum) {
  let discount =
    promo.discount_type === 'PERCENTAGE'
      ? Math.round((subtotalNum * Number(promo.discount_value)) / 100)
      : Number(promo.discount_value);

  const maxDisc = promo.max_discount !== null && promo.max_discount !== undefined ? Number(promo.max_discount) : 0;
  if (promo.discount_type === 'PERCENTAGE' && Number.isFinite(maxDisc) && maxDisc > 0) {
    discount = Math.min(discount, maxDisc);
  }
  return Math.max(0, Math.min(discount, subtotalNum));
}

async function ensureCustomerRecord(client, { userId, email, fullName, phone }) {
  const cleanEmail = String(email || '').trim().toLowerCase();
  const code = `CUST-${Date.now().toString().slice(-7)}-${Math.floor(100 + Math.random() * 900)}`;

  if (userId) {
    const res = await client.query(
      `INSERT INTO customers (customer_code, user_id, canonical_email, full_name, phone_number, customer_type)
       VALUES ($1, $2, $3, $4, $5, 'MEMBER')
       ON CONFLICT (canonical_email) DO UPDATE
         SET user_id = COALESCE(customers.user_id, EXCLUDED.user_id),
             full_name = EXCLUDED.full_name,
             phone_number = EXCLUDED.phone_number,
             customer_type = 'MEMBER',
             updated_at = NOW()
       RETURNING id, customer_code`,
      [code, userId, cleanEmail, fullName, phone]
    );
    return res.rows[0];
  }

  const res = await client.query(
    `INSERT INTO customers (customer_code, canonical_email, full_name, phone_number, customer_type)
     VALUES ($1, $2, $3, $4, 'GUEST_BUYER')
     ON CONFLICT (canonical_email) DO UPDATE
       SET phone_number = COALESCE(NULLIF(EXCLUDED.phone_number, ''), customers.phone_number),
           updated_at = NOW()
     RETURNING id, customer_code`,
    [code, cleanEmail, fullName, phone]
  );
  return res.rows[0];
}

// GET /api/catalog
router.get('/', async (_req, res) => {
  try {
    const [locations, attractions, packages] = await Promise.all([
      query('SELECT * FROM locations WHERE is_active = TRUE ORDER BY name'),
      query(`SELECT a.*, l.name AS location_name FROM attractions a
             JOIN locations l ON l.id = a.location_id
             WHERE a.is_active = TRUE ORDER BY l.name, a.name`),
      query(`SELECT p.*, COALESCE(
               json_agg(json_build_object('id', a.id, 'name', a.name, 'location_name', l.name))
               FILTER (WHERE a.id IS NOT NULL), '[]'
             ) AS attractions
             FROM ticket_packages p
             LEFT JOIN package_attractions pa ON pa.package_id = p.id
             LEFT JOIN attractions a ON a.id = pa.attraction_id
             LEFT JOIN locations l ON l.id = a.location_id
             WHERE p.is_active = TRUE
             GROUP BY p.id ORDER BY p.package_price`)
    ]);
    return res.json({
      locations: locations.rows,
      attractions: attractions.rows,
      packages: packages.rows
    });
  } catch (err) {
    return sendServerError(res, err, 'CATALOG_LIST');
  }
});

// POST /api/catalog/validate-promo
router.post('/validate-promo', promoLimiter, async (req, res) => {
  try {
    const code = String(req.body?.code || '').trim();
    const subtotalNum = Number(req.body?.subtotal);
    if (!code || code.length > 40 || !Number.isFinite(subtotalNum) || subtotalNum < 0) {
      return res.status(400).json({ error: 'Kode promo atau nominal tidak valid.' });
    }

    const promoRes = await query(
      `SELECT * FROM promos WHERE UPPER(code) = UPPER($1) AND is_active = TRUE
       AND (NOW() AT TIME ZONE 'Asia/Jakarta')::date BETWEEN valid_from AND valid_until
       AND used_count < quota`,
      [code]
    );
    if (promoRes.rowCount === 0) {
      return res.status(404).json({ error: 'Kode promo tidak valid atau kuota habis.' });
    }
    const promo = promoRes.rows[0];
    if (subtotalNum < Number(promo.min_purchase)) {
      return res.status(400).json({ error: `Minimal pembelian Rp ${Number(promo.min_purchase).toLocaleString('id-ID')}.` });
    }
    const discountAmount = calculatePromoDiscount(promo, subtotalNum);
    return res.json({
      promo_id: promo.id,
      code: promo.code,
      discount_type: promo.discount_type,
      max_discount: promo.max_discount !== null ? Number(promo.max_discount) : null,
      discount_amount: discountAmount
    });
  } catch (err) {
    return sendServerError(res, err, 'PROMO_VALIDATE');
  }
});

// POST /api/orders
router.post('/orders', orderLimiter, optionalJwt, async (req, res) => {
  const client = await pool.connect();
  let inTx = false;
  try {
    const {
      session_token,
      customer_name,
      customer_email,
      customer_phone,
      order_type,
      package_id,
      attraction_ids = [],
      visit_date,
      quantity = 1,
      promo_code,
      sales_channel = 'WEB',
      counter_name = null,
      pos_payment_method = null
    } = req.body || {};

    const cleanSession = String(session_token || '').trim();
    const cleanName = String(customer_name || '').trim();
    const cleanEmail = String(customer_email || '').trim().toLowerCase();
    const cleanPhone = String(customer_phone || '').trim();
    const normalizedVisitDate = formatDateOnly(visit_date);
    const qty = Number(quantity);
    const requestedChannel = String(sales_channel || 'WEB').trim().toUpperCase();

    if (cleanSession.length < 8 || cleanSession.length > 128) {
      return res.status(400).json({ error: 'session_token tidak valid.' });
    }
    if (cleanName.length < 2 || cleanName.length > 100) {
      return res.status(400).json({ error: 'Nama lengkap harus 2–100 karakter.' });
    }
    if (!isValidEmail(cleanEmail)) {
      return res.status(400).json({ error: 'Format email pemesan tidak valid.' });
    }
    if (!isValidPhone(cleanPhone)) {
      return res.status(400).json({ error: 'Format nomor WhatsApp tidak valid.' });
    }
    if (!['BUNDLING', 'CUSTOM'].includes(order_type)) {
      return res.status(400).json({ error: 'Tipe pesanan tidak valid.' });
    }
    if (!isValidDateString(normalizedVisitDate) || normalizedVisitDate < getTodayWib()) {
      return res.status(400).json({ error: 'Tanggal kunjungan tidak valid atau sudah lewat.' });
    }
    if (!Number.isInteger(qty) || qty < 1 || qty > MAX_TICKET_QUANTITY) {
      return res.status(400).json({
        error: `Jumlah pengunjung harus bilangan bulat 1–${MAX_TICKET_QUANTITY} peserta per transaksi.`
      });
    }

    const isOnsiteCashier = ['LOKET_UTAMA', 'SUB_LOKET'].includes(requestedChannel);
    if (isOnsiteCashier) {
      if (!req.user || !STAFF_CASHIER_ROLES.has(req.user.role)) {
        return res.status(403).json({ error: 'Hanya kasir loket atau admin yang dapat membuat transaksi loket.' });
      }
      if (requestedChannel === 'LOKET_UTAMA' && !['SUPER_ADMIN', 'LOKET_UTAMA'].includes(req.user.role)) {
        return res.status(403).json({ error: 'Peran Anda tidak diizinkan mengakses kanal LOKET_UTAMA.' });
      }
      if (requestedChannel === 'SUB_LOKET' && !['SUPER_ADMIN', 'SUB_LOKET'].includes(req.user.role)) {
        return res.status(403).json({ error: 'Peran Anda tidak diizinkan mengakses kanal SUB_LOKET.' });
      }
    }

    const finalChannel = isOnsiteCashier ? requestedChannel : 'WEB';
    const finalCounter = isOnsiteCashier
      ? String(counter_name || req.user?.assigned_counter || finalChannel).trim().slice(0, 100) || null
      : null;

    let finalPosMethod = null;
    if (isOnsiteCashier) {
      const normalizedMethod = String(pos_payment_method || 'CASH').trim().toUpperCase();
      if (!VALID_POS_PAYMENT_METHODS.has(normalizedMethod)) {
        return res.status(400).json({ error: 'Metode pembayaran loket tidak valid.' });
      }
      finalPosMethod = normalizedMethod;
    }

    // Jika kasir memilih DOKU, order disimpan PENDING dulu sampai pembayaran DOKU sukses
    const isInstantPaid = isOnsiteCashier && finalPosMethod !== 'DOKU';

    const orderOwnerUserId = isOnsiteCashier ? null : req.user?.id || null;
    const createdByUserId = req.user?.id || null;

    if (!isOnsiteCashier) {
      const recentDup = await client.query(
        `SELECT id, order_code, order_type, visit_date, quantity, total_amount, payment_status
         FROM orders
         WHERE session_token = $1 AND order_type = $2 AND payment_status = 'PENDING'
           AND created_at > NOW() - INTERVAL '10 seconds'
         ORDER BY created_at DESC LIMIT 1`,
        [cleanSession, order_type]
      );
      if (recentDup.rowCount > 0) {
        return res.status(200).json({ order: recentDup.rows[0], deduplicated: true });
      }
    }

    await client.query('BEGIN');
    inTx = true;

    const customerRec = await ensureCustomerRecord(client, {
      userId: orderOwnerUserId,
      email: cleanEmail,
      fullName: cleanName,
      phone: cleanPhone
    });

    let subtotal = 0;
    const orderItems = [];

    if (order_type === 'BUNDLING') {
      if (!isValidUuid(package_id)) {
        const e = new Error('Paket bundling tidak valid.');
        e.isClientError = true;
        throw e;
      }
      const pkgRes = await client.query('SELECT * FROM ticket_packages WHERE id = $1 AND is_active = TRUE', [package_id]);
      if (pkgRes.rowCount === 0) {
        const e = new Error('Paket bundling tidak ditemukan.');
        e.isClientError = true;
        throw e;
      }
      const pkg = pkgRes.rows[0];
      subtotal = Number(pkg.package_price) * qty;
      orderItems.push({ package_id: pkg.id, item_name: pkg.name, unit_price: pkg.package_price, quantity: qty });
    } else {
      const uniqueIds = Array.isArray(attraction_ids) ? [...new Set(attraction_ids)] : [];
      if (uniqueIds.length === 0 || uniqueIds.length > 50 || !uniqueIds.every(isValidUuid)) {
        const e = new Error('Pilih minimal 1 wahana valid untuk tiket custom.');
        e.isClientError = true;
        throw e;
      }
      const attrRes = await client.query('SELECT * FROM attractions WHERE id = ANY($1::uuid[]) AND is_active = TRUE', [
        uniqueIds
      ]);
      if (attrRes.rowCount === 0) {
        const e = new Error('Wahana tidak ditemukan.');
        e.isClientError = true;
        throw e;
      }
      for (const attr of attrRes.rows) {
        subtotal += Number(attr.base_price) * qty;
        orderItems.push({ attraction_id: attr.id, item_name: attr.name, unit_price: attr.base_price, quantity: qty });
      }
    }

    let promoId = null;
    let discountAmount = 0;
    const cleanPromo = String(promo_code || '').trim();
    if (cleanPromo) {
      const pRes = await client.query(
        `SELECT * FROM promos WHERE UPPER(code) = UPPER($1) AND is_active = TRUE
         AND (NOW() AT TIME ZONE 'Asia/Jakarta')::date BETWEEN valid_from AND valid_until
         FOR UPDATE`,
        [cleanPromo]
      );
      if (pRes.rowCount > 0 && subtotal >= Number(pRes.rows[0].min_purchase)) {
        const promo = pRes.rows[0];
        const incRes = await client.query(
          'UPDATE promos SET used_count = used_count + 1 WHERE id = $1 AND used_count < quota RETURNING id',
          [promo.id]
        );
        if (incRes.rowCount > 0) {
          promoId = promo.id;
          discountAmount = calculatePromoDiscount(promo, subtotal);
        }
      }
    }

    const totalAmount = Math.max(0, subtotal - discountAmount);
    const orderCode = `ORD-${Date.now().toString().slice(-8)}-${Math.floor(100 + Math.random() * 900)}`;

    const orderRes = await client.query(
      `INSERT INTO orders (
        order_code, user_id, customer_id, created_by_user_id, promo_id, session_token,
        customer_name, customer_email, customer_phone, order_type, sales_channel,
        counter_name, pos_payment_method, visit_date, quantity,
        subtotal_amount, discount_amount, total_amount, payment_status, paid_at
      ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19,$20)
      RETURNING id, order_code, customer_id, order_type, sales_channel, counter_name, pos_payment_method,
                visit_date, quantity, subtotal_amount, discount_amount, total_amount, payment_status, created_at`,
      [
        orderCode,
        orderOwnerUserId,
        customerRec.id,
        createdByUserId,
        promoId,
        cleanSession,
        cleanName,
        cleanEmail,
        cleanPhone,
        order_type,
        finalChannel,
        finalCounter,
        finalPosMethod,
        normalizedVisitDate,
        qty,
        subtotal,
        discountAmount,
        totalAmount,
        isInstantPaid ? 'PAID' : 'PENDING',
        isInstantPaid ? new Date() : null
      ]
    );
    const order = {
      ...orderRes.rows[0],
      customer_code: customerRec.customer_code,
      visit_date: formatDateOnly(orderRes.rows[0].visit_date)
    };

    for (const item of orderItems) {
      await client.query(
        `INSERT INTO order_items (order_id, package_id, attraction_id, item_name, unit_price, quantity)
         VALUES ($1,$2,$3,$4,$5,$6)`,
        [order.id, item.package_id || null, item.attraction_id || null, item.item_name, item.unit_price, item.quantity]
      );
    }

    await client.query('COMMIT');
    inTx = false;

    let issuedTicket = null;
    if (isInstantPaid) {
      issuedTicket = await issueTicketForPaidOrder(order.id);
    }

    return res.status(201).json({
      order,
      issued_ticket: issuedTicket,
      requires_doku: isOnsiteCashier && finalPosMethod === 'DOKU'
    });
  } catch (err) {
    if (inTx) await client.query('ROLLBACK');
    if (err?.isClientError) {
      return res.status(400).json({ error: err.message });
    }
    return sendServerError(res, err, 'ORDER_CREATE');
  } finally {
    client.release();
  }
});

// POST /api/admin/import — Bulk Import CSV Master Wahana (legacy)
router.post(
  '/admin/import',
  authenticateJwt,
  requireRoles('SUPER_ADMIN'),
  upload.single('file'),
  async (req, res) => {
    try {
      if (!req.file) return res.status(400).json({ error: 'File CSV wajib diunggah.' });
      const records = parse(req.file.buffer.toString('utf-8'), { columns: true, skip_empty_lines: true, trim: true });
      let inserted = 0;
      let skipped = 0;

      for (const row of records) {
        const locId = String(row.location_id || '').trim();
        const name = String(row.name || '').trim();
        const price = Number(row.base_price);

        if (isValidUuid(locId) && name.length >= 1 && name.length <= 120 && Number.isFinite(price) && price >= 0 && price <= 100000000) {
          await query('INSERT INTO attractions (location_id, name, base_price) VALUES ($1, $2, $3)', [locId, name, price]);
          inserted++;
        } else {
          skipped++;
        }
      }

      const safeFileName = String(req.file.originalname || 'import.csv').slice(0, 120);
      await query(
        `INSERT INTO import_logs (admin_user_id, target_entity, file_name, total_rows, inserted_rows, skipped_rows)
         VALUES ($1, 'ATTRACTIONS', $2, $3, $4, $5)`,
        [req.user.id, safeFileName, records.length, inserted, skipped]
      );
      return res.json({ total_rows: records.length, inserted_rows: inserted, skipped_rows: skipped });
    } catch (err) {
      return sendServerError(res, err, 'ADMIN_IMPORT');
    }
  }
);

// GET /api/orders/history
router.get('/orders/history', optionalJwt, async (req, res) => {
  try {
    const rawSession = String(req.headers['x-session-token'] || req.query.session_token || '').trim();
    const sessionToken = rawSession.length >= 8 && rawSession.length <= 128 ? rawSession : '';
    const userId = req.user?.id || null;

    if (!userId && !sessionToken) return res.json({ orders: [] });

    const result = userId
      ? await query(
        `SELECT o.id, o.order_code, o.order_type,
                  TO_CHAR(o.visit_date, 'YYYY-MM-DD') AS visit_date,
                  o.quantity, o.total_amount, o.payment_status, o.pos_payment_method, o.created_at,
                  dt.ticket_code, dt.qr_encrypted_payload AS ticket_token,
                  dt.ticket_status, dt.pdf_storage_url
           FROM orders o
           LEFT JOIN digital_tickets dt ON dt.order_id = o.id
           WHERE o.user_id = $1
           ORDER BY o.created_at DESC LIMIT 50`,
        [userId]
      )
      : await query(
        `SELECT o.id, o.order_code, o.order_type,
                  TO_CHAR(o.visit_date, 'YYYY-MM-DD') AS visit_date,
                  o.quantity, o.total_amount, o.payment_status, o.pos_payment_method, o.created_at,
                  dt.ticket_code, dt.qr_encrypted_payload AS ticket_token,
                  dt.ticket_status, dt.pdf_storage_url
           FROM orders o
           LEFT JOIN digital_tickets dt ON dt.order_id = o.id
           WHERE o.user_id IS NULL AND o.session_token = $1
           ORDER BY o.created_at DESC LIMIT 50`,
        [sessionToken]
      );

    return res.json({ orders: result.rows });
  } catch (err) {
    return sendServerError(res, err, 'ORDER_HISTORY');
  }
});

const trackLimiter = createRateLimiter({ scope: 'ticket-track', windowMs: 60 * 1000, max: 30 });
const addonLimiter = createRateLimiter({ scope: 'ticket-addon', windowMs: 60 * 1000, max: 30 });

function maskName(name) {
  const s = String(name || '').trim();
  if (s.length <= 2) return s[0] ? `${s[0]}*` : '*';
  return s
    .split(/\s+/)
    .map((part) => (part.length <= 2 ? `${part[0]}*` : `${part.slice(0, 2)}${'*'.repeat(Math.min(4, part.length - 2))}`))
    .join(' ');
}

async function findTicketByAnyCode(clientOrQuery, rawCode) {
  const cleanCode = String(rawCode || '').trim().toUpperCase();
  if (!cleanCode || cleanCode.length > 80) return null;

  const sql = `
    SELECT
      dt.id AS ticket_id, dt.ticket_code, dt.active_visit_date, dt.ticket_status, dt.created_at AS ticket_created_at,
      o.id AS order_id, o.order_code, o.user_id AS owner_user_id, o.customer_id,
      o.customer_name, o.customer_email, o.customer_phone, o.order_type, o.sales_channel, o.quantity, o.payment_status
    FROM digital_tickets dt
    JOIN orders o ON o.id = dt.order_id
    LEFT JOIN ticket_units tu ON tu.ticket_id = dt.id
    WHERE UPPER(dt.ticket_code) = $1 OR UPPER(o.order_code) = $1 OR UPPER(tu.unit_code) = $1
    LIMIT 1
  `;
  const res = typeof clientOrQuery === 'function'
    ? await clientOrQuery(sql, [cleanCode])
    : await clientOrQuery.query(sql, [cleanCode]);
  return res.rowCount > 0 ? res.rows[0] : null;
}

// GET /api/pos/tickets/lookup?code=TKT-...
router.get('/pos/tickets/lookup', authenticateJwt, requireRoles('SUPER_ADMIN', 'LOKET_UTAMA', 'SUB_LOKET'), async (req, res) => {
  try {
    const code = String(req.query.code || '').trim();
    if (!code) return res.status(400).json({ error: 'Masukkan kode tiket, order, atau gelang.' });

    const ticket = await findTicketByAnyCode(pool, code);
    if (!ticket) return res.status(404).json({ error: `Tiket dengan kode "${code}" tidak ditemukan.` });

    const [quotasRes, unitsRes, unitUsagesRes, addonsRes] = await Promise.all([
      pool.query(
        `SELECT taq.id, taq.attraction_id, taq.total_pax, taq.used_pax, taq.usage_status, taq.last_scanned_at,
                a.name AS attraction_name, a.base_price, l.name AS location_name
         FROM ticket_attraction_quotas taq
         JOIN attractions a ON a.id = taq.attraction_id
         JOIN locations l ON l.id = a.location_id
         WHERE taq.ticket_id = $1 ORDER BY l.name, a.name`,
        [ticket.ticket_id]
      ),
      pool.query(
        `SELECT id, unit_number, unit_code, holder_name
         FROM ticket_units WHERE ticket_id = $1 ORDER BY unit_number`,
        [ticket.ticket_id]
      ),
      pool.query(
        `SELECT uau.id, uau.unit_id, uau.attraction_id, uau.usage_status, uau.scanned_at, uau.is_addon,
                a.name AS attraction_name, l.name AS location_name
         FROM unit_attraction_usages uau
         JOIN ticket_units tu ON tu.id = uau.unit_id
         JOIN attractions a ON a.id = uau.attraction_id
         JOIN locations l ON l.id = a.location_id
         WHERE tu.ticket_id = $1
         ORDER BY l.name, a.name, uau.scanned_at ASC NULLS LAST, uau.id ASC`,
        [ticket.ticket_id]
      ),
      pool.query(
        `SELECT o.id, o.order_code, o.total_amount, o.pos_payment_method, o.counter_name, o.created_at
         FROM orders o WHERE o.parent_ticket_id = $1 AND o.is_addon = TRUE ORDER BY o.created_at DESC`,
        [ticket.ticket_id]
      )
    ]);

    return res.json({
      ticket: {
        ...ticket,
        active_visit_date: formatDateOnly(ticket.active_visit_date),
        is_expired_date: formatDateOnly(ticket.active_visit_date) < getTodayWib()
      },
      quotas: quotasRes.rows,
      units: unitsRes.rows,
      unit_usages: unitUsagesRes.rows,
      addons: addonsRes.rows
    });
  } catch (err) {
    return sendServerError(res, err, 'POS_TICKET_LOOKUP');
  }
});

// POST /api/pos/tickets/:ticketId/addons — Validasi sesi aktif + izinkan beli ulang tanpa batas
router.post('/pos/tickets/:ticketId/addons', addonLimiter, authenticateJwt, requireRoles('SUPER_ADMIN', 'LOKET_UTAMA', 'SUB_LOKET'), async (req, res) => {
  const client = await pool.connect();
  let inTx = false;
  try {
    const { ticketId } = req.params;
    const {
      attraction_ids = [],
      unit_ids = [],
      quantity,
      pos_payment_method = 'CASH',
      sales_channel,
      counter_name = null
    } = req.body || {};

    if (!isValidUuid(ticketId)) return res.status(400).json({ error: 'ID tiket tidak valid.' });
    const uniqueAttrIds = Array.isArray(attraction_ids) ? [...new Set(attraction_ids)] : [];
    if (uniqueAttrIds.length === 0 || uniqueAttrIds.length > 50 || !uniqueAttrIds.every(isValidUuid)) {
      return res.status(400).json({ error: 'Pilih minimal 1 wahana tambahan yang valid.' });
    }

    const requestedUnitIds = Array.isArray(unit_ids) ? [...new Set(unit_ids)] : [];
    if (requestedUnitIds.length > 0 && !requestedUnitIds.every(isValidUuid)) {
      return res.status(400).json({ error: 'Daftar unit_ids tidak valid.' });
    }

    const normalizedMethod = String(pos_payment_method || 'CASH').trim().toUpperCase();
    if (!VALID_POS_PAYMENT_METHODS.has(normalizedMethod)) {
      return res.status(400).json({ error: 'Metode pembayaran loket tidak valid.' });
    }
    const isDoku = normalizedMethod === 'DOKU';

    let finalChannel = String(sales_channel || '').trim().toUpperCase();
    if (!['LOKET_UTAMA', 'SUB_LOKET'].includes(finalChannel)) {
      finalChannel = req.user.role === 'SUB_LOKET' ? 'SUB_LOKET' : 'LOKET_UTAMA';
    }
    if (finalChannel === 'LOKET_UTAMA' && !['SUPER_ADMIN', 'LOKET_UTAMA'].includes(req.user.role)) {
      return res.status(403).json({ error: 'Peran Anda tidak diizinkan mengakses kanal LOKET_UTAMA.' });
    }
    if (finalChannel === 'SUB_LOKET' && !['SUPER_ADMIN', 'SUB_LOKET'].includes(req.user.role)) {
      return res.status(403).json({ error: 'Peran Anda tidak diizinkan mengakses kanal SUB_LOKET.' });
    }
    const finalCounter = String(counter_name || req.user?.assigned_counter || finalChannel).trim().slice(0, 100) || null;

    await client.query('BEGIN');
    inTx = true;

    const tRes = await client.query(
      `SELECT dt.id AS ticket_id, dt.ticket_code, dt.active_visit_date, dt.ticket_status,
              o.id AS order_id, o.user_id AS owner_user_id, o.customer_id, o.session_token, o.customer_name,
              o.customer_email, o.customer_phone, o.quantity AS base_qty, o.payment_status
       FROM digital_tickets dt
       JOIN orders o ON o.id = dt.order_id
       WHERE dt.id = $1 FOR UPDATE`,
      [ticketId]
    );
    if (tRes.rowCount === 0) {
      const e = new Error('Tiket awal tidak ditemukan.');
      e.isClientError = true;
      throw e;
    }
    const baseTicket = tRes.rows[0];
    if (baseTicket.payment_status !== 'PAID') {
      const e = new Error('Tiket awal belum berstatus PAID.');
      e.isClientError = true;
      throw e;
    }
    if (formatDateOnly(baseTicket.active_visit_date) < getTodayWib()) {
      const e = new Error('Tanggal kunjungan tiket sudah lewat. Add-on hanya untuk tiket hari ini atau mendatang.');
      e.isClientError = true;
      throw e;
    }

    const unitsRes = await client.query(
      `SELECT id, unit_number, unit_code, holder_name
       FROM ticket_units WHERE ticket_id = $1 ORDER BY unit_number`,
      [baseTicket.ticket_id]
    );

    let targetUnits = unitsRes.rows;
    if (requestedUnitIds.length > 0) {
      const reqSet = new Set(requestedUnitIds);
      targetUnits = unitsRes.rows.filter((u) => reqSet.has(u.id));
      if (targetUnits.length !== requestedUnitIds.length) {
        const e = new Error('Beberapa unit gelang tidak milik tiket ini.');
        e.isClientError = true;
        throw e;
      }
    }

    const qty = targetUnits.length > 0
      ? targetUnits.length
      : (quantity !== undefined && quantity !== null ? Number(quantity) : Number(baseTicket.base_qty || 1));

    if (!Number.isInteger(qty) || qty < 1 || qty > MAX_TICKET_QUANTITY) {
      const e = new Error(`Jumlah pax add-on harus bilangan bulat 1–${MAX_TICKET_QUANTITY}.`);
      e.isClientError = true;
      throw e;
    }

    const attrRes = await client.query(
      'SELECT * FROM attractions WHERE id = ANY($1::uuid[]) AND is_active = TRUE',
      [uniqueAttrIds]
    );
    if (attrRes.rowCount === 0) {
      const e = new Error('Wahana tambahan tidak ditemukan atau nonaktif.');
      e.isClientError = true;
      throw e;
    }

    // Validasi aturan 1: tolak jika masih ada sesi wahana yang aktif (BELUM_DIGUNAKAN)
    const activeAttrIds = attrRes.rows.map((a) => a.id);
    if (targetUnits.length > 0) {
      const targetUnitIds = targetUnits.map((u) => u.id);
      const activeUsageCheck = await client.query(
        `SELECT uau.attraction_id, a.name AS attraction_name
         FROM unit_attraction_usages uau
         JOIN attractions a ON a.id = uau.attraction_id
         WHERE uau.unit_id = ANY($1::uuid[])
           AND uau.attraction_id = ANY($2::uuid[])
           AND uau.usage_status = 'BELUM_DIGUNAKAN'
         LIMIT 1`,
        [targetUnitIds, activeAttrIds]
      );
      if (activeUsageCheck.rowCount > 0) {
        const e = new Error(`masih ada tiket yang berlaku di wahana ${activeUsageCheck.rows[0].attraction_name}`);
        e.isClientError = true;
        throw e;
      }
    } else {
      const activeQuotaCheck = await client.query(
        `SELECT taq.attraction_id, a.name AS attraction_name
         FROM ticket_attraction_quotas taq
         JOIN attractions a ON a.id = taq.attraction_id
         WHERE taq.ticket_id = $1
           AND taq.attraction_id = ANY($2::uuid[])
           AND taq.used_pax < taq.total_pax
         LIMIT 1`,
        [baseTicket.ticket_id, activeAttrIds]
      );
      if (activeQuotaCheck.rowCount > 0) {
        const e = new Error(`masih ada tiket yang berlaku di wahana ${activeQuotaCheck.rows[0].attraction_name}`);
        e.isClientError = true;
        throw e;
      }
    }

    let subtotal = 0;
    const orderItems = [];
    for (const attr of attrRes.rows) {
      subtotal += Number(attr.base_price) * qty;
      orderItems.push({
        attraction_id: attr.id,
        item_name: `[ADD-ON] ${attr.name}`,
        unit_price: attr.base_price,
        quantity: qty
      });
    }

    const addonOrderCode = `ADD-${Date.now().toString().slice(-8)}-${Math.floor(100 + Math.random() * 900)}`;

    const orderRes = await client.query(
      `INSERT INTO orders (
        order_code, user_id, customer_id, created_by_user_id, session_token, customer_name,
        customer_email, customer_phone, order_type, sales_channel, counter_name, pos_payment_method,
        visit_date, quantity, subtotal_amount, discount_amount, total_amount, payment_status, paid_at,
        parent_order_id, parent_ticket_id, is_addon
      ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,'CUSTOM',$9,$10,$11,$12,$13,$14,0,$14,$15,$16,$17,$18,TRUE)
      RETURNING id, order_code, order_type, sales_channel, counter_name, pos_payment_method,
                visit_date, quantity, subtotal_amount, discount_amount, total_amount,
                payment_status, is_addon, parent_order_id, parent_ticket_id, created_at`,
      [
        addonOrderCode,
        baseTicket.owner_user_id || null,
        baseTicket.customer_id || null,
        req.user.id,
        baseTicket.session_token,
        baseTicket.customer_name,
        baseTicket.customer_email,
        baseTicket.customer_phone,
        finalChannel,
        finalCounter,
        normalizedMethod,
        formatDateOnly(baseTicket.active_visit_date),
        qty,
        subtotal,
        isDoku ? 'PENDING' : 'PAID',
        isDoku ? null : new Date(),
        baseTicket.order_id,
        baseTicket.ticket_id
      ]
    );
    const addonOrder = {
      ...orderRes.rows[0],
      visit_date: formatDateOnly(orderRes.rows[0].visit_date)
    };

    for (const item of orderItems) {
      await client.query(
        `INSERT INTO order_items (order_id, package_id, attraction_id, item_name, unit_price, quantity)
         VALUES ($1, NULL, $2, $3, $4, $5)`,
        [addonOrder.id, item.attraction_id, item.item_name, item.unit_price, item.quantity]
      );
    }

    // Kuota wahana & unit gelang hanya diaktifkan langsung jika pembayaran NON-DOKU
    if (!isDoku) {
      for (const item of orderItems) {
        const existingQuota = await client.query(
          `SELECT id FROM ticket_attraction_quotas WHERE ticket_id = $1 AND attraction_id = $2 LIMIT 1`,
          [baseTicket.ticket_id, item.attraction_id]
        );
        if (existingQuota.rowCount > 0) {
          await client.query(
            `UPDATE ticket_attraction_quotas
             SET total_pax = total_pax + $1, usage_status = 'BELUM_DIGUNAKAN'
             WHERE id = $2`,
            [qty, existingQuota.rows[0].id]
          );
        } else {
          await client.query(
            `INSERT INTO ticket_attraction_quotas (ticket_id, attraction_id, total_pax, used_pax, usage_status)
             VALUES ($1, $2, $3, 0, 'BELUM_DIGUNAKAN')`,
            [baseTicket.ticket_id, item.attraction_id, qty]
          );
        }
      }

      // Insert baris BARU setiap kali beli ulang agar riwayat setiap sesi wahana tercatat terpisah
      for (const unit of targetUnits) {
        for (const item of orderItems) {
          await client.query(
            `INSERT INTO unit_attraction_usages (unit_id, attraction_id, usage_status, source_order_id, is_addon)
             VALUES ($1, $2, 'BELUM_DIGUNAKAN', $3, TRUE)`,
            [unit.id, item.attraction_id, addonOrder.id]
          );
        }
      }

      if (baseTicket.ticket_status === 'COMPLETED') {
        await client.query(
          `UPDATE digital_tickets SET ticket_status = 'PARTIALLY_USED' WHERE id = $1`,
          [baseTicket.ticket_id]
        );
      }
    }

    await client.query('COMMIT');
    inTx = false;

    return res.status(201).json({
      addon_order: addonOrder,
      requires_doku: isDoku,
      ticket_code: baseTicket.ticket_code,
      target_units: targetUnits.map((u) => ({ id: u.id, unit_code: u.unit_code, holder_name: u.holder_name })),
      added_items: orderItems
    });
  } catch (err) {
    if (inTx) await client.query('ROLLBACK');
    if (err?.isClientError) return res.status(400).json({ error: err.message });
    return sendServerError(res, err, 'POS_TICKET_ADDON');
  } finally {
    client.release();
  }
});

// GET /api/tickets/track?code=TKT-... (dengan isolasi kuota per sub-tiket / gelang)
router.get('/tickets/track', trackLimiter, async (req, res) => {
  try {
    const code = String(req.query.code || '').trim();
    if (!code) return res.status(400).json({ error: 'Masukkan kode tiket atau kode pesanan.' });

    const upperCode = code.toUpperCase();
    const ticket = await findTicketByAnyCode(pool, upperCode);
    if (!ticket) return res.status(404).json({ error: 'Kode tiket tidak ditemukan. Periksa kembali kode Anda.' });

    const [quotasRes, unitsRes, unitUsagesRes, logsRes, addonsRes] = await Promise.all([
      pool.query(
        `SELECT taq.attraction_id, taq.total_pax, taq.used_pax, taq.usage_status, taq.last_scanned_at,
                a.name AS attraction_name, l.name AS location_name
         FROM ticket_attraction_quotas taq
         JOIN attractions a ON a.id = taq.attraction_id
         JOIN locations l ON l.id = a.location_id
         WHERE taq.ticket_id = $1 ORDER BY taq.last_scanned_at DESC NULLS LAST, l.name, a.name`,
        [ticket.ticket_id]
      ),
      pool.query(
        `SELECT id, unit_number, unit_code, holder_name
         FROM ticket_units
         WHERE ticket_id = $1
         ORDER BY unit_number ASC`,
        [ticket.ticket_id]
      ),
      pool.query(
        `SELECT uau.unit_id, uau.usage_status, uau.scanned_at, uau.is_addon,
                a.name AS attraction_name, l.name AS location_name
         FROM unit_attraction_usages uau
         JOIN ticket_units tu ON tu.id = uau.unit_id
         JOIN attractions a ON a.id = uau.attraction_id
         JOIN locations l ON l.id = a.location_id
         WHERE tu.ticket_id = $1
         ORDER BY l.name, a.name, uau.scanned_at ASC NULLS LAST, uau.id ASC`,
        [ticket.ticket_id]
      ),
      pool.query(
        `SELECT sl.scan_result, sl.scanned_at, a.name AS attraction_name, l.name AS location_name, tu.unit_code
         FROM scan_logs sl
         JOIN attractions a ON a.id = sl.attraction_id
         JOIN locations l ON l.id = a.location_id
         LEFT JOIN ticket_units tu ON tu.id = sl.unit_id
         WHERE sl.ticket_id = $1 AND sl.scan_result = 'SUCCESS'
         ORDER BY sl.scanned_at DESC LIMIT 50`,
        [ticket.ticket_id]
      ),
      pool.query(
        `SELECT o.order_code, o.created_at, o.sales_channel,
                COALESCE(json_agg(oi.item_name) FILTER (WHERE oi.id IS NOT NULL), '[]') AS items
         FROM orders o
         LEFT JOIN order_items oi ON oi.order_id = o.id
         WHERE o.parent_ticket_id = $1 AND o.is_addon = TRUE
         GROUP BY o.id ORDER BY o.created_at DESC`,
        [ticket.ticket_id]
      )
    ]);

    const usagesByUnit = new Map();
    for (const uu of unitUsagesRes.rows) {
      if (!usagesByUnit.has(uu.unit_id)) usagesByUnit.set(uu.unit_id, []);
      usagesByUnit.get(uu.unit_id).push({
        attraction_name: uu.attraction_name,
        location_name: uu.location_name,
        usage_status: uu.usage_status,
        scanned_at: uu.scanned_at,
        is_addon: Boolean(uu.is_addon)
      });
    }

    const units = unitsRes.rows.map((u) => ({
      unit_number: u.unit_number,
      unit_code: u.unit_code,
      holder_name: maskName(u.holder_name),
      is_matched: u.unit_code.toUpperCase() === upperCode,
      attractions: usagesByUnit.get(u.id) || []
    }));

    const matchedUnit = units.find((u) => u.is_matched) || null;

    const used = [];
    const remaining = [];
    for (const q of quotasRes.rows) {
      const sisa = Math.max(0, Number(q.total_pax) - Number(q.used_pax));
      if (Number(q.used_pax) > 0) used.push({ ...q, remaining_pax: sisa });
      if (sisa > 0) remaining.push({ ...q, remaining_pax: sisa });
    }

    return res.json({
      summary: {
        ticket_code: ticket.ticket_code,
        order_code: ticket.order_code,
        visitor_name: maskName(ticket.customer_name),
        order_type: ticket.order_type,
        active_visit_date: formatDateOnly(ticket.active_visit_date),
        ticket_status: ticket.ticket_status,
        total_attractions: quotasRes.rows.length,
        used_attractions: used.length,
        remaining_attractions: remaining.length,
        matched_unit_code: matchedUnit ? matchedUnit.unit_code : null
      },
      units,
      used,
      remaining,
      timeline: logsRes.rows,
      addons: addonsRes.rows
    });
  } catch (err) {
    return sendServerError(res, err, 'TICKET_TRACK');
  }
});

export default router;