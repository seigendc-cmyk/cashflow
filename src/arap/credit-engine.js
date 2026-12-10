/**
 * Customer & supplier credit engine.
 *
 * Pure functions over plain data: they take { parties, arapItems,
 * partyCredits, entries } and return new data, never changing their input.
 *
 * Credit movements (partyCredits):
 *   RECEIPT  customer: money on account   supplier: advance paid      (has a cash entry)
 *   APPLIED  credit used on invoice arapId                             (no cash)
 *   REFUND   customer: credit paid back   supplier: refund received   (has a cash entry)
 * A cash entry points back to its movement with entry.creditId; the
 * movement points to the entry with txId. That two-way link, and the rules
 * in checkCreditIntegrity, keep every transaction hand-shaked.
 */

import { ageBandDefs } from '../core/age-bands.js';

const r2 = n => Math.round((Number(n) || 0) * 100) / 100;
const defaultId = prefix => `${prefix}_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;

function normalizePartyName(name) {
  return String(name ?? '').trim().replace(/\s+/g, ' ').toLowerCase();
}

/**
 * Gives every debtor/creditor item a partyId. Items whose partyId names an
 * existing party are left alone; the rest are matched by kind + normalised
 * name to an existing party, or grouped into new parties named after the
 * spelling on the most recent item.
 */
function buildPartiesFromItems(arapItems, parties, projectId, newId = () => defaultId('pty')) {
  const outParties = (parties || []).map(p => ({ ...p }));
  const byId = new Set(outParties.map(p => p.id));
  const key = (kind, name) => kind + '|' + normalizePartyName(name);
  const byKey = new Map(outParties.map(p => [key(p.kind, p.name), p]));
  const pending = new Map(); // key -> items needing a new party
  for (const item of arapItems || []) {
    if (item.partyId && byId.has(item.partyId)) continue;
    if (!normalizePartyName(item.partyName)) continue;
    const k = key(item.kind, item.partyName);
    if (byKey.has(k)) continue;
    if (!pending.has(k)) pending.set(k, []);
    pending.get(k).push(item);
  }
  let created = 0;
  for (const [k, items] of pending) {
    const latest = [...items].sort((a, b) => String(b.createdAt || '').localeCompare(String(a.createdAt || '')))[0];
    const party = {
      id: newId(), projectId, kind: latest.kind, name: String(latest.partyName).trim().replace(/\s+/g, ' '),
      phone: '', email: '', address: '', notes: '', createdAt: latest.createdAt || new Date().toISOString()
    };
    outParties.push(party);
    byKey.set(k, party);
    created += 1;
  }
  const outItems = (arapItems || []).map(item => {
    if (item.partyId && byId.has(item.partyId)) return item;
    const party = byKey.get(key(item.kind, item.partyName));
    return party ? { ...item, partyId: party.id } : item;
  });
  return { parties: outParties, arapItems: outItems, created };
}

const PAID_STATUSES = new Set(['SETTLED', 'PARTIALLY_SETTLED']);
const isPayment = (e, arapId) => e.arapId === arapId && !String(e.id).startsWith('arap_proj_') && PAID_STATUSES.has(e.status) && (Number(e.settledAmount) || 0) > 0;
const today = () => { const d = new Date(); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`; };
const maxDate = (a, b) => (String(a || '') > String(b || '') ? a : b) || '';

function rawHeld(partyId, partyCredits) {
  let held = 0;
  for (const c of partyCredits || []) {
    if (c.partyId !== partyId) continue;
    const amt = Number(c.amount) || 0;
    if (c.type === 'RECEIPT') held += amt;
    else if (c.type === 'APPLIED' || c.type === 'REFUND') held -= amt;
  }
  return r2(held);
}

function creditHeld(partyId, partyCredits) {
  return Math.max(0, rawHeld(partyId, partyCredits));
}

function cashPaidOn(arapId, entries) {
  return r2((entries || []).filter(e => isPayment(e, arapId)).reduce((s, e) => s + (Number(e.settledAmount) || 0), 0));
}

function appliedOn(arapId, partyCredits) {
  return r2((partyCredits || []).filter(c => c.type === 'APPLIED' && c.arapId === arapId).reduce((s, c) => s + (Number(c.amount) || 0), 0));
}

