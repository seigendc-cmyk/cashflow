const { chromium } = require('playwright');
const fs = require('fs');
const { APP, LEGACY, OUT: S, NM } = require('./paths.cjs');
const OLD = LEGACY, NEW = APP;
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
  const watch = p => { p.on('pageerror', e => errs.push('PAGEERROR: ' + e.message)); p.on('console', m => { if (m.type()==='error') errs.push('console: '+m.text()); }); };
  const check = (cond, msg) => console.log((cond ? 'PASS ' : 'FAIL ') + msg);

  // 1. Create legacy data with yesterday's version
  let p = await ctx.newPage(); watch(p);
  await p.goto('file://' + OLD); await p.waitForTimeout(1500);
  const legacy = await p.evaluate(async () => {
    state.initialOpeningBalance = 10000;
    const per = generatePeriods();
    const acc = id => state.accounts.find(a => a.id === id);
    state.entries.push({ id: 'tx_legacy_in', projectId: state.activeProjectId, accountId: 'proj_default_acc_in_1', periodIndex: 0, periodKey: per[0].startStr, date: per[0].startStr, amount: 5000, note: 'Sales', rating: 3, isRecurring: 0, updatedAt: '' });
    state.entries.push({ id: 'tx_legacy_out', projectId: state.activeProjectId, accountId: 'proj_default_acc_out_3', periodIndex: 1, periodKey: per[1].startStr, date: per[1].startStr, amount: 3000, note: 'Payroll', rating: 4, isRecurring: 0, updatedAt: '' });
    await saveState(); renderApp();
    return calculateProjection().periodSummaries.at(-1).closingBalance;
  });
  console.log('legacy closing', legacy);
  await p.close();

  // 2. Open new version on the same saved data
  p = await ctx.newPage(); watch(p);
  await p.goto('file://' + NEW); await p.waitForTimeout(2000);
  const mig = await p.evaluate(() => ({
    statuses: state.entries.map(e => e.id + ':' + e.status),
    closing: calculateProjection().periodSummaries.at(-1).closingBalance,
    actual: document.getElementById('kpiActualCash').textContent,
    avail: document.getElementById('kpiAvailableCash').textContent
  }));
  console.log(JSON.stringify(mig));
  check(mig.closing === legacy, 'projection unchanged after upgrade');
  check(mig.statuses.every(s => s.endsWith(':FORECAST')), 'legacy entries become Forecast');
  check(mig.actual === '$10,000.00', 'actual cash = opening only (forecasts are not cash)');

  // 3. Record a DRAFT OpEx entry through the form
  const per = await p.evaluate(() => generatePeriods().map(x => x.startStr));
  await p.evaluate(() => openTransactionModal('OUT'));
  await p.selectOption('#txAccountSelect', 'proj_default_acc_out_4');
  await p.fill('#txAmount', '2000');
  await p.fill('#txDate', per[0]);
  await p.selectOption('#txStatus', 'DRAFT');
  await p.click('#txSubmitBtn'); await p.waitForTimeout(300);
  let r = await p.evaluate(() => ({ closing: calculateProjection().periodSummaries.at(-1).closingBalance, draft: state.entries.find(e => e.status === 'DRAFT') }));
  check(r.draft && r.closing === legacy, 'draft entry is excluded from projection');

  // 4. Register: Submit -> Approve via UI
  await p.click('text=Approve, settle & audit'); await p.waitForTimeout(200);
  const ref = r.draft.txRef;
  const rowBtn = async (label) => p.locator(`#regContent tr:has-text("${ref}") button:has-text("${label}")`).first().click();
  await rowBtn('Submit'); await p.waitForTimeout(200);
  await rowBtn('Approve'); await p.waitForTimeout(300);
  r = await p.evaluate((id) => ({ e: state.entries.find(x => x.id === id), closing: calculateProjection().periodSummaries.at(-1).closingBalance, commit: document.getElementById('kpiCommitments').textContent }), r.draft.id);
  console.log('after approve:', r.e.status, r.closing, r.commit);
  check(['APPROVED','DUE'].includes(r.e.status), 'approved (or due, since date passed)');
  check(r.closing === legacy - 2000, 'approved item counted in projection');
  check(r.commit === '$2,000.00', 'commitment shown');

  // 5. Partial settle via panel
  await rowBtn('Settle'); await p.waitForTimeout(200);
  await p.fill('#regSettleAmount', '500');
  await p.click('text=Confirm Settlement'); await p.waitForTimeout(300);
  r = await p.evaluate((id) => ({ e: state.entries.find(x => x.id === id), actual: document.getElementById('kpiActualCash').textContent, commit: document.getElementById('kpiCommitments').textContent, avail: document.getElementById('kpiAvailableCash').textContent }), r.e.id);
  console.log('after partial:', r.e.status, r.actual, r.commit, r.avail);
  check(r.e.status === 'PARTIALLY_SETTLED' && r.actual === '$9,500.00' && r.commit === '$1,500.00' && r.avail === '$8,000.00', 'partial settlement figures');
  await p.screenshot({ path: S + '/register.png' });

  // 6. Settle rest, then reverse
  await rowBtn('Settle Balance'); await p.waitForTimeout(200);
  await p.click('text=Confirm Settlement'); await p.waitForTimeout(300);
  await rowBtn('Reverse'); await p.waitForTimeout(200);
  await p.click('text=Confirm Reversal'); await p.waitForTimeout(200);
  check(await p.evaluate((id) => state.entries.find(x => x.id === id).status, r.e.id) !== 'REVERSED', 'reversal without reason is refused');
  await p.fill('#regReason', 'Refunded by supplier');
  await p.click('text=Confirm Reversal'); await p.waitForTimeout(300);
  r = await p.evaluate((id) => ({ e: state.entries.find(x => x.id === id), actual: document.getElementById('kpiActualCash').textContent, closing: calculateProjection().periodSummaries.at(-1).closingBalance }), r.e.id);
  check(r.e.status === 'REVERSED' && r.actual === '$10,000.00' && r.closing === legacy, 'reversal zeroes the cash impact');

  // 7. Audit log
  await p.click('#regTab-AUDIT'); await p.waitForTimeout(200);
  const auditRows = await p.locator('#regContent tbody tr').count();
  console.log('audit rows', auditRows);
  check(auditRows >= 6, 'audit log has the events');
  await p.screenshot({ path: S + '/audit.png' });
  await p.evaluate(() => navigate('dashboard')); await p.waitForTimeout(200);

  // 8. Grid: approve the legacy payroll entry, then try to edit its cell below the locked amount
  await p.evaluate(async () => { await applyStatusChange('tx_legacy_out', 'APPROVED', ''); });
  const cellSel = `input[aria-label*="Salaries, Wages"]`;
  const inp = p.locator(cellSel).nth(1);
  await inp.fill('1000'); await inp.press('Enter'); await p.waitForTimeout(300);
  r = await p.evaluate(() => ({ out: state.entries.find(e => e.id === 'tx_legacy_out'), notice: document.getElementById('appNotice').textContent, n: state.entries.length }));
  check(r.out && r.out.amount === 3000 && /can't go below/.test(r.notice), 'grid edit cannot wipe an approved item');
  await inp.fill('3500'); await inp.press('Enter'); await p.waitForTimeout(300);
  r = await p.evaluate(() => state.entries.filter(e => e.accountId === 'proj_default_acc_out_3').map(e => e.status + ':' + e.amount));
  console.log('cell entries', r);
  check(r.includes('FORECAST:500') && r.some(x => x.endsWith(':3000')), 'grid edit adds the extra as a Forecast on top');

  // 9. Overdraft blocking still works on approval
  await p.evaluate(async () => {
    const per = generatePeriods();
    state.entries.push(normalizeEntry({ id: 'tx_big', projectId: state.activeProjectId, accountId: 'proj_default_acc_cap_1', periodIndex: 0, periodKey: per[0].startStr, date: per[0].startStr, amount: 999999, status: 'PENDING_APPROVAL' }));
    await saveState(); renderApp();
    await applyStatusChange('tx_big', 'APPROVED', '');
  });
  r = await p.evaluate(() => state.entries.find(e => e.id === 'tx_big').status);
  check(r === 'PENDING_APPROVAL', 'approval that would overdraw is blocked');
  await p.screenshot({ path: S + '/main.png', fullPage: false });

  // 10. Reload: everything persisted
  const before = await p.evaluate(() => JSON.stringify(state.entries.map(e => [e.id, e.status, e.settledAmount]).sort()));
  await p.reload(); await p.waitForTimeout(2000);
  const after = await p.evaluate(() => JSON.stringify(state.entries.map(e => [e.id, e.status, e.settledAmount]).sort()));
  const auditCount = await p.evaluate(() => getAuditLog().length);
  check(before === after, 'statuses persist after reload');
  check(auditCount >= 8, 'audit log persists after reload (' + auditCount + ')');

  // 11. Reports still render
  await p.evaluate(() => { openReportsModal('BANK_LEDGER'); });
  await p.waitForTimeout(200);
  for (const t of ['CASH_BANK', 'INCOME_EXP', 'WORKING_CAP']) await p.evaluate(t => switchReportTab(t), t);
  await p.evaluate(() => closeReportsModal());

  // 12. Debtor flow
  await p.evaluate(async () => {
    const per = generatePeriods();
    state.arapItems.push({ id: 'arap_t1', projectId: state.activeProjectId, kind: 'DEBTOR', partyName: 'Acme', reference: 'INV-1', accountId: 'proj_default_acc_in_2', totalAmount: 1200, settledAmount: 0, dueDate: per[2].startStr, expectedDate: per[2].startStr, autoProject: true, notes: '', createdAt: '' });
    state.entries = syncARAPProjectedEntries(state.entries, state.arapItems).map(normalizeEntry);
    await saveState(); renderApp();
  });
  r = await p.evaluate(() => { const e = state.entries.find(e => e.id === 'arap_proj_arap_t1'); return e.status + ' ' + document.getElementById('kpiCommitmentsSub').textContent; });
  console.log('debtor:', r);
  check(/APPROVED|DUE/.test(r), 'open debtor invoice is an approved receivable');

  console.log(errs.length ? errs.join('\n') : 'NO PAGE ERRORS');
  await b.close();
})();
