/**
 * Staff and roles administration.
 */

import { store } from '../core/store.js';
import { renderApp } from '../dashboard/grid.js';
import { inputCls, labelCls, renderSettingsTab } from '../settings/settings-page.js';
import { ADMIN_ROLE_ID, ALL_PERMISSION_KEYS, PERMISSIONS, saveAppSettings } from '../settings/settings-store.js';
import { hashSecret, isValidPin, randomToken, refreshUserChip, rotateRecoveryCode } from './auth.js';
import { applyPermissionsToUI, getRole, isSignInEnabled, permissionLabel } from './permissions.js';
import { logAudit, showNotice } from '../transactions/lifecycle.js';
import { escapeHTML } from '../ui/header-menu.js';

// ---------------- Staff & roles ----------------
function roleOptionsHTML(selected) {
  return store.staffRoles.map(r => `<option value="${escapeHTML(r.id)}" ${r.id === selected ? 'selected' : ''}>${escapeHTML(r.name)}</option>`).join('');
}

function renderStaffTab() {
  if (store.staffUi.revealCode) {
    return `
      <div class="max-w-lg mx-auto space-y-4 text-center">
        <h4 class="text-sm font-bold text-slate-900">Staff sign-in is now on</h4>
        <p class="text-xs text-slate-600">This is the <b>recovery code</b>. It is the only way back in if every administrator forgets their PIN. Write it down and keep it somewhere safe — it won't be shown again.</p>
        <div class="text-2xl font-mono font-bold tracking-widest py-4 rounded-xl bg-amber-50 border border-amber-300">${escapeHTML(store.staffUi.revealCode)}</div>
        <button type="button" onclick="staffUi.revealCode=''; renderSettingsTab();" class="px-5 py-2 rounded-lg text-xs font-semibold text-white bg-emerald-600 hover:bg-emerald-500 cursor-pointer">I've written it down</button>
      </div>`;
  }
  if (!isSignInEnabled()) {
    return `
      <div class="max-w-xl space-y-4">
        <div class="p-4 rounded-xl bg-slate-50 border border-slate-200 text-xs text-slate-700 space-y-2">
          <p><b>Staff sign-in is off.</b> Anyone using this browser has full access.</p>
          <p>Create the first administrator to turn it on. From then on everyone picks their name and enters a PIN when the app opens, and each role only sees the menus and actions you allow.</p>
          <p class="text-slate-500">This protects against everyday mistakes and casual access on a shared computer. It is not bank-grade security: the data lives in this browser, and someone with technical skills and access to the computer could get round it.</p>
        </div>
        <form onsubmit="createFirstAdmin(event)" class="p-4 rounded-xl border border-slate-200 space-y-3">
          <div class="text-xs font-bold uppercase tracking-wider text-slate-600">Create administrator</div>
          <div><label for="admName" class="${labelCls}">Name</label><input id="admName" type="text" required class="${inputCls}" /></div>
          <div class="grid grid-cols-2 gap-3">
            <div><label for="admPin" class="${labelCls}">PIN (4–6 digits)</label><input id="admPin" type="password" inputmode="numeric" maxlength="6" required autocomplete="new-password" class="${inputCls} font-mono" /></div>
            <div><label for="admPin2" class="${labelCls}">Repeat PIN</label><input id="admPin2" type="password" inputmode="numeric" maxlength="6" required autocomplete="new-password" class="${inputCls} font-mono" /></div>
          </div>
          <div class="flex justify-end"><button type="submit" class="px-5 py-2 rounded-lg text-xs font-semibold text-white bg-emerald-600 hover:bg-emerald-500 cursor-pointer">Create Administrator &amp; Turn On Sign-In</button></div>
        </form>
      </div>`;
  }

  const userRows = store.staffUsers.map(u => {
    const isSelf = store.currentUser && store.currentUser.id === u.id;
    const resetting = store.staffUi.pinResetUserId === u.id;
    return `
      <tr class="hover:bg-slate-50 align-top">
        <td class="px-3 py-2 text-xs font-semibold text-slate-900">${escapeHTML(u.name)}${isSelf ? ' <span class="text-[10px] font-normal text-emerald-700">(you)</span>' : ''}</td>
        <td class="px-3 py-2"><select onchange="changeUserRole('${escapeHTML(u.id)}', this.value)" aria-label="Role for ${escapeHTML(u.name)}" class="px-2 py-1 rounded-md border border-slate-300 text-xs bg-white">${roleOptionsHTML(u.roleId)}</select></td>
        <td class="px-3 py-2"><label class="inline-flex items-center gap-1.5 text-xs"><input type="checkbox" ${u.active ? 'checked' : ''} onchange="setUserActive('${escapeHTML(u.id)}', this.checked)" /> Active</label></td>
        <td class="px-3 py-2 text-right whitespace-nowrap">
          ${resetting ? `
            <span class="inline-flex items-center gap-1">
              <input id="resetPin-${escapeHTML(u.id)}" type="password" inputmode="numeric" maxlength="6" placeholder="New PIN" autocomplete="new-password" class="w-24 px-2 py-1 rounded-md border border-slate-300 text-xs font-mono" />
              <button type="button" onclick="saveUserPin('${escapeHTML(u.id)}')" class="px-2 py-1 rounded-md text-[11px] font-semibold text-white bg-slate-900 cursor-pointer">Save</button>
              <button type="button" onclick="staffUi.pinResetUserId=null; renderSettingsTab();" class="px-2 py-1 rounded-md text-[11px] text-slate-500 cursor-pointer">Cancel</button>
            </span>` : `
            <button type="button" onclick="staffUi.pinResetUserId='${escapeHTML(u.id)}'; renderSettingsTab();" class="px-2 py-1 rounded-md text-[11px] font-semibold border border-slate-200 bg-white hover:bg-slate-100 cursor-pointer">Reset PIN</button>
            ${isSelf ? '' : `<button type="button" onclick="removeStaffUser('${escapeHTML(u.id)}')" class="px-2 py-1 rounded-md text-[11px] font-semibold text-slate-500 hover:text-rose-700 cursor-pointer">Remove</button>`}`}
        </td>
      </tr>`;
  }).join('');

  const groups = ['Menus', 'Actions'];
  const permRows = groups.map(g => `
    <tr class="bg-slate-100"><td colspan="${store.staffRoles.length + 1}" class="px-3 py-1.5 text-[10px] font-bold uppercase tracking-wider text-slate-600">${g}</td></tr>
    ${PERMISSIONS.filter(p => p.group === g).map(p => `
      <tr class="hover:bg-slate-50">
        <td class="px-3 py-1.5 text-xs text-slate-800">${escapeHTML(p.label)}</td>
        ${store.staffRoles.map(r => `<td class="px-3 py-1.5 text-center"><input type="checkbox" aria-label="${escapeHTML(r.name)}: ${escapeHTML(p.label)}"
          ${r.id === ADMIN_ROLE_ID || (r.permissions || []).includes(p.key) ? 'checked' : ''} ${r.id === ADMIN_ROLE_ID ? 'disabled' : ''}
          onchange="toggleRolePermission('${escapeHTML(r.id)}', '${p.key}', this.checked)" /></td>`).join('')}
      </tr>`).join('')}`).join('');

  return `
    <div class="space-y-6">
      <section class="space-y-3">
        <div class="flex flex-wrap items-center justify-between gap-2">
          <h4 class="text-xs font-bold uppercase tracking-wider text-slate-600">Staff</h4>
          <label class="inline-flex items-center gap-2 text-xs text-slate-700">Auto-lock when idle
            <select onchange="setAutoLock(this.value)" class="px-2 py-1 rounded-md border border-slate-300 text-xs bg-white">
              ${[0, 5, 10, 15, 30, 60].map(m => `<option value="${m}" ${Number(store.appSettings.staff.autoLockMinutes) === m ? 'selected' : ''}>${m ? m + ' minutes' : 'Off'}</option>`).join('')}
            </select>
          </label>
        </div>
        <div class="rounded-xl border border-slate-200 overflow-x-auto">
          <table class="w-full text-left border-collapse">
            <thead class="bg-slate-100 text-[11px] uppercase tracking-wider text-slate-600"><tr>
              <th class="px-3 py-2 font-semibold">Name</th><th class="px-3 py-2 font-semibold">Role</th><th class="px-3 py-2 font-semibold">Status</th><th></th>
            </tr></thead>
            <tbody class="divide-y divide-slate-100">${userRows}</tbody>
          </table>
        </div>
        <form onsubmit="addStaffUser(event)" class="grid grid-cols-2 sm:grid-cols-12 gap-3 items-end p-3 rounded-xl bg-slate-50 border border-slate-200">
          <div class="col-span-2 sm:col-span-4"><label for="newStaffName" class="${labelCls}">Name</label><input id="newStaffName" type="text" required class="${inputCls}" /></div>
          <div class="col-span-2 sm:col-span-3"><label for="newStaffRole" class="${labelCls}">Role</label><select id="newStaffRole" class="${inputCls}">${roleOptionsHTML('role_clerk')}</select></div>
          <div class="sm:col-span-2"><label for="newStaffPin" class="${labelCls}">PIN</label><input id="newStaffPin" type="password" inputmode="numeric" maxlength="6" required autocomplete="new-password" class="${inputCls} font-mono" /></div>
          <div class="sm:col-span-3"><button type="submit" class="w-full px-3 py-2 rounded-lg text-xs font-semibold text-white bg-emerald-600 hover:bg-emerald-500 cursor-pointer">+ Add Staff Member</button></div>
        </form>
      </section>

      <section class="space-y-3">
        <div class="flex flex-wrap items-end justify-between gap-2">
          <h4 class="text-xs font-bold uppercase tracking-wider text-slate-600">Roles &amp; permissions</h4>
          <form onsubmit="addStaffRole(event)" class="flex flex-wrap items-end gap-2">
            <div><label for="newRoleName" class="sr-only">New role name</label><input id="newRoleName" type="text" required placeholder="New role name" class="px-2.5 py-1.5 rounded-lg border border-slate-300 text-xs bg-white" /></div>
            <div><label for="newRoleCopy" class="sr-only">Copy permissions from</label><select id="newRoleCopy" class="px-2.5 py-1.5 rounded-lg border border-slate-300 text-xs bg-white"><option value="">Start empty</option>${store.staffRoles.map(r => `<option value="${escapeHTML(r.id)}">Copy ${escapeHTML(r.name)}</option>`).join('')}</select></div>
            <button type="submit" class="px-3 py-1.5 rounded-lg text-xs font-semibold text-white bg-slate-900 hover:bg-slate-800 cursor-pointer">+ Add Role</button>
          </form>
        </div>
        <div class="rounded-xl border border-slate-200 overflow-x-auto">
          <table class="w-full text-left border-collapse">
            <thead class="bg-slate-900 text-white text-[11px]"><tr>
              <th class="px-3 py-2 font-semibold">Permission</th>
              ${store.staffRoles.map(r => {
                const used = store.staffUsers.some(u => u.roleId === r.id);
                return `<th class="px-3 py-2 font-semibold text-center whitespace-nowrap">${escapeHTML(r.name)}
                  ${!r.system && !used ? `<button type="button" onclick="deleteStaffRole('${escapeHTML(r.id)}')" class="ml-1 text-rose-300 hover:text-rose-100 cursor-pointer" title="Delete role" aria-label="Delete role ${escapeHTML(r.name)}">✕</button>` : ''}</th>`;
              }).join('')}
            </tr></thead>
            <tbody class="divide-y divide-slate-100">${permRows}</tbody>
          </table>
        </div>
        <p class="text-[11px] text-slate-500">Administrator always has every permission. Changes apply immediately; menu items and buttons a role can't use are hidden.</p>
      </section>

      <section class="flex flex-wrap items-center justify-between gap-2 p-3 rounded-xl bg-amber-50 border border-amber-200">
        <p class="text-xs text-amber-900">Lost the recovery code? Issue a new one (the old one stops working).</p>
        <button type="button" onclick="issueNewRecoveryCode()" class="px-3 py-1.5 rounded-lg text-xs font-semibold text-amber-900 bg-white border border-amber-300 hover:bg-amber-100 cursor-pointer">New Recovery Code</button>
      </section>
    </div>`;
}

