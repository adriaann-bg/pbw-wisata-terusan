-- Skema Database Neon PostgreSQL — Sistem Ticketing Wisata Terusan Terintegrasi
CREATE EXTENSION IF NOT EXISTS "pgcrypto";

DO $$ BEGIN
  CREATE TYPE user_role AS ENUM ('SUPER_ADMIN', 'LOKET_UTAMA', 'SUB_LOKET', 'SCANNER', 'MEMBER');
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

DO $$ BEGIN
  CREATE TYPE discount_type_enum AS ENUM ('PERCENTAGE', 'FIXED');
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

DO $$ BEGIN
  CREATE TYPE order_type_enum AS ENUM ('BUNDLING', 'CUSTOM');
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

DO $$ BEGIN
  CREATE TYPE sales_channel_enum AS ENUM ('WEB', 'LOKET_UTAMA', 'SUB_LOKET');
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

DO $$ BEGIN
  CREATE TYPE payment_status_enum AS ENUM ('PENDING', 'PAID', 'EXPIRED', 'FAILED');
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

DO $$ BEGIN
  CREATE TYPE ticket_status_enum AS ENUM ('ACTIVE', 'PARTIALLY_USED', 'COMPLETED', 'EXPIRED');
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

DO $$ BEGIN
  CREATE TYPE usage_status_enum AS ENUM ('BELUM_DIGUNAKAN', 'SUDAH_DIGUNAKAN');
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

DO $$ BEGIN
  CREATE TYPE scan_result_enum AS ENUM ('SUCCESS', 'REJECTED_USED', 'REJECTED_WRONG_DATE', 'REJECTED_INVALID');
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

DO $$ BEGIN
  CREATE TYPE reschedule_status_enum AS ENUM ('PENDING_WA_CONFIRM', 'APPROVED', 'REJECTED');
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

