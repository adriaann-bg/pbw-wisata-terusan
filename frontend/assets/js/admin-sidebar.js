import { getStoredUser, clearAuthSession, escapeHtml, safeUrl } from '/assets/js/app.js';

export const INTERNAL_ROLES = [
  'SUPER_ADMIN',
  'MANAJEMEN',
  'KEUANGAN',
  'MARKETING',
  'CS_TICKETING',
  'LOKET_UTAMA',
  'SUB_LOKET',
  'SCANNER'
];

export const ALL_NON_SCANNER_ROLES = [
  'SUPER_ADMIN',
  'MANAJEMEN',
  'KEUANGAN',
  'MARKETING',
  'CS_TICKETING',
  'LOKET_UTAMA',
  'SUB_LOKET'
];

export const ROLE_LABELS = {
  SUPER_ADMIN: 'Super Admin',
  MANAJEMEN: 'Manajemen',
  KEUANGAN: 'Keuangan',
  MARKETING: 'Marketing',
  CS_TICKETING: 'CS Ticketing',
  LOKET_UTAMA: 'Loket Utama',
  SUB_LOKET: 'Sub-Loket',
  SCANNER: 'Scanner Gerbang'
};

export const MODULE_DEFS = {
  loket: {
    key: 'loket',
    label: 'Loket & POS',
    tag: 'OPERASIONAL KASIR',
    homeHref: '/admin/loket/',
    roles: ['SUPER_ADMIN', 'LOKET_UTAMA', 'SUB_LOKET'],
    items: [
      { key: 'index', label: 'Ringkasan Shift', href: '/admin/loket/', roles: ['SUPER_ADMIN', 'LOKET_UTAMA', 'SUB_LOKET'] },
      { key: 'pos', label: 'Kasir Walk-In (POS)', href: '/admin/loket/pos', roles: ['SUPER_ADMIN', 'LOKET_UTAMA', 'SUB_LOKET'] },
      { key: 'cetak-gelang', label: 'Cetak Tiket & Gelang', href: '/admin/loket/cetak-gelang', roles: ['SUPER_ADMIN', 'LOKET_UTAMA', 'SUB_LOKET'] },
      { key: 'rekap-shift', label: 'Rekap Setoran Shift', href: '/admin/loket/rekap-shift', roles: ['SUPER_ADMIN', 'LOKET_UTAMA', 'SUB_LOKET'] }
    ],
    relatedCustomers: {
      master: { label: 'Master Data Pengunjung', roles: ['SUPER_ADMIN', 'LOKET_UTAMA', 'SUB_LOKET'] },
      history: { label: 'Cek Riwayat Pelanggan', roles: ['SUPER_ADMIN', 'LOKET_UTAMA', 'SUB_LOKET'] }
    }
  },
  transaksi: {
    key: 'transaksi',
    label: 'Transaksi & Tiket',
    tag: 'PESANAN',
    homeHref: '/admin/transaksi/',
    roles: ['SUPER_ADMIN', 'MANAJEMEN', 'KEUANGAN', 'CS_TICKETING', 'LOKET_UTAMA', 'SUB_LOKET'],
    items: [
      { key: 'index', label: 'Ringkasan Order', href: '/admin/transaksi/', roles: ['SUPER_ADMIN', 'MANAJEMEN', 'KEUANGAN', 'CS_TICKETING', 'LOKET_UTAMA', 'SUB_LOKET'] },
      { key: 'pesanan', label: 'Daftar Pesanan', href: '/admin/transaksi/pesanan', roles: ['SUPER_ADMIN', 'MANAJEMEN', 'KEUANGAN', 'CS_TICKETING', 'LOKET_UTAMA', 'SUB_LOKET'] },
      { key: 'tiket', label: 'Cari Tiket & Kuota', href: '/admin/transaksi/tiket', roles: ['SUPER_ADMIN', 'MANAJEMEN', 'KEUANGAN', 'CS_TICKETING', 'LOKET_UTAMA', 'SUB_LOKET'] }
    ],
    relatedCustomers: {
      master: { label: 'Master Data Pengunjung', roles: ['SUPER_ADMIN', 'MANAJEMEN', 'CS_TICKETING', 'LOKET_UTAMA', 'SUB_LOKET'] },
      history: { label: 'Cek Riwayat Pelanggan', roles: ['SUPER_ADMIN', 'MANAJEMEN', 'KEUANGAN', 'CS_TICKETING', 'LOKET_UTAMA', 'SUB_LOKET'] }
    }
  },
  pengunjung: {
    key: 'pengunjung',
    label: 'Pengunjung',
    tag: 'DATA PELANGGAN',
    homeHref: '/admin/pengunjung/',
    roles: ALL_NON_SCANNER_ROLES,
    items: [
      { key: 'index', label: 'Ringkasan Pengunjung', href: '/admin/pengunjung/', roles: ['SUPER_ADMIN', 'MANAJEMEN', 'MARKETING', 'CS_TICKETING', 'LOKET_UTAMA', 'SUB_LOKET'] },
      { key: 'master', label: 'Master Data Pengunjung', href: '/admin/pengunjung/master', roles: ['SUPER_ADMIN', 'MANAJEMEN', 'MARKETING', 'CS_TICKETING', 'LOKET_UTAMA', 'SUB_LOKET'] },
      { key: 'riwayat', label: 'Cek Riwayat Pelanggan', href: '/admin/pengunjung/riwayat', roles: ALL_NON_SCANNER_ROLES }
    ],
    relatedCustomers: null
  },
  layanan: {
    key: 'layanan',
    label: 'Layanan & Re-schedule',
    tag: 'LAYANAN CS',
    homeHref: '/admin/layanan/',
    roles: ['SUPER_ADMIN', 'CS_TICKETING', 'LOKET_UTAMA'],
    items: [
      { key: 'index', label: 'Antrean Layanan', href: '/admin/layanan/', roles: ['SUPER_ADMIN', 'CS_TICKETING', 'LOKET_UTAMA'] },
      { key: 'approval', label: 'Approval Re-schedule', href: '/admin/layanan/approval', roles: ['SUPER_ADMIN', 'CS_TICKETING'] },
      { key: 'override', label: 'Manual Override Hari H', href: '/admin/layanan/override', roles: ['SUPER_ADMIN', 'LOKET_UTAMA'] },
      { key: 'riwayat', label: 'Riwayat Perubahan Jadwal', href: '/admin/layanan/riwayat', roles: ['SUPER_ADMIN', 'CS_TICKETING', 'LOKET_UTAMA'] }
    ],
    relatedCustomers: {
      master: { label: 'Master Data Pengunjung', roles: ['SUPER_ADMIN', 'CS_TICKETING', 'LOKET_UTAMA'] },
      history: { label: 'Cek Riwayat Pelanggan', roles: ['SUPER_ADMIN', 'CS_TICKETING', 'LOKET_UTAMA'] }
    }
  },
  keuangan: {
    key: 'keuangan',
    label: 'Keuangan & Rekonsiliasi',
    tag: 'FINANCE',
    homeHref: '/admin/keuangan/',
    roles: ['SUPER_ADMIN', 'MANAJEMEN', 'KEUANGAN', 'LOKET_UTAMA', 'SUB_LOKET'],
    items: [
      { key: 'index', label: 'Ringkasan Omzet', href: '/admin/keuangan/', roles: ['SUPER_ADMIN', 'MANAJEMEN', 'KEUANGAN', 'LOKET_UTAMA', 'SUB_LOKET'] },
      { key: 'pendapatan', label: 'Pendapatan Kotor & Bersih', href: '/admin/keuangan/pendapatan', roles: ['SUPER_ADMIN', 'MANAJEMEN', 'KEUANGAN'] },
      { key: 'kanal', label: 'Perbandingan Kanal', href: '/admin/keuangan/kanal', roles: ['SUPER_ADMIN', 'MANAJEMEN', 'KEUANGAN'] },
      { key: 'setoran-kasir', label: 'Setoran Kasir', href: '/admin/keuangan/setoran-kasir', roles: ['SUPER_ADMIN', 'MANAJEMEN', 'KEUANGAN', 'LOKET_UTAMA', 'SUB_LOKET'] }
    ],
    relatedCustomers: {
      history: { label: 'Cek Riwayat Pembayaran', roles: ['SUPER_ADMIN', 'MANAJEMEN', 'KEUANGAN', 'LOKET_UTAMA', 'SUB_LOKET'] }
    }
  },
  laporan: {
    key: 'laporan',
    label: 'Laporan & Analitik',
    tag: 'ANALITIK',
    homeHref: '/admin/laporan/',
    roles: ['SUPER_ADMIN', 'MANAJEMEN', 'KEUANGAN', 'MARKETING'],
    items: [
      { key: 'index', label: 'Ringkasan Eksekutif', href: '/admin/laporan/', roles: ['SUPER_ADMIN', 'MANAJEMEN', 'KEUANGAN', 'MARKETING'] },
      { key: 'pengunjung', label: 'Tren Pengunjung', href: '/admin/laporan/pengunjung', roles: ['SUPER_ADMIN', 'MANAJEMEN'] },
      { key: 'kepadatan', label: 'Kepadatan Wahana', href: '/admin/laporan/kepadatan', roles: ['SUPER_ADMIN', 'MANAJEMEN'] },
      { key: 'no-show', label: 'No-Show & Re-schedule', href: '/admin/laporan/no-show', roles: ['SUPER_ADMIN', 'MANAJEMEN', 'KEUANGAN'] },
      { key: 'performa-promo', label: 'Performa Paket & Promo', href: '/admin/laporan/performa-promo', roles: ['SUPER_ADMIN', 'MANAJEMEN', 'KEUANGAN', 'MARKETING'] }
    ],
    relatedCustomers: {
      history: { label: 'Drill-Down Riwayat Pelanggan', roles: ['SUPER_ADMIN', 'MANAJEMEN', 'KEUANGAN', 'MARKETING'] }
    }
  },
  master: {
    key: 'master',
    label: 'Master Katalog',
    tag: 'KATALOG',
    homeHref: '/admin/master/',
    roles: ['SUPER_ADMIN', 'MANAJEMEN', 'MARKETING'],
    items: [
      { key: 'index', label: 'Ringkasan Katalog', href: '/admin/master/', roles: ['SUPER_ADMIN', 'MANAJEMEN', 'MARKETING'] },
      { key: 'lokasi', label: 'Lokasi Wisata', href: '/admin/master/lokasi', roles: ['SUPER_ADMIN', 'MANAJEMEN', 'MARKETING'] },
      { key: 'wahana', label: 'Wahana & Tarif', href: '/admin/master/wahana', roles: ['SUPER_ADMIN', 'MANAJEMEN', 'MARKETING'] },
      { key: 'paket-bundling', label: 'Paket Bundling', href: '/admin/master/paket-bundling', roles: ['SUPER_ADMIN', 'MANAJEMEN', 'MARKETING'] },
      { key: 'import', label: 'Bulk Import Katalog', href: '/admin/master/import', roles: ['SUPER_ADMIN'] }
    ],
    relatedCustomers: null
  },
  promo: {
    key: 'promo',
    label: 'Promo & Marketing',
    tag: 'MARKETING',
    homeHref: '/admin/promo/',
    roles: ['SUPER_ADMIN', 'MANAJEMEN', 'KEUANGAN', 'MARKETING'],
    items: [
      { key: 'index', label: 'Ringkasan Promo', href: '/admin/promo/', roles: ['SUPER_ADMIN', 'MANAJEMEN', 'KEUANGAN', 'MARKETING'] },
      { key: 'voucher', label: 'Voucher & Diskon', href: '/admin/promo/voucher', roles: ['SUPER_ADMIN', 'MANAJEMEN', 'KEUANGAN', 'MARKETING'] },
      { key: 'import', label: 'Bulk Import Promo', href: '/admin/promo/import', roles: ['SUPER_ADMIN', 'MARKETING'] }
    ],
    relatedCustomers: {
      master: { label: 'Segmen Pengunjung', roles: ['SUPER_ADMIN', 'MANAJEMEN', 'MARKETING'] },
      history: { label: 'Cek Pemakaian Promo', roles: ['SUPER_ADMIN', 'MANAJEMEN', 'KEUANGAN', 'MARKETING'] }
    }
  },
  gerbang: {
    key: 'gerbang',
    label: 'Gerbang & Scanner',
    tag: 'VALIDASI QR',
    homeHref: '/admin/gerbang/',
    roles: ['SUPER_ADMIN', 'MANAJEMEN', 'SCANNER'],
    items: [
      { key: 'index', label: 'Ringkasan Gerbang', href: '/admin/gerbang/', roles: ['SUPER_ADMIN', 'MANAJEMEN', 'SCANNER'] },
      { key: 'scanner', label: 'Kamera Scanner QR ↗', href: '/scanner', roles: ['SUPER_ADMIN', 'SCANNER'] },
      { key: 'monitoring-live', label: 'Monitoring Live', href: '/admin/gerbang/monitoring-live', roles: ['SUPER_ADMIN', 'MANAJEMEN'] },
      { key: 'riwayat-scan', label: 'Riwayat Scan', href: '/admin/gerbang/riwayat-scan', roles: ['SUPER_ADMIN', 'MANAJEMEN', 'SCANNER'] }
    ],
    relatedCustomers: null
  },
  sistem: {
    key: 'sistem',
    label: 'Sistem & RBAC',
    tag: 'ADMINISTRASI',
    homeHref: '/admin/sistem/',
    roles: ['SUPER_ADMIN'],
    items: [
      { key: 'index', label: 'Ringkasan Sistem', href: '/admin/sistem/', roles: ['SUPER_ADMIN'] },
      { key: 'akun-staf', label: 'Akun Staf & Role', href: '/admin/sistem/akun-staf', roles: ['SUPER_ADMIN'] },
      { key: 'import-staf', label: 'Bulk Import Staf', href: '/admin/sistem/import-staf', roles: ['SUPER_ADMIN'] },
      { key: 'audit-import', label: 'Audit Import Logs', href: '/admin/sistem/audit-import', roles: ['SUPER_ADMIN'] }
    ],
    relatedCustomers: null
  }
};

