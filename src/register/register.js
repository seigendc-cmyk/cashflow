/**
 * Transaction register: status transitions, settlement and audit trail.
 */

import { store } from '../core/store.js';
import { generatePeriods } from '../core/dates.js';
import { renderApp } from '../dashboard/grid.js';
import { calculateProjection, dismissOverdraftBanner, showOverdraftBanner } from '../projection/engine.js';
import { can, permForTransition } from '../staff/permissions.js';
import { saveState } from '../storage/database.js';
import { TX_STATUS_META, TX_STATUS_ORDER, getAuditLog, getOutstanding, logAudit, projectedAmount, round2, showNotice, statusBadgeHTML, todayISO } from '../transactions/lifecycle.js';
import { escapeHTML, formatCurrency } from '../ui/header-menu.js';

// =========================================================================
// TRANSACTION REGISTER: STATUS TRANSITIONS, SETTLEMENT & AUDIT TRAIL
// =========================================================================
store.registerView = { tab: 'ITEMS', cell: null, action: null };

const TX_TRANSITIONS = {
  DRAFT:             [['FORECAST', 'Mark Forecast'], ['PENDING_APPROVAL', 'Submit'], ['CANCELLED', 'Cancel']],
  FORECAST:          [['PENDING_APPROVAL', 'Submit'], ['APPROVED', 'Approve'], ['SETTLE', 'Settle'], ['DRAFT', 'To Draft'], ['CANCELLED', 'Cancel']],
  PENDING_APPROVAL:  [['APPROVED', 'Approve'], ['DRAFT', 'Reject'], ['CANCELLED', 'Cancel']],
  APPROVED:          [['SETTLE', 'Settle'], ['CANCELLED', 'Cancel']],
  DUE:               [['SETTLE', 'Settle'], ['CANCELLED', 'Cancel']],
  PARTIALLY_SETTLED: [['SETTLE', 'Settle Balance'], ['REVERSED', 'Reverse']],
  SETTLED:           [['REVERSED', 'Reverse']],
  CANCELLED:         [],
  REVERSED:          []
};
// Actions that need a reason or amount before they are applied
const ACTIONS_NEEDING_INPUT = ['SETTLE', 'CANCELLED', 'REVERSED'];

function openTxRegisterModal(cell = null) {
  store.registerView = { tab: 'ITEMS', cell: cell && cell.accountId ? cell : null, action: null };
  const statusSel = document.getElementById('regStatusFilter');
  if (statusSel && !statusSel.options.length) {
    statusSel.innerHTML = `<option value="ALL">All statuses</option><option value="OPEN">Open (not settled/closed)</option>` +
      TX_STATUS_ORDER.map(st => `<option value="${st}">${escapeHTML(TX_STATUS_META[st].label)}</option>`).join('');
  }
  if (statusSel) statusSel.value = 'ALL';
  const typeSel = document.getElementById('regTypeFilter');
  if (typeSel) typeSel.value = 'ALL';
  const search = document.getElementById('regSearch');
  if (search) search.value = '';
  document.getElementById('txRegisterModal').classList.remove('hidden');
  renderTxRegister();
}

function closeTxRegisterModal() {
  const modal = document.getElementById('txRegisterModal');
  if (modal) modal.classList.add('hidden');
  store.registerView.action = null;
}

function switchRegisterTab(tab) {
  store.registerView.tab = tab === 'AUDIT' ? 'AUDIT' : 'ITEMS';
  store.registerView.action = null;
  renderTxRegister();
}

function clearRegisterCellFilter() {
  store.registerView.cell = null;
  renderTxRegister();
}

