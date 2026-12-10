/**
 * Offline search across the Help Book. Every word of the query must match
 * the start of a word in the page title, keywords or text.
 * Score: 5 per title match, 3 per keyword match, 1 per text match; ties in
 * book order. No RegExp is ever built from what the user typed.
 */

const WORD = /[\p{L}\p{N}]+/gu;
const words = s => (String(s || '').toLowerCase().match(WORD) || []);
const esc = s => String(s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

/** Page text without help markup, as a reader sees it. */
function plainText(md) {
  return String(md || '')
    .replace(/\[\[[^\]]*\]\]/g, ' ')
    .replace(/\{\{([^}|]+?)(?:\|([^}]+?))?\}\}/g, (_, t, shown) => shown || t)
    .replace(/\[([^\]]+)\]\([^)]*\)/g, '$1')
    .replace(/<!--[\s\S]*?-->/g, ' ')
    .replace(/^\s*(#{1,6}|>|[-*]|\d+[.)])\s+/gm, '')
    .replace(/[*`]/g, '')
    .replace(/\s+/g, ' ')
    .trim();
}

function buildSearchIndex(book) {
  const chapterTitle = new Map(book.chapters.map(c => [c.id, c.title]));
  return book.pages.map(page => {
    const text = plainText(page.body);
    return {
      page, text, chapterTitle: chapterTitle.get(page.chapterId) || '',
      title: words(page.title), keywords: page.keywords.flatMap(words), body: words(text)
    };
  });
}

const count = (list, q) => list.reduce((n, w) => n + (w.startsWith(q) ? 1 : 0), 0);

function snippet(text, terms) {
  const lower = text.toLowerCase();
  let at = -1;
  for (const t of terms) {
    let i = lower.indexOf(t);
    while (i > 0 && /[\p{L}\p{N}]/u.test(lower[i - 1])) i = lower.indexOf(t, i + 1);
    if (i >= 0 && (at < 0 || i < at)) at = i;
  }
  const start = Math.max(0, (at < 0 ? 0 : at) - 50);
  const piece = text.slice(start, start + 140);
  // Mark whole words that start with a search term
  let html = '';
  let last = 0;
  for (const m of piece.matchAll(WORD)) {
    const w = m[0].toLowerCase();
    if (terms.some(t => w.startsWith(t))) {
      html += esc(piece.slice(last, m.index)) + '<mark>' + esc(m[0]) + '</mark>';
      last = m.index + m[0].length;
    }
  }
  html += esc(piece.slice(last));
  return (start > 0 ? '…' : '') + html + (start + 140 < text.length ? '…' : '');
}

/** @returns {{ pageId: string, title: string, chapterTitle: string, snippetHTML: string, score: number }[]} */
function searchBook(index, query, limit = 12) {
  const terms = [...new Set(words(query))];
  if (!terms.length) return [];
  const results = [];
  index.forEach((entry, order) => {
    let score = 0;
    for (const t of terms) {
      const s = 5 * count(entry.title, t) + 3 * count(entry.keywords, t) + count(entry.body, t);
      if (!s) return;
      score += s;
    }
    results.push({ order, pageId: entry.page.id, title: entry.page.title, chapterTitle: entry.chapterTitle, snippetHTML: snippet(entry.text, terms), score });
  });
  results.sort((a, b) => b.score - a.score || a.order - b.order);
  return results.slice(0, limit).map(({ order, ...r }) => r);
}

export { buildSearchIndex, plainText, searchBook };
