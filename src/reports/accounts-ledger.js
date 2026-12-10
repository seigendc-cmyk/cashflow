/**
 * Derived double-entry ledger.
 *
 * LedgerFlow records cash movements, debtors and creditors, and fixed
 * assets. This module turns them into a balanced journal so a traditional
 * Profit & Loss account, Balance Sheet and Trial Balance can be produced
 * without changing how data is entered. Statements are on the accrual
 * basis.
 *
 *   Opening bank balance     Dr Bank                Cr Capital introduced
 *   Income entry             Dr Accrued income      Cr Income account     (entry date)
 *   Expense entry            Dr Expense account     Cr Accruals           (entry date)
 *     its paid part          Bank against the accrual account            (paid date)
 *   Debtor invoice           Dr Trade debtors       Cr Income account     (invoice date)
 *   Creditor bill            Dr Expense account     Cr Trade creditors    (invoice date)
 *     settlements            Bank against debtors / creditors            (paid date)
 *   Customer money on account Dr Bank           Cr Customer credits held  (receipt date)
 *     credit used on invoice Dr Customer credits Cr Trade debtors
 *     credit refunded        Dr Customer credits Cr Bank
 *   Supplier advance paid    Dr Advances to suppliers  Cr Bank
 *     advance used on bill   Dr Trade creditors  Cr Advances to suppliers
 *     refund received        Dr Bank             Cr Advances to suppliers
 *   Asset bought for cash    Dr Fixed asset (cost)  Cr Accruals; its payment clears the accrual
 *   Asset on hire purchase   Dr Fixed asset (cost)  Cr HP liability; capital instalments clear it,
 *                            interest and fees are ordinary finance-cost entries
 *   Depreciation             Dr Depreciation        Cr Accumulated depreciation (monthly)
 *   Disposal                 Dr Disposal proceeds, Dr Acc. depreciation, Cr Fixed asset,
 *                            gain or loss balancing; proceeds received clear the receivable
 *
 * Scope decides which entries not yet paid are counted: ACTUAL (paid, part
 * paid and due), COMMITTED (+ approved) or ALL (+ forecast). Debtor and
 * creditor invoices and registered assets always count; they are records.
 */

import { store } from '../core/store.js';
import { accumulatedDepreciationAt } from '../assets/fixed-assets.js';
import { loadProjectDataset } from '../storage/database.js';
import { actualAmount, normalizeEntry, round2 } from '../transactions/lifecycle.js';
import { arapInvoiceDate } from '../projection/views.js';

const STATEMENT_SCOPES = {
  ACTUAL: { label: 'Actual (paid, due and invoiced)', statuses: ['SETTLED', 'PARTIALLY_SETTLED', 'DUE'] },
  COMMITTED: { label: 'Actual + committed', statuses: ['SETTLED', 'PARTIALLY_SETTLED', 'DUE', 'APPROVED'] },
  ALL: { label: 'Actual + committed + forecast', statuses: ['SETTLED', 'PARTIALLY_SETTLED', 'DUE', 'APPROVED', 'FORECAST'] }
};