function getRegisterFilteredEntries() {
  const accountMap = new Map(store.state.accounts.map(a => [a.id, a]));
  const statusFilter = document.getElementById('regStatusFilter')?.value || 'ALL';
  const typeFilter = document.getElementById('regTypeFilter')?.value || 'ALL';
  const q = (document.getElementById('regSearch')?.value || '').trim().toLowerCase();
  let cellPeriod = null;
  if (store.registerView.cell) cellPeriod = generatePeriods()[store.registerView.cell.periodIndex] || null;

  return store.state.entries.filter(e => {
    const acc = accountMap.get(e.accountId);
    if (statusFilter === 'OPEN' && ['SETTLED', 'CANCELLED', 'REVERSED'].includes(e.status)) return false;
    if (statusFilter !== 'ALL' && statusFilter !== 'OPEN' && e.status !== statusFilter) return false;
    if (typeFilter !== 'ALL' && acc?.type !== typeFilter) return false;
    if (store.registerView.cell) {
      const d = e.date || e.periodKey;
      if (e.accountId !== store.registerView.cell.accountId || !cellPeriod || d < cellPeriod.startStr || d > cellPeriod.endStr) return false;
    }
    if (q) {
      const hay = `${e.txRef} ${acc?.code || ''} ${acc?.name || ''} ${e.note || ''}`.toLowerCase();
      if (!hay.includes(q)) return false;
    }
    return true;
  }).sort((a, b) => (a.date || '').localeCompare(b.date || '') || String(a.txRef).localeCompare(String(b.txRef)));
}

