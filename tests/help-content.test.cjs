// Checks the Help Book's own content: it parses, every screen has a page,
// and every link, "Take me there" route and "Show me" target is real.
const fs = require('fs');
const path = require('path');
const ROOT = path.join(__dirname, '..');
const check = (cond, msg) => console.log((cond ? 'PASS ' : 'FAIL ') + msg);

(async () => {
  const { parseChapter, buildBook } = await import(path.join(ROOT, 'src/help/book-parse.js'));
  const dir = path.join(ROOT, 'src/help/chapters');
  const files = fs.readdirSync(dir).filter(f => f.endsWith('.md')).sort();
  let book = null;
  try {
    book = buildBook(files.map((f, i) => parseChapter(fs.readFileSync(path.join(dir, f), 'utf8'), i + 1)));
  } catch (e) { check(false, 'the help book parses: ' + e.message); process.exitCode = 1; return; }
  check(true, `the help book parses (${files.length} files, ${book.chapters.length} chapters, ${book.pages.length} pages)`);

  // Screens that must have their own page (Task 12 adds the rest)
  const REQUIRED = ['dashboard', 'register', 'arap', 'assets', 'entry-form', 'capex-planner'];
  const missing = REQUIRED.filter(k => !book.pages.some(p => p.screens.includes(k)));
  check(!missing.length, 'every main screen has a help page' + (missing.length ? ': missing ' + missing.join(', ') : ''));

  // Routes that "Take me there" can open
  const router = fs.readFileSync(path.join(ROOT, 'src/ui/router.js'), 'utf8');
  const routesBlock = router.match(/const ROUTES = \{([\s\S]*?)\n\};/)[1];
  const routeKeys = [...routesBlock.matchAll(/^\s*([\w-]+):/gm)].map(m => m[1]);
  const html = fs.readFileSync(path.join(ROOT, 'index.html'), 'utf8');
  const reportTabs = [...html.matchAll(/id="rep-tab-([A-Z_]+)"/g)].map(m => m[1]);
  const valid = r => {
    const [page, tab] = r.split(':');
    if (tab === undefined) return routeKeys.includes(page) || page === 'entry-form' || page === 'capex-planner';
    if (page === 'reports') return reportTabs.includes(tab);
    if (page === 'settings') return ['COMPANY', 'DEFAULTS', 'PRINTING', 'STAFF'].includes(tab);
    if (page === 'entry-form') return ['IN', 'OUT', 'CAPEX'].includes(tab);
    return false;
  };
  const all = book.pages.map(p => ({ p, body: p.body }));
  const bad = (re, ok) => all.flatMap(({ p, body }) => [...body.matchAll(re)].map(m => m[1].trim()).filter(v => !ok(v)).map(v => `${p.id}: ${v}`));

  const badGo = bad(/\[\[Go:\s*([^\]]+)\]\]/g, valid);
  check(!badGo.length, 'every Take me there opens a real screen' + (badGo.length ? ': ' + badGo.join('; ') : ''));

  const badLinks = bad(/\]\(help:([^)\s]+)\)/g, id => book.byId.has(id));
  check(!badLinks.length, 'every link to another help page works' + (badLinks.length ? ': ' + badLinks.join('; ') : ''));

  const srcText = [html, ...listJs(path.join(ROOT, 'src')).map(f => fs.readFileSync(f, 'utf8'))].join('\n');
  const badShow = bad(/\[\[Show me:\s*([^|\]]+)/g, t => srcText.includes(`data-help="${t}"`));
  check(!badShow.length, 'every Show me points at something on screen' + (badShow.length ? ': ' + badShow.join('; ') : ''));

  const glossary = book.chapters.find(c => /glossary/.test(c.id));
  const terms = glossary ? new Set(glossary.pages.map(p => p.id)) : null;
  const badTerms = terms ? bad(/\{\{([^|}]+)/g, t => terms.has(slug(t))) : [];
  check(!badTerms.length, 'every glossary word is in the glossary' + (badTerms.length ? ': ' + badTerms.join('; ') : ''));

  const howToWithoutGo = book.pages.filter(p => /^How to\b|^Adding\b|^Recording\b/i.test(p.title) && !/\[\[Go:/.test(p.body)).map(p => p.id);
  check(!howToWithoutGo.length, 'every how-to page has a Take me there' + (howToWithoutGo.length ? ': ' + howToWithoutGo.join(', ') : ''));

  const { plainText } = await import(path.join(ROOT, 'src/help/search.js'));
  const long = book.pages.map(p => [p.id, plainText(p.body).split(/\s+/).filter(Boolean).length]).filter(([, n]) => n > 250);
  check(!long.length, 'no page is longer than 250 words' + (long.length ? ': ' + long.map(([id, n]) => `${id} (${n})`).join(', ') : ''));

  const { renderMarkdown } = await import(path.join(ROOT, 'src/help/render.js'));
  const renderFails = book.pages.filter(p => { try { return !renderMarkdown(p.body); } catch (e) { return true; } }).map(p => p.id);
  check(!renderFails.length, 'every page renders' + (renderFails.length ? ': ' + renderFails.join(', ') : ''));

  check(book.pages.length >= 15, `Parts 1–2 have about 15 pages or more (${book.pages.length})`);
})().catch(e => { console.log('FAIL help content test crashed: ' + e.message); process.exitCode = 1; });

function listJs(dir) {
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap(d => d.isDirectory() ? listJs(path.join(dir, d.name)) : d.name.endsWith('.js') ? [path.join(dir, d.name)] : []);
}
function slug(t) { return String(t).trim().toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, ''); }
