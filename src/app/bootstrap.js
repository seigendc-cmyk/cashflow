/**
 * Application start-up.
 */

import { store } from '../core/store.js';
import { loadSqlEngine } from '../storage/sql-engine.js';
import { renderApp } from '../dashboard/grid.js';
import { populatePrintProfileSelect } from '../printing/print-profiles.js';
import { applyCompanyBranding } from '../settings/branding.js';
import { loadAppSettings } from '../settings/settings-store.js';
import { refreshUserChip, showLockScreen, startIdleLockWatcher } from '../staff/auth.js';
import { installPermissionGuards, isSignInEnabled, startPermissionObserver } from '../staff/permissions.js';
import { buildInitialCleanState, initSQLiteSchema, queryScalar, syncStateFromSQLite, writeStateToSQLite } from '../storage/database.js';
import { fmtStamp, restoreDiskLink } from '../storage/disk-file.js';
import { loadBinaryFromStorage, updateSQLiteStatusBadge } from '../storage/persistence.js';
import { showNotice } from '../transactions/lifecycle.js';
import { initRouter } from '../ui/router.js';
import { initPWA } from './pwa.js';
import { restoreBackupFolder } from '../storage/backup-folder.js';

async function bootstrapSQLiteApp() {
  try {
    store.SQL = await loadSqlEngine();

    const savedBytes = await loadBinaryFromStorage();
    if (savedBytes && savedBytes.length > 0) {
      store.db = new store.SQL.Database(savedBytes);
      initSQLiteSchema();
      const hasProjects = (queryScalar('SELECT COUNT(*) FROM projects') || 0) > 0;
      if (!hasProjects) {
        store.state = buildInitialCleanState();
        await writeStateToSQLite();
      } else {
        syncStateFromSQLite();
        updateSQLiteStatusBadge();
      }
    } else {
      store.db = new store.SQL.Database();
      initSQLiteSchema();
      store.state = buildInitialCleanState();
      await writeStateToSQLite();
    }

    renderApp();
  } catch (err) {
    console.error('SQLite initialization error:', err);
    const txt = document.getElementById('sqliteStatusText');
    if (txt) txt.textContent = 'SQLite Fallback Mode';
    store.state = buildInitialCleanState();
    renderApp();
  }
  initAdminLayer();

  try {
    if (navigator.storage && navigator.storage.persist) await navigator.storage.persist();
  } catch (e) { /* ignore */ }
  if (store.storageLoadReport.usedOlderCopy) {
    showNotice(`The newest save was damaged, so LedgerFlow loaded the previous one (${fmtStamp(store.storageLoadReport.savedAt)}). Please check your latest change.`, 'error');
  } else if (store.storageLoadReport.allDamaged) {
    showNotice('Saved browser data could not be read. If you have a data file, use Backup & Restore > Open existing data file.', 'error');
  }
  initRouter();
  await restoreDiskLink();
  await restoreBackupFolder();
}

function initAdminLayer() {
  try {
    loadAppSettings();
  } catch (e) {
    console.warn('Settings load failed, using defaults:', e);
  }
  applyCompanyBranding();
  populatePrintProfileSelect();
  installPermissionGuards();
  startPermissionObserver();
  startIdleLockWatcher();
  refreshUserChip();
  renderApp();
  if (isSignInEnabled() && !store.currentUser) showLockScreen();
}

// Start once the page is parsed. If that has already happened (possible with
// the dev server's module loading), start straight away: waiting for an
// event that has already fired would leave a blank page.
function startApp() {
  // Phones get a message instead of the app (see index.html): no start-up,
  // no offline cache and no install offer there.
  if (window.__lfPhone) return;
  try { initPWA(); } catch (e) { console.warn('PWA setup skipped:', e); }
  bootstrapSQLiteApp()
    .then(() => { window.__lfBooted = true; })
    .catch(err => {
      console.error('LedgerFlow failed to start:', err);
      if (typeof window.__lfBootFailed === 'function') window.__lfBootFailed(err);
    });
}
if (document.readyState === 'loading') window.addEventListener('DOMContentLoaded', startApp, { once: true });
else startApp();

export {
  bootstrapSQLiteApp,
  initAdminLayer
};