function renderTxRegister() {
  const modal = document.getElementById('txRegisterModal');
  if (!modal || modal.classList.contains('hidden')) return;

  ['ITEMS', 'AUDIT'].forEach(t => {
    const btn = document.getElementById(`regTab-${t}`);
    if (btn) btn.className = t === store.registerView.tab
      ? 'px-3 py-1.5 rounded-md text-xs font-semibold bg-white text-slate-900 cursor-pointer'
      : 'px-3 py-1.5 rounded-md text-xs font-medium text-slate-300 hover:text-white cursor-pointer';
  });

  const filterBar = document.getElementById('regFilterBar');
  const summaryEl = document.getElementById('regStatusSummary');
  const content = document.getElementById('regContent');
  if (store.registerView.tab === 'AUDIT') {
    filterBar.classList.add('hidden');
    summaryEl.classList.add('hidden');
    renderRegisterActionPanel();
    content.innerHTML = renderAuditLogTable();
    return;
  }
  filterBar.classList.remove('hidden');
  summaryEl.classList.remove('hidden');

  const chip = document.getElementById('regCellChip');
  if (store.registerView.cell) {
    const acc = store.state.accounts.find(a => a.id === store.registerView.cell.accountId);
    const period = generatePeriods()[store.registerView.cell.periodIndex];
    chip.className = 'inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg bg-indigo-100 text-indigo-900 text-[11px] font-semibold';
    chip.innerHTML = `Cell: ${escapeHTML(acc ? acc.code + ' ' + acc.name : 'Account')} • ${escapeHTML(period?.label || '')}
      <button type="button" onclick="clearRegisterCellFilter()" class="ml-1 underline cursor-pointer">Show all</button>`;
  } else {
    chip.className = 'hidden';
    chip.innerHTML = '';
  }

  const counts = {};
  const sums = {};
  store.state.entries.forEach(e => {
    counts[e.status] = (counts[e.status] || 0) + 1;
    sums[e.status] = (sums[e.status] || 0) + (Number(e.amount) || 0);
  });
  summaryEl.innerHTML = TX_STATUS_ORDER.map(st => `
    <button type="button" onclick="document.getElementById('regStatusFilter').value='${st}'; renderTxRegister();"
      class="inline-flex items-center gap-1.5 px-2 py-1 rounded-lg border border-slate-200 hover:border-slate-400 bg-white text-[11px] cursor-pointer" title="${escapeHTML(TX_STATUS_META[st].hint)}">
      ${statusBadgeHTML(st)}
      <span class="font-mono text-slate-700">${counts[st] || 0}</span>
      <span class="font-mono text-slate-400">${formatCurrency(sums[st] || 0)}</span>
    </button>
  `).join('');

  const accountMap = new Map(store.state.accounts.map(a => [a.id, a]));
  const rows = getRegisterFilteredEntries();
  const rowsHtml = rows.map(e => {
    const acc = accountMap.get(e.accountId);
    const typeCls = acc?.type === 'IN' ? 'text-emerald-700' : acc?.type === 'CAPEX' ? 'text-amber-700' : 'text-rose-700';
    const outstanding = getOutstanding(e);
    const isSelected = store.registerView.action && store.registerView.action.id === e.id;
    let actionsHtml;
    if (e.arapId) {
      actionsHtml = `<button type="button" onclick="closeTxRegisterModal(); openARAPModal('${acc?.type === 'IN' ? 'DEBTOR' : 'CREDITOR'}')"
        class="px-2 py-1 rounded-md text-[11px] font-semibold text-slate-600 bg-slate-100 hover:bg-slate-200 cursor-pointer" title="Debtor/Creditor items are settled in the Debtors &amp; Creditors ledger">Debtors &amp; Creditors →</button>`;
    } else {
      const transitions = TX_TRANSITIONS[e.status] || [];
      const permitted = transitions.filter(([to]) => can(permForTransition(e, to)));
      actionsHtml = permitted.length ? permitted.map(([to, label]) => {
        const tone = to === 'APPROVED' || to === 'SETTLE' ? 'bg-emerald-600 hover:bg-emerald-500 text-white'
          : to === 'CANCELLED' || to === 'REVERSED' ? 'bg-white hover:bg-rose-50 text-rose-700 border border-rose-200'
          : 'bg-white hover:bg-slate-100 text-slate-700 border border-slate-200';
        return `<button type="button" onclick="startRegisterAction('${escapeHTML(e.id)}', '${to}')" class="px-2 py-1 rounded-md text-[11px] font-semibold ${tone} cursor-pointer">${escapeHTML(label)}</button>`;
      }).join('') : `<span class="text-[11px] text-slate-400">${transitions.length ? 'No actions for your role' : 'Closed'}</span>`;
    }
    return `
      <tr class="${isSelected ? 'bg-indigo-50' : 'hover:bg-slate-50'} align-top">
        <td class="px-3 py-2 font-mono text-[11px] text-slate-600 whitespace-nowrap">${escapeHTML(e.txRef)}</td>
        <td class="px-3 py-2 font-mono text-[11px] text-slate-700 whitespace-nowrap">${escapeHTML(e.date || '')}${e.actualDate && e.settledAmount > 0 ? `<div class="text-[10px] text-emerald-700">paid ${escapeHTML(e.actualDate)}</div>` : ''}</td>
        <td class="px-3 py-2 text-xs"><span class="font-mono font-semibold ${typeCls}">${escapeHTML(acc?.code || '—')}</span> <span class="text-slate-700">${escapeHTML(acc?.name || 'Unknown account')}</span></td>
        <td class="px-3 py-2 text-xs text-slate-600 max-w-[220px] truncate" title="${escapeHTML(e.note || '')}">${escapeHTML(e.note || '—')}</td>
        <td class="px-3 py-2 text-right font-mono text-xs text-slate-900">${formatCurrency(e.amount)}</td>
        <td class="px-3 py-2 text-right font-mono text-xs text-emerald-700">${e.settledAmount > 0 ? formatCurrency(e.settledAmount) : '—'}</td>
        <td class="px-3 py-2 text-right font-mono text-xs ${outstanding > 0.005 && !['CANCELLED', 'REVERSED'].includes(e.status) ? 'text-slate-900' : 'text-slate-400'}">${['CANCELLED', 'REVERSED'].includes(e.status) ? '—' : formatCurrency(outstanding)}</td>
        <td class="px-3 py-2">${statusBadgeHTML(e.status)}</td>
        <td class="px-3 py-2"><div class="flex flex-wrap justify-end gap-1">${actionsHtml}</div></td>
      </tr>
    `;
  }).join('');

  content.innerHTML = `
    <table class="w-full text-left border-collapse">
      <thead class="sticky top-0 bg-slate-100 text-[11px] uppercase tracking-wider text-slate-600 z-10">
        <tr>
          <th class="px-3 py-2 font-semibold">Ref</th>
          <th class="px-3 py-2 font-semibold">Date</th>
          <th class="px-3 py-2 font-semibold">Account</th>
          <th class="px-3 py-2 font-semibold">Memo</th>
          <th class="px-3 py-2 font-semibold text-right">Amount</th>
          <th class="px-3 py-2 font-semibold text-right">Settled</th>
          <th class="px-3 py-2 font-semibold text-right">Outstanding</th>
          <th class="px-3 py-2 font-semibold">Status</th>
          <th class="px-3 py-2 font-semibold text-right">Actions</th>
        </tr>
      </thead>
      <tbody class="divide-y divide-slate-100">
        ${rowsHtml || `<tr><td colspan="9" class="px-4 py-10 text-center text-xs text-slate-400">No transactions match these filters.</td></tr>`}
      </tbody>
    </table>
  `;
  renderRegisterActionPanel();
}

