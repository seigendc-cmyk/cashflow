/**
 * Debtors (AR) and creditors (AP).
 */

import { store } from '../core/store.js';
import { formatISODate, generatePeriods } from '../core/dates.js';
import { renderApp } from '../dashboard/grid.js';
import { calculateProjection, dismissOverdraftBanner } from '../projection/engine.js';
import { addDaysISO } from '../settings/defaults.js';
import { saveState } from '../storage/database.js';
import { populatePartyDatalist } from '../transactions/entry-form.js';
import { logAudit, normalizeEntry, todayISO } from '../transactions/lifecycle.js';
import { escapeHTML, formatCurrency } from '../core/format.js';
import { showPage } from '../ui/router.js';
import { confirmDialog } from '../ui/dialogs.js';
import { autoApplyCredit, creditHeld, onInvoiceDeleted, onInvoiceSaved } from './credit-engine.js';
import { findPartyByName, renderPartiesList } from './parties.js';
import { showNotice } from '../transactions/lifecycle.js';

// =========================================================================
// DEBTORS (ACCOUNTS RECEIVABLE) & CREDITORS (ACCOUNTS PAYABLE) ENGINE
// =========================================================================
function syncARAPProjectedEntries(baseEntries, arapItemsList) {
  // Remove existing projected (unsettled) AR/AP schedule entries and rebuild from active arapItems
  const retained = baseEntries.filter(e => !e.arapId || !String(e.id).startsWith('arap_proj_'));
  const periods = generatePeriods();
  const nowIso = new Date().toISOString();

  for (const item of arapItemsList) {
    const remaining = Math.max(0, Math.round(((Number(item.totalAmount) || 0) - (Number(item.settledAmount) || 0)) * 100) / 100);
    if (!item.autoProject || remaining <= 0.005 || !item.accountId) continue;

    const targetDate = item.expectedDate || item.dueDate || store.state.anchorDate;
    const matchedIdx = periods.findIndex(p => targetDate >= p.startStr && targetDate <= p.endStr);
    const prefix = item.kind === 'DEBTOR' ? 'Debtor Receipt' : 'Creditor Payment';
    const refTag = item.reference ? ` (${item.reference})` : '';

    retained.push({
      id: `arap_proj_${item.id}`,
      projectId: store.state.activeProjectId,
      accountId: item.accountId,
      periodIndex: matchedIdx !== -1 ? matchedIdx : 0,
      periodKey: targetDate,
      date: targetDate,
      amount: remaining,
      note: `[${prefix}] ${item.partyName}${refTag}${item.notes ? ' — ' + item.notes : ''}`,
      rating: item.kind === 'CREDITOR' ? 4 : 3,
      isRecurring: 0,
      arapId: item.id,
      status: targetDate <= todayISO() ? 'DUE' : 'APPROVED',
      settledAmount: 0,
      txRef: `${item.kind === 'DEBTOR' ? 'AR' : 'AP'}-${String(item.id).slice(-6).toUpperCase()}`,
      createdAt: item.createdAt || nowIso,
      updatedAt: nowIso
    });
  }

  return retained;
}

function openARAPModal(tab = 'DEBTOR') {
  store.activeARAPTab = tab === 'CREDITOR' ? 'CREDITOR' : 'DEBTOR';
  closeARAPSettlePanel();
  switchARAPTab(tab === 'PARTIES' ? 'PARTIES' : store.activeARAPTab);
  showPage('arap');
}

function closeARAPModal() {
  showPage('dashboard');
}

function switchARAPTab(tab) {
  store.arapShowParties = tab === 'PARTIES';
  if (!store.arapShowParties) store.activeARAPTab = tab === 'CREDITOR' ? 'CREDITOR' : 'DEBTOR';
  const dBtn = document.getElementById('arap-tab-DEBTOR');
  const cBtn = document.getElementById('arap-tab-CREDITOR');
  const pBtn = document.getElementById('arap-tab-PARTIES');

  dBtn.setAttribute('aria-selected', String(!store.arapShowParties && store.activeARAPTab === 'DEBTOR'));
  cBtn.setAttribute('aria-selected', String(!store.arapShowParties && store.activeARAPTab === 'CREDITOR'));
  if (pBtn) pBtn.setAttribute('aria-selected', String(store.arapShowParties));
  for (const id of ['arapInvoiceForm', 'arapItemsCard']) document.getElementById(id)?.classList.toggle('hidden', store.arapShowParties);
  document.getElementById('partiesPanel')?.classList.toggle('hidden', !store.arapShowParties);
  if (store.arapShowParties) {
    closeARAPSettlePanel();
    renderPartiesList();
    return;
  }

  resetARAPForm();
  renderARAPLedger();
}

