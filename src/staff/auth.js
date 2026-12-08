/**
 * PIN hashing, sign-in, lock screen and recovery codes.
 */

import { store } from '../core/store.js';
import { renderApp } from '../dashboard/grid.js';
import { hideTxPopoverImmediately } from '../dashboard/popover.js';
import { applyCompanyBranding } from '../settings/branding.js';
import { ADMIN_ROLE_ID, saveAppSettings } from '../settings/settings-store.js';
import { applyPermissionsToUI, getRole, isSignInEnabled } from './permissions.js';
import { persistSQLiteDatabase } from '../storage/persistence.js';
import { logAudit } from '../transactions/lifecycle.js';
import { escapeHTML } from '../core/format.js';
import { closeHeaderMenu } from '../ui/shell.js';
import { closeDialog, isDialogOpen } from '../ui/dialogs.js';
import { showPage } from '../ui/router.js';
import { updateShellContext } from '../ui/shell.js';

// ---------------- PIN hashing & sign-in ----------------
async function hashSecret(secret, salt) {
  const text = `${salt}:${secret}`;
  if (window.crypto && crypto.subtle) {
    const buf = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text));
    return Array.from(new Uint8Array(buf)).map(b => b.toString(16).padStart(2, '0')).join('');
  }
  let h1 = 0x811c9dc5, h2 = 0x01000193;
  for (let i = 0; i < text.length; i++) { h1 = Math.imul(h1 ^ text.charCodeAt(i), 16777619); h2 = Math.imul(h2 + text.charCodeAt(i), 2654435761); }
  return 'fb' + (h1 >>> 0).toString(16) + (h2 >>> 0).toString(16);
}

function randomToken(len) {
  const alphabet = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  const bytes = new Uint8Array(len);
  (window.crypto || {}).getRandomValues ? crypto.getRandomValues(bytes) : bytes.forEach((_, i) => { bytes[i] = Math.floor(Math.random() * 256); });
  return Array.from(bytes).map(b => alphabet[b % alphabet.length]).join('');
}

function isValidPin(pin) {
  return /^\d{4,6}$/.test(String(pin || ''));
}

function activeAdmins() {
  return store.staffUsers.filter(u => u.active && u.roleId === ADMIN_ROLE_ID);
}

function showLockScreen() {
  const screen = document.getElementById('lockScreen');
  const sel = document.getElementById('lockUserSelect');
  sel.innerHTML = store.staffUsers.filter(u => u.active).map(u =>
    `<option value="${escapeHTML(u.id)}">${escapeHTML(u.name)} — ${escapeHTML(getRole(u.roleId)?.name || 'No role')}</option>`).join('');
  document.getElementById('recoveryAdminSelect').innerHTML = activeAdmins().map(u => `<option value="${escapeHTML(u.id)}">${escapeHTML(u.name)}</option>`).join('');
  document.getElementById('lockPinInput').value = '';
  document.getElementById('lockError').classList.add('hidden');
  document.getElementById('recoveryCodeReveal').classList.add('hidden');
  toggleRecoveryForm(false);
  applyCompanyBranding();
  document.querySelectorAll('[data-dialog]').forEach(d => { if (isDialogOpen(d.id)) closeDialog(d.id); });
  showPage('dashboard');
  hideTxPopoverImmediately();
  closeHeaderMenu();
  screen.classList.remove('hidden');
  setTimeout(() => document.getElementById('lockPinInput')?.focus(), 50);
}

function toggleRecoveryForm(show) {
  document.getElementById('lockSignInForm').classList.toggle('hidden', !!show);
  document.getElementById('lockRecoveryForm').classList.toggle('hidden', !show);
  document.getElementById('recoveryError').classList.add('hidden');
}

async function attemptSignIn(event) {
  event.preventDefault();
  const errEl = document.getElementById('lockError');
  const showErr = msg => { errEl.textContent = msg; errEl.classList.remove('hidden'); };
  if (Date.now() < store.signInBlockedUntil) {
    showErr(`Too many wrong PINs. Try again in ${Math.ceil((store.signInBlockedUntil - Date.now()) / 1000)} seconds.`);
    return;
  }
  const user = store.staffUsers.find(u => u.id === document.getElementById('lockUserSelect').value && u.active);
  const pin = document.getElementById('lockPinInput').value;
  if (!user) { showErr('Choose your name.'); return; }
  const hash = await hashSecret(pin, user.salt);
  if (hash !== user.pinHash) {
    store.signInFailures += 1;
    document.getElementById('lockPinInput').value = '';
    if (store.signInFailures >= 5) {
      store.signInFailures = 0;
      store.signInBlockedUntil = Date.now() + 30000;
      showErr('Too many wrong PINs. Sign-in is paused for 30 seconds.');
    } else {
      showErr(`Wrong PIN. ${5 - store.signInFailures} attempt(s) left before a 30-second pause.`);
    }
    return;
  }
  store.signInFailures = 0;
  store.currentUser = user;
  store.lastActivityAt = Date.now();
  document.getElementById('lockScreen').classList.add('hidden');
  logAudit(null, 'SIGN_IN', '', '', 0, `${user.name} signed in (${getRole(user.roleId)?.name || 'no role'})`);
  await persistSQLiteDatabase();
  refreshUserChip();
  applyPermissionsToUI();
  renderApp();
}