function renderAuditLogTable() {
  const log = getAuditLog();
  const label = st => st ? (TX_STATUS_META[st]?.label || st) : '';
  const rows = log.map(r => `
    <tr class="hover:bg-slate-50">
      <td class="px-3 py-2 font-mono text-[11px] text-slate-600 whitespace-nowrap">${escapeHTML(new Date(r.createdAt).toLocaleString())}</td>
      <td class="px-3 py-2 font-mono text-[11px] text-slate-700">${escapeHTML(r.txRef || '—')}</td>
      <td class="px-3 py-2 text-[11px] font-semibold text-slate-800">${escapeHTML(r.action.replace(/_/g, ' '))}</td>
      <td class="px-3 py-2 text-[11px] text-slate-700">${escapeHTML(r.actor || '—')}</td>
      <td class="px-3 py-2 text-[11px] text-slate-600 whitespace-nowrap">${r.fromStatus || r.toStatus ? `${escapeHTML(label(r.fromStatus) || '—')} → ${escapeHTML(label(r.toStatus) || '—')}` : '—'}</td>
      <td class="px-3 py-2 text-right font-mono text-[11px] text-slate-900">${r.amount ? formatCurrency(r.amount) : '—'}</td>
      <td class="px-3 py-2 text-[11px] text-slate-600">${escapeHTML(r.details || '')}</td>
    </tr>
  `).join('');
  return `
    <table class="w-full text-left border-collapse">
      <thead class="sticky top-0 bg-slate-100 text-[11px] uppercase tracking-wider text-slate-600 z-10">
        <tr>
          <th class="px-3 py-2 font-semibold">When</th>
          <th class="px-3 py-2 font-semibold">Ref</th>
          <th class="px-3 py-2 font-semibold">Action</th>
          <th class="px-3 py-2 font-semibold">By</th>
          <th class="px-3 py-2 font-semibold">Status change</th>
          <th class="px-3 py-2 font-semibold text-right">Amount</th>
          <th class="px-3 py-2 font-semibold">Details</th>
        </tr>
      </thead>
      <tbody class="divide-y divide-slate-100">
        ${rows || `<tr><td colspan="7" class="px-4 py-10 text-center text-xs text-slate-400">No audit events yet. Status changes, settlements, reversals and grid edits are recorded here.</td></tr>`}
      </tbody>
    </table>
  `;
}

function startRegisterAction(entryId, action) {
  const entry = store.state.entries.find(e => e.id === entryId);
  if (!entry) return;
  if (!ACTIONS_NEEDING_INPUT.includes(action)) {
    applyStatusChange(entryId, action, '');
    return;
  }
  store.registerView.action = { id: entryId, type: action };
  renderTxRegister();
  const focusEl = document.getElementById(action === 'SETTLE' ? 'regSettleAmount' : 'regReason');
  if (focusEl) { focusEl.focus(); focusEl.select?.(); }
}

function cancelRegisterAction() {
  store.registerView.action = null;
  renderTxRegister();
}

