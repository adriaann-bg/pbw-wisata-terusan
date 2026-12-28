import { Router } from 'express';
import bcrypt from 'bcryptjs';
import crypto from 'crypto';
import QRCode from 'qrcode';
import { query, pool, formatDateOnly, isValidDateString, getTodayWib, addDays } from '../../config/db.js';
import { authenticateJwt, requireRoles } from '../../middleware/auth.js';
import { createRateLimiter } from '../../middleware/rateLimit.js';
import { broadcastSse } from '../../config/sse.js';
import { generateEticketPdf } from '../../utils/pdf.js';
import { sendBrevoEmail } from '../../utils/brevo.js';
import { escapeHtml, isValidEmail, isValidPhone, isValidUuid, sendServerError } from '../../utils/security.js';

const router = Router();

// Seluruh endpoint di router ini wajib login JWT
router.use(authenticateJwt);

const adminWriteLimiter = createRateLimiter({ scope: 'admin-write', windowMs: 60 * 1000, max: 60 });
const overrideLimiter = createRateLimiter({ scope: 'admin-override-reschedule', windowMs: 5 * 60 * 1000, max: 20 });
const resendEmailLimiter = createRateLimiter({ scope: 'admin-resend-email', windowMs: 5 * 60 * 1000, max: 15 });
const importLimiter = createRateLimiter({ scope: 'admin-bulk-import', windowMs: 5 * 60 * 1000, max: 20 });

const VALID_ROLES = new Set([
  'SUPER_ADMIN',
  'MANAJEMEN',
  'KEUANGAN',
  'MARKETING',
  'CS_TICKETING',
  'LOKET_UTAMA',
  'SUB_LOKET',
  'SCANNER',
  'MEMBER'
]);

const STAFF_IMPORT_ROLES = new Set([
  'MANAJEMEN',
  'KEUANGAN',
  'MARKETING',
  'CS_TICKETING',
  'LOKET_UTAMA',
  'SUB_LOKET',
  'SCANNER'
]);

const MASKED_PII_ROLES = new Set(['MANAJEMEN', 'MARKETING']);
const REVENUE_ROLES = new Set(['SUPER_ADMIN', 'MANAJEMEN', 'KEUANGAN', 'MARKETING']);
const TICKET_TOKEN_ROLES = new Set(['SUPER_ADMIN', 'CS_TICKETING', 'LOKET_UTAMA', 'SUB_LOKET']);
const OFFICE_AND_CASHIER_ROLES = [
  'SUPER_ADMIN',
  'MANAJEMEN',
  'KEUANGAN',
  'MARKETING',
  'CS_TICKETING',
  'LOKET_UTAMA',
  'SUB_LOKET'
];

const MAX_IMPORT_ROWS = 250;

function toSlug(text) {
  return String(text || '')
    .toLowerCase()
    .trim()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '');
}

function maskEmail(email) {
  const s = String(email || '').trim();
  const at = s.indexOf('@');
  if (at <= 0) return '***';
  const local = s.slice(0, at);
  const domain = s.slice(at);
  return `${local.slice(0, Math.min(2, local.length))}***${domain}`;
}

function maskPhone(phone) {
  const s = String(phone || '').replace(/\s+/g, '');
  if (s.length <= 6) return '****';
  return `${s.slice(0, 4)}****${s.slice(-3)}`;
}

function formatPiiForRole(role, { email, phone }) {
  if (MASKED_PII_ROLES.has(role)) {
    return {
      email: maskEmail(email),
      phone: maskPhone(phone),
      is_masked: true
    };
  }
  return { email, phone, is_masked: false };
}

function parseBoolFlexible(val, fallback = true) {
  if (val === undefined || val === null || String(val).trim() === '') return fallback;
  const s = String(val).trim().toLowerCase();
  if (['true', '1', 'ya', 'yes', 'aktif', 'active'].includes(s)) return true;
  if (['false', '0', 'tidak', 'no', 'nonaktif', 'inactive'].includes(s)) return false;
  return fallback;
}

function parseNumberFlexible(val, fallback = NaN) {
  if (val === undefined || val === null || String(val).trim() === '') return fallback;
  const cleaned = String(val)
    .replace(/rp/gi, '')
    .replace(/\s+/g, '')
    .replace(/\./g, '')
    .replace(',', '.');
  const num = Number(cleaned);
  return Number.isFinite(num) ? num : fallback;
}

function normalizeDateFlexible(val) {
  if (!val) return '';
  const s = String(val).trim();
  if (/^\d{4}-\d{2}-\d{2}/.test(s)) return s.slice(0, 10);
  const dmy = s.match(/^(\d{1,2})[/-](\d{1,2})[/-](\d{4})$/);
  if (dmy) {
    return `${dmy[3]}-${String(dmy[2]).padStart(2, '0')}-${String(dmy[1]).padStart(2, '0')}`;
  }
  return formatDateOnly(s);
}

// ============================================================================
// 1. MASTER DATA — LOKASI
// ============================================================================
router.get('/locations', requireRoles('SUPER_ADMIN', 'MANAJEMEN', 'MARKETING'), async (_req, res) => {
  try {
    const result = await query(
      `SELECT l.*, COUNT(a.id)::int AS attractions_count
       FROM locations l
       LEFT JOIN attractions a ON a.location_id = l.id
       GROUP BY l.id
       ORDER BY l.name ASC`
    );
    return res.json({ locations: result.rows });
  } catch (err) {
    return sendServerError(res, err, 'ADMIN_LOCATIONS_LIST');
  }
});

router.post('/locations', requireRoles('SUPER_ADMIN'), adminWriteLimiter, async (req, res) => {
  try {
    const name = String(req.body?.name || '').trim();
    const slug = toSlug(req.body?.slug || name);
    const address = String(req.body?.address || '').trim();
    const description = req.body?.description ? String(req.body.description).trim() : null;

    if (name.length < 2 || name.length > 150) {
      return res.status(400).json({ error: 'Nama lokasi harus 2–150 karakter.' });
    }
    if (!slug) return res.status(400).json({ error: 'Slug lokasi tidak valid.' });
    if (address.length < 5) return res.status(400).json({ error: 'Alamat lokasi wajib diisi (minimal 5 karakter).' });

    const result = await query(
      `INSERT INTO locations (name, slug, address, description, is_active)
       VALUES ($1, $2, $3, $4, TRUE)
       RETURNING *`,
      [name, slug, address, description]
    );
    return res.status(201).json({ location: result.rows[0] });
  } catch (err) {
    if (err.code === '23505') return res.status(409).json({ error: 'Slug lokasi sudah digunakan.' });
    return sendServerError(res, err, 'ADMIN_LOCATIONS_CREATE');
  }
});

router.put('/locations/:id', requireRoles('SUPER_ADMIN'), adminWriteLimiter, async (req, res) => {
  try {
    const { id } = req.params;
    if (!isValidUuid(id)) return res.status(400).json({ error: 'ID lokasi tidak valid.' });

    const name = String(req.body?.name || '').trim();
    const slug = toSlug(req.body?.slug || name);
    const address = String(req.body?.address || '').trim();
    const description = req.body?.description ? String(req.body.description).trim() : null;
    const is_active = req.body?.is_active !== false;

    if (name.length < 2 || name.length > 150 || !slug || address.length < 5) {
      return res.status(400).json({ error: 'Data lokasi tidak lengkap atau tidak valid.' });
    }

    const result = await query(
      `UPDATE locations
       SET name = $1, slug = $2, address = $3, description = $4, is_active = $5
       WHERE id = $6
       RETURNING *`,
      [name, slug, address, description, is_active, id]
    );
    if (result.rowCount === 0) return res.status(404).json({ error: 'Lokasi tidak ditemukan.' });
    return res.json({ location: result.rows[0] });
  } catch (err) {
    if (err.code === '23505') return res.status(409).json({ error: 'Slug lokasi sudah digunakan.' });
    return sendServerError(res, err, 'ADMIN_LOCATIONS_UPDATE');
  }
});

router.delete('/locations/:id', requireRoles('SUPER_ADMIN'), adminWriteLimiter, async (req, res) => {
  try {
    const { id } = req.params;
    if (!isValidUuid(id)) return res.status(400).json({ error: 'ID lokasi tidak valid.' });

    const result = await query('UPDATE locations SET is_active = FALSE WHERE id = $1 RETURNING id, name', [id]);
    if (result.rowCount === 0) return res.status(404).json({ error: 'Lokasi tidak ditemukan.' });
    return res.json({ message: `Lokasi "${result.rows[0].name}" dinonaktifkan.` });
  } catch (err) {
    return sendServerError(res, err, 'ADMIN_LOCATIONS_DELETE');
  }
});

// ============================================================================
// 2. MASTER DATA — WAHANA
// ============================================================================
router.get('/attractions', requireRoles('SUPER_ADMIN', 'MANAJEMEN', 'MARKETING'), async (_req, res) => {
  try {
    const result = await query(
      `SELECT a.*, l.name AS location_name
       FROM attractions a
       JOIN locations l ON l.id = a.location_id
       ORDER BY l.name ASC, a.name ASC`
    );
    return res.json({ attractions: result.rows });
  } catch (err) {
    return sendServerError(res, err, 'ADMIN_ATTRACTIONS_LIST');
  }
});

router.post('/attractions', requireRoles('SUPER_ADMIN'), adminWriteLimiter, async (req, res) => {
  try {
    const location_id = String(req.body?.location_id || '').trim();
    const name = String(req.body?.name || '').trim();
    const base_price = Number(req.body?.base_price);

    if (!isValidUuid(location_id)) return res.status(400).json({ error: 'Lokasi tidak valid.' });
    if (name.length < 2 || name.length > 150) return res.status(400).json({ error: 'Nama wahana harus 2–150 karakter.' });
    if (!Number.isFinite(base_price) || base_price < 0 || base_price > 100000000) {
      return res.status(400).json({ error: 'Harga wahana tidak valid.' });
    }

    const result = await query(
      `INSERT INTO attractions (location_id, name, base_price, is_active)
       VALUES ($1, $2, $3, TRUE)
       RETURNING *`,
      [location_id, name, base_price]
    );
    return res.status(201).json({ attraction: result.rows[0] });
  } catch (err) {
    if (err.code === '23503') return res.status(400).json({ error: 'Lokasi tidak ditemukan.' });
    return sendServerError(res, err, 'ADMIN_ATTRACTIONS_CREATE');
  }
});

router.put('/attractions/:id', requireRoles('SUPER_ADMIN'), adminWriteLimiter, async (req, res) => {
  try {
    const { id } = req.params;
    if (!isValidUuid(id)) return res.status(400).json({ error: 'ID wahana tidak valid.' });

    const location_id = String(req.body?.location_id || '').trim();
    const name = String(req.body?.name || '').trim();
    const base_price = Number(req.body?.base_price);
    const is_active = req.body?.is_active !== false;

    if (!isValidUuid(location_id) || name.length < 2 || name.length > 150 || !Number.isFinite(base_price) || base_price < 0) {
      return res.status(400).json({ error: 'Data wahana tidak valid.' });
    }

    const result = await query(
      `UPDATE attractions
       SET location_id = $1, name = $2, base_price = $3, is_active = $4
       WHERE id = $5
       RETURNING *`,
      [location_id, name, base_price, is_active, id]
    );
    if (result.rowCount === 0) return res.status(404).json({ error: 'Wahana tidak ditemukan.' });
    return res.json({ attraction: result.rows[0] });
  } catch (err) {
    return sendServerError(res, err, 'ADMIN_ATTRACTIONS_UPDATE');
  }
});

router.delete('/attractions/:id', requireRoles('SUPER_ADMIN'), adminWriteLimiter, async (req, res) => {
  try {
    const { id } = req.params;
    if (!isValidUuid(id)) return res.status(400).json({ error: 'ID wahana tidak valid.' });

    const result = await query('UPDATE attractions SET is_active = FALSE WHERE id = $1 RETURNING id, name', [id]);
    if (result.rowCount === 0) return res.status(404).json({ error: 'Wahana tidak ditemukan.' });
    return res.json({ message: `Wahana "${result.rows[0].name}" dinonaktifkan.` });
  } catch (err) {
    return sendServerError(res, err, 'ADMIN_ATTRACTIONS_DELETE');
  }
});

// ============================================================================
// 3. MASTER DATA — PAKET BUNDLING
// ============================================================================
router.get('/packages', requireRoles('SUPER_ADMIN', 'MANAJEMEN', 'MARKETING'), async (_req, res) => {
  try {
    const result = await query(
      `SELECT p.*, COALESCE(
         json_agg(json_build_object('id', a.id, 'name', a.name, 'location_name', l.name))
         FILTER (WHERE a.id IS NOT NULL), '[]'
       ) AS attractions
       FROM ticket_packages p
       LEFT JOIN package_attractions pa ON pa.package_id = p.id
       LEFT JOIN attractions a ON a.id = pa.attraction_id
       LEFT JOIN locations l ON l.id = a.location_id
       GROUP BY p.id
       ORDER BY p.package_price ASC`
    );
    return res.json({ packages: result.rows });
  } catch (err) {
    return sendServerError(res, err, 'ADMIN_PACKAGES_LIST');
  }
});

router.post('/packages', requireRoles('SUPER_ADMIN'), adminWriteLimiter, async (req, res) => {
  const client = await pool.connect();
  let inTx = false;
  try {
    const name = String(req.body?.name || '').trim();
    const description = req.body?.description ? String(req.body.description).trim() : null;
    const package_price = Number(req.body?.package_price);
    const attraction_ids = Array.isArray(req.body?.attraction_ids) ? [...new Set(req.body.attraction_ids)] : [];

    if (name.length < 2 || name.length > 150) return res.status(400).json({ error: 'Nama paket harus 2–150 karakter.' });
    if (!Number.isFinite(package_price) || package_price < 0 || package_price > 100000000) {
      return res.status(400).json({ error: 'Harga paket tidak valid.' });
    }
    if (attraction_ids.length === 0 || !attraction_ids.every(isValidUuid)) {
      return res.status(400).json({ error: 'Pilih minimal 1 wahana valid untuk paket.' });
    }

    await client.query('BEGIN');
    inTx = true;

    const pkgRes = await client.query(
      `INSERT INTO ticket_packages (name, description, package_price, is_active)
       VALUES ($1, $2, $3, TRUE)
       RETURNING *`,
      [name, description, package_price]
    );
    const pkg = pkgRes.rows[0];

    for (const attrId of attraction_ids) {
      await client.query(
        'INSERT INTO package_attractions (package_id, attraction_id) VALUES ($1, $2) ON CONFLICT DO NOTHING',
        [pkg.id, attrId]
      );
    }

    await client.query('COMMIT');
    inTx = false;
    return res.status(201).json({ package: pkg });
  } catch (err) {
    if (inTx) await client.query('ROLLBACK');
    return sendServerError(res, err, 'ADMIN_PACKAGES_CREATE');
  } finally {
    client.release();
  }
});

router.put('/packages/:id', requireRoles('SUPER_ADMIN'), adminWriteLimiter, async (req, res) => {
  const client = await pool.connect();
  let inTx = false;
  try {
    const { id } = req.params;
    if (!isValidUuid(id)) return res.status(400).json({ error: 'ID paket tidak valid.' });

    const name = String(req.body?.name || '').trim();
    const description = req.body?.description ? String(req.body.description).trim() : null;
    const package_price = Number(req.body?.package_price);
    const is_active = req.body?.is_active !== false;
    const attraction_ids = Array.isArray(req.body?.attraction_ids) ? [...new Set(req.body.attraction_ids)] : null;

    if (name.length < 2 || name.length > 150 || !Number.isFinite(package_price) || package_price < 0) {
      return res.status(400).json({ error: 'Data paket tidak valid.' });
    }
    if (attraction_ids && (attraction_ids.length === 0 || !attraction_ids.every(isValidUuid))) {
      return res.status(400).json({ error: 'Daftar wahana paket tidak valid.' });
    }

    await client.query('BEGIN');
    inTx = true;

    const pkgRes = await client.query(
      `UPDATE ticket_packages
       SET name = $1, description = $2, package_price = $3, is_active = $4
       WHERE id = $5
       RETURNING *`,
      [name, description, package_price, is_active, id]
    );
    if (pkgRes.rowCount === 0) {
      await client.query('ROLLBACK');
      return res.status(404).json({ error: 'Paket tidak ditemukan.' });
    }

    if (attraction_ids) {
      await client.query('DELETE FROM package_attractions WHERE package_id = $1', [id]);
      for (const attrId of attraction_ids) {
        await client.query(
          'INSERT INTO package_attractions (package_id, attraction_id) VALUES ($1, $2) ON CONFLICT DO NOTHING',
          [id, attrId]
        );
      }
    }

    await client.query('COMMIT');
    inTx = false;
    return res.json({ package: pkgRes.rows[0] });
  } catch (err) {
    if (inTx) await client.query('ROLLBACK');
    return sendServerError(res, err, 'ADMIN_PACKAGES_UPDATE');
  } finally {
    client.release();
  }
});

router.delete('/packages/:id', requireRoles('SUPER_ADMIN'), adminWriteLimiter, async (req, res) => {
  try {
    const { id } = req.params;
    if (!isValidUuid(id)) return res.status(400).json({ error: 'ID paket tidak valid.' });

    const result = await query('UPDATE ticket_packages SET is_active = FALSE WHERE id = $1 RETURNING id, name', [id]);
    if (result.rowCount === 0) return res.status(404).json({ error: 'Paket tidak ditemukan.' });
    return res.json({ message: `Paket "${result.rows[0].name}" dinonaktifkan.` });
  } catch (err) {
    return sendServerError(res, err, 'ADMIN_PACKAGES_DELETE');
  }
});

// ============================================================================
// 4. MASTER DATA — PROMO (SUPER_ADMIN & MARKETING)
// ============================================================================
function normalizeMaxDiscount(discountType, rawVal) {
  if (discountType !== 'PERCENTAGE') return null;
  if (rawVal === undefined || rawVal === null || String(rawVal).trim() === '') return null;
  const num = Number(rawVal);
  if (!Number.isFinite(num) || num <= 0) return null;
  return num;
}

