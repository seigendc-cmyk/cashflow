/**
 * Cell popover for notes and task rating.
 */

import { store } from '../core/store.js';
import { generatePeriods } from '../core/dates.js';
import { renderApp } from './grid.js';
import { calculateProjection, dismissOverdraftBanner } from '../projection/engine.js';
import { openTxRegisterModal } from '../register/register.js';
import { saveState } from '../storage/database.js';
import { buildProposedModalEntries, closeTransactionModal } from '../transactions/entry-form.js';
import { TX_STATUS_META, getOutstanding, logAudit, projectedAmount, showNotice, statusBadgeHTML } from '../transactions/lifecycle.js';
import { escapeHTML, formatCurrency } from '../ui/header-menu.js';

// =========================================================================
// HOVER POPOVER FOR TRANSACTION NOTES & TASK RATING
// =========================================================================
function getEntriesForAccountAndPeriod(accountId, period) {
  if (!period) return [];
  return store.state.entries.filter(e => {
    const d = e.date || e.periodKey;
    return e.accountId === accountId && d >= period.startStr && d <= period.endStr;
  });
}

function handleCellMouseEnter(event, accountId, periodIndex) {
  cancelHideTxPopover();
  const periods = generatePeriods();
  const period = periods[periodIndex];
  const acc = store.state.accounts.find(a => a.id === accountId);
  if (!period || !acc) return;

  const matchingEntries = getEntriesForAccountAndPeriod(accountId, period);
  if (!matchingEntries.length) {
    hideTxPopoverImmediately();
    return;
  }

  const cellRect = event.currentTarget.getBoundingClientRect();
  store.activePopoverContext = {
    accountId,
    periodIndex,
    period,
    acc,
    entries: matchingEntries,
    selectedEntryId: matchingEntries[0].id,
    selectedRating: Number(matchingEntries[0].rating) || 0
  };

  document.getElementById('popoverAccountTitle').textContent = `${acc.code} — ${acc.name}`;
  const totalAmt = matchingEntries.reduce((s, e) => s + projectedAmount(e), 0);
  document.getElementById('popoverPeriodSubtitle').textContent = `${period.label} • ${formatCurrency(totalAmt)} projected`;
  document.getElementById('popoverSaveStatus').textContent = '';

  const selectorWrap = document.getElementById('popoverEntrySelectorWrap');
  const selectorEl = document.getElementById('popoverEntrySelect');
  if (matchingEntries.length > 1) {
    selectorWrap.classList.remove('hidden');
    selectorEl.innerHTML = matchingEntries.map((e, idx) =>
      `<option value="${escapeHTML(e.id)}">Item ${idx + 1}: ${formatCurrency(e.amount)} • ${escapeHTML((TX_STATUS_META[e.status] || {}).label || '')} (${escapeHTML(e.date)})</option>`
    ).join('');
  } else {
    selectorWrap.classList.add('hidden');
  }

  loadPopoverSelectedEntry(matchingEntries[0].id);

  const popover = document.getElementById('txHoverPopover');
  popover.classList.remove('hidden');

  const popRect = popover.getBoundingClientRect();
  let left = cellRect.left + (cellRect.width / 2) - (popRect.width / 2);
  left = Math.max(12, Math.min(window.innerWidth - popRect.width - 12, left));

  let top = cellRect.bottom + 6;
  if (top + popRect.height > window.innerHeight - 12) {
    top = Math.max(12, cellRect.top - popRect.height - 6);
  }

  popover.style.left = `${left}px`;
  popover.style.top = `${top}px`;
}

function loadPopoverSelectedEntry(entryId) {
  if (!store.activePopoverContext) return;
  const entry = store.activePopoverContext.entries.find(e => e.id === entryId) || store.activePopoverContext.entries[0];
  if (!entry) return;
  store.activePopoverContext.selectedEntryId = entry.id;
  store.activePopoverContext.selectedRating = Number(entry.rating) || 0;
  document.getElementById('popoverNoteInput').value = entry.note || '';
  const statusLine = document.getElementById('popoverStatusLine');
  if (statusLine) {
    const out = getOutstanding(entry);
    statusLine.innerHTML = `${statusBadgeHTML(entry.status)} <span class="font-mono ml-1">${escapeHTML(entry.txRef || '')}</span>${entry.settledAmount > 0 ? ` <span class="ml-1">paid ${formatCurrency(entry.settledAmount)}${out > 0.005 ? `, ${formatCurrency(out)} left` : ''}</span>` : ''}`;
  }
  renderPopoverStars(store.activePopoverContext.selectedRating);
}

function renderPopoverStars(rating) {
  const container = document.getElementById('popoverStarsContainer');
  const labelEl = document.getElementById('popoverRatingLabel');
  const labels = ['Unrated', '1 / 5 • Low', '2 / 5 • Routine', '3 / 5 • Standard', '4 / 5 • High', '5 / 5 • Critical'];
  if (labelEl) labelEl.textContent = labels[rating] || 'Unrated';

  let html = '';
  for (let i = 1; i <= 5; i++) {
    const active = i <= rating;
    html += `
      <button type="button" onclick="setPopoverRating(${i})" aria-label="Rate ${i} stars"
        class="p-1 rounded hover:bg-amber-50 transition cursor-pointer ${active ? 'text-amber-500' : 'text-slate-300 hover:text-amber-400'}">
        <svg class="w-5 h-5 fill-current" viewBox="0 0 20 20">
          <path d="M9.049 2.927c.3-.921 1.603-.921 1.902 0l1.07 3.292a1 1 0 00.95.69h3.462c.969 0 1.371 1.24.588 1.81l-2.8 2.034a1 1 0 00-.364 1.118l1.07 3.292c.3.921-.755 1.688-1.54 1.118l-2.8-2.034a1 1 0 00-1.175 0l-2.8 2.034c-.784.57-1.838-.197-1.539-1.118l1.07-3.292a1 1 0 00-.364-1.118L2.98 8.72c-.783-.57-.38-1.81.588-1.81h3.461a1 1 0 00.951-.69l1.07-3.292z" />
        </svg>
      </button>
    `;
  }
  if (rating > 0) {
    html += `<button type="button" onclick="setPopoverRating(0)" class="ml-1 text-[10px] text-slate-400 hover:text-slate-600 underline cursor-pointer">Clear</button>`;
  }
  container.innerHTML = html;
}

