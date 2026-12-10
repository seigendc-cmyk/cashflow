/**
 * Which part of the app the user is looking at, as a help "context key":
 *   entry-form, capex-planner                     (open over a page)
 *   reports:<TAB>, settings:<TAB>                  (pages with tabs)
 *   arap:PARTIES                                  (Customers & suppliers tab)
 *   dashboard, register, arap, assets, accounts, projects, data
 */
import { store } from '../core/store.js';
import { getCurrentPage } from '../ui/router.js';

const shown = id => {
  const el = document.getElementById(id);
  return !!el && !el.classList.contains('hidden') && !el.closest('.hidden');
};

function currentContextKey() {
  if (shown('transactionModal')) return 'entry-form';
  if (shown('capexPlannerPanel')) return 'capex-planner';
  const page = getCurrentPage();
  if (page === 'reports') return `reports:${store.activeReportTab || 'CASH_BANK'}`;
  if (page === 'settings') return `settings:${store.settingsTab || 'COMPANY'}`;
  if (page === 'arap' && store.arapShowParties) return 'arap:PARTIES';
  return page;
}

/** The page for a context: exact key, then the part before ":", then the first page. */
function pageForContext(book, key) {
  const k = String(key || '');
  return book.pages.find(p => p.screens.includes(k))
    || book.pages.find(p => p.screens.includes(k.split(':')[0]))
    || book.pages[0];
}

export { currentContextKey, pageForContext };
