import { Router } from 'express';
import multer from 'multer';
import { parse } from 'csv-parse/sync';
import { query, pool } from '../../config/db.js';
import { authenticateJwt, optionalJwt, requireRoles } from '../../middleware/auth.js';
import { issueTicketForPaidOrder } from '../payment/payment.service.js';

const router = Router();
const upload = multer({ storage: multer.memoryStorage() });

// GET /api/catalog — Ambil lokasi, wahana, dan paket bundling aktif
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
    return res.status(500).json({ error: err.message });
  }
});

// POST /api/catalog/validate-promo — Cek validitas kode promo
router.post('/validate-promo', async (req, res) => {
  try {
    const { code, subtotal } = req.body;
    const promoRes = await query(
      `SELECT * FROM promos WHERE UPPER(code) = UPPER($1) AND is_active = TRUE
       AND CURRENT_DATE BETWEEN valid_from AND valid_until AND used_count < quota`,
      [String(code || '').trim()]
    );
    if (promoRes.rowCount === 0) {
      return res.status(404).json({ error: 'Kode promo tidak valid atau kuota habis.' });
    }
    const promo = promoRes.rows[0];
    if (Number(subtotal) < Number(promo.min_purchase)) {
      return res.status(400).json({ error: `Minimal pembelian Rp ${Number(promo.min_purchase).toLocaleString('id-ID')}.` });
    }
    const discount =
      promo.discount_type === 'PERCENTAGE'
        ? Math.round((Number(subtotal) * Number(promo.discount_value)) / 100)
        : Number(promo.discount_value);
    return res.json({ promo_id: promo.id, code: promo.code, discount_amount: Math.min(discount, Number(subtotal)) });
  } catch (err) {
    return res.status(500).json({ error: err.message });
  }
});

// POST /api/orders — Pemesanan Online (Guest Checkout Terkunci Sesi / Member) & Loket
router.post('/orders', optionalJwt, async (req, res) => {
  const client = await pool.connect();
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
      counter_name = null
    } = req.body;

    if (!customer_name || !customer_email || !customer_phone || !visit_date || !session_token) {
      return res.status(400).json({ error: 'Data pemesan, session_token, dan tanggal kunjungan wajib diisi.' });
    }

    // Anti-spam: cegah pembuatan order PENDING ganda dalam 10 detik terakhir untuk sesi & tipe yang sama
    const recentDup = await client.query(
      `SELECT * FROM orders
       WHERE session_token = $1 AND order_type = $2 AND payment_status = 'PENDING'
         AND created_at > NOW() - INTERVAL '10 seconds'
       ORDER BY created_at DESC LIMIT 1`,
      [session_token, order_type]
    );
    if (recentDup.rowCount > 0) {
      return res.status(200).json({ order: recentDup.rows[0], deduplicated: true });
    }

    await client.query('BEGIN');
    let subtotal = 0;
    const orderItems = [];

    if (order_type === 'BUNDLING') {
      const pkgRes = await client.query('SELECT * FROM ticket_packages WHERE id = $1 AND is_active = TRUE', [package_id]);
      if (pkgRes.rowCount === 0) throw new Error('Paket bundling tidak ditemukan.');
      const pkg = pkgRes.rows[0];
      subtotal = Number(pkg.package_price) * Number(quantity);
      orderItems.push({ package_id: pkg.id, item_name: pkg.name, unit_price: pkg.package_price, quantity });
    } else {
      if (!Array.isArray(attraction_ids) || attraction_ids.length === 0) {
        throw new Error('Pilih minimal 1 wahana untuk tiket custom.');
      }
      const attrRes = await client.query('SELECT * FROM attractions WHERE id = ANY($1::uuid[]) AND is_active = TRUE', [
        attraction_ids
      ]);
      if (attrRes.rowCount === 0) throw new Error('Wahana tidak ditemukan.');
      for (const attr of attrRes.rows) {
        subtotal += Number(attr.base_price) * Number(quantity);
        orderItems.push({ attraction_id: attr.id, item_name: attr.name, unit_price: attr.base_price, quantity });
      }
    }

    let promoId = null;
    let discountAmount = 0;
    if (promo_code) {
      const pRes = await client.query(
        `SELECT * FROM promos WHERE UPPER(code) = UPPER($1) AND is_active = TRUE
         AND CURRENT_DATE BETWEEN valid_from AND valid_until AND used_count < quota`,
        [promo_code.trim()]
      );
      if (pRes.rowCount > 0 && subtotal >= Number(pRes.rows[0].min_purchase)) {
        const promo = pRes.rows[0];
        promoId = promo.id;
        discountAmount =
          promo.discount_type === 'PERCENTAGE'
            ? Math.round((subtotal * Number(promo.discount_value)) / 100)
            : Number(promo.discount_value);
        discountAmount = Math.min(discountAmount, subtotal);
        await client.query('UPDATE promos SET used_count = used_count + 1 WHERE id = $1', [promo.id]);
      }
    }

    const totalAmount = Math.max(0, subtotal - discountAmount);
    const orderCode = `ORD-${Date.now().toString().slice(-8)}-${Math.floor(100 + Math.random() * 900)}`;
    const isOnsiteCashier = ['LOKET_UTAMA', 'SUB_LOKET'].includes(sales_channel);

    const orderRes = await client.query(
      `INSERT INTO orders (
        order_code, user_id, promo_id, session_token, customer_name, customer_email, customer_phone,
        order_type, sales_channel, counter_name, visit_date, quantity,
        subtotal_amount, discount_amount, total_amount, payment_status, paid_at
      ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17)
      RETURNING *`,
      [
        orderCode,
        req.user?.id || null,
        promoId,
        session_token,
        customer_name,
        customer_email,
        customer_phone,
        order_type,
        sales_channel,
        counter_name || req.user?.assigned_counter || null,
        visit_date,
        quantity,
        subtotal,
        discountAmount,
        totalAmount,
        isOnsiteCashier ? 'PAID' : 'PENDING',
        isOnsiteCashier ? new Date() : null
      ]
    );
    const order = orderRes.rows[0];

    for (const item of orderItems) {
      await client.query(
        `INSERT INTO order_items (order_id, package_id, attraction_id, item_name, unit_price, quantity)
         VALUES ($1,$2,$3,$4,$5,$6)`,
        [order.id, item.package_id || null, item.attraction_id || null, item.item_name, item.unit_price, item.quantity]
      );
    }

    await client.query('COMMIT');

    // Jika transaksi langsung di Loket Utama / Sub-Loket, langsung terbitkan E-Tiket QR
    let issuedTicket = null;
    if (isOnsiteCashier) {
      issuedTicket = await issueTicketForPaidOrder(order.id);
    }

    return res.status(201).json({ order, issued_ticket: issuedTicket });
  } catch (err) {
    await client.query('ROLLBACK');
    return res.status(400).json({ error: err.message });
  } finally {
    client.release();
  }
});

