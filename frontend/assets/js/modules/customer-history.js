import {
  API_BASE,
  getAuthHeaders,
  getStoredUser,
  clearAuthSession,
  escapeHtml,
  safeUrl,
  formatDateOnly,
  formatRupiah
} from '/assets/js/app.js';

const DEFAULT_ENDPOINTS = {
  history: `${API_BASE}/admin/customers/history`,
  candidates: `${API_BASE}/admin/customers`
};

const PAYMENT_BADGE_MAP = {
  PAID: 'bg-emerald-100 text-emerald-800 border border-emerald-200',
  PENDING: 'bg-amber-100 text-amber-800 border border-amber-200',
  EXPIRED: 'bg-slate-200 text-slate-700',
  FAILED: 'bg-rose-100 text-rose-800 border border-rose-200'
};

const RESCHEDULE_BADGE_MAP = {
  APPROVED: 'bg-emerald-100 text-emerald-800 border border-emerald-200',
  PENDING_WA_CONFIRM: 'bg-amber-100 text-amber-800 border border-amber-200',
  PENDING: 'bg-amber-100 text-amber-800 border border-amber-200',
  REJECTED: 'bg-rose-100 text-rose-800 border border-rose-200'
};

const SCAN_BADGE_MAP = {
  SUCCESS: 'bg-emerald-100 text-emerald-800 border border-emerald-200',
  REJECTED_USED: 'bg-amber-100 text-amber-800 border border-amber-200',
  REJECTED_WRONG_DATE: 'bg-rose-100 text-rose-800 border border-rose-200',
  REJECTED_INVALID: 'bg-rose-100 text-rose-800 border border-rose-200'
};

const CUSTOMER_TYPE_BADGE = {
  SUPER_ADMIN: { cls: 'bg-violet-600 text-white', label: 'SUPER_ADMIN' },
  MEMBER: { cls: 'bg-[#58CC02] text-white', label: 'MEMBER' },
  GUEST_BUYER: { cls: 'bg-white border border-slate-300 text-slate-700', label: 'GUEST' }
};

function formatTimestampWib(val) {
  if (!val) return '-';
  const dt = new Date(val);
  if (Number.isNaN(dt.getTime())) return String(val);
  return new Intl.DateTimeFormat('id-ID', {
    timeZone: 'Asia/Jakarta',
    dateStyle: 'medium',
    timeStyle: 'short'
  }).format(dt) + ' WIB';
}

function formatPaymentMethodLabel(order) {
  const raw = String(order.payment_method || order.pos_payment_method || order.doku_payment_channel || '').trim();
  if (!raw) return '-';
  const upper = raw.toUpperCase();
  if (upper === 'DOKU' && order.doku_payment_channel) {
    return `DOKU-${String(order.doku_payment_channel).toUpperCase()}`;
  }
  return upper;
}

function buildLookupParams(queryObj) {
  const params = new URLSearchParams();
  if (!queryObj) return params;
  if (typeof queryObj === 'string') {
    const trimmed = queryObj.trim();
    if (trimmed) params.set('q', trimmed);
    return params;
  }
  const allowedKeys = [
    'customer_id',
    'customer_code',
    'user_id',
    'email',
    'phone',
    'order_code',
    'ticket_code',
    'unit_code',
    'q'
  ];
  for (const key of allowedKeys) {
    const val = String(queryObj[key] || '').trim();
    if (val) params.set(key, val);
  }
  return params;
}

function getDefaultTabFromContext(fromModule) {
  if (fromModule === 'layanan') return 'reschedules';
  return 'orders';
}

function renderBadge(label, map, fallback = 'bg-slate-100 text-slate-700') {
  const key = String(label || '-').toUpperCase();
  const cls = map[key] || fallback;
  return `<span class="inline-block px-2 py-0.5 rounded-full text-[10px] font-extrabold ${cls}">${escapeHtml(key)}</span>`;
}

