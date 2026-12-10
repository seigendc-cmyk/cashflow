/**
 * The help panel: opens beside the page at the help for what the user is
 * looking at (F1 or the Help button), with search, back/forward, page turns
 * and "Take me there" buttons. It is not a dialog: an open entry form stays
 * open, keeps what was typed, and gets focus back when help closes.
 */
import { store } from '../core/store.js';
import { escapeHTML } from '../core/format.js';
import { getCurrentPage } from '../ui/router.js';
import { getBook } from './book-content.js';
import { currentContextKey, pageForContext } from './context.js';
import { renderMarkdown } from './render.js';
import { attachGlossary, hideTip, revealTerm } from './glossary.js';
import { buildSearchIndex, searchBook } from './search.js';

const STATE_KEY = 'lf_help_state';
const NO_ACCESS = "You don't have access to this screen.";

const $ = id => document.getElementById(id);
let currentId = null;
let history = [];        // page ids visited in the panel
let historyPos = -1;
let returnFocus = null;
let searchIndex = null;
let searchTimer = 0;

// ---------------- Saved state ----------------
/** @returns {{ lastPageId: string|null, bookmarks: string[], open: boolean }} */
function loadHelpState() {
  let raw = null;
  try { raw = JSON.parse(localStorage.getItem(STATE_KEY) || 'null'); } catch (e) { raw = null; }
  const s = raw && typeof raw === 'object' && !Array.isArray(raw) ? raw : {};
  // Pages can be renamed or removed in a later version: drop ids the book no longer has.
  const known = id => typeof id === 'string' && getBook().byId.has(id);
  return {
    lastPageId: known(s.lastPageId) ? s.lastPageId : null,
    bookmarks: Array.isArray(s.bookmarks) ? [...new Set(s.bookmarks.filter(known))] : [],
    open: s.open === true
  };
}

function saveHelpState(patch) {
  const next = { ...loadHelpState(), ...patch };
  try { localStorage.setItem(STATE_KEY, JSON.stringify(next)); } catch (e) { /* storage full or blocked: help still works */ }
  return next;
}

// ---------------- Showing pages ----------------
function chapterOf(book, page) {
  return book.chapters.find(c => c.id === page.chapterId);
}

function hideNotice() {
  const n = $('helpNotice');
  if (n) { n.classList.add('hidden'); n.textContent = ''; }
}

function showNotice(text) {
  const n = $('helpNotice');
  if (!n) return;
  n.textContent = text;
  n.classList.remove('hidden');
}

function showHelpPage(pageId, { push = true } = {}) {
  const book = getBook();
  const page = book.byId.get(pageId) || book.pages[0];
  if (!page) return;
  currentId = page.id;
  if (push && history[historyPos] !== page.id) {
    history = history.slice(0, historyPos + 1);
    history.push(page.id);
    historyPos = history.length - 1;
  }
  const ch = chapterOf(book, page);
  $('helpPageTitle').textContent = page.title;
  $('helpPageMeta').textContent = `Chapter ${ch ? ch.order : ''} · page ${page.number} of ${page.chapterPageCount}${ch ? ' · ' + ch.title : ''}`;
  $('helpPageBody').innerHTML = renderMarkdown(page.body);
  attachGlossary($('helpPageBody'), { book, open: (id, slug) => { showHelpPage(id); revealTerm(slug); } });
  hideNotice();
  hideResults();
  $('helpArticle')?.classList.remove('hidden');
  const back = $('helpBackBtn'), fwd = $('helpForwardBtn'), prev = $('helpPrev'), next = $('helpNext');
  if (back) back.disabled = historyPos <= 0;
  if (fwd) fwd.disabled = historyPos >= history.length - 1;
  if (prev) prev.disabled = page.index <= 0;
  if (next) next.disabled = page.index >= book.pages.length - 1;
  const body = document.querySelector('#helpPanel .help-panel-body');
  if (body) body.scrollTop = 0;
  saveHelpState({ lastPageId: page.id });
}

function helpBack() {
  if (historyPos <= 0) return;
  historyPos -= 1;
  showHelpPage(history[historyPos], { push: false });
}

function helpForward() {
  if (historyPos >= history.length - 1) return;
  historyPos += 1;
  showHelpPage(history[historyPos], { push: false });
}

/** Next (+1) or previous (-1) page across the whole book. */
function turnHelpPanelPage(dir) {
  const book = getBook();
  const cur = book.byId.get(currentId);
  const target = book.pages[(cur ? cur.index : 0) + (dir < 0 ? -1 : 1)];
  if (target) showHelpPage(target.id);
}

// ---------------- Open / close ----------------
function isHelpOpen() {
  const el = $('helpPanel');
  return !!el && !el.classList.contains('hidden');
}

function openHelp(pageId) {
  const panel = $('helpPanel');
  if (!panel) return;
  const book = getBook();
  const id = (pageId && book.byId.has(pageId)) ? pageId : pageForContext(book, currentContextKey()).id;
  if (!isHelpOpen()) {
    const active = document.activeElement;
    returnFocus = active && active !== document.body && !panel.contains(active) ? active : null;
  }
  panel.classList.remove('hidden');
  document.body.classList.add('help-open');
  $('helpBtn')?.setAttribute('aria-expanded', 'true');
  showHelpPage(id);
  saveHelpState({ open: true });
  requestAnimationFrame(() => $('helpPageTitle')?.focus({ preventScroll: true }));
}

function closeHelp() {
  const panel = $('helpPanel');
  if (!panel) return;
  const hadFocus = panel.contains(document.activeElement);
  hideTip();
  panel.classList.add('hidden');
  document.body.classList.remove('help-open');
  $('helpBtn')?.setAttribute('aria-expanded', 'false');
  saveHelpState({ open: false });
  const back = returnFocus;
  returnFocus = null;
  if (hadFocus || document.activeElement === document.body) {
    if (back && document.contains(back) && back.offsetParent !== null) back.focus({ preventScroll: true });
    else $('helpBtn')?.focus({ preventScroll: true });
  }
}

