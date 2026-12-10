/**
 * Permissions, function guards and UI permission application.
 */

import { store } from '../core/store.js';
import { ADMIN_ROLE_ID, PERMISSIONS } from '../settings/settings-store.js';
import { showNotice } from '../transactions/lifecycle.js';
import { tidyNavigation } from '../ui/shell.js';

// ---------------- Permissions ----------------
function isSignInEnabled() {
  return store.staffUsers.some(u => u.active);
}

function getRole(roleId) {
  return store.staffRoles.find(r => r.id === roleId) || null;
}

function can(perm) {
  if (!perm) return true;
  if (!isSignInEnabled()) return true;
  if (!store.currentUser) return false;
  const role = getRole(store.currentUser.roleId);
  if (!role) return false;
  return role.id === ADMIN_ROLE_ID || (role.permissions || []).includes(perm);
}

function permissionLabel(perm) {
  return PERMISSIONS.find(p => p.key === perm)?.label || perm;
}

function permForTransition(entry, to) {
  if (to === 'SETTLE') return 'act.settle';
  if (to === 'APPROVED') return 'act.approve';
  if (to === 'DRAFT' && entry && entry.status === 'PENDING_APPROVAL') return 'act.approve';
  if (to === 'CANCELLED' || to === 'REVERSED') return 'act.cancelReverse';
  return 'act.submit';
}

// Each guarded global function -> permission (string) or (args) => permission
const FUNCTION_GUARDS = {
  openTransactionModal: t => t === 'IN' ? 'menu.recordIn' : t === 'CAPEX' ? 'menu.recordCapex' : 'menu.recordOut',
  handleTransactionSubmit: 'act.submit',
  openTxRegisterModal: 'menu.register',
  openReportsModal: 'menu.reports',
  openARAPModal: 'menu.arap',
  handleARAPSubmit: 'act.submit',
  editARAPItem: 'act.submit',
  openARAPSettlePanel: 'act.settle',
  handleARAPSettleSubmit: 'act.settle',
  deleteARAPItem: 'act.delete',
  openPartyDialog: 'act.submit',
  handlePartySubmit: 'act.submit',
  openCreditDialog: 'act.submit',
  handleCreditSubmit: 'act.submit',
  openMergeDialog: 'act.submit',
  handleMergeSubmit: 'act.submit',
  deleteParty: 'act.delete',
  deleteCreditMovement: 'act.delete',
  openLedgerCard: 'menu.arap',
  printPartyStatement: 'act.export',
  refundFromLedgerCard: 'act.submit',
  openAssetModal: 'menu.assets',
  handleAssetSubmit: 'act.submit',
  editAsset: 'act.submit',
  openDisposePanel: 'act.assetDispose',
  confirmDisposeAsset: 'act.assetDispose',
  openCorrectDisposalPanel: 'act.assetDisposalEdit',
  confirmCorrectDisposal: 'act.assetDisposalEdit',
  deleteAsset: 'act.delete',
  openCapexPlanner: 'menu.assets',
  acceptCapexPlan: 'act.submit',
  saveCapexPlan: 'menu.assets',
  openSavedCapexPlan: 'menu.assets',
  deleteCapexPlan: 'menu.assets',
  openCOAModal: 'menu.coa',
  handleCOASubmit: 'menu.coa',
  editCOAAccount: 'menu.coa',
  deleteCOAAccount: 'act.delete',
  openProjectModal: 'menu.projects',
  handleCreateProject: 'menu.projects',
  changeProjectCurrency: 'menu.projects',
  deleteProjectDataset: 'act.delete',
  openBackupModal: 'menu.backup',
  linkDiskFile: 'menu.backup',
  unlinkDiskFile: 'menu.backup',
  chooseBackupFolder: 'menu.backup',
  reconnectBackupFolder: 'menu.backup',
  stopBackupFolder: 'menu.backup',
  setBackupKeep: 'menu.backup',
  openDiskFile: 'act.restore',
  exportSQLiteDB: 'act.export',
  handleImportSQLiteFile: 'act.restore',
  exportCSV: 'act.export',
  exportActiveReportCSV: 'act.export',
  printActiveReport: 'act.export',
  handleCellCommit: 'act.editGrid',
  handleOpeningBalanceCommit: 'act.editGrid',
  setLiquidityMode: 'act.editGrid',
  clearAllFigures: 'act.clearFigures',
  saveTxPopoverDetails: 'act.submit',
  startRegisterAction: (id, action) => permForTransition(store.state.entries.find(e => e.id === id), action),
  applyStatusChange: (id, to) => permForTransition(store.state.entries.find(e => e.id === id), to),
  settleEntry: 'act.settle',
  openSettingsModal: tab => tab === 'STAFF' ? 'menu.staff' : 'menu.settings',
  switchSettingsTab: tab => tab === 'STAFF' ? 'menu.staff' : 'menu.settings'
};

