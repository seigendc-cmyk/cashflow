// Fixed assets: serial number, allocation history, buyer, credit sales
// and administrator corrections of a disposal.
const { chromium } = require('playwright');
const { APP, OUT: S } = require('./paths.cjs');

(async () => {
  const b = await chromium.launch();
  const ctx = await b.newContext({ viewport: { width: 1500, height: 950 } });
  const p = await ctx.newPage();
  const errs = [];
  const check = (cond, msg) => console.log((cond ? 'PASS ' : 'FAIL ') + msg);
  p.on('pageerror', e => errs.push('PAGEERROR: ' + e.message));
  p.on('console', m => { if (m.type() === 'error') errs.push('console: ' + m.text()); });
  await p.goto('file://' + APP); await p.waitForTimeout(1800);
  await p.evaluate(async () => { state.initialOpeningBalance = 50000; await saveState(); renderApp(); });

  // 1. New asset with serial number and allocation
  await p.click('[data-nav="assets"]'); await p.waitForTimeout(300);
  await p.fill('#assetName', 'Laptop');
  await p.fill('#assetSerial', 'SN-ABC-12345');
  await p.fill('#assetPurchaseDate', '2026-01-10');
  await p.fill('#assetCost', '1500');
  await p.fill('#assetLifeYears', '3');
  await p.fill('#assetAllocatedTo', 'Grace Moyo');
  await p.fill('#assetAllocDate', '2026-01-12');
  await p.selectOption('#assetPaymentStatus', 'NONE');
  await p.click('#assetSubmitBtn'); await p.waitForTimeout(400);
  let a = await p.evaluate(() => state.fixedAssets[0]);
  check(a.serialNumber === 'SN-ABC-12345' && a.allocatedTo === 'Grace Moyo', 'serial number and allocation saved');
  check(a.allocationHistory.length === 1 && a.allocationHistory[0].from === '2026-01-12', 'first allocation recorded with its date');
  check(/S\/N SN-ABC-12345/.test(await p.textContent('#assetListContainer')) && /Allocated to Grace Moyo/.test(await p.textContent('#assetListContainer')), 'register shows serial and holder');

  // 2. Reallocate: history keeps both holders
  await p.click('#assetListContainer >> text=Edit'); await p.waitForTimeout(200);
  check(await p.inputValue('#assetSerial') === 'SN-ABC-12345' && await p.inputValue('#assetAllocDate') === '2026-01-12', 'edit form shows serial and allocation date');
  await p.fill('#assetAllocatedTo', 'Finance department');
  await p.fill('#assetAllocDate', '2026-01-11');
  await p.click('#assetSubmitBtn'); await p.waitForTimeout(300);
  const refusal = await p.textContent('#appNotice');
  check(/on or after 2026-01-12/.test(refusal) && (await p.evaluate(() => state.fixedAssets[0].allocatedTo)) === 'Grace Moyo', `reallocation before the current one is refused (${refusal.trim()})`);
  await p.fill('#assetAllocDate', '2026-06-01');
  await p.click('#assetSubmitBtn'); await p.waitForTimeout(400);
  a = await p.evaluate(() => state.fixedAssets[0]);
  check(a.allocatedTo === 'Finance department' && a.allocationHistory.map(h => h.to + '@' + h.from).join('|') === 'Grace Moyo@2026-01-12|Finance department@2026-06-01', 'reallocation adds to the history');
  check(await p.evaluate(() => getAuditLog().some(l => l.action === 'ASSET_ALLOCATE' && /Finance department/.test(l.note || l.details || JSON.stringify(l)))), 'reallocation written to the audit log');
  await p.click('#assetListContainer >> text=Schedule'); await p.waitForTimeout(200);
  const hist = await p.textContent('#assetListContainer');
  check(/Allocation history/.test(hist) && /Grace Moyo\s*2026-01-12\s*2026-05-31/.test(hist), 'history table shows each holder with from/until dates');
  await p.screenshot({ path: S + '/asset-history.png' });

  // 3. Dispose on credit: buyer becomes a debtor, no cash-in yet
  await p.click('#assetListContainer >> text=Dispose'); await p.waitForTimeout(300);
  await p.fill('#disposeDate', '2026-11-30');
  await p.fill('#disposeProceeds', '900');
  await p.fill('#disposeBuyer', 'Tendai Ncube');
  await p.check('#disposePayLater'); await p.waitForTimeout(100);
  check(await p.isVisible('#disposeDueDate'), 'due date appears when the buyer will pay later');
  check(/Tendai Ncube will be added to Debtors/.test(await p.textContent('#disposePreview')), 'preview explains the debtor');
  await p.fill('#disposeDueDate', '2027-01-15');
  await p.screenshot({ path: S + '/asset-dispose.png' });
  await p.click('text=Confirm disposal'); await p.waitForTimeout(400);
  let r = await p.evaluate(() => {
    const a = state.fixedAssets[0];
    const d = state.arapItems.find(i => i.id === a.disposalArapId);
    const proj = state.entries.find(e => e.arapId === (d && d.id));
    return { a, d, proj: proj && proj.amount + '@' + proj.date, cash: state.entries.filter(e => /Asset Disposal/.test(e.note || '')).length };
  });
  check(r.a.status === 'DISPOSED' && r.a.buyerName === 'Tendai Ncube' && r.a.disposalProceeds === 900 && r.a.disposalDate === '2026-11-30', 'disposal saved with date, value and buyer');
  check(r.d && r.d.kind === 'DEBTOR' && r.d.partyName === 'Tendai Ncube' && r.d.totalAmount === 900 && r.d.dueDate === '2027-01-15' && /SN-ABC-12345/.test(r.d.reference), 'buyer added as a debtor with the serial as reference');
  check(r.proj === '900@2027-01-15' && r.cash === 0, 'expected receipt projected on the due date, no cash-in yet');
  check(/Sold to Tendai Ncube/.test(await p.textContent('#assetListContainer')), 'register shows the buyer');

  // 4. Administrator corrects the disposal; debtor follows
  await p.click('#assetListContainer >> text=Correct disposal'); await p.waitForTimeout(300);
  check(await p.inputValue('#disposeBuyer') === 'Tendai Ncube' && await p.isDisabled('#disposePayLater'), 'correction form prefilled; sale type locked');
  await p.fill('#disposeProceeds', '950');
  await p.fill('#disposeBuyer', 'Tendai Ncube (Pvt) Ltd');
  await p.fill('#disposeDate', '2026-11-28');
  await p.click('text=Save correction'); await p.waitForTimeout(400);
  r = await p.evaluate(() => {
    const a = state.fixedAssets[0];
    const d = state.arapItems.find(i => i.id === a.disposalArapId);
    const log = getAuditLog().find(l => l.action === 'ASSET_DISPOSAL_EDIT');
    return { a, d, log: log && JSON.stringify(log), n: state.arapItems.length };
  });
  check(r.a.disposalProceeds === 950 && r.a.buyerName === 'Tendai Ncube (Pvt) Ltd' && r.a.disposalDate === '2026-11-28', 'correction updates the asset');
  check(r.n === 1 && r.d.totalAmount === 950 && r.d.partyName === 'Tendai Ncube (Pvt) Ltd', 'correction updates the same debtor item');
  check(r.log && /value/.test(r.log) && /buyer/.test(r.log) && /date/.test(r.log), 'correction written to the audit log');

  // 5. Cash sale with buyer; correction updates the settled cash-in
  await p.fill('#assetName', 'Printer');
  await p.fill('#assetSerial', 'PR-778');
  await p.fill('#assetPurchaseDate', '2026-02-01');
  await p.fill('#assetCost', '600');
  await p.fill('#assetAllocatedTo', '');
  await p.selectOption('#assetPaymentStatus', 'NONE');
  await p.click('#assetSubmitBtn'); await p.waitForTimeout(400);
  await p.locator('#assetListContainer tr:has-text("Printer") >> text=Dispose').click(); await p.waitForTimeout(300);
  await p.fill('#disposeDate', '2026-10-01');
  await p.fill('#disposeProceeds', '200');
  await p.fill('#disposeBuyer', 'Peter Banda');
  await p.click('text=Confirm disposal'); await p.waitForTimeout(400);
  await p.locator('#assetListContainer tr:has-text("Printer") >> text=Correct disposal').click(); await p.waitForTimeout(300);
  await p.fill('#disposeProceeds', '250');
  await p.click('text=Save correction'); await p.waitForTimeout(400);
  r = await p.evaluate(() => {
    const a = state.fixedAssets.find(x => x.name === 'Printer');
    const e = state.entries.find(x => x.id === a.disposalTxId);
    return { status: e.status, amount: e.amount, settled: e.settledAmount, note: e.note, buyer: a.buyerName, alloc: a.allocationHistory.length };
  });
  check(r.status === 'SETTLED' && r.amount === 250 && r.settled === 250 && /Peter Banda/.test(r.note), 'cash sale correction updates the settled cash-in');
  check(r.alloc === 0, 'asset with no holder has no allocation history');
  await p.locator('#assetListContainer tr:has-text("Printer") >> text=Correct disposal').click(); await p.waitForTimeout(300);
  await p.fill('#disposeProceeds', '0');
  await p.click('text=Save correction'); await p.waitForTimeout(300);
  check(/cancel or reverse/.test(await p.textContent('#appNotice')), 'value cannot be zeroed while a cash-in is linked');
  await p.click('#assetDisposePanel >> text=Cancel');

  // 6. Persists after reload; report and CSV carry the new columns
  await p.reload(); await p.waitForTimeout(1800);
  a = await p.evaluate(() => state.fixedAssets.find(x => x.name === 'Laptop'));
  check(a.serialNumber === 'SN-ABC-12345' && a.buyerName === 'Tendai Ncube (Pvt) Ltd' && a.allocationHistory.length === 2 && a.disposalArapId, 'everything persists after reload');
  await p.evaluate(() => openReportsModal('FIXED_ASSETS')); await p.waitForTimeout(300);
  const rep = await p.textContent('#reportsModal');
  check(/Serial no\./.test(rep) && /SN-ABC-12345/.test(rep) && /Finance department \(until disposal\)/.test(rep) && /to Tendai Ncube \(Pvt\) Ltd for/.test(rep), 'fixed asset report shows serial, holder and buyer');
  const [dl] = await Promise.all([p.waitForEvent('download'), p.evaluate(() => exportActiveReportCSV())]);
  const csv = require('fs').readFileSync(await dl.path(), 'utf8');
  check(/Serial Number,Allocated To/.test(csv) && /Disposal Value,Bought By/.test(csv) && /"SN-ABC-12345","Finance department"/.test(csv) && /"Peter Banda"/.test(csv), 'CSV export includes serial, holder and buyer');

  // 7. Only roles with the permission can correct a disposal
  r = await p.evaluate(() => PERMISSIONS.some(x => x.key === 'act.assetDisposalEdit'));
  check(r, 'permission "Correct asset disposals" exists for roles');

  console.log(errs.length ? errs.join('\n') : 'NO PAGE ERRORS');
  await b.close();
})();
