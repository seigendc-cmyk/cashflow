/**
 * Settings screens: company, defaults and printing tabs.
 */

import { store } from '../core/store.js';
import { currentAgeBands, parseAgeBands } from '../core/age-bands.js';
import { renderApp } from '../dashboard/grid.js';
import { renderPrintingTab } from '../printing/print-profiles.js';
import { applyCompanyBranding } from './branding.js';
import { getLowCashThreshold } from './defaults.js';
import { saveAppSettings } from './settings-store.js';
import { isSignInEnabled } from '../staff/permissions.js';
import { renderStaffTab } from '../staff/staff-admin.js';
import { logAudit, round2, showNotice } from '../transactions/lifecycle.js';
import { currencyOptionsHTML, escapeHTML } from '../core/format.js';
import { setActiveNav, showPage } from '../ui/router.js';

// ---------------- Settings modal ----------------
function openSettingsModal(tab = 'COMPANY') {
  store.staffUi = { pinResetUserId: null, revealCode: '' };
  showPage('settings', tab === 'STAFF' ? 'staff' : 'settings');
  switchSettingsTab(tab);
}

function closeSettingsModal() {
  showPage('dashboard');
  store.staffUi.revealCode = '';
}

function switchSettingsTab(tab) {
  store.settingsTab = ['COMPANY', 'DEFAULTS', 'PRINTING', 'STAFF'].includes(tab) ? tab : 'COMPANY';
  ['COMPANY', 'DEFAULTS', 'PRINTING', 'STAFF'].forEach(t => {
    const b = document.getElementById(`setTab-${t}`);
    if (b) b.setAttribute('aria-selected', String(t === store.settingsTab));
  });
  if (!document.getElementById('settingsModal')?.classList.contains('hidden')) {
    setActiveNav(store.settingsTab === 'STAFF' ? 'staff' : 'settings');
  }
  renderSettingsTab();
}

const inputCls = 'field';
const labelCls = 'label';

function renderSettingsTab() {
  const el = document.getElementById('settingsContent');
  if (!el) return;
  if (store.settingsTab === 'COMPANY') el.innerHTML = renderCompanyTab();
  else if (store.settingsTab === 'DEFAULTS') el.innerHTML = renderDefaultsTab();
  else if (store.settingsTab === 'PRINTING') el.innerHTML = renderPrintingTab();
  else el.innerHTML = renderStaffTab();
}

function renderCompanyTab() {
  const c = store.appSettings.company;
  const field = (id, label, value, extra = '') => `
    <div>
      <label for="${id}" class="${labelCls}">${label}</label>
      <input id="${id}" type="text" value="${escapeHTML(value)}" ${extra} class="${inputCls}" />
    </div>`;
  return `
    <form onsubmit="saveCompanySettings(event)" class="space-y-4">
      <div class="grid grid-cols-1 sm:grid-cols-2 gap-3">
        ${field('setCompanyName', 'Registered company name', c.companyName, 'placeholder="e.g. Acme Holdings (Pvt) Ltd"')}
        ${field('setTradingName', 'Trading name (shown in the header)', c.tradingName, 'placeholder="e.g. Acme Logistics"')}
        ${field('setRegNumber', 'Registration number', c.regNumber)}
        ${field('setTaxId', 'Tax ID / VAT number', c.taxId)}
        ${field('setPhone', 'Phone', c.phone)}
        ${field('setEmail', 'Email', c.email, 'type="email"')}
        <div class="sm:col-span-2">
          <label for="setAddress" class="${labelCls}">Address</label>
          <textarea id="setAddress" rows="2" class="${inputCls}">${escapeHTML(c.address)}</textarea>
        </div>
      </div>
      <div class="flex flex-wrap items-center gap-4 p-3 rounded-xl bg-slate-50 border border-slate-200">
        <div class="w-20 h-20 rounded-lg bg-white border border-slate-200 flex items-center justify-center overflow-hidden">
          ${c.logoDataUrl ? `<img id="setLogoPreview" src="${c.logoDataUrl}" alt="Company logo" class="max-w-full max-h-full object-contain" />` : '<span class="text-[11px] text-slate-400">No logo</span>'}
        </div>
        <div class="space-y-1.5">
          <label for="setLogoFile" class="${labelCls}">Logo (PNG/JPG, shown in the header and on printouts)</label>
          <input id="setLogoFile" type="file" accept="image/*" onchange="handleLogoUpload(event)" class="text-xs" />
          ${c.logoDataUrl ? `<button type="button" onclick="removeCompanyLogo()" class="btn btn-link block">Remove logo</button>` : ''}
        </div>
      </div>
      <div class="flex justify-end"><button type="submit" class="btn btn-primary btn-sm">Save Company Details</button></div>
    </form>`;
}

