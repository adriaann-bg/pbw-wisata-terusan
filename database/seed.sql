-- Data Awal (Seeding) Destinasi Wisata Terusan, Wahana, Paket, Promo & Akun Default
-- Password default semua akun uji coba: Password123! (hash bcrypt)
INSERT INTO users (full_name, email, password_hash, phone_number, role, assigned_counter)
VALUES
  ('Super Admin Wisata', 'admin@wisataterusan.id', '$2a$10$8K1p/a0dL1LXMIgoEDFrwOfMQ1zQ9x5U9kZ6E5vO8Y1Q7p4Z6mQ1W', '628111111111', 'SUPER_ADMIN', NULL),
  ('Manajemen Operasional', 'manajemen@wisataterusan.id', '$2a$10$8K1p/a0dL1LXMIgoEDFrwOfMQ1zQ9x5U9kZ6E5vO8Y1Q7p4Z6mQ1W', '628111111112', 'MANAJEMEN', NULL),
  ('Staf Keuangan', 'keuangan@wisataterusan.id', '$2a$10$8K1p/a0dL1LXMIgoEDFrwOfMQ1zQ9x5U9kZ6E5vO8Y1Q7p4Z6mQ1W', '628111111113', 'KEUANGAN', NULL),
  ('Staf Marketing', 'marketing@wisataterusan.id', '$2a$10$8K1p/a0dL1LXMIgoEDFrwOfMQ1zQ9x5U9kZ6E5vO8Y1Q7p4Z6mQ1W', '628111111114', 'MARKETING', NULL),
  ('Customer Service Ticketing', 'cs@wisataterusan.id', '$2a$10$8K1p/a0dL1LXMIgoEDFrwOfMQ1zQ9x5U9kZ6E5vO8Y1Q7p4Z6mQ1W', '628111111115', 'CS_TICKETING', 'CS Center Online'),
  ('Kasir Loket Utama', 'loket.utama@wisataterusan.id', '$2a$10$8K1p/a0dL1LXMIgoEDFrwOfMQ1zQ9x5U9kZ6E5vO8Y1Q7p4Z6mQ1W', '628122222222', 'LOKET_UTAMA', 'Loket Pusat Gerbang A'),
  ('Kasir Sub-Loket Zoo', 'subloket.zoo@wisataterusan.id', '$2a$10$8K1p/a0dL1LXMIgoEDFrwOfMQ1zQ9x5U9kZ6E5vO8Y1Q7p4Z6mQ1W', '628133333333', 'SUB_LOKET', 'Sub-Loket Batu Secret Zoo'),
  ('Petugas Scanner 1', 'scanner1@wisataterusan.id', '$2a$10$8K1p/a0dL1LXMIgoEDFrwOfMQ1zQ9x5U9kZ6E5vO8Y1Q7p4Z6mQ1W', '628144444444', 'SCANNER', 'Gate Wahana Utama'),
  ('Member Wisatawan', 'member@wisataterusan.id', '$2a$10$8K1p/a0dL1LXMIgoEDFrwOfMQ1zQ9x5U9kZ6E5vO8Y1Q7p4Z6mQ1W', '628155555555', 'MEMBER', NULL)
ON CONFLICT (email) DO NOTHING;

INSERT INTO locations (id, name, slug, address, description)
VALUES
  ('11111111-1111-1111-1111-111111111101', 'Jatim Park 1', 'jatim-park-1', 'Jl. Kartika No. 2, Kota Batu', 'Taman rekreasi keluarga, wahana edukasi sains, dan roller coaster.'),
  ('11111111-1111-1111-1111-111111111102', 'Batu Secret Zoo', 'batu-secret-zoo', 'Jl. Oro-Oro Ombo No. 9, Kota Batu', 'Kebun binatang modern interaktif dengan ratusan spesies satwa.'),
  ('11111111-1111-1111-1111-111111111103', 'Museum Angkut', 'museum-angkut', 'Jl. Terusan Sultan Agung No. 2, Kota Batu', 'Museum transportasi terlengkap dengan zona tematik dunia.')
ON CONFLICT (slug) DO NOTHING;

INSERT INTO attractions (id, location_id, name, base_price)
VALUES
  ('22222222-2222-2222-2222-222222222201', '11111111-1111-1111-1111-111111111101', 'Science Center & Galeri', 45000),
  ('22222222-2222-2222-2222-222222222202', '11111111-1111-1111-1111-111111111101', 'Superman Coaster', 55000),
  ('22222222-2222-2222-2222-222222222203', '11111111-1111-1111-1111-111111111102', 'Zona Savanah & Aquarium', 65000),
  ('22222222-2222-2222-2222-222222222204', '11111111-1111-1111-1111-111111111102', 'River Adventure Safari', 50000),
  ('22222222-2222-2222-2222-222222222205', '11111111-1111-1111-1111-111111111103', 'Zona Eropa & Hollywood', 60000),
  ('22222222-2222-2222-2222-222222222206', '11111111-1111-1111-1111-111111111103', 'Pasar Apung Nusantara', 35000)
ON CONFLICT DO NOTHING;

INSERT INTO ticket_packages (id, name, description, package_price)
VALUES
  ('33333333-3333-3333-3333-333333333301', 'Paket Terusan 2 Lokasi (JTP 1 + Zoo)', 'Akses hemat 4 wahana pilihan di Jatim Park 1 dan Batu Secret Zoo.', 175000),
  ('33333333-3333-3333-3333-333333333302', 'Paket Terusan Lengkap 3 Lokasi', 'Akses penuh seluruh 6 wahana utama di JTP 1, Batu Secret Zoo, dan Museum Angkut.', 250000)
ON CONFLICT DO NOTHING;

INSERT INTO package_attractions (package_id, attraction_id)
VALUES
  ('33333333-3333-3333-3333-333333333301', '22222222-2222-2222-2222-222222222201'),
  ('33333333-3333-3333-3333-333333333301', '22222222-2222-2222-2222-222222222202'),
  ('33333333-3333-3333-3333-333333333301', '22222222-2222-2222-2222-222222222203'),
  ('33333333-3333-3333-3333-333333333301', '22222222-2222-2222-2222-222222222204'),
  ('33333333-3333-3333-3333-333333333302', '22222222-2222-2222-2222-222222222201'),
  ('33333333-3333-3333-3333-333333333302', '22222222-2222-2222-2222-222222222202'),
  ('33333333-3333-3333-3333-333333333302', '22222222-2222-2222-2222-222222222203'),
  ('33333333-3333-3333-3333-333333333302', '22222222-2222-2222-2222-222222222204'),
  ('33333333-3333-3333-3333-333333333302', '22222222-2222-2222-2222-222222222205'),
  ('33333333-3333-3333-3333-333333333302', '22222222-2222-2222-2222-222222222206')
ON CONFLICT DO NOTHING;

INSERT INTO promos (code, discount_type, discount_value, min_purchase, quota, valid_from, valid_until)
VALUES
  ('LIBURAN15', 'PERCENTAGE', 15, 100000, 500, '2026-12-01', '2027-01-31'),
  ('HEMAT25K', 'FIXED', 25000, 150000, 300, '2026-12-01', '2027-01-31')
ON CONFLICT (code) DO NOTHING;