const remainingOf = item => r2((Number(item.totalAmount) || 0) - (Number(item.settledAmount) || 0));

function openInvoicesFor(partyId, arapItems) {
  return (arapItems || [])
    .filter(i => i.partyId === partyId && remainingOf(i) > 0.005)
    .sort((a, b) => String(a.dueDate || '').localeCompare(String(b.dueDate || '')) ||
      String(a.invoiceDate || '').localeCompare(String(b.invoiceDate || '')) ||
      String(a.createdAt || '').localeCompare(String(b.createdAt || '')));
}

const copyData = data => ({
  parties: [...(data.parties || [])],
  arapItems: [...(data.arapItems || [])],
  partyCredits: [...(data.partyCredits || [])],
  entries: [...(data.entries || [])]
});

const setSettled = (out, arapId, delta) => {
  out.arapItems = out.arapItems.map(i => i.id === arapId ? { ...i, settledAmount: r2((Number(i.settledAmount) || 0) + delta) } : i);
};

/** Uses the party's credit on its open invoices, oldest due first. */
function autoApplyCredit(data, partyId, newId = () => defaultId('cr')) {
  const out = copyData(data);
  let held = creditHeld(partyId, out.partyCredits);
  if (held <= 0.005) return out;
  const party = out.parties.find(p => p.id === partyId);
  const lastReceipt = out.partyCredits.filter(c => c.partyId === partyId && c.type === 'RECEIPT').reduce((m, c) => maxDate(m, c.date), '');
  for (const item of openInvoicesFor(partyId, out.arapItems)) {
    if (held <= 0.005) break;
    const amt = r2(Math.min(held, remainingOf(item)));
    if (amt <= 0.005) continue;
    out.partyCredits.push({
      id: newId(), projectId: party?.projectId || item.projectId, partyId, type: 'APPLIED',
      date: maxDate(lastReceipt, item.invoiceDate), amount: amt, arapId: item.id, txId: '',
      reference: item.reference || '', notes: '', createdAt: new Date().toISOString()
    });
    setSettled(out, item.id, amt);
    held = r2(held - amt);
  }
  return out;
}

/** Takes credit back off one invoice, newest application first. */
function releaseInvoiceCredit(data, arapId, amount) {
  const out = copyData(data);
  let left = amount === 'ALL' ? Infinity : r2(amount);
  let released = 0;
  for (let i = out.partyCredits.length - 1; i >= 0 && left > 0.005; i--) {
    const c = out.partyCredits[i];
    if (c.type !== 'APPLIED' || c.arapId !== arapId) continue;
    const take = r2(Math.min(left, Number(c.amount) || 0));
    if (take >= (Number(c.amount) || 0) - 0.005) out.partyCredits.splice(i, 1);
    else out.partyCredits[i] = { ...c, amount: r2(c.amount - take) };
    released = r2(released + take);
    left = r2(left - take);
  }
  if (released > 0) setSettled(out, arapId, -released);
  return out;
}

/** Saves a new or edited invoice and keeps its credit in step. */
function onInvoiceSaved(data, item, previous, newId = () => defaultId('cr')) {
  let out = copyData(data);
  const cash = cashPaidOn(item.id, out.entries);
  if ((Number(item.totalAmount) || 0) < cash - 0.005) {
    throw new Error(`This invoice already has ${cash.toFixed(2)} of cash paid on it, so it cannot be lowered below that.`);
  }
  const applied = previous ? appliedOn(item.id, out.partyCredits) : 0;
  const saved = { ...item, settledAmount: r2(cash + applied) };
  out.arapItems = previous ? out.arapItems.map(i => i.id === item.id ? saved : i) : [...out.arapItems, saved];
  if (previous && previous.partyId && previous.partyId !== item.partyId) {
    out = releaseInvoiceCredit(out, item.id, 'ALL');
    out = autoApplyCredit(out, previous.partyId, newId);
  } else {
    const excess = r2(saved.settledAmount - (Number(item.totalAmount) || 0));
    if (excess > 0.005) out = releaseInvoiceCredit(out, item.id, excess);
  }
  return autoApplyCredit(out, item.partyId, newId);
}

