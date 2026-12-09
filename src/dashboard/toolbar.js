/**
 * Toolbar controls and inline cell editing.
 */

import { store } from '../core/store.js';
import { generatePeriods } from '../core/dates.js';
import { renderApp } from './grid.js';
import { calculateProjection, dismissOverdraftBanner, showOverdraftBanner } from '../projection/engine.js';
import { saveState } from '../storage/database.js';
import { INLINE_EDITABLE_STATUSES, logAudit, normalizeEntry, projectedAmount, round2, showNotice } from '../transactions/lifecycle.js';
import { formatCurrency } from '../core/format.js';
import { isDefaultView } from '../projection/views.js';

// =========================================================================
// TOOLBAR CONTROLS & INLINE CELL EDITING HANDLERS
// =========================================================================
async function setGranularity(gran) {
  store.state.granularity = gran;
  await saveState();
  renderApp();
}

async function handleAnchorDateChange(val) {
  if (!val) return;
  store.state.anchorDate = val;
  await saveState();
  renderApp();
}

async function handlePeriodCountChange(val) {
  const clamped = Math.max(1, Math.min(60, parseInt(val, 10) || 12));
  store.state.periodCount = clamped;
  await saveState();
  renderApp();
}

async function setLiquidityMode(mode) {
  const sim = calculateProjection(store.state.entries, store.state.initialOpeningBalance, mode);
  if (sim.firstViolation) {
    showOverdraftBanner(sim.firstViolation, null);
    return;
  }
  dismissOverdraftBanner();
  store.state.liquidityMode = mode;
  await saveState();
  renderApp();
}

function toggleSection(type) {
  store.state.sectionsExpanded[type] = !store.state.sectionsExpanded[type];
  renderApp();
}

function toggleGroupCollapse(groupId) {
  store.state.collapsedGroups[groupId] = !store.state.collapsedGroups[groupId];
  renderApp();
}

async function handleCellCommit(accountId, periodIndex, inputEl) {
  if (!isDefaultView()) { renderApp(); return; }
  const periods = generatePeriods();
  const period = periods[periodIndex];
  if (!period) return;

  const raw = parseFloat(inputEl.value);
  const newVal = isNaN(raw) || raw < 0 ? 0 : Math.round(raw * 100) / 100;

  const inCell = e => {
    const d = e.date || e.periodKey;
    return e.accountId === accountId && d >= period.startStr && d <= period.endStr;
  };
  const isInlineEditable = e => INLINE_EDITABLE_STATUSES.includes(e.status) && !e.arapId;

  const matching = store.state.entries.filter(inCell);
  const currentPeriodSum = round2(matching.reduce((s, e) => s + projectedAmount(e), 0));
  const resetInput = () => {
    inputEl.value = (!store.state.showZeros && Math.abs(currentPeriodSum) < 0.005) ? '' : currentPeriodSum.toFixed(2);
  };

  if (Math.abs(newVal - currentPeriodSum) < 0.005) {
    resetInput();
    return;
  }

  // Approved, due, settled and Debtor/Creditor items are protected; only
  // the Forecast portion of a cell is replaced by what was typed.
  const editable = matching.filter(isInlineEditable);
  const lockedSum = round2(matching.filter(e => !isInlineEditable(e)).reduce((s, e) => s + projectedAmount(e), 0));
  if (newVal < lockedSum - 0.005) {
    resetInput();
    showNotice(`This cell holds ${formatCurrency(lockedSum)} of approved, due, settled or Debtor/Creditor items, so it can't go below that. Change those items in the Transaction Register.`, 'error');
    return;
  }

  const editableIds = new Set(editable.map(e => e.id));
  const candidateEntries = store.state.entries.filter(e => !editableIds.has(e.id));
  const forecastPortion = round2(newVal - lockedSum);
  let newEntry = null;
  if (forecastPortion > 0.005) {
    newEntry = normalizeEntry({
      id: `tx_${Date.now()}_${periodIndex}_${Math.random().toString(36).slice(2, 6)}`,
      projectId: store.state.activeProjectId,
      accountId,
      periodIndex,
      periodKey: period.startStr,
      date: period.startStr,
      amount: forecastPortion,
      note: editable.find(e => e.note)?.note || '',
      rating: editable.reduce((m, e) => Math.max(m, Number(e.rating) || 0), 0),
      isRecurring: 0,
      status: 'FORECAST',
      txRef: editable[0]?.txRef,
      updatedAt: new Date().toISOString()
    });
    candidateEntries.push(newEntry);
  }

  const sim = calculateProjection(candidateEntries, store.state.initialOpeningBalance, store.state.liquidityMode);
  if (sim.firstViolation) {
    resetInput();
    showOverdraftBanner(sim.firstViolation, `${accountId}_${periodIndex}`);
    return;
  }

  dismissOverdraftBanner();
  const oldForecast = round2(editable.reduce((s, e) => s + projectedAmount(e), 0));
  logAudit(newEntry || editable[0], newEntry ? 'GRID_EDIT' : 'GRID_CLEAR', 'FORECAST', newEntry ? 'FORECAST' : '', forecastPortion,
    `Grid cell ${period.label}: forecast ${formatCurrency(oldForecast)} → ${formatCurrency(forecastPortion)}`);
  store.state.entries = candidateEntries;
  await saveState();
  renderApp();
}

async function handleOpeningBalanceCommit(inputEl) {
  const raw = parseFloat(inputEl.value);
  const newOpening = isNaN(raw) || raw < 0 ? 0 : Math.round(raw * 100) / 100;

  if (Math.abs(newOpening - store.state.initialOpeningBalance) < 0.005) {
    inputEl.value = (!store.state.showZeros && Math.abs(newOpening) < 0.005) ? '' : newOpening.toFixed(2);
    return;
  }

  const sim = calculateProjection(store.state.entries, newOpening, store.state.liquidityMode);
  if (sim.firstViolation) {
    inputEl.value = (!store.state.showZeros && Math.abs(store.state.initialOpeningBalance) < 0.005) ? '' : store.state.initialOpeningBalance.toFixed(2);
    showOverdraftBanner(sim.firstViolation, 'OPENING_0');
    return;
  }

  dismissOverdraftBanner();
  store.state.initialOpeningBalance = newOpening;
  await saveState();
  renderApp();
}

function toggleShowZeros() {
  store.state.showZeros = !store.state.showZeros;
  renderApp();
}

export {
  toggleShowZeros,
  handleAnchorDateChange,
  handleCellCommit,
  handleOpeningBalanceCommit,
  handlePeriodCountChange,
  setGranularity,
  setLiquidityMode,
  toggleGroupCollapse,
  toggleSection
};