async function createFirstAdmin(event) {
  event.preventDefault();
  const name = document.getElementById('admName').value.trim();
  const pin = document.getElementById('admPin').value;
  if (!name) return;
  if (!isValidPin(pin)) { showNotice('The PIN must be 4 to 6 digits.', 'error'); return; }
  if (pin !== document.getElementById('admPin2').value) { showNotice('The two PINs do not match.', 'error'); return; }
  const salt = randomToken(12);
  const admin = { id: `usr_${Date.now()}`, name, roleId: ADMIN_ROLE_ID, salt, pinHash: await hashSecret(pin, salt), active: true, createdAt: new Date().toISOString() };
  store.staffUsers = [admin];
  store.currentUser = admin;
  store.staffUi.revealCode = await rotateRecoveryCode();
  logAudit(null, 'STAFF', '', '', 0, `Staff sign-in turned on; administrator ${name} created`);
  await saveAppSettings();
  refreshUserChip();
  renderSettingsTab();
}

async function addStaffUser(event) {
  event.preventDefault();
  const name = document.getElementById('newStaffName').value.trim();
  const roleId = document.getElementById('newStaffRole').value;
  const pin = document.getElementById('newStaffPin').value;
  if (!name) return;
  if (!isValidPin(pin)) { showNotice('The PIN must be 4 to 6 digits.', 'error'); return; }
  if (store.staffUsers.some(u => u.name.toLowerCase() === name.toLowerCase())) { showNotice('There is already a staff member with that name.', 'error'); return; }
  const salt = randomToken(12);
  store.staffUsers.push({ id: `usr_${Date.now()}_${Math.random().toString(36).slice(2, 5)}`, name, roleId, salt, pinHash: await hashSecret(pin, salt), active: true, createdAt: new Date().toISOString() });
  logAudit(null, 'STAFF', '', '', 0, `Staff member ${name} added as ${getRole(roleId)?.name}`);
  await saveAppSettings();
  renderSettingsTab();
  showNotice(`${name} added. They sign in with the PIN you set.`, 'success');
}