function renderRegisterActionPanel() {
  const panel = document.getElementById('regActionPanel');
  if (!panel) return;
  const act = store.registerView.action;
  const entry = act ? store.state.entries.find(e => e.id === act.id) : null;
  if (!act || !entry || store.registerView.tab !== 'ITEMS') {
    panel.classList.add('hidden');
    panel.innerHTML = '';
    return;
  }
  panel.classList.remove('hidden');
  const head = `<div class="text-xs font-bold text-indigo-950 mb-2">${escapeHTML(entry.txRef)} • ${formatCurrency(entry.amount)} • ${statusBadgeHTML(entry.status)}</div>`;
  const buttons = (label, tone) => `
    <button type="button" onclick="confirmRegisterAction()" class="px-3.5 py-1.5 rounded-lg text-xs font-semibold text-white ${tone} cursor-pointer">${label}</button>
    <button type="button" onclick="cancelRegisterAction()" class="px-3 py-1.5 rounded-lg text-xs font-semibold text-slate-600 hover:bg-white cursor-pointer">Back</button>`;
  if (act.type === 'SETTLE') {
    const outstanding = getOutstanding(entry);
    panel.innerHTML = head + `
      <div class="flex flex-wrap items-end gap-3">
        <div>
          <label for="regSettleAmount" class="block text-[11px] font-semibold text-slate-700 mb-1">Amount settled now (max ${formatCurrency(outstanding)})</label>
          <input id="regSettleAmount" type="number" step="0.01" min="0.01" max="${outstanding}" value="${outstanding.toFixed(2)}" class="w-40 px-2.5 py-1.5 rounded-lg border border-slate-300 text-xs font-mono bg-white" />
        </div>
        <div>
          <label for="regSettleDate" class="block text-[11px] font-semibold text-slate-700 mb-1">Actual payment / receipt date</label>
          <input id="regSettleDate" type="date" value="${todayISO()}" class="px-2.5 py-1.5 rounded-lg border border-slate-300 text-xs font-mono bg-white" />
        </div>
        <div class="flex items-center gap-1.5">${buttons('Confirm Settlement', 'bg-emerald-600 hover:bg-emerald-500')}</div>
      </div>
      <p class="mt-2 text-[11px] text-slate-600">Settling less than the outstanding balance marks the item Partially Settled; the rest stays projected.</p>`;
  } else {
    const isReverse = act.type === 'REVERSED';
    panel.innerHTML = head + `
      <div class="flex flex-wrap items-end gap-3">
        <div class="flex-1 min-w-[240px]">
          <label for="regReason" class="block text-[11px] font-semibold text-slate-700 mb-1">Reason (required, kept in the audit log)</label>
          <input id="regReason" type="text" placeholder="${isReverse ? 'e.g. Payment bounced / refunded' : 'e.g. Order withdrawn'}" class="w-full px-2.5 py-1.5 rounded-lg border border-slate-300 text-xs bg-white" />
        </div>
        <div class="flex items-center gap-1.5">${buttons(isReverse ? 'Confirm Reversal' : 'Confirm Cancellation', 'bg-rose-600 hover:bg-rose-500')}</div>
      </div>
      <p class="mt-2 text-[11px] text-slate-600">${escapeHTML(TX_STATUS_META[act.type].hint)} This cannot be undone.</p>`;
  }
}

async function confirmRegisterAction() {
  const act = store.registerView.action;
  if (!act) return;
  if (act.type === 'SETTLE') {
    const amt = round2(parseFloat(document.getElementById('regSettleAmount')?.value));
    const dateStr = document.getElementById('regSettleDate')?.value || '';
    await settleEntry(act.id, amt, dateStr);
  } else {
    const reason = (document.getElementById('regReason')?.value || '').trim();
    if (!reason) {
      showNotice('Please enter a reason first.', 'error');
      document.getElementById('regReason')?.focus();
      return;
    }
    await applyStatusChange(act.id, act.type, reason);
  }
}

