/**
 * Report tabs for the traditional statements (Profit & Loss account,
 * Balance Sheet, Trial Balance) and the CAPEX plans report.
 *
 * The statements have their own filter bar (period, project, scope), as
 * they are always on the accrual basis and can cover several projects.
 */

import { store } from '../core/store.js';
import { escapeHTML, formatCurrency } from '../core/format.js';
import { actualAmount, normalizeEntry, round2, todayISO } from '../transactions/lifecycle.js';
import { STATEMENT_SCOPES, statementsFor } from './accounts-ledger.js';
import { savedCapexPlans, summarizeSavedPlan } from '../assets/capex-planner.js';
import { bookValueAt } from '../assets/fixed-assets.js';

const STATEMENT_TABS = ['PNL', 'BALANCE_SHEET', 'TRIAL_BALANCE'];
const OWN_FILTER_TABS = [...STATEMENT_TABS, 'CAPEX_PLANS'];

function fmtDate(iso) {
  if (!iso) return '';
  const [y, m, d] = iso.split('-').map(Number);
  return new Date(y, m - 1, d).toLocaleDateString(undefined, { day: 'numeric', month: 'short', year: 'numeric' });
}

function statementFilter() {
  const f = store.statementFilter || {};
  const year = todayISO().slice(0, 4);
  const projects = store.state.projects || [];
  const projectId = f.projectId === 'ALL' || projects.some(p => p.id === f.projectId) ? f.projectId : store.state.activeProjectId;
  let from = /^\d{4}-\d{2}-\d{2}$/.test(f.from || '') ? f.from : `${year}-01-01`;
  let to = /^\d{4}-\d{2}-\d{2}$/.test(f.to || '') ? f.to : `${year}-12-31`;
  if (from > to) [from, to] = [to, from];
  const scope = STATEMENT_SCOPES[f.scope] ? f.scope : 'ACTUAL';
  store.statementFilter = { from, to, projectId, scope };
  return store.statementFilter;
}

function setStatementFilter(patch) {
  store.statementFilter = { ...statementFilter(), ...patch };
  if (typeof window.renderFinancialReport === 'function') window.renderFinancialReport();
}

// Quick period choices
function setStatementPeriod(kind) {
  const t = todayISO();
  const y = Number(t.slice(0, 4));
  const m = Number(t.slice(5, 7));
  const last = (yy, mm) => new Date(yy, mm, 0).getDate();
  const p2 = n => String(n).padStart(2, '0');
  let from, to;
  if (kind === 'THIS_MONTH') { from = `${y}-${p2(m)}-01`; to = `${y}-${p2(m)}-${last(y, m)}`; }
  else if (kind === 'LAST_MONTH') { const yy = m === 1 ? y - 1 : y; const mm = m === 1 ? 12 : m - 1; from = `${yy}-${p2(mm)}-01`; to = `${yy}-${p2(mm)}-${last(yy, mm)}`; }
  else if (kind === 'THIS_QUARTER') { const q = Math.floor((m - 1) / 3) * 3 + 1; from = `${y}-${p2(q)}-01`; to = `${y}-${p2(q + 2)}-${last(y, q + 2)}`; }
  else if (kind === 'LAST_YEAR') { from = `${y - 1}-01-01`; to = `${y - 1}-12-31`; }
  else if (kind === 'YEAR_TO_DATE') { from = `${y}-01-01`; to = t; }
  else { from = `${y}-01-01`; to = `${y}-12-31`; }
  setStatementFilter({ from, to });
}

