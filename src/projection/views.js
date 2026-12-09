/**
 * Report views: which transactions the cashflow grid, KPIs and reports
 * include (status scope), and when they count (cash or accrual basis).
 *
 * One view is shared by the dashboard and every report, and is saved with
 * the app settings.
 *
 * Scope keys
 *   PAID             money that has actually moved (settled amounts)
 *   DUE              due, plus the unpaid part of partially settled items
 *   APPROVED         approved commitments
 *   FORECAST         forecasts
 *   PENDING_APPROVAL awaiting approval
 *   DRAFT            drafts
 *
 * Cash basis: paid amounts count on the date they were paid; unpaid
 * amounts on their expected date.
 * Accrual basis: income and costs count in full on the date they were
 * incurred (the entry date, or the invoice date for debtors and
 * creditors), whether or not they have been paid. Registered fixed assets
 * are expensed through depreciation instead of their purchase payment.
 *
 * The default view (actual + committed + forecast, cash basis) is the
 * planning view used before views existed. It is computed by the original
 * engine, so overdraft checks and grid editing are unchanged.
 */

import { store } from '../core/store.js';
import { generatePeriods } from '../core/dates.js';
import { normalizeEntry, round2, todayISO } from '../transactions/lifecycle.js';
import { depreciationBetween } from '../assets/fixed-assets.js';
import { saveAppSettings } from '../settings/settings-store.js';

const SCOPE_KEYS = ['PAID', 'DUE', 'APPROVED', 'FORECAST', 'PENDING_APPROVAL', 'DRAFT'];

const SCOPE_LABELS = {
  PAID: 'Paid / received',
  DUE: 'Due (incl. unpaid part of partly paid)',
  APPROVED: 'Approved',
  FORECAST: 'Forecast',
  PENDING_APPROVAL: 'Pending approval',
  DRAFT: 'Draft'
};

const VIEW_PRESETS = {
  ACTUAL: ['PAID'],
  COMMITTED: ['PAID', 'DUE', 'APPROVED'],
  ALL: ['PAID', 'DUE', 'APPROVED', 'FORECAST']
};

const VIEW_LABELS = {
  ACTUAL: 'Actual cash',
  COMMITTED: 'Actual + committed',
  ALL: 'Actual + committed + forecast',
  CUSTOM: 'Custom'
};

function normalizeView(v) {
  const mode = v && VIEW_LABELS[v.mode] ? v.mode : 'ALL';
  const basis = v && v.basis === 'ACCRUAL' ? 'ACCRUAL' : 'CASH';
  const custom = Array.isArray(v?.statuses) ? v.statuses.filter(k => SCOPE_KEYS.includes(k)) : VIEW_PRESETS.ALL;
  const statuses = mode === 'CUSTOM' ? custom : VIEW_PRESETS[mode];
  return { mode, basis, statuses: [...statuses], customStatuses: custom.length ? custom : [...VIEW_PRESETS.ALL] };
}

function getActiveView() {
  return normalizeView(store.appSettings?.view);
}

function isDefaultView(v = getActiveView()) {
  return v.basis === 'CASH' && v.mode === 'ALL';
}

function viewLabel(v = getActiveView()) {
  const scope = v.mode === 'CUSTOM'
    ? `Custom: ${v.statuses.length ? v.statuses.map(k => SCOPE_LABELS[k].replace(/ \(.*\)$/, '')).join(', ') : 'nothing selected'}`
    : VIEW_LABELS[v.mode];
  return `${scope} • ${v.basis === 'ACCRUAL' ? 'Accrual basis' : 'Cash basis'}`;
}

// Fixed-asset purchase payments are replaced by depreciation on accrual basis.
function assetPaymentIds() {
  // Hire-purchase deposits and capital instalments pay for the asset too;
  // HP interest and fees stay in as a finance cost.
  const ids = new Set();
  for (const a of store.state.fixedAssets || []) {
    if (a.linkedTxId) ids.add(a.linkedTxId);
    for (const id of a.financing?.capexTxIds || []) ids.add(id);
  }
  return ids;
}

