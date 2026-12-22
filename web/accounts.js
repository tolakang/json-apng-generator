// janimate accounts UI: sign-in page, account menu (change password, sign out) and the Users dashboard.
// Only active when the server runs with JANIMATE_DATA_DIR (GET /api/me says `accounts: true`).
// The session is an HttpOnly cookie, so no secret is ever stored in JavaScript or localStorage.

import { initBrandingPage, loadBrandingPage } from './brand.js';

const $ = (sel, root = document) => root.querySelector(sel);
const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

const state = { accounts: false, signup: false, user: null, onSignedIn: null, onSignedOut: null, users: [] };

async function call(path, opts = {}) {
  const headers = new Headers(opts.headers || {});
  if (opts.json !== undefined) headers.set('Content-Type', 'application/json');
  const res = await fetch(path, { ...opts, headers, body: opts.json !== undefined ? JSON.stringify(opts.json) : opts.body, credentials: 'same-origin' });
  if (res.status === 401 && path !== '/api/login' && path !== '/api/register' && state.accounts) { showLogin('Your session ended. Please sign in again.'); }
  if (!res.ok) throw new Error((await res.text()) || `HTTP ${res.status}`);
  return res.status === 204 ? null : res.json();
}

const isAdmin = () => state.user?.role === 'admin';
const initial = (name) => (name || '?').trim().charAt(0).toUpperCase();
function ago(ts) {
  if (!ts) return 'Never';
  const s = Math.max(0, Date.now() / 1000 - ts);
  if (s < 60) return 'Just now';
  if (s < 3600) return `${Math.round(s / 60)} min ago`;
  if (s < 86400) return `${Math.round(s / 3600)} h ago`;
  if (s < 86400 * 30) return `${Math.round(s / 86400)} days ago`;
  return new Date(ts * 1000).toLocaleDateString();
}
function showError(el, msg) { el.textContent = msg || ''; el.hidden = !msg; }

/* ---------- views ---------- */
function setView(view) {
  document.body.dataset.view = view;
  $('#login-view').hidden = view !== 'login';
  $('#users-view').hidden = view !== 'users';
  $('#branding-view').hidden = view !== 'branding';
  for (const el of document.querySelectorAll('.hero, #cards')) el.hidden = view !== 'convert';
  $('#nav-convert').toggleAttribute('aria-current', view === 'convert');
  if (view === 'convert') $('#nav-convert').setAttribute('aria-current', 'page');
  $('#nav-users').toggleAttribute('aria-current', view === 'users');
  if (view === 'users') $('#nav-users').setAttribute('aria-current', 'page');
  $('#nav-branding').toggleAttribute('aria-current', view === 'branding');
  if (view === 'branding') $('#nav-branding').setAttribute('aria-current', 'page');
}

function route() {
  if (state.accounts && !state.user) return setView('login');
  if (location.hash === '#users' && isAdmin()) { setView('users'); loadUsers(); return; }
  if (location.hash === '#branding' && isAdmin()) { setView('branding'); loadBrandingPage(); return; }
  setView('convert');
}

function showLogin(msg) {
  state.user = null;
  renderAccount();
  setView('login');
  authPanel('login');
  showError($('#login-error'), msg || '');
  focusSoon('#login-user');
}

/** Switch the sign-in page between the sign-in form, the sign-up form and the "request sent" note. */
/** Focus a field once its panel shows, unless the person is already typing in another visible field. */
function focusSoon(sel) {
  setTimeout(() => {
    const at = document.activeElement;
    if (!(at?.matches('input') && !at.closest('[hidden]'))) $(sel).focus();
  }, 0);
}

function authPanel(which) {
  $('#login-form').hidden = which !== 'login';
  $('#signup-form').hidden = which !== 'signup';
  $('#signup-done').hidden = which !== 'done';
  $('#signup-link').hidden = !state.signup;
  const focus = { login: '#login-user', signup: '#su-user', done: '#signup-done' }[which];
  focusSoon(focus);
}

async function signUp(e) {
  e.preventDefault();
  const errEl = $('#signup-error'); const btn = $('button[type="submit"]', e.target);
  const username = $('#su-user').value.trim(); const pw = $('#su-pass').value;
  if (username.length < 2) return showError(errEl, 'Choose a username of at least 2 characters.');
  if (pw.length < 8) return showError(errEl, 'The password needs at least 8 characters.');
  if (pw !== $('#su-pass2').value) return showError(errEl, 'The two passwords are not the same.');
  btn.disabled = true;
  try {
    const out = await call('/api/register', { method: 'POST', json: { username, password: pw } });
    e.target.reset(); showError(errEl, '');
    $('#signup-done-text').textContent = `Thanks, ${out.username}. An admin needs to approve your account. You can sign in once they have.`;
    $('#login-user').value = out.username;
    authPanel('done');
  } catch (err) { showError(errEl, err.message); }
  finally { btn.disabled = false; }
}

