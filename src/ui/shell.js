/**
 * App shell: mobile navigation drawer, the "New entry" menu, sidebar
 * housekeeping (empty groups, counts, user avatar) and keyboard shortcuts.
 */
import { closeDialog, isDialogOpen, openDialog } from './dialogs.js';
import { getCurrentPage, navigate } from './router.js';

// ---------------- Mobile navigation drawer ----------------
function openMobileNav() {
  document.body.classList.add('nav-open');
  document.getElementById('sidebarBackdrop')?.classList.remove('hidden');
  document.getElementById('mobileNavBtn')?.setAttribute('aria-expanded', 'true');
  const current = document.querySelector('#sidebarNav [aria-current="page"]') || document.querySelector('#sidebarNav .nav-item');
  current?.focus();
}

function closeMobileNav() {
  if (!document.body.classList.contains('nav-open')) return;
  document.body.classList.remove('nav-open');
  document.getElementById('sidebarBackdrop')?.classList.add('hidden');
  const btn = document.getElementById('mobileNavBtn');
  btn?.setAttribute('aria-expanded', 'false');
}

// ---------------- "New entry" menu ----------------
function menuItems() {
  return [...document.querySelectorAll('#newEntryMenu [role="menuitem"]')].filter(b => !b.classList.contains('perm-hidden'));
}

function toggleNewEntryMenu(event) {
  if (event) event.stopPropagation();
  const menu = document.getElementById('newEntryMenu');
  if (!menu) return;
  if (menu.classList.contains('hidden')) openNewEntryMenu();
  else closeNewEntryMenu();
}

function openNewEntryMenu() {
  const menu = document.getElementById('newEntryMenu');
  if (!menu) return;
  menu.classList.remove('hidden');
  document.getElementById('newEntryBtn')?.setAttribute('aria-expanded', 'true');
  menuItems()[0]?.focus();
}

function closeNewEntryMenu(returnFocus = false) {
  const menu = document.getElementById('newEntryMenu');
  if (!menu || menu.classList.contains('hidden')) return;
  menu.classList.add('hidden');
  const btn = document.getElementById('newEntryBtn');
  btn?.setAttribute('aria-expanded', 'false');
  if (returnFocus) btn?.focus();
}

/** Closes transient UI (menus, drawer). Kept under its old name for callers. */
function closeHeaderMenu() {
  closeNewEntryMenu();
  closeMobileNav();
}

function toggleHeaderMenu() {
  if (document.body.classList.contains('nav-open')) closeMobileNav(); else openMobileNav();
}

document.addEventListener('click', e => {
  const wrap = document.getElementById('newEntryMenuWrap');
  if (wrap && !wrap.contains(e.target)) closeNewEntryMenu();
});

document.getElementById('newEntryMenu')?.addEventListener('keydown', e => {
  const items = menuItems();
  const i = items.indexOf(document.activeElement);
  if (e.key === 'ArrowDown') { e.preventDefault(); items[(i + 1) % items.length]?.focus(); }
  else if (e.key === 'ArrowUp') { e.preventDefault(); items[(i - 1 + items.length) % items.length]?.focus(); }
  else if (e.key === 'Home') { e.preventDefault(); items[0]?.focus(); }
  else if (e.key === 'End') { e.preventDefault(); items[items.length - 1]?.focus(); }
  else if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); closeNewEntryMenu(true); }
  else if (e.key === 'Tab') closeNewEntryMenu();
});

// ---------------- Sidebar housekeeping ----------------
/** Hides nav group headings whose items are all hidden by permissions. */
function tidyNavigation() {
  const nav = document.getElementById('sidebarNav');
  if (nav) {
    let heading = null, visible = 0;
    const flush = () => { if (heading) heading.classList.toggle('hidden', visible === 0); };
    [...nav.children].forEach(el => {
      if (el.classList.contains('nav-group')) { flush(); heading = el; visible = 0; }
      else if (!el.classList.contains('perm-hidden') && !el.classList.contains('hidden')) visible++;
    });
    flush();
  }
  const newBtnWrap = document.getElementById('newEntryMenuWrap');
  if (newBtnWrap) newBtnWrap.classList.toggle('hidden', menuItems().length === 0);
}

function updateShellContext({ projectName, registerCount, userName } = {}) {
  if (projectName !== undefined) {
    const crumb = document.getElementById('crumbProject');
    if (crumb) crumb.textContent = projectName;
  }
  if (registerCount !== undefined) {
    const el = document.getElementById('navRegisterCount');
    if (el) el.textContent = registerCount ? String(registerCount) : '';
  }
  if (userName !== undefined) {
    const av = document.getElementById('userChipAvatar');
    if (av) av.textContent = (userName || '?').split(/\s+/).filter(Boolean).slice(0, 2).map(w => w[0].toUpperCase()).join('') || '?';
  }
}