function statementFilterBarHTML(tab) {
  const f = statementFilter();
  const projects = store.state.projects || [];
  const projOpts = projects.map(p => `<option value="${escapeHTML(p.id)}" ${p.id === f.projectId ? 'selected' : ''}>${escapeHTML(p.name)}${p.id === store.state.activeProjectId ? ' (active)' : ''}</option>`).join('');
  const scopeOpts = Object.entries(STATEMENT_SCOPES).map(([k, v]) => `<option value="${k}" ${k === f.scope ? 'selected' : ''}>${escapeHTML(v.label)}</option>`).join('');
  const bs = tab === 'BALANCE_SHEET' || tab === 'TRIAL_BALANCE';
  return `
    <div class="flex flex-wrap items-end gap-3" id="statementFilters">
      <div>
        <label for="stmtFrom" class="label">${bs ? 'Profit period from' : 'From'}</label>
        <input type="date" id="stmtFrom" value="${f.from}" class="field field-sm" onchange="setStatementFilter({ from: this.value })" />
      </div>
      <div>
        <label for="stmtTo" class="label">${bs ? 'As at / to' : 'To'}</label>
        <input type="date" id="stmtTo" value="${f.to}" class="field field-sm" onchange="setStatementFilter({ to: this.value })" />
      </div>
      <div>
        <label for="stmtPeriod" class="label">Quick period</label>
        <select id="stmtPeriod" class="field field-sm" onchange="if (this.value) setStatementPeriod(this.value)">
          <option value="">Choose…</option>
          <option value="THIS_MONTH">This month</option>
          <option value="LAST_MONTH">Last month</option>
          <option value="THIS_QUARTER">This quarter</option>
          <option value="YEAR_TO_DATE">Year to date</option>
          <option value="THIS_YEAR">This calendar year</option>
          <option value="LAST_YEAR">Last calendar year</option>
        </select>
      </div>
      <div>
        <label for="stmtProject" class="label">Project</label>
        <select id="stmtProject" class="field field-sm" onchange="setStatementFilter({ projectId: this.value })">
          ${projOpts}
          <option value="ALL" ${f.projectId === 'ALL' ? 'selected' : ''}>All projects (combined by currency)</option>
        </select>
      </div>
      <div>
        <label for="stmtScope" class="label">Include</label>
        <select id="stmtScope" class="field field-sm" onchange="setStatementFilter({ scope: this.value })">${scopeOpts}</select>
      </div>
    </div>
    <p class="hint mt-2">Accrual basis: income and costs count on the date they were incurred or invoiced, fixed assets are shown at cost less depreciation, and hire purchase is a liability. Your opening bank balance is shown as capital introduced.</p>`;
}

// ---------------------------------------------------------------------------
// Rendering helpers
// ---------------------------------------------------------------------------
const money = v => formatCurrency(round2(v));
const neg = v => (v < -0.004 ? `(${formatCurrency(round2(-v))})` : formatCurrency(round2(v)));

function row(label, amount, { indent = 0, bold = false, rule = false, col = 2, cls = '' } = {}) {
  const cells = [0, 1].map(i => `<td class="px-3 py-1.5 text-right font-mono w-36 ${i === col - 1 ? '' : 'text-transparent'}">${i === col - 1 && amount !== null ? neg(amount) : ''}</td>`).join('');
  return `<tr class="${rule ? 'border-t border-zinc-300' : ''} ${bold ? 'font-semibold text-zinc-900' : 'text-zinc-700'} ${cls}">
    <td class="px-3 py-1.5" style="padding-left:${0.75 + indent}rem">${escapeHTML(label)}</td>${cells}</tr>`;
}
const heading = (label) => `<tr><td colspan="3" class="px-3 pt-4 pb-1 text-2xs font-semibold uppercase tracking-wide text-zinc-500">${escapeHTML(label)}</td></tr>`;

function statementTitle(name, g, f, asAt) {
  const period = asAt ? `as at ${fmtDate(f.to)}` : `for the period ${fmtDate(f.from)} to ${fmtDate(f.to)}`;
  const company = store.appSettings?.company?.companyName || '';
  return `<div class="text-center mb-3">
      ${company ? `<div class="text-sm font-semibold text-zinc-900">${escapeHTML(company)}</div>` : ''}
      <div class="text-base font-bold text-zinc-900">${escapeHTML(name)} ${escapeHTML(period)}</div>
      <div class="text-xs text-zinc-500">${escapeHTML(g.projects.join(', '))} • Currency ${escapeHTML(g.currency || '—')} • ${escapeHTML(STATEMENT_SCOPES[f.scope].label)}</div>
    </div>`;
}

function withCurrency(currency, fn) {
  // formatCurrency uses the active project's currency; show each group in its own.
  const saved = store.state.currency;
  store.state.currency = currency || saved;
  try { return fn(); } finally { store.state.currency = saved; }
}

