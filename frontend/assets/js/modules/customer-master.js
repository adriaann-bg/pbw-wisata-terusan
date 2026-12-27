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
import { openCustomerHistoryDrawer } from '/assets/js/modules/customer-history.js';

const DEFAULT_ENDPOINTS = {
  list: `${API_BASE}/admin/customers`,
  toggleMemberStatus: (userId) => `${API_BASE}/admin/customers/members/${encodeURIComponent(userId)}/status`
};

const REVENUE_ROLES = new Set(['SUPER_ADMIN', 'KEUANGAN', 'MANAJEMEN', 'MARKETING']);
const EXPORT_ROLES = new Set(['SUPER_ADMIN', 'MARKETING', 'MANAJEMEN']);

const TYPE_BADGE_MAP = {
  SUPER_ADMIN: { cls: 'bg-violet-100 text-violet-800 border border-violet-200', label: 'SUPER_ADMIN' },
  MEMBER: { cls: 'bg-emerald-100 text-emerald-800 border border-emerald-200', label: 'MEMBER' },
  GUEST_BUYER: { cls: 'bg-slate-100 text-slate-700 border border-slate-200', label: 'GUEST' }
};

function neutralizeCsvCell(value) {
  const s = String(value ?? '');
  const guarded = /^[=+\-@\t\r]/.test(s) ? `'${s}` : s;
  return `"${guarded.replace(/"/g, '""')}"`;
}

