import {
  API_BASE,
  getAuthHeaders,
  clearAuthSession,
  escapeHtml
} from '/assets/js/app.js';

const MAX_IMPORT_ROWS = 250;

function normalizeToken(str) {
  return String(str || '')
    .toLowerCase()
    .replace(/^\uFEFF/, '')
    .replace(/[^a-z0-9]+/g, ' ')
    .trim();
}

function detectDelimiter(text) {
  const sampleLine = String(text || '')
    .replace(/^\uFEFF/, '')
    .split(/\r?\n/)
    .find((line) => line.trim().length > 0) || '';

  const counts = { ',': 0, ';': 0, '\t': 0 };
  let inQuotes = false;

  for (let i = 0; i < sampleLine.length; i++) {
    const ch = sampleLine[i];
    if (ch === '"') {
      if (inQuotes && sampleLine[i + 1] === '"') {
        i++;
      } else {
        inQuotes = !inQuotes;
      }
    } else if (!inQuotes && Object.prototype.hasOwnProperty.call(counts, ch)) {
      counts[ch]++;
    }
  }

  let best = ',';
  let max = -1;
  for (const [delim, count] of Object.entries(counts)) {
    if (count > max) {
      max = count;
      best = delim;
    }
  }
  return best;
}

export function parseCsvText(rawText) {
  const text = String(rawText || '').replace(/^\uFEFF/, '');
  if (!text.trim()) return { headers: [], rows: [], delimiter: ',' };

  const delimiter = detectDelimiter(text);
  const matrix = [];
  let row = [];
  let field = '';
  let inQuotes = false;

  for (let i = 0; i < text.length; i++) {
    const ch = text[i];

    if (inQuotes) {
      if (ch === '"') {
        if (text[i + 1] === '"') {
          field += '"';
          i++;
        } else {
          inQuotes = false;
        }
      } else {
        field += ch;
      }
    } else if (ch === '"') {
      inQuotes = true;
    } else if (ch === delimiter) {
      row.push(field.trim());
      field = '';
    } else if (ch === '\r') {
      if (text[i + 1] === '\n') i++;
      row.push(field.trim());
      field = '';
      if (row.some((cell) => cell !== '')) matrix.push(row);
      row = [];
    } else if (ch === '\n') {
      row.push(field.trim());
      field = '';
      if (row.some((cell) => cell !== '')) matrix.push(row);
      row = [];
    } else {
      field += ch;
    }
  }

  row.push(field.trim());
  if (row.some((cell) => cell !== '')) matrix.push(row);

  if (matrix.length === 0) return { headers: [], rows: [], delimiter };

  const used = new Map();
  const headers = matrix[0].map((h, idx) => {
    const base = h || `Kolom_${idx + 1}`;
    const count = (used.get(base) || 0) + 1;
    used.set(base, count);
    return count > 1 ? `${base} (${count})` : base;
  });

  const rows = matrix.slice(1).map((r) => {
    const obj = {};
    headers.forEach((h, idx) => {
      obj[h] = r[idx] !== undefined ? r[idx] : '';
    });
    return obj;
  });

  return { headers, rows, delimiter };
}

function autoMatchHeader(fieldDef, csvHeaders) {
  const candidates = [
    fieldDef.key,
    fieldDef.label,
    ...(Array.isArray(fieldDef.aliases) ? fieldDef.aliases : [])
  ].map(normalizeToken);

  for (const h of csvHeaders) {
    const nh = normalizeToken(h);
    if (candidates.includes(nh)) return h;
  }

  for (const h of csvHeaders) {
    const nh = normalizeToken(h);
    if (candidates.some((c) => c && (nh.includes(c) || c.includes(nh)))) {
      return h;
    }
  }
  return '';
}

function downloadTemplateCsv(entityType, fields, sampleRows = []) {
  const quote = (v) => `"${String(v ?? '').replace(/"/g, '""')}"`;
  const headerLine = fields.map((f) => quote(f.key)).join(',');
  const dataLines =
    sampleRows.length > 0
      ? sampleRows.map((r) => fields.map((f) => quote(r[f.key] ?? f.defaultValue ?? '')).join(','))
      : [fields.map((f) => quote(f.placeholder ?? f.defaultValue ?? '')).join(',')];

  const blob = new Blob([`\uFEFF${headerLine}\r\n${dataLines.join('\r\n')}`], {
    type: 'text/csv;charset=utf-8;'
  });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = `template-import-${String(entityType || 'data').toLowerCase()}.csv`;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  URL.revokeObjectURL(url);
}