function setPendingBadge(n) {
  const b = $('#pending-badge');
  b.hidden = !n; b.textContent = n ? String(n) : '';
  $('#nav-users').setAttribute('aria-label', n ? `Users, ${n} waiting for approval` : 'Users');
}

function renderAccount() {
  const box = $('#account');
  box.hidden = !state.user;
  document.body.classList.toggle('is-admin', isAdmin());
  $('#nav-users').hidden = !isAdmin();
  $('#nav-branding').hidden = !isAdmin();
  if (!state.user) return;
  $('#account-btn').setAttribute('aria-label', `Menu, signed in as ${state.user.username}`);
  $('.menu-user', box).textContent = state.user.username;
  $('.menu-role', box).textContent = isAdmin() ? 'Admin' : 'Member';
  for (const a of box.querySelectorAll('.admin-only')) a.hidden = !isAdmin();
}

/* ---------- account menu ---------- */
function toggleMenu(open) {
  const menu = $('#account-menu'); const btn = $('#account-btn');
  const show = open ?? menu.hidden;
  menu.hidden = !show; btn.setAttribute('aria-expanded', String(show));
  if (show) menu.querySelector('.menu-item:not([hidden])')?.focus();
}

/* ---------- dialogs ---------- */
function confirmDialog(title, text, okLabel) {
  const dlg = $('#confirm-dialog');
  $('#confirm-title').textContent = title; $('#confirm-text').textContent = text; $('#confirm-ok').textContent = okLabel;
  return new Promise((resolve) => {
    dlg.addEventListener('close', () => resolve(dlg.returnValue === 'ok'), { once: true });
    dlg.returnValue = ''; dlg.showModal();
  });
}

/** Run `submit` when the dialog's OK button is pressed; keep the dialog open and show the error if it throws. */
function formDialog(dlg, submit) {
  const form = $('form', dlg); const errEl = $('.form-error', dlg);
  showError(errEl, '');
  return new Promise((resolve) => {
    const onSubmit = async (e) => {
      if (e.submitter?.value !== 'ok') return; // Cancel closes normally
      e.preventDefault();
      const btn = e.submitter; btn.disabled = true;
      try { const out = await submit(new FormData(form)); cleanup(); dlg.close('ok'); resolve(out ?? true); }
      catch (err) { showError(errEl, err.message); }
      finally { btn.disabled = false; }
    };
    const onClose = () => { cleanup(); resolve(null); };
    const cleanup = () => { form.removeEventListener('submit', onSubmit); dlg.removeEventListener('close', onClose); };
    form.addEventListener('submit', onSubmit);
    dlg.addEventListener('close', onClose, { once: true });
    dlg.showModal();
  });
}

function randomPassword() {
  const abc = 'abcdefghjkmnpqrstuvwxyzABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  const bytes = crypto.getRandomValues(new Uint8Array(14));
  return [...bytes].map((b) => abc[b % abc.length]).join('').replace(/(.{5})(?=.)/g, '$1-');
}

function changePassword(forUser) {
  const dlg = $('#password-dialog'); const form = $('form', dlg);
  form.reset();
  const own = !forUser;
  $('#password-dialog-title').textContent = own ? 'Change password' : `New password for ${forUser.username}`;
  $('.pw-for', dlg).textContent = own ? 'Your other devices will be signed out.' : 'They will be signed out everywhere and need this new password.';
  $('.pw-current', dlg).hidden = !own;
  $('#pw-current').required = own;
  setTimeout(() => (own ? $('#pw-current') : $('#pw-new')).focus(), 0);
  return formDialog(dlg, async (fd) => {
    const next = String(fd.get('new') || '');
    if (next.length < 8) throw new Error('The new password needs at least 8 characters.');
    if (own) await call('/api/me/password', { method: 'POST', json: { current: String(fd.get('current') || ''), new: next } });
    else await call(`/api/users/${forUser.id}`, { method: 'PATCH', json: { password: next } });
  });
}

/* ---------- users dashboard ---------- */
async function loadUsers() {
  const errEl = $('#users-error');
  try {
    const data = await call('/api/users');
    state.users = data.users;
    renderUsers(data);
    showError(errEl, '');
  } catch (e) { showError(errEl, e.message); }
}

