/**
 * Two-level chart of accounts.
 */

import { store } from '../core/store.js';
import { renderApp } from '../dashboard/grid.js';
import { saveState } from '../storage/database.js';
import { escapeHTML } from '../ui/header-menu.js';

// =========================================================================
// 2-LEVEL CHART OF ACCOUNTS (COA) MODAL & HANDLERS
// =========================================================================
function openCOAModal() {
  resetCOAForm();
  renderCOALists();
  document.getElementById('coaModal').classList.remove('hidden');
}

function closeCOAModal() {
  document.getElementById('coaModal').classList.add('hidden');
}

function updateCOAParentOptions() {
  const level = Number(document.getElementById('coaLevel').value);
  const type = document.getElementById('coaType').value;
  const parentWrap = document.getElementById('coaParentWrapper');
  const nameWrap = document.getElementById('coaNameWrapper');
  const parentSelect = document.getElementById('coaParentId');

  if (level === 1) {
    parentWrap.classList.add('hidden');
    nameWrap.className = 'sm:col-span-5';
  } else {
    parentWrap.classList.remove('hidden');
    nameWrap.className = 'sm:col-span-2';
    const groups = store.state.accounts.filter(a => a.type === type && a.level === 1);
    parentSelect.innerHTML = groups.length
      ? groups.map(g => `<option value="${g.id}">${escapeHTML(g.code)} — ${escapeHTML(g.name)}</option>`).join('')
      : '<option value="">(Create a Level 1 Group first)</option>';
  }
}

function resetCOAForm() {
  document.getElementById('coaEditId').value = '';
  document.getElementById('coaLevel').value = '2';
  document.getElementById('coaType').value = 'IN';
  document.getElementById('coaCode').value = '';
  document.getElementById('coaName').value = '';
  updateCOAParentOptions();
}

function editCOAAccount(id) {
  const acc = store.state.accounts.find(a => a.id === id);
  if (!acc) return;
  document.getElementById('coaEditId').value = acc.id;
  document.getElementById('coaLevel').value = String(acc.level || 2);
  document.getElementById('coaType').value = acc.type;
  updateCOAParentOptions();
  if (acc.level !== 1 && acc.parentId) {
    document.getElementById('coaParentId').value = acc.parentId;
  }
  document.getElementById('coaCode').value = acc.code;
  document.getElementById('coaName').value = acc.name;
}

