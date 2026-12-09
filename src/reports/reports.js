/**
 * Financial and cash/bank reports.
 */

import { store } from '../core/store.js';
import { accumulatedDepreciationAt, assetDisposalGainLoss, bookValueAt, depreciationBetween, lastAllocation, monthlyDepreciation } from '../assets/fixed-assets.js';
import { formatISODate, generatePeriods, parseLocalDate } from '../core/dates.js';
import { getDefaultPrintProfile, populatePrintProfileSelect, printProfileCSS } from '../printing/print-profiles.js';
import { calculateProjection } from '../projection/engine.js';
import { companyPrintHeaderHTML } from '../settings/branding.js';
import { TX_STATUS_META, projectedAmount, round2, showNotice, statusBadgeHTML, todayISO } from '../transactions/lifecycle.js';
import { escapeHTML, formatCurrency, formatGridCurrency } from '../core/format.js';
import { showPage } from '../ui/router.js';
import { getActiveView, isDefaultView, viewLabel, viewLines } from '../projection/views.js';
import { renderViewFilters } from '../ui/view-filter.js';
import { OWN_FILTER_TABS, renderOwnFilterReport, statementCSVLines, statementFilter } from './statements.js';

// =========================================================================
// FINANCIAL REPORTS & CASH / BANK REPORTS ENGINE
// =========================================================================
function openReportsModal(tab = 'CASH_BANK') {
  store.activeReportTab = tab || 'CASH_BANK';
  populatePrintProfileSelect();
  switchReportTab(store.activeReportTab);
  showPage('reports');
}

function closeReportsModal() {
  showPage('dashboard');
}

function switchReportTab(tab) {
  store.activeReportTab = tab;
  const tabs = ['CASH_BANK', 'BANK_LEDGER', 'INCOME_EXP', 'WORKING_CAP', 'FIXED_ASSETS', 'PNL', 'BALANCE_SHEET', 'TRIAL_BALANCE', 'CAPEX_PLANS'];
  tabs.forEach(t => {
    const btn = document.getElementById(`rep-tab-${t}`);
    if (!btn) return;
    btn.setAttribute('aria-selected', String(t === store.activeReportTab));
  });
  renderFinancialReport();
}

// Chronological lines for the ledger report and its CSV, following the view.
function ledgerItems(view = getActiveView()) {
  const neutral = label => `<span class="inline-block px-1.5 py-0.5 rounded text-[10px] font-semibold whitespace-nowrap bg-zinc-100 text-zinc-700">${escapeHTML(label)}</span>`;
  let items;
  if (isDefaultView(view)) {
    items = store.state.entries.filter(e => projectedAmount(e) > 0).map(e => ({
      date: e.date || e.periodKey || '', accountId: e.accountId, statusLabel: (TX_STATUS_META[e.status] || {}).label || '',
      badge: statusBadgeHTML(e.status), txRef: e.txRef || '', note: e.note || '', rating: e.rating || 0, amt: projectedAmount(e)
    }));
  } else {
    items = viewLines(store.state.entries, view).map(l => {
      if (l.entry) {
        const e = l.entry;
        const paid = l.kind === 'paid';
        const label = paid && e.status === 'PARTIALLY_SETTLED' ? 'Paid part' : l.kind === 'open' && e.status === 'PARTIALLY_SETTLED' ? 'Unpaid part' : (TX_STATUS_META[e.status] || {}).label || '';
        return { date: l.date, accountId: l.accountId, statusLabel: label, badge: label === (TX_STATUS_META[e.status] || {}).label ? statusBadgeHTML(e.status) : neutral(label), txRef: e.txRef || '', note: e.note || '', rating: e.rating || 0, amt: l.amount };
      }
      if (l.item) {
        const i = l.item;
        const label = i.kind === 'DEBTOR' ? 'Invoice' : 'Bill';
        const paid = Number(i.settledAmount) || 0;
        const state = paid >= (Number(i.totalAmount) || 0) - 0.005 ? 'paid' : paid > 0 ? `${formatCurrency(paid)} paid` : `due ${i.dueDate}`;
        return { date: l.date, accountId: l.accountId, statusLabel: label, badge: neutral(label), txRef: `${i.kind === 'DEBTOR' ? 'AR' : 'AP'}-${String(i.id).slice(-6).toUpperCase()}`, note: `${i.partyName}${i.reference ? ' (' + i.reference + ')' : ''} • ${state}`, rating: 0, amt: l.amount };
      }
      return { date: l.date, accountId: l.accountId, statusLabel: 'Depreciation', badge: neutral('Depreciation'), txRef: l.asset.assetTag || '', note: `Depreciation — ${l.asset.name}`, rating: 0, amt: l.amount };
    });
  }
  return items.sort((a, b) => (a.date || '').localeCompare(b.date || ''));
}

