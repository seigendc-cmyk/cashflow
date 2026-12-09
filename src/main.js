/**
 * LedgerFlow entry point.
 */
import './styles/main.css';
import './ui/input-guard.js';
import { installGlobalBridge } from './app/global-bridge.js';
import './core/store.js';
import './transactions/lifecycle.js';
import './core/format.js';
import './ui/shell.js';
import './core/dates.js';
import './storage/persistence.js';
import './storage/disk-file.js';
import './storage/database.js';
import './projection/engine.js';
import './dashboard/toolbar.js';
import './dashboard/grid.js';
import './reports/reports.js';
import './accounts/chart-of-accounts.js';
import './transactions/entry-form.js';
import './dashboard/popover.js';
import './settings/settings-store.js';
import './staff/permissions.js';
import './staff/auth.js';
import './settings/branding.js';
import './settings/defaults.js';
import './settings/settings-page.js';
import './printing/print-profiles.js';
import './staff/staff-admin.js';
import './assets/fixed-assets.js';
import './register/register.js';
import './arap/debtors-creditors.js';
import './projects/projects.js';
import './backup/backup.js';
import './app/bootstrap.js';

installGlobalBridge();