function pnlHTML(g, f) {
  const { pl } = g.result;
  const t = pl.totals;
  const lines = rows => rows.map(r => row(`${r.code ? r.code + '  ' : ''}${r.name}`, r.amount, { indent: 1, col: 1 })).join('');
  let h = heading('Revenue') + lines(pl.revenue) + row('Total revenue', t.revenue, { bold: true, rule: true });
  if (pl.costOfSales.length) h += heading('Cost of sales') + lines(pl.costOfSales) + row('Total cost of sales', -t.costOfSales, { bold: true, rule: true });
  h += row('Gross profit', t.grossProfit, { bold: true, rule: true, cls: 'bg-zinc-50' });
  if (pl.otherIncome.length) h += heading('Other income') + lines(pl.otherIncome) + row('Total other income', t.otherIncome, { bold: true, rule: true });
  h += heading('Operating expenses') + (pl.opex.length ? lines(pl.opex) : row('None', 0, { indent: 1, col: 1 })) + row('Total operating expenses', -t.opex, { bold: true, rule: true });
  h += row('Operating profit / (loss)', t.operatingProfit, { bold: true, rule: true, cls: 'bg-zinc-50' });
  if (pl.finance.length) h += heading('Finance costs') + lines(pl.finance) + row('Total finance costs', -t.finance, { bold: true, rule: true });
  h += row('Net profit / (loss) for the period', t.netProfit, { bold: true, rule: true, cls: 'bg-indigo-50 text-indigo-900 border-b-2 border-double' });
  return `${statementTitle('Profit & Loss Account', g, f, false)}
    <table class="w-full max-w-3xl mx-auto text-sm" data-statement="PNL"><tbody>${h}</tbody></table>`;
}

function balanceSheetHTML(g, f) {
  const { bs } = g.result;
  let h = heading('Fixed assets');
  h += bs.fixedAssets.map(r => row(`${r.code}  ${r.name}`, r.amount, { indent: 1, col: 1 })).join('') || row('None', 0, { indent: 1, col: 1 });
  h += row('Cost', bs.fixedCost, { indent: 1, col: 1, rule: true });
  h += row('Less accumulated depreciation', -bs.accDep, { indent: 1, col: 1 });
  h += row('Net book value', bs.nbv, { bold: true });
  h += heading('Current assets') + (bs.currentAssets.map(r => row(r.name, r.amount, { indent: 1, col: 1 })).join('') || row('None', 0, { indent: 1, col: 1 }));
  h += row('Total current assets', bs.totalCA, { indent: 1, col: 1, rule: true, bold: true });
  h += heading('Current liabilities (due within one year)') + (bs.currentLiabilities.map(r => row(r.name, r.amount, { indent: 1, col: 1 })).join('') || row('None', 0, { indent: 1, col: 1 }));
  h += row('Total current liabilities', -bs.totalCL, { indent: 1, col: 1, rule: true, bold: true });
  h += row('Net current assets / (liabilities)', bs.netCurrentAssets, { bold: true, rule: true });
  h += row('Total assets less current liabilities', round2(bs.nbv + bs.netCurrentAssets), { bold: true, rule: true, cls: 'bg-zinc-50' });
  if (bs.longTermLiabilities.length) {
    h += heading('Long-term liabilities (due after one year)') + bs.longTermLiabilities.map(r => row(r.name, -r.amount, { indent: 1 })).join('');
  }
  h += row('Net assets', bs.netAssets, { bold: true, rule: true, cls: 'bg-indigo-50 text-indigo-900 border-b-2 border-double' });
  h += heading('Capital and reserves') + bs.equity.map(r => row(r.name, r.amount, { indent: 1, col: 1 })).join('');
  h += row('Total capital and reserves', bs.totalEquity, { bold: true, rule: true, cls: 'bg-indigo-50 text-indigo-900 border-b-2 border-double' });
  const check = bs.balanced
    ? '<p class="text-xs text-emerald-700 text-center mt-2" data-balanced="true">Balanced: net assets equal capital and reserves.</p>'
    : `<p class="text-xs text-rose-700 text-center mt-2" data-balanced="false">Out of balance by ${money(bs.netAssets - bs.totalEquity)}.</p>`;
  return `${statementTitle('Balance Sheet', g, f, true)}
    <table class="w-full max-w-3xl mx-auto text-sm" data-statement="BALANCE_SHEET"><tbody>${h}</tbody></table>${check}
    <p class="hint text-center mt-1">Profit for the period runs from ${escapeHTML(fmtDate(f.from))}; earlier profit is in retained earnings.</p>`;
}