function downloadCsvFile(filename, rows, columns) {
  const header = columns.map((c) => neutralizeCsvCell(c.label)).join(',');
  const body = rows.map((row) => columns.map((c) => neutralizeCsvCell(c.get(row))).join(',')).join('\r\n');
  const blob = new Blob([`\uFEFF${header}\r\n${body}`], { type: 'text/csv;charset=utf-8;' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  URL.revokeObjectURL(url);
}

function normalizeCustomerRow(raw) {
  const type = String(raw.customer_type || raw.type || (raw.user_id ? 'MEMBER' : 'GUEST_BUYER')).toUpperCase();
  return {
    id: raw.user_id || raw.id || null,
    customer_id: raw.customer_id || raw.id || null,
    customer_code: raw.customer_code || '',
    key: raw.customer_key || raw.customer_code || raw.user_id || raw.email || raw.customer_email || '',
    type,
    name: raw.full_name || raw.customer_name || raw.name || '-',
    email: raw.email || raw.customer_email || '',
    phone: raw.phone_number || raw.customer_phone || raw.phone || '',
    raw_lookup_param: raw.raw_lookup_param || '',
    total_orders: Number(raw.total_orders_paid ?? raw.total_orders ?? raw.paid_orders_count ?? raw.orders_count ?? 0),
    total_visitors: Number(raw.total_pax ?? raw.total_visitors ?? raw.pax_count ?? 0),
    total_spent: raw.total_spent !== undefined && raw.total_spent !== null ? Number(raw.total_spent) : null,
    last_visit_date: raw.last_visit_date || raw.last_visit || null,
    is_active: raw.is_active !== undefined ? Boolean(raw.is_active) : true
  };
}

function getLookupObject(row) {
  if (row.raw_lookup_param) {
    const obj = Object.fromEntries(new URLSearchParams(row.raw_lookup_param).entries());
    if (Object.keys(obj).length > 0) return obj;
  }
  const obj = {};
  if (row.customer_id) obj.customer_id = row.customer_id;
  if (row.customer_code) obj.customer_code = row.customer_code;
  if ((row.type === 'MEMBER' || row.type === 'SUPER_ADMIN') && row.id) obj.user_id = row.id;
  if (row.email && !row.email.includes('***')) obj.email = row.email;
  if (row.phone && !row.phone.includes('****')) obj.phone = row.phone;
  return Object.keys(obj).length > 0 ? obj : null;
}

export function mountCustomerMaster(container, options = {}) {
  const root = typeof container === 'string' ? document.querySelector(container) : container;
  if (!root) return null;

  const user = options.user || getStoredUser();
  const fromModule = options.from || 'pengunjung';
  const endpoints = { ...DEFAULT_ENDPOINTS, ...(options.endpoints || {}) };
  const canSeeRevenue = REVENUE_ROLES.has(user?.role);
  const canToggleMember = user?.role === 'SUPER_ADMIN';
  const canExport = EXPORT_ROLES.has(user?.role);

  const state = {
    search: '',
    type: 'ALL',
    dateFrom: '',
    dateTo: '',
    page: 1,
    limit: String(options.limit || 20),
    totalPages: 1,
    total: 0,
    rows: [],
    loading: false,
    reqSeq: 0
  };

  root.innerHTML = `
    <div class="space-y-4">
      <section class="bg-white border-2 border-slate-200 rounded-3xl p-4 shadow-sm space-y-3">
        <div class="grid grid-cols-1 md:grid-cols-12 gap-3">
          <div class="md:col-span-4">
            <label class="block text-[11px] font-extrabold text-slate-500 uppercase tracking-wide mb-1">Cari Pelanggan</label>
            <input
              data-cm-search
              type="search"
              placeholder="ID pelanggan, nama, email, atau nomor WA..."
              class="w-full rounded-xl border-2 border-slate-200 px-3.5 py-2 text-sm font-medium focus:outline-none focus:border-[#1CB0F6] transition"
            />
          </div>
          <div class="md:col-span-2">
            <label class="block text-[11px] font-extrabold text-slate-500 uppercase tracking-wide mb-1">Tipe</label>
            <select
              data-cm-type
              class="w-full rounded-xl border-2 border-slate-200 px-3 py-2 text-sm font-semibold bg-white focus:outline-none focus:border-[#1CB0F6] transition"
            >
              <option value="ALL">Semua</option>
              <option value="MEMBER">Member</option>
              <option value="GUEST_BUYER">Guest Buyer</option>
              <option value="SUPER_ADMIN">Super Admin</option>
            </select>
          </div>
          <div class="md:col-span-2">
            <label class="block text-[11px] font-extrabold text-slate-500 uppercase tracking-wide mb-1">Kunjungan Dari</label>
            <input
              data-cm-from
              type="date"
              class="w-full rounded-xl border-2 border-slate-200 px-3 py-2 text-sm font-medium focus:outline-none focus:border-[#1CB0F6] transition"
            />
          </div>
          <div class="md:col-span-2">
            <label class="block text-[11px] font-extrabold text-slate-500 uppercase tracking-wide mb-1">Sampai</label>
            <input
              data-cm-to
              type="date"
              class="w-full rounded-xl border-2 border-slate-200 px-3 py-2 text-sm font-medium focus:outline-none focus:border-[#1CB0F6] transition"
            />
          </div>
          <div class="md:col-span-2 flex items-end gap-2">
            <button
              data-cm-reset
              type="button"
              class="flex-1 py-2 px-3 rounded-xl border-2 border-slate-200 hover:bg-slate-100 text-slate-700 text-xs font-extrabold transition"
            >
              Reset
            </button>
            ${
              canExport
                ? `
                  <button
                    data-cm-export
                    type="button"
                    class="flex-1 py-2 px-3 rounded-xl bg-[#1CB0F6] hover:bg-[#1899D6] border-b-2 border-[#1279AB] text-white text-xs font-extrabold transition"
                  >
                    CSV
                  </button>
                `
                : ''
            }
          </div>
        </div>

        <div data-cm-alert class="hidden rounded-2xl px-3.5 py-2.5 text-xs font-bold"></div>
      </section>

      <section class="bg-white border-2 border-slate-200 rounded-3xl shadow-sm overflow-hidden">
        <div class="px-5 py-3.5 border-b-2 border-slate-100 flex flex-wrap justify-between items-center gap-2">
          <div class="text-xs font-semibold text-slate-600">
            Menampilkan <strong data-cm-count class="text-slate-900">0</strong> pelanggan
          </div>
          <button
            data-cm-refresh
            type="button"
            class="text-xs font-extrabold text-[#1CB0F6] hover:underline"
          >
            Muat ulang
          </button>
        </div>

        <div class="overflow-x-auto">
          <table class="w-full text-left border-collapse text-xs">
            <thead class="bg-sky-50/70 border-b-2 border-slate-100 text-slate-500 uppercase text-[10px] tracking-wider">
              <tr>
                <th class="px-4 py-3 font-extrabold">Nama</th>
                <th class="px-4 py-3 font-extrabold">Kontak</th>
                <th class="px-4 py-3 font-extrabold">Tipe</th>
                <th class="px-4 py-3 font-extrabold">Status</th>
                <th class="px-4 py-3 font-extrabold text-right">Aksi</th>
              </tr>
            </thead>
            <tbody data-cm-tbody class="divide-y divide-slate-100">
              <tr>
                <td colspan="5" class="px-4 py-8 text-center text-slate-400 font-semibold">
                  Memuat data pelanggan...
                </td>
              </tr>
            </tbody>
          </table>
        </div>

        <div class="px-5 py-3.5 border-t-2 border-slate-100 bg-slate-50/60 flex flex-wrap justify-between items-center gap-2 text-xs">
          <div class="flex items-center gap-2">
            <span data-cm-page-info class="text-slate-500 font-semibold">Halaman 1 dari 1</span>
            <select data-cm-limit class="border-2 border-slate-200 rounded-xl px-2 py-1 text-xs font-bold bg-white">
              <option value="10">10 / hal</option>
              <option value="20" ${state.limit === '20' ? 'selected' : ''}>20 / hal</option>
              <option value="50">50 / hal</option>
              <option value="100">100 / hal</option>
              <option value="ALL">Semua</option>
            </select>
          </div>
          <div class="flex items-center gap-2">
            <button
              data-cm-prev
              type="button"
              class="px-3 py-1.5 rounded-xl border-2 border-slate-200 bg-white hover:bg-slate-100 font-extrabold disabled:opacity-40"
            >
              ← Sebelumnya
            </button>
            <button
              data-cm-next
              type="button"
              class="px-3 py-1.5 rounded-xl border-2 border-slate-200 bg-white hover:bg-slate-100 font-extrabold disabled:opacity-40"
            >
              Berikutnya →
            </button>
          </div>
        </div>
      </section>
    </div>
  `;

  const searchInput = root.querySelector('[data-cm-search]');
  const typeSelect = root.querySelector('[data-cm-type]');
  const fromInput = root.querySelector('[data-cm-from]');
  const toInput = root.querySelector('[data-cm-to]');
  const resetBtn = root.querySelector('[data-cm-reset]');
  const exportBtn = root.querySelector('[data-cm-export]');
  const refreshBtn = root.querySelector('[data-cm-refresh]');
  const alertEl = root.querySelector('[data-cm-alert]');
  const tbody = root.querySelector('[data-cm-tbody]');
  const countEl = root.querySelector('[data-cm-count]');
  const pageInfoEl = root.querySelector('[data-cm-page-info]');
  const limitSelect = root.querySelector('[data-cm-limit]');
  const prevBtn = root.querySelector('[data-cm-prev]');
  const nextBtn = root.querySelector('[data-cm-next]');

  function showAlert(msg, kind = 'error') {
    if (!msg) {
      alertEl.classList.add('hidden');
      alertEl.textContent = '';
      return;
    }
    const styles =
      kind === 'success'
        ? 'bg-emerald-50 border-2 border-emerald-300 text-emerald-800'
        : 'bg-rose-50 border-2 border-rose-200 text-rose-700';
    alertEl.className = `rounded-2xl px-3.5 py-2.5 text-xs font-bold ${styles}`;
    alertEl.textContent = msg;
  }

  function openDetailModal(row) {
    document.getElementById('wtCustomerDetailModal')?.remove();
    const isMember = row.type === 'MEMBER';
    const badge = TYPE_BADGE_MAP[row.type] || TYPE_BADGE_MAP.GUEST_BUYER;

    const modal = document.createElement('div');
    modal.id = 'wtCustomerDetailModal';
    modal.className = 'fixed inset-0 z-50 flex items-center justify-center p-4';
    modal.innerHTML = `
      <div data-cd-backdrop class="absolute inset-0 bg-slate-900/50 backdrop-blur-[1px]"></div>
      <div role="dialog" aria-modal="true" class="relative z-10 w-full max-w-lg bg-white border-2 border-slate-200 rounded-3xl shadow-2xl overflow-hidden">
        <div class="bg-slate-900 text-white px-5 py-4 flex items-center justify-between gap-2">
          <div>
            <p class="text-[10px] font-bold uppercase tracking-widest text-slate-300">Detail / Edit Pelanggan</p>
            <h3 class="text-base font-extrabold">${escapeHtml(row.name)}</h3>
          </div>
          <button type="button" data-cd-close class="w-8 h-8 rounded-xl bg-white/15 hover:bg-white/25 text-white text-sm font-black">✕</button>
        </div>
        <div class="p-5 space-y-4 text-xs">
          <div class="grid grid-cols-2 gap-3 bg-slate-50 border border-slate-200 rounded-2xl p-3.5">
            <div>
              <span class="block text-[10px] font-bold uppercase text-slate-400">Kode Pelanggan</span>
              <strong class="font-mono text-slate-900">${escapeHtml(row.customer_code || '-')}</strong>
            </div>
            <div>
              <span class="block text-[10px] font-bold uppercase text-slate-400">Tipe Akun</span>
              <span class="inline-block mt-0.5 px-2.5 py-0.5 rounded-full text-[10px] font-extrabold ${badge.cls}">${escapeHtml(badge.label)}</span>
            </div>
            <div>
              <span class="block text-[10px] font-bold uppercase text-slate-400">Email</span>
              <strong class="text-slate-800 break-all">${escapeHtml(row.email || '-')}</strong>
            </div>
            <div>
              <span class="block text-[10px] font-bold uppercase text-slate-400">No. WhatsApp</span>
              <strong class="text-slate-800">${escapeHtml(row.phone || '-')}</strong>
            </div>
            <div>
              <span class="block text-[10px] font-bold uppercase text-slate-400">Order Lunas</span>
              <strong class="text-slate-900">${row.total_orders} transaksi</strong>
            </div>
            <div>
              <span class="block text-[10px] font-bold uppercase text-slate-400">Total Pax</span>
              <strong class="text-slate-900">${row.total_visitors} pax</strong>
            </div>
            ${
              canSeeRevenue
                ? `
                  <div>
                    <span class="block text-[10px] font-bold uppercase text-slate-400">Total Belanja</span>
                    <strong class="text-emerald-700">${row.total_spent !== null ? escapeHtml(formatRupiah(row.total_spent)) : '-'}</strong>
                  </div>
                `
                : ''
            }
            <div>
              <span class="block text-[10px] font-bold uppercase text-slate-400">Kunjungan Terakhir</span>
              <strong class="text-slate-800">${escapeHtml(row.last_visit_date ? formatDateOnly(row.last_visit_date) : '-')}</strong>
            </div>
          </div>

          <div class="space-y-1.5">
            <label for="cdStatusSelect" class="block text-[11px] font-extrabold uppercase tracking-wide text-slate-500">Status Akun</label>
            ${
              isMember && canToggleMember && row.id
                ? `
                  <select id="cdStatusSelect" class="w-full border-2 border-slate-200 rounded-xl px-3 py-2 text-sm font-bold bg-white focus:outline-none focus:border-[#1CB0F6]">
                    <option value="ACTIVE" ${row.is_active ? 'selected' : ''}>Aktif</option>
                    <option value="INACTIVE" ${!row.is_active ? 'selected' : ''}>Nonaktif</option>
                  </select>
                `
                : `
                  <div class="px-3 py-2 rounded-xl bg-slate-100 text-slate-600 font-semibold">
                    ${isMember ? (row.is_active ? 'Aktif (hanya Super Admin yang dapat mengubah status)' : 'Nonaktif (hanya Super Admin yang dapat mengubah status)') : 'Akun Guest / Non-Member'}
                  </div>
                `
            }
          </div>

          <div class="flex justify-end gap-2 pt-2 border-t border-slate-100">
            <button type="button" data-cd-close class="px-4 py-2 rounded-xl border-2 border-slate-200 hover:bg-slate-100 text-slate-700 font-extrabold">Tutup</button>
            ${
              isMember && canToggleMember && row.id
                ? `<button type="button" data-cd-save class="px-4 py-2 rounded-xl bg-teal-700 hover:bg-teal-800 text-white font-extrabold">Simpan Perubahan</button>`
                : ''
            }
          </div>
        </div>
      </div>
    `;

    document.body.appendChild(modal);
    const close = () => modal.remove();
    modal.querySelector('[data-cd-backdrop]')?.addEventListener('click', close);
    modal.querySelectorAll('[data-cd-close]').forEach((b) => b.addEventListener('click', close));

    modal.querySelector('[data-cd-save]')?.addEventListener('click', async () => {
      const targetState = modal.querySelector('#cdStatusSelect').value === 'ACTIVE';
      if (targetState === row.is_active) {
        close();
        return;
      }
      if (!window.confirm(`Yakin ingin mengubah status akun member ${row.email} menjadi ${targetState ? 'Aktif' : 'Nonaktif'}?`)) {
        return;
      }
      const btn = modal.querySelector('[data-cd-save]');
      btn.disabled = true;
      btn.textContent = 'Menyimpan...';
      try {
        const resp = await fetch(endpoints.toggleMemberStatus(row.id), {
          method: 'PATCH',
          headers: getAuthHeaders(),
          body: JSON.stringify({ is_active: targetState })
        });
        if (resp.status === 401) {
          clearAuthSession();
          window.location.replace('/admin-login');
          return;
        }
        const data = await resp.json().catch(() => ({}));
        if (!resp.ok) {
          showAlert(data.error || 'Gagal memperbarui status akun member.');
          return;
        }
        showAlert(`Status akun ${row.email} berhasil diubah menjadi ${targetState ? 'Aktif' : 'Nonaktif'}.`, 'success');
        close();
        await loadCustomers();
      } catch {
        showAlert('Gagal menghubungi server saat mengubah status member.');
      } finally {
        btn.disabled = false;
        btn.textContent = 'Simpan Perubahan';
      }
    });
  }

  function renderRows() {
    countEl.textContent = String(state.total || state.rows.length);
    pageInfoEl.textContent = `Halaman ${state.page} dari ${Math.max(1, state.totalPages)}`;
    prevBtn.disabled = state.page <= 1 || state.loading;
    nextBtn.disabled = state.page >= state.totalPages || state.loading;

    if (state.rows.length === 0) {
      tbody.innerHTML = `
        <tr>
          <td colspan="5" class="px-4 py-10 text-center text-slate-400 font-semibold">
            Tidak ada data pelanggan yang cocok dengan filter.
          </td>
        </tr>
      `;
      return;
    }

    tbody.innerHTML = state.rows
      .map((row, idx) => {
        const isMember = row.type === 'MEMBER';
        const badge = TYPE_BADGE_MAP[row.type] || TYPE_BADGE_MAP.GUEST_BUYER;
        const statusBadge = !isMember
          ? '<span class="text-slate-400">-</span>'
          : row.is_active
            ? '<span class="px-2 py-0.5 rounded-full bg-emerald-100 text-emerald-800 text-[10px] font-extrabold">Aktif</span>'
            : '<span class="px-2 py-0.5 rounded-full bg-rose-100 text-rose-800 text-[10px] font-extrabold">Nonaktif</span>';

        const lookupObj = getLookupObject(row);
        const lookupQuery = lookupObj ? new URLSearchParams(lookupObj).toString() : '';
        const fullHistoryHref = `/admin/pengunjung/riwayat?from=${encodeURIComponent(fromModule)}${lookupQuery ? `&${lookupQuery}` : ''}`;

        return `
          <tr class="hover:bg-sky-50/40 transition">
            <td class="px-4 py-3 whitespace-nowrap">
              <div class="font-extrabold text-slate-900">${escapeHtml(row.name)}</div>
              ${row.customer_code ? `<div class="text-[10px] font-mono text-slate-400">${escapeHtml(row.customer_code)}</div>` : ''}
            </td>
            <td class="px-4 py-3 text-slate-600">
              <div class="font-semibold">${escapeHtml(row.email || '-')}</div>
              <div class="text-[11px] text-slate-400">${escapeHtml(row.phone || '-')}</div>
            </td>
            <td class="px-4 py-3">
              <span class="px-2.5 py-0.5 rounded-full text-[10px] font-extrabold ${badge.cls}">
                ${escapeHtml(badge.label)}
              </span>
            </td>
            <td class="px-4 py-3">${statusBadge}</td>
            <td class="px-4 py-3 text-right whitespace-nowrap">
              <div class="inline-flex items-center gap-1.5">
                <button
                  type="button"
                  data-cm-detail-idx="${idx}"
                  class="px-2.5 py-1.5 rounded-xl border-2 border-slate-200 bg-white hover:bg-slate-100 text-slate-700 text-[11px] font-extrabold transition"
                >
                  Detail/Edit
                </button>
                <button
                  type="button"
                  data-cm-card-idx="${idx}"
                  class="px-2.5 py-1.5 rounded-xl border-2 border-amber-200 bg-amber-50 hover:bg-amber-100 text-amber-800 text-[11px] font-extrabold transition"
                >
                  Cetak Kartu
                </button>
                <button
                  type="button"
                  data-cm-drawer-idx="${idx}"
                  class="px-2.5 py-1.5 rounded-xl bg-[#1CB0F6] hover:bg-[#1899D6] border-b-2 border-[#1279AB] text-white text-[11px] font-extrabold transition"
                >
                  Riwayat
                </button>
                <a
                  href="${escapeHtml(safeUrl(fullHistoryHref, '/admin/pengunjung/riwayat'))}"
                  title="Buka halaman penuh"
                  class="px-2 py-1.5 rounded-xl border-2 border-slate-200 hover:bg-slate-100 text-slate-600 text-[11px] font-extrabold transition"
                >
                  ↗
                </a>
              </div>
            </td>
          </tr>
        `;
      })
      .join('');
  }

  async function loadCustomers() {
    const seq = ++state.reqSeq;
    state.loading = true;
    showAlert('');
    prevBtn.disabled = true;
    nextBtn.disabled = true;

    const effectiveLimit = state.limit === 'ALL' ? 1000 : Number(state.limit || 20);
    const params = new URLSearchParams({
      page: String(state.page),
      limit: String(effectiveLimit)
    });
    if (state.search.trim()) params.set('search', state.search.trim());
    if (state.type && state.type !== 'ALL') params.set('type', state.type);
    if (state.dateFrom) params.set('date_from', state.dateFrom);
    if (state.dateTo) params.set('date_to', state.dateTo);

    tbody.innerHTML = `
      <tr>
        <td colspan="5" class="px-4 py-8 text-center text-slate-400 font-semibold">
          Memuat data pelanggan...
        </td>
      </tr>
    `;

    try {
      const resp = await fetch(`${endpoints.list}?${params.toString()}`, {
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
        state.rows = [];
        state.total = 0;
        renderRows();
        showAlert(data.error || `Gagal memuat data pelanggan (HTTP ${resp.status}).`);
        return;
      }

      const rawList = data.customers || data.items || data.data || [];
      state.rows = Array.isArray(rawList) ? rawList.map(normalizeCustomerRow) : [];
      const pag = data.pagination || {};
      state.total = Number(pag.total ?? data.total ?? state.rows.length);
      state.totalPages = state.limit === 'ALL'
        ? 1
        : Number(pag.total_pages ?? pag.totalPages ?? Math.max(1, Math.ceil(state.total / effectiveLimit)));
      renderRows();
    } catch {
      if (seq !== state.reqSeq) return;
      state.rows = [];
      renderRows();
      showAlert('Tidak dapat terhubung ke server. Periksa koneksi lalu coba lagi.');
    } finally {
      if (seq === state.reqSeq) {
        state.loading = false;
        prevBtn.disabled = state.page <= 1;
        nextBtn.disabled = state.page >= state.totalPages;
      }
    }
  }

  tbody.addEventListener('click', (ev) => {
    const detailBtn = ev.target.closest('[data-cm-detail-idx]');
    if (detailBtn) {
      const row = state.rows[Number(detailBtn.dataset.cmDetailIdx)];
      if (row) openDetailModal(row);
      return;
    }

    const cardBtn = ev.target.closest('[data-cm-card-idx]');
    if (cardBtn) {
      window.alert('Dalam proses pengembangan');
      return;
    }

    const drawerBtn = ev.target.closest('[data-cm-drawer-idx]');
    if (drawerBtn) {
      const row = state.rows[Number(drawerBtn.dataset.cmDrawerIdx)];
      if (!row) return;
      const query = getLookupObject(row);
      if (!query) {
        showAlert('Data lookup pelanggan tidak tersedia untuk baris ini.');
        return;
      }
      openCustomerHistoryDrawer({
        query,
        from: fromModule,
        user
      });
    }
  });

  let debounceTimer = null;
  searchInput.addEventListener('input', () => {
    clearTimeout(debounceTimer);
    debounceTimer = setTimeout(() => {
      state.search = searchInput.value;
      state.page = 1;
      loadCustomers();
    }, 300);
  });

  typeSelect.addEventListener('change', () => {
    state.type = typeSelect.value;
    state.page = 1;
    loadCustomers();
  });

  fromInput.addEventListener('change', () => {
    state.dateFrom = fromInput.value;
    state.page = 1;
    loadCustomers();
  });

  toInput.addEventListener('change', () => {
    state.dateTo = toInput.value;
    state.page = 1;
    loadCustomers();
  });

  limitSelect.addEventListener('change', () => {
    state.limit = limitSelect.value;
    state.page = 1;
    loadCustomers();
  });

  resetBtn.addEventListener('click', () => {
    searchInput.value = '';
    typeSelect.value = 'ALL';
    fromInput.value = '';
    toInput.value = '';
    state.search = '';
    state.type = 'ALL';
    state.dateFrom = '';
    state.dateTo = '';
    state.page = 1;
    loadCustomers();
  });

  refreshBtn.addEventListener('click', loadCustomers);

  prevBtn.addEventListener('click', () => {
    if (state.page > 1) {
      state.page -= 1;
      loadCustomers();
    }
  });

  nextBtn.addEventListener('click', () => {
    if (state.page < state.totalPages) {
      state.page += 1;
      loadCustomers();
    }
  });

  exportBtn?.addEventListener('click', () => {
    if (!state.rows.length) {
      showAlert('Tidak ada data pada halaman ini untuk diekspor.');
      return;
    }
    const cols = [
      { label: 'Kode Pelanggan', get: (r) => r.customer_code },
      { label: 'Nama', get: (r) => r.name },
      { label: 'Email', get: (r) => r.email },
      { label: 'Telepon', get: (r) => r.phone },
      { label: 'Tipe', get: (r) => r.type },
      { label: 'Order Lunas', get: (r) => r.total_orders },
      { label: 'Total Pax', get: (r) => r.total_visitors }
    ];
    if (canSeeRevenue) {
      cols.push({ label: 'Total Belanja', get: (r) => (r.total_spent !== null ? r.total_spent : '') });
    }
    cols.push(
      { label: 'Kunjungan Terakhir', get: (r) => (r.last_visit_date ? formatDateOnly(r.last_visit_date) : '') },
      { label: 'Status Akun', get: (r) => (r.type === 'MEMBER' ? (r.is_active ? 'Aktif' : 'Nonaktif') : '-') }
    );
    downloadCsvFile(`master-pengunjung-${formatDateOnly(new Date())}.csv`, state.rows, cols);
  });

  loadCustomers();

  return {
    reload: loadCustomers,
    getState: () => ({ ...state })
  };
}