async function handleCOASubmit(event) {
  event.preventDefault();
  const editId = document.getElementById('coaEditId').value.trim();
  const level = Number(document.getElementById('coaLevel').value) === 1 ? 1 : 2;
  const type = document.getElementById('coaType').value;
  const parentId = level === 2 ? document.getElementById('coaParentId').value : null;
  const code = document.getElementById('coaCode').value.trim();
  const name = document.getElementById('coaName').value.trim();

  if (!code || !name) return;
  if (level === 2 && !parentId) return;

  const parentAcc = level === 2 ? store.state.accounts.find(a => a.id === parentId) : null;
  const categoryLabel = level === 1 ? 'Level 1 Group' : (parentAcc ? parentAcc.name : '');

  if (editId) {
    const idx = store.state.accounts.findIndex(a => a.id === editId);
    if (idx !== -1) {
      store.state.accounts[idx] = {
        ...store.state.accounts[idx],
        level,
        type,
        parentId,
        code,
        name,
        category: categoryLabel
      };
    }
  } else {
    store.state.accounts.push({
      id: `${level === 1 ? 'grp' : 'acc'}_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
      projectId: store.state.activeProjectId,
      parentId,
      level,
      code,
      name,
      type,
      category: categoryLabel,
      createdAt: new Date().toISOString()
    });
  }

  await saveState();
  resetCOAForm();
  renderCOALists();
  renderApp();
}

async function deleteCOAAccount(id) {
  const target = store.state.accounts.find(a => a.id === id);
  if (!target) return;

  if (target.level === 1) {
    const childIds = store.state.accounts.filter(a => a.parentId === id).map(a => a.id);
    const removeSet = new Set([id, ...childIds]);
    store.state.accounts = store.state.accounts.filter(a => !removeSet.has(a.id));
    store.state.entries = store.state.entries.filter(e => !removeSet.has(e.accountId));
  } else {
    store.state.accounts = store.state.accounts.filter(a => a.id !== id);
    store.state.entries = store.state.entries.filter(e => e.accountId !== id);
  }

  await saveState();
  resetCOAForm();
  renderCOALists();
  renderApp();
}

function renderCOALists() {
  const inList = document.getElementById('coaInList');
  const outList = document.getElementById('coaOutList');
  const capexList = document.getElementById('coaCapexList');

  const renderHierarchy = (type) => {
    const groups = store.state.accounts.filter(a => a.type === type && a.level === 1);
    const subs = store.state.accounts.filter(a => a.type === type && a.level === 2);

    if (!groups.length && !subs.length) {
      return `<p class="text-xs text-slate-400">No Level-1 groups or Level-2 accounts yet.</p>`;
    }

    return groups.map(grp => {
      const children = subs.filter(s => s.parentId === grp.id);
      return `
        <div class="rounded-xl border border-slate-200 bg-white overflow-hidden">
          <div class="flex items-center justify-between px-3 py-2 bg-slate-100 border-b border-slate-200 text-xs">
            <div>
              <span class="text-[10px] font-mono uppercase px-1.5 py-0.5 rounded bg-slate-800 text-white mr-1.5">L1</span>
              <span class="font-mono font-bold text-slate-800 mr-1">${escapeHTML(grp.code)}</span>
              <span class="font-bold text-slate-900">${escapeHTML(grp.name)}</span>
            </div>
            <div class="flex items-center gap-1">
              <button type="button" onclick="editCOAAccount('${grp.id}')" class="px-2 py-0.5 rounded bg-white border border-slate-300 hover:bg-slate-50 text-slate-700 font-medium cursor-pointer">Edit</button>
              <button type="button" onclick="deleteCOAAccount('${grp.id}')" class="px-2 py-0.5 rounded bg-rose-50 border border-rose-200 hover:bg-rose-100 text-rose-700 font-medium cursor-pointer">Delete</button>
            </div>
          </div>
          <div class="p-2 space-y-1.5 bg-slate-50/40">
            ${children.length ? children.map(sub => `
              <div class="flex items-center justify-between px-2.5 py-1.5 rounded-lg border border-slate-200/80 bg-white text-xs ml-3">
                <div>
                  <span class="text-[10px] font-mono px-1 py-0.5 rounded bg-slate-100 text-slate-600 mr-1">L2</span>
                  <span class="font-mono font-semibold text-slate-700 mr-1">${escapeHTML(sub.code)}</span>
                  <span class="font-medium text-slate-800">${escapeHTML(sub.name)}</span>
                </div>
                <div class="flex items-center gap-1">
                  <button type="button" onclick="editCOAAccount('${sub.id}')" class="px-2 py-0.5 rounded bg-slate-50 border border-slate-200 hover:bg-slate-100 text-slate-700 cursor-pointer">Edit</button>
                  <button type="button" onclick="deleteCOAAccount('${sub.id}')" class="px-2 py-0.5 rounded bg-rose-50 border border-rose-200 hover:bg-rose-100 text-rose-700 cursor-pointer">Delete</button>
                </div>
              </div>
            `).join('') : '<div class="text-[11px] text-slate-400 pl-3 py-1">No Level-2 sub-accounts in this group yet.</div>'}
          </div>
        </div>
      `;
    }).join('');
  };

  inList.innerHTML = renderHierarchy('IN');
  outList.innerHTML = renderHierarchy('OUT');
  if (capexList) capexList.innerHTML = renderHierarchy('CAPEX');
}

export {
  closeCOAModal,
  deleteCOAAccount,
  editCOAAccount,
  handleCOASubmit,
  openCOAModal,
  renderCOALists,
  resetCOAForm,
  updateCOAParentOptions
};
