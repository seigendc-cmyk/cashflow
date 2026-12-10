/**
 * Customers & suppliers list.
 */
import { store } from '../core/store.js';
import { escapeHTML, formatCurrency } from '../core/format.js';
import { generatePeriods } from '../core/dates.js';
import { renderApp } from '../dashboard/grid.js';
import { calculateProjection, dismissOverdraftBanner } from '../projection/engine.js';
import { saveState } from '../storage/database.js';
import { logAudit, normalizeEntry, showNotice, todayISO } from '../transactions/lifecycle.js';
import { closeDialog, confirmDialog, openDialog } from '../ui/dialogs.js';
import { autoApplyCredit, creditHeld, mergeParties, normalizePartyName, removeCreditMovement } from './credit-engine.js';
import { renderARAPLedger, syncARAPProjectedEntries } from './debtors-creditors.js';

function findPartyByName(kind, name) {
  const key = normalizePartyName(name);
  if (!key) return null;
  return (store.state.parties || []).find(p => p.kind === kind && normalizePartyName(p.name) === key) || null;
}

/** The list entry with this name, added to the list if it is new. */
function findOrCreateParty(kind, name) {
  const existing = findPartyByName(kind, name);
  if (existing) return existing;
  const party = {
    id: `pty_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`,
    projectId: store.state.activeProjectId, kind,
    name: String(name).trim().replace(/\s+/g, ' '),
    phone: '', email: '', address: '', notes: '', createdAt: new Date().toISOString()
  };
  store.state.parties = [...(store.state.parties || []), party];
  return party;
}

const KIND_LABEL = { DEBTOR: 'Customer', CREDITOR: 'Supplier' };
const r2 = n => Math.round((Number(n) || 0) * 100) / 100;
const openBalance = partyId => r2((store.state.arapItems || []).filter(i => i.partyId === partyId)
  .reduce((s, i) => s + Math.max(0, (Number(i.totalAmount) || 0) - (Number(i.settledAmount) || 0)), 0));
const currentData = () => ({ parties: store.state.parties || [], arapItems: store.state.arapItems || [], partyCredits: store.state.partyCredits || [], entries: store.state.entries || [] });

async function commitData(data) {
  store.state.parties = data.parties;
  store.state.arapItems = data.arapItems;
  store.state.partyCredits = data.partyCredits;
  store.state.entries = syncARAPProjectedEntries(data.entries, data.arapItems).map(normalizeEntry);
  await saveState();
  refreshPartyViews();
  renderApp();
}

function refreshPartyViews() {
  if (store.arapShowParties) renderPartiesList();
  else renderARAPLedger();
  if (typeof window !== 'undefined' && typeof window.renderLedgerCard === 'function') window.renderLedgerCard();
}

// ---------------- List ----------------
function renderPartiesList() {
  const tbody = document.getElementById('partiesTableBody');
  if (!tbody) return;
  const parties = [...(store.state.parties || [])].sort((a, b) => a.kind.localeCompare(b.kind) || a.name.localeCompare(b.name));
  if (!parties.length) {
    tbody.innerHTML = '<tr><td colspan="6" class="px-4 py-8 text-center text-slate-400">No customers or suppliers yet. Add one here, or type a new name on an invoice.</td></tr>';
    return;
  }
  tbody.innerHTML = parties.map(p => {
    const held = creditHeld(p.id, store.state.partyCredits);
    const contact = [p.phone, p.email].filter(Boolean).map(escapeHTML).join(' · ');
    return `
      <tr>
        <td><button type="button" class="font-semibold text-zinc-900 hover:underline text-left" onclick="openLedgerCard('${p.id}')">${escapeHTML(p.name)}</button></td>
        <td class="text-zinc-600">${KIND_LABEL[p.kind] || p.kind}</td>
        <td class="text-zinc-600 text-xs">${contact || '<span class="text-zinc-400">—</span>'}</td>
        <td class="text-right font-mono">${formatCurrency(openBalance(p.id))}</td>
        <td class="text-right font-mono ${held > 0.005 ? 'text-emerald-700 font-semibold' : 'text-zinc-400'}">${formatCurrency(held)}</td>
        <td class="text-right whitespace-nowrap space-x-1">
          <button type="button" onclick="openLedgerCard('${p.id}')" class="btn btn-primary btn-xs">Ledger card</button>
          <button type="button" onclick="openPartyDialog('${p.id}')" class="btn btn-secondary btn-xs">Edit</button>
          <button type="button" onclick="openMergeDialog('${p.id}')" class="btn btn-secondary btn-xs">Merge</button>
          <button type="button" onclick="deleteParty('${p.id}')" class="btn btn-danger btn-xs">Delete</button>
        </td>
      </tr>`;
  }).join('');
}

