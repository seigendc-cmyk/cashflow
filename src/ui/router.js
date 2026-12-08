/**
 * Page router. Each page is a <section> in index.html; only one is visible.
 * Pages keep the element ids the feature modules already use, so a module can
 * still ask "is my page open?" with classList.contains('hidden').
 * The URL hash (#/reports, #/register, …) reflects the current page so the
 * browser's back/forward buttons work.
 */

const PAGES = {
  dashboard: { el: 'pageDashboard', title: 'Dashboard', heading: 'pageDashboardTitle' },
  register: { el: 'txRegisterModal', title: 'Transactions', heading: 'pageRegisterTitle' },
  arap: { el: 'arapModal', title: 'Debtors & creditors', heading: 'pageArapTitle' },
  assets: { el: 'assetModal', title: 'Fixed assets', heading: 'pageAssetsTitle' },
  reports: { el: 'reportsModal', title: 'Reports', heading: 'pageReportsTitle' },
  accounts: { el: 'coaModal', title: 'Chart of accounts', heading: 'pageAccountsTitle' },
  projects: { el: 'projectModal', title: 'Projects', heading: 'pageProjectsTitle' },
  settings: { el: 'settingsModal', title: 'Settings', heading: 'pageSettingsTitle' },
  data: { el: 'backupModal', title: 'Data & backup', heading: 'pageDataTitle' }
};

// How to enter each navigation target. Calls go through window so the
// permission guards installed on window apply.
const ROUTES = {
  dashboard: () => showPage('dashboard'),
  register: () => window.openTxRegisterModal(),
  arap: () => window.openARAPModal('DEBTOR'),
  assets: () => window.openAssetModal(),
  reports: () => window.openReportsModal('CASH_BANK'),
  accounts: () => window.openCOAModal(),
  projects: () => window.openProjectModal(),
  settings: () => window.openSettingsModal('COMPANY'),
  staff: () => window.openSettingsModal('STAFF'),
  data: () => window.openBackupModal()
};

let currentPage = 'dashboard';
let currentNav = 'dashboard';
let routerReady = false;

function setActiveNav(navKey) {
  currentNav = navKey;
  document.querySelectorAll('#sidebarNav [data-nav]').forEach(item => {
    if (item.dataset.nav === navKey) item.setAttribute('aria-current', 'page');
    else item.removeAttribute('aria-current');
  });
  const label = document.querySelector(`#sidebarNav [data-nav="${navKey}"]`);
  const crumb = document.getElementById('crumbPage');
  if (crumb) crumb.textContent = navKey === 'staff' ? 'Staff & roles' : (PAGES[currentPage]?.title || (label ? label.textContent.trim() : ''));
  const hash = `#/${navKey}`;
  if (routerReady && location.hash !== hash) history.pushState(null, '', hash);
}

/**
 * Shows a page and hides the others.
 * @param {string} page key of PAGES
 * @param {string} [navKey] sidebar item to highlight (defaults to page)
 */
function showPage(page, navKey = page) {
  const def = PAGES[page];
  if (!def) return;
  const changed = page !== currentPage;
  Object.values(PAGES).forEach(p => {
    const el = document.getElementById(p.el);
    if (el) el.classList.toggle('hidden', p !== def);
  });
  currentPage = page;
  setActiveNav(navKey);
  const brand = document.getElementById('brandTitle')?.textContent || 'LedgerFlow';
  document.title = `${navKey === 'staff' ? 'Staff & roles' : def.title} · ${brand}`;
  if (typeof window.closeMobileNav === 'function') window.closeMobileNav();
  if (changed && routerReady) {
    window.scrollTo({ top: 0 });
    const heading = document.getElementById(def.heading);
    if (heading) heading.focus({ preventScroll: true });
  }
}

function getCurrentPage() {
  return currentPage;
}

/** Navigates to a sidebar target (dashboard, register, reports, staff, …). */
function navigate(target) {
  const route = ROUTES[target];
  if (route) route();
}

function routeFromHash() {
  const key = (location.hash || '').replace(/^#\/?/, '');
  return ROUTES[key] ? key : null;
}

/** Call once the app has loaded its data. */
function initRouter() {
  const initial = routeFromHash();
  routerReady = true;
  if (initial && initial !== 'dashboard') navigate(initial);
  else showPage('dashboard');
  const onUrlChange = () => {
    const key = routeFromHash() || 'dashboard';
    if (key !== currentNav) navigate(key);
  };
  window.addEventListener('hashchange', onUrlChange);
  window.addEventListener('popstate', onUrlChange);
}

export {
  PAGES,
  getCurrentPage,
  initRouter,
  navigate,
  setActiveNav,
  showPage
};
