-- Migrasi Gelombang 1: Master ID Pelanggan (customer_code), deduplikasi, & isolasi unit/add-on
BEGIN;

CREATE SEQUENCE IF NOT EXISTS customer_code_seq START WITH 1 INCREMENT BY 1;

CREATE TABLE IF NOT EXISTS customers (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  customer_code VARCHAR(32) UNIQUE NOT NULL,
  user_id UUID UNIQUE REFERENCES users(id) ON DELETE SET NULL,
  canonical_email VARCHAR(150) UNIQUE NOT NULL,
  full_name VARCHAR(150) NOT NULL,
  phone_number VARCHAR(30) NOT NULL,
  customer_type VARCHAR(20) NOT NULL DEFAULT 'GUEST_BUYER',
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

ALTER TABLE orders
  ADD COLUMN IF NOT EXISTS customer_id UUID REFERENCES customers(id) ON DELETE SET NULL,
  ADD COLUMN IF NOT EXISTS created_by_user_id UUID REFERENCES users(id) ON DELETE SET NULL,
  ADD COLUMN IF NOT EXISTS pos_payment_method VARCHAR(30),
  ADD COLUMN IF NOT EXISTS parent_order_id UUID REFERENCES orders(id) ON DELETE SET NULL,
  ADD COLUMN IF NOT EXISTS parent_ticket_id UUID REFERENCES digital_tickets(id) ON DELETE SET NULL,
  ADD COLUMN IF NOT EXISTS is_addon BOOLEAN NOT NULL DEFAULT FALSE;

ALTER TABLE reschedule_requests
  ADD COLUMN IF NOT EXISTS processed_by_user_id UUID REFERENCES users(id) ON DELETE SET NULL,
  ADD COLUMN IF NOT EXISTS processed_note TEXT,
  ADD COLUMN IF NOT EXISTS processed_at TIMESTAMPTZ;

ALTER TABLE unit_attraction_usages
  ADD COLUMN IF NOT EXISTS source_order_id UUID REFERENCES orders(id) ON DELETE SET NULL,
  ADD COLUMN IF NOT EXISTS is_addon BOOLEAN NOT NULL DEFAULT FALSE;

-- Backfill customers dari users (MEMBER)
INSERT INTO customers (customer_code, user_id, canonical_email, full_name, phone_number, customer_type, created_at)
SELECT
  'CUST-' || TO_CHAR(NOW() AT TIME ZONE 'Asia/Jakarta', 'YYMMDD') || '-' || LPAD(NEXTVAL('customer_code_seq')::text, 5, '0'),
  u.id,
  LOWER(TRIM(u.email)),
  u.full_name,
  u.phone_number,
  'MEMBER',
  u.created_at
FROM users u
WHERE u.role = 'MEMBER'
ON CONFLICT (canonical_email) DO UPDATE
SET user_id = COALESCE(customers.user_id, EXCLUDED.user_id),
    customer_type = 'MEMBER',
    updated_at = NOW();

-- Backfill customers dari orders guest (deduplikasi per LOWER(customer_email))
WITH distinct_guests AS (
  SELECT DISTINCT ON (LOWER(TRIM(customer_email)))
    LOWER(TRIM(customer_email)) AS email_key,
    customer_name,
    customer_phone,
    created_at
  FROM orders
  WHERE customer_email IS NOT NULL AND TRIM(customer_email) <> ''
  ORDER BY LOWER(TRIM(customer_email)), created_at DESC
)
INSERT INTO customers (customer_code, canonical_email, full_name, phone_number, customer_type, created_at)
SELECT
  'CUST-' || TO_CHAR(NOW() AT TIME ZONE 'Asia/Jakarta', 'YYMMDD') || '-' || LPAD(NEXTVAL('customer_code_seq')::text, 5, '0'),
  g.email_key,
  g.customer_name,
  g.customer_phone,
  'GUEST_BUYER',
  g.created_at
FROM distinct_guests g
ON CONFLICT (canonical_email) DO NOTHING;

-- Hubungkan orders.customer_id
UPDATE orders o
SET customer_id = c.id
FROM customers c
WHERE o.customer_id IS NULL
  AND (
    (o.user_id IS NOT NULL AND c.user_id = o.user_id)
    OR LOWER(TRIM(o.customer_email)) = c.canonical_email
  );

CREATE INDEX IF NOT EXISTS idx_orders_customer_id ON orders(customer_id);
CREATE INDEX IF NOT EXISTS idx_orders_parent_ticket ON orders(parent_ticket_id) WHERE is_addon = TRUE;
CREATE INDEX IF NOT EXISTS idx_customers_code ON customers(customer_code);
CREATE INDEX IF NOT EXISTS idx_unit_usages_source_order ON unit_attraction_usages(source_order_id);

COMMIT;