router.get('/promos', requireRoles('SUPER_ADMIN', 'MANAJEMEN', 'KEUANGAN', 'MARKETING'), async (_req, res) => {
  try {
    const result = await query(
      `SELECT id, code, title, discount_type, discount_value, max_discount, min_purchase,
              quota, quota AS usage_limit,
              used_count, used_count AS usage_count,
              TO_CHAR(valid_from, 'YYYY-MM-DD') AS valid_from,
              TO_CHAR(valid_until, 'YYYY-MM-DD') AS valid_until,
              is_active
       FROM promos
       ORDER BY valid_until DESC, code ASC`
    );
    return res.json({ promos: result.rows });
  } catch (err) {
    return sendServerError(res, err, 'ADMIN_PROMOS_LIST');
  }
});

router.post('/promos', requireRoles('SUPER_ADMIN', 'MARKETING'), adminWriteLimiter, async (req, res) => {
  try {
    const code = String(req.body?.code || '').trim().toUpperCase();
    const title = req.body?.title ? String(req.body.title).trim().slice(0, 150) : null;
    const discount_type = String(req.body?.discount_type || '').trim().toUpperCase();
    const discount_value = Number(req.body?.discount_value);
    const max_discount = normalizeMaxDiscount(discount_type, req.body?.max_discount);
    const min_purchase = Number(req.body?.min_purchase || 0);
    const quota = Number(req.body?.quota || 100);
    const valid_from = formatDateOnly(req.body?.valid_from);
    const valid_until = formatDateOnly(req.body?.valid_until);
    const is_active = req.body?.is_active !== false;

    if (!/^[A-Z0-9_-]{3,40}$/.test(code)) {
      return res.status(400).json({ error: 'Kode promo harus 3–40 karakter (huruf/angka/_/-).' });
    }
    if (!['PERCENTAGE', 'FIXED'].includes(discount_type)) {
      return res.status(400).json({ error: 'Tipe diskon harus PERCENTAGE atau FIXED.' });
    }
    if (!Number.isFinite(discount_value) || discount_value <= 0 || (discount_type === 'PERCENTAGE' && discount_value > 100)) {
      return res.status(400).json({ error: 'Nilai diskon tidak valid.' });
    }
    if (req.body?.max_discount !== undefined && req.body?.max_discount !== null && String(req.body.max_discount).trim() !== '' && Number(req.body.max_discount) < 0) {
      return res.status(400).json({ error: 'Maksimal potongan diskon tidak boleh negatif.' });
    }
    if (!Number.isFinite(min_purchase) || min_purchase < 0 || !Number.isInteger(quota) || quota < 1) {
      return res.status(400).json({ error: 'Minimal pembelian atau kuota promo tidak valid.' });
    }
    if (!isValidDateString(valid_from) || !isValidDateString(valid_until) || valid_until < valid_from) {
      return res.status(400).json({ error: 'Rentang tanggal berlaku promo tidak valid.' });
    }

    const result = await query(
      `INSERT INTO promos (code, title, discount_type, discount_value, max_discount, min_purchase, quota, valid_from, valid_until, is_active)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)
       RETURNING id, code, title, discount_type, discount_value, max_discount, min_purchase,
                 quota, quota AS usage_limit,
                 used_count, used_count AS usage_count,
                 TO_CHAR(valid_from, 'YYYY-MM-DD') AS valid_from,
                 TO_CHAR(valid_until, 'YYYY-MM-DD') AS valid_until,
                 is_active`,
      [code, title, discount_type, discount_value, max_discount, min_purchase, quota, valid_from, valid_until, is_active]
    );
    return res.status(201).json({ promo: result.rows[0] });
  } catch (err) {
    if (err.code === '23505') return res.status(409).json({ error: 'Kode promo sudah terdaftar.' });
    return sendServerError(res, err, 'ADMIN_PROMOS_CREATE');
  }
});

router.put('/promos/:id', requireRoles('SUPER_ADMIN', 'MARKETING'), adminWriteLimiter, async (req, res) => {
  try {
    const { id } = req.params;
    if (!isValidUuid(id)) return res.status(400).json({ error: 'ID promo tidak valid.' });

    const code = String(req.body?.code || '').trim().toUpperCase();
    const title = req.body?.title ? String(req.body.title).trim().slice(0, 150) : null;
    const discount_type = String(req.body?.discount_type || '').trim().toUpperCase();
    const discount_value = Number(req.body?.discount_value);
    const max_discount = normalizeMaxDiscount(discount_type, req.body?.max_discount);
    const min_purchase = Number(req.body?.min_purchase || 0);
    const quota = Number(req.body?.quota);
    const valid_from = formatDateOnly(req.body?.valid_from);
    const valid_until = formatDateOnly(req.body?.valid_until);
    const is_active = req.body?.is_active !== false;

    if (
      !/^[A-Z0-9_-]{3,40}$/.test(code) ||
      !['PERCENTAGE', 'FIXED'].includes(discount_type) ||
      !Number.isFinite(discount_value) ||
      discount_value <= 0 ||
      (discount_type === 'PERCENTAGE' && discount_value > 100) ||
      !Number.isFinite(min_purchase) ||
      min_purchase < 0 ||
      !Number.isInteger(quota) ||
      quota < 1 ||
      !isValidDateString(valid_from) ||
      !isValidDateString(valid_until) ||
      valid_until < valid_from
    ) {
      return res.status(400).json({ error: 'Data promo tidak valid.' });
    }
    if (req.body?.max_discount !== undefined && req.body?.max_discount !== null && String(req.body.max_discount).trim() !== '' && Number(req.body.max_discount) < 0) {
      return res.status(400).json({ error: 'Maksimal potongan diskon tidak boleh negatif.' });
    }

    const existingRes = await query('SELECT id, used_count FROM promos WHERE id = $1', [id]);
    if (existingRes.rowCount === 0) return res.status(404).json({ error: 'Promo tidak ditemukan.' });
    const currentUsed = Number(existingRes.rows[0].used_count || 0);
    if (quota < currentUsed) {
      return res.status(400).json({
        error: `Kuota tidak boleh lebih kecil dari jumlah yang sudah terpakai (${currentUsed}).`
      });
    }

    const result = await query(
      `UPDATE promos
       SET code = $1, title = $2, discount_type = $3, discount_value = $4, max_discount = $5,
           min_purchase = $6, quota = $7, valid_from = $8, valid_until = $9, is_active = $10
       WHERE id = $11
       RETURNING id, code, title, discount_type, discount_value, max_discount, min_purchase,
                 quota, quota AS usage_limit,
                 used_count, used_count AS usage_count,
                 TO_CHAR(valid_from, 'YYYY-MM-DD') AS valid_from,
                 TO_CHAR(valid_until, 'YYYY-MM-DD') AS valid_until,
                 is_active`,
      [code, title, discount_type, discount_value, max_discount, min_purchase, quota, valid_from, valid_until, is_active, id]
    );
    return res.json({ promo: result.rows[0] });
  } catch (err) {
    if (err.code === '23505') return res.status(409).json({ error: 'Kode promo sudah terdaftar.' });
    return sendServerError(res, err, 'ADMIN_PROMOS_UPDATE');
  }
});

router.delete('/promos/:id', requireRoles('SUPER_ADMIN', 'MARKETING'), adminWriteLimiter, async (req, res) => {
  try {
    const { id } = req.params;
    if (!isValidUuid(id)) return res.status(400).json({ error: 'ID promo tidak valid.' });

    const result = await query('UPDATE promos SET is_active = FALSE WHERE id = $1 RETURNING id, code', [id]);
    if (result.rowCount === 0) return res.status(404).json({ error: 'Promo tidak ditemukan.' });
    return res.json({ message: `Promo "${result.rows[0].code}" dinonaktifkan.` });
  } catch (err) {
    return sendServerError(res, err, 'ADMIN_PROMOS_DELETE');
  }
});

// ============================================================================
// 5. MANAJEMEN AKUN STAF & RBAC (SUPER_ADMIN — Murni Email, Tanpa Username)
// ============================================================================
function normalizeNik(raw) {
  if (raw === undefined || raw === null) return null;
  const s = String(raw).replace(/\s+/g, '').trim();
  return s ? s : null;
}

function isValidNik(nik) {
  if (!nik) return true; // opsional
  return /^\d{8,20}$/.test(nik);
}

router.get('/users', requireRoles('SUPER_ADMIN'), async (req, res) => {
  try {
    const roleFilter = String(req.query.role || '').trim().toUpperCase();
    const search = String(req.query.search || '').trim();
    const params = [];
    const conditions = [];

    if (roleFilter && VALID_ROLES.has(roleFilter)) {
      params.push(roleFilter);
      conditions.push(`role = $${params.length}`);
    } else if (String(req.query.scope || '').toUpperCase() === 'STAFF') {
      conditions.push("role <> 'MEMBER'");
    }

    if (req.query.is_active === 'true' || req.query.is_active === 'false') {
      params.push(req.query.is_active === 'true');
      conditions.push(`is_active = $${params.length}`);
    }

    if (search) {
      params.push(`%${search}%`);
      conditions.push(
        `(full_name ILIKE $${params.length}
          OR email ILIKE $${params.length}
          OR COALESCE(nik, '') ILIKE $${params.length}
          OR COALESCE(phone_number, '') ILIKE $${params.length}
          OR COALESCE(assigned_counter, '') ILIKE $${params.length})`
      );
    }

    const where = conditions.length ? `WHERE ${conditions.join(' AND ')}` : '';
    const result = await query(
      `SELECT id, full_name, email, phone_number, nik,
              TO_CHAR(birth_date, 'YYYY-MM-DD') AS birth_date,
              address, role, assigned_counter, is_active, created_at
       FROM users
       ${where}
       ORDER BY created_at DESC`,
      params
    );
    return res.json({ users: result.rows });
  } catch (err) {
    return sendServerError(res, err, 'ADMIN_USERS_LIST');
  }
});

router.post('/users', requireRoles('SUPER_ADMIN'), adminWriteLimiter, async (req, res) => {
  try {
    const full_name = String(req.body?.full_name || '').trim();
    const email = String(req.body?.email || '').trim().toLowerCase();
    const phone_number = String(req.body?.phone_number || '').trim();
    const nik = normalizeNik(req.body?.nik);
    const rawBirthDate = req.body?.birth_date ? String(req.body.birth_date).trim() : '';
    const birth_date = rawBirthDate ? formatDateOnly(rawBirthDate) : null;
    const address = req.body?.address ? String(req.body.address).trim().slice(0, 500) : null;
    const password = String(req.body?.password || '');
    const role = String(req.body?.role || '').trim().toUpperCase();
    const assigned_counter = req.body?.assigned_counter ? String(req.body.assigned_counter).trim().slice(0, 100) : null;

    if (full_name.length < 2 || full_name.length > 150) {
      return res.status(400).json({ error: 'Nama lengkap harus 2–150 karakter.' });
    }
    if (!isValidEmail(email)) return res.status(400).json({ error: 'Format email tidak valid.' });
    if (!isValidPhone(phone_number)) return res.status(400).json({ error: 'Format nomor WhatsApp tidak valid.' });
    if (!isValidNik(nik)) return res.status(400).json({ error: 'Format NIK tidak valid (hanya angka, 8–20 digit).' });
    if (birth_date && !isValidDateString(birth_date)) {
      return res.status(400).json({ error: 'Format tanggal lahir tidak valid (YYYY-MM-DD).' });
    }
    if (password.length < 8 || password.length > 72) {
      return res.status(400).json({ error: 'Kata sandi harus 8–72 karakter.' });
    }
    if (!VALID_ROLES.has(role)) return res.status(400).json({ error: 'Role tidak valid.' });

    const passwordHash = await bcrypt.hash(password, 10);
    const result = await query(
      `INSERT INTO users (full_name, email, password_hash, phone_number, nik, birth_date, address, role, assigned_counter, is_active)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, TRUE)
       RETURNING id, full_name, email, phone_number, nik,
                 TO_CHAR(birth_date, 'YYYY-MM-DD') AS birth_date,
                 address, role, assigned_counter, is_active, created_at`,
      [full_name, email, passwordHash, phone_number, nik, birth_date, address, role, assigned_counter]
    );
    return res.status(201).json({ user: result.rows[0] });
  } catch (err) {
    if (err.code === '23505') {
      const detail = String(err.constraint || err.detail || '').toLowerCase();
      if (detail.includes('nik')) return res.status(409).json({ error: 'NIK sudah terdaftar pada akun lain.' });
      return res.status(409).json({ error: 'Email sudah terdaftar.' });
    }
    return sendServerError(res, err, 'ADMIN_USERS_CREATE');
  }
});

router.put('/users/:id', requireRoles('SUPER_ADMIN'), adminWriteLimiter, async (req, res) => {
  try {
    const { id } = req.params;
    if (!isValidUuid(id)) return res.status(400).json({ error: 'ID pengguna tidak valid.' });

    const targetRes = await query('SELECT id, role FROM users WHERE id = $1', [id]);
    if (targetRes.rowCount === 0) return res.status(404).json({ error: 'Pengguna tidak ditemukan.' });
    const targetUser = targetRes.rows[0];

    const full_name = String(req.body?.full_name || '').trim();
    const phone_number = String(req.body?.phone_number || '').trim();
    const nik = normalizeNik(req.body?.nik);
    const rawBirthDate = req.body?.birth_date ? String(req.body.birth_date).trim() : '';
    const birth_date = rawBirthDate ? formatDateOnly(rawBirthDate) : null;
    const address = req.body?.address ? String(req.body.address).trim().slice(0, 500) : null;
    const role = String(req.body?.role || '').trim().toUpperCase();
    const assigned_counter = req.body?.assigned_counter ? String(req.body.assigned_counter).trim().slice(0, 100) : null;
    const is_active = req.body?.is_active !== false;
    const newPassword = String(req.body?.password || '');

    if (full_name.length < 2 || full_name.length > 150) {
      return res.status(400).json({ error: 'Nama lengkap harus 2–150 karakter.' });
    }
    if (!isValidPhone(phone_number)) {
      return res.status(400).json({ error: 'Format nomor WhatsApp tidak valid.' });
    }
    if (!isValidNik(nik)) {
      return res.status(400).json({ error: 'Format NIK tidak valid (hanya angka, 8–20 digit).' });
    }
    if (birth_date && !isValidDateString(birth_date)) {
      return res.status(400).json({ error: 'Format tanggal lahir tidak valid (YYYY-MM-DD).' });
    }
    if (!VALID_ROLES.has(role)) {
      return res.status(400).json({ error: 'Role tidak valid.' });
    }
    if (id === req.user.id && !is_active) {
      return res.status(403).json({ error: 'Anda tidak dapat menonaktifkan akun sendiri.' });
    }
    if (targetUser.role === 'SUPER_ADMIN' && !is_active) {
      return res.status(403).json({ error: 'Akun Super Admin tidak dapat dinonaktifkan.' });
    }
    if (id === req.user.id && role !== 'SUPER_ADMIN') {
      return res.status(403).json({ error: 'Anda tidak dapat menurunkan role akun Super Admin sendiri.' });
    }

    let result;
    if (newPassword) {
      if (newPassword.length < 8 || newPassword.length > 72) {
        return res.status(400).json({ error: 'Kata sandi baru harus 8–72 karakter.' });
      }
      const passwordHash = await bcrypt.hash(newPassword, 10);
      result = await query(
        `UPDATE users
         SET full_name = $1, phone_number = $2, nik = $3, birth_date = $4, address = $5,
             role = $6, assigned_counter = $7, is_active = $8, password_hash = $9
         WHERE id = $10
         RETURNING id, full_name, email, phone_number, nik,
                   TO_CHAR(birth_date, 'YYYY-MM-DD') AS birth_date,
                   address, role, assigned_counter, is_active, created_at`,
        [full_name, phone_number, nik, birth_date, address, role, assigned_counter, is_active, passwordHash, id]
      );
    } else {
      result = await query(
        `UPDATE users
         SET full_name = $1, phone_number = $2, nik = $3, birth_date = $4, address = $5,
             role = $6, assigned_counter = $7, is_active = $8
         WHERE id = $9
         RETURNING id, full_name, email, phone_number, nik,
                   TO_CHAR(birth_date, 'YYYY-MM-DD') AS birth_date,
                   address, role, assigned_counter, is_active, created_at`,
        [full_name, phone_number, nik, birth_date, address, role, assigned_counter, is_active, id]
      );
    }
    return res.json({ user: result.rows[0] });
  } catch (err) {
    if (err.code === '23505') {
      const detail = String(err.constraint || err.detail || '').toLowerCase();
      if (detail.includes('nik')) return res.status(409).json({ error: 'NIK sudah terdaftar pada akun lain.' });
      return res.status(409).json({ error: 'Email sudah terdaftar.' });
    }
    return sendServerError(res, err, 'ADMIN_USERS_UPDATE');
  }
});