// System accounts. kind: ASSET | LIABILITY | EQUITY | INCOME | EXPENSE
const SYS = {
  BANK: { id: 'sys_bank', code: '1000', name: 'Cash at bank', kind: 'ASSET', section: 'CURRENT_ASSET' },
  AR: { id: 'sys_ar', code: '1100', name: 'Trade debtors', kind: 'ASSET', section: 'CURRENT_ASSET' },
  ACCR_REC: { id: 'sys_accr_rec', code: '1150', name: 'Accrued income / (receipts in advance)', kind: 'ASSET', section: 'CURRENT_ASSET' },
  SUPP_ADV: { id: 'sys_supp_adv', code: '1160', name: 'Advances to suppliers', kind: 'ASSET', section: 'CURRENT_ASSET' },
  DISP_CLR: { id: 'sys_disp', code: '1180', name: 'Asset disposal proceeds receivable', kind: 'ASSET', section: 'CURRENT_ASSET' },
  ACCDEP: { id: 'sys_accdep', code: '1990', name: 'Accumulated depreciation', kind: 'ASSET', section: 'FIXED_ASSET' },
  AP: { id: 'sys_ap', code: '2100', name: 'Trade creditors', kind: 'LIABILITY', section: 'CURRENT_LIABILITY' },
  CUST_CR: { id: 'sys_cust_cr', code: '2160', name: 'Customer credits held', kind: 'LIABILITY', section: 'CURRENT_LIABILITY' },
  ACCR_PAY: { id: 'sys_accr_pay', code: '2150', name: 'Accruals / (prepayments)', kind: 'LIABILITY', section: 'CURRENT_LIABILITY' },
  HP: { id: 'sys_hp', code: '2300', name: 'Hire purchase liability', kind: 'LIABILITY', section: 'HP' },
  CAPITAL: { id: 'sys_capital', code: '3000', name: 'Capital introduced (opening bank balance)', kind: 'EQUITY', section: 'EQUITY' },
  RETAINED: { id: 'sys_retained', code: '3100', name: 'Retained earnings brought forward', kind: 'EQUITY', section: 'EQUITY' },
  DEP_EXP: { id: 'sys_dep', code: '8000', name: 'Depreciation', kind: 'EXPENSE', section: 'OPEX' },
  GAINLOSS: { id: 'sys_gainloss', code: '8100', name: 'Loss / (gain) on disposal of fixed assets', kind: 'EXPENSE', section: 'OPEX' }
};

const pad2 = n => String(n).padStart(2, '0');
const monthStart = (y, m) => `${y}-${pad2(m + 1)}-01`;

function addMonthsISO(dateStr, months) {
  const [y, m, d] = dateStr.split('-').map(Number);
  const t = new Date(y, m - 1 + months, 1);
  const last = new Date(t.getFullYear(), t.getMonth() + 1, 0).getDate();
  return `${t.getFullYear()}-${pad2(t.getMonth() + 1)}-${pad2(Math.min(d, last))}`;
}

/** Ledger accounts for a dataset: system accounts plus the project's chart. */
function ledgerAccounts(dataset) {
  const map = new Map();
  for (const s of Object.values(SYS)) map.set(s.id, { ...s, system: true });
  const byId = new Map((dataset.accounts || []).map(a => [a.id, a]));
  for (const a of dataset.accounts || []) {
    const group = a.parentId ? byId.get(a.parentId) : (a.level === 1 ? a : null);
    const kind = a.type === 'IN' ? 'INCOME' : a.type === 'OUT' ? 'EXPENSE' : 'ASSET';
    map.set(a.id, {
      id: a.id, code: a.code || '', name: a.name || '', kind, type: a.type,
      section: a.type === 'CAPEX' ? 'FIXED_ASSET' : null,
      groupId: group ? group.id : a.id, groupCode: group ? group.code : a.code, groupName: group ? group.name : a.name
    });
  }
  return map;
}

/**
 * Journal lines { date, acct, dr, cr, ref } for one project dataset, up to
 * and including `untilDate` (depreciation needs an end).
 */