function renderOrdersTab(orders) {
  if (!orders.length) {
    return '<p class="text-xs text-slate-400 font-semibold text-center py-8">Belum ada riwayat transaksi untuk pelanggan ini.</p>';
  }
  return `
    <div class="space-y-2.5">
      ${orders
        .map(
          (o) => `
            <div class="p-3.5 rounded-2xl border-2 border-slate-200 bg-white space-y-1.5">
              <div class="flex flex-wrap justify-between items-start gap-2">
                <div class="flex flex-wrap items-center gap-2">
                  <span class="font-extrabold text-xs text-slate-900 font-mono">${escapeHtml(o.order_code || '-')}</span>
                  ${renderBadge(o.payment_status, PAYMENT_BADGE_MAP)}
                  ${o.is_addon ? '<span class="text-[10px] font-extrabold px-2 py-0.5 rounded-full bg-amber-100 text-amber-800 border border-amber-200">ADD-ON</span>' : ''}
                  ${o.sales_channel ? `<span class="text-[10px] font-bold px-2 py-0.5 rounded-full bg-slate-100 text-slate-600">${escapeHtml(o.sales_channel)}</span>` : ''}
                  <span class="text-[10px] font-extrabold px-2 py-0.5 rounded-full bg-sky-50 text-[#1279AB] border border-sky-200">Metode: ${escapeHtml(formatPaymentMethodLabel(o))}</span>
                </div>
                <span class="text-xs font-black text-[#46A302]">${
                  o.total_amount !== undefined && o.total_amount !== null ? escapeHtml(formatRupiah(o.total_amount)) : '-'
                }</span>
              </div>
              <div class="text-[11px] text-slate-500 flex flex-wrap gap-x-3 gap-y-0.5">
                <span>Jenis: <strong>${escapeHtml(o.order_type || '-')}</strong></span>
                <span>Kunjungan: <strong>${escapeHtml(formatDateOnly(o.visit_date) || '-')}</strong></span>
                <span>Pax: <strong>${escapeHtml(String(o.quantity ?? '-'))}</strong></span>
                ${o.promo_code ? `<span>Promo: <strong>${escapeHtml(o.promo_code)}</strong></span>` : ''}
                ${Number(o.discount_amount || 0) > 0 ? `<span>Diskon: <strong>${escapeHtml(formatRupiah(o.discount_amount))}</strong></span>` : ''}
              </div>
              <div class="text-[10px] text-slate-400 font-medium">
                Dibuat: ${escapeHtml(formatTimestampWib(o.created_at))}
                ${o.counter_name ? ` • Pos: ${escapeHtml(o.counter_name)}` : ''}
              </div>
            </div>
          `
        )
        .join('')}
    </div>
  `;
}

function renderTicketsTab(tickets) {
  if (!tickets.length) {
    return '<p class="text-xs text-slate-400 font-semibold text-center py-8">Belum ada e-tiket atau unit gelang tercatat.</p>';
  }
  return `
    <div class="space-y-3">
      ${tickets
        .map((t) => {
          const units = Array.isArray(t.units) ? t.units : [];
          const quotas = Array.isArray(t.quotas) ? t.quotas : [];
          const pdfHref = t.pdf_url ? safeUrl(t.pdf_url, '') : '';

          return `
            <div class="p-3.5 rounded-2xl border-2 border-slate-200 bg-white space-y-2.5">
              <div class="flex flex-wrap justify-between items-start gap-2">
                <div class="space-y-0.5">
                  <div class="flex flex-wrap items-center gap-2">
                    <span class="font-extrabold text-xs text-slate-900 font-mono">${escapeHtml(t.ticket_code || '-')}</span>
                    <span class="text-[10px] font-extrabold px-2 py-0.5 rounded-full bg-sky-100 text-[#1279AB]">${escapeHtml(t.ticket_status || '-')}</span>
                  </div>
                  <p class="text-[11px] text-slate-500">
                    Tanggal Aktif: <strong>${escapeHtml(formatDateOnly(t.active_visit_date || t.visit_date) || '-')}</strong>
                    ${t.order_code ? ` • Order: <span class="font-mono">${escapeHtml(t.order_code)}</span>` : ''}
                  </p>
                </div>
                ${
                  pdfHref
                    ? `<a href="${escapeHtml(pdfHref)}" target="_blank" rel="noopener noreferrer" class="px-2.5 py-1 rounded-xl border-2 border-sky-200 bg-sky-50 text-[#1279AB] hover:bg-sky-100 text-[11px] font-extrabold">PDF ↗</a>`
                    : ''
                }
              </div>

              ${
                units.length > 0
                  ? `
                    <div class="bg-slate-50 border border-slate-200 rounded-xl p-2.5 space-y-1.5">
                      <p class="text-[10px] font-extrabold uppercase tracking-wider text-slate-500">Unit Gelang (${units.length})</p>
                      ${units
                        .map(
                          (u) => `
                            <div class="flex flex-wrap justify-between items-center gap-2 text-[11px] border-t border-slate-200/70 first:border-t-0 pt-1 first:pt-0">
                              <span class="font-mono font-bold text-slate-800">${escapeHtml(u.unit_code || '-')}</span>
                              <span class="text-slate-600 font-medium">${escapeHtml(u.holder_name || '-')}</span>
                            </div>
                          `
                        )
                        .join('')}
                    </div>
                  `
                  : ''
              }

              ${
                quotas.length > 0
                  ? `
                    <div class="flex flex-wrap gap-1.5">
                      ${quotas
                        .map((q) => {
                          const used = q.usage_status === 'SUDAH_DIGUNAKAN' || q.status === 'SUDAH_DIGUNAKAN' || q.is_used;
                          return `
                            <span class="text-[10px] px-2 py-0.5 rounded-full font-bold ${
                              used ? 'bg-slate-200 text-slate-600 line-through' : 'bg-emerald-50 text-emerald-700 border border-emerald-200'
                            }">
                              ${escapeHtml(q.attraction_name || q.name || 'Wahana')}${q.is_addon ? ' [ADD-ON]' : ''}
                            </span>
                          `;
                        })
                        .join('')}
                    </div>
                  `
                  : ''
              }
            </div>
          `;
        })
        .join('')}
    </div>
  `;
}