async function useRecoveryCode(event) {
  event.preventDefault();
  const errEl = document.getElementById('recoveryError');
  const showErr = msg => { errEl.textContent = msg; errEl.classList.remove('hidden'); };
  const code = document.getElementById('recoveryCodeInput').value.trim().toUpperCase();
  const adminId = document.getElementById('recoveryAdminSelect').value;
  const newPin = document.getElementById('recoveryNewPin').value;
  if (!store.staffRecoveryHash) { showErr('No recovery code was set up. Restore a backup made before sign-in was enabled.'); return; }
  if (!isValidPin(newPin)) { showErr('The new PIN must be 4 to 6 digits.'); return; }
  const [salt, hash] = store.staffRecoveryHash.split(':');
  if ((await hashSecret(code.replace(/[^A-Z0-9]/g, ''), salt)) !== hash) { showErr('That recovery code is not correct.'); return; }
  const admin = store.staffUsers.find(u => u.id === adminId);
  if (!admin) { showErr('Choose an administrator.'); return; }
  admin.salt = randomToken(12);
  admin.pinHash = await hashSecret(newPin, admin.salt);
  const fresh = await rotateRecoveryCode();
  logAudit(null, 'PIN_RECOVERY', '', '', 0, `PIN for ${admin.name} reset with the recovery code; a new recovery code was issued`);
  await saveAppSettings();
  document.getElementById('lockRecoveryForm').classList.add('hidden');
  const reveal = document.getElementById('recoveryCodeReveal');
  reveal.classList.remove('hidden');
  reveal.innerHTML = `
    <p class="text-xs text-slate-700">PIN reset for <b>${escapeHTML(admin.name)}</b>. The old recovery code no longer works. Write down the new one:</p>
    <div class="text-center text-xl font-mono font-bold tracking-widest py-3 rounded-lg bg-amber-50 border border-amber-300">${escapeHTML(fresh)}</div>
    <button type="button" onclick="showLockScreen()" class="btn btn-primary w-full">Continue to sign in</button>`;
}

async function rotateRecoveryCode() {
  const raw = randomToken(12);
  const code = `${raw.slice(0, 4)}-${raw.slice(4, 8)}-${raw.slice(8, 12)}`;
  const salt = randomToken(10);
  store.staffRecoveryHash = `${salt}:${await hashSecret(raw, salt)}`;
  return code;
}

async function lockApp() {
  if (!isSignInEnabled()) return;
  if (store.currentUser) {
    logAudit(null, 'LOCK', '', '', 0, `${store.currentUser.name} locked the app`);
    await persistSQLiteDatabase();
  }
  store.currentUser = null;
  refreshUserChip();
  showLockScreen();
}

function refreshUserChip() {
  const chip = document.getElementById('userChip');
  if (!chip) return;
  if (store.currentUser && isSignInEnabled()) {
    chip.classList.remove('hidden');
    chip.classList.add('flex');
    document.getElementById('userChipName').textContent = store.currentUser.name;
    document.getElementById('userChipRole').textContent = getRole(store.currentUser.roleId)?.name || '';
    updateShellContext({ userName: store.currentUser.name });
  } else {
    chip.classList.add('hidden');
    chip.classList.remove('flex');
  }
}

function startIdleLockWatcher() {
  ['mousemove', 'keydown', 'mousedown', 'touchstart', 'wheel'].forEach(evt =>
    document.addEventListener(evt, () => { store.lastActivityAt = Date.now(); }, { passive: true }));
  setInterval(() => {
    const mins = Number(store.appSettings.staff.autoLockMinutes) || 0;
    if (mins > 0 && store.currentUser && isSignInEnabled() && Date.now() - store.lastActivityAt > mins * 60000) {
      lockApp();
    }
  }, 15000);
}

export {
  activeAdmins,
  attemptSignIn,
  hashSecret,
  isValidPin,
  lockApp,
  randomToken,
  refreshUserChip,
  rotateRecoveryCode,
  showLockScreen,
  startIdleLockWatcher,
  toggleRecoveryForm,
  useRecoveryCode
};