// ============================================================================
// 6. DAFTAR TRANSAKSI & PESANAN
// ============================================================================
router.get(
  '/orders',
  requireRoles('SUPER_ADMIN', 'MANAJEMEN', 'KEUANGAN', 'CS_TICKETING', 'LOKET_UTAMA', 'SUB_LOKET'),
  async (req, res) => {
    try {
      const params = [];
      const conditions = [];

      if (req.user.role === 'LOKET_UTAMA' || req.user.role === 'SUB_LOKET') {
        params.push(req.user.role);
        conditions.push(`o.sales_channel = $${params.length}`);
      } else if (
        req.query.channel &&
        ['WEB', 'LOKET_UTAMA', 'SUB_LOKET'].includes(String(req.query.channel).toUpperCase())
      ) {
        params.push(String(req.query.channel).toUpperCase());
        conditions.push(`o.sales_channel = $${params.length}`);
      }

      if (
        req.query.payment_status &&
        ['PENDING', 'PAID', 'EXPIRED', 'FAILED'].includes(String(req.query.payment_status).toUpperCase())
      ) {
        params.push(String(req.query.payment_status).toUpperCase());
        conditions.push(`o.payment_status = $${params.length}`);
      }

      if (req.query.order_type && ['BUNDLING', 'CUSTOM'].includes(String(req.query.order_type).toUpperCase())) {
        params.push(String(req.query.order_type).toUpperCase());
        conditions.push(`o.order_type = $${params.length}`);
      }

      if (req.query.visit_date && isValidDateString(String(req.query.visit_date))) {
        params.push(String(req.query.visit_date));
        conditions.push(`o.visit_date = $${params.length}`);
      }

      if (req.query.date_from && isValidDateString(String(req.query.date_from))) {
        params.push(String(req.query.date_from));
        conditions.push(`o.visit_date >= $${params.length}`);
      }

      if (req.query.date_to && isValidDateString(String(req.query.date_to))) {
        params.push(String(req.query.date_to));
        conditions.push(`o.visit_date <= $${params.length}`);
      }

      const search = String(req.query.search || '').trim();
      if (search) {
        params.push(`%${search}%`);
        const idx = params.length;
        conditions.push(
          `(o.order_code ILIKE $${idx}
            OR o.customer_name ILIKE $${idx}
            OR o.customer_email ILIKE $${idx}
            OR o.customer_phone ILIKE $${idx}
            OR COALESCE(dt.ticket_code, '') ILIKE $${idx}
            OR EXISTS (
              SELECT 1 FROM ticket_units tu
              WHERE tu.ticket_id = dt.id AND tu.unit_code ILIKE $${idx}
            ))`
        );
      }

      const where = conditions.length ? `WHERE ${conditions.join(' AND ')}` : '';
      const limit = Math.min(500, Math.max(1, Number.parseInt(String(req.query.limit || '150'), 10) || 150));
      const offset = Math.max(0, Number.parseInt(String(req.query.offset || '0'), 10) || 0);

      params.push(limit);
      const limitIdx = params.length;
      params.push(offset);
      const offsetIdx = params.length;

      const result = await query(
        `SELECT o.id, o.order_code, o.user_id,
                CASE
                  WHEN u.role = 'SUPER_ADMIN' THEN 'SUPER_ADMIN'
                  WHEN o.user_id IS NOT NULL THEN 'MEMBER'
                  ELSE 'GUEST_BUYER'
                END AS customer_type,
                o.customer_name, o.customer_email, o.customer_phone,
                o.order_type, o.sales_channel, o.counter_name, o.pos_payment_method,
                cu.full_name AS cashier_name,
                p.code AS promo_code,
                TO_CHAR(o.visit_date, 'YYYY-MM-DD') AS visit_date,
                o.quantity, o.subtotal_amount, o.discount_amount, o.total_amount,
                o.payment_status, o.paid_at, o.created_at,
                dt.ticket_code, dt.ticket_status, dt.email_sent_at,
                TO_CHAR(dt.active_visit_date, 'YYYY-MM-DD') AS active_visit_date,
                COUNT(*) OVER()::int AS total_filtered
         FROM orders o
         LEFT JOIN users u ON u.id = o.user_id
         LEFT JOIN digital_tickets dt ON dt.order_id = o.id
         LEFT JOIN promos p ON p.id = o.promo_id
         LEFT JOIN users cu ON cu.id = o.created_by_user_id
         ${where}
         ORDER BY o.created_at DESC
         LIMIT $${limitIdx} OFFSET $${offsetIdx}`,
        params
      );

      const totalCount = result.rows[0]?.total_filtered || 0;
      const isMasked = MASKED_PII_ROLES.has(req.user.role);
      const orders = result.rows.map(({ total_filtered, ...row }) => {
        const pii = formatPiiForRole(req.user.role, {
          email: row.customer_email,
          phone: row.customer_phone
        });
        return {
          ...row,
          customer_email: pii.email,
          customer_phone: pii.phone,
          lookup_key: `order_code=${encodeURIComponent(row.order_code)}`
        };
      });

      return res.json({
        orders,
        total_count: totalCount,
        permissions: {
          is_masked: isMasked,
          can_resend_email: TICKET_TOKEN_ROLES.has(req.user.role),
          can_edit_units: TICKET_TOKEN_ROLES.has(req.user.role),
          can_override_reschedule: ['SUPER_ADMIN', 'CS_TICKETING', 'LOKET_UTAMA'].includes(req.user.role)
        }
      });
    } catch (err) {
      return sendServerError(res, err, 'ADMIN_ORDERS_LIST');
    }
  }
);

// ============================================================================
// 7. SEARCH TIKET (UNTUK PREVIEW OVERRIDE MANUAL) & DETAIL TIKET
// ============================================================================
router.get(
  '/tickets/search',
  requireRoles('SUPER_ADMIN', 'MANAJEMEN', 'KEUANGAN', 'CS_TICKETING', 'LOKET_UTAMA', 'SUB_LOKET'),
  async (req, res) => {
    try {
      const q = String(req.query.q || '').trim();
      if (!q || q.length < 2) {
        return res.status(400).json({ error: 'Masukkan minimal 2 karakter (kode tiket BD/CT, ORD, unit gelang, nama, atau email).' });
      }

      const result = await query(
        `SELECT dt.id AS ticket_id, dt.ticket_code, dt.ticket_status,
                TO_CHAR(dt.active_visit_date, 'YYYY-MM-DD') AS active_visit_date,
                o.order_code, o.customer_name, o.customer_email, o.customer_phone,
                o.order_type, o.sales_channel, o.quantity, o.total_amount, o.payment_status,
                o.pos_payment_method
         FROM digital_tickets dt
         JOIN orders o ON o.id = dt.order_id
         WHERE dt.ticket_code ILIKE $1
            OR o.order_code ILIKE $1
            OR o.customer_name ILIKE $1
            OR o.customer_email ILIKE $1
            OR EXISTS (
              SELECT 1 FROM ticket_units tu
              WHERE tu.ticket_id = dt.id AND tu.unit_code ILIKE $1
            )
         ORDER BY dt.created_at DESC
         LIMIT 50`,
        [`%${q}%`]
      );

      const tickets = result.rows.map((r) => {
        const pii = formatPiiForRole(req.user.role, {
          email: r.customer_email,
          phone: r.customer_phone
        });
        return {
          ...r,
          customer_email: pii.email,
          customer_phone: pii.phone
        };
      });

      return res.json({ tickets });
    } catch (err) {
      return sendServerError(res, err, 'ADMIN_TICKETS_SEARCH');
    }
  }
);

router.get(
  '/tickets/:code',
  requireRoles('SUPER_ADMIN', 'MANAJEMEN', 'KEUANGAN', 'CS_TICKETING', 'LOKET_UTAMA', 'SUB_LOKET'),
  async (req, res) => {
    try {
      const rawCode = String(req.params.code || '').trim().toUpperCase();
      if (!rawCode || rawCode.length < 4 || rawCode.length > 80) {
        return res.status(400).json({ error: 'Kode tiket / order / gelang tidak valid.' });
      }

      const tRes = await query(
        `SELECT dt.id, dt.ticket_code, dt.token_hash, dt.qr_encrypted_payload,
                dt.active_visit_date, dt.ticket_status, dt.pdf_storage_url, dt.email_sent_at, dt.created_at,
                o.id AS order_id, o.order_code, o.user_id, o.customer_name, o.customer_email, o.customer_phone,
                o.order_type, o.sales_channel, o.counter_name, o.pos_payment_method,
                o.quantity, o.subtotal_amount, o.discount_amount, o.total_amount, o.payment_status, o.paid_at,
                TO_CHAR(o.visit_date, 'YYYY-MM-DD') AS original_visit_date
         FROM digital_tickets dt
         JOIN orders o ON o.id = dt.order_id
         WHERE UPPER(dt.ticket_code) = $1
            OR UPPER(o.order_code) = $1
            OR EXISTS (
              SELECT 1 FROM ticket_units tu WHERE tu.ticket_id = dt.id AND UPPER(tu.unit_code) = $1
            )
         LIMIT 1`,
        [rawCode]
      );
      if (tRes.rowCount === 0) {
        return res.status(404).json({ error: 'Tiket tidak ditemukan.' });
      }
      const row = tRes.rows[0];

      const [quotasRes, unitsRes, usagesRes, reschedulesRes, scansRes] = await Promise.all([
        query(
          `SELECT taq.attraction_id, taq.total_pax, taq.used_pax, taq.usage_status, taq.last_scanned_at,
                  a.name AS attraction_name, l.name AS location_name
           FROM ticket_attraction_quotas taq
           JOIN attractions a ON a.id = taq.attraction_id
           JOIN locations l ON l.id = a.location_id
           WHERE taq.ticket_id = $1
           ORDER BY l.name, a.name`,
          [row.id]
        ),
        query(
          `SELECT id, unit_number, unit_code, holder_name, created_at
           FROM ticket_units
           WHERE ticket_id = $1
           ORDER BY unit_number ASC`,
          [row.id]
        ),
        query(
          `SELECT uau.unit_id, uau.usage_status, uau.scanned_at,
                  a.name AS attraction_name, l.name AS location_name
           FROM unit_attraction_usages uau
           JOIN ticket_units tu ON tu.id = uau.unit_id
           JOIN attractions a ON a.id = uau.attraction_id
           JOIN locations l ON l.id = a.location_id
           WHERE tu.ticket_id = $1
           ORDER BY l.name, a.name`,
          [row.id]
        ),
        query(
          `SELECT rr.id, TO_CHAR(rr.old_visit_date, 'YYYY-MM-DD') AS old_visit_date,
                  TO_CHAR(rr.new_visit_date, 'YYYY-MM-DD') AS new_visit_date,
                  rr.reason, rr.status, rr.requested_at, rr.processed_note, rr.processed_at,
                  pu.full_name AS processed_by_name
           FROM reschedule_requests rr
           LEFT JOIN users pu ON pu.id = rr.processed_by_user_id
           WHERE rr.ticket_id = $1
           ORDER BY rr.requested_at DESC`,
          [row.id]
        ),
        query(
          `SELECT sl.id, sl.scan_result, sl.notes, sl.scanned_at,
                  tu.unit_code, tu.holder_name,
                  a.name AS attraction_name, l.name AS location_name, u.full_name AS scanner_name
           FROM scan_logs sl
           LEFT JOIN ticket_units tu ON tu.id = sl.unit_id
           JOIN attractions a ON a.id = sl.attraction_id
           JOIN locations l ON l.id = a.location_id
           LEFT JOIN users u ON u.id = sl.scanner_user_id
           WHERE sl.ticket_id = $1
           ORDER BY sl.scanned_at DESC`,
          [row.id]
        )
      ]);

      const usagesByUnit = new Map();
      for (const u of usagesRes.rows) {
        if (!usagesByUnit.has(u.unit_id)) usagesByUnit.set(u.unit_id, []);
        usagesByUnit.get(u.unit_id).push({
          attraction_name: u.attraction_name,
          location_name: u.location_name,
          usage_status: u.usage_status,
          scanned_at: u.scanned_at
        });
      }

      const units = await Promise.all(
        unitsRes.rows.map(async (u) => ({
          id: u.id,
          unit_number: u.unit_number,
          unit_code: u.unit_code,
          holder_name: u.holder_name,
          created_at: u.created_at,
          qr_image_url: await QRCode.toDataURL(u.unit_code, { width: 180, margin: 1 }),
          attractions: usagesByUnit.get(u.id) || []
        }))
      );

      const canAccessToken = TICKET_TOKEN_ROLES.has(req.user.role);
      const pii = formatPiiForRole(req.user.role, {
        email: row.customer_email,
        phone: row.customer_phone
      });
      const qrMasterImageUrl = canAccessToken
        ? await QRCode.toDataURL(row.qr_encrypted_payload, { width: 200, margin: 1 })
        : null;

      return res.json({
        order: {
          id: row.order_id,
          order_code: row.order_code,
          user_id: row.user_id,
          customer_type: row.user_id ? 'MEMBER' : 'GUEST_BUYER',
          customer_name: row.customer_name,
          customer_email: pii.email,
          customer_phone: pii.phone,
          order_type: row.order_type,
          sales_channel: row.sales_channel,
          counter_name: row.counter_name,
          pos_payment_method: row.pos_payment_method,
          original_visit_date: row.original_visit_date,
          quantity: row.quantity,
          subtotal_amount: row.subtotal_amount,
          discount_amount: row.discount_amount,
          total_amount: row.total_amount,
          payment_status: row.payment_status,
          paid_at: row.paid_at
        },
        ticket: {
          id: row.id,
          ticket_code: row.ticket_code,
          active_visit_date: formatDateOnly(row.active_visit_date),
          ticket_status: row.ticket_status,
          email_sent_at: row.email_sent_at,
          created_at: row.created_at,
          ticket_token: canAccessToken ? row.qr_encrypted_payload : null,
          pdf_url: canAccessToken ? `/api/tickets/pdf/${encodeURIComponent(row.qr_encrypted_payload)}` : null,
          ticket_url: canAccessToken ? `/ticket?token=${encodeURIComponent(row.qr_encrypted_payload)}` : null
        },
        qr_master_image_url: qrMasterImageUrl,
        units,
        quotas: quotasRes.rows,
        reschedules: reschedulesRes.rows,
        scan_logs: scansRes.rows,
        permissions: {
          is_masked: pii.is_masked,
          can_edit_units: canAccessToken,
          can_resend_email: canAccessToken,
          can_print_wristband: canAccessToken
        }
      });
    } catch (err) {
      return sendServerError(res, err, 'ADMIN_TICKET_DETAIL');
    }
  }
);

router.patch(
  '/tickets/:ticketCode/units/:unitId',
  requireRoles('SUPER_ADMIN', 'CS_TICKETING', 'LOKET_UTAMA', 'SUB_LOKET'),
  adminWriteLimiter,
  async (req, res) => {
    try {
      const ticketCode = String(req.params.ticketCode || '').trim().toUpperCase();
      const { unitId } = req.params;
      if (!isValidUuid(unitId)) return res.status(400).json({ error: 'ID unit peserta tidak valid.' });

      const cleanHolderName = String(req.body?.holder_name || '').trim();
      if (cleanHolderName.length < 2 || cleanHolderName.length > 100) {
        return res.status(400).json({ error: 'Nama peserta harus 2–100 karakter.' });
      }

      const tRes = await query(
        'SELECT id, ticket_code, token_hash FROM digital_tickets WHERE UPPER(ticket_code) = $1',
        [ticketCode]
      );
      if (tRes.rowCount === 0) return res.status(404).json({ error: 'Tiket tidak ditemukan.' });

      const updateRes = await query(
        `UPDATE ticket_units
         SET holder_name = $1
         WHERE id = $2 AND ticket_id = $3
         RETURNING id, unit_number, unit_code, holder_name`,
        [cleanHolderName, unitId, tRes.rows[0].id]
      );
      if (updateRes.rowCount === 0) return res.status(404).json({ error: 'Unit gelang tidak ditemukan pada tiket ini.' });

      broadcastSse(`ticket:${tRes.rows[0].token_hash}`, 'units_updated', {
        unit_id: updateRes.rows[0].id,
        holder_name: updateRes.rows[0].holder_name
      });

      return res.json({
        message: `Nama pemegang gelang ${updateRes.rows[0].unit_code} berhasil diperbarui.`,
        unit: updateRes.rows[0]
      });
    } catch (err) {
      return sendServerError(res, err, 'ADMIN_UNIT_UPDATE');
    }
  }
);

router.post(
  '/tickets/:ticketCode/resend-email',
  requireRoles('SUPER_ADMIN', 'CS_TICKETING', 'LOKET_UTAMA', 'SUB_LOKET'),
  resendEmailLimiter,
  async (req, res) => {
    try {
      const ticketCode = String(req.params.ticketCode || '').trim().toUpperCase();
      const tRes = await query(
        `SELECT dt.id, dt.ticket_code, dt.qr_encrypted_payload, dt.active_visit_date,
                o.order_code, o.customer_name, o.customer_email, o.order_type, o.payment_status
         FROM digital_tickets dt
         JOIN orders o ON o.id = dt.order_id
         WHERE UPPER(dt.ticket_code) = $1`,
        [ticketCode]
      );
      if (tRes.rowCount === 0) return res.status(404).json({ error: 'Tiket tidak ditemukan.' });
      const t = tRes.rows[0];
      if (t.payment_status !== 'PAID') {
        return res.status(400).json({ error: 'Email e-tiket hanya dapat dikirim untuk pesanan berstatus PAID.' });
      }

      const quotasRes = await query(
        `SELECT taq.total_pax, a.name AS attraction_name, l.name AS location_name
         FROM ticket_attraction_quotas taq
         JOIN attractions a ON a.id = taq.attraction_id
         JOIN locations l ON l.id = a.location_id
         WHERE taq.ticket_id = $1
         ORDER BY l.name, a.name`,
        [t.id]
      );

      const frontendUrl = process.env.FRONTEND_URL || (process.env.NODE_ENV === 'production' ? 'https://wisataterusan.adriandev.my.id' : 'http://localhost:3000');
      const visitDateStr = formatDateOnly(t.active_visit_date);
      const tokenizedUrl = `${frontendUrl}/ticket?token=${encodeURIComponent(t.qr_encrypted_payload)}`;

      const pdf = await generateEticketPdf({
        ticketCode: t.ticket_code,
        customerName: t.customer_name,
        visitDate: visitDateStr,
        qrPayload: t.qr_encrypted_payload,
        attractions: quotasRes.rows,
        tokenizedUrl,
        orderType: t.order_type
      });

      await sendBrevoEmail({
        toEmail: t.customer_email,
        toName: t.customer_name,
        subject: `[Kirim Ulang] E-Tiket Wisata Terusan Anda (${t.ticket_code})`,
        htmlContent: `<h3>E-Tiket Wisata Terusan Anda</h3>
          <p>Halo <b>${escapeHtml(t.customer_name)}</b>, berikut salinan E-Tiket untuk pesanan <b>${escapeHtml(t.order_code)}</b> (${escapeHtml(t.ticket_code)}).</p>
          <p>Tanggal Kunjungan Aktif: <b>${escapeHtml(visitDateStr)}</b></p>
          <p><a href="${escapeHtml(tokenizedUrl)}" style="display:inline-block;padding:10px 18px;background:#0F4C5C;color:#fff;text-decoration:none;border-radius:6px;">Buka E-Tiket Interaktif</a></p>
          <p>File E-Tiket PDF (format termal 80 mm) juga terlampir pada email ini.</p>`,
        attachmentBase64: pdf.base64,
        attachmentName: `${t.ticket_code}.pdf`
      });

      await query('UPDATE digital_tickets SET email_sent_at = NOW() WHERE id = $1', [t.id]);

      return res.json({
        message: `E-Tiket ${t.ticket_code} berhasil dikirim ulang ke ${t.customer_email}.`
      });
    } catch (err) {
      return sendServerError(res, err, 'ADMIN_RESEND_EMAIL');
    }
  }
);