function buildJournal(dataset, scope = 'COMMITTED', untilDate = '9999-12-31') {
  const inScope = new Set((STATEMENT_SCOPES[scope] || STATEMENT_SCOPES.COMMITTED).statuses);
  const accts = ledgerAccounts(dataset);
  const lines = [];
  const post = (date, debitAcct, creditAcct, amount, ref) => {
    const amt = round2(amount);
    if (!date || Math.abs(amt) < 0.005 || date > untilDate) return;
    if (amt < 0) { post(date, creditAcct, debitAcct, -amt, ref); return; }
    lines.push({ date, acct: debitAcct, dr: amt, cr: 0, ref });
    lines.push({ date, acct: creditAcct, dr: 0, cr: amt, ref });
  };

  const project = dataset.project || {};
  post(project.anchorDate || '', SYS.BANK.id, SYS.CAPITAL.id, Number(project.openingBalance) || 0, 'Opening bank balance');
  for (const o of dataset.extraOpenings || []) post(o.date, SYS.BANK.id, SYS.CAPITAL.id, o.amount, 'Opening bank balance');

  const assets = dataset.fixedAssets || [];
  const assetPay = new Map(); // entry id -> 'CASH' | 'HP'
  const disposalTx = new Set();
  const disposalDebtors = new Set();
  for (const a of assets) {
    if (a.linkedTxId) assetPay.set(a.linkedTxId, 'CASH');
    for (const id of a.financing?.capexTxIds || []) assetPay.set(id, 'HP');
    if (a.disposalTxId) disposalTx.add(a.disposalTxId);
    if (a.disposalArapId) disposalDebtors.add(a.disposalArapId);
  }

  for (const raw of dataset.entries || []) {
    const e = normalizeEntry(raw);
    const acc = accts.get(e.accountId);
    const paid = actualAmount(e);
    const paidDate = e.actualDate || e.date || e.periodKey;
    const ref = [e.txRef, e.note].filter(Boolean).join(' ').slice(0, 80);
    if (e.creditId) continue; // cash of a credit movement: posted from the movement below
    if (e.arapId) {
      // Settlement of a debtor or creditor; projected remainders are not cash yet.
      const item = (dataset.arapItems || []).find(i => i.id === e.arapId);
      if (!item || paid <= 0) continue;
      if (item.kind === 'DEBTOR') post(paidDate, SYS.BANK.id, SYS.AR.id, paid, ref);
      else post(paidDate, SYS.AP.id, SYS.BANK.id, paid, ref);
      continue;
    }
    if (assetPay.has(e.id)) {
      if (paid > 0) post(paidDate, assetPay.get(e.id) === 'HP' ? SYS.HP.id : SYS.ACCR_PAY.id, SYS.BANK.id, paid, ref);
      continue;
    }
    if (disposalTx.has(e.id)) {
      if (paid > 0) post(paidDate, SYS.BANK.id, SYS.DISP_CLR.id, paid, ref);
      continue;
    }
    if (!acc || !inScope.has(e.status)) continue;
    const date = e.date || e.periodKey;
    const amount = Number(e.amount) || 0;
    if (acc.kind === 'INCOME') {
      post(date, SYS.ACCR_REC.id, acc.id, amount, ref);
      if (paid > 0) post(paidDate, SYS.BANK.id, SYS.ACCR_REC.id, paid, ref);
    } else {
      // Expenses, and capital spend not registered as an asset (cost, not depreciated)
      post(date, acc.id, SYS.ACCR_PAY.id, amount, ref);
      if (paid > 0) post(paidDate, SYS.ACCR_PAY.id, SYS.BANK.id, paid, ref);
    }
  }

  for (const item of dataset.arapItems || []) {
    const date = arapInvoiceDate(item);
    const total = Number(item.totalAmount) || 0;
    const ref = `${item.kind === 'DEBTOR' ? 'Invoice' : 'Bill'} ${item.partyName || ''}${item.reference ? ' ' + item.reference : ''}`;
    if (item.kind === 'DEBTOR') {
      const credit = disposalDebtors.has(item.id) ? SYS.DISP_CLR.id : (accts.has(item.accountId) ? item.accountId : null);
      if (credit) post(date, SYS.AR.id, credit, total, ref);
    } else if (accts.has(item.accountId)) {
      post(date, item.accountId, SYS.AP.id, total, ref);
    }
  }

  // Customer credit and supplier advances (see the table at the top).
  const partyKind = new Map((dataset.parties || []).map(pt => [pt.id, pt.kind]));
  const partyName = new Map((dataset.parties || []).map(pt => [pt.id, pt.name]));
  for (const c of dataset.partyCredits || []) {
    const kind = partyKind.get(c.partyId);
    if (!kind) continue;
    const amt = Number(c.amount) || 0;
    const ref = `${c.type === 'APPLIED' ? 'Credit used' : c.type === 'REFUND' ? 'Credit refund' : 'On account'} ${partyName.get(c.partyId) || ''}${c.reference ? ' ' + c.reference : ''}`;
    if (kind === 'DEBTOR') {
      if (c.type === 'RECEIPT') post(c.date, SYS.BANK.id, SYS.CUST_CR.id, amt, ref);
      else if (c.type === 'APPLIED') post(c.date, SYS.CUST_CR.id, SYS.AR.id, amt, ref);
      else if (c.type === 'REFUND') post(c.date, SYS.CUST_CR.id, SYS.BANK.id, amt, ref);
    } else {
      if (c.type === 'RECEIPT') post(c.date, SYS.SUPP_ADV.id, SYS.BANK.id, amt, ref);
      else if (c.type === 'APPLIED') post(c.date, SYS.AP.id, SYS.SUPP_ADV.id, amt, ref);
      else if (c.type === 'REFUND') post(c.date, SYS.BANK.id, SYS.SUPP_ADV.id, amt, ref);
    }
  }

  for (const a of assets) {
    if (!a.purchaseDate || !accts.has(a.accountId)) continue;
    const cost = Number(a.cost) || 0;
    const ref = `Asset ${a.name}${a.assetTag ? ' (' + a.assetTag + ')' : ''}`;
    const hp = a.financing && a.financing.type === 'HP';
    post(hp ? (a.financing.startDate || a.purchaseDate) : a.purchaseDate, a.accountId, hp ? SYS.HP.id : SYS.ACCR_PAY.id, cost, ref);
    if (hp) {
      // Capital in the schedule may differ from cost by rounding; the gap is a finance cost.
      const capital = round2(Number(a.financing.price) || cost);
      if (Math.abs(capital - cost) > 0.004) post(a.financing.startDate || a.purchaseDate, SYS.HP.id, financeAccountId(dataset, accts, a), cost - capital, `${ref} HP adjustment`);
    }
    // Monthly depreciation, recognised from the first day of each month
    const [py, pm] = a.purchaseDate.split('-').map(Number);
    const life = Math.max(1, Number(a.usefulLifeMonths) || 1);
    let prev = 0;
    for (let i = 0; i < life + 1; i++) {
      const t = new Date(py, pm - 1 + i, 1);
      const d = i === 0 ? a.purchaseDate : monthStart(t.getFullYear(), t.getMonth());
      if (d > untilDate) break;
      if (a.status === 'DISPOSED' && a.disposalDate && d > a.disposalDate) break;
      const acc = accumulatedDepreciationAt(a, d);
      post(d, SYS.DEP_EXP.id, SYS.ACCDEP.id, acc - prev, `Depreciation ${a.name}`);
      prev = acc;
    }
    if (a.status === 'DISPOSED' && a.disposalDate) {
      const accDep = accumulatedDepreciationAt(a, a.disposalDate);
      const proceeds = Number(a.disposalProceeds) || 0;
      const r = `Disposal ${a.name}`;
      post(a.disposalDate, SYS.DISP_CLR.id, a.accountId, proceeds, r);
      post(a.disposalDate, SYS.ACCDEP.id, a.accountId, accDep, r);
      post(a.disposalDate, SYS.GAINLOSS.id, a.accountId, cost - accDep - proceeds, r); // loss = book value - proceeds; a gain posts the other way
    }
  }
  return { lines, accounts: accts };
}