function trialBalanceHTML(g, f) {
  const { tb } = g.result;
  const body = tb.rows.map(r => `<tr class="border-t border-zinc-100">
      <td class="px-3 py-1.5 font-mono text-xs text-zinc-500">${escapeHTML(r.code)}</td>
      <td class="px-3 py-1.5">${escapeHTML(r.name)}</td>
      <td class="px-3 py-1.5 text-right font-mono">${r.debit ? money(r.debit) : ''}</td>
      <td class="px-3 py-1.5 text-right font-mono">${r.credit ? money(r.credit) : ''}</td></tr>`).join('');
  return `${statementTitle('Trial Balance', g, f, true)}
    <table class="w-full max-w-3xl mx-auto text-sm" data-statement="TRIAL_BALANCE">
      <thead class="text-zinc-600 border-b border-zinc-300"><tr>
        <th class="px-3 py-1.5 text-left w-20">Code</th><th class="px-3 py-1.5 text-left">Account</th>
        <th class="px-3 py-1.5 text-right w-36">Debit</th><th class="px-3 py-1.5 text-right w-36">Credit</th></tr></thead>
      <tbody>${body || '<tr><td colspan="4" class="px-3 py-4 text-center text-zinc-500">No balances in this period.</td></tr>'}</tbody>
      <tfoot class="font-semibold border-t-2 border-zinc-400"><tr>
        <td></td><td class="px-3 py-1.5">Totals</td>
        <td class="px-3 py-1.5 text-right font-mono" id="tbTotalDebit">${money(tb.totalDebit)}</td>
        <td class="px-3 py-1.5 text-right font-mono" id="tbTotalCredit">${money(tb.totalCredit)}</td></tr></tfoot>
    </table>
    <p class="text-xs text-center mt-2 ${tb.balanced ? 'text-emerald-700' : 'text-rose-700'}" data-balanced="${tb.balanced}">${tb.balanced ? 'Debits equal credits.' : `Out of balance by ${money(tb.totalDebit - tb.totalCredit)}.`}</p>
    <p class="hint text-center mt-1">Income and expense accounts show ${escapeHTML(fmtDate(f.from))} to ${escapeHTML(fmtDate(f.to))}; balance-sheet accounts are as at ${escapeHTML(fmtDate(f.to))}.</p>`;
}

function renderStatement(tab) {
  const f = statementFilter();
  const groups = statementsFor(f.projectId, f);
  if (!groups.length) return '<p class="text-sm text-zinc-500">No project data to report.</p>';
  const render = tab === 'PNL' ? pnlHTML : tab === 'BALANCE_SHEET' ? balanceSheetHTML : trialBalanceHTML;
  const note = groups.length > 1 ? `<div class="callout text-sm">Projects use ${groups.length} currencies, so there is a separate statement for each currency. Amounts are not converted.</div>` : '';
  return note + groups.map(g => `<section class="py-4 ${groups.length > 1 ? 'border-b border-zinc-200 last:border-0' : ''}" data-currency="${escapeHTML(g.currency)}">${withCurrency(g.currency, () => render(g, f))}</section>`).join('');
}