// ============================================================================
// 8. PUSAT PENGUNJUNG — MASTER PELANGGAN, SEARCH, DETAIL/EDIT & TIMELINE RIWAYAT
// ============================================================================
router.get('/customers/search', requireRoles(...OFFICE_AND_CASHIER_ROLES), async (req, res) => {
  try {
    const emailQ = String(req.query.email || '').trim();
    const nameQ = String(req.query.name || '').trim();
    const generalQ = String(req.query.q || '').trim();

    if (!emailQ && !nameQ && !generalQ) {
      return res.status(400).json({ error: 'Isi minimal Email atau Nama Lengkap untuk mencari pelanggan.' });
    }

    const params = [];
    const userConds = [];
    const guestConds = [];

    if (emailQ) {
      params.push(`%${emailQ}%`);
      const idx = params.length;
      userConds.push(`u.email ILIKE $${idx}`);
      guestConds.push(`o.customer_email ILIKE $${idx}`);
    }
    if (nameQ) {
      params.push(`%${nameQ}%`);
      const idx = params.length;
      userConds.push(`u.full_name ILIKE $${idx}`);
      guestConds.push(`o.customer_name ILIKE $${idx}`);
    }
    if (generalQ) {
      params.push(`%${generalQ}%`);
      const idx = params.length;
      userConds.push(`(u.full_name ILIKE $${idx} OR u.email ILIKE $${idx} OR COALESCE(u.phone_number, '') ILIKE $${idx})`);
      guestConds.push(`(o.customer_name ILIKE $${idx} OR o.customer_email ILIKE $${idx} OR COALESCE(o.customer_phone, '') ILIKE $${idx})`);
    }

    const result = await query(
      `WITH user_matches AS (
         SELECT u.id AS user_id,
                u.role::text AS customer_type,
                u.full_name,
                LOWER(u.email) AS email,
                u.phone_number,
                u.is_active,
                (SELECT o2.order_code FROM orders o2 WHERE o2.user_id = u.id ORDER BY o2.created_at DESC LIMIT 1) AS latest_order_code,
                (SELECT COUNT(*)::int FROM orders o2 WHERE o2.user_id = u.id) AS total_orders
         FROM users u
         WHERE (${userConds.join(' AND ')})
           AND (u.role = 'MEMBER' OR EXISTS (SELECT 1 FROM orders o2 WHERE o2.user_id = u.id))
       ),
       guest_matches AS (
         SELECT NULL::uuid AS user_id,
                'GUEST_BUYER'::text AS customer_type,
                (ARRAY_AGG(o.customer_name ORDER BY o.created_at DESC))[1] AS full_name,
                LOWER(o.customer_email) AS email,
                (ARRAY_AGG(o.customer_phone ORDER BY o.created_at DESC))[1] AS phone_number,
                TRUE AS is_active,
                (ARRAY_AGG(o.order_code ORDER BY o.created_at DESC))[1] AS latest_order_code,
                COUNT(*)::int AS total_orders
         FROM orders o
         WHERE o.user_id IS NULL AND (${guestConds.join(' AND ')})
         GROUP BY LOWER(o.customer_email)
       )
       SELECT * FROM user_matches
       UNION ALL
       SELECT * FROM guest_matches
       ORDER BY total_orders DESC, full_name ASC
       LIMIT 50`,
      params
    );

    const isMasked = MASKED_PII_ROLES.has(req.user.role);
    const customers = result.rows.map((r) => {
      const pii = formatPiiForRole(req.user.role, { email: r.email, phone: r.phone_number });
      return {
        ...r,
        email: pii.email,
        phone_number: pii.phone,
        raw_lookup_param: r.latest_order_code
          ? `order_code=${encodeURIComponent(r.latest_order_code)}`
          : !isMasked
            ? `email=${encodeURIComponent(r.email)}`
            : `user_id=${encodeURIComponent(r.user_id || '')}`
      };
    });

    return res.json({ customers });
  } catch (err) {
    return sendServerError(res, err, 'ADMIN_CUSTOMERS_SEARCH');
  }
});

router.get('/customers/detail', requireRoles(...OFFICE_AND_CASHIER_ROLES), async (req, res) => {
  try {
    const userId = String(req.query.user_id || '').trim();
    const email = String(req.query.email || '').trim().toLowerCase();
    const orderCode = String(req.query.order_code || '').trim().toUpperCase();

    if (!userId && !email && !orderCode) {
      return res.status(400).json({ error: 'Sertakan user_id, email, atau order_code.' });
    }

    let targetUser = null;
    let targetEmail = email;

    if (orderCode) {
      const oRes = await query(
        'SELECT user_id, LOWER(customer_email) AS email FROM orders WHERE UPPER(order_code) = $1 LIMIT 1',
        [orderCode]
      );
      if (oRes.rowCount === 0) return res.status(404).json({ error: 'Data pesanan tidak ditemukan.' });
      if (oRes.rows[0].user_id) {
        const uRes = await query(
          'SELECT id, full_name, LOWER(email) AS email, phone_number, role, is_active, created_at FROM users WHERE id = $1',
          [oRes.rows[0].user_id]
        );
        targetUser = uRes.rows[0] || null;
      }
      targetEmail = targetUser?.email || oRes.rows[0].email;
    } else if (userId) {
      if (!isValidUuid(userId)) return res.status(400).json({ error: 'user_id tidak valid.' });
      const uRes = await query(
        'SELECT id, full_name, LOWER(email) AS email, phone_number, role, is_active, created_at FROM users WHERE id = $1',
        [userId]
      );
      if (uRes.rowCount === 0) return res.status(404).json({ error: 'Akun pengguna tidak ditemukan.' });
      targetUser = uRes.rows[0];
      targetEmail = targetUser.email;
    } else if (email) {
      const uRes = await query(
        'SELECT id, full_name, LOWER(email) AS email, phone_number, role, is_active, created_at FROM users WHERE LOWER(email) = $1 LIMIT 1',
        [email]
      );
      targetUser = uRes.rows[0] || null;
    }

    if (targetUser) {
      const statRes = await query(
        `SELECT COUNT(*) FILTER (WHERE payment_status = 'PAID')::int AS total_orders_paid,
                COALESCE(SUM(quantity) FILTER (WHERE payment_status = 'PAID'), 0)::int AS total_pax,
                TO_CHAR(MAX(visit_date) FILTER (WHERE payment_status = 'PAID'), 'YYYY-MM-DD') AS last_visit_date
         FROM orders WHERE user_id = $1`,
        [targetUser.id]
      );
      const pii = formatPiiForRole(req.user.role, { email: targetUser.email, phone: targetUser.phone_number });
      return res.json({
        customer: {
          customer_type: targetUser.role,
          user_id: targetUser.id,
          full_name: targetUser.full_name,
          email: pii.email,
          phone_number: pii.phone,
          is_active: targetUser.is_active,
          registered_at: targetUser.created_at,
          ...statRes.rows[0]
        },
        can_edit: req.user.role === 'SUPER_ADMIN'
      });
    }

    const gRes = await query(
      `SELECT (ARRAY_AGG(customer_name ORDER BY created_at DESC))[1] AS full_name,
              LOWER(customer_email) AS email,
              (ARRAY_AGG(customer_phone ORDER BY created_at DESC))[1] AS phone_number,
              MIN(created_at) AS registered_at,
              COUNT(*) FILTER (WHERE payment_status = 'PAID')::int AS total_orders_paid,
              COALESCE(SUM(quantity) FILTER (WHERE payment_status = 'PAID'), 0)::int AS total_pax,
              TO_CHAR(MAX(visit_date) FILTER (WHERE payment_status = 'PAID'), 'YYYY-MM-DD') AS last_visit_date
       FROM orders
       WHERE user_id IS NULL AND LOWER(customer_email) = $1
       GROUP BY LOWER(customer_email)`,
      [targetEmail]
    );
    if (gRes.rowCount === 0) return res.status(404).json({ error: 'Pelanggan tidak ditemukan.' });
    const g = gRes.rows[0];
    const pii = formatPiiForRole(req.user.role, { email: g.email, phone: g.phone_number });
    return res.json({
      customer: {
        customer_type: 'GUEST_BUYER',
        user_id: null,
        full_name: g.full_name,
        email: pii.email,
        phone_number: pii.phone,
        is_active: true,
        registered_at: g.registered_at,
        total_orders_paid: g.total_orders_paid,
        total_pax: g.total_pax,
        last_visit_date: g.last_visit_date
      },
      can_edit: req.user.role === 'SUPER_ADMIN'
    });
  } catch (err) {
    return sendServerError(res, err, 'ADMIN_CUSTOMER_DETAIL');
  }
});

router.put('/customers/update', requireRoles('SUPER_ADMIN'), adminWriteLimiter, async (req, res) => {
  try {
    const userId = String(req.body?.user_id || '').trim();
    const oldEmail = String(req.body?.old_email || '').trim().toLowerCase();
    const full_name = String(req.body?.full_name || '').trim();
    const email = String(req.body?.email || '').trim().toLowerCase();
    const phone_number = String(req.body?.phone_number || '').trim();
    const is_active = req.body?.is_active !== false;

    if (full_name.length < 2 || full_name.length > 150) {
      return res.status(400).json({ error: 'Nama lengkap harus 2–150 karakter.' });
    }
    if (!isValidEmail(email)) return res.status(400).json({ error: 'Format email tidak valid.' });
    if (!isValidPhone(phone_number)) return res.status(400).json({ error: 'Format nomor HP/WA tidak valid.' });

    if (userId && isValidUuid(userId)) {
      const updated = await query(
        `UPDATE users
         SET full_name = $1, email = $2, phone_number = $3, is_active = $4
         WHERE id = $5
         RETURNING id, full_name, email, phone_number, role, is_active`,
        [full_name, email, phone_number, is_active, userId]
      );
      if (updated.rowCount === 0) return res.status(404).json({ error: 'Akun pengguna tidak ditemukan.' });
      return res.json({ message: 'Data pelanggan berhasil diperbarui.', customer: updated.rows[0] });
    }

    if (!oldEmail) return res.status(400).json({ error: 'Email lama wajib dikirim untuk memperbarui data guest.' });
    const updatedGuest = await query(
      `UPDATE orders
       SET customer_name = $1, customer_email = $2, customer_phone = $3
       WHERE user_id IS NULL AND LOWER(customer_email) = $4`,
      [full_name, email, phone_number, oldEmail]
    );
    if (updatedGuest.rowCount === 0) return res.status(404).json({ error: 'Data guest tidak ditemukan.' });
    return res.json({
      message: `Data guest berhasil diperbarui (${updatedGuest.rowCount} riwayat pesanan tersinkron).`,
      customer: { full_name, email, phone_number, customer_type: 'GUEST_BUYER', is_active: true }
    });
  } catch (err) {
    if (err.code === '23505') return res.status(409).json({ error: 'Email sudah digunakan oleh akun lain.' });
    return sendServerError(res, err, 'ADMIN_CUSTOMER_UPDATE');
  }
});

router.get('/customers', requireRoles(...OFFICE_AND_CASHIER_ROLES), async (req, res) => {
  try {
    const todayWib = getTodayWib();
    const isCashier = req.user.role === 'LOKET_UTAMA' || req.user.role === 'SUB_LOKET';
    const canViewRevenue = REVENUE_ROLES.has(req.user.role);
    const params = [todayWib];
    let channelFilterSql = '';

    if (isCashier) {
      params.push(req.user.role);
      channelFilterSql = `AND o.sales_channel = $${params.length}`;
    }

    const outerConds = [];
    const typeFilter = String(req.query.type || 'ALL').trim().toUpperCase();
    if (typeFilter === 'MEMBER' || typeFilter === 'GUEST_BUYER') {
      params.push(typeFilter);
      outerConds.push(`c.customer_type = $${params.length}`);
    }

    const search = String(req.query.search || '').trim();
    if (search) {
      params.push(`%${search}%`);
      const idx = params.length;
      outerConds.push(`(c.full_name ILIKE $${idx} OR c.email ILIKE $${idx} OR COALESCE(c.phone_number, '') ILIKE $${idx})`);
    }

    const dateFrom = req.query.date_from ? formatDateOnly(req.query.date_from) : '';
    if (dateFrom && isValidDateString(dateFrom)) {
      params.push(dateFrom);
      outerConds.push(`c.last_visit_date >= $${params.length}::date`);
    }

    const dateTo = req.query.date_to ? formatDateOnly(req.query.date_to) : '';
    if (dateTo && isValidDateString(dateTo)) {
      params.push(dateTo);
      outerConds.push(`c.last_visit_date <= $${params.length}::date`);
    }

    if (String(req.query.repeat_only || '').toLowerCase() === 'true') {
      outerConds.push('c.total_orders_paid >= 2');
    }

    const outerWhere = outerConds.length ? `WHERE ${outerConds.join(' AND ')}` : '';
    const page = Math.max(1, Number.parseInt(String(req.query.page || '1'), 10) || 1);
    const limitParam = String(req.query.limit || '50').toLowerCase();
    const limit = limitParam === 'all' ? 5000 : Math.min(500, Math.max(1, Number.parseInt(limitParam, 10) || 50));
    const offset = (page - 1) * limit;

    params.push(limit);
    const limitIdx = params.length;
    params.push(offset);
    const offsetIdx = params.length;

    const joinType = isCashier ? 'INNER JOIN' : 'LEFT JOIN';

    const cteSql = `
      WITH member_orders AS (
        SELECT o.user_id,
               COUNT(*) FILTER (WHERE o.payment_status = 'PAID')::int AS total_orders_paid,
               COUNT(*)::int AS total_orders_all,
               COALESCE(SUM(o.quantity) FILTER (WHERE o.payment_status = 'PAID'), 0)::int AS total_pax,
               COALESCE(SUM(o.total_amount) FILTER (WHERE o.payment_status = 'PAID'), 0)::numeric AS total_spent,
               MAX(o.visit_date) FILTER (WHERE o.payment_status = 'PAID') AS last_visit_date,
               MAX(o.created_at) AS last_order_at,
               (ARRAY_AGG(o.order_code ORDER BY o.created_at DESC))[1] AS latest_order_code,
               COUNT(*) FILTER (
                 WHERE o.payment_status = 'PAID' AND dt.ticket_status = 'ACTIVE' AND dt.active_visit_date < $1::date
               )::int AS total_no_show
        FROM orders o
        LEFT JOIN digital_tickets dt ON dt.order_id = o.id
        WHERE o.user_id IS NOT NULL ${channelFilterSql}
        GROUP BY o.user_id
      ),
      member_reschedules AS (
        SELECT o.user_id, COUNT(rr.id)::int AS total_reschedules
        FROM reschedule_requests rr
        JOIN digital_tickets dt ON dt.id = rr.ticket_id
        JOIN orders o ON o.id = dt.order_id
        WHERE o.user_id IS NOT NULL ${channelFilterSql}
        GROUP BY o.user_id
      ),
      members_cte AS (
        SELECT ('member:' || u.id::text) AS customer_key,
               CASE WHEN u.role = 'MEMBER' THEN 'MEMBER'::text ELSE u.role::text END AS customer_type,
               u.id AS user_id,
               u.full_name,
               LOWER(u.email) AS email,
               u.phone_number,
               u.is_active,
               u.created_at AS registered_at,
               COALESCE(mo.total_orders_paid, 0)::int AS total_orders_paid,
               COALESCE(mo.total_orders_all, 0)::int AS total_orders_all,
               COALESCE(mo.total_pax, 0)::int AS total_pax,
               COALESCE(mo.total_spent, 0)::numeric AS total_spent,
               COALESCE(mr.total_reschedules, 0)::int AS total_reschedules,
               COALESCE(mo.total_no_show, 0)::int AS total_no_show,
               mo.last_visit_date,
               COALESCE(mo.last_order_at, u.created_at) AS sort_time,
               mo.latest_order_code
        FROM users u
        ${joinType} member_orders mo ON mo.user_id = u.id
        LEFT JOIN member_reschedules mr ON mr.user_id = u.id
        WHERE u.role = 'MEMBER' OR mo.user_id IS NOT NULL
      ),
      guest_reschedules AS (
        SELECT LOWER(o.customer_email) AS email_key, COUNT(rr.id)::int AS total_reschedules
        FROM reschedule_requests rr
        JOIN digital_tickets dt ON dt.id = rr.ticket_id
        JOIN orders o ON o.id = dt.order_id
        WHERE o.user_id IS NULL ${channelFilterSql}
        GROUP BY LOWER(o.customer_email)
      ),
      guests_cte AS (
        SELECT ('guest:' || LOWER(o.customer_email)) AS customer_key,
               'GUEST_BUYER'::text AS customer_type,
               NULL::uuid AS user_id,
               (ARRAY_AGG(o.customer_name ORDER BY o.created_at DESC))[1] AS full_name,
               LOWER(o.customer_email) AS email,
               (ARRAY_AGG(o.customer_phone ORDER BY o.created_at DESC))[1] AS phone_number,
               TRUE AS is_active,
               MIN(o.created_at) AS registered_at,
               COUNT(*) FILTER (WHERE o.payment_status = 'PAID')::int AS total_orders_paid,
               COUNT(*)::int AS total_orders_all,
               COALESCE(SUM(o.quantity) FILTER (WHERE o.payment_status = 'PAID'), 0)::int AS total_pax,
               COALESCE(SUM(o.total_amount) FILTER (WHERE o.payment_status = 'PAID'), 0)::numeric AS total_spent,
               COALESCE(MAX(gr.total_reschedules), 0)::int AS total_reschedules,
               COUNT(*) FILTER (
                 WHERE o.payment_status = 'PAID' AND dt.ticket_status = 'ACTIVE' AND dt.active_visit_date < $1::date
               )::int AS total_no_show,
               MAX(o.visit_date) FILTER (WHERE o.payment_status = 'PAID') AS last_visit_date,
               MAX(o.created_at) AS sort_time,
               (ARRAY_AGG(o.order_code ORDER BY o.created_at DESC))[1] AS latest_order_code
        FROM orders o
        LEFT JOIN digital_tickets dt ON dt.order_id = o.id
        LEFT JOIN guest_reschedules gr ON gr.email_key = LOWER(o.customer_email)
        WHERE o.user_id IS NULL ${channelFilterSql}
        GROUP BY LOWER(o.customer_email)
      ),
      all_customers AS (
        SELECT * FROM members_cte
        UNION ALL
        SELECT * FROM guests_cte
      )
    `;

    const summaryParams = isCashier ? [todayWib, req.user.role] : [todayWib];
    const [listRes, summaryRes] = await Promise.all([
      query(
        `${cteSql}
         SELECT c.*, TO_CHAR(c.last_visit_date, 'YYYY-MM-DD') AS last_visit_date_str,
                COUNT(*) OVER()::int AS filtered_total
         FROM all_customers c
         ${outerWhere}
         ORDER BY c.sort_time DESC NULLS LAST
         LIMIT $${limitIdx} OFFSET $${offsetIdx}`,
        params
      ),
      query(
        `${cteSql}
         SELECT COUNT(*)::int AS total_customers,
                COUNT(*) FILTER (WHERE customer_type = 'MEMBER')::int AS total_members,
                COUNT(*) FILTER (WHERE customer_type = 'GUEST_BUYER')::int AS total_guests,
                COUNT(*) FILTER (WHERE total_orders_paid >= 2)::int AS repeat_customers
         FROM all_customers`,
        summaryParams
      )
    ]);

    const filteredTotal = listRes.rows[0]?.filtered_total || 0;
    const isMasked = MASKED_PII_ROLES.has(req.user.role);
    const customers = listRes.rows.map(
      ({ filtered_total, last_visit_date, last_visit_date_str, sort_time, latest_order_code, ...row }) => {
        const pii = formatPiiForRole(req.user.role, {
          email: row.email,
          phone: row.phone_number
        });
        return {
          ...row,
          email: pii.email,
          phone_number: pii.phone,
          raw_lookup_param: latest_order_code
            ? `order_code=${encodeURIComponent(latest_order_code)}`
            : !isMasked
              ? `email=${encodeURIComponent(row.email)}`
              : '',
          last_visit_date: last_visit_date_str || null,
          total_spent: canViewRevenue ? Number(row.total_spent) : null
        };
      }
    );

    return res.json({
      customers,
      summary: summaryRes.rows[0] || {
        total_customers: 0,
        total_members: 0,
        total_guests: 0,
        repeat_customers: 0
      },
      pagination: {
        page,
        limit,
        total: filteredTotal,
        total_pages: Math.max(1, Math.ceil(filteredTotal / limit))
      },
      permissions: {
        is_masked: isMasked,
        can_view_revenue: canViewRevenue,
        can_toggle_member: req.user.role === 'SUPER_ADMIN',
        scoped_channel: isCashier ? req.user.role : 'ALL'
      }
    });
  } catch (err) {
    return sendServerError(res, err, 'ADMIN_CUSTOMERS_LIST');
  }
});