function renderFinancialReport() {
  const activeProj = store.state.projects.find(p => p.id === store.state.activeProjectId);
  const projLabel = document.getElementById('reportProjectLabel');
  if (projLabel) projLabel.textContent = `${activeProj ? activeProj.name : 'Project'} • ${store.state.currency}`;

  const metaStamp = document.getElementById('reportMetaStamp');
  if (metaStamp) {
    metaStamp.textContent = `Horizon: ${store.state.periodCount} ${store.state.granularity}(s) from ${store.state.anchorDate} • Generated ${new Date().toLocaleDateString()}`;
  }

  const container = document.getElementById('reportContentContainer');
  if (!container) return;

  // Statements and the CAPEX report have their own filters; the shared view filter does not apply.
  const ownFilters = OWN_FILTER_TABS.includes(store.activeReportTab);
  document.querySelector('[data-view-filter="reports"]')?.classList.toggle('hidden', ownFilters);
  if (ownFilters) {
    renderOwnFilterReport(store.activeReportTab, container);
    return;
  }
  document.getElementById('statementFilterBar')?.classList.add('hidden');

  const view = getActiveView();
  const accrual = view.basis === 'ACCRUAL';
  renderViewFilters();
  const viewStamp = document.getElementById('reportViewStamp');
  if (viewStamp) {
    viewStamp.textContent = ['WORKING_CAP', 'FIXED_ASSETS'].includes(store.activeReportTab)
      ? `View: ${viewLabel(view)} (this report lists open items and assets, so the view does not change it)`
      : `View: ${viewLabel(view)}`;
  }
  const projection = calculateProjection(undefined, undefined, undefined, view);
  const { periods, cellTotals, periodSummaries } = projection;

  if (store.activeReportTab === 'CASH_BANK') {
    const totalIn = periodSummaries.reduce((s, p) => s + p.totalIn, 0);
    const totalOpEx = periodSummaries.reduce((s, p) => s + p.totalOpEx, 0);
    const totalCapex = periodSummaries.reduce((s, p) => s + p.totalCapex, 0);
    const totalOut = periodSummaries.reduce((s, p) => s + p.totalOut, 0);
    const netFlow = totalIn - totalOut;
    const closingCash = periodSummaries.length ? periodSummaries[periodSummaries.length - 1].closingBalance : store.state.initialOpeningBalance;
    const avgOutPerPeriod = periodSummaries.length ? totalOut / periodSummaries.length : 0;
    const runwayPeriods = avgOutPerPeriod > 0 ? (closingCash / avgOutPerPeriod).toFixed(1) : '∞';
    const peakUtilization = periodSummaries.reduce((maxU, ps) => {
      if (ps.availablePool <= 0) return ps.totalOut > 0 ? 100 : maxU;
      return Math.max(maxU, (ps.totalOut / ps.availablePool) * 100);
    }, 0);

    container.innerHTML = `
      <div class="space-y-5">
        <div class="flex flex-wrap items-center justify-between gap-2 border-b border-slate-200 pb-3">
          <div>
            <h4 class="text-sm font-bold text-slate-900">Cash &amp; Bank Liquidity Position Statement</h4>
            <p class="text-xs text-slate-500">Period-by-period bank balance movement, liquidity pool utilization &amp; cash coverage</p>
          </div>
          <span class="text-xs font-semibold px-2.5 py-1 rounded-lg bg-slate-100 text-slate-700 border border-slate-200">
            Funding Policy: ${store.state.liquidityMode === 'BROUGHT_FORWARD_ONLY' ? 'Brought Forward Only' : 'Opening + Realised Cash-Ins'}
          </span>
        </div>

        <div class="grid grid-cols-2 sm:grid-cols-5 gap-3">
          <div class="p-3.5 rounded-xl bg-slate-50 border border-slate-200">
            <div class="text-[11px] font-semibold uppercase text-slate-500">Opening Bank</div>
            <div class="text-base font-bold font-mono text-slate-900 mt-1">${formatCurrency(store.state.initialOpeningBalance)}</div>
          </div>
          <div class="p-3.5 rounded-xl bg-emerald-50/70 border border-emerald-200">
            <div class="text-[11px] font-semibold uppercase text-emerald-700">Total Receipts</div>
            <div class="text-base font-bold font-mono text-emerald-700 mt-1">${formatCurrency(totalIn)}</div>
          </div>
          <div class="p-3.5 rounded-xl bg-rose-50/70 border border-rose-200">
            <div class="text-[11px] font-semibold uppercase text-rose-700">Total Disbursements</div>
            <div class="text-base font-bold font-mono text-rose-700 mt-1">${formatCurrency(totalOut)}</div>
          </div>
          <div class="p-3.5 rounded-xl border border-zinc-300 bg-white text-zinc-900">
            <div class="text-[11px] font-semibold uppercase text-slate-400">Closing Bank</div>
            <div class="text-base font-bold font-mono text-emerald-700 mt-1">${formatCurrency(closingCash)}</div>
          </div>
          <div class="p-3.5 rounded-xl bg-teal-50/70 border border-teal-200">
            <div class="text-[11px] font-semibold uppercase text-teal-800">Coverage &amp; Peak Load</div>
            <div class="text-xs font-bold font-mono text-teal-900 mt-1.5">${runwayPeriods} periods • ${peakUtilization.toFixed(0)}% max draw</div>
          </div>
        </div>

        <div class="rounded-xl border border-slate-200 overflow-x-auto">
          <table class="w-full text-left border-collapse text-xs">
            <thead class="bg-zinc-50 text-zinc-600 border-b border-zinc-200">
              <tr>
                <th class="px-3.5 py-2.5 font-semibold">Period</th>
                <th class="px-3.5 py-2.5 font-semibold">Date Window</th>
                <th class="px-3.5 py-2.5 text-right font-semibold">Opening Bank</th>
                <th class="px-3.5 py-2.5 text-right font-semibold">Cash Receipts</th>
                <th class="px-3.5 py-2.5 text-right font-semibold">OpEx Out</th>
                <th class="px-3.5 py-2.5 text-right font-semibold">CAPEX Out</th>
                <th class="px-3.5 py-2.5 text-right font-semibold">Net Movement</th>
                <th class="px-3.5 py-2.5 text-right font-semibold">Available Pool</th>
                <th class="px-3.5 py-2.5 text-right font-semibold">Pool Draw %</th>
                <th class="px-3.5 py-2.5 text-right font-semibold">Closing Bank</th>
              </tr>
            </thead>
            <tbody class="divide-y divide-slate-100">
              ${periodSummaries.map(ps => {
                const net = ps.totalIn - ps.totalOut;
                const drawPct = ps.availablePool > 0 ? Math.min(999, (ps.totalOut / ps.availablePool) * 100) : (ps.totalOut > 0 ? 100 : 0);
                return `
                  <tr class="hover:bg-slate-50">
                    <td class="px-3.5 py-2.5 font-semibold text-slate-900">${escapeHTML(ps.period.label)}</td>
                    <td class="px-3.5 py-2.5 font-mono text-[11px] text-slate-500">${ps.period.startStr} &rarr; ${ps.period.endStr}</td>
                    <td class="px-3.5 py-2.5 text-right font-mono text-slate-700">${formatCurrency(ps.openingBalance)}</td>
                    <td class="px-3.5 py-2.5 text-right font-mono text-emerald-700 font-medium">${formatCurrency(ps.totalIn)}</td>
                    <td class="px-3.5 py-2.5 text-right font-mono text-rose-700">${formatCurrency(ps.totalOpEx)}</td>
                    <td class="px-3.5 py-2.5 text-right font-mono text-amber-700">${formatCurrency(ps.totalCapex)}</td>
                    <td class="px-3.5 py-2.5 text-right font-mono font-semibold ${net >= 0 ? 'text-emerald-700' : 'text-rose-700'}">${formatCurrency(net)}</td>
                    <td class="px-3.5 py-2.5 text-right font-mono text-slate-600">${formatCurrency(ps.availablePool)}</td>
                    <td class="px-3.5 py-2.5 text-right font-mono ${drawPct > 90 ? 'text-rose-600 font-bold' : 'text-slate-600'}">${drawPct.toFixed(1)}%</td>
                    <td class="px-3.5 py-2.5 text-right font-mono font-bold text-slate-900 bg-slate-50/70">${formatCurrency(ps.closingBalance)}</td>
                  </tr>
                `;
              }).join('')}
            </tbody>
            <tfoot class="bg-slate-100 border-t-2 border-slate-300 font-bold text-xs">
              <tr>
                <td colspan="2" class="px-3.5 py-2.5 text-slate-900">HORIZON TOTALS</td>
                <td class="px-3.5 py-2.5 text-right font-mono text-slate-800">${formatCurrency(store.state.initialOpeningBalance)}</td>
                <td class="px-3.5 py-2.5 text-right font-mono text-emerald-700">${formatCurrency(totalIn)}</td>
                <td class="px-3.5 py-2.5 text-right font-mono text-rose-700">${formatCurrency(totalOpEx)}</td>
                <td class="px-3.5 py-2.5 text-right font-mono text-amber-700">${formatCurrency(totalCapex)}</td>
                <td class="px-3.5 py-2.5 text-right font-mono ${netFlow >= 0 ? 'text-emerald-700' : 'text-rose-700'}">${formatCurrency(netFlow)}</td>
                <td class="px-3.5 py-2.5 text-right font-mono text-slate-500">—</td>
                <td class="px-3.5 py-2.5 text-right font-mono text-slate-500">—</td>
                <td class="px-3.5 py-2.5 text-right font-mono text-slate-950">${formatCurrency(closingCash)}</td>
              </tr>
            </tfoot>
          </table>
        </div>
      </div>
    `;
    return;
  }

  if (store.activeReportTab === 'BANK_LEDGER') {
    const accountMap = new Map(store.state.accounts.map(a => [a.id, a]));
    const sortedEntries = ledgerItems(view);

    let runningBank = Number(store.state.initialOpeningBalance) || 0;
    let totalCredits = 0;
    let totalDebits = 0;

    const ledgerRows = sortedEntries.map(e => {
      const acc = accountMap.get(e.accountId);
      const isIn = acc && acc.type === 'IN';
      const amt = e.amt;
      if (isIn) {
        runningBank = Math.round((runningBank + amt) * 100) / 100;
        totalCredits += amt;
      } else {
        runningBank = Math.round((runningBank - amt) * 100) / 100;
        totalDebits += amt;
      }
      const typeBadge = !acc
        ? '<span class="px-2 py-0.5 rounded text-[10px] bg-slate-100 text-slate-600">Unmapped</span>'
        : acc.type === 'IN'
          ? '<span class="px-2 py-0.5 rounded text-[10px] font-semibold bg-emerald-100 text-emerald-800">Receipt</span>'
          : acc.type === 'CAPEX'
            ? '<span class="px-2 py-0.5 rounded text-[10px] font-semibold bg-amber-100 text-amber-800">CAPEX</span>'
            : '<span class="px-2 py-0.5 rounded text-[10px] font-semibold bg-rose-100 text-rose-800">OpEx</span>';

      return `
        <tr class="hover:bg-slate-50">
          <td class="px-3.5 py-2 font-mono text-slate-700 whitespace-nowrap">${escapeHTML(e.date || '')}</td>
          <td class="px-3.5 py-2"><div class="flex flex-wrap gap-1">${typeBadge}${e.badge}</div></td>
          <td class="px-3.5 py-2 text-slate-800">
            ${acc ? `<span class="font-mono font-semibold text-slate-600">${escapeHTML(acc.code)}</span> ${escapeHTML(acc.name)}` : 'Unknown Account'}
          </td>
          <td class="px-3.5 py-2 text-slate-600 max-w-xs truncate" title="${escapeHTML(e.note || '')}">${escapeHTML(e.note || '—')}</td>
          <td class="px-3.5 py-2 text-center font-mono text-amber-500">${e.rating > 0 ? '★'.repeat(e.rating) : '—'}</td>
          <td class="px-3.5 py-2 text-right font-mono text-emerald-700 font-medium">${isIn ? formatCurrency(amt) : '—'}</td>
          <td class="px-3.5 py-2 text-right font-mono text-rose-700 font-medium">${!isIn ? formatCurrency(amt) : '—'}</td>
          <td class="px-3.5 py-2 text-right font-mono font-bold text-slate-900 bg-slate-50/70">${formatCurrency(runningBank)}</td>
        </tr>
      `;
    }).join('');

    container.innerHTML = `
      <div class="space-y-4">
        <div class="flex flex-wrap items-center justify-between gap-2 border-b border-slate-200 pb-3">
          <div>
            <h4 class="text-sm font-bold text-slate-900">${accrual ? 'Accrual Ledger (Chronological, by date incurred)' : 'Cash &amp; Bank Statement Ledger (Chronological Cashbook)'}</h4>
            <p class="text-xs text-slate-500">${isDefaultView(view)
              ? 'Projected cashbook: forecast, approved, due and settled items with running balance. Draft, pending, cancelled and reversed items are excluded.'
              : accrual
                ? 'Income and costs on the date they were incurred or invoiced, with depreciation for registered fixed assets. The running figure is a position, not a bank balance.'
                : 'Items in the selected view with running balance. Paid amounts are dated when they were paid.'}</p>
          </div>
          <div class="text-xs font-mono text-slate-600">
            ${sortedEntries.length} posted/projected item(s)
          </div>
        </div>

        <div class="rounded-xl border border-slate-200 overflow-x-auto">
          <table class="w-full text-left border-collapse text-xs">
            <thead class="bg-zinc-50 text-zinc-600 border-b border-zinc-200">
              <tr>
                <th class="px-3.5 py-2.5 font-semibold">Value Date</th>
                <th class="px-3.5 py-2.5 font-semibold">Class</th>
                <th class="px-3.5 py-2.5 font-semibold">COA Account</th>
                <th class="px-3.5 py-2.5 font-semibold">Narration / Notes</th>
                <th class="px-3.5 py-2.5 text-center font-semibold">Priority</th>
                <th class="px-3.5 py-2.5 text-right font-semibold">${accrual ? 'Income' : 'Cash-In (Dr)'}</th>
                <th class="px-3.5 py-2.5 text-right font-semibold">${accrual ? 'Cost' : 'Cash-Out (Cr)'}</th>
                <th class="px-3.5 py-2.5 text-right font-semibold">${accrual ? 'Running Position' : 'Running Bank Balance'}</th>
              </tr>
            </thead>
            <tbody class="divide-y divide-slate-100">
              <tr class="bg-slate-100/80 font-semibold">
                <td class="px-3.5 py-2 font-mono text-slate-700">${escapeHTML(store.state.anchorDate)}</td>
                <td class="px-3.5 py-2"><span class="px-2 py-0.5 rounded text-[10px] bg-slate-200 text-slate-700">Opening</span></td>
                <td colspan="3" class="px-3.5 py-2 text-slate-800">Opening Cash &amp; Bank Balance Brought Forward</td>
                <td class="px-3.5 py-2 text-right font-mono text-slate-400">—</td>
                <td class="px-3.5 py-2 text-right font-mono text-slate-400">—</td>
                <td class="px-3.5 py-2 text-right font-mono font-bold text-slate-900">${formatCurrency(store.state.initialOpeningBalance)}</td>
              </tr>
              ${ledgerRows || `<tr><td colspan="8" class="px-4 py-8 text-center text-slate-400">No cash or bank transactions recorded in this project yet.</td></tr>`}
            </tbody>
            <tfoot class="bg-slate-100 border-t-2 border-slate-300 font-bold text-xs">
              <tr>
                <td colspan="5" class="px-3.5 py-2.5 text-slate-900">${accrual ? 'CLOSING POSITION (ACCRUAL)' : 'CLOSING CASH / BANK STATEMENT SUMMARY'}</td>
                <td class="px-3.5 py-2.5 text-right font-mono text-emerald-700">${formatCurrency(totalCredits)}</td>
                <td class="px-3.5 py-2.5 text-right font-mono text-rose-700">${formatCurrency(totalDebits)}</td>
                <td class="px-3.5 py-2.5 text-right font-mono text-slate-950">${formatCurrency(runningBank)}</td>
              </tr>
            </tfoot>
          </table>
        </div>
      </div>
    `;
    return;
  }

  if (store.activeReportTab === 'INCOME_EXP') {
    const sumAccountHorizon = (accId) => (cellTotals[accId] || []).reduce((a, b) => a + b, 0);
    const totalIn = periodSummaries.reduce((s, p) => s + p.totalIn, 0);
    const totalOpEx = periodSummaries.reduce((s, p) => s + p.totalOpEx, 0);
    const totalCapex = periodSummaries.reduce((s, p) => s + p.totalCapex, 0);
    const operatingSurplus = totalIn - totalOpEx;
    const netAfterCapex = operatingSurplus - totalCapex;

    const renderCOABlock = (type, label, colorCls) => {
      const groups = store.state.accounts.filter(a => a.type === type && a.level === 1);
      const subs = store.state.accounts.filter(a => a.type === type && a.level === 2);
      const sectionTotal = type === 'IN' ? totalIn : (type === 'OUT' ? totalOpEx : totalCapex);

      let blockHtml = `
        <tr class="${colorCls.headerBg} font-bold text-xs">
          <td colspan="3" class="px-4 py-2.5 ${colorCls.headerText}">${label}</td>
          <td class="px-4 py-2.5 text-right font-mono ${colorCls.headerText}">${formatCurrency(sectionTotal)}</td>
          <td class="px-4 py-2.5 text-right font-mono ${colorCls.headerText}">100.0%</td>
        </tr>
      `;

      groups.forEach(grp => {
        const gTotal = sumAccountHorizon(grp.id);
        const gShare = sectionTotal > 0 ? ((gTotal / sectionTotal) * 100).toFixed(1) : '0.0';
        blockHtml += `
          <tr class="bg-slate-50/90 font-semibold text-xs border-t border-slate-200">
            <td class="px-4 py-2 font-mono text-slate-600">${escapeHTML(grp.code)}</td>
            <td class="px-4 py-2 text-slate-900">${escapeHTML(grp.name)}</td>
            <td class="px-4 py-2 text-[11px] text-slate-500">Level 1 Group</td>
            <td class="px-4 py-2 text-right font-mono text-slate-900">${formatCurrency(gTotal)}</td>
            <td class="px-4 py-2 text-right font-mono text-slate-600">${gShare}%</td>
          </tr>
        `;

        subs.filter(s => s.parentId === grp.id).forEach(sub => {
          const sTotal = sumAccountHorizon(sub.id);
          const sShare = sectionTotal > 0 ? ((sTotal / sectionTotal) * 100).toFixed(1) : '0.0';
          blockHtml += `
            <tr class="text-xs border-t border-slate-100 hover:bg-slate-50/50">
              <td class="px-4 py-1.5 pl-8 font-mono text-slate-500">${escapeHTML(sub.code)}</td>
              <td class="px-4 py-1.5 pl-8 text-slate-700">${escapeHTML(sub.name)}</td>
              <td class="px-4 py-1.5 text-[11px] text-slate-400">Level 2 Account</td>
              <td class="px-4 py-1.5 text-right font-mono text-slate-800">${formatCurrency(sTotal)}</td>
              <td class="px-4 py-1.5 text-right font-mono text-slate-500">${sShare}%</td>
            </tr>
          `;
        });
      });

      return blockHtml;
    };

    container.innerHTML = `
      <div class="space-y-4">
        <div class="border-b border-slate-200 pb-3">
          <h4 class="text-sm font-bold text-slate-900">${accrual ? 'Income &amp; Expenditure Statement — Accrual Basis' : 'Cash Income &amp; Expenditure Statement'} (2-Level COA Summary)</h4>
          <p class="text-xs text-slate-500">Consolidated horizon performance across Operating Revenues, Operating Expenses (OpEx) &amp; Capital Outlays (CAPEX)</p>
        </div>

        <div class="rounded-xl border border-slate-200 overflow-hidden">
          <table class="w-full text-left border-collapse text-xs">
            <thead class="bg-zinc-50 text-zinc-600 border-b border-zinc-200">
              <tr>
                <th class="px-4 py-2.5 font-semibold w-28">COA Code</th>
                <th class="px-4 py-2.5 font-semibold">Account / Category</th>
                <th class="px-4 py-2.5 font-semibold w-32">Hierarchy</th>
                <th class="px-4 py-2.5 text-right font-semibold w-40">Horizon Total</th>
                <th class="px-4 py-2.5 text-right font-semibold w-28">% Share</th>
              </tr>
            </thead>
            <tbody>
              ${renderCOABlock('IN', accrual ? '1. INCOME EARNED (INVOICED OR RECEIVED)' : '1. OPERATING CASH RECEIPTS (REVENUE)', { headerBg: 'bg-emerald-50', headerText: 'text-emerald-900' })}
              ${renderCOABlock('OUT', accrual ? '2. OPERATING COSTS INCURRED (OPEX)' : '2. OPERATING CASH DISBURSEMENTS (OPEX)', { headerBg: 'bg-rose-50', headerText: 'text-rose-900' })}
              <tr class="bg-slate-100 border-y-2 border-slate-300 font-bold text-xs">
                <td colspan="3" class="px-4 py-2.5 text-slate-900">${accrual ? 'NET OPERATING SURPLUS / (DEFICIT) (Income minus OpEx)' : 'NET OPERATING CASH SURPLUS / (DEFICIT) (Receipts minus OpEx)'}</td>
                <td class="px-4 py-2.5 text-right font-mono ${operatingSurplus >= 0 ? 'text-emerald-700' : 'text-rose-700'}">${formatCurrency(operatingSurplus)}</td>
                <td class="px-4 py-2.5 text-right font-mono text-slate-600">${totalIn > 0 ? ((operatingSurplus / totalIn) * 100).toFixed(1) + '%' : '—'}</td>
              </tr>
              ${renderCOABlock('CAPEX', accrual ? '3. DEPRECIATION & UNREGISTERED CAPITAL ITEMS' : '3. CAPITAL EXPENDITURES (CAPEX)', { headerBg: 'bg-amber-50', headerText: 'text-amber-900' })}
              <tr class="bg-zinc-100 text-zinc-900 font-bold text-xs border-t-2 border-zinc-300">
                <td colspan="3" class="px-4 py-3">${accrual ? 'NET SURPLUS / (DEFICIT) AFTER DEPRECIATION' : 'NET CASH GENERATED AFTER CAPEX'}</td>
                <td class="px-4 py-3 text-right font-mono ${netAfterCapex >= 0 ? 'text-emerald-700' : 'text-red-700'}">${formatCurrency(netAfterCapex)}</td>
                <td class="px-4 py-3 text-right font-mono text-slate-400">—</td>
              </tr>
            </tbody>
          </table>
        </div>
      </div>
    `;
    return;
  }

  if (store.activeReportTab === 'FIXED_ASSETS') {
    const assets = store.state.fixedAssets || [];
    const horizonEnd = periods.length ? periods[periods.length - 1].endStr : todayISO();
    const today = todayISO();
    const accMap = new Map(store.state.accounts.map(x => [x.id, x]));
    const perTotals = periods.map(() => 0);
    const depRows = assets.map(a => {
      const vals = periods.map((p, i) => { const v = depreciationBetween(a, p.startStr, p.endStr); perTotals[i] += v; return v; });
      const tot = vals.reduce((x, y) => x + y, 0);
      return `<tr class="hover:bg-slate-50">
        <td class="sticky left-0 bg-white px-3 py-2 whitespace-nowrap">${escapeHTML(a.name)} <span class="font-mono text-[10px] text-slate-500">${escapeHTML(a.assetTag || '')}</span></td>
        ${vals.map(v => `<td class="px-3 py-2 whitespace-nowrap text-right font-mono">${formatGridCurrency(v)}</td>`).join('')}
        <td class="px-3 py-2 whitespace-nowrap text-right font-mono font-semibold bg-slate-50">${formatCurrency(tot)}</td>
      </tr>`;
    }).join('');
    const regRows = assets.map(a => {
      const acc = accMap.get(a.accountId);
      return `<tr class="hover:bg-slate-50">
        <td class="px-3 py-2">${escapeHTML(a.name)} <span class="font-mono text-[10px] text-slate-500">${escapeHTML(a.assetTag || '')}</span></td>
        <td class="px-3 py-2 font-mono whitespace-nowrap">${escapeHTML(a.serialNumber || '—')}</td>
        <td class="px-3 py-2">${escapeHTML(a.status === 'ACTIVE' ? (a.allocatedTo || '—') : (lastAllocation(a)?.to ? lastAllocation(a).to + ' (until disposal)' : '—'))}</td>
        <td class="px-3 py-2">${acc ? escapeHTML(acc.code + ' ' + acc.name) : '—'}</td>
        <td class="px-3 py-2 whitespace-nowrap font-mono">${escapeHTML(a.purchaseDate)}</td>
        <td class="px-3 py-2 whitespace-nowrap text-right font-mono">${formatCurrency(a.cost)}</td>
        <td class="px-3 py-2 whitespace-nowrap text-right font-mono">${formatCurrency(a.residualValue)}</td>
        <td class="px-3 py-2 whitespace-nowrap text-right font-mono">${round2(a.usefulLifeMonths / 12)} yrs</td>
        <td class="px-3 py-2 whitespace-nowrap text-right font-mono text-amber-700">${formatCurrency(accumulatedDepreciationAt(a, today))}</td>
        <td class="px-3 py-2 whitespace-nowrap text-right font-mono text-emerald-700">${formatCurrency(bookValueAt(a, today))}</td>
        <td class="px-3 py-2 whitespace-nowrap text-right font-mono">${formatCurrency(bookValueAt(a, horizonEnd))}</td>
        <td class="px-3 py-2">${a.status === 'DISPOSED' ? `Disposed ${escapeHTML(a.disposalDate)}${a.buyerName ? ` to ${escapeHTML(a.buyerName)}` : ''} for ${formatCurrency(a.disposalProceeds)} (${assetDisposalGainLoss(a) >= 0 ? 'gain' : 'loss'} ${formatCurrency(Math.abs(assetDisposalGainLoss(a)))})` : 'Active'}</td>
      </tr>`;
    }).join('');
    const sumToday = assets.reduce((x, a) => x + bookValueAt(a, today), 0);
    const sumEnd = assets.reduce((x, a) => x + bookValueAt(a, horizonEnd), 0);
    container.innerHTML = `
      <div class="space-y-5 text-xs">
        <div class="flex flex-wrap items-center justify-between gap-2 border-b border-slate-200 pb-3">
          <div>
            <h4 class="text-sm font-bold text-slate-900">Fixed Assets Register &amp; Depreciation Schedule</h4>
            <p class="text-xs text-slate-500">Straight-line monthly depreciation. Non-cash: it does not change the cashflow projection.</p>
          </div>
          <div class="font-mono text-slate-600">Book value today ${formatCurrency(sumToday)} • at horizon end ${formatCurrency(sumEnd)}</div>
        </div>
        <div class="rounded-xl border border-slate-200 overflow-x-auto">
          <table class="w-full text-left border-collapse">
            <thead class="bg-zinc-50 text-zinc-600 border-b border-zinc-200"><tr>
              <th class="px-3 py-2 font-semibold">Asset</th><th class="px-3 py-2 font-semibold">Serial no.</th><th class="px-3 py-2 font-semibold">Allocated to</th><th class="px-3 py-2 font-semibold">CAPEX account</th><th class="px-3 py-2 font-semibold">Purchased</th>
              <th class="px-3 py-2 text-right font-semibold">Cost</th><th class="px-3 py-2 text-right font-semibold">Residual</th><th class="px-3 py-2 text-right font-semibold">Life</th>
              <th class="px-3 py-2 text-right font-semibold">Accum. dep. today</th><th class="px-3 py-2 text-right font-semibold">Book value today</th>
              <th class="px-3 py-2 text-right font-semibold">Book value at ${escapeHTML(horizonEnd)}</th><th class="px-3 py-2 font-semibold">Status</th>
            </tr></thead>
            <tbody class="divide-y divide-slate-100">${regRows || '<tr><td colspan="12" class="px-4 py-8 text-center text-slate-400">No fixed assets recorded in this project.</td></tr>'}</tbody>
          </table>
        </div>
        <div>
          <div class="font-bold text-slate-800 mb-2">Depreciation charge per period</div>
          <div class="rounded-xl border border-slate-200 overflow-x-auto">
            <table class="w-full text-left border-collapse">
              <thead class="bg-slate-100 text-slate-700"><tr>
                <th class="sticky left-0 bg-slate-100 px-3 py-2 font-semibold">Asset</th>
                ${periods.map(p => `<th class="px-3 py-2 text-right font-semibold whitespace-nowrap">${escapeHTML(p.label)}</th>`).join('')}
                <th class="px-3 py-2 text-right font-semibold">Horizon Total</th>
              </tr></thead>
              <tbody class="divide-y divide-slate-100">${depRows || `<tr><td colspan="${periods.length + 2}" class="px-4 py-6 text-center text-slate-400">—</td></tr>`}</tbody>
              <tfoot class="bg-amber-50 font-bold border-t-2 border-amber-200"><tr>
                <td class="sticky left-0 bg-amber-50 px-3 py-2">Total depreciation</td>
                ${perTotals.map(v => `<td class="px-3 py-2 whitespace-nowrap text-right font-mono">${formatGridCurrency(v)}</td>`).join('')}
                <td class="px-3 py-2 whitespace-nowrap text-right font-mono">${formatCurrency(perTotals.reduce((x, y) => x + y, 0))}</td>
              </tr></tfoot>
            </table>
          </div>
        </div>
      </div>
    `;
    return;
  }

  if (store.activeReportTab === 'WORKING_CAP') {
    const today = parseLocalDate(formatISODate(new Date()));
    const computeAgingBuckets = (kind) => {
      const buckets = { current: 0, d1_30: 0, d31_60: 0, d60_plus: 0, totalOpen: 0, count: 0 };
      store.state.arapItems.filter(i => i.kind === kind).forEach(item => {
        const bal = Math.max(0, (Number(item.totalAmount) || 0) - (Number(item.settledAmount) || 0));
        if (bal <= 0.005) return;
        buckets.count += 1;
        buckets.totalOpen += bal;
        const due = parseLocalDate(item.dueDate);
        const diffDays = Math.floor((today - due) / (1000 * 60 * 60 * 24));
        if (diffDays <= 0) buckets.current += bal;
        else if (diffDays <= 30) buckets.d1_30 += bal;
        else if (diffDays <= 60) buckets.d31_60 += bal;
        else buckets.d60_plus += bal;
      });
      return buckets;
    };

    const arAging = computeAgingBuckets('DEBTOR');
    const apAging = computeAgingBuckets('CREDITOR');
    const netWorkingCapital = arAging.totalOpen - apAging.totalOpen;

    container.innerHTML = `
      <div class="space-y-5">
        <div class="border-b border-slate-200 pb-3">
          <h4 class="text-sm font-bold text-slate-900">Working Capital &amp; Debtors / Creditors Aging Schedule</h4>
          <p class="text-xs text-slate-500">Outstanding receivable &amp; payable balances categorized by due-date aging buckets</p>
        </div>

        <div class="grid grid-cols-1 sm:grid-cols-3 gap-3">
          <div class="p-3.5 rounded-xl bg-zinc-50/70 border border-zinc-200">
            <div class="text-[11px] font-semibold uppercase text-zinc-700">Total Open Debtors (AR)</div>
            <div class="text-base font-bold font-mono text-zinc-900 mt-1">${formatCurrency(arAging.totalOpen)} <span class="text-xs font-normal text-zinc-600">(${arAging.count} items)</span></div>
          </div>
          <div class="p-3.5 rounded-xl bg-purple-50/70 border border-purple-200">
            <div class="text-[11px] font-semibold uppercase text-purple-700">Total Open Creditors (AP)</div>
            <div class="text-base font-bold font-mono text-purple-900 mt-1">${formatCurrency(apAging.totalOpen)} <span class="text-xs font-normal text-purple-600">(${apAging.count} items)</span></div>
          </div>
          <div class="p-3.5 rounded-xl border border-zinc-300 bg-white text-zinc-900">
            <div class="text-[11px] font-semibold uppercase text-slate-400">Net AR / AP Position</div>
            <div class="text-base font-bold font-mono ${netWorkingCapital >= 0 ? 'text-emerald-700' : 'text-amber-700'} mt-1">${formatCurrency(netWorkingCapital)}</div>
          </div>
        </div>

        <div class="rounded-xl border border-slate-200 overflow-x-auto">
          <table class="w-full text-left border-collapse text-xs">
            <thead class="bg-zinc-50 text-zinc-600 border-b border-zinc-200">
              <tr>
                <th class="px-4 py-2.5 font-semibold">Ledger Category</th>
                <th class="px-4 py-2.5 text-right font-semibold">Not Yet Due (Current)</th>
                <th class="px-4 py-2.5 text-right font-semibold">1 – 30 Days Overdue</th>
                <th class="px-4 py-2.5 text-right font-semibold">31 – 60 Days Overdue</th>
                <th class="px-4 py-2.5 text-right font-semibold">60+ Days Overdue</th>
                <th class="px-4 py-2.5 text-right font-semibold">Total Outstanding</th>
              </tr>
            </thead>
            <tbody class="divide-y divide-slate-200">
              <tr>
                <td class="px-4 py-3 font-bold text-zinc-800">Debtors (Accounts Receivable)</td>
                <td class="px-4 py-3 text-right font-mono">${formatCurrency(arAging.current)}</td>
                <td class="px-4 py-3 text-right font-mono">${formatCurrency(arAging.d1_30)}</td>
                <td class="px-4 py-3 text-right font-mono text-amber-700">${formatCurrency(arAging.d31_60)}</td>
                <td class="px-4 py-3 text-right font-mono text-rose-700 font-semibold">${formatCurrency(arAging.d60_plus)}</td>
                <td class="px-4 py-3 text-right font-mono font-bold text-zinc-900 bg-zinc-50/40">${formatCurrency(arAging.totalOpen)}</td>
              </tr>
              <tr>
                <td class="px-4 py-3 font-bold text-purple-800">Creditors (Accounts Payable)</td>
                <td class="px-4 py-3 text-right font-mono">${formatCurrency(apAging.current)}</td>
                <td class="px-4 py-3 text-right font-mono">${formatCurrency(apAging.d1_30)}</td>
                <td class="px-4 py-3 text-right font-mono text-amber-700">${formatCurrency(apAging.d31_60)}</td>
                <td class="px-4 py-3 text-right font-mono text-rose-700 font-semibold">${formatCurrency(apAging.d60_plus)}</td>
                <td class="px-4 py-3 text-right font-mono font-bold text-purple-900 bg-purple-50/40">${formatCurrency(apAging.totalOpen)}</td>
              </tr>
            </tbody>
          </table>
        </div>
      </div>
    `;
  }
}

