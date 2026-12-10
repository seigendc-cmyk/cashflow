// LedgerFlow runs on computers and tablets. Phones get one message instead
// of the app. Tablets get the full app, and every page fits their screen.
const fs = require('fs');
const { chromium, devices } = require('playwright');
const { APP, NM, OUT } = require('./paths.cjs');

const PAGES = [
  ['Dashboard', "navigate('dashboard')"], ['Transactions', 'openTxRegisterModal()'], ['Debtors & creditors', "openARAPModal('DEBTOR')"],
  ['Fixed assets', 'openAssetModal()'], ['Reports: cash & bank', "openReportsModal('CASH_BANK')"], ['Reports: profit & loss', "openReportsModal('PNL')"],
  ['Reports: balance sheet', "openReportsModal('BALANCE_SHEET')"], ['Reports: trial balance', "openReportsModal('TRIAL_BALANCE')"],
  ['Reports: CAPEX plans', "openReportsModal('CAPEX_PLANS')"], ['Chart of accounts', 'openCOAModal()'], ['Projects', 'openProjectModal()'],
  ['Settings', "openSettingsModal('COMPANY')"], ['Staff & roles', "openSettingsModal('STAFF')"], ['Data & backup', 'openBackupModal()']
];

(async () => {
  const b = await chromium.launch();
  const errs = [];
  const check = (cond, msg) => console.log((cond ? 'PASS ' : 'FAIL ') + msg);
  const open = async (options, port) => {
    const ctx = await b.newContext({ ...options, serviceWorkers: 'block' });
    await ctx.route('**/*', r => {
      const u = r.request().url();
      if (u.includes('sql-wasm.js')) return r.fulfill({ body: fs.readFileSync(NM + '/sql.js/dist/sql-wasm.js'), contentType: 'application/javascript' });
      if (u.endsWith('sql-wasm.wasm')) return r.fulfill({ body: fs.readFileSync(NM + '/sql.js/dist/sql-wasm.wasm'), contentType: 'application/wasm' });
      if (/\/(sw\.js|manifest\.webmanifest|icons\/)/.test(u)) return r.fulfill({ status: 404, body: '' });
      if (u.startsWith('http://localhost')) return r.fulfill({ body: fs.readFileSync(APP), contentType: 'text/html' });
      return r.fulfill({ body: '', contentType: 'application/javascript' });
    });
    if (options.isMobile) await ctx.addInitScript(() => { delete window.showSaveFilePicker; delete window.showOpenFilePicker; delete window.showDirectoryPicker; });
    const p = await ctx.newPage();
    p.on('pageerror', e => errs.push('PAGEERROR: ' + e.message));
    p.on('console', m => { if (m.type() === 'error') errs.push('console: ' + m.text()); });
    await p.goto(`http://localhost:${port}/app.html`);
    return { ctx, p };
  };
  const booted = p => p.waitForFunction(() => window.__lfBooted === true, null, { timeout: 20000 }).then(() => true, () => false);

  // ---- Phones: one message, no app ----
  for (const [name, dev] of [['Android phone', devices['Pixel 7']], ['Android phone turned sideways', devices['Pixel 7 landscape']], ['iPhone', devices['iPhone 13']]]) {
    const { ctx, p } = await open(dev, 8772);
    await p.waitForTimeout(4500); // longer than the start-up watchdog waits
    const r = await p.evaluate(() => {
      const box = document.getElementById('phoneBlock');
      const shown = el => el && getComputedStyle(el).display !== 'none' && el.getBoundingClientRect().height > 0;
      return {
        message: shown(box) && /runs on a computer or tablet/.test(box.textContent) && /ledgerflow\.seigencl\.com/.test(box.textContent),
        appHidden: !shown(document.getElementById('appShell') || document.querySelector('main')),
        notStarted: !window.__lfBooted, noFailureBox: !document.getElementById('bootFailure'),
        noInstall: !shown(document.getElementById('installAppBtn'))
      };
    });
    check(r.message && r.appHidden, `${name}: shows only the "runs on a computer or tablet" message`);
    check(r.notStarted && r.noFailureBox && r.noInstall, `${name}: the app does not start, offers no install and shows no start-up error`);
    if (name === 'Android phone') await p.screenshot({ path: OUT + '/phone-blocked.png' });
    await ctx.close();
  }

  // ---- Tablet: the full app, every page fits ----
  for (const [name, dev] of [['Android tablet', devices['Galaxy Tab S4']], ['iPad', devices['iPad Mini']]]) {
    const { ctx, p } = await open(dev, 8773);
    check(await booted(p) && !(await p.$('#phoneBlock')), `${name}: LedgerFlow starts`);
    const W = dev.viewport.width;
    const bad = [];
    for (const [page, js] of PAGES) {
      await p.evaluate(js); await p.waitForTimeout(300);
      const r = await p.evaluate((W) => {
        const clipBox = el => { for (let a = el.parentElement; a; a = a.parentElement) if (getComputedStyle(a).overflowX !== 'visible') return a; return null; };
        const tableScroller = a => a && /(auto|scroll)/.test(getComputedStyle(a).overflowX) && a.querySelector('table');
        const cut = [];
        for (const el of document.querySelectorAll('button, input, select, textarea, label, a, h1, h2, h3, p, legend')) {
          const s = getComputedStyle(el), rc = el.getBoundingClientRect();
          if (s.display === 'none' || s.visibility === 'hidden' || !rc.width || !rc.height) continue;
          const cb = clipBox(el);
          if (tableScroller(cb)) continue;
          const limit = Math.min(W, cb && cb !== document.documentElement && cb !== document.body ? cb.getBoundingClientRect().right : W);
          if (rc.right > limit + 1) cut.push((el.textContent || el.value || el.tagName).trim().slice(0, 30));
        }
        return { wide: document.documentElement.scrollWidth - W, cut: [...new Set(cut)].slice(0, 3) };
      }, W);
      if (r.wide > 0 || r.cut.length) bad.push(`${page}${r.wide > 0 ? ` ${r.wide}px too wide` : ''}${r.cut.length ? ` cut off: ${r.cut.join(', ')}` : ''}`);
    }
    check(!bad.length, `${name}: all ${PAGES.length} pages fit the screen` + (bad.length ? ' — ' + bad.join(' | ') : ''));
    if (name === 'Android tablet') {
      const d = await p.evaluate(() => {
        const visible = el => el && !el.closest('.hidden') && el.getBoundingClientRect().height > 0;
        const page = document.querySelector('#diskStatusText')?.closest('section') || document.body;
        const msgs = [...page.querySelectorAll('p, span, div')].filter(e => visible(e) && !e.children.length && /cannot save to a file|can't save to a file/.test(e.textContent));
        return { msgs: msgs.length, download: visible([...document.querySelectorAll('button')].find(b => /Download backup file/.test(b.textContent))),
          hidden: !visible(document.getElementById('backupFolderChooseBtn')) && !visible(document.getElementById('backupKeepRow')) && !visible(document.getElementById('diskLinkBtn')) };
      });
      check(d.msgs === 1 && d.download && d.hidden, 'Android tablet: Data & backup says once that it cannot save to a file, offers Download backup file and hides the file and folder controls');
      await p.screenshot({ path: OUT + '/tablet-data-backup.png', fullPage: true });
    }
    await ctx.close();
  }

  // ---- A narrow window on a computer still opens the app ----
  {
    const { ctx, p } = await open({ viewport: { width: 520, height: 800 } }, 8774);
    check(await booted(p) && !(await p.$('#phoneBlock')), 'a narrow window on a computer still opens LedgerFlow');
    await ctx.close();
  }

  check(errs.length === 0, 'no page errors' + (errs.length ? ': ' + errs.slice(0, 3).join(' | ') : ''));
  await b.close();
})();
