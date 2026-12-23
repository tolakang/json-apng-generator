// Calls to the server, with the access token when one is set.

import { accountsOn, sessionEnded } from './accounts.js';
import { $ } from './util.js';

const LS_TOKEN = 'janimate:token';
export const getToken = () => { try { return localStorage.getItem(LS_TOKEN) || ''; } catch { return ''; } };

export async function api(path, opts = {}) {
  const headers = new Headers(opts.headers || {});
  const token = getToken();
  if (token) headers.set('Authorization', `Bearer ${token}`);
  const res = await fetch(path, { ...opts, headers });
  if (res.status === 401) {
    if (accountsOn()) { sessionEnded(); throw new Error('Please sign in again'); }
    await askToken();
    if (getToken() && getToken() !== token) return api(path, opts);
    throw new Error('Access token required');
  }
  if (!res.ok) throw new Error((await res.text()) || `HTTP ${res.status}`);
  return res;
}
export const withToken = (url) => { const t = getToken(); return t ? `${url}${url.includes('?') ? '&' : '?'}token=${encodeURIComponent(t)}` : url; };

export function askToken() {
  const dlg = $('#token-dialog');
  const input = $('#token-input');
  input.value = getToken();
  return new Promise((resolve) => {
    dlg.addEventListener('close', () => {
      if (dlg.returnValue === 'ok' && input.value.trim()) localStorage.setItem(LS_TOKEN, input.value.trim());
      resolve();
    }, { once: true });
    dlg.showModal();
  });
}