function arapInvoiceDate(item) {
  return item.invoiceDate || (item.createdAt ? String(item.createdAt).slice(0, 10) : '') || item.dueDate || item.expectedDate || '';
}

/**
 * Lines the view counts: { accountId, date, amount, scope, kind, entry?, item?, asset? }.
 * kind: 'paid' | 'open' | 'accrued' | 'invoice' | 'depreciation'
 */
function viewLines(entriesList = store.state.entries, v = getActiveView(), periods = null) {
  const include = new Set(v.statuses);
  const out = [];
  const push = (line) => { if (line.amount > 0.004 && line.date) out.push({ ...line, amount: round2(line.amount) }); };

  if (v.basis === 'CASH') {
    for (const raw of entriesList || []) {
      const e = normalizeEntry(raw);
      const amount = Number(e.amount) || 0;
      const settled = Number(e.settledAmount) || 0;
      if (e.status === 'SETTLED' || e.status === 'PARTIALLY_SETTLED') {
        if (include.has('PAID')) push({ accountId: e.accountId, date: e.actualDate || e.date, amount: e.status === 'SETTLED' ? (settled || amount) : settled, scope: 'PAID', kind: 'paid', entry: e });
        if (e.status === 'PARTIALLY_SETTLED' && include.has('DUE')) push({ accountId: e.accountId, date: e.date, amount: amount - settled, scope: 'DUE', kind: 'open', entry: e });
      } else if (include.has(e.status)) {
        push({ accountId: e.accountId, date: e.date || e.periodKey, amount, scope: e.status, kind: 'open', entry: e });
      }
    }
    return out;
  }

  // Accrual basis
  const skipAsset = assetPaymentIds();
  for (const raw of entriesList || []) {
    const e = normalizeEntry(raw);
    if (e.arapId || skipAsset.has(e.id)) continue; // debtors/creditors and registered assets handled below
    const scope = e.status === 'SETTLED' || e.status === 'PARTIALLY_SETTLED' ? 'PAID' : e.status;
    if (!include.has(scope)) continue;
    push({ accountId: e.accountId, date: e.date || e.periodKey, amount: Number(e.amount) || 0, scope, kind: 'accrued', entry: e });
  }
  const today = todayISO();
  for (const item of store.state.arapItems || []) {
    const settled = Number(item.settledAmount) || 0;
    const scope = settled > 0.004 ? 'PAID' : ((item.dueDate || item.expectedDate) && (item.dueDate || item.expectedDate) <= today ? 'DUE' : 'APPROVED');
    if (!include.has(scope)) continue;
    push({ accountId: item.accountId, date: arapInvoiceDate(item), amount: Number(item.totalAmount) || 0, scope, kind: 'invoice', item });
  }
  const pers = periods || generatePeriods();
  for (const a of store.state.fixedAssets || []) {
    for (const p of pers) {
      push({ accountId: a.accountId, date: p.endStr, amount: depreciationBetween(a, p.startStr, p.endStr), scope: 'DEPRECIATION', kind: 'depreciation', asset: a });
    }
  }
  return out;
}

// patch: { mode?, basis?, statuses? }. statuses is the custom selection and
// is kept when switching to a preset, so it is there again next time.
async function setActiveView(patch) {
  const cur = normalizeView(store.appSettings.view);
  store.appSettings.view = {
    mode: patch.mode || cur.mode,
    basis: patch.basis || cur.basis,
    statuses: Array.isArray(patch.statuses) ? patch.statuses.filter(k => SCOPE_KEYS.includes(k)) : cur.customStatuses
  };
  await saveAppSettings();
}

export {
  SCOPE_KEYS,
  SCOPE_LABELS,
  VIEW_LABELS,
  VIEW_PRESETS,
  arapInvoiceDate,
  getActiveView,
  isDefaultView,
  normalizeView,
  setActiveView,
  viewLabel,
  viewLines
};