function populateARAPAccountDropdown() {
  const selectEl = document.getElementById('arapAccountSelect');
  const allowedTypes = store.activeARAPTab === 'DEBTOR' ? ['IN'] : ['OUT', 'CAPEX'];
  const groups = store.state.accounts.filter(a => allowedTypes.includes(a.type) && a.level === 1);
  const subs = store.state.accounts.filter(a => allowedTypes.includes(a.type) && a.level === 2);

  if (groups.length) {
    selectEl.innerHTML = groups.map(grp => {
      const children = subs.filter(s => s.parentId === grp.id);
      if (!children.length) return '';
      return `
        <optgroup label="${escapeHTML(grp.code)} — ${escapeHTML(grp.name)}">
          ${children.map(a => `<option value="${a.id}">${escapeHTML(a.code)} — ${escapeHTML(a.name)}</option>`).join('')}
        </optgroup>
      `;
    }).join('');
  } else {
    selectEl.innerHTML = subs.map(a => `<option value="${a.id}">${escapeHTML(a.code)} — ${escapeHTML(a.name)}</option>`).join('');
  }
}

function resetARAPForm() {
  document.getElementById('arapEditId').value = '';
  document.getElementById('arapPartyName').value = '';
  document.getElementById('arapReference').value = '';
  document.getElementById('arapTotalAmount').value = '';
  const defaultDate = addDaysISO(todayISO(), store.appSettings.defaults.arapTermsDays);
  document.getElementById('arapDueDate').value = defaultDate;
  document.getElementById('arapExpectedDate').value = defaultDate;
  document.getElementById('arapInvoiceDate').value = todayISO();
  document.getElementById('arapNotes').value = '';
  document.getElementById('arapAutoProjectCheck').checked = true;

  const heading = document.getElementById('arapFormHeading');
  const partyLabel = document.getElementById('arapPartyLabel');
  const submitBtn = document.getElementById('arapSubmitBtn');

  if (store.activeARAPTab === 'DEBTOR') {
    heading.textContent = 'Add Debtor Invoice (Expected Receipt)';
    heading.className = 'card-title';
    partyLabel.textContent = 'Customer / Debtor (Select or Type New)';
    submitBtn.textContent = 'Save Debtor';
    submitBtn.className = 'btn btn-primary w-full';
    populatePartyDatalist('arapPartyDatalist', 'DEBTOR');
  } else {
    heading.textContent = 'Add Creditor Bill (Expected Payment)';
    heading.className = 'card-title';
    partyLabel.textContent = 'Supplier / Creditor (Select or Type New)';
    submitBtn.textContent = 'Save Creditor';
    submitBtn.className = 'btn btn-primary w-full';
    populatePartyDatalist('arapPartyDatalist', 'CREDITOR');
  }

  populateARAPAccountDropdown();
  const box = document.getElementById('arapPreflightBox');
  if (box) box.classList.add('hidden');
  submitBtn.disabled = false;
}

