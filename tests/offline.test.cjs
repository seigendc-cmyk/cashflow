const { chromium } = require('playwright');
const { APP, LEGACY, OUT: S, NM } = require('./paths.cjs');
const NEW = APP;

(async () => {
  const b = await chromium.launch();
  const ctx = await b.newContext({ viewport: { width: 1500, height: 950 }, offline: true });
  const network = [];
  await ctx.route('**/*', r => {
    const u = r.request().url();
    if (u.startsWith('file:') || u.startsWith('data:') || u.startsWith('blob:')) return r.continue();
    network.push(u);
    return r.abort();
  });
  const errs = [];
  const check = (cond, msg) => console.log((cond ? 'PASS ' : 'FAIL ') + msg);
  const p = await ctx.newPage();
  p.on('pageerror', e => errs.push('PAGEERROR: ' + e.message));
  p.on('console', m => { if (m.type() === 'error') errs.push('console: ' + m.text()); });
  p.on('dialog', d => d.accept());
  p.on('requestfailed', r => { if (!r.url().startsWith('file:') && !r.url().startsWith('data:')) network.push('failed ' + r.url()); });

  await p.goto('file://' + NEW); await p.waitForTimeout(1500);
  check(await p.evaluate(() => !!SQL && !!db), 'database engine starts with no internet');
  check(await p.evaluate(() => document.getElementById('sqliteStatusText')?.textContent !== 'SQLite Fallback Mode'), 'not in fallback mode');

  // Styling present
  const st = await p.evaluate(() => {
    const h = getComputedStyle(document.querySelector('header'));
    const body = getComputedStyle(document.body);
    return { headerBg: h.backgroundColor, sticky: h.position, bodyBg: body.backgroundColor, display: body.display };
  });
  check(st.headerBg === 'rgb(2, 6, 23)' && st.sticky === 'sticky' && st.bodyBg === 'rgb(241, 245, 249)' && st.display === 'flex', `Tailwind styles applied (${JSON.stringify(st)})`);

  // Fonts embedded and used
  await p.evaluate(() => document.fonts.ready);
  const fonts = await p.evaluate(async () => {
    await document.fonts.load('600 14px Inter'); await document.fonts.load('600 14px "JetBrains Mono"');
    return [...document.fonts].filter(f => f.status === 'loaded').map(f => f.family.replace(/"/g, ''));
  });
  check(fonts.includes('Inter') && fonts.includes('JetBrains Mono'), `fonts load from the file (${[...new Set(fonts)].join(', ')})`);

  // Save + reload offline keeps data
  await p.evaluate(async () => {
    const per = generatePeriods();
    state.entries.push(normalizeEntry({ id: 'off1', projectId: state.activeProjectId, accountId: state.accounts.find(a => a.type === 'IN' && a.parentId).id, date: per[1].startStr, periodKey: per[1].startStr, amount: 1234, status: 'FORECAST' }));
    await saveState(); renderApp();
  });
  await p.reload(); await p.waitForTimeout(1500);
  check(await p.evaluate(() => state.entries.some(e => e.id === 'off1')), 'changes saved and reloaded while offline');

  // Walk through the UI and make sure every class used has CSS
  const used = new Set();
  const collect = () => p.evaluate(() => [...document.querySelectorAll('[class]')].flatMap(el => [...el.classList])).then(a => a.forEach(c => used.add(c)));
  await collect();
  const steps = [
    () => p.evaluate(() => openTransactionModal('IN')), () => p.evaluate(() => closeTransactionModal && closeTransactionModal()),
    () => p.evaluate(() => openTxRegisterModal()), () => p.evaluate(() => document.querySelectorAll('.fixed:not(.hidden)').forEach(m => { if (m.id && m.id.endsWith('Modal')) m.classList.add('hidden'); })),
    () => p.evaluate(() => openReportsModal()),
    ...['CASH_BANK', 'PNL', 'FIXED_ASSETS'].map(t => () => p.evaluate(t => { try { switchReportTab(t); } catch (e) {} }, t)),
    () => p.evaluate(() => document.querySelectorAll('[id$="Modal"]').forEach(m => m.classList.add('hidden'))),
    () => p.evaluate(() => openARAPModal && openARAPModal()),
    () => p.evaluate(() => document.querySelectorAll('[id$="Modal"]').forEach(m => m.classList.add('hidden'))),
    () => p.evaluate(() => openAssetModal()),
    () => p.evaluate(() => document.querySelectorAll('[id$="Modal"]').forEach(m => m.classList.add('hidden'))),
    ...['COMPANY', 'DEFAULTS', 'PRINTING', 'STAFF'].map(t => () => p.evaluate(t => openSettingsModal(t), t)),
    () => p.evaluate(() => document.querySelectorAll('[id$="Modal"]').forEach(m => m.classList.add('hidden'))),
    () => p.evaluate(() => openBackupModal()),
    () => p.evaluate(() => { closeBackupModal(); openProjectModal(); }),
    () => p.evaluate(() => document.querySelectorAll('[id$="Modal"]').forEach(m => m.classList.add('hidden'))),
    () => p.click('#headerHamburgerBtn')
  ];
  for (const s of steps) { try { await s(); } catch (e) { /* step not applicable */ } await p.waitForTimeout(150); await collect(); }
  const missing = await p.evaluate(classes => {
    const text = [...document.styleSheets].flatMap(s => { try { return [...s.cssRules]; } catch (e) { return []; } }).map(r => r.cssText).join('\n');
    const esc = c => '.' + CSS.escape(c);
    return classes.filter(c => !text.includes(esc(c)));
  }, [...used]);
  console.log('classes used:', used.size, '| without Tailwind CSS:', missing.join(' ') || '(none)');
  await p.screenshot({ path: S + '/offline_menu.png' });
  await p.evaluate(() => { closeHeaderMenu(); openReportsModal(); });
  await p.waitForTimeout(300);
  await p.screenshot({ path: S + '/offline_report.png' });

  // Print window also offline
  const [popup] = await Promise.all([ctx.waitForEvent('page'), p.evaluate(() => printActiveReport())]);
  await popup.waitForTimeout(800);
  const pst = await popup.evaluate(() => ({ rows: document.querySelectorAll('tr').length, font: getComputedStyle(document.body).fontFamily }));
  check(pst.rows > 5, `print window renders offline (${pst.rows} rows, font ${pst.font})`);

  check(network.length === 0, `no internet requests attempted (${network.length}) ${network.slice(0, 5).join(' ')}`);
  console.log(errs.length ? errs.join('\n') : 'no page errors');
  await b.close();
})();