// ---------------------------------------------------------------------------
// CAPEX plans report
// ---------------------------------------------------------------------------
/** Recorded purchases made with the planner (HP or cash), active project. */
function recordedCapexPurchases() {
  const entries = new Map((store.state.entries || []).map(e => [e.id, normalizeEntry(e)]));
  const today = todayISO();
  const horizon = (() => { const d = new Date(); d.setFullYear(d.getFullYear() + 1); return d.toISOString().slice(0, 10); })();
  return (store.state.fixedAssets || []).filter(a => a.financing?.type === 'HP' || String(a.linkedTxId || '').startsWith('tx_capex_')).map(a => {
    const hp = a.financing?.type === 'HP' ? a.financing : null;
    const ids = hp ? [...(hp.capexTxIds || []), ...(hp.costTxIds || [])] : [a.linkedTxId];
    const capIds = new Set(hp ? hp.capexTxIds || [] : [a.linkedTxId]);
    let capitalPaid = 0, capitalDue = 0, interestPaid = 0, interestDue = 0, dueIn12 = 0;
    const openByDate = new Map();
    for (const id of ids) {
      const e = entries.get(id);
      if (!e || e.status === 'CANCELLED' || e.status === 'REVERSED') continue;
      const paid = actualAmount(e);
      const open = round2(Math.max(0, (Number(e.amount) || 0) - paid));
      if (capIds.has(id)) { capitalPaid += paid; capitalDue += open; } else { interestPaid += paid; interestDue += open; }
      if (open > 0) {
        openByDate.set(e.date, round2((openByDate.get(e.date) || 0) + open));
        if (e.date <= horizon) dueIn12 += open;
      }
    }
    const dates = [...openByDate.keys()].sort();
    const overdue = dates.filter(d => d < today);
    const next = dates.find(d => d >= today) || dates[0] || '';
    return {
      asset: a, hp, capitalPaid: round2(capitalPaid), capitalDue: round2(capitalDue), interestPaid: round2(interestPaid), interestDue: round2(interestDue),
      outstanding: round2(capitalDue + interestDue), dueIn12: round2(dueIn12), paymentsLeft: dates.length, overdue: overdue.length,
      overdueAmount: round2(overdue.reduce((s, d) => s + openByDate.get(d), 0)), nextDate: next, nextAmount: next ? openByDate.get(next) : 0,
      totalCost: hp ? round2(Number(hp.totalCost) || 0) : round2(Number(a.cost) || 0), bookValue: bookValueAt(a, today)
    };
  });
}

function safeCell(o) {
  if (!o) return '<span class="text-zinc-400">—</span>';
  if (o.outside) return '<span class="text-zinc-500">Outside projection</span>';
  if (o.safeNow) return '<span class="badge bg-emerald-100 text-emerald-800">Safe on plan date</span>';
  return o.earliest ? `<span class="text-amber-700">Safe from ${escapeHTML(fmtDate(o.earliest))}</span>` : '<span class="text-rose-700">No safe date</span>';
}

