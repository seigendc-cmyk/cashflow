/**
 * Exposes module functions on `window` so the inline event handlers in the
 * HTML templates (onclick="...") and the automated browser tests can reach
 * them, and exposes the shared store fields as live window properties.
 */
import { store } from '../core/store.js';
import * as m0 from '../core/store.js';
import * as m1 from '../transactions/lifecycle.js';
import * as m2 from '../core/format.js';
import * as mShell from '../ui/shell.js';
import * as mRouter from '../ui/router.js';
import * as mDialogs from '../ui/dialogs.js';
import * as m3 from '../core/dates.js';
import * as m4 from '../storage/persistence.js';
import * as m5 from '../storage/disk-file.js';
import * as m6 from '../storage/database.js';
import * as m7 from '../projection/engine.js';
import * as m8 from '../dashboard/toolbar.js';
import * as m9 from '../dashboard/grid.js';
import * as m10 from '../reports/reports.js';
import * as m11 from '../accounts/chart-of-accounts.js';
import * as m12 from '../transactions/entry-form.js';
import * as m13 from '../dashboard/popover.js';
import * as m14 from '../settings/settings-store.js';
import * as m15 from '../staff/permissions.js';
import * as m16 from '../staff/auth.js';
import * as m17 from '../settings/branding.js';
import * as m18 from '../settings/defaults.js';
import * as m19 from '../settings/settings-page.js';
import * as m20 from '../printing/print-profiles.js';
import * as m21 from '../staff/staff-admin.js';
import * as m22 from '../assets/fixed-assets.js';
import * as m23 from '../register/register.js';
import * as m24 from '../arap/debtors-creditors.js';
import * as m25 from '../projects/projects.js';
import * as m26 from '../backup/backup.js';
import * as m27 from './bootstrap.js';
import * as mViews from '../projection/views.js';
import * as mViewFilter from '../ui/view-filter.js';
import * as mCapex from '../assets/capex-planner.js';
import * as mHelpContent from '../help/book-content.js';
import * as mHelpContext from '../help/context.js';
import * as mHelpPanel from '../help/help-panel.js';
import * as mHelpBook from '../help/book-reader.js';
import * as mHelpPrint from '../help/help-print.js';
import * as mHelpSpot from '../help/spotlight.js';
import * as mStatements from '../reports/statements.js';
import * as mLedger from '../reports/accounts-ledger.js';
import * as mPwa from './pwa.js';
import * as mBackupFolder from '../storage/backup-folder.js';
import * as mAgeBands from '../core/age-bands.js';
import * as mCredit from '../arap/credit-engine.js';
import * as mParties from '../arap/parties.js';
import * as mLedgerCard from '../arap/ledger-card.js';

export function installGlobalBridge() {
  for (const mod of [mAgeBands, mCredit, mParties, mLedgerCard, mShell, mRouter, mDialogs, mViews, mViewFilter, mCapex, mHelpContent, mHelpContext, mHelpPanel, mHelpBook, mHelpPrint, mHelpSpot, mStatements, mLedger, mPwa, mBackupFolder, m0, m1, m2, m3, m4, m5, m6, m7, m8, m9, m10, m11, m12, m13, m14, m15, m16, m17, m18, m19, m20, m21, m22, m23, m24, m25, m26, m27]) {
    for (const [name, value] of Object.entries(mod)) window[name] = value;
  }
  for (const key of Object.keys(store)) {
    Object.defineProperty(window, key, { configurable: true, get: () => store[key], set: v => { store[key] = v; } });
  }
}
