/**
 * New-project defaults and low-cash threshold.
 */

import { store } from '../core/store.js';
import { formatISODate, getDefaultAnchorDate, parseLocalDate } from '../core/dates.js';
import { todayISO } from '../transactions/lifecycle.js';

// ---------------- Defaults & low-cash ----------------
function defaultStartDate() {
  const d = store.appSettings.defaults;
  const now = new Date();
  if (d.startRule === 'TODAY') return todayISO();
  if (d.startRule === 'FIRST_OF_NEXT_MONTH') return formatISODate(new Date(now.getFullYear(), now.getMonth() + 1, 1));
  if (d.startRule === 'CUSTOM' && d.customStartDate) return d.customStartDate;
  return getDefaultAnchorDate();
}

function addDaysISO(dateStr, days) {
  const d = parseLocalDate(dateStr);
  return formatISODate(new Date(d.getFullYear(), d.getMonth(), d.getDate() + (Number(days) || 0)));
}

function getLowCashThreshold(projectId = store.state.activeProjectId) {
  return Math.max(0, Number(store.appSettings.lowCash?.[projectId]) || 0);
}

export {
  addDaysISO,
  defaultStartDate,
  getLowCashThreshold
};