function openRegisterFromPopover() {
  if (!store.activePopoverContext) return;
  const { accountId, periodIndex } = store.activePopoverContext;
  hideTxPopoverImmediately();
  openTxRegisterModal({ accountId, periodIndex });
}

function setPopoverRating(val) {
  if (!store.activePopoverContext) return;
  store.activePopoverContext.selectedRating = val;
  renderPopoverStars(val);
}

async function saveTxPopoverDetails() {
  if (!store.activePopoverContext) return;
  const targetId = store.activePopoverContext.selectedEntryId;
  const newNote = document.getElementById('popoverNoteInput').value.trim();
  const newRating = store.activePopoverContext.selectedRating;

  const idx = store.state.entries.findIndex(e => e.id === targetId);
  if (idx !== -1) {
    store.state.entries[idx] = {
      ...store.state.entries[idx],
      note: newNote,
      rating: newRating,
      updatedAt: new Date().toISOString()
    };
    const ctxIdx = store.activePopoverContext.entries.findIndex(e => e.id === targetId);
    if (ctxIdx !== -1) store.activePopoverContext.entries[ctxIdx] = store.state.entries[idx];
  }

  await saveState();
  renderApp();
  const statusEl = document.getElementById('popoverSaveStatus');
  if (statusEl) statusEl.textContent = 'Saved ✓';
}

function scheduleHideTxPopover() {
  cancelHideTxPopover();
  store.popoverHideTimer = setTimeout(() => {
    const popover = document.getElementById('txHoverPopover');
    if (popover && popover.contains(document.activeElement)) return;
    hideTxPopoverImmediately();
  }, 220);
}

function cancelHideTxPopover() {
  if (store.popoverHideTimer) {
    clearTimeout(store.popoverHideTimer);
    store.popoverHideTimer = null;
  }
}

function hideTxPopoverImmediately() {
  cancelHideTxPopover();
  const popover = document.getElementById('txHoverPopover');
  if (popover) popover.classList.add('hidden');
  store.activePopoverContext = null;
}

function runExpensePreFlightCheck() {
  const box = document.getElementById('txPreflightBox');
  const submitBtn = document.getElementById('txSubmitBtn');
  const type = document.getElementById('txType').value;
  const proposed = buildProposedModalEntries();
  const statusVal = document.getElementById('txStatus')?.value || 'FORECAST';
  const hintEl = document.getElementById('txStatusHint');
  if (hintEl) hintEl.textContent = (TX_STATUS_META[statusVal] || TX_STATUS_META.FORECAST).hint;

  if ((type !== 'OUT' && type !== 'CAPEX') || !proposed.length || !TX_STATUS_META[statusVal]?.projected) {
    box.classList.add('hidden');
    submitBtn.disabled = false;
    return;
  }

  const sim = calculateProjection([...store.state.entries, ...proposed], store.state.initialOpeningBalance, store.state.liquidityMode);
  box.classList.remove('hidden');

  if (sim.firstViolation) {
    box.className = 'p-3 rounded-xl bg-rose-50 border border-rose-200 text-xs text-rose-800';
    box.innerHTML = `<strong>Overdraft Blocked:</strong> In <b>${escapeHTML(sim.firstViolation.period.label)}</b>, total Cash-Outs (${formatCurrency(sim.firstViolation.totalOut)}) exceed available liquidity (${formatCurrency(sim.firstViolation.availablePool)}) by <b>${formatCurrency(sim.firstViolation.shortfall)}</b>.`;
    submitBtn.disabled = true;
  } else {
    box.className = 'p-3 rounded-xl bg-emerald-50 border border-emerald-200 text-xs text-emerald-800';
    box.innerHTML = `<strong>Liquidity Verified:</strong> Sufficient cash is available across all affected periods.`;
    submitBtn.disabled = false;
  }
}

async function handleTransactionSubmit(event) {
  event.preventDefault();
  const type = document.getElementById('txType').value;
  const proposed = buildProposedModalEntries();
  if (!proposed.length) return;

  const candidateEntries = [...store.state.entries, ...proposed];
  if (type === 'OUT' || type === 'CAPEX') {
    const sim = calculateProjection(candidateEntries, store.state.initialOpeningBalance, store.state.liquidityMode);
    if (sim.firstViolation) {
      runExpensePreFlightCheck();
      return;
    }
  }

  dismissOverdraftBanner();
  proposed.forEach(e => logAudit(e, 'CREATE', '', e.status, e.amount, `${e.date} • ${e.note || 'No memo'}`));
  store.state.entries = candidateEntries;
  await saveState();
  closeTransactionModal();
  showNotice(`Recorded ${proposed.length} item(s) as ${TX_STATUS_META[proposed[0].status].label}.`, 'success');
  renderApp();
}

export {
  cancelHideTxPopover,
  getEntriesForAccountAndPeriod,
  handleCellMouseEnter,
  handleTransactionSubmit,
  hideTxPopoverImmediately,
  loadPopoverSelectedEntry,
  openRegisterFromPopover,
  renderPopoverStars,
  runExpensePreFlightCheck,
  saveTxPopoverDetails,
  scheduleHideTxPopover,
  setPopoverRating
};
