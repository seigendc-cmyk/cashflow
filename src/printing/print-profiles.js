/**
 * Print profiles and page CSS.
 */

import { store } from '../core/store.js';
import { inputCls, labelCls, renderSettingsTab } from '../settings/settings-page.js';
import { PAPER_SIZES, saveAppSettings } from '../settings/settings-store.js';
import { showNotice } from '../transactions/lifecycle.js';
import { escapeHTML } from '../ui/header-menu.js';

// ---------------- Printing ----------------
function getDefaultPrintProfile() {
  const list = store.appSettings.printing.profiles;
  return list.find(p => p.isDefault) || list[0];
}

function populatePrintProfileSelect() {
  const sel = document.getElementById('printProfileSelect');
  if (!sel) return;
  const def = getDefaultPrintProfile();
  sel.innerHTML = store.appSettings.printing.profiles.map(p =>
    `<option value="${escapeHTML(p.id)}" ${def && p.id === def.id ? 'selected' : ''}>🖨 ${escapeHTML(p.name)}</option>`).join('');
}

function printProfileCSS(profile) {
  const p = profile || getDefaultPrintProfile() || {};
  const size = PAPER_SIZES[p.paperSize] || 'A4';
  const isRoll = p.paperSize === '80mm' || p.paperSize === '58mm';
  const orientation = isRoll ? '' : ` ${p.orientation === 'portrait' ? 'portrait' : 'landscape'}`;
  const margin = Math.max(0, Math.min(40, Number(p.marginMm) || 0));
  const scale = Math.max(30, Math.min(200, Number(p.scalePct) || 100)) / 100;
  return `@page { size: ${size}${orientation}; margin: ${margin}mm; }
    body { zoom: ${scale}; -webkit-print-color-adjust: exact; print-color-adjust: exact; }
    @media print { body { padding: 0 !important; } }`;
}

function renderPrintingTab() {
  const list = store.appSettings.printing.profiles;
  const opt = (val, label, cur) => `<option value="${val}" ${val === cur ? 'selected' : ''}>${label}</option>`;
  const rows = list.map(p => `
    <tr class="hover:bg-slate-50">
      <td class="px-3 py-2"><input type="radio" name="defaultPrintProfile" ${p.isDefault ? 'checked' : ''} onchange="setDefaultPrintProfile('${escapeHTML(p.id)}')" aria-label="Make ${escapeHTML(p.name)} the default" /></td>
      <td class="px-3 py-2 text-xs font-semibold text-slate-900">${escapeHTML(p.name)}</td>
      <td class="px-3 py-2 text-xs">${escapeHTML(p.paperSize)}</td>
      <td class="px-3 py-2 text-xs">${escapeHTML(p.orientation)}</td>
      <td class="px-3 py-2 text-xs font-mono text-right">${Number(p.marginMm)} mm</td>
      <td class="px-3 py-2 text-xs font-mono text-right">${Number(p.scalePct)}%</td>
      <td class="px-3 py-2 text-right whitespace-nowrap">
        <button type="button" onclick="editPrintProfile('${escapeHTML(p.id)}')" class="px-2 py-1 rounded-md text-[11px] font-semibold border border-slate-200 bg-white hover:bg-slate-100 cursor-pointer">Edit</button>
        ${list.length > 1 ? `<button type="button" onclick="deletePrintProfile('${escapeHTML(p.id)}')" class="px-2 py-1 rounded-md text-[11px] font-semibold text-slate-500 hover:text-rose-700 cursor-pointer">Delete</button>` : ''}
      </td>
    </tr>`).join('');
  return `
    <div class="space-y-5">
      <div class="p-3 rounded-xl bg-sky-50 border border-sky-200 text-xs text-sky-900">
        Print profiles set the paper size, orientation, margins and scale of printed reports. The browser can't pick a physical printer for you: after choosing a profile, select the printer (or "Save as PDF") in the print dialog.
      </div>
      <div class="rounded-xl border border-slate-200 overflow-x-auto">
        <table class="w-full text-left border-collapse">
          <thead class="bg-slate-100 text-[11px] uppercase tracking-wider text-slate-600"><tr>
            <th class="px-3 py-2 font-semibold">Default</th><th class="px-3 py-2 font-semibold">Profile</th><th class="px-3 py-2 font-semibold">Paper</th>
            <th class="px-3 py-2 font-semibold">Orientation</th><th class="px-3 py-2 font-semibold text-right">Margin</th><th class="px-3 py-2 font-semibold text-right">Scale</th><th></th>
          </tr></thead>
          <tbody class="divide-y divide-slate-100">${rows}</tbody>
        </table>
      </div>
      <form onsubmit="savePrintProfile(event)" class="p-4 rounded-xl bg-slate-50 border border-slate-200 space-y-3">
        <input type="hidden" id="prtEditId" value="" />
        <div id="prtFormTitle" class="text-xs font-bold uppercase tracking-wider text-slate-600">Add print profile</div>
        <div class="grid grid-cols-2 sm:grid-cols-6 gap-3">
          <div class="col-span-2"><label for="prtName" class="${labelCls}">Name</label><input id="prtName" type="text" required placeholder="e.g. Front desk receipt" class="${inputCls}" /></div>
          <div><label for="prtPaper" class="${labelCls}">Paper</label><select id="prtPaper" class="${inputCls}">${Object.keys(PAPER_SIZES).map(k => opt(k, k, 'A4')).join('')}</select></div>
          <div><label for="prtOrientation" class="${labelCls}">Orientation</label><select id="prtOrientation" class="${inputCls}">${opt('landscape', 'Landscape', 'landscape')}${opt('portrait', 'Portrait', '')}</select></div>
          <div><label for="prtMargin" class="${labelCls}">Margin (mm)</label><input id="prtMargin" type="number" min="0" max="40" step="1" value="12" class="${inputCls} font-mono" /></div>
          <div><label for="prtScale" class="${labelCls}">Scale (%)</label><input id="prtScale" type="number" min="30" max="200" step="5" value="100" class="${inputCls} font-mono" /></div>
        </div>
        <div class="flex justify-end gap-2">
          <button type="button" onclick="renderSettingsTab()" class="px-3 py-2 rounded-lg text-xs font-semibold text-slate-600 hover:bg-white cursor-pointer">Clear</button>
          <button type="submit" class="px-5 py-2 rounded-lg text-xs font-semibold text-white bg-slate-900 hover:bg-slate-800 cursor-pointer">Save Profile</button>
        </div>
      </form>
      <form onsubmit="savePrintFooter(event)" class="space-y-2">
        <label for="prtFooter" class="${labelCls}">Footer note on every printout</label>
        <div class="flex gap-2">
          <input id="prtFooter" type="text" value="${escapeHTML(store.appSettings.printing.footerNote)}" class="${inputCls}" />
          <button type="submit" class="px-4 py-2 rounded-lg text-xs font-semibold text-white bg-emerald-600 hover:bg-emerald-500 cursor-pointer whitespace-nowrap">Save Footer</button>
        </div>
      </form>
    </div>`;
}