/** Deletes an invoice and its payments; its credit goes back on account. */
function onInvoiceDeleted(data, arapId, newId = () => defaultId('cr')) {
  const out = copyData(data);
  const item = out.arapItems.find(i => i.id === arapId);
  out.partyCredits = out.partyCredits.filter(c => !(c.type === 'APPLIED' && c.arapId === arapId));
  out.arapItems = out.arapItems.filter(i => i.id !== arapId);
  out.entries = out.entries.filter(e => e.arapId !== arapId);
  return item?.partyId ? autoApplyCredit(out, item.partyId, newId) : out;
}

/**
 * Deletes a credit movement and its cash entry. If the party's credit would
 * go below zero, credit is taken back off invoices, newest first.
 */
function removeCreditMovement(data, creditId) {
  let out = copyData(data);
  const m = out.partyCredits.find(c => c.id === creditId);
  if (!m) return { data: out, reopened: [] };
  out.partyCredits = out.partyCredits.filter(c => c.id !== creditId);
  out.entries = out.entries.filter(e => e.creditId !== creditId && e.id !== (m.txId || '\u0000'));
  if (m.type === 'APPLIED' && m.arapId) setSettled(out, m.arapId, -(Number(m.amount) || 0));
  const reopened = [];
  while (rawHeld(m.partyId, out.partyCredits) < -0.005) {
    const last = [...out.partyCredits].reverse().find(c => c.partyId === m.partyId && c.type === 'APPLIED');
    if (!last) throw new Error('Refunds already paid out more than the credit that would be left. Delete the refund first.');
    const need = -rawHeld(m.partyId, out.partyCredits);
    out = releaseInvoiceCredit(out, last.arapId, Math.min(need, Number(last.amount) || 0));
    if (!reopened.includes(last.arapId)) reopened.push(last.arapId);
  }
  return { data: out, reopened };
}

/** Joins party fromId into toId (same kind). */
function mergeParties(data, fromId, toId, newId = () => defaultId('cr')) {
  const out = copyData(data);
  const from = out.parties.find(p => p.id === fromId);
  const to = out.parties.find(p => p.id === toId);
  if (!from || !to || fromId === toId) throw new Error('Choose two different entries to merge.');
  if (from.kind !== to.kind) throw new Error('Different kinds: a customer cannot be merged with a supplier.');
  out.arapItems = out.arapItems.map(i => i.partyId === fromId ? { ...i, partyId: toId, partyName: to.name } : i);
  out.partyCredits = out.partyCredits.map(c => c.partyId === fromId ? { ...c, partyId: toId } : c);
  out.parties = out.parties.filter(p => p.id !== fromId);
  return autoApplyCredit(out, toId, newId);
}

const TYPE_ORDER = { INVOICE: 0, PAYMENT: 1, ON_ACCOUNT: 2, APPLIED: 3, REFUND: 4 };
const DEBIT_TYPES = { DEBTOR: new Set(['INVOICE', 'REFUND']), CREDITOR: new Set(['PAYMENT', 'ON_ACCOUNT']) };
const dayNumber = iso => { const [y, m, d] = String(iso).split('-').map(Number); return Date.UTC(y, (m || 1) - 1, d || 1) / 86400000; };

/**
 * Everything on one customer's or supplier's card. Balance is positive when
 * a customer owes you, or when you owe a supplier.
 */