async function saveCompanySettings(event) {
  event.preventDefault();
  const v = id => document.getElementById(id).value.trim();
  Object.assign(store.appSettings.company, {
    companyName: v('setCompanyName'), tradingName: v('setTradingName'), regNumber: v('setRegNumber'),
    taxId: v('setTaxId'), phone: v('setPhone'), email: v('setEmail'), address: v('setAddress')
  });
  logAudit(null, 'SETTINGS', '', '', 0, 'Company details updated');
  await saveAppSettings();
  applyCompanyBranding();
  showNotice('Company details saved.', 'success');
}

function handleLogoUpload(event) {
  const file = event.target.files && event.target.files[0];
  if (!file) return;
  if (!/^image\//.test(file.type)) { showNotice('Please choose an image file.', 'error'); return; }
  const reader = new FileReader();
  reader.onload = () => {
    const img = new Image();
    img.onload = async () => {
      const max = 240;
      const scale = Math.min(1, max / Math.max(img.width, img.height));
      const canvas = document.createElement('canvas');
      canvas.width = Math.max(1, Math.round(img.width * scale));
      canvas.height = Math.max(1, Math.round(img.height * scale));
      canvas.getContext('2d').drawImage(img, 0, 0, canvas.width, canvas.height);
      store.appSettings.company.logoDataUrl = canvas.toDataURL('image/png');
      logAudit(null, 'SETTINGS', '', '', 0, 'Company logo updated');
      await saveAppSettings();
      applyCompanyBranding();
      renderSettingsTab();
      showNotice('Logo saved.', 'success');
    };
    img.onerror = () => showNotice('That image could not be read.', 'error');
    img.src = reader.result;
  };
  reader.readAsDataURL(file);
}

async function removeCompanyLogo() {
  store.appSettings.company.logoDataUrl = '';
  await saveAppSettings();
  applyCompanyBranding();
  renderSettingsTab();
}

function renderDefaultsTab() {
  const d = store.appSettings.defaults;
  const pp = store.appSettings.people;
  const opt = (val, label, cur) => `<option value="${val}" ${String(val) === String(cur) ? 'selected' : ''}>${label}</option>`;
  const activeProj = store.state.projects.find(p => p.id === store.state.activeProjectId);
  return `
    <form onsubmit="saveDefaultsSettings(event)" class="space-y-5">
      <section class="space-y-3">
        <h4 class="text-xs font-bold uppercase tracking-wider text-slate-600">New-project defaults</h4>
        <div class="grid grid-cols-1 sm:grid-cols-3 gap-3">
          <div><label for="defCurrency" class="${labelCls}">Currency</label><select id="defCurrency" class="${inputCls}">${currencyOptionsHTML(d.currency)}</select></div>
          <div><label for="defGranularity" class="${labelCls}">Period type</label><select id="defGranularity" class="${inputCls}">
            ${opt('DAY', 'Day', d.granularity)}${opt('WEEK', 'Week', d.granularity)}${opt('MONTH', 'Month', d.granularity)}${opt('YEAR', 'Year', d.granularity)}</select></div>
          <div><label for="defPeriods" class="${labelCls}">Number of periods</label><select id="defPeriods" class="${inputCls}">
            ${[6, 12, 18, 24, 36, 48, 60].map(n => opt(n, `${n} periods`, d.periodCount)).join('')}</select></div>
          <div><label for="defStartRule" class="${labelCls}">Start date</label><select id="defStartRule" class="${inputCls}">
            ${opt('FIRST_OF_MONTH', '1st of the current month', d.startRule)}${opt('FIRST_OF_NEXT_MONTH', '1st of next month', d.startRule)}${opt('TODAY', 'Today', d.startRule)}${opt('CUSTOM', 'A fixed date…', d.startRule)}</select></div>
          <div><label for="defCustomStart" class="${labelCls}">Fixed start date (if chosen)</label><input id="defCustomStart" type="date" value="${escapeHTML(d.customStartDate)}" class="${inputCls}" /></div>
          <div><label for="defLiquidity" class="${labelCls}">OpEx funding pool</label><select id="defLiquidity" class="${inputCls}">
            ${opt('OPEN_PLUS_REALISED', 'Opening + Realised Cash-Ins', d.liquidityMode)}${opt('BROUGHT_FORWARD_ONLY', 'Brought Forward Only', d.liquidityMode)}</select></div>
          <div><label for="defTerms" class="${labelCls}">Debtor/Creditor payment terms (days)</label><input id="defTerms" type="number" min="0" max="365" step="1" value="${Number(d.arapTermsDays) || 0}" class="${inputCls} font-mono" /></div>
          <div class="sm:col-span-2"><label for="defAgeBands" class="${labelCls}">Age bands for debtors and creditors (days past due, comma-separated)</label><input id="defAgeBands" type="text" inputmode="numeric" value="${escapeHTML(currentAgeBands().join(', '))}" placeholder="4, 8" class="${inputCls} font-mono" data-help="age-bands-field" /></div>
        </div>
        <p class="text-[11px] text-slate-500">Used when creating a new project, and to pre-fill due dates on new debtor/creditor invoices (today + terms).</p>
      </section>

      <section class="space-y-3">
        <h4 class="text-xs font-bold uppercase tracking-wider text-slate-600">Low-cash warning — ${escapeHTML(activeProj?.name || 'this project')}</h4>
        <div class="grid grid-cols-1 sm:grid-cols-3 gap-3 items-end">
          <div><label for="defLowCash" class="${labelCls}">Warn below (${escapeHTML(store.state.currency)})</label><input id="defLowCash" type="number" min="0" step="0.01" value="${getLowCashThreshold() || ''}" placeholder="0 = off" class="${inputCls} font-mono" /></div>
          <p class="sm:col-span-2 text-[11px] text-slate-500">Each project has its own level, in its own currency. Periods whose projected closing balance falls below it are highlighted amber in the grid, with a warning above the summary cards.</p>
        </div>
      </section>

      <section class="space-y-3">
        <h4 class="text-xs font-bold uppercase tracking-wider text-slate-600">People on the audit trail</h4>
        <div class="grid grid-cols-1 sm:grid-cols-2 gap-3">
          <div><label for="defOperator" class="${labelCls}">Operator name (records changes)</label><input id="defOperator" type="text" value="${escapeHTML(pp.operatorName)}" placeholder="e.g. Treasury Admin" class="${inputCls}" /></div>
          <div><label for="defApprover" class="${labelCls}">Approver name (approvals & rejections)</label><input id="defApprover" type="text" value="${escapeHTML(pp.approverName)}" placeholder="e.g. Finance Director" class="${inputCls}" /></div>
        </div>
        <p class="text-[11px] text-slate-500">${isSignInEnabled() ? 'Staff sign-in is on, so the audit log records the signed-in person instead of these names.' : 'Used in the audit log while staff sign-in is off. Once staff sign in, the signed-in person is recorded instead.'}</p>
      </section>

      <div class="flex justify-end"><button type="submit" class="btn btn-primary btn-sm">Save Defaults &amp; Warnings</button></div>
    </form>`;
}

async function saveDefaultsSettings(event) {
  event.preventDefault();
  const v = id => document.getElementById(id).value;
  if (v('defStartRule') === 'CUSTOM' && !v('defCustomStart')) { showNotice('Pick the fixed start date, or choose another start rule.', 'error'); return; }
  const bands = parseAgeBands(v('defAgeBands'));
  if (!bands.ok) { showNotice('Age bands: ' + bands.error, 'error'); return; }
  Object.assign(store.appSettings.defaults, {
    currency: v('defCurrency'), granularity: v('defGranularity'), periodCount: Number(v('defPeriods')) || 12,
    startRule: v('defStartRule'), customStartDate: v('defCustomStart'), liquidityMode: v('defLiquidity'),
    arapTermsDays: Math.max(0, Math.min(365, parseInt(v('defTerms'), 10) || 0)),
    ageBands: bands.ends
  });
  store.appSettings.people = { operatorName: v('defOperator').trim(), approverName: v('defApprover').trim() };
  store.appSettings.lowCash = { ...(store.appSettings.lowCash || {}), [store.state.activeProjectId]: round2(Math.max(0, parseFloat(v('defLowCash')) || 0)) };
  logAudit(null, 'SETTINGS', '', '', 0, 'Defaults, low-cash warning or audit names updated');
  await saveAppSettings();
  const cur = document.getElementById('newProjectCurrency');
  if (cur) cur.value = store.appSettings.defaults.currency;
  renderApp();
  showNotice('Defaults and warnings saved.', 'success');
}

export {
  closeSettingsModal,
  handleLogoUpload,
  inputCls,
  labelCls,
  openSettingsModal,
  removeCompanyLogo,
  renderCompanyTab,
  renderDefaultsTab,
  renderSettingsTab,
  saveCompanySettings,
  saveDefaultsSettings,
  switchSettingsTab
};