// ---------------- Add / edit ----------------
function openPartyDialog(id = null, kind = 'DEBTOR') {
  const p = id ? (store.state.parties || []).find(x => x.id === id) : null;
  const k = p ? p.kind : (kind === 'CREDITOR' ? 'CREDITOR' : 'DEBTOR');
  document.getElementById('partyEditId').value = p ? p.id : '';
  document.getElementById('partyKind').value = k;
  document.getElementById('partyDialogTitle').textContent = `${p ? 'Edit' : 'Add'} ${KIND_LABEL[k].toLowerCase()}`;
  for (const f of ['Name', 'Phone', 'Email', 'Address', 'Notes']) document.getElementById('party' + f).value = p ? (p[f.toLowerCase()] || '') : '';
  openDialog('partyDialog', { initialFocus: '#partyName' });
}

async function handlePartySubmit(event) {
  event.preventDefault();
  const id = document.getElementById('partyEditId').value;
  const kind = document.getElementById('partyKind').value === 'CREDITOR' ? 'CREDITOR' : 'DEBTOR';
  const name = document.getElementById('partyName').value.trim().replace(/\s+/g, ' ');
  if (!name) { showNotice('Enter a name.', 'error'); return; }
  const clash = findPartyByName(kind, name);
  if (clash && clash.id !== id) { showNotice(`${clash.name} is already on the list.`, 'error'); return; }
  const fields = { name, phone: document.getElementById('partyPhone').value.trim(), email: document.getElementById('partyEmail').value.trim(), address: document.getElementById('partyAddress').value.trim(), notes: document.getElementById('partyNotes').value.trim() };
  let parties = store.state.parties || [];
  let arapItems = store.state.arapItems || [];
  if (id) {
    parties = parties.map(p => p.id === id ? { ...p, ...fields } : p);
    arapItems = arapItems.map(i => i.partyId === id ? { ...i, partyName: name } : i);
  } else {
    parties = [...parties, { id: `pty_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`, projectId: store.state.activeProjectId, kind, ...fields, createdAt: new Date().toISOString() }];
  }
  closeDialog('partyDialog');
  await commitData({ ...currentData(), parties, arapItems });
}

async function deleteParty(id) {
  const p = (store.state.parties || []).find(x => x.id === id);
  if (!p) return;
  const used = (store.state.arapItems || []).some(i => i.partyId === id) || (store.state.partyCredits || []).some(c => c.partyId === id);
  if (used) { showNotice(`${p.name} has invoices or credit. Merge it into another ${KIND_LABEL[p.kind].toLowerCase()} instead.`, 'error'); return; }
  const ok = await confirmDialog({ title: `Delete ${p.name}?`, message: `${p.name} is removed from the list.`, confirmText: 'Delete', danger: true });
  if (!ok) return;
  logAudit(null, 'PARTY_DELETE', '', '', 0, `${KIND_LABEL[p.kind]} ${p.name} deleted`);
  await commitData({ ...currentData(), parties: (store.state.parties || []).filter(x => x.id !== id) });
}

// ---------------- Money on account, advances and refunds ----------------
// Which way the cash goes: money in uses income accounts, money out the others.
const CASH_IN = { DEBTOR: { RECEIPT: true, REFUND: false }, CREDITOR: { RECEIPT: false, REFUND: true } };
const CREDIT_TITLES = {
  DEBTOR: { RECEIPT: 'Receive money on account', REFUND: 'Refund credit to customer' },
  CREDITOR: { RECEIPT: 'Pay supplier in advance', REFUND: 'Record a refund from supplier' }
};

function populateCreditAccounts(cashIn) {
  const types = cashIn ? ['IN'] : ['OUT', 'CAPEX'];
  const accounts = store.state.accounts.filter(a => types.includes(a.type) && a.level === 2)
    .sort((a, b) => types.indexOf(a.type) - types.indexOf(b.type) || String(a.code).localeCompare(String(b.code)));
  document.getElementById('creditAccount').innerHTML = accounts.map(a => `<option value="${a.id}">${escapeHTML(a.code)} — ${escapeHTML(a.name)}</option>`).join('');
}