router.patch('/customers/members/:id/status', requireRoles('SUPER_ADMIN'), adminWriteLimiter, async (req, res) => {
  try {
    const { id } = req.params;
    if (!isValidUuid(id)) return res.status(400).json({ error: 'ID member tidak valid.' });
    const is_active = Boolean(req.body?.is_active);
    const result = await query(
      `UPDATE users SET is_active = $1
       WHERE id = $2
       RETURNING id, full_name, email, role, is_active`,
      [is_active, id]
    );
    if (result.rowCount === 0) return res.status(404).json({ error: 'Akun pengguna tidak ditemukan.' });
    return res.json({ member: result.rows[0] });
  } catch (err) {
    return sendServerError(res, err, 'ADMIN_MEMBER_STATUS');
  }
});

router.get('/customers/history', requireRoles(...OFFICE_AND_CASHIER_ROLES), async (req, res) => {
  try {
    let userId = String(req.query.user_id || '').trim();
    let email = String(req.query.email || '').trim().toLowerCase();
    let phone = String(req.query.phone || '').trim();
    let name = String(req.query.name || '').trim();
    let orderCode = String(req.query.order_code || '').trim().toUpperCase();
    let ticketCode = String(req.query.ticket_code || '').trim().toUpperCase();
    let unitCode = String(req.query.unit_code || '').trim().toUpperCase();
    const q = String(req.query.q || '').trim();

    if (q && !userId && !email && !phone && !name && !orderCode && !ticketCode && !unitCode) {
      if (isValidUuid(q)) {
        userId = q;
      } else if (q.includes('@')) {
        email = q.toLowerCase();
      } else if (/^ORD-/i.test(q)) {
        orderCode = q.toUpperCase();
      } else if (/^(BD|CT)-/i.test(q)) {
        ticketCode = q.toUpperCase();
      } else if (/^\+?\d[\d\s-]{6,}$/.test(q)) {
        phone = q;
      } else if (/^[A-Z0-9-]+-U\d+$/i.test(q)) {
        unitCode = q.toUpperCase();
      } else {
        name = q;
      }
    }

    if (!userId && !email && !phone && !name && !orderCode && !ticketCode && !unitCode) {
      return res.status(400).json({ error: 'Masukkan parameter pencarian pelanggan (email, nama lengkap, HP, kode order, tiket, atau gelang).' });
    }

    let memberRecord = null;
    let resolvedEmail = '';

    if (orderCode || ticketCode || unitCode) {
      const lookupRes = orderCode
        ? await query('SELECT user_id, LOWER(customer_email) AS email FROM orders WHERE UPPER(order_code) = $1 LIMIT 1', [orderCode])
        : ticketCode
          ? await query(
            `SELECT o.user_id, LOWER(o.customer_email) AS email
             FROM digital_tickets dt JOIN orders o ON o.id = dt.order_id
             WHERE UPPER(dt.ticket_code) = $1 LIMIT 1`,
            [ticketCode]
          )
          : await query(
            `SELECT o.user_id, LOWER(o.customer_email) AS email
             FROM ticket_units tu
             JOIN digital_tickets dt ON dt.id = tu.ticket_id
             JOIN orders o ON o.id = dt.order_id
             WHERE UPPER(tu.unit_code) = $1 LIMIT 1`,
            [unitCode]
          );

      if (lookupRes.rowCount === 0) {
        return res.status(404).json({ error: 'Data order / tiket / gelang tidak ditemukan.' });
      }
      if (lookupRes.rows[0].user_id) {
        userId = lookupRes.rows[0].user_id;
      } else {
        resolvedEmail = lookupRes.rows[0].email;
      }
    }

    if (userId) {
      if (!isValidUuid(userId)) return res.status(400).json({ error: 'user_id tidak valid.' });
      const uRes = await query(
        `SELECT id, full_name, LOWER(email) AS email, phone_number, role, is_active, created_at
         FROM users WHERE id = $1`,
        [userId]
      );
      if (uRes.rowCount === 0) return res.status(404).json({ error: 'Akun pengguna tidak ditemukan.' });
      memberRecord = uRes.rows[0];
      resolvedEmail = memberRecord.email;
    }

    if (!memberRecord && !resolvedEmail && email) {
      const uRes = await query(
        `SELECT id, full_name, LOWER(email) AS email, phone_number, role, is_active, created_at
         FROM users WHERE LOWER(email) = $1 LIMIT 1`,
        [email]
      );
      if (uRes.rowCount > 0) {
        memberRecord = uRes.rows[0];
        resolvedEmail = memberRecord.email;
      } else {
        resolvedEmail = email;
      }
    }

    if (!memberRecord && !resolvedEmail && phone) {
      const digits = phone.replace(/\D/g, '');
      if (digits.length < 6) return res.status(400).json({ error: 'Nomor HP minimal 6 digit.' });
      const uRes = await query(
        `SELECT id, full_name, LOWER(email) AS email, phone_number, role, is_active, created_at
         FROM users
         WHERE REGEXP_REPLACE(phone_number, '\\D', '', 'g') LIKE $1
         LIMIT 1`,
        [`%${digits}`]
      );
      if (uRes.rowCount > 0) {
        memberRecord = uRes.rows[0];
        resolvedEmail = memberRecord.email;
      } else {
        const oRes = await query(
          `SELECT user_id, LOWER(customer_email) AS email
           FROM orders
           WHERE REGEXP_REPLACE(customer_phone, '\\D', '', 'g') LIKE $1
           ORDER BY created_at DESC LIMIT 1`,
          [`%${digits}`]
        );
        if (oRes.rowCount === 0) return res.status(404).json({ error: 'Pelanggan dengan nomor HP tersebut tidak ditemukan.' });
        if (oRes.rows[0].user_id) {
          const m2 = await query(
            `SELECT id, full_name, LOWER(email) AS email, phone_number, role, is_active, created_at
             FROM users WHERE id = $1`,
            [oRes.rows[0].user_id]
          );
          memberRecord = m2.rows[0] || null;
        }
        resolvedEmail = memberRecord?.email || oRes.rows[0].email;
      }
    }

    if (!memberRecord && !resolvedEmail && name) {
      const uRes = await query(
        `SELECT id, full_name, LOWER(email) AS email, phone_number, role, is_active, created_at
         FROM users WHERE full_name ILIKE $1 ORDER BY created_at DESC LIMIT 1`,
        [`%${name}%`]
      );
      if (uRes.rowCount > 0) {
        memberRecord = uRes.rows[0];
        resolvedEmail = memberRecord.email;
      } else {
        const oRes = await query(
          `SELECT user_id, LOWER(customer_email) AS email
           FROM orders WHERE customer_name ILIKE $1 ORDER BY created_at DESC LIMIT 1`,
          [`%${name}%`]
        );
        if (oRes.rowCount === 0) {
          return res.status(404).json({ error: `Pelanggan dengan nama "${name}" tidak ditemukan.` });
        }
        resolvedEmail = oRes.rows[0].email;
      }
    }

    const isCashier = req.user.role === 'LOKET_UTAMA' || req.user.role === 'SUB_LOKET';
    const canViewRevenue = REVENUE_ROLES.has(req.user.role) || isCashier;
    const orderParams = [];
    let ownerClause = '';

    if (memberRecord) {
      orderParams.push(memberRecord.id);
      orderParams.push(memberRecord.email);
      ownerClause = '(o.user_id = $1 OR (o.user_id IS NULL AND LOWER(o.customer_email) = $2))';
    } else {
      orderParams.push(resolvedEmail);
      ownerClause = '(o.user_id IS NULL AND LOWER(o.customer_email) = $1)';
    }

    let channelSql = '';
    if (isCashier) {
      orderParams.push(req.user.role);
      channelSql = `AND o.sales_channel = $${orderParams.length}`;
    }

    const ordersRes = await query(
      `SELECT o.id, o.order_code, o.user_id, o.customer_name, o.customer_email, o.customer_phone,
              o.order_type, o.sales_channel, o.counter_name, o.pos_payment_method,
              TO_CHAR(o.visit_date, 'YYYY-MM-DD') AS visit_date,
              o.quantity, o.subtotal_amount, o.discount_amount, o.total_amount,
              o.payment_status, o.paid_at, o.created_at,
              p.code AS promo_code,
              cu.full_name AS cashier_name,
              dt.id AS ticket_id, dt.ticket_code, dt.ticket_status,
              TO_CHAR(dt.active_visit_date, 'YYYY-MM-DD') AS active_visit_date
       FROM orders o
       LEFT JOIN promos p ON p.id = o.promo_id
       LEFT JOIN users cu ON cu.id = o.created_by_user_id
       LEFT JOIN digital_tickets dt ON dt.order_id = o.id
       WHERE ${ownerClause} ${channelSql}
       ORDER BY o.created_at DESC
       LIMIT 200`,
      orderParams
    );

    if (!memberRecord && ordersRes.rowCount === 0) {
      return res.status(404).json({ error: 'Riwayat pelanggan tidak ditemukan.' });
    }
    if (isCashier && ordersRes.rowCount === 0) {
      return res.status(404).json({ error: 'Pelanggan belum memiliki transaksi pada kanal loket Anda.' });
    }

    const orderIds = ordersRes.rows.map((o) => o.id);
    const ticketIds = ordersRes.rows.map((o) => o.ticket_id).filter(Boolean);

    let quotas = [];
    let units = [];
    let unitUsages = [];
    let reschedules = [];
    let scanLogs = [];
    let orderItems = [];

    if (orderIds.length > 0) {
      const itemsRes = await query(
        `SELECT order_id, item_name, unit_price, quantity, package_id, attraction_id
         FROM order_items WHERE order_id = ANY($1::uuid[])`,
        [orderIds]
      );
      orderItems = itemsRes.rows;
    }

    if (ticketIds.length > 0) {
      const [qRes, uRes, uuRes, rRes, sRes] = await Promise.all([
        query(
          `SELECT taq.ticket_id, taq.total_pax, taq.used_pax, taq.usage_status,
                  a.name AS attraction_name, l.name AS location_name
           FROM ticket_attraction_quotas taq
           JOIN attractions a ON a.id = taq.attraction_id
           JOIN locations l ON l.id = a.location_id
           WHERE taq.ticket_id = ANY($1::uuid[])
           ORDER BY l.name, a.name`,
          [ticketIds]
        ),
        query(
          `SELECT id, ticket_id, unit_number, unit_code, holder_name
           FROM ticket_units
           WHERE ticket_id = ANY($1::uuid[])
           ORDER BY unit_number ASC`,
          [ticketIds]
        ),
        query(
          `SELECT uau.unit_id, uau.usage_status, uau.scanned_at,
                  a.name AS attraction_name, l.name AS location_name
           FROM unit_attraction_usages uau
           JOIN ticket_units tu ON tu.id = uau.unit_id
           JOIN attractions a ON a.id = uau.attraction_id
           JOIN locations l ON l.id = a.location_id
           WHERE tu.ticket_id = ANY($1::uuid[])`,
          [ticketIds]
        ),
        query(
          `SELECT rr.id, rr.ticket_id, dt.ticket_code, o.order_code,
                  TO_CHAR(rr.old_visit_date, 'YYYY-MM-DD') AS old_visit_date,
                  TO_CHAR(rr.new_visit_date, 'YYYY-MM-DD') AS new_visit_date,
                  rr.reason, rr.status, rr.requested_at, rr.processed_note, rr.processed_at,
                  pu.full_name AS processed_by_name
           FROM reschedule_requests rr
           JOIN digital_tickets dt ON dt.id = rr.ticket_id
           JOIN orders o ON o.id = dt.order_id
           LEFT JOIN users pu ON pu.id = rr.processed_by_user_id
           WHERE rr.ticket_id = ANY($1::uuid[])
           ORDER BY rr.requested_at DESC`,
          [ticketIds]
        ),
        query(
          `SELECT sl.id, sl.ticket_id, dt.ticket_code, sl.scan_result, sl.notes, sl.scanned_at,
                  tu.unit_code, tu.holder_name,
                  a.name AS attraction_name, l.name AS location_name, u.full_name AS scanner_name
           FROM scan_logs sl
           JOIN digital_tickets dt ON dt.id = sl.ticket_id
           LEFT JOIN ticket_units tu ON tu.id = sl.unit_id
           JOIN attractions a ON a.id = sl.attraction_id
           JOIN locations l ON l.id = a.location_id
           LEFT JOIN users u ON u.id = sl.scanner_user_id
           WHERE sl.ticket_id = ANY($1::uuid[])
           ORDER BY sl.scanned_at DESC`,
          [ticketIds]
        )
      ]);
      quotas = qRes.rows;
      units = uRes.rows;
      unitUsages = uuRes.rows;
      reschedules = rRes.rows;
      scanLogs = sRes.rows;
    }

    const itemsByOrder = new Map();
    for (const item of orderItems) {
      if (!itemsByOrder.has(item.order_id)) itemsByOrder.set(item.order_id, []);
      itemsByOrder.get(item.order_id).push(item);
    }

    const usagesByUnit = new Map();
    for (const uu of unitUsages) {
      if (!usagesByUnit.has(uu.unit_id)) usagesByUnit.set(uu.unit_id, []);
      usagesByUnit.get(uu.unit_id).push(uu);
    }

    const unitsByTicket = new Map();
    for (const u of units) {
      if (!unitsByTicket.has(u.ticket_id)) unitsByTicket.set(u.ticket_id, []);
      unitsByTicket.get(u.ticket_id).push({ ...u, attractions: usagesByUnit.get(u.id) || [] });
    }

    const quotasByTicket = new Map();
    for (const qItem of quotas) {
      if (!quotasByTicket.has(qItem.ticket_id)) quotasByTicket.set(qItem.ticket_id, []);
      quotasByTicket.get(qItem.ticket_id).push(qItem);
    }

    const todayWib = getTodayWib();
    const paidOrders = ordersRes.rows.filter((o) => o.payment_status === 'PAID');
    const totalSpentRaw = paidOrders.reduce((acc, o) => acc + Number(o.total_amount || 0), 0);
    const totalPax = paidOrders.reduce((acc, o) => acc + Number(o.quantity || 0), 0);
    const totalNoShow = paidOrders.filter(
      (o) => o.ticket_status === 'ACTIVE' && o.active_visit_date && o.active_visit_date < todayWib
    ).length;
    const visitDates = paidOrders.map((o) => o.visit_date).filter(Boolean).sort();

    const latestOrder = ordersRes.rows[0] || null;
    const rawEmail = memberRecord?.email || latestOrder?.customer_email || resolvedEmail;
    const rawPhone = memberRecord?.phone_number || latestOrder?.customer_phone || '';
    const pii = formatPiiForRole(req.user.role, { email: rawEmail, phone: rawPhone });

    return res.json({
      customer: {
        customer_key: memberRecord ? `member:${memberRecord.id}` : `guest:${resolvedEmail}`,
        customer_type: memberRecord ? memberRecord.role : 'GUEST_BUYER',
        user_id: memberRecord?.id || null,
        full_name: memberRecord?.full_name || latestOrder?.customer_name || resolvedEmail,
        email: pii.email,
        phone_number: pii.phone,
        is_active: memberRecord ? memberRecord.is_active : true,
        registered_at: memberRecord?.created_at || ordersRes.rows[ordersRes.rows.length - 1]?.created_at || null
      },
      stats: {
        total_orders_paid: paidOrders.length,
        total_orders_all: ordersRes.rows.length,
        total_pax: totalPax,
        total_spent: canViewRevenue ? totalSpentRaw : null,
        total_reschedules: reschedules.length,
        total_no_show: totalNoShow,
        last_visit_date: visitDates.length ? visitDates[visitDates.length - 1] : null
      },
      orders: ordersRes.rows.map((o) => ({
        id: o.id,
        order_code: o.order_code,
        order_type: o.order_type,
        sales_channel: o.sales_channel,
        counter_name: o.counter_name,
        pos_payment_method: o.pos_payment_method || (o.sales_channel === 'WEB' ? 'DOKU' : 'CASH'),
        cashier_name: o.cashier_name,
        promo_code: o.promo_code,
        visit_date: o.visit_date,
        quantity: o.quantity,
        subtotal_amount: canViewRevenue ? Number(o.subtotal_amount) : null,
        discount_amount: canViewRevenue ? Number(o.discount_amount) : null,
        total_amount: canViewRevenue ? Number(o.total_amount) : null,
        payment_status: o.payment_status,
        paid_at: o.paid_at,
        created_at: o.created_at,
        ticket_code: o.ticket_code,
        ticket_status: o.ticket_status,
        active_visit_date: o.active_visit_date,
        items: itemsByOrder.get(o.id) || []
      })),
      tickets: ordersRes.rows
        .filter((o) => o.ticket_id)
        .map((o) => ({
          ticket_id: o.ticket_id,
          ticket_code: o.ticket_code,
          order_code: o.order_code,
          active_visit_date: o.active_visit_date,
          ticket_status: o.ticket_status,
          quotas: quotasByTicket.get(o.ticket_id) || [],
          units: unitsByTicket.get(o.ticket_id) || []
        })),
      reschedules,
      scan_logs: scanLogs,
      permissions: {
        is_masked: pii.is_masked,
        can_view_revenue: canViewRevenue,
        can_override_reschedule: ['SUPER_ADMIN', 'CS_TICKETING', 'LOKET_UTAMA'].includes(req.user.role),
        can_edit_units: TICKET_TOKEN_ROLES.has(req.user.role),
        can_resend_email: TICKET_TOKEN_ROLES.has(req.user.role),
        scoped_channel: isCashier ? req.user.role : 'ALL'
      }
    });
  } catch (err) {
    return sendServerError(res, err, 'ADMIN_CUSTOMER_HISTORY');
  }
});