function capexPlansHTML() {
  const saved = savedCapexPlans().map(summarizeSavedPlan);
  const recorded = recordedCapexPurchases();
  const savedRows = saved.map(s => s.error ? `<tr class="border-t border-zinc-100"><td class="px-3 py-2">${escapeHTML(s.rec.name)}</td><td colspan="7" class="px-3 py-2 text-rose-700">${escapeHTML(s.error)}</td><td></td></tr>` : `
      <tr class="border-t border-zinc-100 align-top" data-plan-id="${escapeHTML(s.rec.id)}">
        <td class="px-3 py-2"><div class="font-semibold text-zinc-900">${escapeHTML(s.rec.name)}</div><div class="text-[11px] text-zinc-500">Saved ${escapeHTML(fmtDate(String(s.rec.savedAt).slice(0, 10)))}${s.rec.savedBy ? ' by ' + escapeHTML(s.rec.savedBy) : ''}</div></td>
        <td class="px-3 py-2 font-mono whitespace-nowrap">${escapeHTML(fmtDate(s.plan.date))}</td>
        <td class="px-3 py-2 text-right font-mono">${money(s.plan.price)}</td>
        <td class="px-3 py-2 text-xs">${safeCell(s.cash)}</td>
        <td class="px-3 py-2 text-xs">${s.hire ? `${safeCell(s.hire)}<div class="text-zinc-500 mt-0.5">${money(s.hpUpfront)} upfront, ${s.plan.hp.months} × ${money(s.hpRegular)}</div>` : `<span class="text-rose-700">${escapeHTML(s.hpError || '—')}</span>`}</td>
        <td class="px-3 py-2 text-right font-mono">${s.hpTotal !== null ? money(s.hpTotal) : '—'}</td>
        <td class="px-3 py-2 text-right font-mono ${s.hpExtra > 0 ? 'text-rose-700' : ''}">${s.hpExtra !== null ? money(s.hpExtra) : '—'}</td>
        <td class="px-3 py-2 text-xs text-zinc-700">${s.rec.recorded && (store.state.fixedAssets || []).some(a => a.id === s.rec.recorded.assetId) ? `<span class="badge badge-neutral">Recorded</span><div class="mt-0.5">${s.rec.recorded.kind === 'HP' ? 'Hire purchase' : 'Cash'} from ${escapeHTML(fmtDate(s.rec.recorded.date))}; see below</div>` : s.cash && s.cash.safeNow ? 'Cash is affordable now' : s.hire && s.hire.safeNow ? 'HP is affordable now; cash is not' : (s.cash?.earliest && (!s.hire?.earliest || s.cash.earliest <= s.hire.earliest)) ? 'Wait and pay cash' : s.hire?.earliest ? 'HP becomes safe first' : 'Not affordable yet'}</td>
        <td class="px-3 py-2 text-right whitespace-nowrap no-print">
          <button type="button" class="btn-link text-xs" onclick="openSavedCapexPlan('${escapeHTML(s.rec.id)}')">Open</button>
          <button type="button" class="btn-link text-xs text-rose-700 ml-2" onclick="deleteCapexPlan('${escapeHTML(s.rec.id)}')">Delete</button>
        </td>
      </tr>`).join('');
  const recRows = recorded.map(r => `
      <tr class="border-t border-zinc-100 align-top">
        <td class="px-3 py-2"><div class="font-semibold text-zinc-900">${escapeHTML(r.asset.name)}</div><div class="text-[11px] text-zinc-500">${escapeHTML(r.asset.assetTag || '')} ${r.asset.status === 'DISPOSED' ? '• disposed' : ''}</div></td>
        <td class="px-3 py-2 text-xs">${r.hp ? `Hire purchase<div class="text-zinc-500">${r.hp.months} months, ${Number(r.hp.ratePct) || 0}% ${r.hp.rateType === 'REDUCING' ? 'reducing' : 'flat'}</div>` : 'Cash'}</td>
        <td class="px-3 py-2 text-right font-mono">${money(r.asset.cost)}</td>
        <td class="px-3 py-2 text-right font-mono">${money(r.totalCost)}</td>
        <td class="px-3 py-2 text-right font-mono">${money(r.capitalPaid)}<div class="text-[11px] text-zinc-500">owed ${money(r.capitalDue)}</div></td>
        <td class="px-3 py-2 text-right font-mono">${r.hp ? `${money(r.interestPaid)}<div class="text-[11px] text-zinc-500">to come ${money(r.interestDue)}</div>` : '—'}</td>
        <td class="px-3 py-2 text-xs whitespace-nowrap">${r.nextDate ? `${escapeHTML(fmtDate(r.nextDate))}<div class="font-mono">${money(r.nextAmount)}</div>` : '<span class="text-emerald-700">Paid up</span>'}${r.overdue ? `<div class="text-rose-700">${r.overdue} overdue (${money(r.overdueAmount)})</div>` : ''}</td>
        <td class="px-3 py-2 text-right font-mono">${money(r.dueIn12)}<div class="text-[11px] text-zinc-500">${r.paymentsLeft} payment${r.paymentsLeft === 1 ? '' : 's'} left</div></td>
        <td class="px-3 py-2 text-right font-mono">${money(r.bookValue)}</td>
      </tr>`).join('');
  const tot = k => round2(recorded.reduce((s, r) => s + r[k], 0));
  return `
    <div class="space-y-6" data-report="CAPEX_PLANS">
      <section>
        <h3 class="font-semibold text-zinc-900">Saved plans</h3>
        <p class="hint">Each plan is checked again against today's projection (paid, due and approved items, and your low-cash level). Save plans from Fixed assets › Plan a purchase. Once a plan is recorded its payments are in the projection, so its safety check counts them twice; delete it when you no longer need it.</p>
        <div class="overflow-x-auto mt-2"><table class="w-full text-sm" id="capexSavedPlansTable">
          <thead class="bg-zinc-50 text-zinc-600 text-xs"><tr>
            <th class="px-3 py-2 text-left">Purchase</th><th class="px-3 py-2 text-left">Plan date</th><th class="px-3 py-2 text-right">Cash price</th>
            <th class="px-3 py-2 text-left">Pay cash</th><th class="px-3 py-2 text-left">Hire purchase</th><th class="px-3 py-2 text-right">HP total cost</th>
            <th class="px-3 py-2 text-right">HP extra cost</th><th class="px-3 py-2 text-left">Suggestion</th><th class="px-3 py-2 no-print"></th></tr></thead>
          <tbody>${savedRows || '<tr><td colspan="9" class="px-3 py-4 text-center text-zinc-500">No saved plans for this project.</td></tr>'}</tbody>
        </table></div>
      </section>
      <section>
        <h3 class="font-semibold text-zinc-900">Recorded planner purchases</h3>
        <p class="hint">Assets recorded from the planner, with what has been paid and what is still owed.</p>
        <div class="overflow-x-auto mt-2"><table class="w-full text-sm" id="capexRecordedTable">
          <thead class="bg-zinc-50 text-zinc-600 text-xs"><tr>
            <th class="px-3 py-2 text-left">Asset</th><th class="px-3 py-2 text-left">Financing</th><th class="px-3 py-2 text-right">Cost</th>
            <th class="px-3 py-2 text-right">Total cost</th><th class="px-3 py-2 text-right">Capital paid</th><th class="px-3 py-2 text-right">Interest &amp; fees paid</th>
            <th class="px-3 py-2 text-left">Next payment</th><th class="px-3 py-2 text-right">Due in 12 months</th><th class="px-3 py-2 text-right">Book value today</th></tr></thead>
          <tbody>${recRows || '<tr><td colspan="9" class="px-3 py-4 text-center text-zinc-500">No purchases recorded from the planner yet.</td></tr>'}</tbody>
          ${recorded.length ? `<tfoot class="bg-zinc-50 font-semibold"><tr class="border-t border-zinc-200">
            <td class="px-3 py-2" colspan="4">Totals</td>
            <td class="px-3 py-2 text-right font-mono">${money(tot('capitalPaid'))}<div class="text-[11px] font-normal text-zinc-500">owed ${money(tot('capitalDue'))}</div></td>
            <td class="px-3 py-2 text-right font-mono">${money(tot('interestPaid'))}<div class="text-[11px] font-normal text-zinc-500">to come ${money(tot('interestDue'))}</div></td>
            <td></td><td class="px-3 py-2 text-right font-mono">${money(tot('dueIn12'))}</td><td class="px-3 py-2 text-right font-mono">${money(tot('bookValue'))}</td></tr></tfoot>` : ''}
        </table></div>
      </section>
    </div>`;
}