function editPrintProfile(id) {
  const p = store.appSettings.printing.profiles.find(x => x.id === id);
  if (!p) return;
  document.getElementById('prtEditId').value = p.id;
  document.getElementById('prtName').value = p.name;
  document.getElementById('prtPaper').value = p.paperSize;
  document.getElementById('prtOrientation').value = p.orientation;
  document.getElementById('prtMargin').value = p.marginMm;
  document.getElementById('prtScale').value = p.scalePct;
  document.getElementById('prtFormTitle').textContent = `Edit ${p.name}`;
}

async function savePrintProfile(event) {
  event.preventDefault();
  const id = document.getElementById('prtEditId').value;
  const data = {
    name: document.getElementById('prtName').value.trim(),
    paperSize: document.getElementById('prtPaper').value,
    orientation: document.getElementById('prtOrientation').value,
    marginMm: Math.max(0, Math.min(40, Number(document.getElementById('prtMargin').value) || 0)),
    scalePct: Math.max(30, Math.min(200, Number(document.getElementById('prtScale').value) || 100))
  };
  if (!data.name) return;
  if (id) store.appSettings.printing.profiles = store.appSettings.printing.profiles.map(p => p.id === id ? { ...p, ...data } : p);
  else store.appSettings.printing.profiles.push({ id: `prt_${Date.now()}`, ...data, isDefault: false });
  await saveAppSettings();
  populatePrintProfileSelect();
  renderSettingsTab();
  showNotice(`Print profile "${data.name}" saved.`, 'success');
}

async function setDefaultPrintProfile(id) {
  store.appSettings.printing.profiles = store.appSettings.printing.profiles.map(p => ({ ...p, isDefault: p.id === id }));
  await saveAppSettings();
  populatePrintProfileSelect();
}

async function deletePrintProfile(id) {
  if (store.appSettings.printing.profiles.length <= 1) return;
  const wasDefault = store.appSettings.printing.profiles.find(p => p.id === id)?.isDefault;
  store.appSettings.printing.profiles = store.appSettings.printing.profiles.filter(p => p.id !== id);
  if (wasDefault) store.appSettings.printing.profiles[0].isDefault = true;
  await saveAppSettings();
  populatePrintProfileSelect();
  renderSettingsTab();
}

async function savePrintFooter(event) {
  event.preventDefault();
  store.appSettings.printing.footerNote = document.getElementById('prtFooter').value.trim();
  await saveAppSettings();
  showNotice('Footer note saved.', 'success');
}

export {
  deletePrintProfile,
  editPrintProfile,
  getDefaultPrintProfile,
  populatePrintProfileSelect,
  printProfileCSS,
  renderPrintingTab,
  savePrintFooter,
  savePrintProfile,
  setDefaultPrintProfile
};
