// Age bands: parsing, band labels, Settings, and the Reports ageing schedule.
const { chromium } = require('playwright');
const { APP } = require('./paths.cjs');

(async () => {
  const b = await chromium.launch();
  const ctx = await b.newContext({ viewport: { width: 1500, height: 1000 } });
  const p = await ctx.newPage();
  const errs = [];
  const check = (cond, msg) => console.log((cond ? 'PASS ' : 'FAIL ') + msg);
  p.on('pageerror', e => errs.push('PAGEERROR: ' + e.message));
  p.on('console', m => { if (m.type() === 'error') errs.push('console: ' + m.text()); });
  await p.goto('file://' + APP); await p.waitForTimeout(1800);

  const u = await p.evaluate(() => {
    const r = {};
    try {
      r.ok = parseAgeBands('8, 4, 4');
      r.bad = ['', '0', '4,x', '1,2,3,4,5,6,7', '4000', '2.5'].map(t => parseAgeBands(t));
      r.labels = ageBandDefs([4, 8]).map(x => x.label);
      r.keys = ageBandDefs([4, 8]).map(x => x.key);
      r.idx = [0, 1, 4, 5, 8, 9, -3, 400].map(d => bandIndexFor(d, [4, 8]));
      r.current = currentAgeBands();
    } catch (e) { r.err = e.message; }
    return r;
  });
  check(!u.err, 'age band functions exist ' + (u.err || ''));
  check(u.ok && u.ok.ok === true && JSON.stringify(u.ok.ends) === '[4,8]', 'parse sorts and removes repeats');
  check(u.bad && u.bad.every(x => x.ok === false && x.error), 'parse refuses empty, zero, text, too many, too large, decimals');
  check(JSON.stringify(u.labels) === JSON.stringify(['Current', '1–4 days', '5–8 days', 'Over 8 days']), 'band labels ' + JSON.stringify(u.labels));
  check(JSON.stringify(u.keys) === JSON.stringify(['current', 'b0', 'b1', 'over']), 'band keys');
  check(JSON.stringify(u.idx) === JSON.stringify([0, 1, 1, 2, 2, 3, 0, 3]), 'band index ' + JSON.stringify(u.idx));
  check(JSON.stringify(u.current) === '[4,8]', 'default bands are 4 and 8 days');

  // Settings: save 3, 10; then a bad value is refused and nothing changes.
  await p.evaluate(() => openSettingsModal('DEFAULTS'));
  await p.waitForTimeout(200);
  const hasField = await p.locator('#defAgeBands').count();
  check(hasField === 1, 'Settings has the age bands field');
  if (hasField) {
    await p.fill('#defAgeBands', '10, 3');
    await p.evaluate(() => document.querySelector('#defAgeBands').form.requestSubmit());
    await p.waitForTimeout(300);
    const saved = await p.evaluate(() => { loadAppSettings(); return currentAgeBands(); });
    check(JSON.stringify(saved) === '[3,10]', 'saved bands survive a settings reload ' + JSON.stringify(saved));
    await p.evaluate(() => openSettingsModal('DEFAULTS'));
    await p.fill('#defAgeBands', 'abc');
    await p.evaluate(() => document.querySelector('#defAgeBands').form.requestSubmit());
    await p.waitForTimeout(300);
    const after = await p.evaluate(() => currentAgeBands());
    check(JSON.stringify(after) === '[3,10]', 'bad input is refused and the old bands stay');
    await p.evaluate(async () => { store.appSettings.defaults.ageBands = [4, 8]; await saveAppSettings(); closeSettingsModal(); });
  }

  // Reports: one debtor 6 days overdue lands in 5–8 days.
  const rep = await p.evaluate(() => {
    const d = new Date(); d.setDate(d.getDate() - 6);
    const due = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
    const acc = state.accounts.find(a => a.type === 'IN' && a.level === 2).id;
    state.arapItems = [{ id: 'ab_1', projectId: state.activeProjectId, kind: 'DEBTOR', partyName: 'Late Co', reference: 'L1', accountId: acc, totalAmount: 700, settledAmount: 0, dueDate: due, expectedDate: due, invoiceDate: due, autoProject: false, notes: '', createdAt: new Date().toISOString() }];
    openReportsModal('WORKING_CAP');
    const table = document.querySelector('#reportContentContainer table');
    const heads = [...table.querySelectorAll('thead th')].map(th => th.textContent.trim());
    const cells = [...table.querySelectorAll('tbody tr')[0].querySelectorAll('td')].map(td => td.textContent.trim());
    return { heads, cells };
  });
  const i58 = rep.heads.findIndex(h => h.startsWith('5–8 days'));
  check(i58 > 0, 'ageing schedule has a 5–8 days column ' + JSON.stringify(rep.heads));
  check(i58 > 0 && /700/.test(rep.cells[i58]), 'the overdue balance sits in 5–8 days');
  check(!rep.heads.some(h => /1 – 30|60\+/.test(h)), 'old fixed 30/60 columns are gone');

  check(errs.length === 0, 'no page errors ' + errs.join(' | '));
  await b.close();
})();