// ---------------------------------------------------------------------------
// CSV
// ---------------------------------------------------------------------------
const q = v => `"${String(v ?? '').replace(/"/g, '""')}"`;
const n2 = v => round2(Number(v) || 0).toFixed(2);

function statementCSVLines(tab) {
  const f = statementFilter();
  const lines = [];
  if (tab === 'CAPEX_PLANS') {
    lines.push(['Saved plan', 'Recorded', 'Plan date', 'Cash price', 'Cash safe on plan date', 'Cash earliest safe date', 'HP safe on plan date', 'HP earliest safe date', 'HP upfront', 'HP months', 'HP instalment', 'HP total cost', 'HP extra cost'].join(','));
    savedCapexPlans().map(summarizeSavedPlan).filter(s => !s.error).forEach(s => {
      lines.push([q(s.rec.name), s.rec.recorded ? (s.rec.recorded.kind === 'HP' ? 'HP' : 'Cash') : '', s.plan.date, n2(s.plan.price), s.cash?.safeNow ? 'Yes' : 'No', s.cash?.earliest || '', s.hire?.safeNow ? 'Yes' : 'No', s.hire?.earliest || '', n2(s.hpUpfront), s.plan.hp.months, n2(s.hpRegular), n2(s.hpTotal), n2(s.hpExtra)].join(','));
    });
    lines.push('');
    lines.push(['Recorded asset', 'Financing', 'Cost', 'Total cost', 'Capital paid', 'Capital owed', 'Interest & fees paid', 'Interest & fees to come', 'Next payment date', 'Next payment', 'Due in 12 months', 'Payments left', 'Overdue payments', 'Book value today'].join(','));
    recordedCapexPurchases().forEach(r => {
      lines.push([q(r.asset.name), r.hp ? 'HP' : 'Cash', n2(r.asset.cost), n2(r.totalCost), n2(r.capitalPaid), n2(r.capitalDue), n2(r.interestPaid), n2(r.interestDue), r.nextDate, n2(r.nextAmount), n2(r.dueIn12), r.paymentsLeft, r.overdue, n2(r.bookValue)].join(','));
    });
    return lines;
  }
  lines.push(['Basis', 'Accrual'].join(','), ['From', f.from].join(','), ['To', f.to].join(','), ['Include', q(STATEMENT_SCOPES[f.scope].label)].join(','));
  for (const g of statementsFor(f.projectId, f)) {
    const r = g.result;
    lines.push('', ['Currency', g.currency].join(','), ['Projects', q(g.projects.join('; '))].join(','));
    if (tab === 'TRIAL_BALANCE') {
      lines.push(['Code', 'Account', 'Debit', 'Credit'].join(','));
      r.tb.rows.forEach(x => lines.push([q(x.code), q(x.name), n2(x.debit), n2(x.credit)].join(',')));
      lines.push(['', 'Totals', n2(r.tb.totalDebit), n2(r.tb.totalCredit)].join(','));
    } else if (tab === 'PNL') {
      const pl = r.pl;
      const t = pl.totals;
      lines.push(['Section', 'Code', 'Account', 'Amount'].join(','));
      const sec = (name, rows) => rows.forEach(x => lines.push([q(name), q(x.code), q(x.name), n2(x.amount)].join(',')));
      sec('Revenue', pl.revenue); lines.push(['Total revenue', '', '', n2(t.revenue)].join(','));
      sec('Cost of sales', pl.costOfSales); lines.push(['Gross profit', '', '', n2(t.grossProfit)].join(','));
      sec('Other income', pl.otherIncome); sec('Operating expenses', pl.opex);
      lines.push(['Operating profit', '', '', n2(t.operatingProfit)].join(','));
      sec('Finance costs', pl.finance); lines.push(['Net profit', '', '', n2(t.netProfit)].join(','));
    } else {
      const bs = r.bs;
      lines.push(['Section', 'Item', 'Amount'].join(','));
      bs.fixedAssets.forEach(x => lines.push(['Fixed assets at cost', q(`${x.code} ${x.name}`), n2(x.amount)].join(',')));
      lines.push(['Fixed assets', 'Accumulated depreciation', n2(-bs.accDep)].join(','), ['Fixed assets', 'Net book value', n2(bs.nbv)].join(','));
      bs.currentAssets.forEach(x => lines.push(['Current assets', q(x.name), n2(x.amount)].join(',')));
      bs.currentLiabilities.forEach(x => lines.push(['Current liabilities', q(x.name), n2(-x.amount)].join(',')));
      lines.push(['', 'Net current assets', n2(bs.netCurrentAssets)].join(','));
      bs.longTermLiabilities.forEach(x => lines.push(['Long-term liabilities', q(x.name), n2(-x.amount)].join(',')));
      lines.push(['', 'Net assets', n2(bs.netAssets)].join(','));
      bs.equity.forEach(x => lines.push(['Capital and reserves', q(x.name), n2(x.amount)].join(',')));
      lines.push(['', 'Total capital and reserves', n2(bs.totalEquity)].join(','));
    }
  }
  return lines;
}

function renderOwnFilterReport(tab, container) {
  const bar = document.getElementById('statementFilterBar');
  if (bar) {
    bar.classList.toggle('hidden', !STATEMENT_TABS.includes(tab));
    if (STATEMENT_TABS.includes(tab)) bar.innerHTML = statementFilterBarHTML(tab);
  }
  const stamp = document.getElementById('reportViewStamp');
  if (tab === 'CAPEX_PLANS') {
    if (stamp) stamp.textContent = 'Active project • saved plans checked against today\'s projection (actual + committed, cash basis)';
    container.innerHTML = capexPlansHTML();
  } else {
    const f = statementFilter();
    if (stamp) stamp.textContent = `Accrual basis • ${STATEMENT_SCOPES[f.scope].label} • ${f.from} to ${f.to}`;
    container.innerHTML = renderStatement(tab);
  }
}

export {
  OWN_FILTER_TABS,
  STATEMENT_TABS,
  recordedCapexPurchases,
  renderOwnFilterReport,
  setStatementFilter,
  setStatementPeriod,
  statementCSVLines,
  statementFilter
};
