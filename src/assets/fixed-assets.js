/**
 * Fixed assets: straight-line depreciation, register and disposals.
 */

import { store } from '../core/store.js';
import { formatISODate, generatePeriods, parseLocalDate } from '../core/dates.js';
import { renderApp } from '../dashboard/grid.js';
import { calculateProjection } from '../projection/engine.js';
import { can } from '../staff/permissions.js';
import { saveState } from '../storage/database.js';
import { TX_STATUS_META, logAudit, normalizeEntry, projectedAmount, round2, showNotice, statusBadgeHTML, todayISO } from '../transactions/lifecycle.js';
import { escapeHTML, formatCurrency } from '../ui/header-menu.js';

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
  document.getElementById('assetModal').classList.remove('hidden');
  renderAssetRegister();
}

function closeAssetModal() {
  const m = document.getElementById('assetModal');
  if (m) m.classList.add('hidden');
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
    paymentStatus: document.getElementById('assetPaymentStatus').value
  };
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
  const fields = {
    name: f.name, assetTag: f.assetTag, accountId: f.accountId, purchaseDate: f.purchaseDate,
    cost: f.cost, residualValue: f.residualValue, usefulLifeMonths: f.usefulLifeMonths, notes: f.notes
  };
  if (f.editId) {
    store.state.fixedAssets = store.state.fixedAssets.map(a => a.id === f.editId ? { ...a, ...fields } : a);
    if (r.paymentEntry) {
      logAudit(r.paymentEntry, 'ASSET_EDIT', r.paymentEntry.status, r.paymentEntry.status, f.cost, `Linked payment updated from asset ${f.name}`);
      store.state.entries = r.candidateEntries;
    } else {
      const existing = store.state.fixedAssets.find(a => a.id === f.editId);
      if (existing?.linkedTxId && store.state.entries.some(e => e.id === existing.linkedTxId)) {
        showNotice('Asset updated. Its purchase payment is already approved or paid, so it was left unchanged.', 'info');
      }
    }
  } else {
    const asset = {
      id: `fa_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
      projectId: store.state.activeProjectId,
      ...fields,
      status: 'ACTIVE', disposalDate: '', disposalProceeds: 0,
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
  if (!window.confirm(`Delete ${a.name} from the register? This cannot be undone.`)) return;
  store.state.fixedAssets = store.state.fixedAssets.filter(x => x.id !== id);
  const linked = [a.linkedTxId, a.disposalTxId].map(tid => store.state.entries.find(e => e.id === tid)).filter(Boolean);
  logAudit(linked[0] || { txRef: a.assetTag }, 'ASSET_DELETE', '', '', a.cost, `Fixed asset ${a.name} deleted from register`);
  await saveState();
  if (store.expandedAssetId === id) store.expandedAssetId = null;
  renderAssetRegister();
  renderApp();
  showNotice(linked.length
    ? `${a.name} deleted. Its cashflow item(s) ${linked.map(e => e.txRef).join(', ')} were kept; cancel them in the Transaction Register if they no longer apply.`
    : `${a.name} deleted.`, 'info');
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
  const a = store.state.fixedAssets.find(x => x.id === id);
  if (!a) return;
  const inAccounts = store.state.accounts.filter(x => x.type === 'IN' && x.level === 2);
  const defaultIn = inAccounts.find(x => /grant|capital|other/i.test(x.name)) || inAccounts[0];
  const panel = document.getElementById('assetDisposePanel');
  panel.classList.remove('hidden');
  panel.innerHTML = `
    <div class="flex items-center justify-between">
      <div class="text-xs font-bold text-rose-900">Dispose of ${escapeHTML(a.name)} ${a.assetTag ? `(${escapeHTML(a.assetTag)})` : ''}</div>
      <button type="button" onclick="closeDisposePanel()" class="text-[11px] font-semibold text-slate-600 underline cursor-pointer">Back</button>
    </div>
    <input type="hidden" id="disposeAssetId" value="${escapeHTML(a.id)}" />
    <div class="grid grid-cols-1 sm:grid-cols-3 gap-3">
      <div>
        <label for="disposeDate" class="block text-[11px] font-semibold text-slate-700 mb-1">Disposal date</label>
        <input id="disposeDate" type="date" min="${escapeHTML(a.purchaseDate)}" value="${todayISO() < a.purchaseDate ? a.purchaseDate : todayISO()}" oninput="updateDisposePreview()" class="w-full px-2.5 py-1.5 rounded-lg border border-slate-300 text-xs font-mono bg-white" />
      </div>
      <div>
        <label for="disposeProceeds" class="block text-[11px] font-semibold text-slate-700 mb-1">Sale proceeds (<span data-currency-label>${escapeHTML(store.state.currency)}</span>)</label>
        <input id="disposeProceeds" type="number" step="0.01" min="0" value="0" oninput="updateDisposePreview()" class="w-full px-2.5 py-1.5 rounded-lg border border-slate-300 text-xs font-mono bg-white" />
      </div>
      <div>
        <label for="disposeAccount" class="block text-[11px] font-semibold text-slate-700 mb-1">Record proceeds as Cash-In to</label>
        <select id="disposeAccount" class="w-full px-2.5 py-1.5 rounded-lg border border-slate-300 text-xs bg-white">
          <option value="">Don't record in cashflow</option>
          ${inAccounts.map(x => `<option value="${escapeHTML(x.id)}" ${defaultIn && x.id === defaultIn.id ? 'selected' : ''}>${escapeHTML(x.code)} — ${escapeHTML(x.name)}</option>`).join('')}
        </select>
      </div>
    </div>
    <div id="disposePreview" class="text-xs text-slate-700"></div>
    <div class="flex justify-end">
      <button type="button" onclick="confirmDisposeAsset()" class="px-4 py-2 rounded-lg text-xs font-semibold text-white bg-rose-600 hover:bg-rose-500 cursor-pointer">Confirm Disposal</button>
    </div>
  `;
  updateDisposePreview();
  panel.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
}

function updateDisposePreview() {
  const a = store.state.fixedAssets.find(x => x.id === document.getElementById('disposeAssetId')?.value);
  const el = document.getElementById('disposePreview');
  if (!a || !el) return;
  const dateStr = document.getElementById('disposeDate').value;
  const proceeds = round2(parseFloat(document.getElementById('disposeProceeds').value) || 0);
  if (!dateStr || dateStr < a.purchaseDate) { el.textContent = 'Pick a date on or after the purchase date.'; return; }
  const nbv = round2(a.cost - accumulatedDepreciationAt(a, dateStr));
  const gl = round2(proceeds - nbv);
  el.innerHTML = `Book value at disposal: <b class="font-mono">${formatCurrency(nbv)}</b> • ${gl >= 0 ? 'Gain' : 'Loss'} on disposal: <b class="font-mono ${gl >= 0 ? 'text-emerald-700' : 'text-rose-700'}">${formatCurrency(Math.abs(gl))}</b>${proceeds > 0 ? ` • Proceeds will be recorded as <b>${dateStr <= todayISO() ? 'Settled' : 'Forecast'}</b> cash-in` : ''}`;
}

async function confirmDisposeAsset() {
  const a = store.state.fixedAssets.find(x => x.id === document.getElementById('disposeAssetId')?.value);
  if (!a) return;
  const dateStr = document.getElementById('disposeDate').value;
  const proceeds = round2(parseFloat(document.getElementById('disposeProceeds').value) || 0);
  const inAccountId = document.getElementById('disposeAccount').value;
  if (!dateStr || dateStr < a.purchaseDate) { showNotice('The disposal date must be on or after the purchase date.', 'error'); return; }
  let proceedsEntry = null;
  if (proceeds > 0 && inAccountId) {
    const periods = generatePeriods();
    const idx = periods.findIndex(p => dateStr >= p.startStr && dateStr <= p.endStr);
    proceedsEntry = normalizeEntry({
      id: `tx_assetsale_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
      projectId: store.state.activeProjectId,
      accountId: inAccountId,
      periodIndex: idx !== -1 ? idx : 0,
      periodKey: dateStr,
      date: dateStr,
      amount: proceeds,
      note: `[Asset Disposal] ${a.name}${a.assetTag ? ' (' + a.assetTag + ')' : ''}`,
      rating: 3,
      isRecurring: 0,
      status: dateStr <= todayISO() ? 'SETTLED' : 'FORECAST',
      actualDate: dateStr <= todayISO() ? dateStr : '',
      updatedAt: new Date().toISOString()
    });
    store.state.entries = [...store.state.entries, proceedsEntry];
  }
  const disposed = { ...a, status: 'DISPOSED', disposalDate: dateStr, disposalProceeds: proceeds, disposalTxId: proceedsEntry ? proceedsEntry.id : '' };
  store.state.fixedAssets = store.state.fixedAssets.map(x => x.id === a.id ? disposed : x);
  const gl = assetDisposalGainLoss(disposed);
  logAudit(proceedsEntry || { txRef: a.assetTag }, 'ASSET_DISPOSAL', '', proceedsEntry ? proceedsEntry.status : '', proceeds,
    `${a.name} disposed on ${dateStr}; ${gl >= 0 ? 'gain' : 'loss'} ${formatCurrency(Math.abs(gl))}`);
  await saveState();
  closeDisposePanel();
  renderAssetRegister();
  renderApp();
  showNotice(`${a.name} disposed. ${gl >= 0 ? 'Gain' : 'Loss'} on disposal: ${formatCurrency(Math.abs(gl))}.`, 'success');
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
          ${a.status === 'DISPOSED' ? `<div class="mt-1.5 text-[11px] text-slate-600">Proceeds ${formatCurrency(a.disposalProceeds)} • ${assetDisposalGainLoss(a) >= 0 ? 'gain' : 'loss'} on disposal ${formatCurrency(Math.abs(assetDisposalGainLoss(a)))}</div>` : ''}
        </td>
      </tr>` : '';
    return `
      <tr class="hover:bg-slate-50 align-top">
        <td class="px-3 py-2 text-xs"><div class="font-semibold text-slate-900">${escapeHTML(a.name)}</div><div class="font-mono text-[10px] text-slate-500">${escapeHTML(a.assetTag || '')}</div></td>
        <td class="px-3 py-2 text-[11px] text-slate-700">${acc ? `<span class="font-mono text-amber-700">${escapeHTML(acc.code)}</span> ${escapeHTML(acc.name)}` : '—'}</td>
        <td class="px-3 py-2 whitespace-nowrap font-mono text-[11px] text-slate-700 whitespace-nowrap">${escapeHTML(a.purchaseDate)}</td>
        <td class="px-3 py-2 whitespace-nowrap text-right font-mono text-xs">${formatCurrency(a.cost)}</td>
        <td class="px-3 py-2 whitespace-nowrap text-right font-mono text-[11px] text-slate-600 whitespace-nowrap">${round2(a.usefulLifeMonths / 12)} yrs<div>${formatCurrency(monthlyDepreciation(a))}/mo</div></td>
        <td class="px-3 py-2 whitespace-nowrap text-right font-mono text-xs text-amber-700">${formatCurrency(accumulatedDepreciationAt(a, today))}</td>
        <td class="px-3 py-2 whitespace-nowrap text-right font-mono text-xs font-semibold text-emerald-700">${formatCurrency(bookValueAt(a, today))}</td>
        <td class="px-3 py-2">${pay ? `${statusBadgeHTML(pay.status)}<div class="font-mono text-[10px] text-slate-500 mt-0.5">${escapeHTML(pay.txRef)}</div>` : '<span class="text-[11px] text-slate-400">Not linked</span>'}</td>
        <td class="px-3 py-2">${statusChip}</td>
        <td class="px-3 py-2"><div class="flex flex-wrap justify-end gap-1">
          <button type="button" onclick="toggleAssetSchedule('${escapeHTML(a.id)}')" class="px-2 py-1 rounded-md text-[11px] font-semibold border border-slate-200 bg-white hover:bg-slate-100 cursor-pointer">${isOpen ? 'Hide' : 'Schedule'}</button>
          ${a.status === 'ACTIVE' ? `
            <button type="button" onclick="editAsset('${escapeHTML(a.id)}')" class="px-2 py-1 rounded-md text-[11px] font-semibold border border-slate-200 bg-white hover:bg-slate-100 cursor-pointer">Edit</button>
            <button type="button" onclick="openDisposePanel('${escapeHTML(a.id)}')" class="px-2 py-1 rounded-md text-[11px] font-semibold border border-rose-200 bg-white text-rose-700 hover:bg-rose-50 cursor-pointer">Dispose</button>` : ''}
          <button type="button" onclick="deleteAsset('${escapeHTML(a.id)}')" class="px-2 py-1 rounded-md text-[11px] font-semibold text-slate-500 hover:text-rose-700 cursor-pointer">Delete</button>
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
  readAssetForm,
  renderAssetRegister,
  resetAssetForm,
  runAssetPreFlightCheck,
  simulateAssetForm,
  toggleAssetSchedule,
  updateDisposePreview
};
