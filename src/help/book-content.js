/**
 * The Help Book's chapters, bundled with the app (works offline). The text
 * is included at build time; it is parsed only the first time help is used.
 */
import { buildBook, parseChapter } from './book-parse.js';

const SOURCES = import.meta.glob('./chapters/*.md', { query: '?raw', import: 'default', eager: true });

let book = null;

/** @returns {import('./book-parse.js').Book} */
function getBook() {
  if (!book) {
    const files = Object.keys(SOURCES).sort();
    book = buildBook(files.map((f, i) => parseChapter(SOURCES[f], i + 1)));
    window.__lfHelpParsed = true;
  }
  return book;
}

export { getBook };
