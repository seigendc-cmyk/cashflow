/**
 * Formatting helpers: HTML escaping and currency display.
 */
import { store } from './store.js';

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

export {
  CURRENCIES,
  currencyOptionsHTML,
  escapeHTML,
  formatCurrency,
  formatGridCurrency,
  getCurrencySymbol
};