// ============================================================================
// 9. LAYANAN & RE-SCHEDULE (APPROVAL, OVERRIDE HARI H & RIWAYAT)
// ============================================================================
router.get('/reschedules', requireRoles('SUPER_ADMIN', 'CS_TICKETING', 'LOKET_UTAMA', 'MANAJEMEN'), async (req, res) => {
  try {
    const params = [];
    const conditions = [];

    const statusFilter = String(req.query.status || '').trim().toUpperCase();
    if (['PENDING_WA_CONFIRM', 'APPROVED', 'REJECTED'].includes(statusFilter)) {
      params.push(statusFilter);
      conditions.push(`rr.status = $${params.length}`);
    }

    const typeFilter = String(req.query.type || '').trim().toUpperCase();
    if (typeFilter === 'OVERRIDE') {
      conditions.push(`rr.reason ILIKE '[OVERRIDE%'`);
    } else if (typeFilter === 'MANDIRI') {
      conditions.push(`rr.reason NOT ILIKE '[OVERRIDE%'`);
    }

    const search = String(req.query.search || '').trim();
    if (search) {
      params.push(`%${search}%`);
      const idx = params.length;
      conditions.push(
        `(dt.ticket_code ILIKE $${idx} OR o.order_code ILIKE $${idx} OR o.customer_name ILIKE $${idx} OR o.customer_email ILIKE $${idx})`
      );
    }

    const where = conditions.length ? `WHERE ${conditions.join(' AND ')}` : '';
    const result = await query(
      `SELECT rr.id,
              TO_CHAR(rr.old_visit_date, 'YYYY-MM-DD') AS old_visit_date,
              TO_CHAR(rr.new_visit_date, 'YYYY-MM-DD') AS new_visit_date,
              rr.reason, rr.status, rr.requested_at, rr.processed_note, rr.processed_at,
              pu.full_name AS processed_by_name,
              dt.ticket_code, dt.ticket_status,
              o.customer_name, o.customer_email, o.order_code,
              CASE WHEN rr.status = 'APPROVED' THEN 'NONAKTIF_DIGANTI' ELSE rr.status::text END AS old_schedule_status
       FROM reschedule_requests rr
       JOIN digital_tickets dt ON dt.id = rr.ticket_id
       JOIN orders o ON o.id = dt.order_id
       LEFT JOIN users pu ON pu.id = rr.processed_by_user_id
       ${where}
       ORDER BY rr.requested_at DESC
       LIMIT 200`,
      params
    );

    const rows = result.rows.map((r) => {
      const pii = formatPiiForRole(req.user.role, { email: r.customer_email, phone: '' });
      return { ...r, customer_email: pii.email };
    });

    return res.json({ reschedules: rows });
  } catch (err) {
    return sendServerError(res, err, 'ADMIN_RESCHEDULES_LIST');
  }
});

router.patch(
  '/reschedules/:id/decision',
  requireRoles('SUPER_ADMIN', 'CS_TICKETING'),
  overrideLimiter,
  async (req, res) => {
    const client = await pool.connect();
    let inTx = false;
    try {
      const { id } = req.params;
      if (!isValidUuid(id)) return res.status(400).json({ error: 'ID pengajuan tidak valid.' });

      const action = String(req.body?.action || '').trim().toUpperCase();
      const note = req.body?.note ? String(req.body.note).trim().slice(0, 300) : null;
      if (!['APPROVE', 'REJECT'].includes(action)) {
        return res.status(400).json({ error: 'Aksi harus APPROVE atau REJECT.' });
      }

      await client.query('BEGIN');
      inTx = true;

      const rRes = await client.query(
        `SELECT rr.*, dt.token_hash, dt.ticket_code, dt.active_visit_date
         FROM reschedule_requests rr
         JOIN digital_tickets dt ON dt.id = rr.ticket_id
         WHERE rr.id = $1
         FOR UPDATE OF rr, dt`,
        [id]
      );
      if (rRes.rowCount === 0) {
        await client.query('ROLLBACK');
        return res.status(404).json({ error: 'Pengajuan re-schedule tidak ditemukan.' });
      }
      const reqRow = rRes.rows[0];
      if (reqRow.status !== 'PENDING_WA_CONFIRM') {
        await client.query('ROLLBACK');
        return res.status(400).json({ error: `Pengajuan sudah diproses dengan status ${reqRow.status}.` });
      }

      const nextStatus = action === 'APPROVE' ? 'APPROVED' : 'REJECTED';
      const newDateStr = formatDateOnly(reqRow.new_visit_date);
      const oldDateStr = formatDateOnly(reqRow.active_visit_date);

      if (action === 'APPROVE' && newDateStr < getTodayWib()) {
        await client.query('ROLLBACK');
        return res.status(400).json({
          error: `Tanggal baru (${newDateStr}) sudah lewat. Tolak pengajuan ini atau gunakan fitur Manual Override dengan tanggal valid.`
        });
      }

      await client.query(
        `UPDATE reschedule_requests
         SET status = $1, processed_by_user_id = $2, processed_note = $3, processed_at = NOW()
         WHERE id = $4`,
        [nextStatus, req.user.id, note, id]
      );

      if (action === 'APPROVE') {
        await client.query('UPDATE digital_tickets SET active_visit_date = $1 WHERE id = $2', [
          newDateStr,
          reqRow.ticket_id
        ]);
        await client.query(
          `UPDATE reschedule_requests
           SET status = 'REJECTED', processed_by_user_id = $1,
               processed_note = 'Ditutup otomatis karena pengajuan lain telah disetujui.', processed_at = NOW()
           WHERE ticket_id = $2 AND status = 'PENDING_WA_CONFIRM' AND id <> $3`,
          [req.user.id, reqRow.ticket_id, id]
        );
      }

      await client.query('COMMIT');
      inTx = false;

      if (action === 'APPROVE') {
        broadcastSse(`ticket:${reqRow.token_hash}`, 'reschedule_updated', {
          old_visit_date: oldDateStr,
          active_visit_date: newDateStr
        });
      }

      return res.json({
        message:
          action === 'APPROVE'
            ? `Pengajuan re-schedule ${reqRow.ticket_code} disetujui. Jadwal lama (${oldDateStr}) dinonaktifkan dan diganti ke ${newDateStr}.`
            : `Pengajuan re-schedule ${reqRow.ticket_code} ditolak.`,
        status: nextStatus
      });
    } catch (err) {
      if (inTx) await client.query('ROLLBACK');
      return sendServerError(res, err, 'ADMIN_RESCHEDULE_DECISION');
    } finally {
      client.release();
    }
  }
);

router.post(
  '/tickets/:ticketCode/override-reschedule',
  requireRoles('SUPER_ADMIN', 'CS_TICKETING', 'LOKET_UTAMA'),
  overrideLimiter,
  async (req, res) => {
    const client = await pool.connect();
    let inTx = false;
    try {
      const inputCode = String(req.params.ticketCode || '').trim().toUpperCase();
      const new_visit_date = formatDateOnly(req.body?.new_visit_date);
      const reason = String(req.body?.reason || '').trim();

      if (!inputCode) return res.status(400).json({ error: 'Kode tiket atau order wajib diisi.' });
      if (!isValidDateString(new_visit_date) || new_visit_date < getTodayWib()) {
        return res.status(400).json({ error: 'Tanggal baru tidak valid atau sudah lewat.' });
      }
      if (reason.length < 5 || reason.length > 300) {
        return res.status(400).json({ error: 'Catatan alasan override wajib diisi (5–300 karakter).' });
      }

      await client.query('BEGIN');
      inTx = true;

      const tRes = await client.query(
        `SELECT dt.id, dt.ticket_code, dt.token_hash, dt.active_visit_date, dt.ticket_status
         FROM digital_tickets dt
         JOIN orders o ON o.id = dt.order_id
         WHERE UPPER(dt.ticket_code) = $1 OR UPPER(o.order_code) = $1
         FOR UPDATE OF dt`,
        [inputCode]
      );
      if (tRes.rowCount === 0) {
        await client.query('ROLLBACK');
        return res.status(404).json({ error: 'Tiket tidak ditemukan.' });
      }

      const ticket = tRes.rows[0];
      const oldVisitDate = formatDateOnly(ticket.active_visit_date);
      const actorLabel = req.user.email || req.user.id;
      const auditReason = `[OVERRIDE oleh ${req.user.role} - ${actorLabel}] ${reason}`;

      await client.query(
        `INSERT INTO reschedule_requests (ticket_id, old_visit_date, new_visit_date, reason, status, processed_by_user_id, processed_note, processed_at)
         VALUES ($1, $2, $3, $4, 'APPROVED', $5, $6, NOW())`,
        [ticket.id, oldVisitDate, new_visit_date, auditReason, req.user.id, reason]
      );

      await client.query('UPDATE digital_tickets SET active_visit_date = $1 WHERE id = $2', [new_visit_date, ticket.id]);

      await client.query('COMMIT');
      inTx = false;

      broadcastSse(`ticket:${ticket.token_hash}`, 'reschedule_updated', {
        old_visit_date: oldVisitDate,
        active_visit_date: new_visit_date
      });

      return res.json({
        message: `Override berhasil: jadwal lama (${oldVisitDate}) dinonaktifkan dan tiket ${ticket.ticket_code} diubah ke ${new_visit_date}.`,
        ticket_code: ticket.ticket_code,
        old_visit_date: oldVisitDate,
        new_visit_date
      });
    } catch (err) {
      if (inTx) await client.query('ROLLBACK');
      return sendServerError(res, err, 'ADMIN_OVERRIDE_RESCHEDULE');
    } finally {
      client.release();
    }
  }
);

// ============================================================================
// 10. REKAP SHIFT KASIR & SETORAN
// ============================================================================
router.get(
  '/shifts/summary',
  requireRoles('SUPER_ADMIN', 'MANAJEMEN', 'KEUANGAN', 'LOKET_UTAMA', 'SUB_LOKET'),
  async (req, res) => {
    try {
      const todayWib = getTodayWib();
      const dateFrom = req.query.date_from && isValidDateString(String(req.query.date_from)) ? String(req.query.date_from) : todayWib;
      const dateTo = req.query.date_to && isValidDateString(String(req.query.date_to)) ? String(req.query.date_to) : dateFrom;

      const params = [dateFrom, dateTo];
      const conds = [
        "o.payment_status = 'PAID'",
        "(COALESCE(o.paid_at, o.created_at) AT TIME ZONE 'Asia/Jakarta')::date BETWEEN $1::date AND $2::date"
      ];

      const isCashier = req.user.role === 'LOKET_UTAMA' || req.user.role === 'SUB_LOKET';
      if (isCashier) {
        params.push(req.user.role);
        conds.push(`o.sales_channel = $${params.length}`);
        if (req.user.assigned_counter) {
          params.push(req.user.id);
          const uIdx = params.length;
          params.push(req.user.assigned_counter);
          const cIdx = params.length;
          conds.push(`(o.created_by_user_id = $${uIdx} OR o.counter_name = $${cIdx})`);
        } else {
          params.push(req.user.id);
          conds.push(`(o.created_by_user_id = $${params.length} OR o.created_by_user_id IS NULL)`);
        }
      } else if (
        req.query.channel &&
        ['WEB', 'LOKET_UTAMA', 'SUB_LOKET'].includes(String(req.query.channel).toUpperCase())
      ) {
        params.push(String(req.query.channel).toUpperCase());
        conds.push(`o.sales_channel = $${params.length}`);
      }

      const counterQuery = String(req.query.counter_name || req.query.counter || '').trim();
      if (counterQuery && !isCashier) {
        params.push(`%${counterQuery}%`);
        const cIdx = params.length;
        conds.push(`(COALESCE(o.counter_name, '') ILIKE $${cIdx} OR o.sales_channel::text ILIKE $${cIdx})`);
      }

      const where = `WHERE ${conds.join(' AND ')}`;

      const [totalsRes, counterRes, cashierRes, ordersRes] = await Promise.all([
        query(
          `SELECT COUNT(*)::int AS total_orders,
                  COALESCE(SUM(o.quantity), 0)::int AS total_pax,
                  COALESCE(SUM(o.subtotal_amount), 0)::numeric AS gross_revenue,
                  COALESCE(SUM(o.discount_amount), 0)::numeric AS total_discount,
                  COALESCE(SUM(o.total_amount), 0)::numeric AS net_revenue
           FROM orders o ${where}`,
          params
        ),
        query(
          `SELECT o.sales_channel,
                  COALESCE(o.counter_name, o.sales_channel::text) AS counter_name,
                  COALESCE(o.pos_payment_method, CASE WHEN o.sales_channel = 'WEB' THEN 'QRIS_WEB' ELSE 'CASH' END) AS payment_method,
                  COUNT(*)::int AS orders_count,
                  COALESCE(SUM(o.quantity), 0)::int AS total_pax,
                  COALESCE(SUM(o.total_amount), 0)::numeric AS net_revenue
           FROM orders o ${where}
           GROUP BY o.sales_channel, COALESCE(o.counter_name, o.sales_channel::text),
                    COALESCE(o.pos_payment_method, CASE WHEN o.sales_channel = 'WEB' THEN 'QRIS_WEB' ELSE 'CASH' END)
           ORDER BY o.sales_channel, counter_name, payment_method`,
          params
        ),
        query(
          `SELECT COALESCE(u.full_name, 'Checkout Web / Sistem') AS cashier_name,
                  COALESCE(u.email, '-') AS cashier_email,
                  o.sales_channel,
                  COUNT(*)::int AS orders_count,
                  COALESCE(SUM(o.quantity), 0)::int AS total_pax,
                  COALESCE(SUM(o.total_amount), 0)::numeric AS net_revenue
           FROM orders o
           LEFT JOIN users u ON u.id = o.created_by_user_id
           ${where}
           GROUP BY COALESCE(u.full_name, 'Checkout Web / Sistem'), COALESCE(u.email, '-'), o.sales_channel
           ORDER BY net_revenue DESC`,
          params
        ),
        query(
          `SELECT o.order_code, o.customer_name, o.sales_channel, o.counter_name,
                  COALESCE(o.pos_payment_method, CASE WHEN o.sales_channel = 'WEB' THEN 'QRIS_WEB' ELSE 'CASH' END) AS payment_method,
                  o.quantity, o.subtotal_amount, o.discount_amount, o.total_amount,
                  o.created_at, COALESCE(o.paid_at, o.created_at) AS paid_at,
                  u.full_name AS cashier_name
           FROM orders o
           LEFT JOIN users u ON u.id = o.created_by_user_id
           ${where}
           ORDER BY COALESCE(o.paid_at, o.created_at) DESC
           LIMIT 300`,
          params
        )
      ]);

      return res.json({
        date_from: dateFrom,
        date_to: dateTo,
        scoped_role: isCashier ? req.user.role : 'ALL',
        totals: totalsRes.rows[0],
        by_counter_method: counterRes.rows,
        by_cashier: cashierRes.rows,
        orders: ordersRes.rows
      });
    } catch (err) {
      return sendServerError(res, err, 'ADMIN_SHIFTS_SUMMARY');
    }
  }
);