function renderReschedulesTab(reschedules) {
  if (!reschedules.length) {
    return '<p class="text-xs text-slate-400 font-semibold text-center py-8">Tidak ada riwayat pengajuan atau override re-schedule.</p>';
  }
  return `
    <div class="space-y-2.5">
      ${reschedules
        .map(
          (r) => `
            <div class="p-3.5 rounded-2xl border-2 border-slate-200 bg-white space-y-1.5">
              <div class="flex flex-wrap justify-between items-center gap-2">
                <span class="font-extrabold text-xs text-slate-900 font-mono">${escapeHtml(r.ticket_code || '-')}</span>
                ${renderBadge(r.status, RESCHEDULE_BADGE_MAP)}
              </div>
              <div class="text-xs font-bold text-slate-700 flex flex-wrap items-center gap-1.5">
                <span>${escapeHtml(formatDateOnly(r.old_visit_date) || '-')}</span>
                <span class="text-[#1CB0F6]">→</span>
                <span>${escapeHtml(formatDateOnly(r.new_visit_date) || '-')}</span>
                ${
                  r.old_schedule_status === 'NONAKTIF_DIGANTI'
                    ? '<span class="text-[9px] font-extrabold px-1.5 py-0.5 rounded bg-slate-200 text-slate-700">Jadwal lama dinonaktifkan</span>'
                    : ''
                }
              </div>
              <p class="text-[11px] text-slate-600 leading-relaxed">${escapeHtml(r.reason || '-')}</p>
              <div class="text-[10px] text-slate-400 font-medium">
                Diajukan: ${escapeHtml(formatTimestampWib(r.requested_at))}
                ${r.processed_note ? ` • Catatan: ${escapeHtml(r.processed_note)}` : ''}
              </div>
            </div>
          `
        )
        .join('')}
    </div>
  `;
}

function renderScansTab(scans) {
  if (!scans.length) {
    return '<p class="text-xs text-slate-400 font-semibold text-center py-8">Belum ada riwayat pemindaian QR gerbang.</p>';
  }
  return `
    <div class="space-y-2.5">
      ${scans
        .map(
          (s) => `
            <div class="p-3.5 rounded-2xl border-2 border-slate-200 bg-white space-y-1">
              <div class="flex flex-wrap justify-between items-center gap-2">
                <div class="flex flex-wrap items-center gap-2">
                  <span class="font-extrabold text-xs text-slate-900">${escapeHtml(s.attraction_name || '-')}</span>
                  ${renderBadge(s.scan_result, SCAN_BADGE_MAP)}
                </div>
                <span class="text-[10px] text-slate-400 font-medium">${escapeHtml(formatTimestampWib(s.scanned_at))}</span>
              </div>
              <div class="text-[11px] text-slate-600 flex flex-wrap gap-x-3 gap-y-0.5">
                ${s.location_name ? `<span>Lokasi: <strong>${escapeHtml(s.location_name)}</strong></span>` : ''}
                ${s.ticket_code ? `<span>Tiket: <strong class="font-mono">${escapeHtml(s.ticket_code)}</strong></span>` : ''}
                ${s.unit_code ? `<span>Gelang: <strong class="font-mono">${escapeHtml(s.unit_code)}</strong></span>` : ''}
                ${s.scanner_name ? `<span>Petugas: ${escapeHtml(s.scanner_name)}</span>` : ''}
              </div>
              ${s.notes ? `<p class="text-[11px] text-slate-500">${escapeHtml(s.notes)}</p>` : ''}
            </div>
          `
        )
        .join('')}
    </div>
  `;
}

