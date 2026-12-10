// Unit tests for the Help Book's pure modules (no browser needed).
const check = (cond, msg) => console.log((cond ? 'PASS ' : 'FAIL ') + msg);
const throws = (fn, re) => { try { fn(); return false; } catch (e) { return re.test(e.message); } };

const CH_A = `---
chapter: daily-work.dashboard
part: Daily work
title: Reading the dashboard
---

## The dashboard at a glance
<!-- id: dashboard-overview | screens: dashboard | keywords: kpi , projection -->
The dashboard shows **cash**.

## The Show switch
<!-- id: dashboard-show-switch | screens: dashboard -->
Choose what to include.
`;
const CH_B = `---
chapter: getting-started.intro
part: Getting started
title: What LedgerFlow does
---

## Welcome
<!-- id: welcome | screens: -->
Hello.
`;

(async () => {
  const bp = await import('../src/help/book-parse.js');

  // ---- Task 1: parser ----
  const a = bp.parseChapter(CH_A, 2);
  check(a.id === 'daily-work.dashboard' && a.part === 'Daily work' && a.title === 'Reading the dashboard' && a.pages.length === 2, 'parseChapter reads the chapter id, part, title and its pages');
  check(JSON.stringify(a.pages[1].screens) === '["dashboard"]', 'a page lists the screens it is about');
  check(JSON.stringify(a.pages[0].keywords) === '["kpi","projection"]', 'keywords are split on commas and trimmed');
  check(!a.pages[0].body.includes('<!--') && a.pages[0].body.includes('The dashboard shows **cash**.'), 'the page body leaves out the page settings line');
  check(throws(() => bp.parseChapter(CH_A.replace('id: dashboard-overview | ', ''), 1), /daily-work\.dashboard.*The dashboard at a glance|The dashboard at a glance.*daily-work\.dashboard/), 'a page without an id is an error naming the chapter and page');

  const b = bp.parseChapter(CH_B, 1);
  const book = bp.buildBook([a, b]);
  check(book.pages.map(p => p.id).join(',') === 'welcome,dashboard-overview,dashboard-show-switch', 'the book orders pages by chapter order, then page order');
  const show = book.byId.get('dashboard-show-switch');
  check(show.index === 2 && show.number === 2 && show.chapterPageCount === 2 && show.chapterId === 'daily-work.dashboard', 'each page knows its place in the book and in its chapter');
  check(book.parts.map(p => p.name).join('|') === 'Getting started|Daily work' && book.parts[1].chapters[0] === a, 'chapters are grouped into parts in book order');
  check(throws(() => bp.buildBook([a, bp.parseChapter(CH_A.replace('daily-work.dashboard', 'other.chapter'), 3)]), /dashboard-overview/), 'the same page id in two chapters is an error naming the id');

  // ---- Task 2: renderer ----
  const { renderMarkdown: md } = await import('../src/help/render.js');
  const h = md([
    '### A heading', '#### Smaller', '',
    'Some **bold**, *italic* and `code` text.', '',
    '- one', '- two', '',
    '1. first', '2. second', '',
    '> A tip', '',
    'See [the dashboard](help:dashboard-overview) or [the web](https://example.com).', '',
    '[[Go: reports:PNL]]', '',
    '[[Show me: dashboard-show-switch | The "Show" switch]]', '',
    'An {{accrual}} and a {{trial balance|trial balances}}.'
  ].join('\n'));
  check(h.includes('<h3') && h.includes('A heading</h3>') && h.includes('<h4') && h.includes('Smaller</h4>'), 'headings become h3 and h4');
  check(h.includes('<strong>bold</strong>') && h.includes('<em>italic</em>') && h.includes('<code>code</code>') && /<p[^>]*>Some/.test(h), 'paragraphs, bold, italic and code');
  check(/<ul[^>]*>\s*<li>one<\/li>\s*<li>two<\/li>\s*<\/ul>/.test(h) && /<ol[^>]*>\s*<li>first<\/li>\s*<li>second<\/li>\s*<\/ol>/.test(h), 'bulleted and numbered lists');
  check(/<div class="help-tip">[\s\S]*A tip[\s\S]*<\/div>/.test(h), 'a > line becomes a tip box');
  check(h.includes('<a href="#" data-help-link="dashboard-overview">the dashboard</a>'), 'help: links point to a help page');
  check(h.includes('href="https://example.com"') && h.includes('target="_blank"') && h.includes('rel="noopener"'), 'web links open in a new tab');
  check(h.includes('data-help-go="reports:PNL"') && />Take me there</.test(h), '[[Go: …]] becomes a Take me there button');
  check(h.includes('data-help-show="dashboard-show-switch"') && h.includes('data-help-note="The &quot;Show&quot; switch"') && />Show me</.test(h), '[[Show me: …]] becomes a Show me button with its note escaped');
  check(h.includes('<span class="help-term" data-term="accrual" tabindex="0">accrual</span>') && h.includes('data-term="trial balance" tabindex="0">trial balances</span>'), '{{term}} becomes a glossary word');
  const evil = md('<img src=x onerror=alert(1)> and <script>x</script>');
  check(evil.includes('&lt;img') && !evil.includes('<img') && !evil.includes('<script'), 'HTML in the text is shown as text, never run');
  check(!md('[x](javascript:alert(1))').includes('href="javascript'), 'javascript: links are not made into links');

  // ---- Task 3: search ----
  const s = await import('../src/help/search.js');
  const sbook = bp.buildBook([bp.parseChapter(`---
chapter: c1
part: P
title: Chapter one
---

## Balance sheet
<!-- id: bs | keywords: assets -->
What you own and owe.

## Trial balance
<!-- id: tb -->
Lists every account. Compare with the [balance sheet](help:bs) when checking.

## Opening cash
<!-- id: oc -->
Set the opening cash for a project before entering money.
`, 1)]);
  const idx = s.buildSearchIndex(sbook);
  let r = s.searchBook(idx, 'balance sheet');
  check(r.length === 2 && r[0].pageId === 'bs' && r[1].pageId === 'tb', `a title match ranks above a body-only match (${r.map(x => x.pageId)})`);
  check(s.searchBook(idx, 'opening project').map(x => x.pageId).join() === 'oc' && s.searchBook(idx, 'opening zebra').length === 0, 'every word of the search must match');
  check(s.searchBook(idx, '').length === 0 && s.searchBook(idx, '   ').length === 0, 'an empty search shows no results');
  check(s.searchBook(idx, 'bal').some(x => x.pageId === 'bs'), 'words match from their start (bal finds balance)');
  check(s.searchBook(idx, 'asset')[0]?.pageId === 'bs', 'keywords are searched');
  let ok = true;
  for (const q of ['(', '*', 'a+b', '[', '\\', '<script>']) { try { const res = s.searchBook(idx, q); if (res.some(x => /<script/i.test(x.snippetHTML))) ok = false; } catch (e) { ok = false; } }
  check(ok, 'odd characters in the search do not break it or inject HTML');
  const tb = s.searchBook(idx, 'compare')[0];
  check(tb && tb.snippetHTML.includes('<mark>Compare</mark>') && tb.snippetHTML.includes('balance sheet') && !tb.snippetHTML.includes('help:bs') && !tb.snippetHTML.includes('['), `the snippet marks the match and shows links as plain text (${tb && tb.snippetHTML})`);
  check(tb && tb.title === 'Trial balance' && tb.chapterTitle === 'Chapter one', 'results carry the page and chapter titles');

  // ---- Glossary ----
  const fs = require('fs');
  const g = await import('../src/help/glossary.js');
  const gsrc = fs.readFileSync(require('path').join(__dirname, '../src/help/chapters/06a-glossary.md'), 'utf8');
  const gbook = bp.buildBook([bp.parseChapter(gsrc, 1)]);
  const gmap = g.parseGlossary(gbook);
  const TERMS = ['accrual', 'actual', 'approved', 'balance sheet', 'CAPEX', 'cash basis', 'committed', 'credit', 'creditor', 'debit', 'debtor', 'depreciation', 'double entry', 'due', 'forecast', 'hire purchase', 'opening balance', 'OpEx', 'profit and loss', 'settled', 'trial balance', 'working capital'];
  const gMissing = TERMS.filter(t => !gmap.has(g.termSlug(t)));
  check(!gMissing.length, 'the glossary has every listed term' + (gMissing.length ? ': missing ' + gMissing.join(', ') : ''));
  check(g.termSlug('Trial balance') === 'trial-balance' && g.termSlug('  trial   BALANCE ') === 'trial-balance', 'term slugs ignore case and extra spaces');
  const tbEntry = gmap.get('trial-balance');
  check(tbEntry && tbEntry.term === 'Trial balance' && /debits equal/.test(tbEntry.meaning) && tbEntry.pageId === 'glossary-h-w', 'each term carries its meaning and its page');
  check(g.parseGlossary(bp.buildBook([bp.parseChapter(CH_A, 1)])).size === 0, 'a book without a glossary chapter has no terms');

})().catch(e => { console.log('FAIL unit tests crashed: ' + e.message); process.exitCode = 1; });
