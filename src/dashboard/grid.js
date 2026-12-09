/**
 * Main projection grid and dashboard renderer.
 */

import { store } from '../core/store.js';
import { renderAssetRegister } from '../assets/fixed-assets.js';
import { getEntriesForAccountAndPeriod } from './popover.js';
import { calculateProjection } from '../projection/engine.js';
import { renderTxRegister } from '../register/register.js';
import { renderFinancialReport } from '../reports/reports.js';
import { getLowCashThreshold } from '../settings/defaults.js';
import { saveState } from '../storage/database.js';
import { applyAutomaticDueTransitions, calculateCashPosition } from '../transactions/lifecycle.js';
import { currencyOptionsHTML, escapeHTML, formatCurrency, formatGridCurrency, getCurrencySymbol } from '../core/format.js';
import { updateShellContext } from '../ui/shell.js';
import { getActiveView, isDefaultView } from '../projection/views.js';
import { renderViewFilters } from '../ui/view-filter.js';

// =========================================================================
// MAIN SPREADSHEET & DASHBOARD RENDERER
// =========================================================================
function renderApp() {
  if (applyAutomaticDueTransitions()) {
    saveState();
  }
  const view = getActiveView();
  const planningView = isDefaultView(view);
  const projection = calculateProjection(undefined, undefined, undefined, view);
  const { periods, cellTotals, periodSummaries } = projection;
  // Low-cash warnings always follow the planning projection
  const planning = planningView ? projection : calculateProjection();
  renderViewFilters();

  // Sync project dropdown & badge
  const projSelect = document.getElementById('projectSwitcherSelect');
  if (projSelect) {
    projSelect.innerHTML = store.state.projects.map(p =>
      `<option value="${escapeHTML(p.id)}" ${p.id === store.state.activeProjectId ? 'selected' : ''}>${escapeHTML(p.name)}</option>`
    ).join('');
  }
  const activeProj = store.state.projects.find(p => p.id === store.state.activeProjectId);
  const projBadge = document.getElementById('activeProjectBadge');
  if (projBadge) {
    projBadge.textContent = `${activeProj ? activeProj.name : 'this project'} (${store.state.currency})`;
  }
  updateShellContext({ projectName: activeProj ? activeProj.name : '' });
  document.querySelectorAll('[data-currency-label]').forEach(el => { el.textContent = store.state.currency; });
  const headerCurrencySel = document.getElementById('activeCurrencySelect');
  if (headerCurrencySel) {
    if (!headerCurrencySel.options.length) headerCurrencySel.innerHTML = currencyOptionsHTML(store.state.currency);
    headerCurrencySel.value = store.state.currency;
  }

  // Sync toolbar active states
  ['DAY', 'WEEK', 'MONTH', 'YEAR'].forEach(g => {
    const btn = document.getElementById(`gran-${g}`);
    if (!btn) return;
    btn.setAttribute('aria-pressed', String(g === store.state.granularity));
  });

  const modeBF = document.getElementById('mode-BROUGHT_FORWARD_ONLY');
  const modeOP = document.getElementById('mode-OPEN_PLUS_REALISED');
  if (modeBF && modeOP) {
    modeBF.setAttribute('aria-pressed', String(store.state.liquidityMode === 'BROUGHT_FORWARD_ONLY'));
    modeOP.setAttribute('aria-pressed', String(store.state.liquidityMode !== 'BROUGHT_FORWARD_ONLY'));
  }

  const anchorInput = document.getElementById('anchorDateInput');
  if (anchorInput && anchorInput.value !== store.state.anchorDate) anchorInput.value = store.state.anchorDate;

  const countSelect = document.getElementById('periodCountSelect');
  if (countSelect && String(countSelect.value) !== String(store.state.periodCount)) countSelect.value = String(store.state.periodCount);

  const zerosBtn = document.getElementById('toggleZerosBtn');
  if (zerosBtn) {
    zerosBtn.textContent = store.state.showZeros ? 'Zeros shown' : 'Zeros hidden';
    zerosBtn.setAttribute('aria-pressed', String(store.state.showZeros));
  }

  const totalProjectedIn = periodSummaries.reduce((sum, p) => sum + p.totalIn, 0);
  const totalProjectedOpEx = periodSummaries.reduce((sum, p) => sum + p.totalOpEx, 0);
  const totalProjectedCapex = periodSummaries.reduce((sum, p) => sum + p.totalCapex, 0);
  const totalProjectedOut = periodSummaries.reduce((sum, p) => sum + p.totalOut, 0);
  const endingCash = periodSummaries.length
    ? periodSummaries[periodSummaries.length - 1].closingBalance
    : store.state.initialOpeningBalance;

  let lowestSummary = periodSummaries[0] || { closingBalance: store.state.initialOpeningBalance, period: { label: 'Start' } };
  for (const ps of periodSummaries) {
    if (ps.closingBalance < lowestSummary.closingBalance) lowestSummary = ps;
  }

  const openDebtors = store.state.arapItems
    .filter(i => i.kind === 'DEBTOR')
    .reduce((s, i) => s + Math.max(0, (Number(i.totalAmount) || 0) - (Number(i.settledAmount) || 0)), 0);
  const openCreditors = store.state.arapItems
    .filter(i => i.kind === 'CREDITOR')
    .reduce((s, i) => s + Math.max(0, (Number(i.totalAmount) || 0) - (Number(i.settledAmount) || 0)), 0);

  document.getElementById('kpiOpeningCash').textContent = formatCurrency(store.state.initialOpeningBalance);
  document.getElementById('kpiTotalIn').textContent = formatCurrency(totalProjectedIn);
  document.getElementById('kpiTotalOut').textContent = formatCurrency(totalProjectedOpEx);
  document.getElementById('kpiTotalCapex').textContent = formatCurrency(totalProjectedCapex);
  document.getElementById('kpiOpenDebtors').textContent = formatCurrency(openDebtors);
  document.getElementById('kpiOpenCreditors').textContent = formatCurrency(openCreditors);
  document.getElementById('kpiClosingCash').textContent = formatCurrency(endingCash);
  document.getElementById('kpiLowestCash').textContent = `${formatCurrency(lowestSummary.closingBalance)} (${lowestSummary.period.label})`;
  const lowCashLevel = getLowCashThreshold();
  const lowPeriods = lowCashLevel > 0 ? planning.periodSummaries.filter(ps => ps.closingBalance < lowCashLevel) : [];
  const lowBanner = document.getElementById('lowCashBanner');
  if (lowBanner) {
    if (lowPeriods.length) {
      lowBanner.classList.remove('hidden');
      lowBanner.innerHTML = `<b>Low-cash warning:</b> projected closing cash falls below ${formatCurrency(lowCashLevel)} in ${lowPeriods.length} period(s), first in <b>${escapeHTML(lowPeriods[0].period.label)}</b> (${formatCurrency(lowPeriods[0].closingBalance)}).`;
    } else {
      lowBanner.classList.add('hidden');
    }
  }
  const lowKpi = document.getElementById('kpiLowestCash');
  if (lowKpi) lowKpi.className = `stat-value text-base truncate ${lowPeriods.length ? 'text-amber-700' : ''}`;

  const cashPos = calculateCashPosition();
  const setKpi = (id, txt) => { const el = document.getElementById(id); if (el) el.textContent = txt; };
  setKpi('kpiActualCash', formatCurrency(cashPos.actualCash));
  setKpi('kpiActualCashSub', `Opening ${formatCurrency(store.state.initialOpeningBalance)} + ${formatCurrency(cashPos.actualIn)} received − ${formatCurrency(cashPos.actualOut)} paid`);
  setKpi('kpiCommitments', formatCurrency(cashPos.commitmentsOut));
  setKpi('kpiCommitmentsSub', `Approved/due payments not yet paid • ${formatCurrency(cashPos.commitmentsIn)} approved receipts pending`);
  setKpi('kpiAvailableCash', formatCurrency(cashPos.availableCash));
  const availEl = document.getElementById('kpiAvailableCash');
  if (availEl) availEl.className = `stat-value ${cashPos.availableCash < 0 ? 'text-red-700' : ''}`;
  const counts = {};
  store.state.entries.forEach(e => { counts[e.status] = (counts[e.status] || 0) + 1; });
  const awaiting = (counts.DRAFT || 0) + (counts.PENDING_APPROVAL || 0);
  updateShellContext({ registerCount: (counts.PENDING_APPROVAL || 0) + (counts.DUE || 0) });
  setKpi('kpiRegisterSub', `${store.state.entries.length} item(s) • ${counts.PENDING_APPROVAL || 0} pending approval • ${counts.DUE || 0} due${awaiting ? ` • ${awaiting} not in projection` : ''}`);

  const regModalEl = document.getElementById('txRegisterModal');
  if (regModalEl && !regModalEl.classList.contains('hidden')) {
    renderTxRegister();
  }
  renderAssetRegister();

  // Render Table Header
  const thead = document.getElementById('gridTableHead');
  thead.innerHTML = `
    <tr class="bg-zinc-50 text-zinc-600 border-b border-zinc-200 text-xs">
      <th class="sticky left-0 z-30 bg-zinc-50 px-4 py-3 font-semibold min-w-[260px] border-r border-zinc-200">
        Chart of Accounts / Line Item
      </th>
      ${periods.map(p => `
        <th class="px-3 py-2.5 text-right font-semibold min-w-[125px] border-r border-zinc-200">
          <div>${escapeHTML(p.label)}</div>
          <div class="text-[10px] font-mono font-normal text-slate-400">${p.startStr.slice(5)}</div>
        </th>
      `).join('')}
      <th class="px-4 py-3 text-right font-bold min-w-[135px] bg-zinc-200">
        Horizon Total
      </th>
    </tr>
  `;

  // Render Table Body
  const tbody = document.getElementById('gridTableBody');
  let rowsHtml = `
    <tr class="bg-slate-100/90 border-b border-slate-200 font-semibold text-xs">
      <td class="sticky left-0 z-10 bg-slate-100 px-4 py-2.5 text-slate-800 border-r border-slate-200">
        Opening Cash Balance
      </td>
      ${periodSummaries.map((ps, idx) => {
        if (idx === 0) {
          const errCls = store.highlightedViolationCell === 'OPENING_0' ? 'ring-2 ring-rose-500 bg-rose-50' : 'bg-white';
          const openValStr = (!store.state.showZeros && Math.abs(Number(ps.openingBalance)) < 0.005) ? '' : Number(ps.openingBalance).toFixed(2);
          return `
            <td class="px-2 py-1.5 text-right border-r border-slate-200">
              <input type="number" step="0.01" min="0"
                value="${openValStr}"
                placeholder="—"
                onchange="handleOpeningBalanceCommit(this)"
                onkeydown="if(event.key==='Enter'){this.blur();}"
                aria-label="Period 1 Opening Balance"
                class="field field-sm w-full font-mono" />
            </td>
          `;
        }
        return `
          <td class="px-3 py-2.5 text-right font-mono text-slate-700 border-r border-slate-200">
            ${formatGridCurrency(ps.openingBalance)}
          </td>
        `;
      }).join('')}
      <td class="px-4 py-2.5 text-right font-mono text-slate-700 bg-slate-200/60">
        ${formatGridCurrency(store.state.initialOpeningBalance)}
      </td>
    </tr>
  `;

  const renderTwoLevelSection = (type, sectionTitle, theme) => {
    const level1Groups = store.state.accounts.filter(a => a.type === type && a.level === 1);
    const level2Accounts = store.state.accounts.filter(a => a.type === type && a.level === 2);
    const ungroupedLevel2 = level2Accounts.filter(a => !a.parentId || !level1Groups.some(g => g.id === a.parentId));

    let html = `
      <tr class="${theme.sectionBg} border-b ${theme.sectionBorder} text-xs">
        <td colspan="${periods.length + 2}" class="sticky left-0 z-10 px-4 py-2">
          <button type="button" onclick="toggleSection('${type}')" class="flex items-center gap-2 font-bold ${theme.sectionText} cursor-pointer">
            <span>${store.state.sectionsExpanded[type] ? '▼' : '▶'}</span>
            <span>${sectionTitle}</span>
            <span class="text-[11px] font-normal ${theme.sectionSubText}">(${level1Groups.length} groups, ${level2Accounts.length} sub-accounts)</span>
          </button>
        </td>
      </tr>
    `;

    if (!store.state.sectionsExpanded[type]) return html;

    const renderSubAccountRow = (acc, indented = true) => {
      const rowVals = cellTotals[acc.id] || new Array(periods.length).fill(0);
      const rowTotal = rowVals.reduce((a, b) => a + b, 0);
      return `
        <tr class="${theme.rowHover} border-b border-slate-100 text-xs">
          <td class="sticky left-0 z-10 bg-white px-4 py-2 border-r border-slate-200">
            <div class="flex items-center justify-between gap-2 ${indented ? 'pl-5 border-l-2 ' + theme.treeLine : ''}">
              <div class="truncate">
                <span class="font-mono text-[11px] ${theme.codeText} font-semibold mr-1.5">${escapeHTML(acc.code)}</span>
                <span class="font-medium text-slate-800">${escapeHTML(acc.name)}</span>
              </div>
              <span class="text-[10px] font-mono px-1.5 py-0.5 rounded bg-slate-100 text-slate-500 shrink-0">L2</span>
            </div>
          </td>
          ${rowVals.map((val, pIdx) => {
            const cellKey = `${acc.id}_${pIdx}`;
            const isBlockedCell = store.highlightedViolationCell === cellKey;
            const cellEntries = getEntriesForAccountAndPeriod(acc.id, periods[pIdx]);
            const hasNote = cellEntries.some(e => e.note && e.note.trim() !== '');
            const maxRating = cellEntries.reduce((m, e) => Math.max(m, Number(e.rating) || 0), 0);
            const hasSettled = cellEntries.some(e => e.status === 'SETTLED' || e.status === 'PARTIALLY_SETTLED');
            const hasCommitted = cellEntries.some(e => e.status === 'APPROVED' || e.status === 'DUE');
            const hasExcluded = cellEntries.some(e => e.status === 'DRAFT' || e.status === 'PENDING_APPROVAL');
            const statusDots = `${hasSettled ? '<span class="w-1.5 h-1.5 rounded-full bg-emerald-500 inline-block" title="Contains settled cash"></span>' : ''}${hasCommitted ? '<span class="w-1.5 h-1.5 rounded-full bg-indigo-500 inline-block" title="Contains approved/due commitments"></span>' : ''}${hasExcluded ? '<span class="w-1.5 h-1.5 rounded-full border border-slate-400 inline-block" title="Contains draft/pending items not in the projection"></span>' : ''}`;
            const hasMeta = cellEntries.length > 0 && (hasNote || maxRating > 0 || statusDots !== '');
            const cellValStr = (!store.state.showZeros && Math.abs(Number(val)) < 0.005) ? '' : Number(val).toFixed(2);
            return `
              <td class="px-2 py-1 text-right border-r border-slate-100 relative group"
                  onmouseenter="handleCellMouseEnter(event, '${acc.id}', ${pIdx})"
                  onmouseleave="scheduleHideTxPopover()">
                <div class="relative flex items-center">
                  ${hasMeta ? `
                    <span class="pointer-events-none absolute left-1.5 flex items-center gap-0.5 text-[9px] leading-none">
                      ${maxRating > 0 ? `<span class="text-amber-500 font-bold">★${maxRating}</span>` : ''}
                      ${hasNote ? `<span class="w-1.5 h-1.5 rounded-full bg-sky-500 inline-block"></span>` : ''}
                      ${statusDots}
                    </span>
                  ` : ''}
                  <input type="number" step="0.01" min="0" ${planningView ? '' : 'readonly tabindex="-1" title="Switch to the planning view (Actual + committed + forecast, cash basis) to edit"'}
                    value="${cellValStr}"
                    onchange="handleCellCommit('${acc.id}', ${pIdx}, this)"
                    onkeydown="if(event.key==='Enter'){this.blur();}"
                    aria-label="${escapeHTML(acc.name)} ${escapeHTML(periods[pIdx].label)}"
                    class="w-full text-right font-mono text-xs ${theme.inputText} bg-transparent hover:bg-white focus:bg-white ${hasMeta ? 'pl-11' : 'px-2'} pr-2 py-1 rounded border ${isBlockedCell ? 'border-rose-500 ring-2 ring-rose-400 bg-rose-50' : 'border-transparent hover:border-slate-300 ' + theme.inputFocus} focus:outline-none" />
                </div>
              </td>
            `;
          }).join('')}
          <td class="px-4 py-2 text-right font-mono font-semibold ${theme.totalCellText} bg-slate-50/70">
            ${formatGridCurrency(rowTotal)}
          </td>
        </tr>
      `;
    };

    level1Groups.forEach(grp => {
      const children = level2Accounts.filter(a => a.parentId === grp.id);
      const grpVals = cellTotals[grp.id] || new Array(periods.length).fill(0);
      const grpTotal = grpVals.reduce((a, b) => a + b, 0);
      const isCollapsed = !!store.state.collapsedGroups[grp.id];

      html += `
        <tr class="${theme.groupBg} border-b border-slate-200 text-xs font-semibold">
          <td class="sticky left-0 z-10 ${theme.groupBg} px-4 py-2 border-r border-slate-200">
            <div class="flex items-center justify-between gap-2">
              <button type="button" onclick="toggleGroupCollapse('${grp.id}')" class="flex items-center gap-1.5 text-left ${theme.groupText} cursor-pointer">
                <span class="text-[10px] w-3">${isCollapsed ? '▶' : '▼'}</span>
                <span class="font-mono text-[11px] opacity-80">${escapeHTML(grp.code)}</span>
                <span>${escapeHTML(grp.name)}</span>
              </button>
              <span class="text-[10px] font-mono px-1.5 py-0.5 rounded ${theme.groupBadge}">L1 • ${children.length}</span>
            </div>
          </td>
          ${grpVals.map(v => `
            <td class="px-3 py-2 text-right font-mono ${theme.groupText} border-r border-slate-200/80">
              ${formatGridCurrency(v)}
            </td>
          `).join('')}
          <td class="px-4 py-2 text-right font-mono font-bold ${theme.groupText} ${theme.groupTotalBg}">
            ${formatGridCurrency(grpTotal)}
          </td>
        </tr>
      `;

      if (!isCollapsed) {
        children.forEach(child => {
          html += renderSubAccountRow(child, true);
        });
      }
    });

    ungroupedLevel2.forEach(acc => {
      html += renderSubAccountRow(acc, false);
    });

    return html;
  };

  // 2. CASH-IN SECTION (2-LEVEL)
  rowsHtml += renderTwoLevelSection('IN', 'CASH-INS (REVENUES & RECEIPTS)', {
    sectionBg: 'bg-emerald-50/90',
    sectionBorder: 'border-emerald-200',
    sectionText: 'text-emerald-900',
    sectionSubText: 'text-emerald-700',
    groupBg: 'bg-emerald-50/50',
    groupText: 'text-emerald-950',
    groupBadge: 'bg-emerald-100 text-emerald-800',
    groupTotalBg: 'bg-emerald-100/60',
    treeLine: 'border-emerald-300',
    rowHover: 'hover:bg-emerald-50/30',
    codeText: 'text-emerald-700',
    inputText: 'text-emerald-900',
    inputFocus: 'focus:border-emerald-500',
    totalCellText: 'text-emerald-800'
  });

  rowsHtml += `
    <tr class="bg-emerald-100/75 border-y border-emerald-200 font-bold text-xs text-emerald-950">
      <td class="sticky left-0 z-10 bg-emerald-100 px-4 py-2 border-r border-emerald-200">Total Cash-Ins</td>
      ${periodSummaries.map(ps => `
        <td class="px-3 py-2 text-right font-mono border-r border-emerald-200">
          ${formatGridCurrency(ps.totalIn)}
        </td>
      `).join('')}
      <td class="px-4 py-2 text-right font-mono bg-emerald-200/60">${formatGridCurrency(totalProjectedIn)}</td>
    </tr>
  `;

  // 3. OPEX CASH-OUT SECTION (2-LEVEL)
  rowsHtml += renderTwoLevelSection('OUT', 'OPERATING CASH-OUTS (OPEX)', {
    sectionBg: 'bg-rose-50/90',
    sectionBorder: 'border-rose-200',
    sectionText: 'text-rose-900',
    sectionSubText: 'text-rose-700',
    groupBg: 'bg-rose-50/50',
    groupText: 'text-rose-950',
    groupBadge: 'bg-rose-100 text-rose-800',
    groupTotalBg: 'bg-rose-100/60',
    treeLine: 'border-rose-300',
    rowHover: 'hover:bg-rose-50/30',
    codeText: 'text-rose-700',
    inputText: 'text-rose-900',
    inputFocus: 'focus:border-rose-500',
    totalCellText: 'text-rose-800'
  });

  rowsHtml += `
    <tr class="bg-rose-100/60 border-y border-rose-200 font-bold text-xs text-rose-950">
      <td class="sticky left-0 z-10 bg-rose-100 px-4 py-2 border-r border-rose-200">Subtotal OpEx Cash-Outs</td>
      ${periodSummaries.map(ps => `
        <td class="px-3 py-2 text-right font-mono border-r border-rose-200">
          ${formatGridCurrency(ps.totalOpEx)}
        </td>
      `).join('')}
      <td class="px-4 py-2 text-right font-mono bg-rose-200/60">${formatGridCurrency(totalProjectedOpEx)}</td>
    </tr>
  `;

  // 4. CAPEX SECTION (2-LEVEL)
  rowsHtml += renderTwoLevelSection('CAPEX', 'CAPITAL EXPENDITURES (CAPEX)', {
    sectionBg: 'bg-amber-50/90',
    sectionBorder: 'border-amber-200',
    sectionText: 'text-amber-900',
    sectionSubText: 'text-amber-700',
    groupBg: 'bg-amber-50/50',
    groupText: 'text-amber-950',
    groupBadge: 'bg-amber-100 text-amber-800',
    groupTotalBg: 'bg-amber-100/60',
    treeLine: 'border-amber-300',
    rowHover: 'hover:bg-amber-50/30',
    codeText: 'text-amber-700',
    inputText: 'text-amber-900',
    inputFocus: 'focus:border-amber-500',
    totalCellText: 'text-amber-800'
  });

  rowsHtml += `
    <tr class="bg-amber-100/60 border-y border-amber-200 font-bold text-xs text-amber-950">
      <td class="sticky left-0 z-10 bg-amber-100 px-4 py-2 border-r border-amber-200">Subtotal CAPEX</td>
      ${periodSummaries.map(ps => `
        <td class="px-3 py-2 text-right font-mono border-r border-amber-200">
          ${formatGridCurrency(ps.totalCapex)}
        </td>
      `).join('')}
      <td class="px-4 py-2 text-right font-mono bg-amber-200/60">${formatGridCurrency(totalProjectedCapex)}</td>
    </tr>
  `;

  rowsHtml += `
    <tr class="bg-rose-100/85 border-y border-rose-300 font-bold text-xs text-rose-950">
      <td class="sticky left-0 z-10 bg-rose-100 px-4 py-2.5 border-r border-rose-300">Total Cash-Outs (OpEx + CAPEX)</td>
      ${periodSummaries.map(ps => `
        <td class="px-3 py-2.5 text-right font-mono border-r border-rose-200 ${ps.isOverdraft ? 'bg-red-50 text-red-700 font-semibold' : ''}">
          ${formatGridCurrency(ps.totalOut)}
        </td>
      `).join('')}
      <td class="px-4 py-2.5 text-right font-mono bg-rose-200/70">${formatGridCurrency(totalProjectedOut)}</td>
    </tr>
  `;

  rowsHtml += `
    <tr class="bg-slate-50 border-b border-slate-200 font-semibold text-xs">
      <td class="sticky left-0 z-10 bg-slate-50 px-4 py-2 text-slate-700 border-r border-slate-200">Net Period Cashflow</td>
      ${periodSummaries.map(ps => {
        const net = ps.totalIn - ps.totalOut;
        const cls = net >= 0 ? 'text-emerald-700' : 'text-rose-700';
        return `<td class="px-3 py-2 text-right font-mono border-r border-slate-200 ${cls}">${formatGridCurrency(net)}</td>`;
      }).join('')}
      <td class="px-4 py-2 text-right font-mono font-bold ${totalProjectedIn - totalProjectedOut >= 0 ? 'text-emerald-700' : 'text-rose-700'} bg-slate-100">
        ${formatGridCurrency(totalProjectedIn - totalProjectedOut)}
      </td>
    </tr>
    <tr class="bg-zinc-100 text-zinc-900 font-bold text-xs border-t-2 border-zinc-300">
      <td class="sticky left-0 z-10 bg-zinc-100 px-4 py-3 border-r border-zinc-200">${view.basis === 'ACCRUAL' ? 'Closing position (accrual)' : planningView ? 'Closing Cash Balance' : 'Closing Cash Balance (this view)'}</td>
      ${periodSummaries.map(ps => `
        <td class="px-3 py-3 text-right font-mono border-r border-zinc-200 ${ps.isOverdraft ? 'bg-red-50 text-red-700' : (lowCashLevel > 0 && ps.closingBalance < lowCashLevel ? 'bg-amber-50 text-amber-800' : 'text-emerald-700')}"
            ${!ps.isOverdraft && lowCashLevel > 0 && ps.closingBalance < lowCashLevel ? `title="Below the low-cash warning level of ${formatCurrency(lowCashLevel)}"` : ''}>
          ${formatGridCurrency(ps.closingBalance)}
        </td>
      `).join('')}
      <td class="px-4 py-3 text-right font-mono text-emerald-700 bg-zinc-200">
        ${formatGridCurrency(endingCash)}
      </td>
    </tr>
  `;

  tbody.innerHTML = rowsHtml;

  const reportsModalEl = document.getElementById('reportsModal');
  if (reportsModalEl && !reportsModalEl.classList.contains('hidden')) {
    renderFinancialReport();
  }
}

export {
  renderApp
};
