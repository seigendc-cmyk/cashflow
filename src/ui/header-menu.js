/**
 * Header menu and general UI utilities.
 */

import { store } from '../core/store.js';
import { closeAssetModal } from '../assets/fixed-assets.js';
import { renderApp } from '../dashboard/grid.js';
import { hideTxPopoverImmediately } from '../dashboard/popover.js';
import { closeTxRegisterModal } from '../register/register.js';
import { closeSettingsModal } from '../settings/settings-page.js';

// =========================================================================
// HEADER HAMBURGER MENU & GENERAL UTILITIES
// =========================================================================
function toggleHeaderMenu(event) {
  if (event) event.stopPropagation();
  const menu = document.getElementById('headerHamburgerMenu');
  const btn = document.getElementById('headerHamburgerBtn');
  const iconOpen = document.getElementById('hamburgerIconOpen');
  const iconClose = document.getElementById('hamburgerIconClose');
  if (!menu || !btn) return;
  const isHidden = menu.classList.contains('hidden');
  if (isHidden) {
    menu.classList.remove('hidden');
    btn.setAttribute('aria-expanded', 'true');
    if (iconOpen) iconOpen.classList.add('hidden');
    if (iconClose) iconClose.classList.remove('hidden');
  } else {
    closeHeaderMenu();
  }
}

function closeHeaderMenu() {
  const menu = document.getElementById('headerHamburgerMenu');
  const btn = document.getElementById('headerHamburgerBtn');
  const iconOpen = document.getElementById('hamburgerIconOpen');
  const iconClose = document.getElementById('hamburgerIconClose');
  if (menu) menu.classList.add('hidden');
  if (btn) btn.setAttribute('aria-expanded', 'false');
  if (iconOpen) iconOpen.classList.remove('hidden');
  if (iconClose) iconClose.classList.add('hidden');
}

document.addEventListener('click', (event) => {
  const container = document.getElementById('headerMenuContainer');
  if (container && !container.contains(event.target)) {
    closeHeaderMenu();
  }
});

document.addEventListener('keydown', (event) => {
  if (event.key === 'Escape') {
    closeHeaderMenu();
    hideTxPopoverImmediately();
    if (typeof closeTxRegisterModal === 'function') closeTxRegisterModal();
    if (typeof closeAssetModal === 'function') closeAssetModal();
    if (typeof closeSettingsModal === 'function') closeSettingsModal();
  }
});

function escapeHTML(str) {
  return String(str ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

// One display currency per project. Changing it relabels figures; it
// does not convert them.
const CURRENCIES = [
  { code: 'USD', symbol: '$',    name: 'US Dollar' },
  { code: 'ZWG', symbol: 'ZiG ', name: 'Zimbabwe Gold' },
  { code: 'ZAR', symbol: 'R ',   name: 'South African Rand' },
  { code: 'GBP', symbol: '£',    name: 'British Pound' },
  { code: 'EUR', symbol: '€',    name: 'Euro' },
  { code: 'BWP', symbol: 'P ',   name: 'Botswana Pula' },
  { code: 'KES', symbol: 'KSh ', name: 'Kenyan Shilling' },
  { code: 'NGN', symbol: '₦',    name: 'Nigerian Naira' }
];

function getCurrencySymbol(code = store.state.currency) {
  const c = CURRENCIES.find(x => x.code === code);
  return c ? c.symbol : (code ? `${code} ` : '$');
}

function currencyOptionsHTML(selected) {
  return CURRENCIES.map(c => `<option value="${c.code}" ${c.code === selected ? 'selected' : ''}>${c.code} (${c.symbol.trim()}) — ${escapeHTML(c.name)}</option>`).join('');
}

function formatCurrency(val) {
  const num = Number(val) || 0;
  const absStr = Math.abs(num).toLocaleString('en-US', {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2
  });
  const sym = getCurrencySymbol();
  return num < 0 ? `-${sym}${absStr}` : `${sym}${absStr}`;
}

function formatGridCurrency(val) {
  const num = Number(val) || 0;
  if (!store.state.showZeros && Math.abs(num) < 0.005) {
    return '';
  }
  return formatCurrency(num);
}

function toggleShowZeros() {
  store.state.showZeros = !store.state.showZeros;
  renderApp();
}

export {
  CURRENCIES,
  closeHeaderMenu,
  currencyOptionsHTML,
  escapeHTML,
  formatCurrency,
  formatGridCurrency,
  getCurrencySymbol,
  toggleHeaderMenu,
  toggleShowZeros
};