function ledgerCardData(partyId, data, { from = '', to = '', ageEnds = DEFAULT_ENDS } = {}) {
  const end = to || today();
  const party = (data.parties || []).find(p => p.id === partyId) || null;
  const kind = party?.kind || 'DEBTOR';
  const items = (data.arapItems || []).filter(i => i.partyId === partyId);
  const itemIds = new Set(items.map(i => i.id));
  const refOf = new Map(items.map(i => [i.id, i.reference || '']));
  const entryById = new Map((data.entries || []).map(e => [e.id, e]));
  const events = [];
  for (const i of items) events.push({ date: i.invoiceDate || String(i.createdAt || '').slice(0, 10), type: 'INVOICE', reference: i.reference || '', amount: Number(i.totalAmount) || 0, accountId: i.accountId || '', notes: i.notes || '', created: i.createdAt || '' });
  for (const e of data.entries || []) {
    if (!e.arapId || !itemIds.has(e.arapId) || !isPayment(e, e.arapId)) continue;
    events.push({ date: e.actualDate || e.date, type: 'PAYMENT', reference: refOf.get(e.arapId) || e.txRef || '', amount: Number(e.settledAmount) || 0, accountId: e.accountId || '', notes: '', created: e.createdAt || '' });
  }
  for (const c of data.partyCredits || []) {
    if (c.partyId !== partyId) continue;
    const type = c.type === 'RECEIPT' ? 'ON_ACCOUNT' : c.type;
    const cashEntry = c.txId ? entryById.get(c.txId) : null;
    events.push({
      date: c.date, type, reference: c.type === 'APPLIED' ? (refOf.get(c.arapId) || c.reference || '') : (c.reference || ''),
      amount: Number(c.amount) || 0, accountId: cashEntry?.accountId || '', created: c.createdAt || '', creditId: c.id,
      notes: c.type === 'APPLIED' ? `Credit of ${(Number(c.amount) || 0).toFixed(2)} used on ${refOf.get(c.arapId) || 'an invoice'}` : (c.notes || '')
    });
  }
  events.forEach((e, idx) => { e.idx = idx; });
  events.sort((a, b) => String(a.date).localeCompare(String(b.date)) || TYPE_ORDER[a.type] - TYPE_ORDER[b.type] || a.idx - b.idx);
  const debits = DEBIT_TYPES[kind] || DEBIT_TYPES.DEBTOR;
  const sign = kind === 'CREDITOR' ? -1 : 1;
  let balance = 0;
  let opening = 0;
  const lines = [];
  for (const e of events) {
    if (e.date > end) continue;
    const muted = e.type === 'APPLIED';
    const debit = muted ? 0 : (debits.has(e.type) ? e.amount : 0);
    const credit = muted ? 0 : (debits.has(e.type) ? 0 : e.amount);
    balance = r2(balance + sign * (debit - credit));
    if (from && e.date < from) { opening = balance; continue; }
    lines.push({ date: e.date, type: e.type, reference: e.reference, debit: r2(debit), credit: r2(credit), amount: r2(e.amount), balance, accountId: e.accountId, notes: e.notes, muted, creditId: e.creditId || '' });
  }
  const heldAtEnd = creditHeld(partyId, (data.partyCredits || []).filter(c => String(c.date) <= end));
  const defs = ageBandDefsLocal(ageEnds);
  const aged = defs.map(dd => ({ key: dd.key, label: dd.label, amount: 0 }));
  for (const i of items) {
    if ((i.invoiceDate || '') > end) continue;
    const paid = (data.entries || []).filter(e => isPayment(e, i.id) && String(e.actualDate || e.date) <= end).reduce((s, e) => s + (Number(e.settledAmount) || 0), 0);
    const used = (data.partyCredits || []).filter(c => c.type === 'APPLIED' && c.arapId === i.id && String(c.date) <= end).reduce((s, c) => s + (Number(c.amount) || 0), 0);
    const open = r2((Number(i.totalAmount) || 0) - paid - used);
    if (open <= 0.005) continue;
    const days = Math.round(dayNumber(end) - dayNumber(i.dueDate || end));
    const k = defs.findIndex(dd => days <= dd.max);
    aged[k === -1 ? aged.length - 1 : k].amount = r2(aged[k === -1 ? aged.length - 1 : k].amount + open);
  }
  const closing = lines.length ? lines[lines.length - 1].balance : opening;
  return { party, opening, lines, closing, creditHeld: heldAtEnd, aged };
}

/**
 * The hand-shake rules. Returns readable problems; an empty list means every
 * transaction is tied together.
 */
