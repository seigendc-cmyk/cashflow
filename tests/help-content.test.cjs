// Checks the Help Book's own content: it parses, every screen has a page,
// and every link, "Take me there" route and "Show me" target is real.
const fs = require('fs');
const path = require('path');
const { pathToFileURL } = require('url');
// Windows needs file:// URLs for import(); a bare D:\ path fails.
const load = rel => import(pathToFileURL(path.join(ROOT, rel)).href);
const ROOT = path.join(__dirname, '..');
const check = (cond, msg) => console.log((cond ? 'PASS ' : 'FAIL ') + msg);

(async () => {
  const { parseChapter, buildBook } = await load('src/help/book-parse.js');
  const dir = path.join(ROOT, 'src/help/chapters');
  const files = fs.readdirSync(dir).filter(f => f.endsWith('.md')).sort();
  let book = null;
  try {
    book = buildBook(files.map((f, i) => parseChapter(fs.readFileSync(path.join(dir, f), 'utf8'), i + 1)));
  } catch (e) { check(false, 'the help book parses: ' + e.message); process.exitCode = 1; return; }
  check(true, `the help book parses (${files.length} files, ${book.chapters.length} chapters, ${book.pages.length} pages)`);

  // Routes that "Take me there" can open
  const router = fs.readFileSync(path.join(ROOT, 'src/ui/router.js'), 'utf8');
  const routesBlock = router.match(/const ROUTES = \{([\s\S]*?)\n\};/)[1];
  const routeKeys = [...routesBlock.matchAll(/^\s*([\w-]+):/gm)].map(m => m[1]);
  const html = fs.readFileSync(path.join(ROOT, 'index.html'), 'utf8');
  const reportTabs = [...html.matchAll(/id="rep-tab-([A-Z_]+)"/g)].map(m => m[1]);

  // Every screen F1 can be pressed on has its own page
  const SETTINGS_TABS = ['COMPANY', 'DEFAULTS', 'PRINTING', 'STAFF'];
  const REQUIRED = [...routeKeys, ...reportTabs.map(t => 'reports:' + t), ...SETTINGS_TABS.map(t => 'settings:' + t), 'entry-form', 'capex-planner'];
  check(reportTabs.length === 9, `the nine report tabs are found (${reportTabs.length})`);
  const missing = REQUIRED.filter(k => !book.pages.some(p => p.screens.includes(k)));
  check(!missing.length, `every screen has its own help page (${REQUIRED.length} screens)` + (missing.length ? ': missing ' + missing.join(', ') : ''));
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
  const badShow = bad(/\[\[Show me:\s*([^|\]]+)/g, t => srcText.includes(`data-help="${t}"`) || (/^(dashboard|reports)-/.test(t) && srcText.includes('data-help="${slot}-' + t.replace(/^(dashboard|reports)-/, '') + '"')));
  check(!badShow.length, 'every Show me points at something on screen' + (badShow.length ? ': ' + badShow.join('; ') : ''));
  // Every Show me target in the app is used by some page
  const targets = [...new Set([...srcText.matchAll(/data-help="([\w$\{\}-]+)"/g)].map(m => m[1]))]
    .flatMap(t => t.startsWith('${slot}-') ? ['dashboard-', 'reports-'].map(x => x + t.slice(8)) : [t]);
  const usedShow = new Set(all.flatMap(({ body }) => [...body.matchAll(/\[\[Show me:\s*([^|\]]+?)\s*\|/g)].map(m => m[1])));
  const unused = targets.filter(t => !usedShow.has(t));
  check(!unused.length, `every Show me target is used by a help page (${targets.length})` + (unused.length ? ': unused ' + unused.join(', ') : ''));

  const { parseGlossary, termSlug } = await load('src/help/glossary.js');
  const terms = parseGlossary(book);
  check(terms.size >= 22, `the glossary is in the book (${terms.size} terms)`);
  const badTerms = bad(/\{\{([^|}]+)/g, t => terms.has(termSlug(t)));
  check(!badTerms.length, 'every glossary word is in the glossary' + (badTerms.length ? ': ' + badTerms.join('; ') : ''));

  const howToWithoutGo = book.pages.filter(p => /^How to\b|^Adding\b|^Recording\b/i.test(p.title) && !/\[\[Go:/.test(p.body)).map(p => p.id);
  check(!howToWithoutGo.length, 'every how-to page has a Take me there' + (howToWithoutGo.length ? ': ' + howToWithoutGo.join(', ') : ''));

  const { plainText } = await load('src/help/search.js');
  const long = book.pages.map(p => [p.id, plainText(p.body).split(/\s+/).filter(Boolean).length]).filter(([, n]) => n > 250);
  check(!long.length, 'no page is longer than 250 words' + (long.length ? ': ' + long.map(([id, n]) => `${id} (${n})`).join(', ') : ''));

  const { renderMarkdown } = await load('src/help/render.js');
  const renderFails = book.pages.filter(p => { try { return !renderMarkdown(p.body); } catch (e) { return true; } }).map(p => p.id);
  check(!renderFails.length, 'every page renders' + (renderFails.length ? ': ' + renderFails.join(', ') : ''));

  // Customer credit and ledger cards
  const want = ['arap-overpay', 'arap-on-account', 'arap-parties', 'settings-age-bands'];
  const missingCredit = want.filter(id => !book.pages.some(p => p.id === id));
  check(!missingCredit.length, 'the credit and ledger card pages are in the book' + (missingCredit.length ? ': missing ' + missingCredit.join(', ') : ''));
  check((book.pages.find(p => p.screens.includes('arap:PARTIES')) || {}).id === 'arap-parties', 'F1 on Customers & suppliers opens its page');
  check(['credit-on-account', 'ledger-card', 'age-bands'].every(t => terms.has(t)), 'the glossary explains credit on account, ledger card and age bands');
  for (const t of ['receive-on-account', 'parties-list', 'age-bands-field']) check(targets.includes(t), `Show me target ${t} is on screen`);
  check(book.pages.length >= 30, `the book has about 30 pages or more (${book.pages.length})`);
})().catch(e => { console.log('FAIL help content test crashed: ' + e.message); process.exitCode = 1; });

function listJs(dir) {
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap(d => d.isDirectory() ? listJs(path.join(dir, d.name)) : d.name.endsWith('.js') ? [path.join(dir, d.name)] : []);
}