CREATE TABLE IF NOT EXISTS users (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  full_name VARCHAR(150) NOT NULL,
  email VARCHAR(150) UNIQUE NOT NULL,
  password_hash TEXT NOT NULL,
  phone_number VARCHAR(30) NOT NULL,
  role user_role NOT NULL DEFAULT 'MEMBER',
  assigned_counter VARCHAR(100),
  is_active BOOLEAN NOT NULL DEFAULT TRUE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS password_otps (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  otp_hash TEXT NOT NULL,
  expires_at TIMESTAMPTZ NOT NULL,
  is_used BOOLEAN NOT NULL DEFAULT FALSE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS locations (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  name VARCHAR(150) NOT NULL,
  slug VARCHAR(150) UNIQUE NOT NULL,
  address TEXT NOT NULL,
  description TEXT,
  is_active BOOLEAN NOT NULL DEFAULT TRUE
);

CREATE TABLE IF NOT EXISTS attractions (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  location_id UUID NOT NULL REFERENCES locations(id) ON DELETE CASCADE,
  name VARCHAR(150) NOT NULL,
  base_price NUMERIC(12, 2) NOT NULL DEFAULT 0,
  is_active BOOLEAN NOT NULL DEFAULT TRUE
);

CREATE TABLE IF NOT EXISTS ticket_packages (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  name VARCHAR(150) NOT NULL,
  description TEXT,
  package_price NUMERIC(12, 2) NOT NULL,
  is_active BOOLEAN NOT NULL DEFAULT TRUE
);

CREATE TABLE IF NOT EXISTS package_attractions (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  package_id UUID NOT NULL REFERENCES ticket_packages(id) ON DELETE CASCADE,
  attraction_id UUID NOT NULL REFERENCES attractions(id) ON DELETE CASCADE,
  UNIQUE(package_id, attraction_id)
);

CREATE TABLE IF NOT EXISTS promos (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  code VARCHAR(50) UNIQUE NOT NULL,
  discount_type discount_type_enum NOT NULL,
  discount_value NUMERIC(12, 2) NOT NULL,
  min_purchase NUMERIC(12, 2) NOT NULL DEFAULT 0,
  quota INT NOT NULL DEFAULT 100,
  used_count INT NOT NULL DEFAULT 0,
  valid_from DATE NOT NULL,
  valid_until DATE NOT NULL,
  is_active BOOLEAN NOT NULL DEFAULT TRUE
);

CREATE TABLE IF NOT EXISTS orders (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  order_code VARCHAR(50) UNIQUE NOT NULL,
  user_id UUID REFERENCES users(id) ON DELETE SET NULL,
  promo_id UUID REFERENCES promos(id) ON DELETE SET NULL,
  session_token VARCHAR(128) NOT NULL,
  customer_name VARCHAR(150) NOT NULL,
  customer_email VARCHAR(150) NOT NULL,
  customer_phone VARCHAR(30) NOT NULL,
  order_type order_type_enum NOT NULL,
  sales_channel sales_channel_enum NOT NULL DEFAULT 'WEB',
  counter_name VARCHAR(100),
  visit_date DATE NOT NULL,
  quantity INT NOT NULL DEFAULT 1,
  subtotal_amount NUMERIC(12, 2) NOT NULL,
  discount_amount NUMERIC(12, 2) NOT NULL DEFAULT 0,
  total_amount NUMERIC(12, 2) NOT NULL,
  payment_status payment_status_enum NOT NULL DEFAULT 'PENDING',
  qris_reference_id VARCHAR(150),
  qris_payload_url TEXT,
  paid_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS order_items (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  order_id UUID NOT NULL REFERENCES orders(id) ON DELETE CASCADE,
  package_id UUID REFERENCES ticket_packages(id) ON DELETE SET NULL,
  attraction_id UUID REFERENCES attractions(id) ON DELETE SET NULL,
  item_name VARCHAR(150) NOT NULL,
  unit_price NUMERIC(12, 2) NOT NULL,
  quantity INT NOT NULL DEFAULT 1
);

CREATE TABLE IF NOT EXISTS digital_tickets (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  order_id UUID NOT NULL REFERENCES orders(id) ON DELETE CASCADE,
  ticket_code VARCHAR(50) UNIQUE NOT NULL,
  token_hash VARCHAR(128) UNIQUE NOT NULL,
  qr_encrypted_payload TEXT NOT NULL,
  pdf_storage_url TEXT,
  active_visit_date DATE NOT NULL,
  ticket_status ticket_status_enum NOT NULL DEFAULT 'ACTIVE',
  email_sent_at TIMESTAMPTZ,
  thank_you_email_sent_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS ticket_attraction_quotas (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  ticket_id UUID NOT NULL REFERENCES digital_tickets(id) ON DELETE CASCADE,
  attraction_id UUID NOT NULL REFERENCES attractions(id) ON DELETE CASCADE,
  total_pax INT NOT NULL DEFAULT 1,
  used_pax INT NOT NULL DEFAULT 0,
  usage_status usage_status_enum NOT NULL DEFAULT 'BELUM_DIGUNAKAN',
  last_scanned_at TIMESTAMPTZ,
  UNIQUE(ticket_id, attraction_id)
);

CREATE TABLE IF NOT EXISTS ticket_units (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  ticket_id UUID NOT NULL REFERENCES digital_tickets(id) ON DELETE CASCADE,
  unit_number INT NOT NULL,
  unit_code VARCHAR(60) UNIQUE NOT NULL,
  holder_name VARCHAR(150) NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE(ticket_id, unit_number)
);

CREATE TABLE IF NOT EXISTS unit_attraction_usages (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  unit_id UUID NOT NULL REFERENCES ticket_units(id) ON DELETE CASCADE,
  attraction_id UUID NOT NULL REFERENCES attractions(id) ON DELETE CASCADE,
  usage_status usage_status_enum NOT NULL DEFAULT 'BELUM_DIGUNAKAN',
  scanned_at TIMESTAMPTZ,
  UNIQUE(unit_id, attraction_id)
);

CREATE TABLE IF NOT EXISTS reschedule_requests (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  ticket_id UUID NOT NULL REFERENCES digital_tickets(id) ON DELETE CASCADE,
  old_visit_date DATE NOT NULL,
  new_visit_date DATE NOT NULL,
  reason TEXT,
  status reschedule_status_enum NOT NULL DEFAULT 'PENDING_WA_CONFIRM',
  requested_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS scan_logs (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  ticket_id UUID REFERENCES digital_tickets(id) ON DELETE SET NULL,
  unit_id UUID REFERENCES ticket_units(id) ON DELETE SET NULL,
  attraction_id UUID NOT NULL REFERENCES attractions(id) ON DELETE CASCADE,
  location_id UUID NOT NULL REFERENCES locations(id) ON DELETE CASCADE,
  scanner_user_id UUID REFERENCES users(id) ON DELETE SET NULL,
  scan_result scan_result_enum NOT NULL,
  notes TEXT,
  scanned_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS import_logs (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  admin_user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  target_entity VARCHAR(50) NOT NULL,
  file_name VARCHAR(255) NOT NULL,
  total_rows INT NOT NULL DEFAULT 0,
  inserted_rows INT NOT NULL DEFAULT 0,
  skipped_rows INT NOT NULL DEFAULT 0,
  error_summary TEXT,
  imported_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_orders_session ON orders(session_token);
CREATE INDEX IF NOT EXISTS idx_orders_qris_ref ON orders(qris_reference_id);
CREATE INDEX IF NOT EXISTS idx_tickets_token_hash ON digital_tickets(token_hash);
CREATE INDEX IF NOT EXISTS idx_quotas_ticket ON ticket_attraction_quotas(ticket_id);
CREATE INDEX IF NOT EXISTS idx_ticket_units_ticket ON ticket_units(ticket_id);
CREATE INDEX IF NOT EXISTS idx_ticket_units_code ON ticket_units(unit_code);
CREATE INDEX IF NOT EXISTS idx_unit_usages_unit ON unit_attraction_usages(unit_id);
CREATE INDEX IF NOT EXISTS idx_scan_logs_scanned_at ON scan_logs(scanned_at);