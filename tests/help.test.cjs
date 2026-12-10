// The Help Book in the running app: context, panel, book reader, printing.
// No page reloads (they can close the test browser on Windows): a "restart"
// opens a new page in the same browser profile.
const fs = require('fs');
const path = require('path');
const { chromium } = require('playwright');
const { APP, NM, OUT } = require('./paths.cjs');

let ctx;
(async () => {
  const PROFILE = path.join(OUT, 'help-profile');
  fs.rmSync(PROFILE, { recursive: true, force: true });
  ctx = await chromium.launchPersistentContext(PROFILE, { viewport: { width: 1280, height: 900 }, serviceWorkers: 'block' });
  await ctx.route('**/*', r => {
    const u = r.request().url();
    if (u.includes('sql-wasm.js')) return r.fulfill({ body: fs.readFileSync(NM + '/sql.js/dist/sql-wasm.js'), contentType: 'application/javascript' });
    if (u.endsWith('sql-wasm.wasm')) return r.fulfill({ body: fs.readFileSync(NM + '/sql.js/dist/sql-wasm.wasm'), contentType: 'application/wasm' });
    if (/\/(sw\.js|manifest\.webmanifest|icons\/)/.test(u)) return r.fulfill({ status: 404, body: '' });
    if (u.startsWith('http://localhost')) return r.fulfill({ body: fs.readFileSync(APP), contentType: 'text/html' });
    return r.fulfill({ body: '', contentType: 'application/javascript' });
  });
  for (const pg of ctx.pages()) await pg.close();
  const errs = [];
  const check = (cond, msg) => console.log((cond ? 'PASS ' : 'FAIL ') + msg);
  const URL = 'http://localhost:8775/app.html';
  const openApp = async () => {
    const p = await ctx.newPage();
    p.on('pageerror', e => errs.push('PAGEERROR: ' + e.message));
    p.on('console', m => { if (m.type() === 'error') errs.push('console: ' + m.text()); });
    p.on('dialog', d => d.accept().catch(() => {}));
    await p.goto(URL);
    await p.waitForFunction(() => window.__lfBooted === true, null, { timeout: 20000 });
    return p;
  };
  let p = await openApp();

  // ---- Task 4: content loading and screen context ----
  check(await p.evaluate(() => !window.__lfHelpParsed), 'help content is not parsed while the app starts');
  check(await p.evaluate(() => currentContextKey()) === 'dashboard', 'on the dashboard the help context is "dashboard"');
  await p.evaluate(() => openReportsModal('PNL'));
  check(await p.evaluate(() => currentContextKey()) === 'reports:PNL', 'on the P&L report the context is "reports:PNL"');
  await p.evaluate(() => openSettingsModal('STAFF'));
  check(await p.evaluate(() => currentContextKey()) === 'settings:STAFF', 'on Staff & roles the context is "settings:STAFF"');
  await p.evaluate(() => { navigate('dashboard'); openTransactionModal('IN'); });
  check(await p.evaluate(() => currentContextKey()) === 'entry-form', 'with the entry form open the context is "entry-form"');
  await p.evaluate(() => closeDialog('transactionModal'));
  check(await p.evaluate(() => { const b = getBook(); return pageForContext(b, 'nowhere:NOPE').id === b.pages[0].id && window.__lfHelpParsed === true; }), 'an unknown screen falls back to the first page of the book');
  check(await p.evaluate(() => pageForContext(getBook(), 'reports:NOPE').id === 'reports-overview'), 'an unknown tab falls back to the page for its screen');

  // ---- Task 5: panel, F1, Help button, links, Take me there ----
  const panelState = () => p.evaluate(() => {
    const el = document.getElementById('helpPanel');
    return { open: !!el && !el.classList.contains('hidden'), title: document.getElementById('helpPageTitle')?.textContent || '',
      expanded: document.getElementById('helpBtn')?.getAttribute('aria-expanded'), meta: document.getElementById('helpPageMeta')?.textContent || '' };
  });
  await p.evaluate(() => navigate('dashboard'));
  await p.locator('#main').focus();
  await p.keyboard.press('F1'); await p.waitForTimeout(200);
  let hs = await panelState();
  const dashPage = await p.evaluate(() => pageForContext(getBook(), 'dashboard').title);
  check(hs.open && hs.title === dashPage && hs.expanded === 'true', `F1 on the dashboard opens help at its page (${hs.title})`);
  check(/Chapter \d+ · page \d+ of \d+/.test(hs.meta), `the page shows its place in the book (${hs.meta})`);
  const box = await p.evaluate(() => ({ panel: document.getElementById('helpPanel').getBoundingClientRect().left, main: document.getElementById('main').getBoundingClientRect().right }));
  check(box.panel >= box.main - 1, `on a 1280-px window the help panel sits beside the page, not over it (${Math.round(box.panel)} ≥ ${Math.round(box.main)})`);
  await p.evaluate(() => closeHelp());
  check(!(await panelState()).open && (await panelState()).expanded === 'false', 'closeHelp closes the panel');
  await p.click('#helpBtn'); await p.waitForTimeout(150);
  check((await panelState()).open, 'the Help button opens the panel');
  await p.evaluate(() => closeHelp());

  // Help from inside the entry form keeps the form and what was typed
  await p.evaluate(() => openTransactionModal('IN')); await p.waitForTimeout(150);
  await p.fill('#txNote', 'Test'); await p.focus('#txNote');
  await p.keyboard.press('F1'); await p.waitForTimeout(200);
  hs = await panelState();
  const formKept = await p.evaluate(() => !document.getElementById('transactionModal').classList.contains('hidden') && document.getElementById('txNote').value === 'Test');
  check(hs.open && formKept, 'F1 in the entry form opens help and keeps the form and what was typed');
  await p.keyboard.press('Escape'); await p.waitForTimeout(150);
  const afterEsc = await p.evaluate(() => ({ help: !document.getElementById('helpPanel').classList.contains('hidden'), form: !document.getElementById('transactionModal').classList.contains('hidden'), focus: document.activeElement?.id }));
  check(!afterEsc.help && afterEsc.form && afterEsc.focus === 'txNote', `Escape in help closes only help and returns to the field (${JSON.stringify(afterEsc)})`);
  await p.evaluate(() => closeDialog('transactionModal'));

  // Search, links and back
  await p.evaluate(() => openHelp());
  const firstTitle = await p.textContent('#helpPageTitle');
  const target = await p.evaluate(() => getBook().pages[getBook().pages.length - 1]);
  await p.fill('#helpSearch', target.title); await p.waitForTimeout(300);
  const nResults = await p.locator('#helpResults [data-help-result]').count();
  check(nResults > 0, `typing in the search box lists matching pages (${nResults})`);
  await p.locator(`#helpResults [data-help-result="${target.id}"]`).first().click(); await p.waitForTimeout(150);
  check(await p.textContent('#helpPageTitle') === target.title && await p.inputValue('#helpSearch') === '', 'choosing a result shows that page and clears the search');
  await p.evaluate(() => helpBack()); await p.waitForTimeout(100);
  check(await p.textContent('#helpPageTitle') === firstTitle, 'Back returns to the page before');
  await p.evaluate(() => helpForward()); await p.waitForTimeout(100);
  check(await p.textContent('#helpPageTitle') === target.title, 'Forward goes to it again');
  await p.click('#helpPrev'); await p.waitForTimeout(100);
  const afterPrev = await p.textContent('#helpPageTitle');
  await p.click('#helpNext'); await p.waitForTimeout(100);
  const afterNext = await p.textContent('#helpPageTitle');
  check(afterPrev !== target.title && afterNext === target.title && await p.evaluate(() => document.getElementById('helpNext').disabled), 'Prev and Next turn pages, and Next stops at the last page');

  // Links inside pages: help links and Take me there
  await p.evaluate(() => {
    const body = document.getElementById('helpPageBody');
    body.insertAdjacentHTML('beforeend', '<a href="#" data-help-link="welcome" id="tLink">x</a> <button type="button" data-help-go="reports:PNL" id="tGo">Take me there</button>');
  });
  await p.click('#tGo'); await p.waitForTimeout(250);
  check(await p.evaluate(() => getCurrentPage() === 'reports' && activeReportTab === 'PNL'), 'Take me there opens the screen the page is about (P&L report)');
  await p.click('#tLink'); await p.waitForTimeout(100);
  check(await p.evaluate(() => getBook().byId.get('welcome').title) === await p.textContent('#helpPageTitle'), 'a link to another help page opens it');

  // Without permission, Take me there does not open the screen and says why
  await p.evaluate(() => navigate('dashboard'));
  const denied = await p.evaluate(() => {
    const saved = { users: staffUsers, roles: staffRoles, user: currentUser };
    staffRoles = [...staffRoles, { id: 'role_none', name: 'No access', permissions: [] }];
    currentUser = { id: 'u_none', name: 'Nora', roleId: 'role_none' };
    staffUsers = [{ ...currentUser, active: true, pinHash: 'x' }];
    const ok = goToHelpRoute('reports');
    const res = { ok, reports: getCurrentPage() === 'reports', notice: document.getElementById('helpNotice').textContent, noticeShown: !document.getElementById('helpNotice').classList.contains('hidden') };
    staffUsers = saved.users; staffRoles = saved.roles; currentUser = saved.user;
    return res;
  });
  check(denied.ok === false && !denied.reports && denied.noticeShown && /don't have access/.test(denied.notice), `without permission, Take me there stays put and says so (${denied.notice})`);
  await p.evaluate(() => closeHelp());

  // ---- Task 6: book reader ----
  const bookState = () => p.evaluate(() => ({
    open: !document.getElementById('helpBookDialog')?.classList.contains('hidden'),
    title: document.getElementById('helpBookTitle')?.textContent || '',
    meta: document.getElementById('helpBookMeta')?.textContent || '',
    current: document.querySelector('#helpBookToc [aria-current="page"]')?.dataset.helpToc || ''
  }));
  const pages = await p.evaluate(() => getBook().pages.map(x => ({ id: x.id, title: x.title })));
  await p.evaluate(id => openHelp(id), pages[0].id);
  await p.click('#helpOpenBook'); await p.waitForTimeout(200);
  let bs = await bookState();
  check(bs.open && bs.title === pages[0].title && bs.current === pages[0].id, `the book opens at the panel's page (${bs.title})`);
  check(/^Chapter 1 · page 1 of \d+/.test(bs.meta), `the book header shows the place in the book (${bs.meta})`);
  await p.keyboard.press('ArrowRight'); await p.waitForTimeout(100);
  bs = await bookState();
  check(bs.title === pages[1].title && /page 2 of/.test(bs.meta) && bs.current === pages[1].id, `→ turns to the next page (${bs.meta})`);
  await p.keyboard.press('ArrowLeft'); await p.keyboard.press('ArrowLeft'); await p.waitForTimeout(100);
  bs = await bookState();
  check(bs.title === pages[0].title, '← at the first page of the book stays there');
  await p.keyboard.press('End'); await p.waitForTimeout(100);
  const chapterLast = await p.evaluate(() => { const b = getBook(); const c = b.chapters[0]; return c.pages[c.pages.length - 1].title; });
  check((await bookState()).title === chapterLast, 'End goes to the last page of the chapter');
  await p.keyboard.press('Home'); await p.waitForTimeout(100);
  check((await bookState()).title === pages[0].title, 'Home goes to the first page of the chapter');
  await p.click('#helpBookmarkBtn'); await p.waitForTimeout(100);
  check(await p.evaluate(id => helpBookmarks().includes(id) && !!document.querySelector(`#helpBookToc [data-help-bookmarks] [data-help-toc="${id}"]`)
    && document.getElementById('helpBookmarkBtn').getAttribute('aria-pressed') === 'true', pages[0].id), 'bookmarking a page lists it under Bookmarks');
  await p.keyboard.press('ArrowRight'); await p.waitForTimeout(100);
  await p.keyboard.press('Escape'); await p.waitForTimeout(150);
  check(!(await bookState()).open, 'Escape closes the book');

  // Restart: a new page in the same profile keeps the bookmark and the last page
  await p.close();
  p = await openApp();
  const kept = await p.evaluate(() => ({ marks: helpBookmarks(), parsed: !!window.__lfHelpParsed }));
  await p.evaluate(() => openHelpBook()); await p.waitForTimeout(200);
  bs = await bookState();
  check(kept.marks.includes(pages[0].id) && bs.title === pages[1].title, `after a restart the bookmark is kept and the book opens at the last page read (${bs.title})`);
  await p.evaluate(() => closeHelpBook());
  check(await p.evaluate(id => toggleHelpBookmark(id) === false && !helpBookmarks().includes(id), pages[0].id), 'bookmarking again removes the bookmark');

  // Corrupt or stale saved state still opens help (Review Focus 4)
  for (const bad of ['{bad', '{"lastPageId":"gone","bookmarks":"x"}', '[1,2]', '{"bookmarks":["gone",5,"welcome"]}']) {
    await p.evaluate(v => localStorage.setItem('lf_help_state', v), bad);
    const r = await p.evaluate(() => {
      openHelp(); const ctxTitle = pageForContext(getBook(), currentContextKey()).title;
      const panelOk = document.getElementById('helpPageTitle').textContent === ctxTitle;
      closeHelp(); openHelpBook();
      const bookOk = !!document.getElementById('helpBookTitle').textContent;
      closeHelpBook();
      return { panelOk, bookOk, marks: helpBookmarks() };
    });
    check(r.panelOk && r.bookOk && r.marks.every(m => typeof m === 'string' && pages.some(x => x.id === m)), `saved help state ${bad} still opens help (${JSON.stringify(r)})`);
  }

  // ---- Task 7: printing ----
  const printed = await p.evaluate(() => {
    const out = {};
    const realOpen = window.open;
    const capture = key => { window.open = () => ({ document: { write: h => { out[key] = (out[key] || '') + h; }, close() {} } }); };
    const b = getBook();
    b.byId.get(b.pages[0].id).body += '\n\n[[Go: reports:PNL]] [[Show me: helpBtn | here]]';
    capture('chapter'); printHelp('chapter', b.pages[0].id);
    capture('book'); printHelp('book', b.pages[0].id);
    window.open = () => null;
    const noticeBefore = document.body.innerText.includes('print window was blocked');
    printHelp('book', b.pages[0].id);
    const blocked = !noticeBefore && document.body.innerText.includes('print window was blocked');
    window.open = realOpen;
    const ch = b.chapters.find(c => c.id === b.pages[0].chapterId);
    return { out, chTitles: ch.pages.map(x => x.title), others: b.pages.filter(x => x.chapterId !== ch.id).map(x => x.title), all: b.pages.map(x => x.title), chTitle: ch.title, blocked };
  });
  const has = (html, t) => html.includes(t.replace(/&/g, '&amp;'));
  check(printed.out.chapter && printed.chTitles.every(t => has(printed.out.chapter, t)) && printed.others.every(t => !has(printed.out.chapter, t)) && printed.out.chapter.includes('LedgerFlow Help — ' + printed.chTitle), 'printing a chapter prints only that chapter, with its heading');
  check(printed.out.book && printed.all.every(t => has(printed.out.book, t)) && printed.out.book.includes('The complete book'), 'printing the book prints every page');
  check(!/data-help-(go|show)/.test(printed.out.chapter + printed.out.book), 'printed help leaves out Take me there and Show me buttons');
  check(/break-before:\s*page/.test(printed.out.book), 'each chapter starts on a new printed page');
  check(printed.blocked, 'a blocked print window says so');
  check(await p.evaluate(() => !!document.getElementById('helpPrintChapter') && !!document.getElementById('helpPrintBook')), 'the book has Print this chapter and Print the whole book');

  // ---- Task 9: Show me spotlight ----
  await p.evaluate(() => navigate('data')); await p.waitForTimeout(150);
  const shown = await p.evaluate(async () => {
    const ok = await showMe('dashboard-show-switch', 'This switch chooses what counts.');
    const spot = document.getElementById('helpSpotlight');
    const hole = document.getElementById('helpSpotlightHole')?.getBoundingClientRect();
    const t = document.querySelector('[data-help="dashboard-show-switch"]').getBoundingClientRect();
    return { ok, page: getCurrentPage(), visible: !!spot && !spot.classList.contains('hidden'),
      near: !!hole && ['left', 'top', 'right', 'bottom'].every(k => Math.abs(hole[k] - t[k]) <= 8),
      note: document.getElementById('helpSpotlightNote')?.textContent || '', live: document.getElementById('helpLive')?.textContent || '' };
  });
  check(shown.ok && shown.page === 'dashboard' && shown.visible, `Show me goes to the dashboard and lights up the switch (${JSON.stringify({ ok: shown.ok, page: shown.page })})`);
  check(shown.near, 'the spotlight hole sits around the switch (within 8 px)');
  check(shown.note.includes('This switch chooses') && shown.live.includes('This switch chooses'), 'the note is shown and read out to screen readers');
  await p.keyboard.press('Escape'); await p.waitForTimeout(100);
  check(await p.evaluate(() => document.getElementById('helpSpotlight')?.classList.contains('hidden') !== false), 'Escape ends the spotlight');
  const unknown = await p.evaluate(async () => ({ ok: await showMe('no-such-thing', 'x'), spot: !document.getElementById('helpSpotlight')?.classList.contains('hidden') }));
  check(unknown.ok === false && !unknown.spot, 'Show me with an unknown target returns false and draws nothing');

  // From a page in the panel: the Show me button lights the target and gets focus back
  await p.evaluate(() => { navigate('data'); openHelp('welcome'); document.getElementById('helpPageBody').insertAdjacentHTML('beforeend', '<button type="button" class="help-show" data-help-show="new-entry-button" data-help-note="Start here." id="tShow">Show me</button>'); });
  await p.click('#tShow'); await p.waitForTimeout(400);
  check(await p.evaluate(() => !document.getElementById('helpSpotlight').classList.contains('hidden') && document.getElementById('helpSpotlightNote').textContent.includes('Start here.')), 'a Show me button in a help page lights up its target');
  await p.mouse.click(5, 5); await p.waitForTimeout(150);
  check(await p.evaluate(() => document.getElementById('helpSpotlight').classList.contains('hidden') && document.activeElement?.id === 'tShow'), 'a click ends the spotlight and focus returns to the Show me button');
  await p.evaluate(() => closeHelp());

  // On a tablet the note stays on screen
  {
    const tab = await chromium.launch();
    const tctx = await tab.newContext({ ...require('playwright').devices['Galaxy Tab S4'], serviceWorkers: 'block' });
    await tctx.route('**/*', r => {
      const u = r.request().url();
      if (u.includes('sql-wasm.js')) return r.fulfill({ body: fs.readFileSync(NM + '/sql.js/dist/sql-wasm.js'), contentType: 'application/javascript' });
      if (u.endsWith('sql-wasm.wasm')) return r.fulfill({ body: fs.readFileSync(NM + '/sql.js/dist/sql-wasm.wasm'), contentType: 'application/wasm' });
      if (u.startsWith('http://localhost')) return r.fulfill({ body: fs.readFileSync(APP), contentType: 'text/html' });
      return r.fulfill({ status: 404, body: '' });
    });
    const tp = await tctx.newPage();
    tp.on('pageerror', e => errs.push('TABLET PAGEERROR: ' + e.message));
    await tp.goto(URL); await tp.waitForFunction(() => window.__lfBooted === true, null, { timeout: 20000 });
    const fits = [];
    for (const target of ['new-entry-button', 'dashboard-basis-switch', 'report-tabs']) {
      fits.push(await tp.evaluate(async t => {
        const ok = await showMe(t, 'A longer note that explains what this part of the screen does, so the box has some height.');
        const r = document.getElementById('helpSpotlightNote').getBoundingClientRect();
        const res = { t, ok, inside: r.left >= 0 && r.top >= 0 && r.right <= innerWidth && r.bottom <= innerHeight };
        endShowMe();
        return res;
      }, target));
    }
    check(fits.every(f => f.ok && f.inside), `on a tablet the note box stays on screen (${JSON.stringify(fits)})`);
    // With help open beside the form, the data page and the planner, nothing is cut off
    const { fitsScreen } = require('./helpers/fit.cjs');
    const TW = require('playwright').devices['Galaxy Tab S4'].viewport.width;
    const tabBad = [];
    for (const [name, js] of [['dashboard with help', "navigate('dashboard'); openHelp()"], ['entry form with help', "closeHelp(); openTransactionModal('OUT'); openHelp()"],
      ['data page', "closeHelp(); closeDialog('transactionModal'); openBackupModal()"], ['CAPEX planner', "navigate('dashboard'); openCapexPlanner()"]]) {
      await tp.evaluate(js); await tp.waitForTimeout(250);
      const r = await fitsScreen(tp, TW);
      if (r.wide > 0 || r.cut.length) tabBad.push(`${name}: ${r.wide > 0 ? r.wide + 'px too wide ' : ''}${r.cut.join(', ')}`);
    }
    check(!tabBad.length, 'on a tablet, help and the (?) buttons fit the screen' + (tabBad.length ? ' — ' + tabBad.join(' | ') : ''));
    await tab.close();
  }

  // ---- Task 11: (?) buttons ----
  const qs = await p.evaluate(async () => {
    const found = [];
    const grab = where => document.querySelectorAll('.help-q').forEach(b => { if (b.getClientRects().length && !b.closest('.hidden')) found.push({ where, page: b.dataset.helpPage, label: b.getAttribute('aria-label') || '' }); });
    navigate('dashboard'); grab('dashboard');
    openTransactionModal('OUT'); grab('entry form'); closeDialog('transactionModal');
    openBackupModal(); grab('data');
    navigate('dashboard'); openCapexPlanner(); await new Promise(r => setTimeout(r, 150)); grab('capex planner');
    if (typeof closeCapexPlanner === 'function') closeCapexPlanner();
    navigate('dashboard');
    const book = getBook();
    return { found, bad: found.filter(f => !book.byId.has(f.page) || !/^Help: \S/.test(f.label)) };
  });
  const wheres = [...new Set(qs.found.map(f => f.where))];
  check(['dashboard', 'entry form', 'data', 'capex planner'].every(w => wheres.includes(w)) && qs.found.length >= 6, `(?) buttons sit by the tricky controls (${qs.found.length}: ${wheres.join(', ')})`);
  check(!qs.bad.length, 'every (?) button opens a real help page and says what it is about' + (qs.bad.length ? ': ' + JSON.stringify(qs.bad) : ''));
  await p.click('[data-view-filter="dashboard"] .help-q[data-help-page="dashboard-views"]'); await p.waitForTimeout(200);
  check(await p.evaluate(() => isHelpOpen() && document.getElementById('helpPageTitle').textContent === getBook().byId.get('dashboard-views').title), 'the (?) by the Show switch opens help at "What the views mean"');
  await p.evaluate(() => closeHelp());

  // ---- Task 10: glossary words ----
  await p.evaluate(() => { openHelp('welcome'); document.getElementById('helpPageBody').insertAdjacentHTML('beforeend', '<p>See <span class="help-term" data-term="Trial balance" tabindex="0" id="tTerm">trial balance</span>.</p>'); });
  await p.waitForTimeout(100); // openHelp moves focus to the page title on the next frame
  await p.focus('#tTerm'); await p.waitForTimeout(100);
  const tip = await p.evaluate(() => { const t = document.getElementById('tTerm'); const tipEl = document.getElementById(t.getAttribute('aria-describedby') || 'none');
    return { shown: !!tipEl && !tipEl.classList.contains('hidden') && tipEl.getAttribute('role') === 'tooltip', text: tipEl?.textContent || '' }; });
  check(tip.shown && /debits equal/.test(tip.text), `focusing a glossary word shows its meaning (${tip.text.slice(0, 60)})`);
  await p.keyboard.press('Escape'); await p.waitForTimeout(80);
  check(await p.evaluate(() => document.getElementById('helpTermTip').classList.contains('hidden') && !document.getElementById('helpPanel').classList.contains('hidden')), 'Escape hides the meaning and leaves help open');
  await p.click('#tTerm'); await p.waitForTimeout(200);
  check(await p.evaluate(() => document.getElementById('helpPageTitle').textContent === 'Glossary: H to W' && !!document.querySelector('#helpPageBody #term-trial-balance')), 'clicking a glossary word opens the glossary at that word');
  await p.evaluate(() => closeHelp());

  // ---- Final review fixes ----
  // Take me there to the screen you are already on does not reset it (a half-typed entry is kept)
  await p.evaluate(() => openTransactionModal('OUT')); await p.waitForTimeout(150);
  await p.fill('#txNote', 'Half typed'); await p.fill('#txAmount', '12.5');
  await p.evaluate(() => goToHelpRoute('entry-form:OUT')); await p.waitForTimeout(100);
  check(await p.evaluate(() => document.getElementById('txNote').value === 'Half typed' && document.getElementById('txAmount').value === '12.5'), 'Take me there to the open entry form keeps what was typed');
  await p.evaluate(() => closeDialog('transactionModal'));
  // F1 over dialogs that sit higher than the entry form still shows help on top
  for (const [name, open, close] of [['the keyboard shortcuts list', () => openShortcutsDialog(), () => closeDialog('shortcutsDialog')], ['the help book', () => openHelpBook(), () => closeHelpBook()]]) {
    await p.evaluate(open); await p.waitForTimeout(200);
    await p.keyboard.press('F1'); await p.waitForTimeout(250);
    const onTop = await p.evaluate(() => { const r = document.getElementById('helpPanel').getBoundingClientRect(); const el = document.elementFromPoint(r.left + r.width / 2, r.top + 60); return isHelpOpen() && !!el && !!el.closest('#helpPanel') && !!document.activeElement.closest('#helpPanel'); });
    check(onTop, `F1 over ${name} shows help on top of it, with focus in help`);
    await p.evaluate(() => closeHelp()); await p.evaluate(close); await p.waitForTimeout(100);
  }

  check(errs.length === 0, 'no page errors' + (errs.length ? ': ' + errs.slice(0, 3).join(' | ') : ''));
  await ctx.close();
})().catch(async e => { console.log('FAIL help test crashed: ' + e.message.split('\n')[0]); process.exitCode = 1; try { await ctx?.close(); } catch (e2) { /* gone */ } });