function openCreditDialog(mode = 'RECEIPT', kind = 'DEBTOR', partyId = null) {
  const m = mode === 'REFUND' ? 'REFUND' : 'RECEIPT';
  const k = kind === 'CREDITOR' ? 'CREDITOR' : 'DEBTOR';
  const party = partyId ? (store.state.parties || []).find(p => p.id === partyId) : null;
  document.getElementById('creditMode').value = m;
  document.getElementById('creditKind').value = k;
  document.getElementById('creditDialogTitle').textContent = CREDIT_TITLES[k][m];
  document.getElementById('creditDialogDesc').textContent = m === 'RECEIPT'
    ? (k === 'DEBTOR' ? 'Held as credit and used on this customer’s oldest open invoice first.' : 'Held as an advance and used on this supplier’s oldest open bill first.')
    : (k === 'DEBTOR' ? 'Pays back credit held on this customer’s account.' : 'Money the supplier pays back from your advance.');
  document.getElementById('creditPartyLabel').textContent = KIND_LABEL[k];
  const input = document.getElementById('creditParty');
  input.value = party ? party.name : '';
  input.readOnly = m === 'REFUND' && !!party;
  document.getElementById('creditPartyList').innerHTML = (store.state.parties || []).filter(p => p.kind === k)
    .map(p => `<option value="${escapeHTML(p.name)}"></option>`).join('');
  document.getElementById('creditDate').value = todayISO();
  const held = party ? creditHeld(party.id, store.state.partyCredits) : 0;
  document.getElementById('creditAmount').value = m === 'REFUND' && held > 0 ? held.toFixed(2) : '';
  document.getElementById('creditReference').value = '';
  document.getElementById('creditNotes').value = '';
  document.getElementById('creditHeldInfo').textContent = party ? `Credit held now: ${formatCurrency(held)}` : '';
  populateCreditAccounts(CASH_IN[k][m]);
  const lastInvoice = party ? [...(store.state.arapItems || [])].filter(i => i.partyId === party.id).sort((a, b) => String(b.createdAt).localeCompare(String(a.createdAt)))[0] : null;
  if (lastInvoice && CASH_IN[k][m] === (k === 'DEBTOR')) document.getElementById('creditAccount').value = lastInvoice.accountId;
  const box = document.getElementById('creditPreflight');
  box.classList.add('hidden');
  box.innerHTML = '';
  openDialog('creditDialog', { initialFocus: party ? '#creditAmount' : '#creditParty' });
}

/** A movement plus its cash entry, tied to each other both ways. */
function creditWithCash({ mode, kind, party, date, amount, accountId, reference, notes }) {
  const stamp = `${Date.now()}_${Math.random().toString(36).slice(2, 6)}`;
  const creditId = `cr_${stamp}`;
  const txId = `tx_cr_${stamp}`;
  const periods = generatePeriods();
  const idx = periods.findIndex(p => date >= p.startStr && date <= p.endStr);
  const label = CREDIT_TITLES[kind][mode];
  const movement = { id: creditId, projectId: store.state.activeProjectId, partyId: party.id, type: mode, date, amount, arapId: '', txId, reference, notes, createdAt: new Date().toISOString() };
  const entry = normalizeEntry({
    id: txId, projectId: store.state.activeProjectId, accountId, periodIndex: idx !== -1 ? idx : 0, periodKey: date, date, amount,
    note: `[${label}] ${party.name}${reference ? ' (' + reference + ')' : ''}${notes ? ' — ' + notes : ''}`,
    rating: kind === 'CREDITOR' ? 4 : 3, isRecurring: 0, creditId, status: 'SETTLED', settledAmount: amount, actualDate: date,
    updatedAt: new Date().toISOString()
  });
  return { movement, entry };
}

async function handleCreditSubmit(event) {
  event.preventDefault();
  const mode = document.getElementById('creditMode').value === 'REFUND' ? 'REFUND' : 'RECEIPT';
  const kind = document.getElementById('creditKind').value === 'CREDITOR' ? 'CREDITOR' : 'DEBTOR';
  const name = document.getElementById('creditParty').value.trim();
  const date = document.getElementById('creditDate').value;
  const amount = r2(parseFloat(document.getElementById('creditAmount').value));
  const accountId = document.getElementById('creditAccount').value;
  const reference = document.getElementById('creditReference').value.trim();
  const notes = document.getElementById('creditNotes').value.trim();
  if (!name || !date || !(amount > 0) || !accountId) { showNotice('Fill in the name, date, amount and account.', 'error'); return; }
  let parties = store.state.parties || [];
  let party = findPartyByName(kind, name);
  if (!party) {
    if (mode === 'REFUND') { showNotice(`${name} is not on the list, so there is no credit to refund.`, 'error'); return; }
    party = { id: `pty_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`, projectId: store.state.activeProjectId, kind, name: name.replace(/\s+/g, ' '), phone: '', email: '', address: '', notes: '', createdAt: new Date().toISOString() };
    parties = [...parties, party];
  }
  if (mode === 'REFUND') {
    const held = creditHeld(party.id, store.state.partyCredits);
    if (amount > held + 0.005) { showNotice(`Only ${formatCurrency(held)} of credit is held for ${party.name}.`, 'error'); return; }
  }
  const { movement, entry } = creditWithCash({ mode, kind, party, date, amount, accountId, reference, notes });
  let data = { ...currentData(), parties, partyCredits: [...(store.state.partyCredits || []), movement], entries: [...store.state.entries, entry] };
  if (mode === 'RECEIPT') data = autoApplyCredit(data, party.id);
  if (!CASH_IN[kind][mode]) {
    const sim = calculateProjection(syncARAPProjectedEntries(data.entries, data.arapItems), store.state.initialOpeningBalance, store.state.liquidityMode);
    if (sim.firstViolation) {
      const box = document.getElementById('creditPreflight');
      box.className = 'sm:col-span-2 p-2.5 rounded-lg bg-rose-100 border border-rose-300 text-xs text-rose-900';
      box.innerHTML = `<strong>Overdraft Blocked:</strong> paying this out creates a shortfall of <b>${formatCurrency(sim.firstViolation.shortfall)}</b> in <b>${escapeHTML(sim.firstViolation.period.label)}</b>.`;
      return;
    }
  }
  dismissOverdraftBanner();
  logAudit(entry, mode === 'RECEIPT' ? 'CREDIT_RECEIPT' : 'CREDIT_REFUND', '', 'SETTLED', amount, `${CREDIT_TITLES[kind][mode]}: ${party.name} ${amount.toFixed(2)}`);
  closeDialog('creditDialog');
  await commitData(data);
}