// ---------------- Keyboard shortcuts ----------------
const SHORTCUTS = [
  { keys: ['N'], label: 'New entry menu' },
  { keys: ['I'], label: 'Record a cash-in receipt' },
  { keys: ['O'], label: 'Record an operating expense' },
  { keys: ['C'], label: 'Record a capital expense' },
  { keys: ['P'], label: 'Plan a purchase (cash or hire purchase)' },
  { keys: ['/'], label: 'Search transactions' },
  { keys: ['G', 'D'], label: 'Go to Dashboard' },
  { keys: ['G', 'T'], label: 'Go to Transactions' },
  { keys: ['G', 'B'], label: 'Go to Debtors & creditors' },
  { keys: ['G', 'F'], label: 'Go to Fixed assets' },
  { keys: ['G', 'R'], label: 'Go to Reports' },
  { keys: ['G', 'A'], label: 'Go to Chart of accounts' },
  { keys: ['G', 'P'], label: 'Go to Projects' },
  { keys: ['G', 'S'], label: 'Go to Settings' },
  { keys: ['Esc'], label: 'Close dialog, menu or popover' },
  { keys: ['?'], label: 'Show this list' },
  { keys: ['F1'], label: 'Help for this screen' }
];
const GO_KEYS = { d: 'dashboard', t: 'register', b: 'arap', f: 'assets', r: 'reports', a: 'accounts', p: 'projects', s: 'settings' };

function openShortcutsDialog() {
  const list = document.getElementById('shortcutsList');
  if (list) {
    list.innerHTML = `<dl class="divide-y divide-zinc-100">${SHORTCUTS.map(s => `
      <div class="flex items-center justify-between gap-4 py-2">
        <dt class="text-sm2 text-zinc-700">${s.label}</dt>
        <dd class="flex items-center gap-1">${s.keys.map((k, i) => `${i ? '<span class="text-2xs text-zinc-400">then</span>' : ''}<kbd class="kbd">${k}</kbd>`).join('')}</dd>
      </div>`).join('')}</dl>`;
  }
  openDialog('shortcutsDialog');
}

let goPending = 0;
function isTyping(el) {
  if (!el) return false;
  const tag = el.tagName;
  return tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || el.isContentEditable;
}

document.addEventListener('keydown', e => {
  if (e.defaultPrevented || e.ctrlKey || e.metaKey || e.altKey) return;
  const lock = document.getElementById('lockScreen');
  if (lock && !lock.classList.contains('hidden')) return;

  // F1 works everywhere, even in an open form: help opens beside it.
  if (e.key === 'F1') {
    e.preventDefault();
    if (typeof window.openHelp === 'function') window.openHelp();
    return;
  }
  if (e.key === 'Escape') {
    closeNewEntryMenu(true);
    closeMobileNav();
    if (typeof window.hideTxPopoverImmediately === 'function') window.hideTxPopoverImmediately();
    return;
  }
  if (isDialogOpen() || isTyping(e.target)) return;

  const key = e.key.toLowerCase();
  if (goPending && Date.now() - goPending < 1200) {
    goPending = 0;
    if (GO_KEYS[key]) { e.preventDefault(); navigate(GO_KEYS[key]); }
    return;
  }
  if (key === 'g') { goPending = Date.now(); return; }
  if (e.key === '?') { e.preventDefault(); openShortcutsDialog(); return; }
  if (key === 'n') { e.preventDefault(); openNewEntryMenu(); return; }
  const quick = { i: 'IN', o: 'OUT', c: 'CAPEX' }[key];
  if (quick) {
    e.preventDefault();
    closeNewEntryMenu();
    if (typeof window.openTransactionModal === 'function') window.openTransactionModal(quick);
    return;
  }
  if (key === 'p') {
    e.preventDefault();
    closeNewEntryMenu();
    if (typeof window.openCapexPlanner === 'function') window.openCapexPlanner();
    return;
  }
  if (e.key === '/') {
    e.preventDefault();
    if (getCurrentPage() !== 'register') navigate('register');
    requestAnimationFrame(() => document.getElementById('regSearch')?.focus());
  }
});

export {
  closeHeaderMenu,
  closeMobileNav,
  closeNewEntryMenu,
  openMobileNav,
  openNewEntryMenu,
  openShortcutsDialog,
  tidyNavigation,
  toggleHeaderMenu,
  toggleNewEntryMenu,
  updateShellContext
};
