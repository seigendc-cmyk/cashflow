/**
 * Help Book format. Each chapter is a Markdown file:
 *
 *   ---
 *   chapter: daily-work.dashboard
 *   part: Daily work
 *   title: Reading the dashboard
 *   ---
 *
 *   ## Page title
 *   <!-- id: page-id | screens: dashboard, reports:PNL | keywords: kpi, cash -->
 *   Page body in Markdown…
 *
 * Pure functions only (no DOM), so Node can test them.
 */

/**
 * @typedef {{ id: string, title: string, chapterId: string, part: string, screens: string[],
 *   keywords: string[], body: string, index: number, number: number, chapterPageCount: number }} Page
 * @typedef {{ id: string, part: string, title: string, order: number, pages: Page[] }} Chapter
 * @typedef {{ parts: { name: string, chapters: Chapter[] }[], chapters: Chapter[], pages: Page[],
 *   byId: Map<string, Page> }} Book
 */

const list = v => (v || '').split(',').map(s => s.trim()).filter(Boolean);

/** @returns {Chapter} */
function parseChapter(source, order) {
  const text = String(source).replace(/\r\n?/g, '\n');
  const fm = text.match(/^---\n([\s\S]*?)\n---\n?/);
  const meta = {};
  if (fm) fm[1].split('\n').forEach(line => {
    const m = line.match(/^(\w+)\s*:\s*(.*)$/);
    if (m) meta[m[1]] = m[2].trim();
  });
  const chapter = { id: meta.chapter || `chapter-${order}`, part: meta.part || '', title: meta.title || '', order, pages: [] };
  const rest = fm ? text.slice(fm[0].length) : text;
  const sections = rest.split(/^## /m).slice(1);
  sections.forEach((section, i) => {
    const nl = section.indexOf('\n');
    const title = (nl < 0 ? section : section.slice(0, nl)).trim();
    let body = nl < 0 ? '' : section.slice(nl + 1);
    const settings = {};
    const cm = body.match(/^\s*<!--([\s\S]*?)-->\s*\n?/);
    if (cm) {
      cm[1].split('|').forEach(part => {
        const m = part.match(/^\s*(\w+)\s*:\s*([\s\S]*?)\s*$/);
        if (m) settings[m[1]] = m[2];
      });
      body = body.slice(cm[0].length);
    }
    if (!settings.id) throw new Error(`Help chapter "${chapter.id}": page "${title}" has no id`);
    chapter.pages.push({
      id: settings.id, title, chapterId: chapter.id, part: chapter.part,
      screens: list(settings.screens), keywords: list(settings.keywords),
      body: body.trim(), index: -1, number: i + 1, chapterPageCount: sections.length
    });
  });
  return chapter;
}

/** @returns {Book} */
function buildBook(chapters) {
  const sorted = [...chapters].sort((x, y) => x.order - y.order);
  const pages = [];
  const byId = new Map();
  const parts = [];
  sorted.forEach(ch => {
    let part = parts.find(p => p.name === ch.part);
    if (!part) { part = { name: ch.part, chapters: [] }; parts.push(part); }
    part.chapters.push(ch);
    ch.pages.forEach(page => {
      if (byId.has(page.id)) throw new Error(`Help page id "${page.id}" is used twice`);
      page.index = pages.length;
      pages.push(page);
      byId.set(page.id, page);
    });
  });
  return { parts, chapters: sorted, pages, byId };
}

export { buildBook, parseChapter };