// ============================================================================
// 11. LAPORAN KEUANGAN, NO-SHOW, PROMO/PAKET & KEPADATAN WAHANA
// ============================================================================
router.get('/reports/finance', requireRoles('SUPER_ADMIN', 'MANAJEMEN', 'KEUANGAN'), async (req, res) => {
  try {
    const params = [];
    const condsAll = [];
    const condsPaid = ["payment_status = 'PAID'"];

    if (req.query.date_from && isValidDateString(String(req.query.date_from))) {
      params.push(String(req.query.date_from));
      condsAll.push(`visit_date >= $${params.length}::date`);
      condsPaid.push(`visit_date >= $${params.length}::date`);
    }
    if (req.query.date_to && isValidDateString(String(req.query.date_to))) {
      params.push(String(req.query.date_to));
      condsAll.push(`visit_date <= $${params.length}::date`);
      condsPaid.push(`visit_date <= $${params.length}::date`);
    }

    const whereAll = condsAll.length ? `WHERE ${condsAll.join(' AND ')}` : '';
    const wherePaid = `WHERE ${condsPaid.join(' AND ')}`;

    const [totalsRes, statusRes, channelsRes, methodsRes, dailyRes] = await Promise.all([
      query(
        `SELECT COUNT(*)::int AS total_orders_paid,
                COALESCE(SUM(quantity), 0)::int AS total_visitors,
                COALESCE(SUM(subtotal_amount), 0)::numeric AS gross_revenue,
                COALESCE(SUM(discount_amount), 0)::numeric AS total_discount,
                COALESCE(SUM(total_amount), 0)::numeric AS net_revenue
         FROM orders ${wherePaid}`,
        params
      ),
      query(
        `SELECT payment_status, COUNT(*)::int AS orders_count, COALESCE(SUM(total_amount), 0)::numeric AS total_amount
         FROM orders ${whereAll} GROUP BY payment_status ORDER BY payment_status`,
        params
      ),
      query(
        `SELECT sales_channel, COUNT(*)::int AS orders_count,
                COALESCE(SUM(quantity), 0)::int AS total_visitors,
                COALESCE(SUM(subtotal_amount), 0)::numeric AS gross_revenue,
                COALESCE(SUM(discount_amount), 0)::numeric AS total_discount,
                COALESCE(SUM(total_amount), 0)::numeric AS net_revenue
         FROM orders ${wherePaid}
         GROUP BY sales_channel ORDER BY net_revenue DESC`,
        params
      ),
      query(
        `SELECT COALESCE(pos_payment_method, CASE WHEN sales_channel = 'WEB' THEN 'QRIS_WEB' ELSE 'CASH' END) AS payment_method,
                COUNT(*)::int AS orders_count,
                COALESCE(SUM(total_amount), 0)::numeric AS net_revenue
         FROM orders ${wherePaid}
         GROUP BY COALESCE(pos_payment_method, CASE WHEN sales_channel = 'WEB' THEN 'QRIS_WEB' ELSE 'CASH' END)
         ORDER BY net_revenue DESC`,
        params
      ),
      query(
        `SELECT TO_CHAR(visit_date, 'YYYY-MM-DD') AS label,
                COUNT(*)::int AS orders_count,
                COALESCE(SUM(quantity), 0)::int AS visitors,
                COALESCE(SUM(subtotal_amount), 0)::numeric AS gross_revenue,
                COALESCE(SUM(discount_amount), 0)::numeric AS total_discount,
                COALESCE(SUM(total_amount), 0)::numeric AS net_revenue
         FROM orders ${wherePaid}
         GROUP BY visit_date ORDER BY visit_date ASC LIMIT 90`,
        params
      )
    ]);

    return res.json({
      totals: totalsRes.rows[0],
      status_breakdown: statusRes.rows,
      channels: channelsRes.rows,
      payment_methods: methodsRes.rows,
      daily_revenue: dailyRes.rows
    });
  } catch (err) {
    return sendServerError(res, err, 'ADMIN_REPORT_FINANCE');
  }
});

router.get('/reports/no-show', requireRoles('SUPER_ADMIN', 'MANAJEMEN', 'KEUANGAN', 'CS_TICKETING'), async (req, res) => {
  try {
    const todayWib = getTodayWib();
    const params = [todayWib];
    const conds = [
      "o.payment_status = 'PAID'",
      "dt.ticket_status = 'ACTIVE'",
      'dt.active_visit_date < $1::date'
    ];
    const rsParams = [];
    const rsConds = [];

    if (req.query.date_from && isValidDateString(String(req.query.date_from))) {
      params.push(String(req.query.date_from));
      conds.push(`dt.active_visit_date >= $${params.length}::date`);
      rsParams.push(String(req.query.date_from));
      rsConds.push(`(rr.requested_at AT TIME ZONE 'Asia/Jakarta')::date >= $${rsParams.length}::date`);
    }
    if (req.query.date_to && isValidDateString(String(req.query.date_to))) {
      params.push(String(req.query.date_to));
      conds.push(`dt.active_visit_date <= $${params.length}::date`);
      rsParams.push(String(req.query.date_to));
      rsConds.push(`(rr.requested_at AT TIME ZONE 'Asia/Jakarta')::date <= $${rsParams.length}::date`);
    }

    const where = `WHERE ${conds.join(' AND ')}`;
    const rsWhere = rsConds.length ? `WHERE ${rsConds.join(' AND ')}` : '';

    const [ticketsRes, summaryRes, rsRes, rsStatsRes, rsRecentRes] = await Promise.all([
      query(
        `SELECT dt.ticket_code, dt.ticket_status,
                TO_CHAR(dt.active_visit_date, 'YYYY-MM-DD') AS active_visit_date,
                o.order_code, o.customer_name, o.customer_email, o.sales_channel,
                o.quantity, o.quantity AS total_pax, o.total_amount,
                COALESCE((
                  SELECT SUM(GREATEST(0, taq.total_pax - taq.used_pax))::int
                  FROM ticket_attraction_quotas taq
                  WHERE taq.ticket_id = dt.id
                ), 0)::int AS unused_quotas
         FROM digital_tickets dt
         JOIN orders o ON o.id = dt.order_id
         ${where}
         ORDER BY dt.active_visit_date DESC
         LIMIT 150`,
        params
      ),
      query(
        `SELECT COUNT(*)::int AS no_show_tickets,
                COALESCE(SUM(o.quantity), 0)::int AS no_show_pax,
                COALESCE(SUM(o.quantity), 0)::int AS no_show_visitors,
                COALESCE(SUM(o.total_amount), 0)::numeric AS no_show_revenue
         FROM digital_tickets dt
         JOIN orders o ON o.id = dt.order_id
         ${where}`,
        params
      ),
      query(
        `SELECT COUNT(*)::int AS total_reschedules,
                COUNT(*) FILTER (WHERE rr.reason ILIKE '[OVERRIDE%')::int AS override_count
         FROM reschedule_requests rr ${rsWhere}`,
        rsParams
      ),
      query(
        `SELECT rr.status::text AS status, COUNT(*)::int AS total_requests
         FROM reschedule_requests rr
         ${rsWhere}
         GROUP BY rr.status
         ORDER BY rr.status`,
        rsParams
      ),
      query(
        `SELECT rr.requested_at AS created_at,
                dt.ticket_code, o.order_code, o.customer_name,
                TO_CHAR(rr.old_visit_date, 'YYYY-MM-DD') AS old_visit_date,
                TO_CHAR(rr.new_visit_date, 'YYYY-MM-DD') AS requested_visit_date,
                rr.status::text AS status,
                rr.reason
         FROM reschedule_requests rr
         JOIN digital_tickets dt ON dt.id = rr.ticket_id
         JOIN orders o ON o.id = dt.order_id
         ${rsWhere}
         ORDER BY rr.requested_at DESC
         LIMIT 100`,
        rsParams
      )
    ]);

    const tickets = ticketsRes.rows.map((t) => {
      const pii = formatPiiForRole(req.user.role, { email: t.customer_email, phone: '' });
      return { ...t, customer_email: pii.email };
    });

    return res.json({
      today_wib: todayWib,
      summary: {
        ...summaryRes.rows[0],
        ...rsRes.rows[0]
      },
      tickets,
      no_show_items: tickets,
      reschedule_stats: rsStatsRes.rows,
      reschedule_recent: rsRecentRes.rows
    });
  } catch (err) {
    return sendServerError(res, err, 'ADMIN_REPORT_NO_SHOW');
  }
});

router.get(
  '/reports/promos-packages',
  requireRoles('SUPER_ADMIN', 'MANAJEMEN', 'KEUANGAN', 'MARKETING'),
  async (req, res) => {
    try {
      const params = [];
      const dateConds = [];
      if (req.query.date_from && isValidDateString(String(req.query.date_from))) {
        params.push(String(req.query.date_from));
        dateConds.push(`o.visit_date >= $${params.length}::date`);
      }
      if (req.query.date_to && isValidDateString(String(req.query.date_to))) {
        params.push(String(req.query.date_to));
        dateConds.push(`o.visit_date <= $${params.length}::date`);
      }
      const dateSql = dateConds.length ? `AND ${dateConds.join(' AND ')}` : '';

      const [promosRes, packagesRes, customRes, orderTypesRes] = await Promise.all([
        query(
          `SELECT p.id, p.code, p.code AS title, p.discount_type, p.discount_value,
                  p.quota, p.quota AS usage_limit,
                  p.used_count, p.used_count AS usage_count,
                  p.is_active,
                  TO_CHAR(p.valid_from, 'YYYY-MM-DD') AS valid_from,
                  TO_CHAR(p.valid_until, 'YYYY-MM-DD') AS valid_until,
                  COALESCE(ps.orders_count, 0)::int AS orders_count,
                  COALESCE(ps.orders_count, 0)::int AS orders_used_in_range,
                  COALESCE(ps.total_discount, 0)::numeric AS total_discount,
                  COALESCE(ps.total_discount, 0)::numeric AS total_discount_given,
                  COALESCE(ps.net_revenue, 0)::numeric AS net_revenue,
                  COALESCE(ps.net_revenue, 0)::numeric AS net_revenue_after_discount
           FROM promos p
           LEFT JOIN (
             SELECT o.promo_id,
                    COUNT(*)::int AS orders_count,
                    COALESCE(SUM(o.discount_amount), 0)::numeric AS total_discount,
                    COALESCE(SUM(o.total_amount), 0)::numeric AS net_revenue
             FROM orders o
             WHERE o.payment_status = 'PAID' AND o.promo_id IS NOT NULL ${dateSql}
             GROUP BY o.promo_id
           ) ps ON ps.promo_id = p.id
           ORDER BY orders_count DESC, p.code ASC`,
          params
        ),
        query(
          `SELECT tp.id, tp.name, tp.name AS package_name, tp.package_price, tp.is_active,
                  COALESCE(bs.orders_count, 0)::int AS orders_count,
                  COALESCE(bs.pax_count, 0)::int AS pax_count,
                  COALESCE(bs.pax_count, 0)::int AS total_visitors,
                  COALESCE(bs.gross_revenue, 0)::numeric AS gross_revenue,
                  COALESCE(bs.gross_revenue, 0)::numeric AS net_revenue
           FROM ticket_packages tp
           LEFT JOIN (
             SELECT oi.package_id,
                    COUNT(DISTINCT o.id)::int AS orders_count,
                    COALESCE(SUM(oi.quantity), 0)::int AS pax_count,
                    COALESCE(SUM(oi.unit_price * oi.quantity), 0)::numeric AS gross_revenue
             FROM order_items oi
             JOIN orders o ON o.id = oi.order_id
             WHERE o.payment_status = 'PAID' AND oi.package_id IS NOT NULL ${dateSql}
             GROUP BY oi.package_id
           ) bs ON bs.package_id = tp.id
           ORDER BY pax_count DESC, tp.name ASC`,
          params
        ),
        query(
          `SELECT COUNT(*)::int AS orders_count,
                  COALESCE(SUM(o.quantity), 0)::int AS pax_count,
                  COALESCE(SUM(o.total_amount), 0)::numeric AS net_revenue
           FROM orders o
           WHERE o.payment_status = 'PAID' AND o.order_type = 'CUSTOM' ${dateSql}`,
          params
        ),
        query(
          `SELECT o.order_type,
                  COUNT(*)::int AS orders_count,
                  COALESCE(SUM(o.quantity), 0)::int AS total_visitors,
                  COALESCE(SUM(o.discount_amount), 0)::numeric AS total_discount,
                  COALESCE(SUM(o.total_amount), 0)::numeric AS net_revenue
           FROM orders o
           WHERE o.payment_status = 'PAID' ${dateSql}
           GROUP BY o.order_type
           ORDER BY net_revenue DESC`,
          params
        )
      ]);

      return res.json({
        order_types: orderTypesRes.rows,
        promos: promosRes.rows,
        packages: packagesRes.rows,
        custom_summary: customRes.rows[0]
      });
    } catch (err) {
      return sendServerError(res, err, 'ADMIN_REPORT_PROMOS_PACKAGES');
    }
  }
);

router.get('/reports/crowding', requireRoles('SUPER_ADMIN', 'MANAJEMEN'), async (req, res) => {
  try {
    const params = [];
    const conds = [];
    if (req.query.date_from && isValidDateString(String(req.query.date_from))) {
      params.push(String(req.query.date_from));
      conds.push(`(sl.scanned_at AT TIME ZONE 'Asia/Jakarta')::date >= $${params.length}::date`);
    }
    if (req.query.date_to && isValidDateString(String(req.query.date_to))) {
      params.push(String(req.query.date_to));
      conds.push(`(sl.scanned_at AT TIME ZONE 'Asia/Jakarta')::date <= $${params.length}::date`);
    }
    if (req.query.location_id && isValidUuid(String(req.query.location_id))) {
      params.push(String(req.query.location_id));
      conds.push(`sl.location_id = $${params.length}`);
    }

    const where = conds.length ? `WHERE ${conds.join(' AND ')}` : '';
    const joinWhere = conds.length ? `AND ${conds.join(' AND ')}` : '';

    const [byLocRes, byAttrRes, byHourRes, resultsRes] = await Promise.all([
      query(
        `SELECT l.id AS location_id,
                l.name AS location_name,
                COALESCE(l.address, '-') AS city,
                COUNT(sl.id) FILTER (WHERE sl.scan_result = 'SUCCESS')::int AS total_success_scans,
                COUNT(DISTINCT sl.ticket_id) FILTER (WHERE sl.scan_result = 'SUCCESS')::int AS unique_tickets
         FROM locations l
         LEFT JOIN scan_logs sl ON sl.location_id = l.id ${joinWhere}
         GROUP BY l.id, l.name, l.address
         ORDER BY total_success_scans DESC, l.name ASC`,
        params
      ),
      query(
        `SELECT a.id, a.name AS attraction_name, l.name AS location_name,
                COUNT(sl.id) FILTER (WHERE sl.scan_result = 'SUCCESS')::int AS success_scans,
                COUNT(sl.id) FILTER (WHERE sl.scan_result <> 'SUCCESS')::int AS rejected_scans,
                COUNT(DISTINCT sl.ticket_id) FILTER (WHERE sl.scan_result = 'SUCCESS')::int AS unique_tickets
         FROM attractions a
         JOIN locations l ON l.id = a.location_id
         LEFT JOIN scan_logs sl ON sl.attraction_id = a.id ${joinWhere}
         GROUP BY a.id, a.name, l.name
         ORDER BY success_scans DESC, a.name ASC`,
        params
      ),
      query(
        `SELECT EXTRACT(HOUR FROM (sl.scanned_at AT TIME ZONE 'Asia/Jakarta'))::int AS hour_wib,
                COUNT(*) FILTER (WHERE sl.scan_result = 'SUCCESS')::int AS success_scans,
                COUNT(*) FILTER (WHERE sl.scan_result <> 'SUCCESS')::int AS rejected_scans
         FROM scan_logs sl
         ${where}
         GROUP BY hour_wib
         ORDER BY hour_wib ASC`,
        params
      ),
      query(
        `SELECT sl.scan_result, COUNT(*)::int AS total
         FROM scan_logs sl
         ${where}
         GROUP BY sl.scan_result`,
        params
      )
    ]);

    return res.json({
      by_location: byLocRes.rows,
      by_attraction: byAttrRes.rows,
      by_hour: byHourRes.rows,
      peak_hours: byHourRes.rows,
      scan_results: resultsRes.rows
    });
  } catch (err) {
    return sendServerError(res, err, 'ADMIN_REPORT_CROWDING');
  }
});

