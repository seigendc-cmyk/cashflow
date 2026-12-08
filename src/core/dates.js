/**
 * Date and period bucketing helpers.
 */

import { store } from './store.js';

// =========================================================================
// DATE & PERIOD BUCKETING HELPERS
// =========================================================================
function formatISODate(dateObj) {
  const y = dateObj.getFullYear();
  const m = String(dateObj.getMonth() + 1).padStart(2, '0');
  const d = String(dateObj.getDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

function parseLocalDate(isoStr) {
  if (!isoStr || typeof isoStr !== 'string') return new Date();
  const parts = isoStr.split('-').map(Number);
  if (parts.length !== 3 || parts.some(isNaN)) return new Date();
  return new Date(parts[0], parts[1] - 1, parts[2]);
}

function getDefaultAnchorDate() {
  const now = new Date();
  return formatISODate(new Date(now.getFullYear(), now.getMonth(), 1));
}

function generatePeriods() {
  const anchorStr = store.state.anchorDate || getDefaultAnchorDate();
  const startBase = parseLocalDate(anchorStr);
  const count = Math.max(1, Math.min(60, Number(store.state.periodCount) || 12));
  const gran = store.state.granularity || 'MONTH';
  const periods = [];
  const monthNames = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

  for (let i = 0; i < count; i++) {
    let pStart, pEnd, label;
    if (gran === 'DAY') {
      pStart = new Date(startBase.getFullYear(), startBase.getMonth(), startBase.getDate() + i);
      pEnd = new Date(pStart.getFullYear(), pStart.getMonth(), pStart.getDate());
      label = `${monthNames[pStart.getMonth()]} ${String(pStart.getDate()).padStart(2, '0')}`;
    } else if (gran === 'WEEK') {
      pStart = new Date(startBase.getFullYear(), startBase.getMonth(), startBase.getDate() + i * 7);
      pEnd = new Date(pStart.getFullYear(), pStart.getMonth(), pStart.getDate() + 6);
      label = `W${i + 1} (${monthNames[pStart.getMonth()]} ${pStart.getDate()})`;
    } else if (gran === 'YEAR') {
      pStart = new Date(startBase.getFullYear() + i, startBase.getMonth(), startBase.getDate());
      pEnd = new Date(startBase.getFullYear() + i + 1, startBase.getMonth(), startBase.getDate() - 1);
      label = pStart.getMonth() === 0 && pStart.getDate() === 1
        ? `FY ${pStart.getFullYear()}`
        : `Yr ${i + 1} (${pStart.getFullYear()})`;
    } else {
      pStart = new Date(startBase.getFullYear(), startBase.getMonth() + i, startBase.getDate());
      pEnd = new Date(startBase.getFullYear(), startBase.getMonth() + i + 1, startBase.getDate() - 1);
      label = `${monthNames[pStart.getMonth()]} ${pStart.getFullYear()}`;
    }

    periods.push({
      index: i,
      label,
      startStr: formatISODate(pStart),
      endStr: formatISODate(pEnd)
    });
  }
  return periods;
}

export {
  formatISODate,
  generatePeriods,
  getDefaultAnchorDate,
  parseLocalDate
};
