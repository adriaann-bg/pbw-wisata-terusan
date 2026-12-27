export const API_BASE =
  window.location.hostname === 'localhost' || window.location.hostname === '127.0.0.1'
    ? '/api'
    : 'https://api-wisataterusan.adriandev.my.id/api';

export function getSessionToken() {
  let token = localStorage.getItem('wt_session_token');
  if (!token) {
    token =
      typeof crypto !== 'undefined' && crypto.randomUUID
        ? crypto.randomUUID()
        : `sess-${Date.now()}-${Math.random().toString(36).slice(2)}`;
    localStorage.setItem('wt_session_token', token);
  }
  return token;
}

export function getAuthHeaders() {
  const jwt = localStorage.getItem('wt_jwt');
  const headers = {
    'Content-Type': 'application/json',
    'X-Session-Token': getSessionToken()
  };
  if (jwt) {
    headers.Authorization = `Bearer ${jwt}`;
  }
  return headers;
}

export function getStoredUser() {
  const jwt = localStorage.getItem('wt_jwt');
  const raw = localStorage.getItem('wt_user');
  if (!jwt || !raw) return null;
  try {
    return JSON.parse(raw);
  } catch {
    return null;
  }
}

export function clearAuthSession() {
  localStorage.removeItem('wt_jwt');
  localStorage.removeItem('wt_user');
}

export function escapeHtml(val) {
  return String(val ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

export function safeUrl(rawUrl, fallback = '#') {
  const s = String(rawUrl || '').trim();
  if (!s) return fallback;
  if (s.startsWith('/') && !s.startsWith('//')) return s;
  if (s.startsWith('data:image/')) return s;
  try {
    const parsed = new URL(s, window.location.origin);
    if (parsed.protocol === 'https:' || parsed.protocol === 'http:') {
      return parsed.href;
    }
  } catch {
    return fallback;
  }
  return fallback;
}

export function getTodayWib() {
  return new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Asia/Jakarta',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit'
  }).format(new Date());
}

export function formatDateOnly(val) {
  if (!val) return '';
  if (typeof val === 'string') return val.slice(0, 10);
  if (val instanceof Date) {
    return new Intl.DateTimeFormat('en-CA', {
      timeZone: 'Asia/Jakarta',
      year: 'numeric',
      month: '2-digit',
      day: '2-digit'
    }).format(val);
  }
  return String(val).slice(0, 10);
}

export function addDays(dateStr, days) {
  const [y, m, d] = formatDateOnly(dateStr).split('-').map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d + days));
  return dt.toISOString().slice(0, 10);
}

export function formatRupiah(num) {
  return 'Rp ' + Number(num || 0).toLocaleString('id-ID');
}