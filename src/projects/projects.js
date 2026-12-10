/**
 * Multi-project switcher and manager.
 */

import { store } from '../core/store.js';
import { renderApp } from '../dashboard/grid.js';
import { dismissOverdraftBanner } from '../projection/engine.js';
import { defaultStartDate } from '../settings/defaults.js';
import { buildStandardTwoLevelCOA, setSQLSetting, syncStateFromSQLite, writeStateToSQLite } from '../storage/database.js';
import { persistSQLiteDatabase } from '../storage/persistence.js';
import { showNotice } from '../transactions/lifecycle.js';
import { CURRENCIES, currencyOptionsHTML, escapeHTML } from '../core/format.js';
import { showPage } from '../ui/router.js';
import { confirmDialog } from '../ui/dialogs.js';

// =========================================================================
// MULTI-PROJECT DATASET SWITCHER & MANAGER
// =========================================================================
async function switchProject(projectId) {
  if (!projectId || projectId === store.state.activeProjectId) return;
  await writeStateToSQLite();
  setSQLSetting('active_project_id', projectId);
  syncStateFromSQLite();
  await persistSQLiteDatabase();
  dismissOverdraftBanner();
  renderApp();
}

function openProjectModal() {
  renderProjectList();
  showPage('projects');
}

function closeProjectModal() {
  showPage('dashboard');
}

async function handleCreateProject(event) {
  event.preventDefault();
  const name = document.getElementById('newProjectName').value.trim();
  const template = document.getElementById('newProjectTemplate').value;
  const description = document.getElementById('newProjectDesc').value.trim();
  const chosenCurrency = document.getElementById('newProjectCurrency')?.value || store.appSettings.defaults.currency || 'USD';
  if (!name) return;

  await writeStateToSQLite();

  const newProjId = `proj_${Date.now()}_${Math.random().toString(36).slice(2, 5)}`;
  const nowIso = new Date().toISOString();
  const anchorDate = defaultStartDate();

  const newProj = {
    id: newProjId,
    name,
    description,
    openingBalance: 0,
    granularity: store.appSettings.defaults.granularity || 'MONTH',
    anchorDate,
    periodCount: Number(store.appSettings.defaults.periodCount) || 12,
    liquidityMode: store.appSettings.defaults.liquidityMode || 'OPEN_PLUS_REALISED',
    currency: chosenCurrency,
    createdAt: nowIso
  };

  let newAccounts = [];
  if (template === 'BLANK_COA') {
    newAccounts = buildStandardTwoLevelCOA(newProjId);
  } else if (template === 'CLONE_COA') {
    const idMap = {};
    store.state.accounts.filter(a => a.level === 1).forEach(g => {
      const nid = `grp_${newProjId}_${Math.random().toString(36).slice(2, 7)}`;
      idMap[g.id] = nid;
      newAccounts.push({ ...g, id: nid, projectId: newProjId, createdAt: nowIso });
    });
    store.state.accounts.filter(a => a.level === 2).forEach(s => {
      const nid = `acc_${newProjId}_${Math.random().toString(36).slice(2, 7)}`;
      newAccounts.push({
        ...s,
        id: nid,
        projectId: newProjId,
        parentId: s.parentId ? (idMap[s.parentId] || null) : null,
        createdAt: nowIso
      });
    });
  }

  store.state.projects.push(newProj);
  store.state.activeProjectId = newProjId;
  store.state.initialOpeningBalance = 0;
  store.state.currency = chosenCurrency;
  store.state.granularity = newProj.granularity;
  store.state.anchorDate = newProj.anchorDate;
  store.state.periodCount = newProj.periodCount;
  store.state.liquidityMode = newProj.liquidityMode;
  store.state.accounts = newAccounts;
  store.state.entries = [];
  store.state.arapItems = [];
  store.state.fixedAssets = [];
  store.state.parties = [];
  store.state.partyCredits = [];

  await writeStateToSQLite();
  document.getElementById('newProjectName').value = '';
  document.getElementById('newProjectDesc').value = '';
  renderProjectList();
  renderApp();
}