export function mountCustomerHistory(container, options = {}) {
  const root = typeof container === 'string' ? document.querySelector(container) : container;
  if (!root) return null;

  const fromModule = options.from || 'pengunjung';
  const endpoints = { ...DEFAULT_ENDPOINTS, ...(options.endpoints || {}) };
  const isDrawer = Boolean(options.compact);

  const urlParams = !isDrawer ? new URLSearchParams(window.location.search) : new URLSearchParams();
  const initialQueryObj = options.initialQuery || {
    customer_id: urlParams.get('customer_id') || '',
    customer_code: urlParams.get('customer_code') || '',
    user_id: urlParams.get('user_id') || '',
    email: urlParams.get('email') || '',
    phone: urlParams.get('phone') || '',
    order_code: urlParams.get('order_code') || '',
    ticket_code: urlParams.get('ticket_code') || '',
    unit_code: urlParams.get('unit_code') || '',
    q: urlParams.get('q') || ''
  };

  const state = {
    activeTab: options.initialTab || urlParams.get('tab') || getDefaultTabFromContext(fromModule),
    data: null,
    candidates: [],
    lastQuery: initialQueryObj,
    reqSeq: 0
  };

  const initEmail = typeof initialQueryObj === 'object' ? (initialQueryObj.email || '') : '';
  const initName = typeof initialQueryObj === 'object' ? (initialQueryObj.q || '') : (typeof initialQueryObj === 'string' ? initialQueryObj : '');

  root.innerHTML = `
    <div class="space-y-4">
      <form data-ch-form class="bg-white border-2 border-slate-200 rounded-3xl p-3.5 shadow-sm grid grid-cols-1 ${isDrawer ? 'sm:grid-cols-2' : 'sm:grid-cols-12'} gap-2 items-end">
        <div class="${isDrawer ? '' : 'sm:col-span-5'}">
          <label class="block text-[10px] font-extrabold uppercase tracking-wider text-slate-500 mb-1">Email Pelanggan</label>
          <input
            data-ch-email
            type="text"
            value="${escapeHtml(initEmail)}"
            placeholder="contoh@email.com"
            class="w-full rounded-xl border-2 border-slate-200 px-3.5 py-2 text-sm font-medium focus:outline-none focus:border-[#1CB0F6] transition"
          />
        </div>
        <div class="${isDrawer ? '' : 'sm:col-span-5'}">
          <label class="block text-[10px] font-extrabold uppercase tracking-wider text-slate-500 mb-1">Nama Pelanggan</label>
          <input
            data-ch-name
            type="text"
            value="${escapeHtml(initName)}"
            placeholder="Contoh: Budi Santoso"
            class="w-full rounded-xl border-2 border-slate-200 px-3.5 py-2 text-sm font-medium focus:outline-none focus:border-[#1CB0F6] transition"
          />
        </div>
        <div class="${isDrawer ? 'sm:col-span-2' : 'sm:col-span-2'}">
          <button
            data-ch-submit
            type="submit"
            class="w-full px-4 py-2.5 rounded-xl bg-[#58CC02] hover:bg-[#4FB802] border-b-4 border-[#46A302] active:border-b-2 text-white text-xs font-extrabold transition"
          >
            Cari User
          </button>
        </div>
      </form>

      <div data-ch-alert class="hidden rounded-2xl px-3.5 py-2.5 text-xs font-bold"></div>

      <!-- Tabel Kandidat User -->
      <div data-ch-candidates class="hidden bg-white border-2 border-slate-200 rounded-3xl shadow-sm overflow-hidden">
        <div class="px-4 py-2.5 border-b border-slate-200 bg-sky-50/70 flex items-center justify-between gap-2">
          <p class="text-xs font-extrabold text-slate-800">Daftar Kandidat User</p>
          <button type="button" data-ch-close-candidates class="text-[11px] font-bold text-slate-500 hover:text-slate-800">Tutup ✕</button>
        </div>
        <div class="overflow-x-auto">
          <table class="w-full text-left border-collapse text-xs">
            <thead class="bg-slate-50 border-b border-slate-200 text-[10px] uppercase tracking-wider text-slate-500">
              <tr>
                <th class="px-4 py-2.5 font-extrabold">Nama</th>
                <th class="px-4 py-2.5 font-extrabold">Email / WA</th>
                <th class="px-4 py-2.5 font-extrabold">Tipe</th>
                <th class="px-4 py-2.5 font-extrabold text-right">Aksi</th>
              </tr>
            </thead>
            <tbody data-ch-candidates-body class="divide-y divide-slate-100"></tbody>
          </table>
        </div>
      </div>

      <div data-ch-profile class="hidden"></div>

      <div data-ch-tabs-wrap class="hidden space-y-3">
        <div class="grid grid-cols-2 ${isDrawer ? 'sm:grid-cols-2' : 'sm:grid-cols-4'} gap-1.5 bg-white border-2 border-slate-200 p-1.5 rounded-2xl text-xs font-extrabold shadow-sm">
          <button type="button" data-ch-tab="orders" class="py-2 px-2.5 rounded-xl transition">Transaksi</button>
          <button type="button" data-ch-tab="tickets" class="py-2 px-2.5 rounded-xl transition">Tiket &amp; Gelang</button>
          <button type="button" data-ch-tab="reschedules" class="py-2 px-2.5 rounded-xl transition">Re-schedule</button>
          <button type="button" data-ch-tab="scans" class="py-2 px-2.5 rounded-xl transition">Scan Gerbang</button>
        </div>
        <div data-ch-tabpanel class="min-h-[160px]"></div>
      </div>

      <div data-ch-placeholder class="bg-white border-2 border-dashed border-sky-300 rounded-3xl p-8 text-center text-xs font-semibold text-slate-500">
        Masukkan Email atau Nama pelanggan lalu klik <strong>Cari User</strong> untuk memilih kandidat dan melihat riwayat lengkapnya.
      </div>
    </div>
  `;

  const form = root.querySelector('[data-ch-form]');
  const emailInput = root.querySelector('[data-ch-email]');
  const nameInput = root.querySelector('[data-ch-name]');
  const alertEl = root.querySelector('[data-ch-alert]');
  const candidatesWrap = root.querySelector('[data-ch-candidates]');
  const candidatesBody = root.querySelector('[data-ch-candidates-body]');
  const profileEl = root.querySelector('[data-ch-profile]');
  const tabsWrapEl = root.querySelector('[data-ch-tabs-wrap]');
  const tabPanelEl = root.querySelector('[data-ch-tabpanel]');
  const placeholderEl = root.querySelector('[data-ch-placeholder]');

  function showAlert(msg) {
    if (!msg) {
      alertEl.classList.add('hidden');
      alertEl.textContent = '';
      return;
    }
    alertEl.className = 'rounded-2xl px-3.5 py-2.5 text-xs font-bold bg-rose-50 border-2 border-rose-200 text-rose-700';
    alertEl.textContent = msg;
  }

  function renderProfile(payload) {
    const profile = payload.customer || payload.profile || {};
    const stats = payload.stats || payload.summary || {};
    const orders = Array.isArray(payload.orders) ? payload.orders : [];
    const reschedules = Array.isArray(payload.reschedules) ? payload.reschedules : [];

    const name = profile.full_name || profile.customer_name || profile.name || orders[0]?.customer_name || 'Pelanggan';
    const customerCode = profile.customer_code || '';
    const email = profile.email || profile.customer_email || orders[0]?.customer_email || '-';
    const phone = profile.phone_number || profile.customer_phone || orders[0]?.customer_phone || '-';
    const type = String(profile.customer_type || profile.type || (profile.user_id ? 'MEMBER' : 'GUEST_BUYER')).toUpperCase();
    const typeBadge = CUSTOMER_TYPE_BADGE[type] || CUSTOMER_TYPE_BADGE.GUEST_BUYER;
    const paidCount = stats.total_orders_paid ?? stats.paid_orders ?? orders.filter((o) => o.payment_status === 'PAID').length;
    const totalOrdersCount = stats.total_orders_all ?? orders.length;
    const rescheduleCount = stats.total_reschedules ?? stats.reschedule_count ?? reschedules.length;
    const noShowCount = stats.total_no_show ?? stats.no_show_count ?? 0;

    profileEl.classList.remove('hidden');
    profileEl.innerHTML = `
      <div class="bg-[#FFFBEB] border-2 border-amber-300 text-slate-900 rounded-3xl p-4 space-y-3 shadow-sm">
        <div class="flex flex-wrap justify-between items-start gap-2">
          <div class="min-w-0">
            <div class="flex flex-wrap items-center gap-2">
              <h3 class="text-base font-black truncate">${escapeHtml(name)}</h3>
              <span class="px-2.5 py-0.5 rounded-full text-[10px] font-extrabold ${typeBadge.cls}">${escapeHtml(typeBadge.label)}</span>
              ${customerCode ? `<span class="px-2 py-0.5 rounded-full bg-white border border-amber-300 text-[10px] font-mono font-bold text-amber-800">${escapeHtml(customerCode)}</span>` : ''}
            </div>
            <p class="text-xs text-slate-600 font-medium mt-0.5 break-all">${escapeHtml(email)} • ${escapeHtml(phone)}</p>
          </div>
          <div class="flex flex-wrap gap-1.5">
            ${
              rescheduleCount > 0
                ? `<span class="px-2.5 py-1 rounded-full bg-amber-200 text-amber-900 text-[10px] font-extrabold">Re-schedule: ${rescheduleCount}x</span>`
                : ''
            }
            ${
              noShowCount > 0
                ? `<span class="px-2.5 py-1 rounded-full bg-rose-100 text-rose-800 text-[10px] font-extrabold">No-Show: ${noShowCount}x</span>`
                : ''
            }
          </div>
        </div>
        <div class="grid grid-cols-3 gap-2 pt-2.5 border-t-2 border-dashed border-amber-300 text-center">
          <div>
            <p class="text-[10px] uppercase tracking-wider font-extrabold text-amber-700">Order Lunas</p>
            <p class="text-lg font-black text-[#46A302]">${paidCount}</p>
          </div>
          <div>
            <p class="text-[10px] uppercase tracking-wider font-extrabold text-amber-700">Total Order</p>
            <p class="text-lg font-black text-slate-900">${totalOrdersCount}</p>
          </div>
          <div>
            <p class="text-[10px] uppercase tracking-wider font-extrabold text-amber-700">Re-schedule</p>
            <p class="text-lg font-black text-amber-600">${rescheduleCount}</p>
          </div>
        </div>
      </div>
    `;
  }

  function renderActiveTab() {
    if (!state.data) return;
    const orders = Array.isArray(state.data.orders) ? state.data.orders : [];
    const tickets = Array.isArray(state.data.tickets) ? state.data.tickets : [];
    const reschedules = Array.isArray(state.data.reschedules) ? state.data.reschedules : [];
    const scans = Array.isArray(state.data.scan_logs || state.data.scans) ? (state.data.scan_logs || state.data.scans) : [];

    const labels = {
      orders: `Transaksi (${orders.length})`,
      tickets: `Tiket & Gelang (${tickets.length})`,
      reschedules: `Re-schedule (${reschedules.length})`,
      scans: `Scan (${scans.length})`
    };

    root.querySelectorAll('[data-ch-tab]').forEach((btn) => {
      const key = btn.dataset.chTab;
      btn.textContent = labels[key] || key;
      if (key === state.activeTab) {
        btn.className = 'py-2 px-2.5 rounded-xl bg-[#1CB0F6] text-white border-b-2 border-[#1279AB] transition';
      } else {
        btn.className = 'py-2 px-2.5 rounded-xl text-slate-600 hover:text-slate-900 transition';
      }
    });

    if (state.activeTab === 'orders') {
      tabPanelEl.innerHTML = renderOrdersTab(orders);
    } else if (state.activeTab === 'tickets') {
      tabPanelEl.innerHTML = renderTicketsTab(tickets);
    } else if (state.activeTab === 'reschedules') {
      tabPanelEl.innerHTML = renderReschedulesTab(reschedules);
    } else {
      tabPanelEl.innerHTML = renderScansTab(scans);
    }
  }

  async function searchCandidates(emailTerm, nameTerm) {
    showAlert('');
    candidatesWrap.classList.remove('hidden');
    candidatesBody.innerHTML = '<tr><td colspan="4" class="px-4 py-6 text-center text-slate-400 font-semibold">Mencari kandidat user...</td></tr>';

    const combinedSearch = [emailTerm, nameTerm].filter(Boolean).join(' ').trim();
    const qs = new URLSearchParams({ search: combinedSearch, page: '1', limit: '20' });
    try {
      const resp = await fetch(`${endpoints.candidates}?${qs.toString()}`, {
        headers: getAuthHeaders()
      });
      if (resp.status === 401) {
        clearAuthSession();
        window.location.replace('/admin-login');
        return;
      }
      const data = await resp.json().catch(() => ({}));
      if (!resp.ok) {
        candidatesBody.innerHTML = `<tr><td colspan="4" class="px-4 py-6 text-center text-rose-600 font-semibold">${escapeHtml(data.error || 'Gagal mencari user.')}</td></tr>`;
        return;
      }
      let rows = Array.isArray(data.customers || data.items || data.data) ? (data.customers || data.items || data.data) : [];
      if (emailTerm && nameTerm) {
        const em = emailTerm.toLowerCase();
        const nm = nameTerm.toLowerCase();
        rows = rows.filter((r) => {
          const rEmail = String(r.email || r.customer_email || '').toLowerCase();
          const rName = String(r.full_name || r.customer_name || r.name || '').toLowerCase();
          return rEmail.includes(em) && rName.includes(nm);
        });
      }

      state.candidates = rows;
      if (!rows.length) {
        candidatesBody.innerHTML = '<tr><td colspan="4" class="px-4 py-6 text-center text-slate-500 font-semibold">Tidak ada user yang cocok. Coba ubah kata kunci Email / Nama.</td></tr>';
        return;
      }

      candidatesBody.innerHTML = rows.map((r, idx) => {
        const type = String(r.customer_type || r.type || (r.user_id ? 'MEMBER' : 'GUEST_BUYER')).toUpperCase();
        const badge = CUSTOMER_TYPE_BADGE[type] || CUSTOMER_TYPE_BADGE.GUEST_BUYER;
        return `
          <tr class="hover:bg-sky-50/40">
            <td class="px-4 py-2.5 font-extrabold text-slate-900">
              ${escapeHtml(r.full_name || r.customer_name || r.name || '-')}
              ${r.customer_code ? `<div class="text-[10px] font-mono text-slate-400 font-normal">${escapeHtml(r.customer_code)}</div>` : ''}
            </td>
            <td class="px-4 py-2.5 text-slate-600">
              <div>${escapeHtml(r.email || r.customer_email || '-')}</div>
              <div class="text-[11px] text-slate-400">${escapeHtml(r.phone_number || r.customer_phone || r.phone || '-')}</div>
            </td>
            <td class="px-4 py-2.5">
              <span class="px-2 py-0.5 rounded-full text-[10px] font-extrabold ${badge.cls}">${escapeHtml(badge.label)}</span>
            </td>
            <td class="px-4 py-2.5 text-right whitespace-nowrap">
              <button type="button" data-ch-pick="${idx}" class="px-3 py-1.5 rounded-xl bg-[#1CB0F6] hover:bg-[#1899D6] text-white text-[11px] font-extrabold transition">
                Cek Riwayat
              </button>
            </td>
          </tr>
        `;
      }).join('');
    } catch {
      candidatesBody.innerHTML = '<tr><td colspan="4" class="px-4 py-6 text-center text-rose-600 font-semibold">Tidak dapat terhubung ke server.</td></tr>';
    }
  }

  async function fetchHistory(queryObj) {
    const params = buildLookupParams(queryObj);
    if (![...params.keys()].length) {
      placeholderEl.classList.remove('hidden');
      profileEl.classList.add('hidden');
      tabsWrapEl.classList.add('hidden');
      return;
    }

    const seq = ++state.reqSeq;
    state.lastQuery = queryObj;
    showAlert('');
    placeholderEl.classList.add('hidden');
    tabsWrapEl.classList.remove('hidden');
    tabPanelEl.innerHTML = '<p class="text-xs text-slate-400 font-semibold text-center py-8">Memuat riwayat pelanggan...</p>';

    try {
      const resp = await fetch(`${endpoints.history}?${params.toString()}`, {
        headers: getAuthHeaders()
      });

      if (seq !== state.reqSeq) return;

      if (resp.status === 401) {
        clearAuthSession();
        window.location.replace('/admin-login');
        return;
      }

      const data = await resp.json().catch(() => ({}));
      if (!resp.ok) {
        profileEl.classList.add('hidden');
        tabsWrapEl.classList.add('hidden');
        placeholderEl.classList.remove('hidden');
        showAlert(data.error || `Gagal memuat riwayat pelanggan (HTTP ${resp.status}).`);
        return;
      }

      state.data = data;
      renderProfile(data);
      renderActiveTab();
      if (typeof options.onLoaded === 'function') options.onLoaded(data);
    } catch {
      if (seq !== state.reqSeq) return;
      profileEl.classList.add('hidden');
      tabsWrapEl.classList.add('hidden');
      placeholderEl.classList.remove('hidden');
      showAlert('Tidak dapat terhubung ke server.');
    }
  }

  root.querySelector('[data-ch-close-candidates]')?.addEventListener('click', () => {
    candidatesWrap.classList.add('hidden');
  });

  candidatesBody.addEventListener('click', (ev) => {
    const btn = ev.target.closest('[data-ch-pick]');
    if (!btn) return;
    const row = state.candidates[Number(btn.dataset.chPick)];
    if (!row) return;
    candidatesWrap.classList.add('hidden');
    const qObj = {};
    if (row.customer_id || row.id) qObj.customer_id = row.customer_id || row.id;
    if (row.customer_code) qObj.customer_code = row.customer_code;
    if (row.user_id) qObj.user_id = row.user_id;
    if (row.email || row.customer_email) qObj.email = row.email || row.customer_email;
    if (row.phone_number || row.customer_phone) qObj.phone = row.phone_number || row.customer_phone;
    fetchHistory(qObj);
  });

  form.addEventListener('submit', (ev) => {
    ev.preventDefault();
    const em = emailInput.value.trim();
    const nm = nameInput.value.trim();
    if (!em && !nm) {
      showAlert('Isi minimal Email atau Nama pelanggan terlebih dahulu.');
      return;
    }
    searchCandidates(em, nm);
  });

  root.querySelectorAll('[data-ch-tab]').forEach((btn) => {
    btn.addEventListener('click', () => {
      state.activeTab = btn.dataset.chTab;
      renderActiveTab();
    });
  });

  if (buildLookupParams(initialQueryObj).toString()) {
    fetchHistory(initialQueryObj);
  }

  return {
    search: fetchHistory,
    setTab: (tab) => {
      state.activeTab = tab;
      renderActiveTab();
    },
    getLastQuery: () => state.lastQuery
  };
}