function toggleHelp() {
  if (isHelpOpen()) closeHelp(); else openHelp();
}

// ---------------- Take me there ----------------
const ROUTE_OPENERS = {
  reports: tab => window.openReportsModal(tab || 'CASH_BANK'),
  settings: tab => window.openSettingsModal(tab || 'COMPANY'),
  staff: () => window.openSettingsModal('STAFF'),
  'entry-form': tab => window.openTransactionModal(tab || 'IN'),
  'capex-planner': () => window.openCapexPlanner()
};

const isShown = id => { const el = $(id); return !!el && !el.classList.contains('hidden'); };

function arrived(page, tab) {
  if (page === 'entry-form') return isShown('transactionModal');
  if (page === 'capex-planner') return isShown('capexPlannerPanel');
  if (page === 'staff') return getCurrentPage() === 'settings' && store.settingsTab === 'STAFF';
  if (getCurrentPage() !== page) return false;
  if (page === 'reports' && tab) return store.activeReportTab === tab;
  if (page === 'settings' && tab) return store.settingsTab === tab;
  return true;
}

/** Opens the screen a help page is about. Returns false (and says so) when it can't. */
function goToHelpRoute(route) {
  const [page, tab] = String(route || '').split(':');
  // Already there: do nothing, so an open form keeps what was typed.
  if (page && arrived(page, tab)) { hideNotice(); return true; }
  try {
    const opener = ROUTE_OPENERS[page];
    if (opener) opener(tab);
    else if (typeof window.navigate === 'function') window.navigate(page);
  } catch (e) { /* treated as not arrived below */ }
  if (arrived(page, tab)) { hideNotice(); return true; }
  showNotice(NO_ACCESS);
  return false;
}

/** The screen a help page is about: its first Take me there, else its first screen. */
function pageRoute(pageId) {
  const page = getBook().byId.get(pageId);
  if (!page) return undefined;
  const go = page.body.match(/\[\[Go:\s*([^\]]+?)\s*\]\]/);
  return go ? go[1] : (page.screens[0] || undefined);
}

// ---------------- Search ----------------
function hideResults() {
  const r = $('helpResults');
  if (r) { r.classList.add('hidden'); r.innerHTML = ''; }
  $('helpArticle')?.classList.remove('hidden');
}

function runSearch(query) {
  const q = String(query || '').trim();
  if (!q) { hideResults(); return; }
  if (!searchIndex) searchIndex = buildSearchIndex(getBook());
  const results = searchBook(searchIndex, q);
  const r = $('helpResults');
  r.innerHTML = results.length
    ? results.map(x => `<button type="button" class="help-result" data-help-result="${escapeHTML(x.pageId)}">
        <span class="help-result-title">${escapeHTML(x.title)}</span>
        <span class="help-result-chapter"> · ${escapeHTML(x.chapterTitle || '')}</span>
        <span class="help-result-snippet block">${x.snippetHTML}</span>
      </button>`).join('')
    : '<p class="text-sm2 text-zinc-500 px-1">No pages match. Try fewer or shorter words.</p>';
  r.classList.remove('hidden');
  $('helpArticle')?.classList.add('hidden');
}

// ---------------- Wiring ----------------
function wire() {
  const panel = $('helpPanel');
  if (!panel || panel.dataset.wired) return;
  panel.dataset.wired = '1';
  panel.addEventListener('click', e => {
    const link = e.target.closest('[data-help-link]');
    if (link) { e.preventDefault(); showHelpPage(link.dataset.helpLink); $('helpPageTitle')?.focus({ preventScroll: true }); return; }
    const go = e.target.closest('[data-help-go]');
    if (go) { e.preventDefault(); goToHelpRoute(go.dataset.helpGo); return; }
    const show = e.target.closest('[data-help-show]');
    if (show) {
      e.preventDefault();
      if (typeof window.showMe === 'function') window.showMe(show.dataset.helpShow, show.dataset.helpNote || '', pageRoute(currentId));
      return;
    }
    const res = e.target.closest('[data-help-result]');
    if (res) {
      e.preventDefault();
      const s = $('helpSearch');
      if (s) s.value = '';
      showHelpPage(res.dataset.helpResult);
      $('helpPageTitle')?.focus({ preventScroll: true });
    }
  });
  panel.addEventListener('keydown', e => {
    if (e.key === 'Escape') {
      e.preventDefault();
      e.stopPropagation();
      const s = $('helpSearch');
      if (e.target === s && s.value) { s.value = ''; hideResults(); return; }
      closeHelp();
    }
  });
  $('helpSearch')?.addEventListener('input', e => {
    clearTimeout(searchTimer);
    const v = e.target.value;
    searchTimer = setTimeout(() => runSearch(v), 120);
  });
  $('helpOpenBook')?.addEventListener('click', () => {
    if (typeof window.openHelpBook === 'function') window.openHelpBook(currentId);
  });
}

// (?) buttons beside tricky controls open help at their page.
document.addEventListener('click', e => {
  const q = e.target instanceof Element ? e.target.closest('.help-q[data-help-page]') : null;
  if (!q) return;
  e.preventDefault();
  openHelp(q.dataset.helpPage);
});

if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', wire);
else wire();

export {
  closeHelp,
  goToHelpRoute,
  helpBack,
  helpForward,
  isHelpOpen,
  loadHelpState,
  openHelp,
  pageRoute,
  saveHelpState,
  showHelpPage,
  toggleHelp,
  turnHelpPanelPage
};
