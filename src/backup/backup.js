/**
 * Backup, restore and CSV export.
 */

import { store } from '../core/store.js';
import { formatISODate, getDefaultAnchorDate } from '../core/dates.js';
import { renderApp } from '../dashboard/grid.js';
import { populatePrintProfileSelect } from '../printing/print-profiles.js';
import { calculateProjection, dismissOverdraftBanner } from '../projection/engine.js';
import { applyCompanyBranding } from '../settings/branding.js';
import { loadAppSettings } from '../settings/settings-store.js';
import { refreshUserChip, showLockScreen } from '../staff/auth.js';
import { isSignInEnabled } from '../staff/permissions.js';
import { buildStandardTwoLevelCOA, initSQLiteSchema, queryScalar, saveState, setSQLSetting, syncStateFromSQLite, writeStateToSQLite } from '../storage/database.js';
import { renderSafetyCopyLink } from '../storage/disk-file.js';
import { renderBackupFolderStatus } from '../storage/backup-folder.js';
import { persistSQLiteDatabase, updateSQLiteStatusBadge } from '../storage/persistence.js';
import { logAudit, showNotice } from '../transactions/lifecycle.js';
import { showPage } from '../ui/router.js';
import { confirmDialog } from '../ui/dialogs.js';
import { getActiveView, viewLabel } from '../projection/views.js';

// =========================================================================
// BACKUP & RESTORE MANAGER
// =========================================================================
function openBackupModal() {
  updateSQLiteStatusBadge();
  renderSafetyCopyLink();
  renderBackupFolderStatus();
  const msg = document.getElementById('backupFeedbackMsg');
  if (msg) msg.classList.add('hidden');
  showPage('data');
}

function closeBackupModal() {
  showPage('dashboard');
}

