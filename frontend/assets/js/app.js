export const API_BASE = '/api';

export function getSessionToken() {
  let token = localStorage.getItem('wt_session_token');
  if (!token) {
    token = crypto.randomUUID ? crypto.randomUUID() : `sess-${Date.now()}-${Math.random().toString(36).slice(2)}`;
    localStorage.setItem('wt_session_token', token);
  }
  return token;
}

export function getAuthHeaders() {
  const jwt = localStorage.getItem('wt_jwt');
  return jwt ? { Authorization: `Bearer ${jwt}`, 'Content-Type': 'application/json' } : { 'Content-Type': 'application/json' };
}

export function formatRupiah(num) {
  return 'Rp ' + Number(num || 0).toLocaleString('id-ID');
}
