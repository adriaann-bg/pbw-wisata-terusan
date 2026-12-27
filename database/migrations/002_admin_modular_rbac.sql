-- ============================================================================
-- Migrasi 002: Ekspansi Role RBAC (8 Role Internal + MEMBER), Audit POS/Shift,
--              Kolom Approval Re-schedule, dan Indeks Performa Admin Modular
-- ============================================================================

-- BAGIAN A: Jalankan baris ALTER TYPE ini terlebih dahulu (auto-commit)
ALTER TYPE user_role ADD VALUE IF NOT EXISTS 'MANAJEMEN';
ALTER TYPE user_role ADD VALUE IF NOT EXISTS 'KEUANGAN';
ALTER TYPE user_role ADD VALUE IF NOT EXISTS 'MARKETING';
ALTER TYPE user_role ADD VALUE IF NOT EXISTS 'CS_TICKETING';

-- BAGIAN B: Jalankan setelah Bagian A selesai (idempoten, aman dijalankan ulang)
ALTER TABLE orders
  ADD COLUMN IF NOT EXISTS pos_payment_method VARCHAR(30),
  ADD COLUMN IF NOT EXISTS created_by_user_id UUID REFERENCES users(id) ON DELETE SET NULL;

ALTER TABLE reschedule_requests
  ADD COLUMN IF NOT EXISTS processed_by_user_id UUID REFERENCES users(id) ON DELETE SET NULL,
  ADD COLUMN IF NOT EXISTS processed_note TEXT,
  ADD COLUMN IF NOT EXISTS processed_at TIMESTAMPTZ;

CREATE INDEX IF NOT EXISTS idx_orders_email_lower ON orders (LOWER(customer_email));
CREATE INDEX IF NOT EXISTS idx_orders_visit_date ON orders (visit_date);
CREATE INDEX IF NOT EXISTS idx_orders_user_id ON orders (user_id);
CREATE INDEX IF NOT EXISTS idx_orders_sales_channel ON orders (sales_channel);
CREATE INDEX IF NOT EXISTS idx_orders_payment_status ON orders (payment_status);
CREATE INDEX IF NOT EXISTS idx_orders_created_by ON orders (created_by_user_id);
CREATE INDEX IF NOT EXISTS idx_reschedule_status ON reschedule_requests (status);
CREATE INDEX IF NOT EXISTS idx_reschedule_ticket ON reschedule_requests (ticket_id);
CREATE INDEX IF NOT EXISTS idx_scan_logs_scanned_at ON scan_logs (scanned_at);