function financeAccountId(dataset, accts, asset) {
  const id = asset.financing?.financeAccountId;
  if (id && accts.has(id)) return id;
  const fin = (dataset.accounts || []).find(a => a.type === 'OUT' && a.level !== 1 && /interest|financ/i.test(a.name));
  return fin ? fin.id : SYS.GAINLOSS.id;
}

/** Net debit balance per account over lines matching `filter`. */
function balances(lines, filter) {
  const m = new Map();
  for (const l of lines) {
    if (!filter(l)) continue;
    m.set(l.acct, round2((m.get(l.acct) || 0) + l.dr - l.cr));
  }
  return m;
}

const isPL = a => a && (a.kind === 'INCOME' || a.kind === 'EXPENSE');

function plCategory(a) {
  if (a.kind === 'INCOME') return null;
  if (a.system) return 'OPEX';
  const code = String(a.groupCode || a.code || '');
  if (code.startsWith('7') || /financ|interest/i.test(`${a.groupName} ${a.name}`)) return 'FINANCE';
  if (code.startsWith('5')) return 'COST_OF_SALES';
  return 'OPEX';
}

/**
 * Statements for one dataset.
 * Returns { pl, bs, tb, from, to, scope, currency, project }.
 */
function computeStatements(dataset, { from, to, scope = 'COMMITTED' } = {}) {
  const { lines, accounts } = buildJournal(dataset, scope, to);
  const before = balances(lines, l => l.date < from);
  const period = balances(lines, l => l.date >= from && l.date <= to);
  const upTo = balances(lines, l => l.date <= to);
  const acct = id => accounts.get(id);
  const sortByCode = (a, b) => String(a.code).localeCompare(String(b.code));

  // ---- Profit & Loss for [from, to] ----
  const plRows = [...period.entries()].map(([id, bal]) => ({ a: acct(id), bal })).filter(r => isPL(r.a) && Math.abs(r.bal) > 0.004);
  const incomeRows = plRows.filter(r => r.a.kind === 'INCOME').map(r => ({ ...r, amount: -r.bal }));
  const incomeGroups = [...new Set(incomeRows.map(r => r.a.groupCode))].sort();
  const revenueGroup = incomeGroups[0];
  const pick = (rows, pred) => rows.filter(pred).sort((x, y) => sortByCode(x.a, y.a)).map(r => ({ code: r.a.code, name: r.a.name, group: r.a.groupName, amount: round2(r.amount ?? r.bal) }));
  const revenue = pick(incomeRows, r => r.a.groupCode === revenueGroup);
  const otherIncome = pick(incomeRows, r => r.a.groupCode !== revenueGroup);
  const expRows = plRows.filter(r => r.a.kind === 'EXPENSE');
  const costOfSales = pick(expRows, r => plCategory(r.a) === 'COST_OF_SALES');
  const opex = pick(expRows, r => plCategory(r.a) === 'OPEX');
  const finance = pick(expRows, r => plCategory(r.a) === 'FINANCE');
  const sum = rows => round2(rows.reduce((s, r) => s + r.amount, 0));
  const totals = { revenue: sum(revenue), costOfSales: sum(costOfSales), otherIncome: sum(otherIncome), opex: sum(opex), finance: sum(finance) };
  totals.grossProfit = round2(totals.revenue - totals.costOfSales);
  totals.operatingProfit = round2(totals.grossProfit + totals.otherIncome - totals.opex);
  totals.netProfit = round2(totals.operatingProfit - totals.finance);
  const pl = { revenue, costOfSales, otherIncome, opex, finance, totals };

  // ---- Retained earnings brought forward: P&L before `from` ----
  let retainedBF = 0;
  for (const [id, bal] of before) if (isPL(acct(id))) retainedBF = round2(retainedBF - bal);

  // ---- Trial balance as at `to` ----
  const tbRows = [];
  for (const [id, bal] of upTo) {
    const a = acct(id);
    if (!a || isPL(a)) continue;
    if (Math.abs(bal) > 0.004) tbRows.push({ code: a.code, name: a.name, debit: bal > 0 ? bal : 0, credit: bal < 0 ? -bal : 0 });
  }
  for (const [id, bal] of period) {
    const a = acct(id);
    if (!isPL(a) || Math.abs(bal) < 0.005) continue;
    tbRows.push({ code: a.code, name: a.name, debit: bal > 0 ? bal : 0, credit: bal < 0 ? -bal : 0 });
  }
  if (Math.abs(retainedBF) > 0.004) tbRows.push({ code: SYS.RETAINED.code, name: SYS.RETAINED.name, debit: retainedBF < 0 ? -retainedBF : 0, credit: retainedBF > 0 ? retainedBF : 0 });
  tbRows.sort(sortByCode);
  const tb = { rows: tbRows.map(r => ({ ...r, debit: round2(r.debit), credit: round2(r.credit) })) };
  tb.totalDebit = round2(tb.rows.reduce((s, r) => s + r.debit, 0));
  tb.totalCredit = round2(tb.rows.reduce((s, r) => s + r.credit, 0));
  tb.balanced = Math.abs(tb.totalDebit - tb.totalCredit) < 0.01;

  // ---- Balance sheet as at `to` ----
  const bal = id => upTo.get(id) || 0;
  const fixedAssets = [...accounts.values()].filter(a => a.type === 'CAPEX' && Math.abs(bal(a.id)) > 0.004).sort(sortByCode)
    .map(a => ({ code: a.code, name: a.name, amount: round2(bal(a.id)) }));
  const fixedCost = sum(fixedAssets);
  const accDep = round2(-bal(SYS.ACCDEP.id));
  const nbv = round2(fixedCost - accDep);

  // Working-capital accounts sit on whichever side their balance falls.
  const currentAssets = [];
  const currentLiabilities = [];
  for (const k of ['BANK', 'AR', 'ACCR_REC', 'SUPP_ADV', 'DISP_CLR', 'AP', 'CUST_CR', 'ACCR_PAY']) {
    const b = round2(bal(SYS[k].id));
    if (Math.abs(b) < 0.005) continue;
    if (k === 'BANK' && b < 0) currentLiabilities.push({ name: 'Bank overdraft', amount: -b });
    else if (k === 'ACCR_PAY' && b > 0) currentAssets.push({ name: 'Prepayments', amount: b });
    else if (k === 'ACCR_REC' && b < 0) currentLiabilities.push({ name: 'Receipts in advance', amount: -b });
    else if (b > 0) currentAssets.push({ name: SYS[k].name.replace(/ \/ \(.*\)$/, ''), amount: b });
    else currentLiabilities.push({ name: SYS[k].name.replace(/ \/ \(.*\)$/, ''), amount: -b });
  }

  // HP: the part due within 12 months of `to` is a current liability.
  const hpTotal = round2(-bal(SYS.HP.id));
  let hpCurrent = 0;
  if (hpTotal > 0.004) {
    const horizon = addMonthsISO(to, 12);
    const hpIds = new Set((dataset.fixedAssets || []).flatMap(a => a.financing?.capexTxIds || []));
    for (const raw of dataset.entries || []) {
      if (!hpIds.has(raw.id)) continue;
      const e = normalizeEntry(raw);
      if (e.status === 'CANCELLED' || e.status === 'REVERSED') continue;
      const paidBy = e.actualDate && e.actualDate <= to ? actualAmount(e) : 0;
      const open = round2((Number(e.amount) || 0) - paidBy);
      if (open > 0 && (e.date || '') <= horizon) hpCurrent += open;
    }
    hpCurrent = round2(Math.min(hpTotal, hpCurrent));
    if (hpCurrent > 0.004) currentLiabilities.push({ name: 'Hire purchase (due within 12 months)', amount: hpCurrent });
  }
  const hpNonCurrent = round2(Math.max(0, hpTotal - hpCurrent));
  const longTermLiabilities = hpNonCurrent > 0.004 ? [{ name: 'Hire purchase (due after 12 months)', amount: hpNonCurrent }] : [];
  if (hpTotal < -0.004) currentAssets.push({ name: 'Hire purchase overpaid', amount: -hpTotal });

  const totalCA = sum(currentAssets);
  const totalCL = sum(currentLiabilities);
  const netCurrentAssets = round2(totalCA - totalCL);
  const totalLTL = sum(longTermLiabilities);
  const netAssets = round2(nbv + netCurrentAssets - totalLTL);
  const capital = round2(-bal(SYS.CAPITAL.id));
  const equity = [
    { name: 'Capital introduced', amount: capital },
    { name: 'Retained earnings brought forward', amount: retainedBF },
    { name: 'Profit / (loss) for the period', amount: totals.netProfit }
  ];
  const totalEquity = sum(equity);
  const bs = {
    fixedAssets, fixedCost, accDep, nbv, currentAssets, totalCA, currentLiabilities, totalCL, netCurrentAssets,
    longTermLiabilities, totalLTL, netAssets, equity, totalEquity, balanced: Math.abs(netAssets - totalEquity) < 0.01
  };

  return { pl, bs, tb, from, to, scope, journalLines: lines.length };
}

