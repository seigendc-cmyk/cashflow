/**
 * Cashflow projection and overdraft-blocking engine.
 */

import { store } from '../core/store.js';
import { generatePeriods } from '../core/dates.js';
import { renderApp } from '../dashboard/grid.js';
import { normalizeEntry, projectedAmount } from '../transactions/lifecycle.js';
import { formatCurrency } from '../ui/header-menu.js';

// =========================================================================
// CASHFLOW PROJECTION & OVERDRAFT BLOCKING ENGINE
// =========================================================================
function calculateProjection(entriesList = store.state.entries, openingBal = store.state.initialOpeningBalance, liquidityMode = store.state.liquidityMode) {
  const periods = generatePeriods();
  const cellTotals = {};
  store.state.accounts.forEach(acc => {
    cellTotals[acc.id] = new Array(periods.length).fill(0);
  });

  const accountMap = new Map(store.state.accounts.map(a => [a.id, a]));
  const candidateEntries = Array.isArray(entriesList) ? entriesList : [];

  for (const rawEntry of candidateEntries) {
    const entry = normalizeEntry(rawEntry);
    const acc = accountMap.get(entry.accountId);
    if (!acc || acc.level !== 2) continue;
    const contribution = projectedAmount(entry);
    if (contribution <= 0) continue;
    const d = entry.date || entry.periodKey;
    const pIdx = periods.findIndex(p => d >= p.startStr && d <= p.endStr);
    if (pIdx !== -1) {
      cellTotals[acc.id][pIdx] = Math.round((cellTotals[acc.id][pIdx] + contribution) * 100) / 100;
    }
  }

  // Roll up Level-2 child balances into Level-1 Parent Groups
  store.state.accounts.filter(a => a.level === 1).forEach(grp => {
    const children = store.state.accounts.filter(a => a.level === 2 && a.parentId === grp.id);
    for (let pIdx = 0; pIdx < periods.length; pIdx++) {
      let sum = 0;
      for (const ch of children) {
        sum += cellTotals[ch.id]?.[pIdx] || 0;
      }
      cellTotals[grp.id][pIdx] = Math.round(sum * 100) / 100;
    }
  });

  const periodSummaries = [];
  let runningOpening = Math.round((Number(openingBal) || 0) * 100) / 100;
  let firstViolation = null;

  for (let pIdx = 0; pIdx < periods.length; pIdx++) {
    let totalIn = 0;
    let totalOpEx = 0;
    let totalCapex = 0;

    store.state.accounts.filter(a => a.level === 2).forEach(acc => {
      const val = cellTotals[acc.id]?.[pIdx] || 0;
      if (acc.type === 'IN') totalIn += val;
      else if (acc.type === 'CAPEX') totalCapex += val;
      else if (acc.type === 'OUT') totalOpEx += val;
    });

    totalIn = Math.round(totalIn * 100) / 100;
    totalOpEx = Math.round(totalOpEx * 100) / 100;
    totalCapex = Math.round(totalCapex * 100) / 100;
    const totalOut = Math.round((totalOpEx + totalCapex) * 100) / 100;

    const availablePool = liquidityMode === 'BROUGHT_FORWARD_ONLY'
      ? runningOpening
      : Math.round((runningOpening + totalIn) * 100) / 100;

    const shortfall = Math.round((totalOut - availablePool) * 100) / 100;
    const isOverdraft = shortfall > 0.005;
    const closingBalance = Math.round((runningOpening + totalIn - totalOut) * 100) / 100;

    const summary = {
      periodIndex: pIdx,
      period: periods[pIdx],
      openingBalance: runningOpening,
      totalIn,
      totalOpEx,
      totalCapex,
      totalOut,
      availablePool,
      shortfall: isOverdraft ? shortfall : 0,
      isOverdraft,
      closingBalance
    };
    periodSummaries.push(summary);

    if (isOverdraft && !firstViolation) {
      firstViolation = summary;
    }

    runningOpening = closingBalance;
  }

  return { periods, cellTotals, periodSummaries, firstViolation };
}

function showOverdraftBanner(violation, cellKey = null) {
  store.highlightedViolationCell = cellKey;
  const banner = document.getElementById('overdraftBanner');
  const msgEl = document.getElementById('overdraftBannerMsg');
  const ruleText = store.state.liquidityMode === 'BROUGHT_FORWARD_ONLY'
    ? 'Opening Cash Brought Forward only'
    : 'Opening Cash + Realised Period Cash-Ins';

  if (msgEl) {
    msgEl.textContent = `Blocked in ${violation.period.label}: Total Cash-Outs (${formatCurrency(violation.totalOut)}) exceed available liquidity pool (${formatCurrency(violation.availablePool)} under "${ruleText}") by ${formatCurrency(violation.shortfall)}.`;
  }
  if (banner) banner.classList.remove('hidden');
  renderApp();
}

function dismissOverdraftBanner() {
  store.highlightedViolationCell = null;
  const banner = document.getElementById('overdraftBanner');
  if (banner) banner.classList.add('hidden');
}

export {
  calculateProjection,
  dismissOverdraftBanner,
  showOverdraftBanner
};