function downloadGeneratedCredentialsCsv(creds, baseName = 'kredensial-staf') {
  const neutralize = (v) => {
    const s = String(v ?? '');
    const guarded = /^[=+\-@\t\r]/.test(s) ? `'${s}` : s;
    return `"${guarded.replace(/"/g, '""')}"`;
  };
  const header = ['email', 'full_name', 'role', 'temp_password'].map(neutralize).join(',');
  const body = creds
    .map((c) => [c.email, c.full_name, c.role, c.temp_password].map(neutralize).join(','))
    .join('\r\n');
  const blob = new Blob([`\uFEFF${header}\r\n${body}`], { type: 'text/csv;charset=utf-8;' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = `${baseName}-sementara.csv`;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  URL.revokeObjectURL(url);
}

export function mountBulkImportPanel(container, options = {}) {
  const root = typeof container === 'string' ? document.querySelector(container) : container;
  if (!root) return null;

  const {
    title = 'Bulk Import CSV',
    subtitle = 'Unggah file .csv, petakan kolom header secara dinamis, lalu periksa pratinjau sebelum mengimpor.',
    entityType = 'ATTRACTIONS',
    endpoint = `${API_BASE}/admin/import/${encodeURIComponent(String(entityType).toLowerCase())}`,
    fields = [],
    sampleRows = [],
    maxFileSizeMb = 2,
    onSuccess = null
  } = options;

  const state = {
    file: null,
    headers: [],
    rows: [],
    mapping: {},
    defaults: {},
    submitting: false
  };

  fields.forEach((f) => {
    state.mapping[f.key] = '';
    state.defaults[f.key] = f.defaultValue !== undefined ? String(f.defaultValue) : '';
  });

  root.innerHTML = `
    <div class="space-y-4">
      <div class="flex flex-wrap justify-between items-start gap-3">
        <div>
          <h3 class="text-base font-black text-slate-900">${escapeHtml(title)}</h3>
          <p class="text-xs text-slate-500 mt-0.5">${escapeHtml(subtitle)}</p>
        </div>
        ${
          fields.length > 0
            ? `
              <button
                type="button"
                data-bi-template
                class="px-3.5 py-2 rounded-xl border-2 border-slate-200 bg-white hover:bg-slate-100 text-slate-700 text-xs font-extrabold transition"
              >
                Unduh Template CSV
              </button>
            `
            : ''
        }
      </div>

      <!-- Dropzone -->
      <div class="bg-sky-50/60 border-2 border-dashed border-sky-300 rounded-3xl p-5 text-center space-y-2">
        <input data-bi-file type="file" accept=".csv,text/csv" class="hidden" />
        <p class="text-xs font-bold text-slate-700">Pilih file <strong>.csv</strong> (maks. ${maxFileSizeMb} MB, ${MAX_IMPORT_ROWS} baris/batch)</p>
        <p class="text-[11px] text-slate-500">Mendukung pemisah koma (,), titik koma (;), atau tab. File .xlsx harap disimpan ulang sebagai CSV UTF-8 terlebih dahulu.</p>
        <div class="pt-1 flex flex-wrap justify-center items-center gap-2">
          <button
            type="button"
            data-bi-pick
            class="px-4 py-2 rounded-xl bg-[#1CB0F6] hover:bg-[#1899D6] border-b-4 border-[#1279AB] active:border-b-2 text-white text-xs font-extrabold transition"
          >
            Pilih File CSV
          </button>
          <span data-bi-filename class="text-xs text-slate-600 font-bold"></span>
        </div>
      </div>

      <div data-bi-alert class="hidden rounded-2xl px-3.5 py-2.5 text-xs font-bold"></div>

      <!-- Mapping & Preview -->
      <div data-bi-workspace class="hidden space-y-4">
        <div class="bg-white border-2 border-slate-200 rounded-3xl p-4 space-y-3">
          <div class="flex flex-wrap justify-between items-center gap-2">
            <h4 class="text-xs font-extrabold uppercase tracking-wider text-slate-700">Pemetaan Kolom (Header Mapping)</h4>
            <span data-bi-stats class="text-[11px] font-extrabold text-[#1279AB]"></span>
          </div>
          <div data-bi-mapping-rows class="space-y-2"></div>
        </div>

        <div class="bg-white border-2 border-slate-200 rounded-3xl overflow-hidden">
          <div class="px-4 py-2.5 bg-sky-50/70 border-b-2 border-slate-100 flex justify-between items-center">
            <h4 class="text-xs font-extrabold uppercase tracking-wider text-slate-700">Pratinjau 5 Baris Pertama</h4>
            <span class="text-[10px] text-slate-500 font-semibold">Sesuai hasil mapping di atas</span>
          </div>
          <div class="overflow-x-auto">
            <table class="w-full text-left border-collapse text-xs">
              <thead data-bi-preview-head class="bg-slate-50 border-b border-slate-200 text-[10px] uppercase text-slate-500"></thead>
              <tbody data-bi-preview-body class="divide-y divide-slate-100"></tbody>
            </table>
          </div>
        </div>

        <div class="flex flex-wrap justify-end items-center gap-2">
          <button
            type="button"
            data-bi-reset
            class="px-4 py-2.5 rounded-xl border-2 border-slate-200 hover:bg-slate-100 text-slate-700 text-xs font-extrabold transition"
          >
            Ganti File
          </button>
          <button
            type="button"
            data-bi-submit
            class="px-5 py-2.5 rounded-xl bg-[#58CC02] hover:bg-[#4FB802] border-b-4 border-[#46A302] active:border-b-2 text-white text-xs font-extrabold transition disabled:opacity-50"
          >
            Mulai Import Data
          </button>
        </div>
      </div>

      <!-- Result Card -->
      <div data-bi-result class="hidden bg-white border-2 border-slate-200 rounded-3xl p-4 space-y-3"></div>
    </div>
  `;

  const fileInput = root.querySelector('[data-bi-file]');
  const pickBtn = root.querySelector('[data-bi-pick]');
  const filenameEl = root.querySelector('[data-bi-filename]');
  const templateBtn = root.querySelector('[data-bi-template]');
  const alertEl = root.querySelector('[data-bi-alert]');
  const workspaceEl = root.querySelector('[data-bi-workspace]');
  const statsEl = root.querySelector('[data-bi-stats]');
  const mappingRowsEl = root.querySelector('[data-bi-mapping-rows]');
  const previewHeadEl = root.querySelector('[data-bi-preview-head]');
  const previewBodyEl = root.querySelector('[data-bi-preview-body]');
  const resetBtn = root.querySelector('[data-bi-reset]');
  const submitBtn = root.querySelector('[data-bi-submit]');
  const resultEl = root.querySelector('[data-bi-result]');

  function showAlert(msg, kind = 'error') {
    if (!msg) {
      alertEl.classList.add('hidden');
      alertEl.textContent = '';
      return;
    }
    const cls =
      kind === 'success'
        ? 'bg-emerald-50 border-2 border-emerald-300 text-emerald-800'
        : kind === 'warn'
          ? 'bg-amber-50 border-2 border-amber-300 text-amber-800'
          : 'bg-rose-50 border-2 border-rose-200 text-rose-700';
    alertEl.className = `rounded-2xl px-3.5 py-2.5 text-xs font-bold ${cls}`;
    alertEl.textContent = msg;
  }

  function renderPreview() {
    previewHeadEl.innerHTML = `
      <tr>
        <th class="px-3 py-2 font-extrabold">#</th>
        ${fields.map((f) => `<th class="px-3 py-2 font-extrabold whitespace-nowrap">${escapeHtml(f.label)}</th>`).join('')}
      </tr>
    `;

    const sample = state.rows.slice(0, 5);
    if (!sample.length) {
      previewBodyEl.innerHTML = `<tr><td colspan="${fields.length + 1}" class="px-3 py-5 text-center text-slate-400">Tidak ada baris data.</td></tr>`;
      return;
    }

    previewBodyEl.innerHTML = sample
      .map(
        (r, i) => `
          <tr>
            <td class="px-3 py-2 text-slate-400 font-bold">${i + 1}</td>
            ${fields
              .map((f) => {
                const header = state.mapping[f.key];
                const rawVal = header ? r[header] : '';
                const val = rawVal !== '' && rawVal !== undefined ? rawVal : state.defaults[f.key] || '';
                const missingReq = f.required && !val;
                return `<td class="px-3 py-2 whitespace-nowrap ${
                  missingReq ? 'text-rose-600 bg-rose-50 font-bold' : 'text-slate-700'
                }">${escapeHtml(val || (missingReq ? '(kosong)' : '-'))}</td>`;
              })
              .join('')}
          </tr>
        `
      )
      .join('');
  }

  function renderMappingUi() {
    statsEl.textContent = `${state.headers.length} kolom • ${state.rows.length} baris data`;
    mappingRowsEl.innerHTML = fields
      .map((f) => {
        const selected = state.mapping[f.key] || '';
        const optionsHtml = [
          '<option value="">— Tidak dipetakan / pakai default —</option>',
          ...state.headers.map(
            (h) => `<option value="${escapeHtml(h)}" ${h === selected ? 'selected' : ''}>${escapeHtml(h)}</option>`
          )
        ].join('');

        return `
          <div class="grid grid-cols-1 md:grid-cols-12 gap-2 items-center border-2 border-slate-100 bg-slate-50/70 rounded-2xl p-2.5">
            <div class="md:col-span-4">
              <p class="text-xs font-extrabold text-slate-800">
                ${escapeHtml(f.label)}
                ${f.required ? '<span class="text-rose-600">*</span>' : ''}
              </p>
              <p class="text-[10px] font-mono text-slate-400">${escapeHtml(f.key)}</p>
            </div>
            <div class="md:col-span-5">
              <select
                data-bi-map-key="${escapeHtml(f.key)}"
                class="w-full rounded-xl border-2 border-slate-200 bg-white px-2.5 py-1.5 text-xs font-semibold focus:outline-none focus:border-[#1CB0F6]"
              >
                ${optionsHtml}
              </select>
            </div>
            <div class="md:col-span-3">
              <input
                type="text"
                data-bi-default-key="${escapeHtml(f.key)}"
                value="${escapeHtml(state.defaults[f.key] || '')}"
                placeholder="Nilai default"
                class="w-full rounded-xl border-2 border-slate-200 bg-white px-2.5 py-1.5 text-xs font-medium focus:outline-none focus:border-[#1CB0F6]"
              />
            </div>
          </div>
        `;
      })
      .join('');

    renderPreview();
  }

  function resetAll() {
    state.file = null;
    state.headers = [];
    state.rows = [];
    fileInput.value = '';
    filenameEl.textContent = '';
    workspaceEl.classList.add('hidden');
    resultEl.classList.add('hidden');
    showAlert('');
  }

  async function handleFileSelected(file) {
    resultEl.classList.add('hidden');
    showAlert('');
    if (!file) return;

    const lowerName = String(file.name || '').toLowerCase();
    if (lowerName.endsWith('.xlsx') || lowerName.endsWith('.xls')) {
      workspaceEl.classList.add('hidden');
      filenameEl.textContent = '';
      showAlert(
        'File Excel (.xlsx/.xls) belum didukung karena dependensi SheetJS (xlsx) belum terpasang di proyek. Silakan buka di Excel lalu Save As → CSV UTF-8 (.csv).',
        'warn'
      );
      return;
    }

    if (!lowerName.endsWith('.csv')) {
      workspaceEl.classList.add('hidden');
      filenameEl.textContent = '';
      showAlert('Format file tidak didukung. Pilih file berekstensi .csv.');
      return;
    }

    if (file.size > maxFileSizeMb * 1024 * 1024) {
      workspaceEl.classList.add('hidden');
      filenameEl.textContent = '';
      showAlert(`Ukuran file melebihi batas maksimal ${maxFileSizeMb} MB.`);
      return;
    }

    try {
      const text = await file.text();
      const parsed = parseCsvText(text);
      if (parsed.headers.length === 0 || parsed.rows.length === 0) {
        workspaceEl.classList.add('hidden');
        showAlert('File CSV kosong atau tidak memiliki baris data di bawah header.');
        return;
      }

      state.file = file;
      state.headers = parsed.headers;
      state.rows = parsed.rows;
      filenameEl.textContent = `${file.name} (${(file.size / 1024).toFixed(1)} KB)`;

      fields.forEach((f) => {
        state.mapping[f.key] = autoMatchHeader(f, state.headers);
      });

      workspaceEl.classList.remove('hidden');
      renderMappingUi();
    } catch {
      showAlert('Gagal membaca isi file CSV.');
    }
  }

  async function handleSubmit() {
    if (!state.file || state.submitting) return;
    showAlert('');

    const missingRequired = fields.filter((f) => f.required && !state.mapping[f.key] && !String(state.defaults[f.key] || '').trim());
    if (missingRequired.length > 0) {
      showAlert(`Kolom wajib belum dipetakan / diberi default: ${missingRequired.map((f) => f.label).join(', ')}.`);
      return;
    }

    const mappedRows = state.rows.map((rawRow) => {
      const out = {};
      fields.forEach((f) => {
        const header = state.mapping[f.key];
        const rawVal = header ? rawRow[header] : '';
        out[f.key] = rawVal !== '' && rawVal !== undefined ? rawVal : state.defaults[f.key] ?? '';
      });
      return out;
    });

    if (mappedRows.length > MAX_IMPORT_ROWS) {
      showAlert(`Jumlah baris (${mappedRows.length}) melebihi batas maksimal ${MAX_IMPORT_ROWS} baris per batch impor.`);
      return;
    }

    state.submitting = true;
    submitBtn.disabled = true;
    submitBtn.textContent = 'Mengimpor...';

    try {
      const resp = await fetch(endpoint, {
        method: 'POST',
        headers: getAuthHeaders(),
        body: JSON.stringify({
          file_name: state.file.name,
          rows: mappedRows
        })
      });

      if (resp.status === 401) {
        clearAuthSession();
        window.location.replace('/admin-login');
        return;
      }

      const data = await resp.json().catch(() => ({}));
      if (!resp.ok) {
        showAlert(data.error || `Import gagal (HTTP ${resp.status}).`);
        return;
      }

      const totalRows = Number(data.total_rows ?? state.rows.length);
      const inserted = Number(data.inserted_rows ?? data.inserted_count ?? 0);
      const skipped = Number(data.skipped_rows ?? data.skipped_count ?? 0);
      const details = data.skipped_details || data.errors || [];
      const creds = Array.isArray(data.generated_credentials) ? data.generated_credentials : [];

      resultEl.classList.remove('hidden');
      resultEl.innerHTML = `
        <div class="flex flex-wrap justify-between items-center gap-2">
          <h4 class="text-sm font-black text-emerald-800">Proses Import Selesai</h4>
          <span class="text-[11px] font-bold text-slate-500">${escapeHtml(state.file.name)}</span>
        </div>
        <div class="grid grid-cols-3 gap-2 text-center">
          <div class="bg-slate-50 border-2 border-slate-200 rounded-2xl p-2.5">
            <p class="text-[10px] uppercase font-extrabold text-slate-400">Total Baris</p>
            <p class="text-lg font-black text-slate-900">${totalRows}</p>
          </div>
          <div class="bg-emerald-50 border-2 border-emerald-200 rounded-2xl p-2.5">
            <p class="text-[10px] uppercase font-extrabold text-emerald-600">Berhasil</p>
            <p class="text-lg font-black text-emerald-700">${inserted}</p>
          </div>
          <div class="bg-amber-50 border-2 border-amber-200 rounded-2xl p-2.5">
            <p class="text-[10px] uppercase font-extrabold text-amber-600">Dilewati</p>
            <p class="text-lg font-black text-amber-700">${skipped}</p>
          </div>
        </div>
        ${
          Array.isArray(details) && details.length > 0
            ? `
              <div class="max-h-40 overflow-y-auto border-2 border-slate-200 rounded-2xl divide-y divide-slate-100 text-[11px]">
                ${details
                  .slice(0, 50)
                  .map(
                    (d) => `
                      <div class="px-3 py-1.5 flex justify-between gap-2">
                        <span class="font-mono font-bold text-slate-600">Baris ${escapeHtml(String(d.row ?? '-'))}</span>
                        <span class="text-rose-600 font-semibold text-right">${escapeHtml(d.reason || d.message || String(d))}</span>
                      </div>
                    `
                  )
                  .join('')}
              </div>
            `
            : ''
        }
        ${
          creds.length > 0
            ? `
              <div class="border-2 border-amber-300 bg-amber-50 rounded-2xl p-3 space-y-2">
                <div class="flex flex-wrap justify-between items-center gap-2">
                  <p class="text-[11px] font-extrabold text-amber-900">
                    ${creds.length} Password Sementara Dibuat Otomatis — simpan sebelum menutup!
                  </p>
                  <button
                    type="button"
                    data-bi-download-creds
                    class="px-3 py-1.5 rounded-xl bg-[#F59E0B] hover:bg-amber-600 text-amber-950 text-[10px] font-extrabold border-b-2 border-amber-700"
                  >
                    Unduh CSV Kredensial
                  </button>
                </div>
                <div class="max-h-36 overflow-y-auto divide-y divide-amber-200/70 text-[11px] font-mono">
                  ${creds
                    .map(
                      (c) => `
                        <div class="py-1 flex flex-wrap justify-between gap-2 text-amber-950">
                          <span>${escapeHtml(c.email)} (${escapeHtml(c.role)})</span>
                          <strong class="select-all">${escapeHtml(c.temp_password)}</strong>
                        </div>
                      `
                    )
                    .join('')}
                </div>
              </div>
            `
            : ''
        }
      `;

      resultEl.querySelector('[data-bi-download-creds]')?.addEventListener('click', () => {
        downloadGeneratedCredentialsCsv(creds, String(entityType || 'staff').toLowerCase());
      });

      showAlert(`Import selesai: ${inserted} berhasil, ${skipped} dilewati.`, skipped > 0 && inserted === 0 ? 'warn' : 'success');
      if (typeof onSuccess === 'function') onSuccess(data);
    } catch {
      showAlert('Gagal menghubungi server saat proses upload CSV.');
    } finally {
      state.submitting = false;
      submitBtn.disabled = false;
      submitBtn.textContent = 'Mulai Import Data';
    }
  }

  pickBtn.addEventListener('click', () => fileInput.click());
  fileInput.addEventListener('change', () => handleFileSelected(fileInput.files?.[0] || null));
  resetBtn.addEventListener('click', resetAll);
  submitBtn.addEventListener('click', handleSubmit);
  templateBtn?.addEventListener('click', () => downloadTemplateCsv(entityType, fields, sampleRows));

  mappingRowsEl.addEventListener('change', (ev) => {
    const sel = ev.target.closest('[data-bi-map-key]');
    if (!sel) return;
    state.mapping[sel.dataset.biMapKey] = sel.value;
    renderPreview();
  });

  mappingRowsEl.addEventListener('input', (ev) => {
    const inp = ev.target.closest('[data-bi-default-key]');
    if (!inp) return;
    state.defaults[inp.dataset.biDefaultKey] = inp.value;
    renderPreview();
  });

  return { reset: resetAll };
}

export function openBulkImportModal(options = {}) {
  document.getElementById('wtBulkImportModal')?.remove();

  const overlay = document.createElement('div');
  overlay.id = 'wtBulkImportModal';
  overlay.className = 'fixed inset-0 z-50 flex items-center justify-center p-4';
  overlay.innerHTML = `
    <div data-bim-backdrop class="absolute inset-0 bg-slate-900/55 backdrop-blur-[1px]"></div>
    <section
      role="dialog"
      aria-modal="true"
      aria-label="${escapeHtml(options.title || 'Bulk Import CSV')}"
      class="relative z-10 w-full max-w-3xl max-h-[90vh] bg-white border-2 border-slate-200 rounded-3xl shadow-2xl flex flex-col overflow-hidden"
    >
      <header class="px-5 py-3.5 bg-[#58CC02] border-b-4 border-[#46A302] text-white flex justify-between items-center gap-3 shrink-0">
        <span class="text-xs font-extrabold uppercase tracking-wider">
          Bulk Import • ${escapeHtml(options.entityType || 'DATA')}
        </span>
        <button
          type="button"
          data-bim-close
          class="w-8 h-8 rounded-xl bg-white/20 hover:bg-white/30 text-white text-sm font-black"
          aria-label="Tutup modal"
        >
          ✕
        </button>
      </header>
      <div data-bim-body class="p-5 overflow-y-auto flex-1 bg-[#F0F9FF]"></div>
    </section>
  `;

  document.body.appendChild(overlay);

  const onKeyDown = (ev) => {
    if (ev.key === 'Escape') close();
  };

  function close() {
    window.removeEventListener('keydown', onKeyDown);
    overlay.remove();
    if (typeof options.onClose === 'function') options.onClose();
  }

  overlay.querySelector('[data-bim-backdrop]')?.addEventListener('click', close);
  overlay.querySelector('[data-bim-close]')?.addEventListener('click', close);
  window.addEventListener('keydown', onKeyDown);

  mountBulkImportPanel(overlay.querySelector('[data-bim-body]'), options);

  return { close };
}