function resolveGuardPerm(fnName, args) {
  const g = FUNCTION_GUARDS[fnName];
  return typeof g === 'function' ? g(...args) : g;
}

store.guardsInstalled = false;
function installPermissionGuards() {
  if (store.guardsInstalled) return;
  store.guardsInstalled = true;
  for (const fnName of Object.keys(FUNCTION_GUARDS)) {
    const original = window[fnName];
    if (typeof original !== 'function') continue;
    window[fnName] = function (...args) {
      const perm = resolveGuardPerm(fnName, args);
      if (!can(perm)) {
        if (args[0] && typeof args[0].preventDefault === 'function') args[0].preventDefault();
        if (args[0] && args[0].target && args[0].target.type === 'file') args[0].target.value = '';
        showNotice(store.currentUser
          ? `${store.currentUser.name} doesn't have permission: ${permissionLabel(perm)}.`
          : 'Please sign in first.', 'error');
        return undefined;
      }
      return original.apply(this, args);
    };
  }
}

// Hides buttons and disables inputs whose handlers the user may not run.
function parseHandlerCalls(code) {
  const calls = [];
  const re = /\b([A-Za-z_]\w*)\(([^()]*)\)/g;
  let m;
  while ((m = re.exec(code))) {
    if (!FUNCTION_GUARDS[m[1]]) continue;
    const args = (m[2].match(/'([^']*)'/g) || []).map(x => x.slice(1, -1));
    calls.push([m[1], args]);
  }
  return calls;
}

function elementAllowed(code) {
  return parseHandlerCalls(code).every(([fn, args]) => can(resolveGuardPerm(fn, args)));
}

function applyPermissionsToUI(root = document) {
  root.querySelectorAll('[onclick]').forEach(el => {
    el.classList.toggle('perm-hidden', !elementAllowed(el.getAttribute('onclick')));
  });
  root.querySelectorAll('input[onchange], select[onchange], textarea[onchange]').forEach(el => {
    if (el.id === 'projectSwitcherSelect') return;
    const allowed = elementAllowed(el.getAttribute('onchange'));
    if (!allowed) {
      el.setAttribute('data-perm-locked', '1');
      if (el.tagName === 'INPUT') el.readOnly = true; else el.disabled = true;
      el.title = el.title || 'You do not have permission to change this';
    } else if (el.getAttribute('data-perm-locked')) {
      el.removeAttribute('data-perm-locked');
      if (el.tagName === 'INPUT') el.readOnly = false; else el.disabled = false;
    }
  });
  root.querySelectorAll('form[onsubmit]').forEach(form => {
    const allowed = elementAllowed(form.getAttribute('onsubmit'));
    form.querySelectorAll('button[type="submit"]').forEach(b => b.classList.toggle('perm-hidden', !allowed));
  });
  tidyNavigation();
}

store.permRaf = 0;
function schedulePermissionPass() {
  if (store.permRaf) return;
  store.permRaf = requestAnimationFrame(() => { store.permRaf = 0; applyPermissionsToUI(); });
}

function startPermissionObserver() {
  const obs = new MutationObserver(schedulePermissionPass);
  obs.observe(document.body, { childList: true, subtree: true });
  applyPermissionsToUI();
}

function currentActorName(action, toStatus) {
  if (store.currentUser) return store.currentUser.name;
  const isApproval = toStatus === 'APPROVED' || action === 'REJECT';
  return (isApproval ? (store.appSettings.people.approverName || store.appSettings.people.operatorName) : store.appSettings.people.operatorName) || '';
}

export {
  FUNCTION_GUARDS,
  applyPermissionsToUI,
  can,
  currentActorName,
  elementAllowed,
  getRole,
  installPermissionGuards,
  isSignInEnabled,
  parseHandlerCalls,
  permForTransition,
  permissionLabel,
  resolveGuardPerm,
  schedulePermissionPass,
  startPermissionObserver
};
