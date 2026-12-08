/**
 * 9-state transaction lifecycle, cash rules, audit log helpers and notices.
 */

import { store } from '../core/store.js';
import { formatISODate } from '../core/dates.js';
import { currentActorName } from '../staff/permissions.js';
import { queryAllObjects } from '../storage/database.js';
import { escapeHTML } from '../core/format.js';

// =========================================================================
// 9-STATE TRANSACTION LIFECYCLE & CASH RULES
// =========================================================================
// projected: counts in the projection grid / closing balances
// actual:    settled portion counts in Actual Cash
// commitment: outstanding portion counts as an approved commitment
const TX_STATUS_META = {
  DRAFT:             { label: 'Draft',             badge: 'bg-slate-200 text-slate-800',            projected: false, actual: false, commitment: false, hint: 'In preparation. Excluded from Projected and Actual cash.' },
  FORECAST:          { label: 'Forecast',          badge: 'bg-sky-100 text-sky-800',                projected: true,  actual: false, commitment: false, hint: 'Counts in Projected Cashflow only. Never treated as actual cash.' },
  PENDING_APPROVAL:  { label: 'Pending Approval',  badge: 'bg-amber-100 text-amber-800',            projected: false, actual: false, commitment: false, hint: 'Awaiting authorisation. Excluded until approved.' },
  APPROVED:          { label: 'Approved',          badge: 'bg-indigo-100 text-indigo-800',          projected: true,  actual: false, commitment: true,  hint: 'Authorised commitment. Projected, not yet actual cash.' },
  DUE:               { label: 'Due',               badge: 'bg-purple-100 text-purple-800',          projected: true,  actual: false, commitment: true,  hint: 'Date has arrived. Unpaid commitment until settled.' },
  PARTIALLY_SETTLED: { label: 'Partially Settled', badge: 'bg-teal-100 text-teal-800',              projected: true,  actual: true,  commitment: true,  hint: 'Settled part is Actual Cash; the balance stays projected.' },
  SETTLED:           { label: 'Settled',           badge: 'bg-emerald-100 text-emerald-800',        projected: true,  actual: true,  commitment: false, hint: 'Completed. Settled amount is Actual Cash.' },
  CANCELLED:         { label: 'Cancelled',         badge: 'bg-rose-100 text-rose-800 line-through', projected: false, actual: false, commitment: false, hint: 'Cancelled before completion. Excluded everywhere.' },
  REVERSED:          { label: 'Reversed',          badge: 'bg-zinc-200 text-zinc-700',             projected: false, actual: false, commitment: false, hint: 'Completed then reversed. Net cash impact is zero.' }
};
const TX_STATUS_ORDER = ['DRAFT', 'FORECAST', 'PENDING_APPROVAL', 'APPROVED', 'DUE', 'PARTIALLY_SETTLED', 'SETTLED', 'CANCELLED', 'REVERSED'];
// Statuses whose figures the grid's inline editing may overwrite
const INLINE_EDITABLE_STATUSES = ['FORECAST'];

store.memoryAuditLog = [];

function round2(n) {
  return Math.round((Number(n) || 0) * 100) / 100;
}

function todayISO() {
  return formatISODate(new Date());
}

function makeTxRef() {
  return 'TX-' + Date.now().toString(36).toUpperCase().slice(-5) + Math.random().toString(36).slice(2, 4).toUpperCase();
}

function deriveLegacyStatus(e) {
  const id = String(e.id || '');
  if (id.startsWith('arap_proj_')) return (e.date || '') <= todayISO() ? 'DUE' : 'APPROVED';
  if (id.startsWith('tx_arap_')) return 'SETTLED';
  return 'FORECAST';
}

// Idempotent: fills lifecycle fields on any entry (old saves, new entries)
function normalizeEntry(e) {
  let status = String(e.status || '').toUpperCase();
  if (!TX_STATUS_META[status]) status = deriveLegacyStatus(e);
  const amount = round2(Math.max(0, Number(e.amount) || 0));
  let settled = round2(Math.max(0, Number(e.settledAmount) || 0));
  if (status === 'SETTLED' && settled <= 0) settled = amount;
  if (settled > amount) settled = amount;
  return {
    ...e,
    amount,
    status,
    settledAmount: settled,
    actualDate: e.actualDate || (status === 'SETTLED' ? (e.date || '') : ''),
    txRef: e.txRef || makeTxRef(),
    createdAt: e.createdAt || e.updatedAt || new Date().toISOString()
  };
}

function getOutstanding(e) {
  return round2(Math.max(0, (Number(e.amount) || 0) - (Number(e.settledAmount) || 0)));
}

// Amount an entry contributes to the projection grid
function projectedAmount(e) {
  const meta = TX_STATUS_META[e.status] || TX_STATUS_META.FORECAST;
  if (!meta.projected) return 0;
  if (e.status === 'SETTLED') return Number(e.settledAmount) || 0;
  return Number(e.amount) || 0;
}

// Amount of an entry that is real, settled cash
function actualAmount(e) {
  const meta = TX_STATUS_META[e.status];
  return meta && meta.actual ? (Number(e.settledAmount) || 0) : 0;
}

