/**
 * Fixed assets: straight-line depreciation, register and disposals.
 */

import { store } from '../core/store.js';
import { formatISODate, generatePeriods, parseLocalDate } from '../core/dates.js';
import { renderApp } from '../dashboard/grid.js';
import { calculateProjection } from '../projection/engine.js';
import { can, currentActorName } from '../staff/permissions.js';
import { syncARAPProjectedEntries } from '../arap/debtors-creditors.js';
import { findOrCreateParty } from '../arap/parties.js';
import { onInvoiceSaved } from '../arap/credit-engine.js';
import { populatePartyDatalist } from '../transactions/entry-form.js';
import { addDaysISO } from '../settings/defaults.js';
import { saveState } from '../storage/database.js';
import { TX_STATUS_META, logAudit, normalizeEntry, projectedAmount, round2, showNotice, statusBadgeHTML, todayISO } from '../transactions/lifecycle.js';
import { escapeHTML, formatCurrency } from '../core/format.js';
import { showPage } from '../ui/router.js';
import { confirmDialog } from '../ui/dialogs.js';

// =========================================================================
// FIXED ASSETS: STRAIGHT-LINE DEPRECIATION, REGISTER & DISPOSALS
// =========================================================================
// Convention: a full month's charge from the month of purchase; no charge
// after the month of disposal. Depreciation never touches the cashflow.
store.expandedAssetId = null;

function monthIndexOf(dateStr) {
  const d = parseLocalDate(dateStr);
  return d.getFullYear() * 12 + d.getMonth();
}

function dayBefore(dateStr) {
  const d = parseLocalDate(dateStr);
  return formatISODate(new Date(d.getFullYear(), d.getMonth(), d.getDate() - 1));
}

function depreciableBase(a) {
  return Math.max(0, (Number(a.cost) || 0) - (Number(a.residualValue) || 0));
}

function monthlyDepreciation(a) {
  return round2(depreciableBase(a) / Math.max(1, Number(a.usefulLifeMonths) || 1));
}

function accumulatedDepreciationAt(a, dateStr) {
  if (!a.purchaseDate || !dateStr || dateStr < a.purchaseDate) return 0;
  let effective = dateStr;
  if (a.status === 'DISPOSED' && a.disposalDate && a.disposalDate < effective) effective = a.disposalDate;
  const life = Math.max(1, Number(a.usefulLifeMonths) || 1);
  const months = Math.max(0, Math.min(life, monthIndexOf(effective) - monthIndexOf(a.purchaseDate) + 1));
  return round2(depreciableBase(a) * months / life);
}

function bookValueAt(a, dateStr) {
  if (!a.purchaseDate || dateStr < a.purchaseDate) return 0;
  if (a.status === 'DISPOSED' && a.disposalDate && dateStr >= a.disposalDate) return 0;
  return round2((Number(a.cost) || 0) - accumulatedDepreciationAt(a, dateStr));
}

function depreciationBetween(a, startStr, endStr) {
  return round2(accumulatedDepreciationAt(a, endStr) - accumulatedDepreciationAt(a, dayBefore(startStr)));
}

function assetYearlySchedule(a) {
  if (!a.purchaseDate) return [];
  const startYear = parseLocalDate(a.purchaseDate).getFullYear();
  const endMonth = monthIndexOf(a.purchaseDate) + Math.max(1, Number(a.usefulLifeMonths) || 1) - 1;
  let endYear = Math.floor(endMonth / 12);
  if (a.status === 'DISPOSED' && a.disposalDate) endYear = Math.min(endYear, parseLocalDate(a.disposalDate).getFullYear());
  const rows = [];
  for (let y = startYear; y <= endYear; y++) {
    const prevAccum = y === startYear ? 0 : accumulatedDepreciationAt(a, `${y - 1}-12-31`);
    const accum = accumulatedDepreciationAt(a, `${y}-12-31`);
    const disposedThisYear = a.status === 'DISPOSED' && a.disposalDate && parseLocalDate(a.disposalDate).getFullYear() === y;
    rows.push({
      year: y,
      opening: round2((Number(a.cost) || 0) - prevAccum),
      charge: round2(accum - prevAccum),
      closing: disposedThisYear ? 0 : round2((Number(a.cost) || 0) - accum),
      disposedThisYear
    });
  }
  return rows;
}

function assetDisposalGainLoss(a) {
  if (a.status !== 'DISPOSED' || !a.disposalDate) return 0;
  return round2((Number(a.disposalProceeds) || 0) - ((Number(a.cost) || 0) - accumulatedDepreciationAt(a, a.disposalDate)));
}

function openAssetModal() {
  resetAssetForm();
  closeDisposePanel();
  store.expandedAssetId = null;
  showPage('assets');
  renderAssetRegister();
}

function closeAssetModal() {
  showPage('dashboard');
}

function capexAccountOptionsHTML(selectedId) {
  const groups = store.state.accounts.filter(a => a.type === 'CAPEX' && a.level === 1);
  const subs = store.state.accounts.filter(a => a.type === 'CAPEX' && a.level === 2);
  const opt = a => `<option value="${escapeHTML(a.id)}" ${a.id === selectedId ? 'selected' : ''}>${escapeHTML(a.code)} — ${escapeHTML(a.name)}</option>`;
  const grouped = groups.map(g => {
    const kids = subs.filter(x => x.parentId === g.id);
    return kids.length ? `<optgroup label="${escapeHTML(g.code)} — ${escapeHTML(g.name)}">${kids.map(opt).join('')}</optgroup>` : '';
  }).join('');
  const loose = subs.filter(x => !groups.some(g => g.id === x.parentId)).map(opt).join('');
  return grouped + loose;
}