function renderUsers({ users, stats }) {
  const tile = (label, value, note) => `<div class="tile"><span class="tile-label">${label}</span><strong class="tile-value">${value}</strong>${note ? `<span class="tile-note">${note}</span>` : ''}</div>`;
  $('#user-stats').innerHTML = [
    tile('People', stats.users - (stats.pending || 0), `${stats.disabled ? `${stats.disabled} disabled` : 'all active'}`),
    ...(stats.pending ? [tile('Waiting for approval', stats.pending, 'signed up on their own')] : []),
    tile('Admins', stats.admins, 'can manage users'),
    tile('Signed in now', stats.signed_in, 'open sessions'),
    tile('Jobs run', stats.jobs_total, `${stats.jobs_running} running now`),
  ].join('');
  const me = state.user?.id;
  setPendingBadge(stats.pending || 0);
  const rank = (u) => (u.pending ? 0 : u.role === 'admin' ? 1 : 2);
  const rows = [...users].sort((a, b) => rank(a) - rank(b) || a.username.localeCompare(b.username));
  $('#user-rows').innerHTML = rows.map((u) => {
    const self = u.id === me;
    if (u.pending) {
      return `<tr data-id="${esc(u.id)}" class="is-pending">
      <td data-label="Person"><span class="person"><span class="avatar" aria-hidden="true">${esc(initial(u.username))}</span><span><strong>${esc(u.username)}</strong><small>Signed up ${esc(ago(u.created))}</small></span></span></td>
      <td data-label="Role">Member</td>
      <td data-label="Status"><span class="pill" data-state="queued">Waiting for approval</span></td>
      <td data-label="Last sign-in">Never</td>
      <td data-label="Jobs" class="num">0</td>
      <td class="row-actions">
        <button type="button" class="btn small primary" data-act="approve">Approve</button>
        <button type="button" class="btn small danger" data-act="reject">Reject</button>
      </td></tr>`;
    }
    return `<tr data-id="${esc(u.id)}" class="${u.disabled ? 'is-disabled' : ''}">
      <td data-label="Person"><span class="person"><span class="avatar" aria-hidden="true">${esc(initial(u.username))}</span><span><strong>${esc(u.username)}</strong>${self ? ' <span class="you">You</span>' : ''}<small>Joined ${esc(new Date(u.created * 1000).toLocaleDateString())}</small></span></span></td>
      <td data-label="Role"><span class="seg role-seg" role="group" aria-label="Role of ${esc(u.username)}" ${self ? 'title="You cannot change your own role"' : ''}>
        ${['user', 'admin'].map((r) => `<button type="button" class="seg-btn" data-role="${r}" aria-pressed="${u.role === r}" ${self ? 'disabled' : ''}>${r === 'admin' ? 'Admin' : 'Member'}</button>`).join('')}</span></td>
      <td data-label="Status"><span class="pill" data-state="${u.disabled ? 'error' : u.sessions ? 'done' : 'empty'}">${u.disabled ? 'Disabled' : u.sessions ? 'Signed in' : 'Active'}</span></td>
      <td data-label="Last sign-in">${esc(ago(u.last_login))}</td>
      <td data-label="Jobs" class="num">${u.jobs}</td>
      <td class="row-actions">
        <button type="button" class="btn small" data-act="password">Set password</button>
        <button type="button" class="btn small" data-act="toggle" ${self ? 'disabled title="You cannot disable yourself"' : ''}>${u.disabled ? 'Enable' : 'Disable'}</button>
        <button type="button" class="btn small icon-sm danger" data-act="delete" aria-label="Delete ${esc(u.username)}" title="Delete" ${self ? 'disabled' : ''}><svg width="14" height="14" viewBox="0 0 24 24" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M4 7h16M10 11v6M14 11v6M6 7l1 12a2 2 0 0 0 2 2h6a2 2 0 0 0 2-2l1-12M9 7V4h6v3"/></svg></button>
      </td></tr>`;
  }).join('');
}

async function onUsersClick(e) {
  const roleBtn = e.target.closest('[data-role]');
  if (roleBtn && roleBtn.getAttribute('aria-pressed') !== 'true') {
    const id = roleBtn.closest('tr').dataset.id;
    try { await call(`/api/users/${id}`, { method: 'PATCH', json: { role: roleBtn.dataset.role } }); }
    catch (err) { showError($('#users-error'), err.message); }
    await loadUsers(); return;
  }
  const btn = e.target.closest('[data-act]'); if (!btn) return;
  const id = btn.closest('tr').dataset.id; const u = state.users.find((x) => x.id === id); if (!u) return;
  const errEl = $('#users-error');
  try {
    if (btn.dataset.act === 'approve') await call(`/api/users/${id}`, { method: 'PATCH', json: { pending: false } });
    if (btn.dataset.act === 'reject') {
      if (!(await confirmDialog(`Reject ${u.username}?`, 'Their sign-up request is deleted. They can sign up again later.', 'Reject'))) return;
      await call(`/api/users/${id}`, { method: 'DELETE' });
    }
    if (btn.dataset.act === 'password') { if (await changePassword(u)) await loadUsers(); return; }
    if (btn.dataset.act === 'toggle') {
      if (!u.disabled && !(await confirmDialog(`Disable ${u.username}?`, 'They are signed out at once and cannot sign in until you enable them again. Nothing is deleted.', 'Disable'))) return;
      await call(`/api/users/${id}`, { method: 'PATCH', json: { disabled: !u.disabled } });
    }
    if (btn.dataset.act === 'delete') {
      if (!(await confirmDialog(`Delete ${u.username}?`, 'Their account and any files they are still generating are removed. This cannot be undone.', 'Delete user'))) return;
      await call(`/api/users/${id}`, { method: 'DELETE' });
    }
    await loadUsers();
  } catch (err) { showError(errEl, err.message); await loadUsers(); }
}