// Commits a candidate entries list after the overdraft rules.
// Adding outflows to the projection is blocked if it overdraws a period;
// removing inflows (cancel/reverse/withdraw) reflects reality, so it is
// allowed but the shortfall is flagged.
async function commitLifecycleChange(candidateEntries, entryBefore, entryAfter, action, details) {
  const acc = store.state.accounts.find(a => a.id === entryBefore.accountId);
  const isOutflow = acc && acc.type !== 'IN';
  const sim = calculateProjection(candidateEntries, store.state.initialOpeningBalance, store.state.liquidityMode);
  const projectedUp = projectedAmount(entryAfter) > projectedAmount(entryBefore) + 0.005;
  if (sim.firstViolation && isOutflow && projectedUp) {
    showNotice(`Blocked: this would overdraw ${sim.firstViolation.period.label} by ${formatCurrency(sim.firstViolation.shortfall)}.`, 'error');
    showOverdraftBanner(sim.firstViolation, null);
    return false;
  }
  logAudit(entryAfter, action, entryBefore.status, entryAfter.status, action === 'SETTLE' ? (entryAfter.settledAmount - entryBefore.settledAmount) : entryAfter.amount, details);
  store.state.entries = candidateEntries;
  store.registerView.action = null;
  await saveState();
  if (sim.firstViolation) {
    showOverdraftBanner(sim.firstViolation, null);
  } else {
    dismissOverdraftBanner();
    renderApp();
  }
  showNotice(`${entryAfter.txRef} is now ${TX_STATUS_META[entryAfter.status].label}.`, 'success');
  return true;
}

async function applyStatusChange(entryId, toStatus, reason) {
  const before = store.state.entries.find(e => e.id === entryId);
  if (!before || !TX_STATUS_META[toStatus]) return;
  const allowed = (TX_TRANSITIONS[before.status] || []).some(([to]) => to === toStatus);
  if (!allowed || before.arapId) {
    showNotice(`Can't move ${TX_STATUS_META[before.status].label} to ${TX_STATUS_META[toStatus].label}.`, 'error');
    return;
  }
  let finalStatus = toStatus;
  if (toStatus === 'APPROVED' && (before.date || '') <= todayISO() && getOutstanding(before) > 0.005) finalStatus = 'DUE';
  const after = { ...before, status: finalStatus, updatedAt: new Date().toISOString() };
  const candidate = store.state.entries.map(e => e.id === entryId ? after : e);
  const actionName = toStatus === 'DRAFT' && before.status === 'PENDING_APPROVAL' ? 'REJECT'
    : toStatus === 'CANCELLED' ? 'CANCEL' : toStatus === 'REVERSED' ? 'REVERSE' : 'STATUS_CHANGE';
  const details = [reason, finalStatus !== toStatus ? 'Approved with date already reached → Due' : ''].filter(Boolean).join(' • ');
  await commitLifecycleChange(candidate, before, after, actionName, details);
}

async function settleEntry(entryId, amount, dateStr) {
  const before = store.state.entries.find(e => e.id === entryId);
  if (!before) return;
  const outstanding = getOutstanding(before);
  if (!(amount > 0)) { showNotice('Enter an amount greater than zero.', 'error'); return; }
  if (amount > outstanding + 0.005) { showNotice(`You can settle at most ${formatCurrency(outstanding)}.`, 'error'); return; }
  if (!dateStr) { showNotice('Enter the actual payment / receipt date.', 'error'); return; }
  const newSettled = round2(before.settledAmount + amount);
  const fully = newSettled >= before.amount - 0.005;
  const after = {
    ...before,
    settledAmount: fully ? before.amount : newSettled,
    status: fully ? 'SETTLED' : 'PARTIALLY_SETTLED',
    actualDate: dateStr,
    updatedAt: new Date().toISOString()
  };
  const candidate = store.state.entries.map(e => e.id === entryId ? after : e);
  await commitLifecycleChange(candidate, before, after, 'SETTLE',
    `${formatCurrency(amount)} settled on ${dateStr}${fully ? '' : `, ${formatCurrency(round2(before.amount - newSettled))} still outstanding`}`);
}

export {
  ACTIONS_NEEDING_INPUT,
  TX_TRANSITIONS,
  applyStatusChange,
  cancelRegisterAction,
  clearRegisterCellFilter,
  closeTxRegisterModal,
  commitLifecycleChange,
  confirmRegisterAction,
  getRegisterFilteredEntries,
  openTxRegisterModal,
  renderAuditLogTable,
  renderRegisterActionPanel,
  renderTxRegister,
  settleEntry,
  startRegisterAction,
  switchRegisterTab
};
