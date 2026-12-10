/**
 * Prints one chapter, or the whole Help Book, in a new window with the
 * same styles and company header as printed reports.
 */
import { store } from '../core/store.js';
import { escapeHTML } from '../core/format.js';
import { getDefaultPrintProfile, printProfileCSS } from '../printing/print-profiles.js';
import { companyPrintHeaderHTML } from '../settings/branding.js';
import { showNotice } from '../transactions/lifecycle.js';
import { getBook } from './book-content.js';
import { renderMarkdown } from './render.js';

function chapterHTML(ch) {
  return `<section class="help-print-chapter">
    <p class="text-xs uppercase tracking-wider text-slate-500">${escapeHTML(ch.part)}</p>
    <h2 class="text-xl font-semibold mt-1 mb-4">${escapeHTML(ch.title)}</h2>
    ${ch.pages.map(pg => `<article class="help-print-page mb-6">
      <h3 class="text-base font-semibold mb-2">${escapeHTML(pg.title)}</h3>
      <div class="help-prose">${renderMarkdown(pg.body)}</div>
    </article>`).join('')}
  </section>`;
}

/** Removes the on-screen buttons (Take me there, Show me) from printed pages. */
function stripButtons(html) {
  const box = document.createElement('div');
  box.innerHTML = html;
  box.querySelectorAll('[data-help-go], [data-help-show]').forEach(b => b.remove());
  return box.innerHTML;
}

/** @param {'chapter'|'book'} scope @param {string} pageId */
function printHelp(scope, pageId) {
  const book = getBook();
  const page = book.byId.get(pageId) || book.pages[0];
  const chapters = scope === 'chapter' ? book.chapters.filter(c => c.id === page?.chapterId) : book.chapters;
  const heading = scope === 'chapter' && chapters[0] ? chapters[0].title : 'The complete book';
  const win = window.open('', '_blank', 'width=1100,height=800');
  if (!win) {
    showNotice('The print window was blocked. Allow pop-ups for this page and try again.', 'error');
    return;
  }
  const profile = getDefaultPrintProfile();
  const appStyles = Array.from(document.querySelectorAll('style')).map(el => el.textContent).join('\n').replace(/<\/style/gi, '<\\/style');
  const company = store.appSettings?.company?.companyName || 'LedgerFlow';
  win.document.write(`<!DOCTYPE html>
<html>
<head>
  <title>${escapeHTML(company)} — LedgerFlow Help — ${escapeHTML(heading)}</title>
  <style>${appStyles}</style>
  <style>${printProfileCSS(profile)}</style>
  <style>.help-print-chapter + .help-print-chapter { break-before: page; } .help-print-page { break-inside: avoid-page; }</style>
</head>
<body class="p-8 bg-white text-slate-900">
  <div class="mb-6 pb-3 border-b border-slate-300 flex justify-between items-start gap-4">
    ${companyPrintHeaderHTML()}
    <div class="text-xs text-slate-500 text-right">
      <div class="font-semibold text-slate-700">LedgerFlow Help — ${escapeHTML(heading)}</div>
      <div>${new Date().toLocaleString()}</div>
    </div>
  </div>
  ${stripButtons(chapters.map(chapterHTML).join(''))}
  <script>window.onload = function() { setTimeout(function() { window.print(); }, 400); };<\/script>
</body>
</html>`);
  win.document.close();
}

export { printHelp };