function resetAssetForm() {
  const set = (id, v) => { const el = document.getElementById(id); if (el) el.value = v; };
  set('assetEditId', '');
  set('assetName', '');
  set('assetTag', `FA-${String((store.state.fixedAssets || []).length + 1).padStart(3, '0')}`);
  set('assetPurchaseDate', todayISO());
  set('assetCost', '');
  set('assetResidual', '0');
  set('assetLifeYears', '5');
  set('assetNotes', '');
  set('assetSerial', '');
  set('assetAllocatedTo', '');
  set('assetAllocDate', todayISO());
  populateAllocationDatalist();
  set('assetPaymentStatus', 'FORECAST');
  Array.from(document.getElementById('assetPaymentStatus').options).forEach(o => {
    const need = o.value === 'APPROVED' ? 'act.approve' : o.value === 'SETTLED' ? 'act.settle' : null;
    o.disabled = !!need && !can(need);
    o.hidden = o.disabled;
  });
  const acctSel = document.getElementById('assetAccount');
  if (acctSel) acctSel.innerHTML = capexAccountOptionsHTML(null);
  document.getElementById('assetFormTitle').textContent = 'Add Fixed Asset';
  document.getElementById('assetSubmitBtn').textContent = 'Add Asset';
  document.getElementById('assetFormResetBtn').classList.add('hidden');
  document.getElementById('assetPaymentWrap').classList.remove('hidden');
  runAssetPreFlightCheck();
}

function readAssetForm() {
  const cost = round2(parseFloat(document.getElementById('assetCost').value));
  const residual = round2(parseFloat(document.getElementById('assetResidual').value) || 0);
  const years = parseFloat(document.getElementById('assetLifeYears').value);
  return {
    editId: document.getElementById('assetEditId').value,
    name: document.getElementById('assetName').value.trim(),
    assetTag: document.getElementById('assetTag').value.trim(),
    accountId: document.getElementById('assetAccount').value,
    purchaseDate: document.getElementById('assetPurchaseDate').value,
    cost,
    residualValue: residual,
    usefulLifeMonths: Math.max(1, Math.round((isNaN(years) ? 0 : years) * 12)),
    notes: document.getElementById('assetNotes').value.trim(),
    serialNumber: (document.getElementById('assetSerial')?.value || '').trim(),
    allocatedTo: (document.getElementById('assetAllocatedTo')?.value || '').trim().replace(/\s+/g, ' '),
    allocDate: document.getElementById('assetAllocDate')?.value || '',
    paymentStatus: document.getElementById('assetPaymentStatus').value
  };
}

// ---------------- Allocation ("who has this asset") ----------------
function populateAllocationDatalist() {
  const list = document.getElementById('assetAllocDatalist');
  if (!list) return;
  const names = new Set();
  (store.state.fixedAssets || []).forEach(a => {
    if (a.allocatedTo) names.add(a.allocatedTo);
    (a.allocationHistory || []).forEach(h => { if (h.to) names.add(h.to); });
  });
  list.innerHTML = [...names].sort((x, y) => x.localeCompare(y))
    .map(n => `<option value="${escapeHTML(n)}"></option>`).join('');
}

function lastAllocation(a) {
  const h = a?.allocationHistory || [];
  return h.length ? h[h.length - 1] : null;
}

// Returns { history, error } for the asset's allocation after this save.
// A change of holder adds a dated entry; the same holder with a new date
// corrects the date of the current entry. History is never rewritten.
function nextAllocationHistory(existing, f) {
  const history = [...(existing?.allocationHistory || [])];
  const last = history.length ? history[history.length - 1] : null;
  const current = existing ? (existing.allocatedTo || '') : '';
  const from = f.allocDate || f.purchaseDate;
  if (!f.allocatedTo && !current) return { history };
  if (from && f.purchaseDate && from < f.purchaseDate) return { error: 'The allocation date cannot be before the purchase date.' };
  const entry = { to: f.allocatedTo, from, recordedAt: new Date().toISOString(), by: currentActorName('ASSET_ALLOCATE') };
  if (f.allocatedTo === current) {
    if (last && from && last.from !== from) {
      const prev = history.length > 1 ? history[history.length - 2] : null;
      if (prev && prev.from && from < prev.from) return { error: `The allocation date must be on or after ${prev.from}, when the previous allocation started.` };
      history[history.length - 1] = { ...last, from, recordedAt: entry.recordedAt, by: entry.by };
    } else if (!last && f.allocatedTo) {
      history.push(entry);
    }
    return { history };
  }
  if (last && last.from && from < last.from) return { error: `The new allocation date must be on or after ${last.from}, when ${last.to || 'the previous allocation'} started.` };
  history.push(entry);
  return { history, changed: true };
}