async function deleteCreditMovement(creditId) {
  const m = (store.state.partyCredits || []).find(c => c.id === creditId);
  if (!m) return;
  let result;
  try { result = removeCreditMovement(currentData(), creditId); } catch (e) { showNotice(e.message, 'error'); return; }
  const refs = result.reopened.map(id => (store.state.arapItems || []).find(i => i.id === id)).filter(Boolean).map(i => i.reference || i.partyName);
  const party = (store.state.parties || []).find(p => p.id === m.partyId);
  const what = m.type === 'REFUND' ? 'refund' : m.type === 'APPLIED' ? 'use of credit' : 'payment on account';
  const ok = await confirmDialog({
    title: `Delete this ${what}?`,
    message: `${formatCurrency(m.amount)} for ${party ? party.name : 'this account'} and its cash entry will be deleted.` + (refs.length ? `\nThese invoices will be open again: ${refs.join(', ')}.` : ''),
    confirmText: 'Delete', danger: true
  });
  if (!ok) return;
  logAudit(null, 'CREDIT_DELETE', '', '', m.amount, `Deleted ${what} of ${Number(m.amount).toFixed(2)} for ${party ? party.name : m.partyId}`);
  await commitData(result.data);
}

// ---------------- Merge ----------------
function openMergeDialog(fromId) {
  const from = (store.state.parties || []).find(p => p.id === fromId);
  if (!from) return;
  const targets = (store.state.parties || []).filter(p => p.kind === from.kind && p.id !== fromId).sort((a, b) => a.name.localeCompare(b.name));
  if (!targets.length) { showNotice(`There is no other ${KIND_LABEL[from.kind].toLowerCase()} to merge ${from.name} into.`, 'error'); return; }
  document.getElementById('mergeFromId').value = fromId;
  document.getElementById('mergeDialogTitle').textContent = `Merge ${from.name}`;
  document.getElementById('mergeDialogDesc').textContent = `All of ${from.name}'s invoices and credit move to the one you keep, and ${from.name} is removed from the list.`;
  document.getElementById('mergeTarget').innerHTML = targets.map(p => `<option value="${p.id}">${escapeHTML(p.name)}</option>`).join('');
  openDialog('mergeDialog', { initialFocus: '#mergeTarget' });
}

async function handleMergeSubmit(event) {
  event.preventDefault();
  const fromId = document.getElementById('mergeFromId').value;
  const toId = document.getElementById('mergeTarget').value;
  const from = (store.state.parties || []).find(p => p.id === fromId);
  const to = (store.state.parties || []).find(p => p.id === toId);
  if (!from || !to) return;
  let data;
  try { data = mergeParties(currentData(), fromId, toId); } catch (e) { showNotice(e.message, 'error'); return; }
  const ok = await confirmDialog({ title: `Merge ${from.name} into ${to.name}?`, message: `${from.name}'s invoices and credit move to ${to.name}. This cannot be undone.`, confirmText: 'Merge' });
  if (!ok) return;
  logAudit(null, 'PARTY_MERGE', '', '', 0, `${from.name} merged into ${to.name}`);
  closeDialog('mergeDialog');
  await commitData(data);
}

export {
  deleteCreditMovement,
  deleteParty,
  findOrCreateParty,
  findPartyByName,
  handleCreditSubmit,
  handleMergeSubmit,
  handlePartySubmit,
  openCreditDialog,
  openMergeDialog,
  openPartyDialog,
  renderPartiesList
};