export function openCustomerHistoryDrawer(options = {}) {
  const { query, from = 'pengunjung', initialTab = null, user = null, endpoints = null, onClose = null } = options;

  document.getElementById('wtCustomerHistoryDrawer')?.remove();

  const params = buildLookupParams(query);
  if (from && from !== 'pengunjung') params.set('from', from);
  const fullPageUrl = `/admin/pengunjung/riwayat${params.toString() ? `?${params.toString()}` : ''}`;

  const overlay = document.createElement('div');
  overlay.id = 'wtCustomerHistoryDrawer';
  overlay.className = 'fixed inset-0 z-50 flex justify-end';
  overlay.innerHTML = `
    <div data-chd-backdrop class="absolute inset-0 bg-slate-900/50 backdrop-blur-[1px]"></div>
    <section
      role="dialog"
      aria-modal="true"
      aria-label="Riwayat Pelanggan"
      class="relative w-full max-w-xl bg-[#F0F9FF] h-full shadow-2xl flex flex-col z-10 border-l-2 border-slate-200"
    >
      <header class="bg-[#58CC02] border-b-4 border-[#46A302] text-white px-5 py-4 flex items-center justify-between gap-3 shrink-0">
        <div>
          <p class="text-[10px] font-extrabold uppercase tracking-widest text-emerald-50">Quick View</p>
          <h2 class="text-base font-black">Riwayat Pelanggan</h2>
        </div>
        <div class="flex items-center gap-2">
          <a
            href="${escapeHtml(safeUrl(fullPageUrl, '/admin/pengunjung/riwayat'))}"
            class="px-3 py-1.5 rounded-xl bg-white text-[#46A302] hover:bg-emerald-50 text-[11px] font-extrabold border-b-2 border-emerald-200 transition"
          >
            Buka Halaman Penuh ↗
          </a>
          <button
            type="button"
            data-chd-close
            class="w-8 h-8 rounded-xl bg-white/20 hover:bg-white/30 text-white text-sm font-black"
            aria-label="Tutup panel"
          >
            ✕
          </button>
        </div>
      </header>
      <div data-chd-body class="flex-1 overflow-y-auto p-4"></div>
    </section>
  `;

  document.body.appendChild(overlay);

  const onKeyDown = (ev) => {
    if (ev.key === 'Escape') close();
  };

  function close() {
    window.removeEventListener('keydown', onKeyDown);
    overlay.remove();
    if (typeof onClose === 'function') onClose();
  }

  overlay.querySelector('[data-chd-backdrop]')?.addEventListener('click', close);
  overlay.querySelector('[data-chd-close]')?.addEventListener('click', close);
  window.addEventListener('keydown', onKeyDown);

  mountCustomerHistory(overlay.querySelector('[data-chd-body]'), {
    user: user || getStoredUser(),
    from,
    initialQuery: query,
    initialTab,
    compact: true,
    endpoints: endpoints || undefined
  });

  return { close };
}