export function getFromModuleParam(defaultModule = 'pengunjung') {
  const params = new URLSearchParams(window.location.search);
  const raw = String(params.get('from') || '').trim().toLowerCase();
  if (raw && Object.prototype.hasOwnProperty.call(MODULE_DEFS, raw)) {
    return raw;
  }
  return Object.prototype.hasOwnProperty.call(MODULE_DEFS, defaultModule) ? defaultModule : 'pengunjung';
}

export function requireStaffSession(allowedRoles = null) {
  const user = getStoredUser();
  if (!user || !INTERNAL_ROLES.includes(user.role)) {
    clearAuthSession();
    window.location.replace('/admin-login');
    return null;
  }

  if (Array.isArray(allowedRoles) && allowedRoles.length > 0 && !allowedRoles.includes(user.role)) {
    renderForbiddenState(user);
    return null;
  }

  return user;
}

export function renderForbiddenState(user, message = 'Peran Anda tidak memiliki izin untuk membuka halaman ini.') {
  const backHref = user?.role === 'SCANNER' ? '/scanner' : '/admin';
  const backLabel = user?.role === 'SCANNER' ? 'Kembali ke Scanner' : 'Kembali ke Home Portal';

  document.body.className = 'bg-[#F0F9FF] text-slate-900 min-h-screen flex items-center justify-center p-6 font-sans';
  document.body.innerHTML = `
    <div class="max-w-md w-full bg-white border-2 border-slate-200 rounded-3xl p-8 text-center space-y-4 shadow-xl">
      <div class="w-14 h-14 rounded-2xl bg-rose-100 border-2 border-rose-200 text-rose-600 font-black text-xl mx-auto flex items-center justify-center">
        403
      </div>
      <h1 class="text-xl font-black text-slate-900">Akses Ditolak</h1>
      <p class="text-sm text-slate-600 leading-relaxed">${escapeHtml(message)}</p>
      <p class="text-xs text-slate-500">Login saat ini: <strong class="text-[#1279AB]">${escapeHtml(user?.email || '-')}</strong> (${escapeHtml(user?.role || '-')})</p>
      <div class="pt-2 flex flex-wrap justify-center gap-2">
        <a href="${escapeHtml(safeUrl(backHref, '/admin'))}" class="px-4 py-2.5 rounded-2xl bg-[#58CC02] hover:bg-[#4FB802] border-b-4 border-[#46A302] text-white text-xs font-extrabold transition">
          ${escapeHtml(backLabel)}
        </a>
        <button id="btnForbiddenLogout" type="button" class="px-4 py-2.5 rounded-2xl bg-slate-100 hover:bg-slate-200 border-2 border-slate-200 text-slate-700 text-xs font-extrabold transition">
          Ganti Akun
        </button>
      </div>
    </div>
  `;

  document.getElementById('btnForbiddenLogout')?.addEventListener('click', () => {
    clearAuthSession();
    window.location.href = '/admin-login';
  });
}