async function addUser() {
  const dlg = $('#user-dialog'); $('form', dlg).reset();
  setTimeout(() => $('#nu-name').focus(), 0);
  const ok = await formDialog(dlg, async (fd) => {
    await call('/api/users', { method: 'POST', json: { username: String(fd.get('username') || ''), password: String(fd.get('password') || ''), role: fd.get('admin') ? 'admin' : 'user' } });
  });
  if (ok) await loadUsers();
}

/** Admins see how many sign-ups are waiting on the Users link. */
async function refreshPending() {
  if (!isAdmin()) return setPendingBadge(0);
  try { const d = await call('/api/users'); setPendingBadge(d.stats.pending || 0); } catch { /* not critical */ }
}

/* ---------- start ---------- */
async function signOut() {
  toggleMenu(false);
  try { await fetch('/api/logout', { method: 'POST', credentials: 'same-origin' }); } catch { /* offline: still sign out locally */ }
  state.user = null;
  state.onSignedOut?.();
  if (location.hash) history.replaceState(null, '', location.pathname);
  showLogin('');
}

/**
 * Ask the server whether accounts are on. Resolves once the person may use the converter
 * (immediately when accounts are off). `onSignedOut` clears the cards so the next person starts fresh.
 */
export async function initAccounts({ onSignedIn, onSignedOut } = {}) {
  state.onSignedIn = onSignedIn; state.onSignedOut = onSignedOut;
  let setupNeeded = false;
  try {
    const me = await (await fetch('/api/me', { credentials: 'same-origin' })).json();
    setupNeeded = !!me.setup_needed;
    state.accounts = !!me.accounts; state.user = me.user || null; state.signup = !!me.signup;
    if (me.setup_needed) $('#login-note').textContent = 'No accounts exist yet. The person who runs this server sets JANIMATE_ADMIN_PASSWORD (or runs “janimate user add NAME --admin”) to create the first admin.';
  } catch { state.accounts = false; }
  if (!state.accounts) return { accounts: false };

  $('#login-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    const btn = $('button[type="submit"]', e.target); btn.disabled = true;
    try {
      const out = await call('/api/login', { method: 'POST', json: { username: $('#login-user').value, password: $('#login-pass').value } });
      state.user = out.user; $('#login-pass').value = '';
      showError($('#login-error'), '');
      renderAccount(); route(); state.onSignedIn?.(state.user); refreshPending();
    } catch (err) {
      showError($('#login-error'), err.message);
      $('#login-pass').select();
    } finally { btn.disabled = false; }
  });
  if (setupNeeded) state.signup = false; // no admin yet, so nobody could approve a sign-up
  $('#signup-link').hidden = !state.signup;
  $('#signup-form').addEventListener('submit', signUp);
  for (const b of document.querySelectorAll('#login-view [data-auth]')) b.addEventListener('click', () => authPanel(b.dataset.auth));
  $('#account-btn').addEventListener('click', () => toggleMenu());
  document.addEventListener('click', (e) => { if (!e.target.closest('#account')) toggleMenu(false); });
  document.addEventListener('keydown', (e) => { if (e.key === 'Escape' && !$('#account-menu').hidden) { toggleMenu(false); $('#account-btn').focus(); } });
  $('#account-menu').addEventListener('click', (e) => { if (e.target.closest('a, #menu-projects')) toggleMenu(false); });
  $('#change-password').addEventListener('click', () => { toggleMenu(false); changePassword(); });
  $('#sign-out').addEventListener('click', signOut);
  $('#add-user').addEventListener('click', addUser);
  $('#nu-gen').addEventListener('click', () => { $('#nu-pass').value = randomPassword(); });
  $('#user-rows').addEventListener('click', onUsersClick);
  initBrandingPage();
  window.addEventListener('hashchange', route);

  renderAccount(); route();
  if (state.user) { state.onSignedIn?.(state.user); refreshPending(); }
  return { accounts: true, user: state.user };
}

/** Called by app.js when an API call answers 401 while accounts are on. */
export function sessionEnded() { if (state.accounts) showLogin('Your session ended. Please sign in again.'); }
export const accountsOn = () => state.accounts;
