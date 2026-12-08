/**
 * Record receipt / expense / CAPEX form.
 */

import { store } from '../core/store.js';
import { generatePeriods, getDefaultAnchorDate } from '../core/dates.js';
import { runExpensePreFlightCheck } from '../dashboard/popover.js';
import { can } from '../staff/permissions.js';
import { TX_STATUS_META, normalizeEntry } from './lifecycle.js';
import { escapeHTML } from '../ui/header-menu.js';

// =========================================================================
// TRANSACTION (RECEIPT / EXPENSE / CAPEX) MODAL & HANDLERS
// =========================================================================
function getSavedPartyNames(kindFilter = null) {
  const names = new Set();
  store.state.arapItems.forEach(item => {
    if (!kindFilter || item.kind === kindFilter) {
      const clean = (item.partyName || '').trim();
      if (clean) names.add(clean);
    }
  });
  store.state.entries.forEach(entry => {
    const note = (entry.note || '').trim();
    const match = note.match(/^\[(?:Debtor Receipt|Creditor Payment|Debtor Settled|Creditor Paid|Customer|Supplier)\]\s*([^—(]+)/i);
    if (match && match[1]) {
      const extracted = match[1].trim();
      if (extracted) names.add(extracted);
    }
  });
  return Array.from(names).sort((a, b) => a.localeCompare(b));
}

function populatePartyDatalist(datalistId, kindFilter = null) {
  const dl = document.getElementById(datalistId);
  if (!dl) return;
  const parties = getSavedPartyNames(kindFilter);
  dl.innerHTML = parties.map(name => `<option value="${escapeHTML(name)}"></option>`).join('');
}

function openTransactionModal(type = 'IN') {
  document.getElementById('txType').value = type;
  const titleEl = document.getElementById('txModalTitle');
  const submitBtn = document.getElementById('txSubmitBtn');
  const partyLabel = document.getElementById('txPartyLabel');
  const partyInput = document.getElementById('txPartyName');

  if (type === 'IN') {
    titleEl.textContent = 'Record Cash-In Receipt';
    submitBtn.textContent = 'Record Receipt';
    submitBtn.className = 'px-5 py-2.5 rounded-lg text-xs font-semibold text-white bg-emerald-600 hover:bg-emerald-500 shadow-sm transition cursor-pointer';
    if (partyLabel) partyLabel.textContent = 'Customer (Select Existing or Type New)';
    if (partyInput) partyInput.placeholder = 'Select or type customer name...';
    populatePartyDatalist('txPartyDatalist', 'DEBTOR');
  } else if (type === 'CAPEX') {
    titleEl.textContent = 'Record Capital Expenditure (CAPEX)';
    submitBtn.textContent = 'Record CAPEX';
    submitBtn.className = 'px-5 py-2.5 rounded-lg text-xs font-semibold text-white bg-amber-600 hover:bg-amber-500 shadow-sm transition cursor-pointer';
    if (partyLabel) partyLabel.textContent = 'Supplier / Vendor (Select Existing or Type New)';
    if (partyInput) partyInput.placeholder = 'Select or type supplier/vendor name...';
    populatePartyDatalist('txPartyDatalist', 'CREDITOR');
  } else {
    titleEl.textContent = 'Record Operating Expense (OpEx)';
    submitBtn.textContent = 'Record Expense';
    submitBtn.className = 'px-5 py-2.5 rounded-lg text-xs font-semibold text-white bg-rose-600 hover:bg-rose-500 shadow-sm transition cursor-pointer';
    if (partyLabel) partyLabel.textContent = 'Supplier / Vendor (Select Existing or Type New)';
    if (partyInput) partyInput.placeholder = 'Select or type supplier/vendor name...';
    populatePartyDatalist('txPartyDatalist', 'CREDITOR');
  }

  if (partyInput) partyInput.value = '';

  const selectEl = document.getElementById('txAccountSelect');
  const groups = store.state.accounts.filter(a => a.type === type && a.level === 1);
  const subAccounts = store.state.accounts.filter(a => a.type === type && a.level === 2);

  if (groups.length) {
    selectEl.innerHTML = groups.map(grp => {
      const children = subAccounts.filter(s => s.parentId === grp.id);
      if (!children.length) return '';
      return `
        <optgroup label="${escapeHTML(grp.code)} — ${escapeHTML(grp.name)}">
          ${children.map(a => `<option value="${a.id}">${escapeHTML(a.code)} — ${escapeHTML(a.name)}</option>`).join('')}
        </optgroup>
      `;
    }).join('');
  } else {
    selectEl.innerHTML = subAccounts.map(a => `<option value="${a.id}">${escapeHTML(a.code)} — ${escapeHTML(a.name)}</option>`).join('');
  }

  document.getElementById('txAmount').value = '';
  document.getElementById('txDate').value = store.state.anchorDate || getDefaultAnchorDate();
  document.getElementById('txRecurrence').value = 'ONCE';
  document.getElementById('txStatus').value = 'FORECAST';
  Array.from(document.getElementById('txStatus').options).forEach(o => {
    const need = o.value === 'APPROVED' ? 'act.approve' : o.value === 'SETTLED' ? 'act.settle' : null;
    o.disabled = !!need && !can(need);
    o.hidden = o.disabled;
  });
  document.getElementById('txNote').value = '';
  const ratingEl = document.getElementById('txRating');
  if (ratingEl) ratingEl.value = '3';

  runExpensePreFlightCheck();
  document.getElementById('transactionModal').classList.remove('hidden');
}

function closeTransactionModal() {
  document.getElementById('transactionModal').classList.add('hidden');
}

function buildProposedModalEntries() {
  const txType = document.getElementById('txType').value;
  const accountId = document.getElementById('txAccountSelect').value;
  const partyName = (document.getElementById('txPartyName')?.value || '').trim();
  const amount = parseFloat(document.getElementById('txAmount').value);
  const dateStr = document.getElementById('txDate').value;
  const recurrence = document.getElementById('txRecurrence').value;
  const rawNote = document.getElementById('txNote').value.trim();
  const rating = Math.max(0, Math.min(5, parseInt(document.getElementById('txRating')?.value || '0', 10) || 0));
  const status = TX_STATUS_META[document.getElementById('txStatus')?.value] ? document.getElementById('txStatus').value : 'FORECAST';

  const partyTag = partyName
    ? `[${txType === 'IN' ? 'Customer' : 'Supplier'}] ${partyName}`
    : '';
  const note = partyTag
    ? (rawNote ? `${partyTag} — ${rawNote}` : partyTag)
    : rawNote;

  if (!accountId || isNaN(amount) || amount <= 0 || !dateStr) return [];

  const periods = generatePeriods();
  const nowIso = new Date().toISOString();
  const proposed = [];

  if (recurrence === 'ALL_FROM_DATE') {
    periods.forEach((p, idx) => {
      if (p.endStr >= dateStr) {
        const entryDate = dateStr >= p.startStr && dateStr <= p.endStr ? dateStr : p.startStr;
        proposed.push({
          id: `tx_${Date.now()}_${idx}_${Math.random().toString(36).slice(2, 5)}`,
          projectId: store.state.activeProjectId,
          accountId,
          periodIndex: idx,
          periodKey: entryDate,
          date: entryDate,
          amount: Math.round(amount * 100) / 100,
          note: note || 'Recurring schedule',
          rating,
          isRecurring: 1,
          status,
          updatedAt: nowIso
        });
      }
    });
  } else {
    const matchedIdx = periods.findIndex(p => dateStr >= p.startStr && dateStr <= p.endStr);
    proposed.push({
      id: `tx_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
      projectId: store.state.activeProjectId,
      accountId,
      periodIndex: matchedIdx !== -1 ? matchedIdx : 0,
      periodKey: dateStr,
      date: dateStr,
      amount: Math.round(amount * 100) / 100,
      note,
      rating,
      isRecurring: 0,
      status,
      updatedAt: nowIso
    });
  }

  return proposed.map(normalizeEntry);
}

export {
  buildProposedModalEntries,
  closeTransactionModal,
  getSavedPartyNames,
  openTransactionModal,
  populatePartyDatalist
};