function exportSQLiteDB() {
  if (!store.db) return;
  const binaryArray = store.db.export();
  const blob = new Blob([binaryArray], { type: 'application/x-sqlite3' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  const dateTag = formatISODate(new Date());
  a.download = `ledgerflow_backup_${dateTag}.sqlite`;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  URL.revokeObjectURL(url);

  const msg = document.getElementById('backupFeedbackMsg');
  if (msg) {
    msg.className = 'text-xs font-medium text-emerald-700';
    msg.textContent = `Backup downloaded (${a.download}).`;
    msg.classList.remove('hidden');
  }
}

async function loadDatabaseFromBytes(bytes) {
    const previous = store.db;
    store.db = new store.SQL.Database(bytes);
    if (previous) { try { previous.close(); } catch (e) { /* ignore */ } }
    initSQLiteSchema();

    const coaCount = queryScalar('SELECT COUNT(*) FROM coa') || 0;
    const projCount = queryScalar('SELECT COUNT(*) FROM projects') || 0;
    if (projCount === 0) {
      store.db.run(
        `INSERT INTO projects (id, name, description, opening_balance, period_type, start_date, num_periods, liquidity_mode, currency, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?);`,
        ['proj_default', 'Restored Project', 'Restored backup dataset', 0, 'MONTH', getDefaultAnchorDate(), 12, 'OPEN_PLUS_REALISED', 'USD', new Date().toISOString()]
      );
      setSQLSetting('active_project_id', 'proj_default');
    }
    if (coaCount === 0) {
      const activePid = queryScalar(`SELECT value FROM settings WHERE key = 'active_project_id'`) || 'proj_default';
      store.state.activeProjectId = activePid;
      store.state.accounts = buildStandardTwoLevelCOA(activePid);
      await writeStateToSQLite();
    }

    syncStateFromSQLite();
    loadAppSettings();
    await persistSQLiteDatabase();
    dismissOverdraftBanner();
    applyCompanyBranding();
    populatePrintProfileSelect();
    refreshUserChip();
    renderApp();
    if (isSignInEnabled() && !store.currentUser) {
      showLockScreen();
      showNotice('Data loaded. Sign in with a staff member from the loaded data.', 'info');
    }
}

async function handleImportSQLiteFile(event) {
  const file = event.target.files && event.target.files[0];
  if (!file || !store.SQL) return;

  try {
    const buffer = await file.arrayBuffer();
    await loadDatabaseFromBytes(new Uint8Array(buffer));

    const msg = document.getElementById('backupFeedbackMsg');
    if (msg) {
      msg.className = 'text-xs font-medium text-emerald-700';
      msg.textContent = `Backup restored successfully from "${file.name}".`;
      msg.classList.remove('hidden');
    }
  } catch (err) {
    const msg = document.getElementById('backupFeedbackMsg');
    if (msg) {
      msg.className = 'text-xs font-medium text-rose-600';
      msg.textContent = `Restore failed: ${err.message}`;
      msg.classList.remove('hidden');
    }
    console.error('Backup restore error:', err);
  } finally {
    event.target.value = '';
  }
}

function exportCSV() {
  const view = getActiveView();
  const { periods, cellTotals, periodSummaries } = calculateProjection(undefined, undefined, undefined, view);
  const activeProj = store.state.projects.find(p => p.id === store.state.activeProjectId);
  const lines = [];
  lines.push(['View', `"${viewLabel(view)}"`].join(','));
  lines.push(['Level', 'Account Code', 'Line Item', 'Type', ...periods.map(p => p.label), 'Total'].join(','));
  lines.push(['', '', 'Opening Cash Balance', 'BALANCE', ...periodSummaries.map(ps => ps.openingBalance.toFixed(2)), store.state.initialOpeningBalance.toFixed(2)].join(','));

  ['IN', 'OUT', 'CAPEX'].forEach(type => {
    const groups = store.state.accounts.filter(a => a.type === type && a.level === 1);
    const subs = store.state.accounts.filter(a => a.type === type && a.level === 2);
    groups.forEach(grp => {
      const gVals = cellTotals[grp.id] || new Array(periods.length).fill(0);
      const gSum = gVals.reduce((a, b) => a + b, 0);
      lines.push(['L1', `"${grp.code}"`, `"${grp.name.replace(/"/g, '""')}"`, grp.type, ...gVals.map(v => v.toFixed(2)), gSum.toFixed(2)].join(','));

      subs.filter(s => s.parentId === grp.id).forEach(sub => {
        const vals = cellTotals[sub.id] || new Array(periods.length).fill(0);
        const sum = vals.reduce((a, b) => a + b, 0);
        lines.push(['L2', `"${sub.code}"`, `"  ${sub.name.replace(/"/g, '""')}"`, sub.type, ...vals.map(v => v.toFixed(2)), sum.toFixed(2)].join(','));
      });
    });
  });

  lines.push(['', '', 'Total Cash-Ins', 'SUBTOTAL', ...periodSummaries.map(ps => ps.totalIn.toFixed(2)), periodSummaries.reduce((s, p) => s + p.totalIn, 0).toFixed(2)].join(','));
  lines.push(['', '', 'Subtotal OpEx Cash-Outs', 'SUBTOTAL', ...periodSummaries.map(ps => ps.totalOpEx.toFixed(2)), periodSummaries.reduce((s, p) => s + p.totalOpEx, 0).toFixed(2)].join(','));
  lines.push(['', '', 'Subtotal CAPEX', 'SUBTOTAL', ...periodSummaries.map(ps => ps.totalCapex.toFixed(2)), periodSummaries.reduce((s, p) => s + p.totalCapex, 0).toFixed(2)].join(','));
  lines.push(['', '', 'Total Cash-Outs (OpEx + CAPEX)', 'SUBTOTAL', ...periodSummaries.map(ps => ps.totalOut.toFixed(2)), periodSummaries.reduce((s, p) => s + p.totalOut, 0).toFixed(2)].join(','));
  lines.push(['', '', 'Closing Cash Balance', 'BALANCE', ...periodSummaries.map(ps => ps.closingBalance.toFixed(2)), (periodSummaries[periodSummaries.length - 1]?.closingBalance ?? store.state.initialOpeningBalance).toFixed(2)].join(','));

  const safeProjName = (activeProj?.name || 'project').toLowerCase().replace(/[^a-z0-9]+/g, '_');
  const blob = new Blob([lines.join('\n')], { type: 'text/csv;charset=utf-8;' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = `ledgerflow_${safeProjName}_${store.state.granularity.toLowerCase()}_${String(store.state.currency).toLowerCase()}.csv`;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  URL.revokeObjectURL(url);
}

async function clearAllFigures() {
  const ok = await confirmDialog({ title: 'Clear all figures?', message: `This removes ${store.state.entries.length} transaction(s), ${store.state.arapItems.length} debtor/creditor item(s) and the opening balance from the current project. Accounts and settings are kept. Make a backup first if you may need them.`, confirmText: 'Clear figures', danger: true });
  if (!ok) return;
  dismissOverdraftBanner();
  logAudit(null, 'CLEAR_ALL', '', '', 0, `Cleared ${store.state.entries.length} transaction(s) and ${store.state.arapItems.length} debtor/creditor item(s)`);
  store.state.entries = [];
  store.state.arapItems = [];
  store.state.partyCredits = [];
  store.state.initialOpeningBalance = 0;
  await saveState();
  renderApp();
}

export {
  clearAllFigures,
  closeBackupModal,
  exportCSV,
  exportSQLiteDB,
  handleImportSQLiteFile,
  loadDatabaseFromBytes,
  openBackupModal
};