function readARAPForm() {
  const editId = document.getElementById('arapEditId').value.trim();
  const partyName = document.getElementById('arapPartyName').value.trim().replace(/\s+/g, ' ');
  const reference = document.getElementById('arapReference').value.trim();
  const accountId = document.getElementById('arapAccountSelect').value;
  const totalAmount = Math.round((parseFloat(document.getElementById('arapTotalAmount').value) || 0) * 100) / 100;
  const dueDate = document.getElementById('arapDueDate').value;
  const expectedDate = document.getElementById('arapExpectedDate').value || dueDate;
  const invoiceDate = document.getElementById('arapInvoiceDate').value || todayISO();
  const autoProject = document.getElementById('arapAutoProjectCheck').checked;
  const notes = document.getElementById('arapNotes').value.trim();
  if (!partyName || !accountId || totalAmount <= 0 || !expectedDate) return null;
  const existing = editId ? store.state.arapItems.find(i => i.id === editId) : null;
  return {
    existing,
    item: {
      id: editId || `arap_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
      projectId: store.state.activeProjectId,
      kind: existing ? existing.kind : store.activeARAPTab,
      partyName, reference, accountId, totalAmount,
      settledAmount: existing ? Number(existing.settledAmount) || 0 : 0,
      dueDate: dueDate || expectedDate, expectedDate, invoiceDate, autoProject, notes,
      createdAt: existing?.createdAt || new Date().toISOString()
    }
  };
}

/**
 * The invoice from the form run through the credit engine, without saving.
 * party: the list entry (a new one is only a draft until saved).
 * Returns { data, item, party, isNewParty } or { error }.
 */
function buildInvoiceSaveResult() {
  const form = readARAPForm();
  if (!form) return null;
  const { item, existing } = form;
  let party = findPartyByName(item.kind, item.partyName);
  const isNewParty = !party;
  if (!party) party = { id: `pty_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`, projectId: store.state.activeProjectId, kind: item.kind, name: item.partyName, phone: '', email: '', address: '', notes: '', createdAt: new Date().toISOString() };
  const saved = { ...item, partyId: party.id, partyName: party.name };
  const data = { parties: isNewParty ? [...(store.state.parties || []), party] : (store.state.parties || []), arapItems: store.state.arapItems, partyCredits: store.state.partyCredits || [], entries: store.state.entries };
  try {
    return { data: onInvoiceSaved(data, saved, existing), item: saved, party, isNewParty };
  } catch (e) {
    return { error: e.message };
  }
}

function buildCandidateARAPFromForm() {
  const res = buildInvoiceSaveResult();
  return res && !res.error ? res.data.arapItems : null;
}

function runARAPPreFlightCheck() {
  const box = document.getElementById('arapPreflightBox');
  const submitBtn = document.getElementById('arapSubmitBtn');
  const nextList = buildCandidateARAPFromForm();

  if (!nextList || store.activeARAPTab !== 'CREDITOR') {
    box.classList.add('hidden');
    submitBtn.disabled = false;
    return;
  }

  const candidateEntries = syncARAPProjectedEntries(store.state.entries, nextList);
  const sim = calculateProjection(candidateEntries, store.state.initialOpeningBalance, store.state.liquidityMode);
  box.classList.remove('hidden');

  if (sim.firstViolation) {
    box.className = 'p-3 rounded-xl bg-rose-50 border border-rose-200 text-xs text-rose-800';
    box.innerHTML = `<strong>Overdraft Blocked:</strong> Scheduling this creditor payment in <b>${escapeHTML(sim.firstViolation.period.label)}</b> causes Cash-Outs (${formatCurrency(sim.firstViolation.totalOut)}) to exceed available liquidity (${formatCurrency(sim.firstViolation.availablePool)}) by <b>${formatCurrency(sim.firstViolation.shortfall)}</b>. Choose a later Expected Cash Date or switch to Opening + Realised Cash-Ins.`;
    submitBtn.disabled = true;
  } else {
    box.className = 'p-3 rounded-xl bg-emerald-50 border border-emerald-200 text-xs text-emerald-800';
    box.innerHTML = `<strong>Liquidity Verified:</strong> Sufficient cash is available in the projected payment period.`;
    submitBtn.disabled = false;
  }
}

async function handleARAPSubmit(event) {
  event.preventDefault();
  const res = buildInvoiceSaveResult();
  if (!res) return;
  if (res.error) { showNotice(res.error, 'error'); return; }

  const candidateEntries = syncARAPProjectedEntries(res.data.entries, res.data.arapItems);
  if (res.item.kind === 'CREDITOR') {
    const sim = calculateProjection(candidateEntries, store.state.initialOpeningBalance, store.state.liquidityMode);
    if (sim.firstViolation) {
      runARAPPreFlightCheck();
      return;
    }
  }

  dismissOverdraftBanner();
  if (res.isNewParty) store.state.parties = res.data.parties;
  store.state.arapItems = res.data.arapItems;
  store.state.partyCredits = res.data.partyCredits;
  store.state.entries = candidateEntries.map(normalizeEntry);
  await saveState();
  resetARAPForm();
  renderARAPLedger();
  renderApp();
}

function editARAPItem(id) {
  const item = store.state.arapItems.find(i => i.id === id);
  if (!item) return;
  if (item.kind !== store.activeARAPTab) {
    switchARAPTab(item.kind);
  }
  document.getElementById('arapEditId').value = item.id;
  document.getElementById('arapPartyName').value = item.partyName;
  document.getElementById('arapReference').value = item.reference || '';
  document.getElementById('arapAccountSelect').value = item.accountId;
  document.getElementById('arapTotalAmount').value = Number(item.totalAmount).toFixed(2);
  document.getElementById('arapDueDate').value = item.dueDate;
  document.getElementById('arapExpectedDate').value = item.expectedDate;
  document.getElementById('arapInvoiceDate').value = item.invoiceDate || (item.createdAt ? String(item.createdAt).slice(0, 10) : todayISO());
  document.getElementById('arapNotes').value = item.notes || '';
  document.getElementById('arapAutoProjectCheck').checked = !!item.autoProject;
  document.getElementById('arapFormHeading').textContent = item.kind === 'DEBTOR' ? 'Edit Debtor Invoice' : 'Edit Creditor Bill';
  runARAPPreFlightCheck();
}

async function deleteARAPItem(id) {
  const item = store.state.arapItems.find(i => i.id === id);
  const ok = await confirmDialog({ title: 'Delete this item?', message: `${item ? item.partyName : 'The item'} and any payments recorded against it will be deleted.`, confirmText: 'Delete', danger: true });
  if (!ok) return;
  const next = onInvoiceDeleted({ parties: store.state.parties || [], arapItems: store.state.arapItems, partyCredits: store.state.partyCredits || [], entries: store.state.entries }, id);
  store.state.arapItems = next.arapItems;
  store.state.partyCredits = next.partyCredits;
  store.state.entries = syncARAPProjectedEntries(next.entries, next.arapItems);
  await saveState();
  renderARAPLedger();
  renderApp();
}

function openARAPSettlePanel(id) {
  const item = store.state.arapItems.find(i => i.id === id);
  if (!item) return;
  const remaining = Math.max(0, Math.round(((Number(item.totalAmount) || 0) - (Number(item.settledAmount) || 0)) * 100) / 100);

  document.getElementById('settleItemId').value = item.id;
  document.getElementById('arapSettleTitle').textContent = item.kind === 'DEBTOR'
    ? `Collect / Project Receipt — ${item.partyName}`
    : `Pay / Project Payment — ${item.partyName}`;
  document.getElementById('arapSettleSubtitle').textContent = `Open Balance: ${formatCurrency(remaining)} • Current Expected Date: ${item.expectedDate}`;
  document.getElementById('settleAmount').value = remaining.toFixed(2);
  document.getElementById('settleDate').value = item.expectedDate || store.state.anchorDate;
  document.getElementById('settleActionMode').value = 'SETTLE_AND_POST';

  const panel = document.getElementById('arapSettlePanel');
  panel.classList.remove('hidden');
  runSettlePreFlightCheck();
}

function closeARAPSettlePanel() {
  const panel = document.getElementById('arapSettlePanel');
  if (panel) panel.classList.add('hidden');
}

function buildSimulatedSettlementState() {
  const id = document.getElementById('settleItemId').value;
  const amount = Math.round((parseFloat(document.getElementById('settleAmount').value) || 0) * 100) / 100;
  const dateStr = document.getElementById('settleDate').value;
  const mode = document.getElementById('settleActionMode').value;
  const item = store.state.arapItems.find(i => i.id === id);
  if (!item || amount <= 0 || !dateStr) return null;

  const remaining = Math.max(0, Math.round(((Number(item.totalAmount) || 0) - (Number(item.settledAmount) || 0)) * 100) / 100);
  let nextArapItems;
  let nextBaseEntries = [...store.state.entries];
  let nextPartyCredits = [...(store.state.partyCredits || [])];

  if (mode === 'PROJECT_SCHEDULE') {
    nextArapItems = store.state.arapItems.map(i =>
      i.id === id ? { ...i, expectedDate: dateStr, autoProject: true } : i
    );
  } else {
    const applied = Math.min(remaining, amount);
    const excess = Math.round((amount - applied) * 100) / 100;
    const newSettled = Math.round(((Number(item.settledAmount) || 0) + applied) * 100) / 100;
    nextArapItems = store.state.arapItems.map(i =>
      i.id === id ? { ...i, settledAmount: newSettled } : i
    );

    const periods = generatePeriods();
    const matchedIdx = periods.findIndex(p => dateStr >= p.startStr && dateStr <= p.endStr);
    const label = item.kind === 'DEBTOR' ? 'Debtor Settled' : 'Creditor Paid';
    const stamp = `${Date.now()}_${Math.random().toString(36).slice(2, 6)}`;
    if (applied > 0.005) {
      nextBaseEntries.push({
        id: `tx_arap_${stamp}`,
        projectId: store.state.activeProjectId,
        accountId: item.accountId,
        periodIndex: matchedIdx !== -1 ? matchedIdx : 0,
        periodKey: dateStr,
        date: dateStr,
        amount: applied,
        note: `[${label}] ${item.partyName}${item.reference ? ' (' + item.reference + ')' : ''}`,
        rating: item.kind === 'CREDITOR' ? 4 : 3,
        isRecurring: 0,
        arapId: item.id,
        status: 'SETTLED',
        settledAmount: applied,
        actualDate: dateStr,
        updatedAt: new Date().toISOString()
      });
    }
    if (excess > 0.005 && item.partyId) {
      // The extra is held as credit on the party's account, with its own cash entry.
      const creditId = `cr_${stamp}`;
      const txId = `tx_cr_${stamp}`;
      nextPartyCredits.push({
        id: creditId, projectId: store.state.activeProjectId, partyId: item.partyId, type: 'RECEIPT',
        date: dateStr, amount: excess, arapId: '', txId, reference: item.reference || '',
        notes: `Paid more than ${item.reference || 'the invoice'}`, createdAt: new Date().toISOString()
      });
      nextBaseEntries.push({
        id: txId,
        projectId: store.state.activeProjectId,
        accountId: item.accountId,
        periodIndex: matchedIdx !== -1 ? matchedIdx : 0,
        periodKey: dateStr,
        date: dateStr,
        amount: excess,
        note: `[${item.kind === 'DEBTOR' ? 'Credit on account' : 'Advance to supplier'}] ${item.partyName}${item.reference ? ' (' + item.reference + ')' : ''}`,
        rating: item.kind === 'CREDITOR' ? 4 : 3,
        isRecurring: 0,
        creditId,
        status: 'SETTLED',
        settledAmount: excess,
        actualDate: dateStr,
        updatedAt: new Date().toISOString()
      });
      const after = autoApplyCredit({ parties: store.state.parties || [], arapItems: nextArapItems, partyCredits: nextPartyCredits, entries: nextBaseEntries }, item.partyId);
      nextArapItems = after.arapItems;
      nextPartyCredits = after.partyCredits;
    }
  }

  const finalEntries = syncARAPProjectedEntries(nextBaseEntries, nextArapItems);
  const excess = mode === 'PROJECT_SCHEDULE' ? 0 : Math.max(0, Math.round((amount - remaining) * 100) / 100);
  return { item, nextArapItems, nextPartyCredits, finalEntries, excess };
}

function runSettlePreFlightCheck() {
  const box = document.getElementById('settlePreflightBox');
  const btn = document.getElementById('settleSubmitBtn');
  const simData = buildSimulatedSettlementState();
  const note = document.getElementById('settleExcessNote');
  if (note) {
    const show = simData && simData.excess > 0.005;
    note.classList.toggle('hidden', !show);
    note.textContent = show ? `${formatCurrency(simData.excess)} more than owed. It will be held as credit on ${simData.item.partyName}'s account.` : '';
  }

  if (!simData || simData.item.kind !== 'CREDITOR') {
    box.classList.add('hidden');
    btn.disabled = false;
    return;
  }

  const sim = calculateProjection(simData.finalEntries, store.state.initialOpeningBalance, store.state.liquidityMode);
  box.classList.remove('hidden');

  if (sim.firstViolation) {
    box.className = 'p-2.5 rounded-lg bg-rose-100 border border-rose-300 text-xs text-rose-900';
    box.innerHTML = `<strong>Overdraft Blocked:</strong> Paying/projecting this creditor on ${simData.finalEntries.find(e => e.arapId === simData.item.id)?.date || ''} creates a shortfall of <b>${formatCurrency(sim.firstViolation.shortfall)}</b> in <b>${escapeHTML(sim.firstViolation.period.label)}</b>.`;
    btn.disabled = true;
  } else {
    box.className = 'p-2.5 rounded-lg bg-emerald-100 border border-emerald-300 text-xs text-emerald-900';
    box.innerHTML = `<strong>Cashflow Check Passed:</strong> Liquidity covers this creditor settlement.`;
    btn.disabled = false;
  }
}

async function handleARAPSettleSubmit(event) {
  event.preventDefault();
  const simData = buildSimulatedSettlementState();
  if (!simData) return;

  if (simData.item.kind === 'CREDITOR') {
    const sim = calculateProjection(simData.finalEntries, store.state.initialOpeningBalance, store.state.liquidityMode);
    if (sim.firstViolation) {
      runSettlePreFlightCheck();
      return;
    }
  }

  dismissOverdraftBanner();
  const previousIds = new Set(store.state.entries.map(e => e.id));
  store.state.arapItems = simData.nextArapItems;
  store.state.partyCredits = simData.nextPartyCredits;
  store.state.entries = simData.finalEntries.map(normalizeEntry);
  if (simData.excess > 0.005) logAudit(null, 'CREDIT_RECEIPT', '', '', simData.excess, `${simData.item.partyName}: ${simData.excess.toFixed(2)} paid over ${simData.item.reference || 'the invoice'} held as credit on account`);
  store.state.entries
    .filter(e => !previousIds.has(e.id) && String(e.id).startsWith('tx_arap_'))
    .forEach(e => logAudit(e, 'SETTLE', 'DUE', 'SETTLED', e.settledAmount, `${simData.item.kind === 'DEBTOR' ? 'Debtor' : 'Creditor'} ${simData.item.partyName} settled via Debtors & Creditors`));
  await saveState();
  closeARAPSettlePanel();
  renderARAPLedger();
  renderApp();
  if (simData.excess > 0.005) {
    // Tell the owner where the extra went; it is otherwise only on the ledger card.
    const held = simData.item.partyId ? creditHeld(simData.item.partyId, store.state.partyCredits) : simData.excess;
    const used = Math.round((simData.excess - Math.min(simData.excess, held)) * 100) / 100;
    showNotice(`${formatCurrency(simData.excess)} more than owed is held as credit on ${simData.item.partyName}'s account.`
      + (used > 0.005 ? ` ${formatCurrency(used)} of it was used on their other open invoices.` : ''), 'success');
  }
}

function renderARAPLedger() {
  const openDebtors = store.state.arapItems
    .filter(i => i.kind === 'DEBTOR')
    .reduce((s, i) => s + Math.max(0, (Number(i.totalAmount) || 0) - (Number(i.settledAmount) || 0)), 0);
  const openCreditors = store.state.arapItems
    .filter(i => i.kind === 'CREDITOR')
    .reduce((s, i) => s + Math.max(0, (Number(i.totalAmount) || 0) - (Number(i.settledAmount) || 0)), 0);

  document.getElementById('arapTotalDebtorsBadge').textContent = formatCurrency(openDebtors);
  document.getElementById('arapTotalCreditorsBadge').textContent = formatCurrency(openCreditors);
  const heldFor = kind => (store.state.parties || []).filter(p => p.kind === kind)
    .reduce((s, p) => s + creditHeld(p.id, store.state.partyCredits || []), 0);
  const creditBadge = document.getElementById('arapCreditHeldBadge');
  if (creditBadge) creditBadge.textContent = formatCurrency(heldFor('DEBTOR'));
  const advanceBadge = document.getElementById('arapAdvancesBadge');
  if (advanceBadge) advanceBadge.textContent = `Advances to suppliers ${formatCurrency(heldFor('CREDITOR'))}`;

  const tbody = document.getElementById('arapTableBody');
  const items = store.state.arapItems.filter(i => i.kind === store.activeARAPTab);
  const accountMap = new Map(store.state.accounts.map(a => [a.id, a]));
  const todayIso = formatISODate(new Date());

  if (!items.length) {
    tbody.innerHTML = `
      <tr>
        <td colspan="9" class="px-4 py-8 text-center text-slate-400">
          No ${store.activeARAPTab === 'DEBTOR' ? 'debtor invoices' : 'creditor bills'} recorded for this project yet. Use the form above to add one and project its cashflow impact.
        </td>
      </tr>
    `;
    return;
  }

  tbody.innerHTML = items.map(item => {
    const acc = accountMap.get(item.accountId);
    const total = Number(item.totalAmount) || 0;
    const settled = Number(item.settledAmount) || 0;
    const balance = Math.max(0, Math.round((total - settled) * 100) / 100);
    const isSettled = balance <= 0.005;
    const isOverdue = !isSettled && item.dueDate < todayIso;
    const partyCredit = item.partyId ? creditHeld(item.partyId, store.state.partyCredits || []) : 0;

    return `
      <tr class="hover:bg-slate-50/80">
        <td class="px-3.5 py-2.5">
          ${item.partyId ? `<button type="button" class="font-bold text-slate-900 hover:underline text-left" onclick="openLedgerCard('${item.partyId}')" title="Open the ledger card">${escapeHTML(item.partyName)}</button>` : `<div class="font-bold text-slate-900">${escapeHTML(item.partyName)}</div>`}
          ${partyCredit > 0.005 ? `<div data-credit-held class="text-[11px] font-semibold text-emerald-700">Credit ${formatCurrency(partyCredit)}</div>` : ''}
          <div class="text-[11px] font-mono text-slate-500">${escapeHTML(item.reference || 'No Ref')}${item.notes ? ' • ' + escapeHTML(item.notes) : ''}</div>
        </td>
        <td class="px-3.5 py-2.5 text-slate-700">
          ${acc ? `<span class="font-mono font-semibold">${escapeHTML(acc.code)}</span> ${escapeHTML(acc.name)}` : '<span class="text-slate-400">Unassigned</span>'}
        </td>
        <td class="px-3.5 py-2.5 font-mono ${isOverdue ? 'text-rose-600 font-bold' : 'text-slate-700'}">
          ${escapeHTML(item.dueDate)}${isOverdue ? ' (Overdue)' : ''}
          ${item.invoiceDate ? `<div class="text-[10px] font-normal text-slate-500">Invoiced ${escapeHTML(item.invoiceDate)}</div>` : ''}
        </td>
        <td class="px-3.5 py-2.5 font-mono text-slate-800 font-medium">${escapeHTML(item.expectedDate)}</td>
        <td class="px-3.5 py-2.5 text-right font-mono text-slate-700">${formatCurrency(total)}</td>
        <td class="px-3.5 py-2.5 text-right font-mono text-emerald-700">${formatCurrency(settled)}</td>
        <td class="px-3.5 py-2.5 text-right font-mono font-bold ${isSettled ? 'text-slate-400' : (item.kind === 'DEBTOR' ? 'text-zinc-700' : 'text-purple-700')}">
          ${formatCurrency(balance)}
        </td>
        <td class="px-3.5 py-2.5 text-center">
          ${isSettled
            ? '<span class="px-2 py-0.5 rounded-full text-[10px] font-semibold bg-emerald-100 text-emerald-800">Settled</span>'
            : (item.autoProject
              ? '<span class="px-2 py-0.5 rounded-full text-[10px] font-semibold bg-sky-100 text-sky-800">Projected in Grid</span>'
              : '<span class="px-2 py-0.5 rounded-full text-[10px] font-semibold bg-slate-100 text-slate-600">Unscheduled</span>')}
        </td>
        <td class="px-3.5 py-2.5 text-right whitespace-nowrap space-x-1">
          ${!isSettled ? `
            <button type="button" onclick="openARAPSettlePanel('${item.id}')" class="btn btn-primary btn-sm">
              ${item.kind === 'DEBTOR' ? 'Receive / Schedule' : 'Pay / Schedule'}
            </button>
          ` : ''}
          <button type="button" onclick="editARAPItem('${item.id}')" class="btn btn-secondary btn-xs">Edit</button>
          <button type="button" onclick="deleteARAPItem('${item.id}')" class="btn btn-danger btn-xs">Delete</button>
        </td>
      </tr>
    `;
  }).join('');
}

export {
  buildCandidateARAPFromForm,
  buildSimulatedSettlementState,
  closeARAPModal,
  closeARAPSettlePanel,
  deleteARAPItem,
  editARAPItem,
  handleARAPSettleSubmit,
  handleARAPSubmit,
  openARAPModal,
  openARAPSettlePanel,
  populateARAPAccountDropdown,
  renderARAPLedger,
  resetARAPForm,
  runARAPPreFlightCheck,
  runSettlePreFlightCheck,
  switchARAPTab,
  syncARAPProjectedEntries
};