// ============================================================================
// 12. GERBANG & SCANNER (MONITORING LIVE & AUDIT RIWAYAT SCAN)
// ============================================================================
router.get('/scan-logs', requireRoles('SUPER_ADMIN', 'MANAJEMEN', 'SCANNER'), async (req, res) => {
  try {
    const params = [];
    const conditions = [];

    if (req.user.role === 'SCANNER') {
      params.push(req.user.id);
      conditions.push(`sl.scanner_user_id = $${params.length}`);
    }

    if (
      req.query.scan_result &&
      ['SUCCESS', 'REJECTED_USED', 'REJECTED_WRONG_DATE', 'REJECTED_INVALID'].includes(
        String(req.query.scan_result).toUpperCase()
      )
    ) {
      params.push(String(req.query.scan_result).toUpperCase());
      conditions.push(`sl.scan_result = $${params.length}`);
    }

    if (req.query.location_id && isValidUuid(String(req.query.location_id))) {
      params.push(String(req.query.location_id));
      conditions.push(`sl.location_id = $${params.length}`);
    }

    if (req.query.attraction_id && isValidUuid(String(req.query.attraction_id))) {
      params.push(String(req.query.attraction_id));
      conditions.push(`sl.attraction_id = $${params.length}`);
    }

    const dateFrom = req.query.date_from && isValidDateString(String(req.query.date_from))
      ? String(req.query.date_from)
      : '';
    const dateTo = req.query.date_to && isValidDateString(String(req.query.date_to))
      ? String(req.query.date_to)
      : '';

    if (dateFrom && dateTo) {
      const [startDate, endDate] = dateFrom <= dateTo ? [dateFrom, dateTo] : [dateTo, dateFrom];
      params.push(startDate, endDate);
      conditions.push(`(sl.scanned_at AT TIME ZONE 'Asia/Jakarta')::date BETWEEN $${params.length - 1}::date AND $${params.length}::date`);
    } else if (dateFrom) {
      params.push(dateFrom);
      conditions.push(`(sl.scanned_at AT TIME ZONE 'Asia/Jakarta')::date = $${params.length}::date`);
    } else if (dateTo) {
      params.push(dateTo);
      conditions.push(`(sl.scanned_at AT TIME ZONE 'Asia/Jakarta')::date = $${params.length}::date`);
    } else if (req.query.date && isValidDateString(String(req.query.date))) {
      params.push(String(req.query.date));
      conditions.push(`(sl.scanned_at AT TIME ZONE 'Asia/Jakarta')::date = $${params.length}::date`);
    }

    const search = String(req.query.search || '').trim();
    if (search) {
      params.push(`%${search}%`);
      const idx = params.length;
      conditions.push(
        `(COALESCE(dt.ticket_code, '') ILIKE $${idx} OR COALESCE(tu.unit_code, '') ILIKE $${idx} OR COALESCE(tu.holder_name, '') ILIKE $${idx})`
      );
    }

    const limit = Math.min(500, Math.max(1, Number.parseInt(String(req.query.limit || '200'), 10) || 200));
    params.push(limit);
    const limitIdx = params.length;

    const where = conditions.length ? `WHERE ${conditions.join(' AND ')}` : '';
    const result = await query(
      `SELECT sl.id, sl.scan_result, sl.notes, sl.scanned_at,
              sl.location_id, sl.attraction_id,
              dt.ticket_code,
              tu.unit_code, tu.holder_name,
              a.name AS attraction_name,
              l.name AS location_name,
              u.full_name AS scanner_name
       FROM scan_logs sl
       LEFT JOIN digital_tickets dt ON dt.id = sl.ticket_id
       LEFT JOIN ticket_units tu ON tu.id = sl.unit_id
       JOIN attractions a ON a.id = sl.attraction_id
       JOIN locations l ON l.id = sl.location_id
       LEFT JOIN users u ON u.id = sl.scanner_user_id
       ${where}
       ORDER BY sl.scanned_at DESC
       LIMIT $${limitIdx}`,
      params
    );
    return res.json({ scan_logs: result.rows });
  } catch (err) {
    return sendServerError(res, err, 'ADMIN_SCAN_LOGS');
  }
});

router.get('/gerbang/live', requireRoles('SUPER_ADMIN', 'MANAJEMEN'), async (_req, res) => {
  try {
    const todayWib = getTodayWib();
    const [kpiRes, attrRes, recentRes] = await Promise.all([
      query(
        `SELECT COUNT(*)::int AS total_today,
                COUNT(*) FILTER (WHERE scan_result = 'SUCCESS')::int AS success_today,
                COUNT(*) FILTER (WHERE scan_result <> 'SUCCESS')::int AS rejected_today,
                COUNT(*) FILTER (WHERE scan_result = 'REJECTED_USED')::int AS rejected_used,
                COUNT(*) FILTER (WHERE scan_result = 'REJECTED_WRONG_DATE')::int AS rejected_wrong_date,
                COUNT(*) FILTER (WHERE scan_result = 'REJECTED_INVALID')::int AS rejected_invalid
         FROM scan_logs
         WHERE (scanned_at AT TIME ZONE 'Asia/Jakarta')::date = $1::date`,
        [todayWib]
      ),
      query(
        `SELECT a.name AS attraction_name, l.name AS location_name,
                COUNT(sl.id) FILTER (WHERE sl.scan_result = 'SUCCESS')::int AS success_count,
                COUNT(sl.id) FILTER (WHERE sl.scan_result <> 'SUCCESS')::int AS rejected_count
         FROM attractions a
         JOIN locations l ON l.id = a.location_id
         LEFT JOIN scan_logs sl ON sl.attraction_id = a.id
           AND (sl.scanned_at AT TIME ZONE 'Asia/Jakarta')::date = $1::date
         GROUP BY a.id, a.name, l.name
         ORDER BY success_count DESC, a.name ASC`,
        [todayWib]
      ),
      query(
        `SELECT sl.id, sl.scan_result, sl.notes, sl.scanned_at,
                dt.ticket_code, tu.unit_code, tu.holder_name,
                a.name AS attraction_name, l.name AS location_name, u.full_name AS scanner_name
         FROM scan_logs sl
         LEFT JOIN digital_tickets dt ON dt.id = sl.ticket_id
         LEFT JOIN ticket_units tu ON tu.id = sl.unit_id
         JOIN attractions a ON a.id = sl.attraction_id
         JOIN locations l ON l.id = sl.location_id
         LEFT JOIN users u ON u.id = sl.scanner_user_id
         ORDER BY sl.scanned_at DESC
         LIMIT 30`
      )
    ]);

    return res.json({
      today_wib: todayWib,
      kpi: kpiRes.rows[0],
      by_attraction: attrRes.rows,
      recent_logs: recentRes.rows
    });
  } catch (err) {
    return sendServerError(res, err, 'ADMIN_GERBANG_LIVE');
  }
});

// ============================================================================
// 13. BULK IMPORT UNIVERSAL (JSON MAPPED ROWS + SAVEPOINT PER BARIS + AUDIT LOG)
// ============================================================================
router.post('/import/:entity', importLimiter, async (req, res) => {
  const entity = String(req.params.entity || '').trim().toLowerCase();
  const ENTITY_MAP = {
    locations: { target: 'LOCATIONS', roles: ['SUPER_ADMIN'] },
    attractions: { target: 'ATTRACTIONS', roles: ['SUPER_ADMIN'] },
    packages: { target: 'PACKAGES', roles: ['SUPER_ADMIN'] },
    promos: { target: 'PROMOS', roles: ['SUPER_ADMIN', 'MARKETING'] },
    staff: { target: 'STAFF', roles: ['SUPER_ADMIN'] }
  };

  const config = ENTITY_MAP[entity];
  if (!config) {
    return res.status(400).json({ error: 'Entitas import tidak valid (gunakan: locations, attractions, packages, promos, staff).' });
  }
  if (!config.roles.includes(req.user.role)) {
    return res.status(403).json({ error: 'Akses ditolak untuk import entitas ini.' });
  }

  const rows = Array.isArray(req.body?.rows) ? req.body.rows : [];
  const fileName = String(req.body?.file_name || `import-${entity}.csv`).trim().slice(0, 120);
  if (rows.length === 0) {
    return res.status(400).json({ error: 'Tidak ada baris data untuk diimpor.' });
  }
  if (rows.length > MAX_IMPORT_ROWS) {
    return res.status(400).json({ error: `Maksimal ${MAX_IMPORT_ROWS} baris per batch impor.` });
  }

  const client = await pool.connect();
  let inTx = false;
  try {
    const [locRes, attrRes] = await Promise.all([
      client.query('SELECT id, name, slug FROM locations'),
      client.query('SELECT id, name FROM attractions')
    ]);
    const locById = new Set(locRes.rows.map((l) => l.id));
    const locByKey = new Map();
    for (const l of locRes.rows) {
      locByKey.set(String(l.name).trim().toLowerCase(), l.id);
      locByKey.set(String(l.slug).trim().toLowerCase(), l.id);
    }
    const attrById = new Set(attrRes.rows.map((a) => a.id));
    const attrByName = new Map();
    for (const a of attrRes.rows) {
      attrByName.set(String(a.name).trim().toLowerCase(), a.id);
    }

    const todayWib = getTodayWib();
    const defaultValidUntil = addDays(todayWib, 30);

    let inserted = 0;
    let skipped = 0;
    const errors = [];
    const generatedCredentials = [];

    await client.query('BEGIN');
    inTx = true;

    for (let i = 0; i < rows.length; i++) {
      const row = rows[i] || {};
      const rowNum = i + 1;
      await client.query('SAVEPOINT sp_import_row');
      try {
        if (entity === 'locations') {
          const name = String(row.name || '').trim();
          const slug = toSlug(row.slug || name);
          const address = String(row.address || '').trim();
          const description = row.description ? String(row.description).trim() : null;
          const isActive = parseBoolFlexible(row.is_active, true);

          if (name.length < 2 || name.length > 150) throw new Error('Nama lokasi wajib 2–150 karakter.');
          if (!slug) throw new Error('Slug lokasi tidak valid.');
          if (address.length < 3) throw new Error('Alamat lokasi wajib diisi.');

          await client.query(
            `INSERT INTO locations (name, slug, address, description, is_active)
             VALUES ($1, $2, $3, $4, $5)`,
            [name, slug, address, description, isActive]
          );
        } else if (entity === 'attractions') {
          const name = String(row.name || '').trim();
          const rawLoc = String(row.location_id || row.location_name || row.location || '').trim();
          const locId = locById.has(rawLoc)
            ? rawLoc
            : locByKey.get(rawLoc.toLowerCase()) || locByKey.get(toSlug(rawLoc)) || null;
          const basePrice = parseNumberFlexible(row.base_price, 0);
          const isActive = parseBoolFlexible(row.is_active, true);

          if (!locId) throw new Error(`Lokasi "${rawLoc || '-'}" tidak ditemukan.`);
          if (name.length < 2 || name.length > 150) throw new Error('Nama wahana wajib 2–150 karakter.');
          if (!Number.isFinite(basePrice) || basePrice < 0 || basePrice > 100000000) {
            throw new Error('Harga dasar wahana tidak valid.');
          }

          await client.query(
            `INSERT INTO attractions (location_id, name, base_price, is_active)
             VALUES ($1, $2, $3, $4)`,
            [locId, name, basePrice, isActive]
          );
        } else if (entity === 'packages') {
          const name = String(row.name || '').trim();
          const description = row.description ? String(row.description).trim() : null;
          const packagePrice = parseNumberFlexible(row.package_price, NaN);
          const isActive = parseBoolFlexible(row.is_active, true);
          const rawAttrs = String(row.attraction_ids || row.attraction_names || row.attractions || '').trim();
          const tokens = rawAttrs
            .split(/[;,|]/)
            .map((t) => t.trim())
            .filter(Boolean);
          const resolvedAttrIds = [
            ...new Set(
              tokens
                .map((t) => (attrById.has(t) ? t : attrByName.get(t.toLowerCase()) || null))
                .filter(Boolean)
            )
          ];

          if (name.length < 2 || name.length > 150) throw new Error('Nama paket wajib 2–150 karakter.');
          if (!Number.isFinite(packagePrice) || packagePrice < 0 || packagePrice > 100000000) {
            throw new Error('Harga paket tidak valid.');
          }
          if (resolvedAttrIds.length === 0) throw new Error('Minimal 1 wahana valid wajib dicantumkan.');

          const pkgRes = await client.query(
            `INSERT INTO ticket_packages (name, description, package_price, is_active)
             VALUES ($1, $2, $3, $4) RETURNING id`,
            [name, description, packagePrice, isActive]
          );
          for (const attrId of resolvedAttrIds) {
            await client.query(
              'INSERT INTO package_attractions (package_id, attraction_id) VALUES ($1, $2) ON CONFLICT DO NOTHING',
              [pkgRes.rows[0].id, attrId]
            );
          }
        } else if (entity === 'promos') {
          const code = String(row.code || '').trim().toUpperCase();
          const title = row.title ? String(row.title).trim().slice(0, 150) : null;
          const rawType = String(row.discount_type || 'PERCENTAGE').trim().toUpperCase();
          const discountType = ['PERCENT', 'PERSEN', 'PERCENTAGE', '%'].includes(rawType)
            ? 'PERCENTAGE'
            : ['FIXED', 'NOMINAL', 'RP', 'RUPIAH'].includes(rawType)
              ? 'FIXED'
              : '';
          const discountValue = parseNumberFlexible(row.discount_value, NaN);
          const rawMaxDisc = parseNumberFlexible(row.max_discount, NaN);
          const maxDiscount =
            discountType === 'PERCENTAGE' && Number.isFinite(rawMaxDisc) && rawMaxDisc > 0
              ? rawMaxDisc
              : null;
          const minPurchase = parseNumberFlexible(row.min_purchase, 0);
          const quotaNum = Math.round(parseNumberFlexible(row.quota ?? row.usage_limit, 100));
          const validFrom = normalizeDateFlexible(row.valid_from || row.start_date) || todayWib;
          const validUntil = normalizeDateFlexible(row.valid_until || row.end_date) || defaultValidUntil;
          const isActive = parseBoolFlexible(row.is_active, true);

          if (!/^[A-Z0-9_-]{3,40}$/.test(code)) throw new Error('Kode promo harus 3–40 karakter alfanumerik/_/-.');
          if (!discountType) throw new Error('Tipe diskon harus PERCENTAGE atau FIXED.');
          if (!Number.isFinite(discountValue) || discountValue <= 0 || (discountType === 'PERCENTAGE' && discountValue > 100)) {
            throw new Error('Nilai diskon tidak valid.');
          }
          if (!Number.isFinite(minPurchase) || minPurchase < 0 || !Number.isInteger(quotaNum) || quotaNum < 1) {
            throw new Error('Min. pembelian atau kuota tidak valid.');
          }
          if (!isValidDateString(validFrom) || !isValidDateString(validUntil) || validUntil < validFrom) {
            throw new Error('Rentang tanggal berlaku tidak valid.');
          }

          await client.query(
            `INSERT INTO promos (code, title, discount_type, discount_value, max_discount, min_purchase, quota, valid_from, valid_until, is_active)
             VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)`,
            [code, title, discountType, discountValue, maxDiscount, minPurchase, quotaNum, validFrom, validUntil, isActive]
          );
        } else if (entity === 'staff') {
          const fullName = String(row.full_name || '').trim();
          const email = String(row.email || '').trim().toLowerCase();
          const phone = String(row.phone_number || '').trim();
          const nik = normalizeNik(row.nik);
          const birthDate = row.birth_date ? normalizeDateFlexible(row.birth_date) : null;
          const address = row.address ? String(row.address).trim().slice(0, 500) : null;
          const role = String(row.role || '').trim().toUpperCase();
          const assignedCounter = row.assigned_counter ? String(row.assigned_counter).trim().slice(0, 100) : null;
          const isActive = parseBoolFlexible(row.is_active, true);
          let plainPassword = String(row.password || '').trim();
          let autoGenerated = false;

          if (fullName.length < 2 || fullName.length > 150) throw new Error('Nama lengkap wajib 2–150 karakter.');
          if (!isValidEmail(email)) throw new Error('Format email tidak valid.');
          if (!isValidPhone(phone)) throw new Error('Format nomor HP/WA tidak valid.');
          if (!isValidNik(nik)) throw new Error('Format NIK tidak valid (hanya angka, 8–20 digit).');
          if (birthDate && !isValidDateString(birthDate)) throw new Error('Format tanggal lahir tidak valid (YYYY-MM-DD).');
          if (!STAFF_IMPORT_ROLES.has(role)) {
            throw new Error('Role staf tidak valid (gunakan: MANAJEMEN, KEUANGAN, MARKETING, CS_TICKETING, LOKET_UTAMA, SUB_LOKET, atau SCANNER).');
          }

          if (!plainPassword) {
            plainPassword = crypto.randomBytes(9).toString('base64url');
            autoGenerated = true;
          } else if (plainPassword.length < 8 || plainPassword.length > 72) {
            throw new Error('Password harus 8–72 karakter.');
          }

          const hash = await bcrypt.hash(plainPassword, 10);
          await client.query(
            `INSERT INTO users (full_name, email, password_hash, phone_number, nik, birth_date, address, role, assigned_counter, is_active)
             VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)`,
            [fullName, email, hash, phone, nik, birthDate, address, role, assignedCounter, isActive]
          );

          if (autoGenerated) {
            generatedCredentials.push({ email, full_name: fullName, role, temp_password: plainPassword });
          }
        }

        await client.query('RELEASE SAVEPOINT sp_import_row');
        inserted++;
      } catch (rowErr) {
        await client.query('ROLLBACK TO SAVEPOINT sp_import_row');
        skipped++;
        const reason =
          rowErr.code === '23505'
            ? 'Data duplikat (kode/slug/email sudah ada).'
            : rowErr.message || 'Baris gagal divalidasi.';
        if (errors.length < 50) {
          errors.push({ row: rowNum, reason });
        }
      }
    }

    await client.query(
      `INSERT INTO import_logs (admin_user_id, target_entity, file_name, total_rows, inserted_rows, skipped_rows)
       VALUES ($1, $2, $3, $4, $5, $6)`,
      [req.user.id, config.target, fileName, rows.length, inserted, skipped]
    );

    await client.query('COMMIT');
    inTx = false;

    return res.json({
      target_entity: config.target,
      file_name: fileName,
      total_rows: rows.length,
      inserted_rows: inserted,
      skipped_rows: skipped,
      errors,
      generated_credentials: generatedCredentials
    });
  } catch (err) {
    if (inTx) await client.query('ROLLBACK');
    return sendServerError(res, err, 'ADMIN_BULK_IMPORT');
  } finally {
    client.release();
  }
});

router.get('/import-logs', requireRoles('SUPER_ADMIN', 'MARKETING'), async (req, res) => {
  try {
    const params = [];
    const conds = [];

    if (req.user.role === 'MARKETING') {
      conds.push("il.target_entity = 'PROMOS'");
    } else if (req.query.target_entity) {
      params.push(String(req.query.target_entity).trim().toUpperCase());
      conds.push(`il.target_entity = $${params.length}`);
    }

    const where = conds.length ? `WHERE ${conds.join(' AND ')}` : '';
    const result = await query(
      `SELECT il.id, il.target_entity, il.file_name, il.total_rows, il.inserted_rows, il.skipped_rows,
              il.imported_at, il.imported_at AS created_at,
              u.full_name AS admin_name, u.email AS admin_email
       FROM import_logs il
       LEFT JOIN users u ON u.id = il.admin_user_id
       ${where}
       ORDER BY il.imported_at DESC
       LIMIT 200`,
      params
    );
    return res.json({ import_logs: result.rows });
  } catch (err) {
    return sendServerError(res, err, 'ADMIN_IMPORT_LOGS');
  }
});

export default router;