function wouldRemoveLastAdmin(userId, nextRoleId, nextActive) {
  const others = store.staffUsers.filter(u => u.id !== userId && u.active && u.roleId === ADMIN_ROLE_ID);
  return others.length === 0 && (nextRoleId !== ADMIN_ROLE_ID || !nextActive);
}

async function changeUserRole(userId, roleId) {
  const u = store.staffUsers.find(x => x.id === userId);
  if (!u || !getRole(roleId)) return;
  if (wouldRemoveLastAdmin(userId, roleId, u.active)) { showNotice('Keep at least one active Administrator.', 'error'); renderSettingsTab(); return; }
  u.roleId = roleId;
  logAudit(null, 'STAFF', '', '', 0, `${u.name} is now ${getRole(roleId).name}`);
  await saveAppSettings();
  if (store.currentUser && store.currentUser.id === userId) { store.currentUser = u; refreshUserChip(); }
  renderSettingsTab();
  applyPermissionsToUI();
  renderApp();
}

async function setUserActive(userId, active) {
  const u = store.staffUsers.find(x => x.id === userId);
  if (!u) return;
  if (store.currentUser && store.currentUser.id === userId && !active) { showNotice("You can't deactivate yourself.", 'error'); renderSettingsTab(); return; }
  if (wouldRemoveLastAdmin(userId, u.roleId, active)) { showNotice('Keep at least one active Administrator.', 'error'); renderSettingsTab(); return; }
  u.active = !!active;
  logAudit(null, 'STAFF', '', '', 0, `${u.name} ${active ? 'reactivated' : 'deactivated'}`);
  await saveAppSettings();
  renderSettingsTab();
}