// POST /api/admin/import — Bulk Import CSV Master Data (Attractions/Locations) sesuai DFD 2.0
router.post(
  '/admin/import',
  authenticateJwt,
  requireRoles('SUPER_ADMIN'),
  upload.single('file'),
  async (req, res) => {
    try {
      if (!req.file) return res.status(400).json({ error: 'File CSV wajib diunggah.' });
      const records = parse(req.file.buffer.toString('utf-8'), { columns: true, skip_empty_lines: true });
      let inserted = 0;
      let skipped = 0;

      for (const row of records) {
        if (row.location_id && row.name && row.base_price) {
          await query(
            'INSERT INTO attractions (location_id, name, base_price) VALUES ($1, $2, $3)',
            [row.location_id, row.name, Number(row.base_price)]
          );
          inserted++;
        } else {
          skipped++;
        }
      }

      await query(
        `INSERT INTO import_logs (admin_user_id, target_entity, file_name, total_rows, inserted_rows, skipped_rows)
         VALUES ($1, 'ATTRACTIONS', $2, $3, $4, $5)`,
        [req.user.id, req.file.originalname, records.length, inserted, skipped]
      );
      return res.json({ total_rows: records.length, inserted_rows: inserted, skipped_rows: skipped });
    } catch (err) {
      return res.status(500).json({ error: err.message });
    }
  }
);


// GET /api/orders/history — Riwayat pemesanan tiket (berdasarkan akun Member login atau session_token Guest)
router.get('/orders/history', optionalJwt, async (req, res) => {
  try {
    const sessionToken = String(req.query.session_token || '').trim();
    const userId = req.user?.id || null;
    if (!userId && !sessionToken) {
      return res.json({ orders: [] });
    }

    const result = await query(
      `SELECT o.id, o.order_code, o.order_type, o.visit_date, o.quantity, o.total_amount,
              o.payment_status, o.created_at,
              dt.ticket_code, dt.qr_encrypted_payload AS ticket_token,
              dt.ticket_status, dt.pdf_storage_url
       FROM orders o
       LEFT JOIN digital_tickets dt ON dt.order_id = o.id
       WHERE ($1::uuid IS NOT NULL AND o.user_id = $1)
          OR ($2 <> '' AND o.session_token = $2)
       ORDER BY o.created_at DESC
       LIMIT 50`,
      [userId, sessionToken]
    );
    return res.json({ orders: result.rows });
  } catch (err) {
    return res.status(500).json({ error: err.message });
  }
});

export default router;
