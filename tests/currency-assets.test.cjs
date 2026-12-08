const { chromium } = require('playwright');
const fs = require('fs');
const { APP, LEGACY, OUT: S, NM } = require('./paths.cjs');
const NEW = APP;
(async () => {
  const b = await chromium.launch();
  const ctx = await b.newContext({ viewport: { width: 1500, height: 950 } });
  await ctx.route('**/*', r => {
    const u = r.request().url();
    if (u.includes('sql-wasm.js')) return r.fulfill({ body: fs.readFileSync(NM + '/sql.js/dist/sql-wasm.js'), contentType: 'application/javascript' });
    if (u.endsWith('sql-wasm.wasm')) return r.fulfill({ body: fs.readFileSync(NM + '/sql.js/dist/sql-wasm.wasm'), contentType: 'application/wasm' });
    if (u.includes('tailwindcss')) return r.fulfill({ body: '', contentType: 'application/javascript' });
    if (u.startsWith('file:')) return r.continue();
    return r.fulfill({ body: '', contentType: 'application/javascript' });
  });
  const errs = [];
  const check = (cond, msg) => console.log((cond ? 'PASS ' : 'FAIL ') + msg);
  const p = await ctx.newPage();
  p.on('pageerror', e => errs.push('PAGEERROR: ' + e.message)); p.on('console', m => { if (m.type()==='error') errs.push('console: '+m.text()); });
  p.on('dialog', d => d.accept());
  await p.goto('file://' + NEW); await p.waitForTimeout(2000);
  await p.evaluate(async () => { state.initialOpeningBalance = 50000; await saveState(); renderApp(); });

  // Currency
  await p.selectOption('#activeCurrencySelect', 'ZWG'); await p.waitForTimeout(300);
  let r = await p.evaluate(() => ({ k: document.getElementById('kpiOpeningCash').textContent, badge: document.getElementById('activeProjectBadge').textContent, lbl: document.querySelector('[data-currency-label]').textContent }));
  console.log(r);
  check(r.k === 'ZiG 50,000.00' && /ZWG/.test(r.badge) && r.lbl === 'ZWG', 'project currency switches to ZiG');

  // Fixed asset with forecast payment via the form
  await p.evaluate(() => openAssetModal());
  await p.fill('#assetName', 'Delivery van');
  await p.fill('#assetPurchaseDate', '2026-12-15');
  await p.fill('#assetCost', '12000');
  await p.fill('#assetResidual', '2000');
  await p.fill('#assetLifeYears', '5');
  await p.selectOption('#assetPaymentStatus', 'APPROVED');
  const hint = await p.textContent('#assetCalcHint');
  console.log(hint);
  check(/166\.67 per month/.test(hint), 'monthly depreciation (12000-2000)/60 = 166.67');
  await p.click('#assetSubmitBtn'); await p.waitForTimeout(300);
  r = await p.evaluate(() => {
    const a = state.fixedAssets[0];
    const pay = state.entries.find(e => e.id === a.linkedTxId);
    return { n: state.fixedAssets.length, pay: pay && pay.status + ':' + pay.amount, commit: document.getElementById('kpiCommitments').textContent,
      accDec: accumulatedDepreciationAt(a, '2026-12-31'), acc2y: accumulatedDepreciationAt(a, '2028-11-30'), full: accumulatedDepreciationAt(a, '2040-01-01'),
      nbvEnd: bookValueAt(a, '2040-01-01'), sched: assetYearlySchedule(a).map(x => x.year + ':' + x.charge) };
  });
  console.log(JSON.stringify(r));
  check(r.n === 1 && r.pay === 'APPROVED:12000', 'asset created with an approved CAPEX payment');
  check(r.commit === 'ZiG 12,000.00', 'payment shows as a commitment');
  check(r.accDec === 166.67 && r.acc2y === 4000 && r.full === 10000 && r.nbvEnd === 2000, 'depreciation maths (month 1, month 24, fully depreciated to residual)');
  check(r.sched.length === 6 && r.sched[0] === '2026:166.67', 'yearly schedule spans 2026-2031');
  await p.click('#assetListContainer >> text=Schedule'); await p.waitForTimeout(200);
  await p.screenshot({ path: S + '/assets.png' });

  // Overdraft block on a huge asset
  await p.fill('#assetName', 'Factory');
  await p.fill('#assetPurchaseDate', '2026-12-20');
  await p.fill('#assetCost', '9999999');
  await p.selectOption('#assetPaymentStatus', 'FORECAST');
  await p.waitForTimeout(200);
  check(await p.isDisabled('#assetSubmitBtn'), 'asset payment that would overdraw is blocked');
  await p.selectOption('#assetPaymentStatus', 'NONE'); await p.waitForTimeout(100);
  check(!(await p.isDisabled('#assetSubmitBtn')), 'same asset allowed without a payment');
  await p.evaluate(() => resetAssetForm());

  // Dispose with proceeds
  await p.click('#assetListContainer >> text=Dispose'); await p.waitForTimeout(200);
  await p.fill('#disposeDate', '2028-11-30');
  await p.fill('#disposeProceeds', '9000');
  await p.waitForTimeout(100);
  const prev = await p.textContent('#disposePreview');
  console.log(prev);
  check(/Book value at disposal: ZiG 8,000.00/.test(prev) && /Gain on disposal: ZiG 1,000.00/.test(prev), 'disposal preview: NBV 8000, gain 1000');
  await p.click('text=Confirm Disposal'); await p.waitForTimeout(300);
  r = await p.evaluate(() => { const a = state.fixedAssets[0]; const t = state.entries.find(e => e.id === a.disposalTxId); return { st: a.status, t: t && t.status + ':' + t.amount, nbv: bookValueAt(a, '2029-01-01') }; });
  check(r.st === 'DISPOSED' && r.t === 'FORECAST:9000' && r.nbv === 0, 'asset disposed, proceeds forecast in cashflow');

  // Report tab + CSV
  await p.evaluate(() => { closeAssetModal(); openReportsModal('FIXED_ASSETS'); }); await p.waitForTimeout(300);
  const repText = await p.textContent('#reportContentContainer');
  check(/Delivery van/.test(repText) && /Depreciation charge per period/.test(repText), 'fixed assets report renders');
  await p.screenshot({ path: S + '/report.png' });
  const [dl] = await Promise.all([p.waitForEvent('download'), p.evaluate(() => exportActiveReportCSV())]);
  console.log('csv:', dl.suggestedFilename());
  check(/fixed_assets_zwg\.csv$/.test(dl.suggestedFilename()), 'CSV export works with currency in name');
  await p.evaluate(() => closeReportsModal());

  // New project in ZAR keeps the first in ZWG
  await p.evaluate(() => openProjectModal());
  await p.fill('#newProjectName', 'SA branch');
  await p.selectOption('#newProjectCurrency', 'ZAR');
  await p.click('#projectModal button[type=submit]'); await p.waitForTimeout(400);
  r = await p.evaluate(() => ({ cur: state.currency, k: document.getElementById('kpiOpeningCash').textContent, fa: state.fixedAssets.length }));
  check(r.cur === 'ZAR' && r.k === 'R 0.00' && r.fa === 0, 'new project in Rand with an empty asset register');
  await p.evaluate(async () => { await switchProject(state.projects[0].id); });
  await p.waitForTimeout(300);

  // Reload persistence
  await p.reload(); await p.waitForTimeout(2000);
  r = await p.evaluate(() => ({ cur: state.currency, fa: state.fixedAssets.map(a => a.name + ':' + a.status), proj: state.projects.map(x => x.name + ':' + x.currency) }));
  console.log(JSON.stringify(r));
  check(r.cur === 'ZWG' && r.fa[0] === 'Delivery van:DISPOSED' && r.proj.includes('SA branch:ZAR'), 'currency and assets persist after reload');

  // Delete asset
  await p.evaluate(() => openAssetModal());
  await p.click('#assetListContainer >> text=Delete'); await p.waitForTimeout(200);
  await p.click('#confirmOkBtn'); await p.waitForTimeout(300);
  check(await p.evaluate(() => state.fixedAssets.length) === 0, 'asset deleted');
  console.log(errs.length ? errs.join('\n') : 'NO PAGE ERRORS');
  await b.close();
})();