function statusBadgeHTML(status, extraCls = '') {
  const meta = TX_STATUS_META[status] || TX_STATUS_META.FORECAST;
  return `<span class="inline-block px-1.5 py-0.5 rounded text-[10px] font-semibold whitespace-nowrap ${meta.badge} ${extraCls}" title="${escapeHTML(meta.hint)}">${escapeHTML(meta.label)}</span>`;
}

function calculateCashPosition(entriesList = store.state.entries, openingBal = store.state.initialOpeningBalance) {
  const accountMap = new Map(store.state.accounts.map(a => [a.id, a]));
  let actualIn = 0, actualOut = 0, commitmentsOut = 0, commitmentsIn = 0;
  for (const e of entriesList) {
    const acc = accountMap.get(e.accountId);
    if (!acc || acc.level !== 2) continue;
    const isIn = acc.type === 'IN';
    const act = actualAmount(e);
    if (isIn) actualIn += act; else actualOut += act;
    const meta = TX_STATUS_META[e.status];
    if (meta && meta.commitment) {
      if (isIn) commitmentsIn += getOutstanding(e); else commitmentsOut += getOutstanding(e);
    }
  }
  const actualCash = round2((Number(openingBal) || 0) + actualIn - actualOut);
  return {
    actualIn: round2(actualIn),
    actualOut: round2(actualOut),
    actualCash,
    commitmentsOut: round2(commitmentsOut),
    commitmentsIn: round2(commitmentsIn),
    availableCash: round2(actualCash - commitmentsOut)
  };
}

function logAudit(entry, action, fromStatus, toStatus, amount, details = '') {
  const row = {
    id: `aud_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`,
    projectId: store.state.activeProjectId,
    txId: entry?.id || '',
    txRef: entry?.txRef || '',
    action,
    fromStatus: fromStatus || '',
    toStatus: toStatus || '',
    amount: round2(amount),
    details: details || '',
    actor: currentActorName(action, toStatus),
    createdAt: new Date().toISOString()
  };
  if (store.db) {
    try {
      store.db.run(
        `INSERT INTO transaction_audit_log (id, project_id, tx_id, tx_ref, action, from_status, to_status, amount, details, actor, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?);`,
        [row.id, row.projectId, row.txId, row.txRef, row.action, row.fromStatus, row.toStatus, row.amount, row.details, row.actor, row.createdAt]
      );
      return;
    } catch (e) {
      console.warn('Audit log write failed:', e);
    }
  }
  store.memoryAuditLog.push(row);
}

function getAuditLog() {
  if (store.db) {
    try {
      return queryAllObjects('SELECT * FROM transaction_audit_log WHERE project_id = ? ORDER BY created_at DESC;', [store.state.activeProjectId]).map(r => ({
        id: r.id, txId: r.tx_id, txRef: r.tx_ref, action: r.action, fromStatus: r.from_status, toStatus: r.to_status,
        amount: Number(r.amount) || 0, details: r.details || '', actor: r.actor || '', createdAt: r.created_at
      }));
    } catch (e) { /* fall through */ }
  }
  return store.memoryAuditLog.filter(r => r.projectId === store.state.activeProjectId).slice().reverse();
}

// APPROVED items whose date has arrived become DUE automatically
function applyAutomaticDueTransitions() {
  const today = todayISO();
  let changed = false;
  store.state.entries = store.state.entries.map(raw => {
    const e = normalizeEntry(raw);
    if (e.status === 'APPROVED' && (e.date || '') <= today && getOutstanding(e) > 0.005) {
      changed = true;
      if (!String(e.id).startsWith('arap_proj_')) logAudit(e, 'AUTO_DUE', 'APPROVED', 'DUE', getOutstanding(e), 'Date reached');
      return { ...e, status: 'DUE', updatedAt: new Date().toISOString() };
    }
    return e;
  });
  return changed;
}

store.noticeTimer = null;
function showNotice(message, tone = 'info') {
  const el = document.getElementById('appNotice');
  if (!el) return;
  const dots = { info: 'bg-zinc-400', error: 'bg-red-600', success: 'bg-emerald-600' };
  el.className = 'toast';
  el.setAttribute('role', tone === 'error' ? 'alert' : 'status');
  el.innerHTML = `<span class="dot ${dots[tone] || dots.info} mt-1.5"></span><span class="flex-1"></span><button type="button" class="btn btn-ghost btn-xs -my-1 -mr-2" aria-label="Dismiss" onclick="this.parentElement.classList.add('hidden')">&times;</button>`;
  el.children[1].textContent = message;
  clearTimeout(store.noticeTimer);
  store.noticeTimer = setTimeout(() => el.classList.add('hidden'), 4500);
}

export {
  INLINE_EDITABLE_STATUSES,
  TX_STATUS_META,
  TX_STATUS_ORDER,
  actualAmount,
  applyAutomaticDueTransitions,
  calculateCashPosition,
  deriveLegacyStatus,
  getAuditLog,
  getOutstanding,
  logAudit,
  makeTxRef,
  normalizeEntry,
  projectedAmount,
  round2,
  showNotice,
  statusBadgeHTML,
  todayISO
};