function checkCreditIntegrity(data) {
  const problems = [];
  const parties = new Map((data.parties || []).map(p => [p.id, p]));
  const items = new Map((data.arapItems || []).map(i => [i.id, i]));
  const credits = new Map((data.partyCredits || []).map(c => [c.id, c]));
  const entries = data.entries || [];
  for (const c of data.partyCredits || []) {
    const party = parties.get(c.partyId);
    if (!party) { problems.push(`Credit movement ${c.id} belongs to a missing customer or supplier.`); continue; }
    if (!(Number(c.amount) > 0)) problems.push(`Credit movement ${c.id} has no amount.`);
    if (c.type === 'RECEIPT' || c.type === 'REFUND') {
      const cashFor = entries.filter(e => e.creditId === c.id);
      if (cashFor.length !== 1) problems.push(`Credit movement ${c.id} (${c.type}) has ${cashFor.length} cash entries instead of 1.`);
      else {
        const e = cashFor[0];
        if (c.txId !== e.id) problems.push(`Credit movement ${c.id} does not point to its cash entry ${e.id}.`);
        if (e.status !== 'SETTLED') problems.push(`Credit movement ${c.id} has its cash entry ${e.txRef || e.id} marked ${e.status} instead of settled.`);
        if (Math.abs((Number(e.settledAmount) || 0) - (Number(c.amount) || 0)) > 0.005 || Math.abs((Number(e.amount) || 0) - (Number(c.amount) || 0)) > 0.005) problems.push(`Credit movement ${c.id} and its cash entry have different amounts.`);
        if ((e.actualDate || e.date) !== c.date) problems.push(`Credit movement ${c.id} and its cash entry have different dates.`);
      }
    } else if (c.type === 'APPLIED') {
      const item = items.get(c.arapId);
      if (!item) problems.push(`Credit movement ${c.id} was used on a missing invoice.`);
      else if (item.partyId !== c.partyId) problems.push(`Credit movement ${c.id} was used on ${item.reference || item.id}, which belongs to someone else.`);
    } else problems.push(`Credit movement ${c.id} has an unknown type ${c.type}.`);
  }
  for (const e of entries) {
    if (e.creditId && !credits.has(e.creditId)) problems.push(`Cash entry ${e.id} points to a missing credit movement ${e.creditId}.`);
  }
  for (const i of data.arapItems || []) {
    const name = i.reference || i.id;
    const party = parties.get(i.partyId);
    if (!party) problems.push(`Invoice ${name} has no customer or supplier from the list.`);
    else if (party.kind !== i.kind) problems.push(`Invoice ${name} is filed under the wrong kind of party.`);
    const paid = r2(cashPaidOn(i.id, entries) + appliedOn(i.id, data.partyCredits));
    if (Math.abs(paid - (Number(i.settledAmount) || 0)) > 0.005) problems.push(`Invoice ${name} shows ${(Number(i.settledAmount) || 0).toFixed(2)} paid but its payments and credit add up to ${paid.toFixed(2)}.`);
    if ((Number(i.settledAmount) || 0) > (Number(i.totalAmount) || 0) + 0.005) problems.push(`Invoice ${name} is paid more than its amount.`);
  }
  for (const p of data.parties || []) {
    const held = rawHeld(p.id, data.partyCredits);
    if (held < -0.005) problems.push(`${p.name} has used or refunded more credit than was received.`);
    const card = ledgerCardData(p.id, data, { to: '9999-12-31' });
    const open = r2((data.arapItems || []).filter(i => i.partyId === p.id).reduce((s, i) => s + remainingOf(i), 0));
    if (Math.abs(card.closing - r2(open - Math.max(0, held))) > 0.005) problems.push(`${p.name}'s ledger card closes at ${card.closing.toFixed(2)} but open invoices less credit come to ${r2(open - held).toFixed(2)}.`);
  }
  return problems;
}

const DEFAULT_ENDS = [4, 8];
function ageBandDefsLocal(ends) {
  return ageBandDefs(ends);
}

export {
  appliedOn,
  autoApplyCredit,
  buildPartiesFromItems,
  cashPaidOn,
  checkCreditIntegrity,
  creditHeld,
  ledgerCardData,
  mergeParties,
  normalizePartyName,
  onInvoiceDeleted,
  onInvoiceSaved,
  openInvoicesFor,
  releaseInvoiceCredit,
  removeCreditMovement
};