function downloadCSV(lines, filename) {
  const blob = new Blob([lines.join('\n')], { type: 'text/csv;charset=utf-8;' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  URL.revokeObjectURL(url);
}

function exportActiveReportCSV() {
  const activeProj = store.state.projects.find(p => p.id === store.state.activeProjectId);
  const safeProj = (activeProj?.name || 'project').toLowerCase().replace(/[^a-z0-9]+/g, '_');
  if (OWN_FILTER_TABS.includes(store.activeReportTab)) {
    const f = statementFilter();
    const scopeName = store.activeReportTab === 'CAPEX_PLANS' ? safeProj : (f.projectId === 'ALL' ? 'all_projects' : (store.state.projects.find(p => p.id === f.projectId)?.name || 'project').toLowerCase().replace(/[^a-z0-9]+/g, '_'));
    const period = store.activeReportTab === 'CAPEX_PLANS' ? '' : `_${f.from}_${f.to}`;
    downloadCSV(statementCSVLines(store.activeReportTab), `ledgerflow_${scopeName}_${store.activeReportTab.toLowerCase()}${period}.csv`);
    return;
  }
  const view = getActiveView();
  const { cellTotals, periodSummaries } = calculateProjection(undefined, undefined, undefined, view);
  const lines = [];
  lines.push(['View', `"${viewLabel(view)}"`].join(','));

  if (store.activeReportTab === 'CASH_BANK') {
    lines.push(['Period', 'Start Date', 'End Date', 'Opening Bank', 'Cash Receipts', 'OpEx Out', 'CAPEX Out', 'Net Movement', 'Available Pool', 'Closing Bank'].join(','));
    periodSummaries.forEach(ps => {
      const net = ps.totalIn - ps.totalOut;
      lines.push([`"${ps.period.label}"`, ps.period.startStr, ps.period.endStr, ps.openingBalance.toFixed(2), ps.totalIn.toFixed(2), ps.totalOpEx.toFixed(2), ps.totalCapex.toFixed(2), net.toFixed(2), ps.availablePool.toFixed(2), ps.closingBalance.toFixed(2)].join(','));
    });
  } else if (store.activeReportTab === 'BANK_LEDGER') {
    const accountMap = new Map(store.state.accounts.map(a => [a.id, a]));
    const sorted = ledgerItems(view);
    let run = Number(store.state.initialOpeningBalance) || 0;
    lines.push(['Date', 'Type', 'Status', 'Ref', 'COA Code', 'Account Name', 'Notes', 'Rating', 'Cash-In', 'Cash-Out', 'Running Bank Balance'].join(','));
    lines.push([store.state.anchorDate, 'OPENING', '', '', '', 'Opening Bank Balance', '', '', '', '', run.toFixed(2)].join(','));
    sorted.forEach(e => {
      const acc = accountMap.get(e.accountId);
      const isIn = acc && acc.type === 'IN';
      const amt = e.amt;
      run = Math.round((run + (isIn ? amt : -amt)) * 100) / 100;
      lines.push([e.date || '', acc?.type || '', `"${e.statusLabel}"`, e.txRef || '', `"${acc?.code || ''}"`, `"${(acc?.name || '').replace(/"/g, '""')}"`, `"${(e.note || '').replace(/"/g, '""')}"`, e.rating || 0, isIn ? amt.toFixed(2) : '0.00', !isIn ? amt.toFixed(2) : '0.00', run.toFixed(2)].join(','));
    });
  } else if (store.activeReportTab === 'INCOME_EXP') {
    lines.push(['Flow Type', 'Level', 'Code', 'Account Name', 'Horizon Total'].join(','));
    ['IN', 'OUT', 'CAPEX'].forEach(type => {
      store.state.accounts.filter(a => a.type === type).forEach(acc => {
        const tot = (cellTotals[acc.id] || []).reduce((a, b) => a + b, 0);
        lines.push([type, `L${acc.level}`, `"${acc.code}"`, `"${acc.name.replace(/"/g, '""')}"`, tot.toFixed(2)].join(','));
      });
    });
  } else if (store.activeReportTab === 'FIXED_ASSETS') {
    const periodsList = generatePeriods();
    const today = todayISO();
    const q = v => `"${String(v ?? '').replace(/"/g, '""')}"`;
    lines.push(['Asset', 'Tag', 'Serial Number', 'Allocated To', 'Purchase Date', 'Cost', 'Residual Value', 'Useful Life (months)', 'Monthly Depreciation', 'Accum. Depreciation Today', 'Book Value Today', 'Status', 'Disposal Date', 'Disposal Value', 'Bought By', 'Gain/Loss', ...periodsList.map(p => `Dep ${p.label}`)].join(','));
    (store.state.fixedAssets || []).forEach(a => {
      lines.push([q(a.name), q(a.assetTag), q(a.serialNumber), q(a.allocatedTo), a.purchaseDate, Number(a.cost).toFixed(2), Number(a.residualValue).toFixed(2), a.usefulLifeMonths, monthlyDepreciation(a).toFixed(2), accumulatedDepreciationAt(a, today).toFixed(2), bookValueAt(a, today).toFixed(2), a.status, a.disposalDate || '', Number(a.disposalProceeds || 0).toFixed(2), q(a.buyerName), assetDisposalGainLoss(a).toFixed(2), ...periodsList.map(p => depreciationBetween(a, p.startStr, p.endStr).toFixed(2))].join(','));
    });
  } else {
    lines.push(['Kind', 'Party Name', 'Reference', 'Due Date', 'Expected Cash Date', 'Total Amount', 'Settled Amount', 'Open Balance'].join(','));
    store.state.arapItems.forEach(i => {
      const bal = Math.max(0, (Number(i.totalAmount) || 0) - (Number(i.settledAmount) || 0));
      lines.push([i.kind, `"${i.partyName.replace(/"/g, '""')}"`, `"${i.reference || ''}"`, i.dueDate, i.expectedDate, Number(i.totalAmount).toFixed(2), Number(i.settledAmount).toFixed(2), bal.toFixed(2)].join(','));
    });
  }

  downloadCSV(lines, `ledgerflow_${safeProj}_${store.activeReportTab.toLowerCase()}_${String(store.state.currency).toLowerCase()}.csv`);
}

function printActiveReport() {
  const content = document.getElementById('reportPrintableArea')?.innerHTML;
  if (!content) return;
  const activeProj = store.state.projects.find(p => p.id === store.state.activeProjectId);
  const profileId = document.getElementById('printProfileSelect')?.value;
  const profile = store.appSettings.printing.profiles.find(p => p.id === profileId) || getDefaultPrintProfile();
  const win = window.open('', '_blank', 'width=1100,height=800');
  if (!win) {
    showNotice('The print window was blocked. Allow pop-ups for this page and try again.', 'error');
    return;
  }
  const printedBy = store.currentUser ? store.currentUser.name : (store.appSettings.people.operatorName || '');
  // Reuse the styles already generated for this page so printing works offline
  const appStyles = Array.from(document.querySelectorAll('style'))
    .map(el => el.textContent)
    .join('\n')
    .replace(/<\/style/gi, '<\\/style');
  win.document.write(`
    <!DOCTYPE html>
    <html>
    <head>
      <title>${escapeHTML(store.appSettings.company.companyName || 'LedgerFlow')} Report — ${escapeHTML(activeProj?.name || 'Project')}</title>
      <style>${appStyles}</style>
      <style>${printProfileCSS(profile)}</style>
    </head>
    <body class="p-8 bg-white text-slate-900">
      <div class="mb-4 pb-3 border-b border-slate-300 flex justify-between items-start gap-4">
        ${companyPrintHeaderHTML()}
        <div class="text-xs text-slate-500 text-right">
          <div class="font-semibold text-slate-700">Treasury &amp; Financial Report</div>
          <div>${OWN_FILTER_TABS.includes(store.activeReportTab) && store.activeReportTab !== 'CAPEX_PLANS' ? 'Financial statements' : `Project: ${escapeHTML(activeProj?.name || 'Default')} • Currency: ${escapeHTML(store.state.currency)}`}</div>
          <div>${new Date().toLocaleString()}</div>
        </div>
      </div>
      ${content}
      <div class="mt-6 pt-2 border-t border-slate-200 text-[10px] text-slate-500 flex justify-between gap-4">
        <span>${escapeHTML(store.appSettings.printing.footerNote || '')}</span>
        <span>${printedBy ? 'Printed by ' + escapeHTML(printedBy) + ' • ' : ''}Profile: ${escapeHTML(profile?.name || 'Default')}</span>
      </div>
      <script>window.onload = function() { setTimeout(function() { window.print(); }, 400); };<\/script>
    </body>
    </html>
  `);
  win.document.close();
}

export {
  closeReportsModal,
  exportActiveReportCSV,
  openReportsModal,
  printActiveReport,
  renderFinancialReport,
  switchReportTab
};
