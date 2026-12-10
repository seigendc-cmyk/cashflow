/**
 * The view filter bar shown on the dashboard and on Reports. Both bars
 * drive the same saved view (see projection/views.js).
 */

import { store } from '../core/store.js';
import { escapeHTML } from '../core/format.js';
import {
  SCOPE_KEYS, SCOPE_LABELS, VIEW_LABELS, getActiveView, isDefaultView, setActiveView, viewLabel
} from '../projection/views.js';

const MODES = ['ACTUAL', 'COMMITTED', 'ALL', 'CUSTOM'];
const MODE_HINTS = {
  ACTUAL: 'Only money that has actually been paid or received',
  COMMITTED: 'Actual cash plus approved and due items not yet paid',
  ALL: 'Actual, committed and forecast items: the planning view',
  CUSTOM: 'Choose exactly which statuses to include'
};

function barHTML(slot) {
  const v = getActiveView();
  const seg = (key, label, pressed, onclick, title) =>
    `<button type="button" class="seg-btn" aria-pressed="${pressed}" onclick="${onclick}" title="${escapeHTML(title || '')}" data-view-${slot}="${key}">${escapeHTML(label)}</button>`;
  const custom = v.mode === 'CUSTOM' ? `
    <fieldset class="flex flex-wrap items-center gap-x-4 gap-y-2 w-full pt-1">
      <legend class="sr-only">Statuses to include</legend>
      ${SCOPE_KEYS.map(k => `
        <label class="flex items-center gap-1.5 text-sm2 text-zinc-700">
          <input type="checkbox" class="check" data-view-status="${k}" ${v.statuses.includes(k) ? 'checked' : ''} onchange="toggleViewStatus('${k}', this.checked)" />
          ${escapeHTML(SCOPE_LABELS[k])}
        </label>`).join('')}
    </fieldset>` : '';
  const note = isDefaultView(v) ? '' : `
    <p class="hint w-full">Showing <b>${escapeHTML(viewLabel(v))}</b>.
      ${v.basis === 'ACCRUAL'
        ? 'Income and costs count on the date they were incurred or invoiced, paid or not; registered fixed assets count as depreciation instead of their purchase payment.'
        : 'Paid amounts count on the date they were actually paid.'}
      Grid figures can be edited only in the Actual + committed + forecast, cash basis view.
      <button type="button" class="btn-link" onclick="resetView()">Back to the planning view</button></p>`;
  return `
    <div class="flex flex-wrap items-center gap-x-4 gap-y-2">
      <div class="flex flex-wrap items-center gap-2">
        <span class="text-2xs font-medium uppercase tracking-wider text-zinc-500">Show</span>
        <div class="segmented" role="group" aria-label="Transactions to include" data-help="${slot}-show-switch">
          ${MODES.map(m => seg(m, VIEW_LABELS[m], v.mode === m, `setViewMode('${m}')`, MODE_HINTS[m])).join('')}
        </div>
        <button type="button" class="help-q" data-help-page="dashboard-views" aria-label="Help: what the Show choices mean" title="Help: what the Show choices mean">?</button>
      </div>
      <div class="flex flex-wrap items-center gap-2">
        <span class="text-2xs font-medium uppercase tracking-wider text-zinc-500">Basis</span>
        <div class="segmented" role="group" aria-label="Accounting basis" data-help="${slot}-basis-switch">
          ${seg('CASH', 'Cash', v.basis === 'CASH', "setViewBasis('CASH')", 'Count money when it is paid or received')}
          ${seg('ACCRUAL', 'Accrual', v.basis === 'ACCRUAL', "setViewBasis('ACCRUAL')", 'Count income and costs when they are incurred or invoiced')}
        </div>
        <button type="button" class="help-q" data-help-page="dashboard-views" aria-label="Help: cash or accrual basis" title="Help: cash or accrual basis">?</button>
      </div>
      ${custom}
      ${note}
    </div>`;
}

function renderViewFilters() {
  document.querySelectorAll('[data-view-filter]').forEach(el => {
    el.innerHTML = barHTML(el.getAttribute('data-view-filter'));
  });
  const v = getActiveView();
  const heading = document.getElementById('kpiProjectionHeading');
  if (heading) heading.textContent = isDefaultView(v) ? 'Projection' : `Projection — ${viewLabel(v)}`;
}

async function applyViewChange(patch) {
  await setActiveView(patch);
  refreshAfterViewChange();
}

function refreshAfterViewChange() {
  renderViewFilters();
  window.renderApp?.();
  const reports = document.getElementById('reportsModal');
  if (reports && !reports.classList.contains('hidden')) window.renderFinancialReport?.();
}

function setViewMode(mode) { return applyViewChange({ mode }); }
function setViewBasis(basis) { return applyViewChange({ basis }); }
function resetView() { return applyViewChange({ mode: 'ALL', basis: 'CASH' }); }

function toggleViewStatus(key, on) {
  const v = getActiveView();
  const set = new Set(v.customStatuses);
  if (on) set.add(key); else set.delete(key);
  return applyViewChange({ mode: 'CUSTOM', statuses: SCOPE_KEYS.filter(k => set.has(k)) });
}

store.viewFilterReady = true;

export { renderViewFilters, resetView, setViewBasis, setViewMode, toggleViewStatus };