function buildAssetPaymentEntry(asset, status) {
  const periods = generatePeriods();
  const idx = periods.findIndex(p => asset.purchaseDate >= p.startStr && asset.purchaseDate <= p.endStr);
  return normalizeEntry({
    id: `tx_asset_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
    projectId: store.state.activeProjectId,
    accountId: asset.accountId,
    periodIndex: idx !== -1 ? idx : 0,
    periodKey: asset.purchaseDate,
    date: asset.purchaseDate,
    amount: asset.cost,
    note: `[Asset] ${asset.name}${asset.assetTag ? ' (' + asset.assetTag + ')' : ''}`,
    rating: 3,
    isRecurring: 0,
    status,
    updatedAt: new Date().toISOString()
  });
}

// Returns { error } or { candidateEntries, paymentEntry, sim }
function simulateAssetForm() {
  const f = readAssetForm();
  if (!f.name || !f.accountId || !f.purchaseDate || !(f.cost > 0)) return { error: '' };
  if (f.residualValue > f.cost) return { error: 'Residual value cannot be more than the cost.' };
  let candidateEntries = store.state.entries;
  let paymentEntry = null;
  if (!f.editId && f.paymentStatus !== 'NONE') {
    paymentEntry = buildAssetPaymentEntry(f, f.paymentStatus);
    candidateEntries = [...store.state.entries, paymentEntry];
  } else if (f.editId) {
    const existing = store.state.fixedAssets.find(a => a.id === f.editId);
    const linked = existing && store.state.entries.find(e => e.id === existing.linkedTxId);
    if (linked && ['DRAFT', 'FORECAST', 'PENDING_APPROVAL'].includes(linked.status)) {
      paymentEntry = { ...linked, amount: f.cost, accountId: f.accountId, date: f.purchaseDate, periodKey: f.purchaseDate, note: `[Asset] ${f.name}${f.assetTag ? ' (' + f.assetTag + ')' : ''}`, updatedAt: new Date().toISOString() };
      candidateEntries = store.state.entries.map(e => e.id === linked.id ? paymentEntry : e);
    }
  }
  const sim = calculateProjection(candidateEntries, store.state.initialOpeningBalance, store.state.liquidityMode);
  return { f, candidateEntries, paymentEntry, sim };
}

function runAssetPreFlightCheck() {
  const f = readAssetForm();
  const hint = document.getElementById('assetCalcHint');
  if (hint) {
    hint.textContent = f.cost > 0
      ? `Depreciates ${formatCurrency(depreciableBase(f))} over ${f.usefulLifeMonths} months = ${formatCurrency(monthlyDepreciation(f))} per month (${formatCurrency(round2(depreciableBase(f) * 12 / f.usefulLifeMonths))} per year).`
      : '';
  }
  const box = document.getElementById('assetPreflightBox');
  const btn = document.getElementById('assetSubmitBtn');
  const r = simulateAssetForm();
  if (r.error) {
    box.className = 'p-3 rounded-xl bg-rose-50 border border-rose-200 text-xs text-rose-800';
    box.textContent = r.error;
    btn.disabled = true;
    return;
  }
  if (!r.paymentEntry || !projectedAmount(r.paymentEntry)) {
    box.className = 'hidden';
    btn.disabled = false;
    return;
  }
  if (r.sim.firstViolation) {
    box.className = 'p-3 rounded-xl bg-rose-50 border border-rose-200 text-xs text-rose-800';
    box.innerHTML = `<strong>Overdraft Blocked:</strong> paying for this asset overdraws <b>${escapeHTML(r.sim.firstViolation.period.label)}</b> by <b>${formatCurrency(r.sim.firstViolation.shortfall)}</b>. Choose a later date, or don't create the payment yet (Draft / Pending Approval / none).`;
    btn.disabled = true;
  } else {
    box.className = 'p-3 rounded-xl bg-emerald-50 border border-emerald-200 text-xs text-emerald-800';
    box.innerHTML = `<strong>Liquidity Verified:</strong> the ${formatCurrency(r.paymentEntry.amount)} payment fits within available cash.`;
    btn.disabled = false;
  }
}

async function handleAssetSubmit(event) {
  event.preventDefault();
  const r = simulateAssetForm();
  if (r.error || !r.f) { if (r.error) showNotice(r.error, 'error'); return; }
  if (r.paymentEntry && projectedAmount(r.paymentEntry) && r.sim.firstViolation) { runAssetPreFlightCheck(); return; }
  const f = r.f;
  const before = f.editId ? store.state.fixedAssets.find(a => a.id === f.editId) : null;
  const alloc = nextAllocationHistory(before, f);
  if (alloc.error) { showNotice(alloc.error, 'error'); return; }
  const fields = {
    name: f.name, assetTag: f.assetTag, accountId: f.accountId, purchaseDate: f.purchaseDate,
    cost: f.cost, residualValue: f.residualValue, usefulLifeMonths: f.usefulLifeMonths, notes: f.notes,
    serialNumber: f.serialNumber, allocatedTo: f.allocatedTo, allocationHistory: alloc.history
  };
  if (alloc.changed && before) {
    logAudit({ txRef: f.assetTag || f.name }, 'ASSET_ALLOCATE', '', '', 0,
      `${f.name} allocated to ${f.allocatedTo || '(nobody)'} from ${f.allocDate || f.purchaseDate}${before.allocatedTo ? ` (was ${before.allocatedTo})` : ''}`);
  }
  if (f.editId) {
    store.state.fixedAssets = store.state.fixedAssets.map(a => a.id === f.editId ? { ...a, ...fields } : a);
    if (r.paymentEntry) {
      logAudit(r.paymentEntry, 'ASSET_EDIT', r.paymentEntry.status, r.paymentEntry.status, f.cost, `Linked payment updated from asset ${f.name}`);
      store.state.entries = r.candidateEntries;
    } else {
      const existing = store.state.fixedAssets.find(a => a.id === f.editId);
      if (existing?.linkedTxId && store.state.entries.some(e => e.id === existing.linkedTxId)) {
        showNotice('Asset updated. Its purchase payment is already approved or paid, so it was left unchanged.', 'info');
      } else {
        showNotice(alloc.changed ? `${f.name} allocated to ${f.allocatedTo || 'nobody'} from ${f.allocDate || f.purchaseDate}.` : `${f.name} updated.`, 'success');
      }
    }
  } else {
    const asset = {
      id: `fa_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
      projectId: store.state.activeProjectId,
      ...fields,
      status: 'ACTIVE', disposalDate: '', disposalProceeds: 0, buyerName: '', disposalArapId: '',
      linkedTxId: r.paymentEntry ? r.paymentEntry.id : '', disposalTxId: '',
      createdAt: new Date().toISOString()
    };
    store.state.fixedAssets = [...(store.state.fixedAssets || []), asset];
    if (r.paymentEntry) {
      logAudit(r.paymentEntry, 'CREATE', '', r.paymentEntry.status, r.paymentEntry.amount, `Purchase of fixed asset ${asset.name}`);
      store.state.entries = r.candidateEntries;
    }
    showNotice(`Added ${asset.name}${r.paymentEntry ? ` with ${/^[AEIOU]/.test(TX_STATUS_META[r.paymentEntry.status].label) ? 'an' : 'a'} ${TX_STATUS_META[r.paymentEntry.status].label} CAPEX payment` : ''}.`, 'success');
  }
  await saveState();
  resetAssetForm();
  renderAssetRegister();
  renderApp();
}

function editAsset(id) {
  const a = store.state.fixedAssets.find(x => x.id === id);
  if (!a) return;
  closeDisposePanel();
  const set = (k, v) => { document.getElementById(k).value = v; };
  document.getElementById('assetAccount').innerHTML = capexAccountOptionsHTML(a.accountId);
  set('assetEditId', a.id);
  set('assetName', a.name);
  set('assetTag', a.assetTag || '');
  set('assetPurchaseDate', a.purchaseDate);
  set('assetCost', Number(a.cost).toFixed(2));
  set('assetResidual', Number(a.residualValue).toFixed(2));
  set('assetLifeYears', String(round2(a.usefulLifeMonths / 12)));
  set('assetNotes', a.notes || '');
  set('assetSerial', a.serialNumber || '');
  set('assetAllocatedTo', a.allocatedTo || '');
  set('assetAllocDate', lastAllocation(a)?.from || todayISO());
  populateAllocationDatalist();
  document.getElementById('assetFormTitle').textContent = `Edit ${a.name}`;
  document.getElementById('assetSubmitBtn').textContent = 'Save Changes';
  document.getElementById('assetFormResetBtn').classList.remove('hidden');
  document.getElementById('assetPaymentWrap').classList.add('hidden');
  runAssetPreFlightCheck();
  document.getElementById('assetForm').scrollIntoView({ behavior: 'smooth', block: 'start' });
}

async function deleteAsset(id) {
  const a = store.state.fixedAssets.find(x => x.id === id);
  if (!a) return;
  if (!await confirmDialog({ title: 'Delete asset?', message: `${a.name} will be removed from the fixed-asset register. This cannot be undone.`, confirmText: 'Delete asset', danger: true })) return;
  store.state.fixedAssets = store.state.fixedAssets.filter(x => x.id !== id);
  const linked = [a.linkedTxId, a.disposalTxId, ...(a.financing?.capexTxIds || []), ...(a.financing?.costTxIds || [])].map(tid => store.state.entries.find(e => e.id === tid)).filter(Boolean);
  logAudit(linked[0] || { txRef: a.assetTag }, 'ASSET_DELETE', '', '', a.cost, `Fixed asset ${a.name} deleted from register`);
  await saveState();
  if (store.expandedAssetId === id) store.expandedAssetId = null;
  renderAssetRegister();
  renderApp();
  showNotice(linked.length
    ? `${a.name} deleted. Its ${linked.length} cashflow item(s) ${linked.length > 4 ? linked.slice(0, 4).map(e => e.txRef).join(', ') + '…' : linked.map(e => e.txRef).join(', ')} were kept; cancel them in the Transaction Register if they no longer apply.`
    : `${a.name} deleted.`, 'info');
}

// Hire purchase: payments made so far out of the plan's total.
function hpPaymentCellHTML(a) {
  const fin = a.financing;
  if (!fin || fin.type !== 'HP') return '';
  const ids = new Set([...(fin.capexTxIds || []), ...(fin.costTxIds || [])]);
  const linked = store.state.entries.filter(e => ids.has(e.id));
  const paid = round2(linked.reduce((s, e) => s + (Number(e.settledAmount) || 0), 0));
  return `<div class="text-[11px] font-semibold text-slate-800">Hire purchase</div>
    <div class="text-[10px] text-slate-500">${fin.months} × ${formatCurrency(fin.instalment)} to ${escapeHTML(fin.lastDate || '')}</div>
    <div class="text-[10px] text-slate-500">Paid ${formatCurrency(paid)} of ${formatCurrency(fin.totalCost)}</div>`;
}

function toggleAssetSchedule(id) {
  store.expandedAssetId = store.expandedAssetId === id ? null : id;
  renderAssetRegister();
}

function closeDisposePanel() {
  const panel = document.getElementById('assetDisposePanel');
  if (panel) { panel.classList.add('hidden'); panel.innerHTML = ''; }
}

function openDisposePanel(id) {
  renderDisposePanel(id, 'dispose');
}

function openCorrectDisposalPanel(id) {
  renderDisposePanel(id, 'correct');
}

function renderDisposePanel(id, mode) {
  const a = store.state.fixedAssets.find(x => x.id === id);
  if (!a) return;
  const correcting = mode === 'correct';
  const inAccounts = store.state.accounts.filter(x => x.type === 'IN' && x.level === 2);
  const cashEntry = correcting ? store.state.entries.find(e => e.id === a.disposalTxId) : null;
  const debtor = correcting ? store.state.arapItems.find(i => i.id === a.disposalArapId) : null;
  const selectedAccount = cashEntry?.accountId || debtor?.accountId
    || (inAccounts.find(x => /grant|capital|other/i.test(x.name)) || inAccounts[0])?.id || '';
  const dateVal = correcting ? a.disposalDate : (todayISO() < a.purchaseDate ? a.purchaseDate : todayISO());
  const proceedsVal = correcting ? Number(a.disposalProceeds || 0).toFixed(2) : '0';
  // When correcting, the way the sale was recorded (cash or debtor) is fixed.
  const lockedKind = cashEntry ? 'cash' : debtor ? 'credit' : '';
  const payLater = lockedKind === 'credit';
  const dueVal = debtor?.dueDate || addDaysISO(dateVal, 30);
  const tag = [a.assetTag, a.serialNumber ? `S/N ${a.serialNumber}` : ''].filter(Boolean).join(' • ');
  const panel = document.getElementById('assetDisposePanel');
  panel.classList.remove('hidden');
  panel.innerHTML = `
    <div class="flex items-start justify-between gap-3">
      <div>
        <div class="card-title">${correcting ? 'Correct disposal of' : 'Dispose of'} ${escapeHTML(a.name)}</div>
        ${tag ? `<div class="font-mono text-2xs text-zinc-500 mt-0.5">${escapeHTML(tag)}</div>` : ''}
      </div>
      <button type="button" onclick="closeDisposePanel()" class="btn btn-ghost btn-sm">Back</button>
    </div>
    <input type="hidden" id="disposeAssetId" value="${escapeHTML(a.id)}" />
    <input type="hidden" id="disposeMode" value="${correcting ? 'correct' : 'dispose'}" />
    <div class="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3">
      <div>
        <label for="disposeDate" class="label">Date disposed</label>
        <input id="disposeDate" type="date" min="${escapeHTML(a.purchaseDate)}" value="${escapeHTML(dateVal)}" oninput="updateDisposePreview()" class="field font-mono" />
      </div>
      <div>
        <label for="disposeProceeds" class="label">Disposal value (<span data-currency-label>${escapeHTML(store.state.currency)}</span>)</label>
        <input id="disposeProceeds" type="number" step="0.01" min="0" value="${proceedsVal}" oninput="updateDisposePreview()" class="field font-mono text-right" />
      </div>
      <div class="sm:col-span-2">
        <label for="disposeBuyer" class="label">Bought by</label>
        <input id="disposeBuyer" type="text" list="disposeBuyerDatalist" value="${escapeHTML(a.buyerName || '')}" placeholder="Name of the person or company who bought it" autocomplete="off" oninput="updateDisposePreview()" class="field" />
        <datalist id="disposeBuyerDatalist"></datalist>
      </div>
      <div class="sm:col-span-2">
        <label for="disposeAccount" class="label">Income account for the proceeds</label>
        <select id="disposeAccount" class="field" onchange="updateDisposePreview()">
          ${lockedKind ? '' : `<option value="">Don't record in the cashflow</option>`}
          ${inAccounts.map(x => `<option value="${escapeHTML(x.id)}" ${x.id === selectedAccount ? 'selected' : ''}>${escapeHTML(x.code)} — ${escapeHTML(x.name)}</option>`).join('')}
        </select>
      </div>
      <div class="flex items-end">
        <label class="flex items-center gap-2 text-sm2 text-zinc-700 h-9 ${lockedKind ? 'opacity-60' : ''}">
          <input id="disposePayLater" type="checkbox" class="check" ${payLater ? 'checked' : ''} ${lockedKind ? 'disabled' : ''} onchange="updateDisposePreview()" />
          Buyer will pay later
        </label>
      </div>
      <div id="disposeDueWrap" class="${payLater ? '' : 'hidden'}">
        <label for="disposeDueDate" class="label">Payment due</label>
        <input id="disposeDueDate" type="date" value="${escapeHTML(dueVal)}" class="field font-mono" />
      </div>
    </div>
    ${lockedKind ? `<p class="hint">${lockedKind === 'cash'
      ? `The proceeds are recorded as cash-in <b class="font-mono">${escapeHTML(cashEntry.txRef || '')}</b>; it will be updated to match.`
      : `The buyer owes this as debtor item <b class="font-mono">AR-${escapeHTML(String(debtor.id).slice(-6).toUpperCase())}</b>; it will be updated to match.`}</p>` : ''}
    <div id="disposePreview" class="text-sm2 text-zinc-700"></div>
    <div class="flex justify-end gap-2">
      <button type="button" onclick="closeDisposePanel()" class="btn btn-secondary btn-sm">Cancel</button>
      ${correcting
        ? `<button type="button" onclick="confirmCorrectDisposal()" class="btn btn-primary btn-sm">Save correction</button>`
        : `<button type="button" onclick="confirmDisposeAsset()" class="btn btn-danger btn-sm">Confirm disposal</button>`}
    </div>
  `;
  populatePartyDatalist('disposeBuyerDatalist', 'DEBTOR');
  updateDisposePreview();
  panel.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
  setTimeout(() => document.getElementById('disposeDate')?.focus(), 50);
}

function readDisposeForm() {
  const val = id => document.getElementById(id)?.value || '';
  return {
    assetId: val('disposeAssetId'),
    mode: val('disposeMode') || 'dispose',
    date: val('disposeDate'),
    proceeds: round2(parseFloat(val('disposeProceeds')) || 0),
    buyer: val('disposeBuyer').trim().replace(/\s+/g, ' '),
    accountId: val('disposeAccount'),
    payLater: !!document.getElementById('disposePayLater')?.checked,
    dueDate: val('disposeDueDate')
  };
}

function validateDisposeForm(a, f) {
  if (!f.date || f.date < a.purchaseDate) return 'The disposal date must be on or after the purchase date.';
  if (f.payLater) {
    if (!f.buyer) return 'Enter who bought the asset, so the amount they owe can be tracked.';
    if (f.proceeds <= 0) return 'Enter the disposal value the buyer owes.';
    if (!f.accountId) return 'Choose the income account for the proceeds.';
    if (!f.dueDate || f.dueDate < f.date) return 'The payment due date must be on or after the disposal date.';
  }
  return '';
}

function updateDisposePreview() {
  const a = store.state.fixedAssets.find(x => x.id === document.getElementById('disposeAssetId')?.value);
  const el = document.getElementById('disposePreview');
  if (!a || !el) return;
  const f = readDisposeForm();
  document.getElementById('disposeDueWrap')?.classList.toggle('hidden', !f.payLater);
  if (!f.date || f.date < a.purchaseDate) { el.textContent = 'Pick a date on or after the purchase date.'; return; }
  const nbv = round2(a.cost - accumulatedDepreciationAt(a, f.date));
  const gl = round2(f.proceeds - nbv);
  let how = '';
  if (f.proceeds > 0 && f.accountId) {
    how = f.payLater
      ? ` • ${f.buyer ? escapeHTML(f.buyer) : 'The buyer'} will be added to <b>Debtors</b> for ${formatCurrency(f.proceeds)}`
      : ` • Proceeds recorded as <b>${f.date <= todayISO() ? 'Settled' : 'Forecast'}</b> cash-in`;
  }
  el.innerHTML = `Book value at disposal: <b class="font-mono">${formatCurrency(nbv)}</b> • ${gl >= 0 ? 'Gain' : 'Loss'} on disposal: <b class="font-mono ${gl >= 0 ? 'text-emerald-700' : 'text-red-700'}">${formatCurrency(Math.abs(gl))}</b>${how}`;
}

function assetSaleLabel(a, buyer) {
  return `${a.name}${a.assetTag ? ' (' + a.assetTag + ')' : ''}${buyer ? ' to ' + buyer : ''}`;
}

function buildProceedsEntry(a, f, id) {
  const periods = generatePeriods();
  const idx = periods.findIndex(p => f.date >= p.startStr && f.date <= p.endStr);
  const settled = f.date <= todayISO();
  return normalizeEntry({
    id: id || `tx_assetsale_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
    projectId: store.state.activeProjectId,
    accountId: f.accountId,
    periodIndex: idx !== -1 ? idx : 0,
    periodKey: f.date,
    date: f.date,
    amount: f.proceeds,
    note: `[Asset Disposal] ${assetSaleLabel(a, f.buyer)}`,
    rating: 3,
    isRecurring: 0,
    status: settled ? 'SETTLED' : 'FORECAST',
    actualDate: settled ? f.date : '',
    updatedAt: new Date().toISOString()
  });
}

const creditData = (arapItems, entries) => ({
  parties: store.state.parties || [], arapItems, partyCredits: store.state.partyCredits || [], entries
});

function buildDebtorItem(a, f, existing) {
  // The buyer goes on the customer list so the sale stays tied to a ledger card.
  const party = findOrCreateParty('DEBTOR', f.buyer);
  return {
    partyId: party.id,
    id: existing?.id || `arap_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
    projectId: store.state.activeProjectId,
    kind: 'DEBTOR',
    partyName: party.name,
    reference: [a.assetTag, a.serialNumber ? `S/N ${a.serialNumber}` : ''].filter(Boolean).join(' ') || a.name,
    accountId: f.accountId,
    totalAmount: f.proceeds,
    settledAmount: Math.min(f.proceeds, Number(existing?.settledAmount) || 0),
    dueDate: f.dueDate,
    expectedDate: f.dueDate,
    invoiceDate: f.date,
    autoProject: true,
    notes: `Sale of fixed asset ${a.name}`,
    createdAt: existing?.createdAt || new Date().toISOString()
  };
}

async function confirmDisposeAsset() {
  const a = store.state.fixedAssets.find(x => x.id === document.getElementById('disposeAssetId')?.value);
  if (!a) return;
  const f = readDisposeForm();
  const err = validateDisposeForm(a, f);
  if (err) { showNotice(err, 'error'); return; }
  let proceedsEntry = null;
  let debtor = null;
  if (f.proceeds > 0 && f.accountId) {
    if (f.payLater) {
      debtor = buildDebtorItem(a, f, null);
      // Same rule as any new invoice: the buyer's credit on account is used first.
      const data = onInvoiceSaved(creditData(store.state.arapItems, store.state.entries), debtor, null);
      store.state.arapItems = data.arapItems;
      store.state.partyCredits = data.partyCredits;
      store.state.entries = syncARAPProjectedEntries(data.entries, data.arapItems);
    } else {
      proceedsEntry = buildProceedsEntry(a, f);
      store.state.entries = [...store.state.entries, proceedsEntry];
    }
  }
  const disposed = {
    ...a, status: 'DISPOSED', disposalDate: f.date, disposalProceeds: f.proceeds, buyerName: f.buyer,
    disposalTxId: proceedsEntry ? proceedsEntry.id : '', disposalArapId: debtor ? debtor.id : ''
  };
  store.state.fixedAssets = store.state.fixedAssets.map(x => x.id === a.id ? disposed : x);
  const gl = assetDisposalGainLoss(disposed);
  logAudit(proceedsEntry || { txRef: a.assetTag }, 'ASSET_DISPOSAL', '', proceedsEntry ? proceedsEntry.status : '', f.proceeds,
    `${a.name} disposed on ${f.date}${f.buyer ? ` to ${f.buyer}` : ''}${debtor ? ` (on credit, due ${f.dueDate})` : ''}; ${gl >= 0 ? 'gain' : 'loss'} ${formatCurrency(Math.abs(gl))}`);
  await saveState();
  closeDisposePanel();
  renderAssetRegister();
  renderApp();
  showNotice(`${a.name} disposed${f.buyer ? ` to ${f.buyer}` : ''}. ${gl >= 0 ? 'Gain' : 'Loss'} on disposal: ${formatCurrency(Math.abs(gl))}.${debtor ? ' The amount owed is now in Debtors.' : ''}`, 'success');
}

// Administrators (or roles given the permission) can correct the disposal
// date, value and buyer after the event. Linked cash-in or debtor records
// are updated to match, and the change is written to the audit log.
async function confirmCorrectDisposal() {
  const a = store.state.fixedAssets.find(x => x.id === document.getElementById('disposeAssetId')?.value);
  if (!a || a.status !== 'DISPOSED') return;
  const f = readDisposeForm();
  const err = validateDisposeForm(a, f);
  if (err) { showNotice(err, 'error'); return; }

  let entries = store.state.entries;
  let arapItems = store.state.arapItems;
  let disposalTxId = a.disposalTxId;
  let disposalArapId = a.disposalArapId;
  let partyCredits = store.state.partyCredits || [];
  const cashEntry = entries.find(e => e.id === a.disposalTxId);
  const debtor = arapItems.find(i => i.id === a.disposalArapId);

  if (cashEntry) {
    if (f.proceeds <= 0) {
      showNotice(`The proceeds are recorded as ${cashEntry.txRef}. To remove them, cancel or reverse it in Transactions, then set the value to 0.`, 'error');
      return;
    }
    const rebuilt = buildProceedsEntry(a, f, cashEntry.id);
    const wasSettled = cashEntry.status === 'SETTLED' || cashEntry.status === 'PARTIALLY_SETTLED';
    const updated = {
      ...cashEntry,
      accountId: f.accountId || cashEntry.accountId,
      periodIndex: rebuilt.periodIndex, periodKey: f.date, date: f.date,
      amount: f.proceeds, note: rebuilt.note, updatedAt: new Date().toISOString()
    };
    if (wasSettled) { updated.settledAmount = f.proceeds; updated.actualDate = f.date; updated.status = 'SETTLED'; }
    entries = entries.map(e => e.id === cashEntry.id ? updated : e);
  } else if (debtor) {
    const paid = Number(debtor.settledAmount) || 0;
    if (f.proceeds < paid) {
      showNotice(`${debtor.partyName} has already paid ${formatCurrency(paid)}, so the disposal value cannot be lower than that.`, 'error');
      return;
    }
    const updated = buildDebtorItem(a, { ...f, buyer: f.buyer || debtor.partyName }, debtor);
    // Same rule as editing an invoice: a new buyer gives the old one their credit back.
    const data = onInvoiceSaved(creditData(arapItems, entries), updated, debtor);
    arapItems = data.arapItems;
    partyCredits = data.partyCredits;
    entries = syncARAPProjectedEntries(data.entries, arapItems);
  } else if (f.proceeds > 0 && f.accountId) {
    if (f.payLater) {
      const created = buildDebtorItem(a, f, null);
      const data = onInvoiceSaved(creditData(arapItems, entries), created, null);
      arapItems = data.arapItems;
      partyCredits = data.partyCredits;
      entries = syncARAPProjectedEntries(data.entries, arapItems);
      disposalArapId = created.id;
    } else {
      const created = buildProceedsEntry(a, f);
      entries = [...entries, created];
      disposalTxId = created.id;
    }
  }

  const changes = [];
  if (a.disposalDate !== f.date) changes.push(`date ${a.disposalDate} → ${f.date}`);
  if (round2(a.disposalProceeds) !== f.proceeds) changes.push(`value ${formatCurrency(a.disposalProceeds)} → ${formatCurrency(f.proceeds)}`);
  if ((a.buyerName || '') !== f.buyer) changes.push(`buyer ${a.buyerName || '(none)'} → ${f.buyer || '(none)'}`);
  if (!changes.length && disposalTxId === a.disposalTxId && disposalArapId === a.disposalArapId) {
    closeDisposePanel();
    showNotice('Nothing changed.', 'info');
    return;
  }

  const corrected = { ...a, disposalDate: f.date, disposalProceeds: f.proceeds, buyerName: f.buyer, disposalTxId, disposalArapId };
  store.state.entries = entries;
  store.state.arapItems = arapItems;
  store.state.partyCredits = partyCredits;
  store.state.fixedAssets = store.state.fixedAssets.map(x => x.id === a.id ? corrected : x);
  const linked = entries.find(e => e.id === disposalTxId);
  logAudit(linked || { txRef: a.assetTag || a.name }, 'ASSET_DISPOSAL_EDIT', '', linked ? linked.status : '', f.proceeds,
    `Disposal of ${a.name} corrected: ${changes.join('; ') || 'proceeds now recorded'}`);
  await saveState();
  closeDisposePanel();
  renderAssetRegister();
  renderApp();
  showNotice(`Disposal of ${a.name} corrected.`, 'success');
}

function disposalDebtorStatus(a) {
  const d = store.state.arapItems.find(i => i.id === a.disposalArapId);
  if (!d) return 'debtor item removed';
  const open = round2((Number(d.totalAmount) || 0) - (Number(d.settledAmount) || 0));
  return open > 0.005 ? `buyer owes ${formatCurrency(open)}, due ${escapeHTML(d.dueDate)}` : 'buyer has paid in full';
}

function allocationHistoryHTML(a) {
  const h = a.allocationHistory || [];
  if (!h.length) return '';
  const rows = h.map((x, i) => {
    const until = i < h.length - 1 ? dayBefore(h[i + 1].from) : (a.status === 'DISPOSED' ? a.disposalDate : '');
    return `<tr class="border-t border-zinc-100">
      <td class="px-3 py-1">${x.to ? escapeHTML(x.to) : '<span class="text-zinc-400">Not allocated</span>'}</td>
      <td class="px-3 py-1 font-mono whitespace-nowrap">${escapeHTML(x.from || '')}</td>
      <td class="px-3 py-1 font-mono whitespace-nowrap">${until ? escapeHTML(until) : (i === h.length - 1 ? 'now' : '')}</td>
      <td class="px-3 py-1 text-zinc-500">${escapeHTML(x.by || '')}</td>
    </tr>`;
  }).join('');
  return `
    <div class="text-[11px] font-bold text-slate-700 mt-3 mb-1.5">Allocation history</div>
    <table class="text-[11px] border-collapse">
      <thead><tr class="text-slate-500">
        <th class="px-3 py-1 text-left font-semibold">Allocated to</th>
        <th class="px-3 py-1 text-left font-semibold">From</th>
        <th class="px-3 py-1 text-left font-semibold">Until</th>
        <th class="px-3 py-1 text-left font-semibold">Recorded by</th>
      </tr></thead>
      <tbody>${rows}</tbody>
    </table>`;
}

function renderAssetRegister() {
  const modal = document.getElementById('assetModal');
  if (!modal || modal.classList.contains('hidden')) return;
  const today = todayISO();
  const assets = store.state.fixedAssets || [];
  const active = assets.filter(a => a.status === 'ACTIVE');
  const totalCost = active.reduce((s, a) => s + (Number(a.cost) || 0), 0);
  const accum = active.reduce((s, a) => s + accumulatedDepreciationAt(a, today), 0);
  const nbv = active.reduce((s, a) => s + bookValueAt(a, today), 0);
  const monthIdx = monthIndexOf(today);
  const monthly = active.reduce((s, a) => {
    const start = monthIndexOf(a.purchaseDate);
    return s + (monthIdx >= start && monthIdx < start + a.usefulLifeMonths ? monthlyDepreciation(a) : 0);
  }, 0);
  const card = (label, value, cls = 'text-slate-900') => `
    <div class="p-3.5 rounded-xl bg-white border border-slate-200">
      <div class="text-[11px] font-semibold uppercase tracking-wider text-slate-500">${label}</div>
      <div class="text-base font-bold font-mono mt-1 ${cls}">${value}</div>
    </div>`;
  document.getElementById('assetSummaryCards').innerHTML =
    card('Assets', `${active.length} active${assets.length - active.length ? ` • ${assets.length - active.length} disposed` : ''}`) +
    card('Cost (active)', formatCurrency(totalCost)) +
    card('Accum. depreciation', formatCurrency(accum), 'text-amber-700') +
    card('Net book value', formatCurrency(nbv), 'text-emerald-700') +
    card('Depreciation this month', formatCurrency(monthly), 'text-slate-700');

  const accMap = new Map(store.state.accounts.map(x => [x.id, x]));
  const rows = assets.map(a => {
    const acc = accMap.get(a.accountId);
    const pay = store.state.entries.find(e => e.id === a.linkedTxId);
    const isOpen = store.expandedAssetId === a.id;
    const statusChip = a.status === 'DISPOSED'
      ? `<span class="px-1.5 py-0.5 rounded text-[10px] font-semibold bg-slate-200 text-slate-700">Disposed ${escapeHTML(a.disposalDate)}</span>`
      : `<span class="px-1.5 py-0.5 rounded text-[10px] font-semibold bg-emerald-100 text-emerald-800">Active</span>`;
    const schedule = isOpen ? `
      <tr class="bg-amber-50/40">
        <td colspan="10" class="px-4 py-3">
          <div class="text-[11px] font-bold text-slate-700 mb-1.5">Annual depreciation schedule — ${escapeHTML(a.name)}</div>
          <table class="text-[11px] border-collapse">
            <thead><tr class="text-slate-500">
              <th class="px-3 py-1 text-left font-semibold">Year</th>
              <th class="px-3 py-1 text-right font-semibold">Opening book value</th>
              <th class="px-3 py-1 text-right font-semibold">Depreciation</th>
              <th class="px-3 py-1 text-right font-semibold">Closing book value</th>
            </tr></thead>
            <tbody>${assetYearlySchedule(a).map(r => `
              <tr class="border-t border-amber-100">
                <td class="px-3 py-1 font-mono">${r.year}</td>
                <td class="px-3 py-1 whitespace-nowrap text-right font-mono">${formatCurrency(r.opening)}</td>
                <td class="px-3 py-1 whitespace-nowrap text-right font-mono text-amber-700">${formatCurrency(r.charge)}</td>
                <td class="px-3 py-1 whitespace-nowrap text-right font-mono">${formatCurrency(r.closing)}${r.disposedThisYear ? ' <span class="text-slate-500">(disposed)</span>' : ''}</td>
              </tr>`).join('')}
            </tbody>
          </table>
          ${a.status === 'DISPOSED' ? `<div class="mt-1.5 text-[11px] text-slate-600">Disposed ${escapeHTML(a.disposalDate)}${a.buyerName ? ` to <b>${escapeHTML(a.buyerName)}</b>` : ''} • Disposal value ${formatCurrency(a.disposalProceeds)} • ${assetDisposalGainLoss(a) >= 0 ? 'gain' : 'loss'} on disposal ${formatCurrency(Math.abs(assetDisposalGainLoss(a)))}${a.disposalArapId ? ` • ${disposalDebtorStatus(a)}` : ''}</div>` : ''}
          ${allocationHistoryHTML(a)}
        </td>
      </tr>` : '';
    return `
      <tr class="hover:bg-slate-50 align-top">
        <td class="px-3 py-2 text-xs"><div class="font-semibold text-slate-900">${escapeHTML(a.name)}</div><div class="font-mono text-[10px] text-slate-500">${escapeHTML([a.assetTag, a.serialNumber ? 'S/N ' + a.serialNumber : ''].filter(Boolean).join(' • '))}</div>${a.status === 'ACTIVE' && a.allocatedTo ? `<div class="text-[11px] text-slate-600 mt-0.5">Allocated to ${escapeHTML(a.allocatedTo)}</div>` : ''}${a.status === 'DISPOSED' && a.buyerName ? `<div class="text-[11px] text-slate-600 mt-0.5">Sold to ${escapeHTML(a.buyerName)}</div>` : ''}</td>
        <td class="px-3 py-2 text-[11px] text-slate-700">${acc ? `<span class="font-mono text-amber-700">${escapeHTML(acc.code)}</span> ${escapeHTML(acc.name)}` : '—'}</td>
        <td class="px-3 py-2 whitespace-nowrap font-mono text-[11px] text-slate-700 whitespace-nowrap">${escapeHTML(a.purchaseDate)}</td>
        <td class="px-3 py-2 whitespace-nowrap text-right font-mono text-xs">${formatCurrency(a.cost)}</td>
        <td class="px-3 py-2 whitespace-nowrap text-right font-mono text-[11px] text-slate-600 whitespace-nowrap">${round2(a.usefulLifeMonths / 12)} yrs<div>${formatCurrency(monthlyDepreciation(a))}/mo</div></td>
        <td class="px-3 py-2 whitespace-nowrap text-right font-mono text-xs text-amber-700">${formatCurrency(accumulatedDepreciationAt(a, today))}</td>
        <td class="px-3 py-2 whitespace-nowrap text-right font-mono text-xs font-semibold text-emerald-700">${formatCurrency(bookValueAt(a, today))}</td>
        <td class="px-3 py-2">${hpPaymentCellHTML(a) || (pay ? `${statusBadgeHTML(pay.status)}<div class="font-mono text-[10px] text-slate-500 mt-0.5">${escapeHTML(pay.txRef)}</div>` : '<span class="text-[11px] text-slate-400">Not linked</span>')}</td>
        <td class="px-3 py-2">${statusChip}</td>
        <td class="px-3 py-2"><div class="flex flex-wrap justify-end gap-1">
          <button type="button" onclick="toggleAssetSchedule('${escapeHTML(a.id)}')" class="btn btn-secondary btn-xs">${isOpen ? 'Hide' : 'Schedule'}</button>
          ${a.status === 'ACTIVE' ? `
            <button type="button" onclick="editAsset('${escapeHTML(a.id)}')" class="btn btn-secondary btn-xs">Edit</button>
            <button type="button" onclick="openDisposePanel('${escapeHTML(a.id)}')" class="btn btn-danger btn-xs">Dispose</button>` : `
            <button type="button" onclick="openCorrectDisposalPanel('${escapeHTML(a.id)}')" class="btn btn-secondary btn-xs">Correct disposal</button>`}
          <button type="button" onclick="deleteAsset('${escapeHTML(a.id)}')" class="btn btn-danger btn-xs">Delete</button>
        </div></td>
      </tr>${schedule}`;
  }).join('');

  document.getElementById('assetListContainer').innerHTML = `
    <table class="w-full text-left border-collapse">
      <thead class="bg-slate-100 text-[11px] uppercase tracking-wider text-slate-600">
        <tr>
          <th class="px-3 py-2 font-semibold">Asset</th>
          <th class="px-3 py-2 font-semibold">CAPEX account</th>
          <th class="px-3 py-2 font-semibold">Purchased</th>
          <th class="px-3 py-2 font-semibold text-right">Cost</th>
          <th class="px-3 py-2 font-semibold text-right">Life</th>
          <th class="px-3 py-2 font-semibold text-right">Accum. dep.</th>
          <th class="px-3 py-2 font-semibold text-right">Book value</th>
          <th class="px-3 py-2 font-semibold">Payment</th>
          <th class="px-3 py-2 font-semibold">Status</th>
          <th class="px-3 py-2 font-semibold text-right">Actions</th>
        </tr>
      </thead>
      <tbody class="divide-y divide-slate-100">
        ${rows || '<tr><td colspan="10" class="px-4 py-10 text-center text-xs text-slate-400">No fixed assets yet. Add one above.</td></tr>'}
      </tbody>
    </table>`;
}

export {
  accumulatedDepreciationAt,
  assetDisposalGainLoss,
  assetYearlySchedule,
  bookValueAt,
  buildAssetPaymentEntry,
  capexAccountOptionsHTML,
  closeAssetModal,
  closeDisposePanel,
  confirmDisposeAsset,
  dayBefore,
  deleteAsset,
  depreciableBase,
  depreciationBetween,
  editAsset,
  handleAssetSubmit,
  monthIndexOf,
  monthlyDepreciation,
  openAssetModal,
  openDisposePanel,
  openCorrectDisposalPanel,
  confirmCorrectDisposal,
  allocationHistoryHTML,
  lastAllocation,
  readAssetForm,
  renderAssetRegister,
  resetAssetForm,
  runAssetPreFlightCheck,
  simulateAssetForm,
  toggleAssetSchedule,
  updateDisposePreview
};