async function saveUserPin(userId) {
  const u = store.staffUsers.find(x => x.id === userId);
  const pin = document.getElementById(`resetPin-${userId}`)?.value;
  if (!u) return;
  if (!isValidPin(pin)) { showNotice('The PIN must be 4 to 6 digits.', 'error'); return; }
  u.salt = randomToken(12);
  u.pinHash = await hashSecret(pin, u.salt);
  store.staffUi.pinResetUserId = null;
  logAudit(null, 'STAFF', '', '', 0, `PIN reset for ${u.name}`);
  await saveAppSettings();
  renderSettingsTab();
  showNotice(`New PIN saved for ${u.name}.`, 'success');
}

async function removeStaffUser(userId) {
  const u = store.staffUsers.find(x => x.id === userId);
  if (!u) return;
  if (store.currentUser && store.currentUser.id === userId) return;
  if (wouldRemoveLastAdmin(userId, null, false)) { showNotice('Keep at least one active Administrator.', 'error'); return; }
  if (!window.confirm(`Remove ${u.name}? Their past audit-log entries are kept.`)) return;
  store.staffUsers = store.staffUsers.filter(x => x.id !== userId);
  logAudit(null, 'STAFF', '', '', 0, `Staff member ${u.name} removed`);
  await saveAppSettings();
  renderSettingsTab();
}