function buildContextualHref(baseHref, fromModule) {
  const safeBase = safeUrl(baseHref, '/admin');
  if (!fromModule || fromModule === 'pengunjung') return safeBase;
  const sep = safeBase.includes('?') ? '&' : '?';
  return `${safeBase}${sep}from=${encodeURIComponent(fromModule)}`;
}

export function renderAdminSidebar(options = {}) {
  const {
    container = '#adminSidebar',
    module: ownModule = 'pengunjung',
    active = 'index',
    user: providedUser = null,
    mobileToggleSelector = '[data-sidebar-toggle]'
  } = options;

  const user = providedUser || requireStaffSession();
  if (!user) return null;

  const el = typeof container === 'string' ? document.querySelector(container) : container;
  if (!el) return null;

  const requestedFrom = getFromModuleParam(ownModule);
  const candidateMod = MODULE_DEFS[requestedFrom];
  const activeModKey = candidateMod && candidateMod.roles.includes(user.role) ? requestedFrom : ownModule;
  const modDef = MODULE_DEFS[activeModKey] || MODULE_DEFS.pengunjung;

  const visibleItems = modDef.items.filter((item) => item.roles.includes(user.role));

  let relatedLinksHtml = '';
  if (modDef.relatedCustomers && user.role !== 'SCANNER') {
    const links = [];
    if (modDef.relatedCustomers.master && modDef.relatedCustomers.master.roles.includes(user.role)) {
      links.push({
        key: 'customer-master',
        label: modDef.relatedCustomers.master.label,
        href: buildContextualHref('/admin/pengunjung/master', modDef.key),
        isActive: ownModule === 'pengunjung' && active === 'master'
      });
    }
    if (modDef.relatedCustomers.history && modDef.relatedCustomers.history.roles.includes(user.role)) {
      links.push({
        key: 'customer-history',
        label: modDef.relatedCustomers.history.label,
        href: buildContextualHref('/admin/pengunjung/riwayat', modDef.key),
        isActive: ownModule === 'pengunjung' && active === 'riwayat'
      });
    }

    if (links.length > 0) {
      relatedLinksHtml = `
        <div class="pt-4 mt-4 border-t-2 border-slate-100 space-y-1">
          <p class="px-3 pb-1 text-[10px] font-extrabold uppercase tracking-widest text-slate-400">
            Data Pelanggan
          </p>
          ${links
            .map(
              (link) => `
                <a
                  href="${escapeHtml(safeUrl(link.href, '/admin'))}"
                  class="flex items-center justify-between px-3 py-2 rounded-xl text-xs font-bold transition ${
                    link.isActive
                      ? 'bg-sky-100 text-[#1279AB] border-2 border-sky-300'
                      : 'text-slate-600 hover:bg-slate-100 hover:text-slate-900 border-2 border-transparent'
                  }"
                >
                  <span>${escapeHtml(link.label)}</span>
                  <span class="opacity-60 text-[10px]" aria-hidden="true">→</span>
                </a>
              `
            )
            .join('')}
        </div>
      `;
    }
  }

  const isContextRedirect = activeModKey !== ownModule;
  const backButtonHref = user.role === 'SCANNER' ? '/scanner' : '/admin';
  const backButtonLabel = user.role === 'SCANNER' ? '← Portal Scanner' : '← Home Portal';

  const navItemsHtml = visibleItems
    .map((item) => {
      const isItemActive = !isContextRedirect && item.key === active;
      return `
        <a
          href="${escapeHtml(safeUrl(item.href, modDef.homeHref))}"
          class="flex items-center justify-between px-3 py-2.5 rounded-xl text-xs font-extrabold transition ${
            isItemActive
              ? 'bg-[#58CC02] text-white border-b-2 border-[#46A302] shadow-sm'
              : 'text-slate-600 hover:bg-sky-50 hover:text-[#1279AB]'
          }"
        >
          <span>${escapeHtml(item.label)}</span>
        </a>
      `;
    })
    .join('');

  el.innerHTML = `
    <div id="wtSidebarBackdrop" class="fixed inset-0 bg-slate-900/50 backdrop-blur-[1px] z-40 hidden lg:hidden"></div>
    <aside
      id="wtSidebarPanel"
      class="fixed lg:sticky top-0 left-0 z-50 h-screen w-64 shrink-0 bg-white text-slate-900 border-r-2 border-slate-200 flex flex-col justify-between p-4 transform -translate-x-full lg:translate-x-0 transition-transform duration-200 shadow-lg lg:shadow-none"
    >
      <div class="flex flex-col min-h-0 overflow-y-auto pr-0.5">
        <!-- Brand -->
        <div class="flex items-center justify-between gap-2 pb-4 border-b-2 border-slate-100">
          <a href="${escapeHtml(safeUrl(backButtonHref, '/admin'))}" class="flex items-center gap-2.5 min-w-0">
            <div class="w-9 h-9 rounded-2xl bg-[#58CC02] border-b-2 border-[#46A302] flex items-center justify-center font-black text-sm text-white shrink-0">
              WT
            </div>
            <div class="min-w-0">
              <p class="text-xs font-black uppercase tracking-wide text-slate-900 truncate">Wisata Terusan</p>
              <p class="text-[10px] text-[#1279AB] font-extrabold truncate">${escapeHtml(modDef.tag)}</p>
            </div>
          </a>
          <button
            id="wtSidebarCloseBtn"
            type="button"
            class="lg:hidden w-8 h-8 rounded-xl bg-slate-100 border border-slate-200 text-slate-600 hover:bg-slate-200 text-sm font-bold"
            aria-label="Tutup menu"
          >
            ✕
          </button>
        </div>

        <!-- Home / Back button -->
        <div class="mt-3 mb-4 space-y-1.5">
          <a
            href="${escapeHtml(safeUrl(backButtonHref, '/admin'))}"
            class="block px-3 py-2 rounded-xl bg-sky-50 border-2 border-sky-200 hover:border-[#1CB0F6] text-xs font-extrabold text-[#1279AB] transition"
          >
            ${escapeHtml(backButtonLabel)}
          </a>
          ${
            isContextRedirect
              ? `
                <a
                  href="${escapeHtml(safeUrl(modDef.homeHref, '/admin'))}"
                  class="block px-3 py-2 rounded-xl bg-amber-50 border-2 border-amber-200 hover:border-[#F59E0B] text-[11px] font-bold text-amber-800 transition"
                >
                  ↩ Kembali ke ${escapeHtml(modDef.label)}
                </a>
              `
              : ''
          }
        </div>

        <!-- Active Module Heading -->
        <p class="px-3 pb-2 text-[10px] font-extrabold uppercase tracking-widest text-slate-400">
          ${escapeHtml(modDef.label)}
        </p>

        <!-- Primary Links -->
        <nav class="space-y-1" aria-label="Menu modul">
          ${navItemsHtml}
        </nav>

        <!-- Contextual Customer Links -->
        ${relatedLinksHtml}
      </div>

      <!-- User Footer -->
      <div class="pt-4 mt-4 border-t-2 border-slate-100 space-y-2.5">
        <div class="px-2 space-y-0.5">
          <p class="text-xs font-extrabold text-slate-900 truncate">${escapeHtml(user.full_name || 'Staf')}</p>
          <p class="text-[11px] text-slate-500 truncate">${escapeHtml(user.email || '-')}</p>
          <div class="pt-1 flex flex-wrap items-center gap-1.5">
            <span class="text-[10px] font-extrabold px-2 py-0.5 rounded-full bg-emerald-100 text-emerald-800 border border-emerald-200">
              ${escapeHtml(ROLE_LABELS[user.role] || user.role)}
            </span>
            ${
              user.assigned_counter
                ? `<span class="text-[10px] font-bold px-2 py-0.5 rounded-full bg-slate-100 text-slate-600 truncate max-w-[140px]">${escapeHtml(user.assigned_counter)}</span>`
                : ''
            }
          </div>
        </div>
        <button
          id="wtSidebarLogoutBtn"
          type="button"
          class="w-full py-2.5 rounded-2xl bg-rose-500 hover:bg-rose-600 border-b-4 border-rose-700 active:border-b-2 text-white text-xs font-extrabold transition"
        >
          Keluar
        </button>
      </div>
    </aside>
  `;

  const panel = document.getElementById('wtSidebarPanel');
  const backdrop = document.getElementById('wtSidebarBackdrop');

  const openDrawer = () => {
    panel?.classList.remove('-translate-x-full');
    backdrop?.classList.remove('hidden');
  };
  const closeDrawer = () => {
    panel?.classList.add('-translate-x-full');
    backdrop?.classList.add('hidden');
  };

  document.getElementById('wtSidebarCloseBtn')?.addEventListener('click', closeDrawer);
  backdrop?.addEventListener('click', closeDrawer);

  document.querySelectorAll(mobileToggleSelector).forEach((btn) => {
    btn.addEventListener('click', openDrawer);
  });

  document.getElementById('wtSidebarLogoutBtn')?.addEventListener('click', () => {
    clearAuthSession();
    window.location.href = '/admin-login';
  });

  return { user, activeModule: activeModKey, moduleDef: modDef, openDrawer, closeDrawer };
}