async function deleteProjectDataset(projectId) {
  if (store.state.projects.length <= 1) return;
  const proj = store.state.projects.find(p => p.id === projectId);
  const ok = await confirmDialog({ title: `Delete ${proj ? proj.name : 'project'}?`, message: 'All of its transactions, debtors, creditors, fixed assets, accounts and audit history will be permanently deleted.', confirmText: 'Delete project', danger: true });
  if (!ok) return;
  store.db.run('DELETE FROM transactions WHERE project_id = ?;', [projectId]);
  store.db.run('DELETE FROM arap_items WHERE project_id = ?;', [projectId]);
  store.db.run('DELETE FROM parties WHERE project_id = ?;', [projectId]);
  store.db.run('DELETE FROM party_credits WHERE project_id = ?;', [projectId]);
  store.db.run('DELETE FROM transaction_audit_log WHERE project_id = ?;', [projectId]);
  store.db.run('DELETE FROM fixed_assets WHERE project_id = ?;', [projectId]);
  store.db.run('DELETE FROM coa WHERE project_id = ?;', [projectId]);
  store.db.run('DELETE FROM projects WHERE id = ?;', [projectId]);

  store.state.projects = store.state.projects.filter(p => p.id !== projectId);
  if (store.state.activeProjectId === projectId) {
    const nextProj = store.state.projects[0];
    setSQLSetting('active_project_id', nextProj.id);
    syncStateFromSQLite();
  }
  await persistSQLiteDatabase();
  renderProjectList();
  renderApp();
}

async function changeProjectCurrency(projectId, code) {
  if (!CURRENCIES.some(c => c.code === code)) return;
  const proj = store.state.projects.find(p => p.id === projectId);
  if (!proj) return;
  const previous = projectId === store.state.activeProjectId ? store.state.currency : proj.currency;
  if (previous === code) return;
  proj.currency = code;
  if (projectId === store.state.activeProjectId) store.state.currency = code;
  await writeStateToSQLite();
  renderProjectList();
  renderApp();
  showNotice(`${proj.name} now shows figures in ${code}. Amounts were relabelled, not converted from ${previous}.`, 'success');
}

function renderProjectList() {
  const currencySel = document.getElementById('newProjectCurrency');
  if (currencySel && !currencySel.options.length) currencySel.innerHTML = currencyOptionsHTML(store.appSettings.defaults.currency || 'USD');
  const container = document.getElementById('projectListContainer');
  if (!container) return;
  container.innerHTML = store.state.projects.map(p => {
    const isActive = p.id === store.state.activeProjectId;
    return `
      <div class="flex items-center justify-between p-3 rounded-xl border ${isActive ? 'border-emerald-400 bg-emerald-50/50' : 'border-slate-200 bg-white'}">
        <div>
          <div class="flex items-center gap-2">
            <span class="font-bold text-xs text-slate-900">${escapeHTML(p.name)}</span>
            ${isActive ? '<span class="text-[10px] font-semibold px-2 py-0.5 rounded-full bg-emerald-50 text-emerald-700 border border-emerald-200">Active</span>' : ''}
          </div>
          <div class="text-[11px] text-slate-500 mt-0.5">${escapeHTML(p.description || 'No description')} • ${p.granularity} (${p.periodCount} periods)</div>
        </div>
        <div class="flex items-center gap-1.5">
          <select onchange="changeProjectCurrency('${p.id}', this.value)" aria-label="Currency for ${escapeHTML(p.name)}" title="Display currency (figures are not converted)" class="field field-sm font-mono cursor-pointer">
            ${CURRENCIES.map(c => `<option value="${c.code}" ${c.code === (isActive ? store.state.currency : p.currency) ? 'selected' : ''}>${c.code}</option>`).join('')}
          </select>
          ${!isActive ? `<button type="button" onclick="switchProject('${p.id}'); closeProjectModal();" class="btn btn-primary btn-sm">Open</button>` : ''}
          ${store.state.projects.length > 1 ? `<button type="button" onclick="deleteProjectDataset('${p.id}')" class="btn btn-danger btn-sm">Delete</button>` : ''}
        </div>
      </div>
    `;
  }).join('');
}

export {
  changeProjectCurrency,
  closeProjectModal,
  deleteProjectDataset,
  handleCreateProject,
  openProjectModal,
  renderProjectList,
  switchProject
};