async function toggleRolePermission(roleId, key, checked) {
  const r = getRole(roleId);
  if (!r || r.id === ADMIN_ROLE_ID) return;
  const set = new Set(r.permissions || []);
  if (checked) set.add(key); else set.delete(key);
  r.permissions = ALL_PERMISSION_KEYS.filter(k => set.has(k));
  logAudit(null, 'ROLE', '', '', 0, `${r.name}: ${checked ? 'allowed' : 'removed'} "${permissionLabel(key)}"`);
  await saveAppSettings();
  applyPermissionsToUI();
}

async function addStaffRole(event) {
  event.preventDefault();
  const name = document.getElementById('newRoleName').value.trim();
  if (!name) return;
  if (store.staffRoles.some(r => r.name.toLowerCase() === name.toLowerCase())) { showNotice('A role with that name already exists.', 'error'); return; }
  const copy = getRole(document.getElementById('newRoleCopy').value);
  store.staffRoles.push({ id: `role_${Date.now()}`, name, system: false, permissions: copy ? [...copy.permissions] : [] });
  logAudit(null, 'ROLE', '', '', 0, `Role ${name} created${copy ? ' from ' + copy.name : ''}`);
  await saveAppSettings();
  renderSettingsTab();
}

async function deleteStaffRole(roleId) {
  const r = getRole(roleId);
  if (!r || r.system || store.staffUsers.some(u => u.roleId === roleId)) return;
  store.staffRoles = store.staffRoles.filter(x => x.id !== roleId);
  logAudit(null, 'ROLE', '', '', 0, `Role ${r.name} deleted`);
  await saveAppSettings();
  renderSettingsTab();
}

async function setAutoLock(minutes) {
  store.appSettings.staff.autoLockMinutes = Number(minutes) || 0;
  await saveAppSettings();
  showNotice(store.appSettings.staff.autoLockMinutes ? `The app will lock after ${store.appSettings.staff.autoLockMinutes} idle minutes.` : 'Auto-lock turned off.', 'success');
}

async function issueNewRecoveryCode() {
  if (!window.confirm('Issue a new recovery code? The current one will stop working.')) return;
  store.staffUi.revealCode = await rotateRecoveryCode();
  logAudit(null, 'STAFF', '', '', 0, 'New recovery code issued');
  await saveAppSettings();
  renderSettingsTab();
}

export {
  addStaffRole,
  addStaffUser,
  changeUserRole,
  createFirstAdmin,
  deleteStaffRole,
  issueNewRecoveryCode,
  removeStaffUser,
  renderStaffTab,
  roleOptionsHTML,
  saveUserPin,
  setAutoLock,
  setUserActive,
  toggleRolePermission,
  wouldRemoveLastAdmin
};