/**
 * Statements for the selected project, or for all projects grouped by currency.
 * projectId: a project id, or 'ALL'. Returns [{ currency, projects: [names], result }].
 */
function statementsFor(projectId, opts) {
  const projects = store.state.projects || [];
  const ids = projectId === 'ALL' ? projects.map(p => p.id) : [projectId || store.state.activeProjectId];
  const groups = new Map();
  for (const id of ids) {
    const ds = loadProjectDataset(id);
    if (!ds) continue;
    const cur = ds.project.currency || store.state.currency || '';
    if (!groups.has(cur)) groups.set(cur, []);
    groups.get(cur).push(ds);
  }
  return [...groups.entries()].map(([currency, sets]) => {
    const merged = mergeDatasets(sets);
    return { currency, projects: sets.map(s => s.project.name), result: computeStatements(merged, opts) };
  });
}

// Combine projects: each project's journal is built separately then summed, by
// mapping its chart accounts onto a shared key (type + code + name).
function mergeDatasets(sets) {
  if (sets.length === 1) return sets[0];
  const accounts = new Map();
  const remap = new Map();
  for (const ds of sets) {
    const byId = new Map((ds.accounts || []).map(a => [a.id, a]));
    for (const a of ds.accounts || []) {
      const parent = a.parentId ? byId.get(a.parentId) : null;
      const key = `${a.type}|${a.code}|${a.name}`;
      const parentKey = parent ? `${parent.type}|${parent.code}|${parent.name}` : null;
      remap.set(`${ds.project.id}:${a.id}`, key);
      if (!accounts.has(key)) accounts.set(key, { ...a, id: key, parentId: parentKey });
    }
  }
  const map = (pid, id) => remap.get(`${pid}:${id}`) || id;
  const entries = [];
  const arapItems = [];
  const fixedAssets = [];
  const parties = [];
  const partyCredits = [];
  let opening = 0;
  const openings = [];
  for (const ds of sets) {
    const pid = ds.project.id;
    const pre = id => id ? `${pid}:${id}` : id;
    entries.push(...(ds.entries || []).map(e => ({ ...e, id: pre(e.id), arapId: pre(e.arapId), creditId: pre(e.creditId), accountId: map(pid, e.accountId) })));
    arapItems.push(...(ds.arapItems || []).map(i => ({ ...i, id: pre(i.id), partyId: pre(i.partyId), accountId: map(pid, i.accountId) })));
    parties.push(...(ds.parties || []).map(pt => ({ ...pt, id: pre(pt.id) })));
    partyCredits.push(...(ds.partyCredits || []).map(c => ({ ...c, id: pre(c.id), partyId: pre(c.partyId), arapId: pre(c.arapId), txId: pre(c.txId) })));
    fixedAssets.push(...(ds.fixedAssets || []).map(a => ({
      ...a, id: pre(a.id), accountId: map(pid, a.accountId), linkedTxId: pre(a.linkedTxId), disposalTxId: pre(a.disposalTxId), disposalArapId: pre(a.disposalArapId),
      financing: a.financing ? { ...a.financing, financeAccountId: map(pid, a.financing.financeAccountId), capexTxIds: (a.financing.capexTxIds || []).map(pre), costTxIds: (a.financing.costTxIds || []).map(pre) } : a.financing
    })));
    opening += Number(ds.project.openingBalance) || 0;
    openings.push({ date: ds.project.anchorDate, amount: Number(ds.project.openingBalance) || 0 });
  }
  // Each project's opening balance on its own start date, as forecast-free settled receipts of capital.
  const anchor = openings.map(o => o.date).filter(Boolean).sort()[0] || '';
  const extra = openings.filter(o => o.date && o.date !== anchor && o.amount);
  const project = { id: 'ALL', name: 'All projects', openingBalance: round2(opening - extra.reduce((s, o) => s + o.amount, 0)), anchorDate: anchor, currency: sets[0].project.currency };
  return { project, accounts: [...accounts.values()], entries, arapItems, fixedAssets, parties, partyCredits, extraOpenings: extra };
}

export { STATEMENT_SCOPES, SYS, buildJournal, computeStatements, ledgerAccounts, mergeDatasets, statementsFor };
