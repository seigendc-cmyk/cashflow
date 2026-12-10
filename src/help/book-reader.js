/**
 * The Help Book read as a book: contents on the left, one page at a time,
 * ← / → to turn pages, Home / End for the chapter's first and last page,
 * and bookmarks that are kept between visits.
 */
import { escapeHTML } from '../core/format.js';
import { closeDialog, openDialog } from '../ui/dialogs.js';
import { getBook } from './book-content.js';
import { closeHelp, goToHelpRoute, isHelpOpen, loadHelpState, openHelp, pageRoute, saveHelpState } from './help-panel.js';
import { showMe } from './spotlight.js';
import { attachGlossary, revealTerm } from './glossary.js';
import { renderMarkdown } from './render.js';
import { printHelp } from './help-print.js';

const $ = id => document.getElementById(id);
let currentId = null;

function helpBookmarks() {
  return loadHelpState().bookmarks;
}

function tocButton(page, current) {
  return `<button type="button" class="help-toc-page" data-help-toc="${escapeHTML(page.id)}"${current ? ' aria-current="page"' : ''}>${escapeHTML(page.title)}</button>`;
}

function renderToc(book) {
  const marks = helpBookmarks().map(id => book.byId.get(id)).filter(Boolean);
  const parts = [];
  if (marks.length) {
    parts.push(`<div class="help-toc-group" data-help-bookmarks><p class="help-toc-part">Bookmarks</p>${marks.map(pg => tocButton(pg, false)).join('')}</div>`);
  }
  book.parts.forEach(part => {
    parts.push(`<div class="help-toc-group"><p class="help-toc-part">${escapeHTML(part.name)}</p>${part.chapters.map(ch =>
      `<p class="help-toc-chapter">${escapeHTML(ch.title)}</p>${ch.pages.map(pg => tocButton(pg, pg.id === currentId)).join('')}`).join('')}</div>`);
  });
  $('helpBookToc').innerHTML = parts.join('');
  $('helpBookToc').querySelector('[aria-current="page"]')?.scrollIntoView?.({ block: 'nearest' });
}

function showBookPage(pageId) {
  const book = getBook();
  const page = book.byId.get(pageId) || book.pages[0];
  if (!page) return;
  currentId = page.id;
  const chapterIndex = book.chapters.findIndex(c => c.id === page.chapterId);
  const ch = book.chapters[chapterIndex];
  $('helpBookMeta').textContent = `Chapter ${chapterIndex + 1} · page ${page.number} of ${page.chapterPageCount}${ch ? ' · ' + ch.title : ''}`;
  $('helpBookTitle').textContent = page.title;
  $('helpBookBody').innerHTML = renderMarkdown(page.body);
  attachGlossary($('helpBookBody'), { book, open: (id, slug) => { showBookPage(id); revealTerm(slug); } });
  const marked = helpBookmarks().includes(page.id);
  const btn = $('helpBookmarkBtn');
  btn.setAttribute('aria-pressed', String(marked));
  btn.textContent = marked ? 'Bookmarked' : 'Bookmark';
  $('helpBookPrev').disabled = page.index <= 0;
  $('helpBookNext').disabled = page.index >= book.pages.length - 1;
  $('helpBookPage').scrollTop = 0;
  renderToc(book);
  saveHelpState({ lastPageId: page.id });
}

function openHelpBook(pageId) {
  const book = getBook();
  const id = (pageId && book.byId.has(pageId)) ? pageId : (loadHelpState().lastPageId || book.pages[0]?.id);
  // Leave the panel first so the book returns focus to where help started.
  if (isHelpOpen()) closeHelp();
  showBookPage(id);
  openDialog('helpBookDialog', { initialFocus: '#helpBookPage' });
  // The contents can only scroll to the open page once the book is on screen.
  requestAnimationFrame(() => $('helpBookToc').querySelector('[aria-current="page"]')?.scrollIntoView?.({ block: 'center' }));
}

/** Print buttons in the book: the open page's chapter, or the whole book. */
function printHelpFromBook(scope) {
  printHelp(scope === 'chapter' ? 'chapter' : 'book', currentId);
}

function closeHelpBook() {
  closeDialog('helpBookDialog');
}

/** Next (+1) or previous (-1) page across the whole book. */
function turnHelpPage(delta) {
  const book = getBook();
  const cur = book.byId.get(currentId);
  const target = book.pages[(cur ? cur.index : 0) + (delta < 0 ? -1 : 1)];
  if (target) showBookPage(target.id);
}

/** Bookmarks or un-bookmarks a page (the open one by default). Returns the new state. */
function toggleHelpBookmark(pageId = currentId) {
  if (!pageId || !getBook().byId.has(pageId)) return false;
  const marks = helpBookmarks();
  const on = !marks.includes(pageId);
  saveHelpState({ bookmarks: on ? [...marks, pageId] : marks.filter(m => m !== pageId) });
  if (currentId && !$('helpBookDialog').classList.contains('hidden')) showBookPage(currentId);
  return on;
}

function chapterEdge(last) {
  const book = getBook();
  const cur = book.byId.get(currentId);
  const ch = cur && book.chapters.find(c => c.id === cur.chapterId);
  if (ch && ch.pages.length) showBookPage(ch.pages[last ? ch.pages.length - 1 : 0].id);
}

function wire() {
  const dlg = $('helpBookDialog');
  if (!dlg || dlg.dataset.wired) return;
  dlg.dataset.wired = '1';
  dlg.addEventListener('keydown', e => {
    if (e.ctrlKey || e.metaKey || e.altKey) return;
    const tag = e.target?.tagName;
    if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || e.target?.isContentEditable) return;
    const act = { ArrowRight: () => turnHelpPage(1), ArrowLeft: () => turnHelpPage(-1), Home: () => chapterEdge(false), End: () => chapterEdge(true) }[e.key];
    if (act) { e.preventDefault(); act(); }
  });
  dlg.addEventListener('click', e => {
    const toc = e.target.closest('[data-help-toc]');
    if (toc) { showBookPage(toc.dataset.helpToc); $('helpBookPage').focus({ preventScroll: true }); return; }
    const link = e.target.closest('[data-help-link]');
    if (link) { e.preventDefault(); showBookPage(link.dataset.helpLink); return; }
    const show = e.target.closest('[data-help-show]');
    if (show) {
      // Show the control with this page beside it in the panel.
      e.preventDefault();
      const page = currentId;
      closeHelpBook();
      openHelp(page);
      showMe(show.dataset.helpShow, show.dataset.helpNote || '', pageRoute(page));
      return;
    }
    const go = e.target.closest('[data-help-go]');
    if (go) {
      // Go to the screen with this page beside it in the panel.
      e.preventDefault();
      const page = currentId;
      closeHelpBook();
      openHelp(page);
      goToHelpRoute(go.dataset.helpGo);
    }
  });
}

if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', wire);
else wire();

export { closeHelpBook, helpBookmarks, openHelpBook, printHelpFromBook, toggleHelpBookmark, turnHelpPage };
