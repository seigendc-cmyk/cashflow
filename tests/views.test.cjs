// Report views: actual / committed / forecast / custom scope, cash and
// accrual basis, shared between dashboard and reports, saved, and used by
// exports. Planning view (default) must be unchanged.
const { chromium } = require('playwright');
const { APP, OUT: S } = require('./paths.cjs');

(async () => {
  const b = await chromium.launch();
  const ctx = await b.newContext({ viewport: { width: 1500, height: 950 }, acceptDownloads: true });
  const p = await ctx.newPage();
  const errs = [];
  const check = (cond, msg) => console.log((cond ? 'PASS ' : 'FAIL ') + msg);
  p.on('pageerror', e => errs.push('PAGEERROR: ' + e.message));
  p.on('console', m => { if (m.type() === 'error') errs.push('console: ' + m.text()); });
  await p.goto('file://' + APP); await p.waitForTimeout(1800);

  // Known data set across Jan-Dec 2026
  await p.evaluate(async () => {
    state.anchorDate = '2026-01-01'; state.granularity = 'MONTH'; state.periodCount = 12; state.initialOpeningBalance = 10000;
    const lvl2 = t => state.accounts.find(a => a.type === t && a.level === 2).id;
    const IN = lvl2('IN'), OUT = lvl2('OUT'), CAP = lvl2('CAPEX');
    const mk = (id, accountId, amount, date, status, extra = {}) => normalizeEntry({ id, projectId: state.activeProjectId, accountId, amount, date, periodKey: date, status, ...extra });
    state.entries = [
      mk('A', IN, 1000, '2026-02-10', 'SETTLED', { settledAmount: 1000, actualDate: '2026-03-05' }),
      mk('B', OUT, 400, '2026-02-15', 'PARTIALLY_SETTLED', { settledAmount: 150, actualDate: '2026-02-20' }),
      mk('C', OUT, 300, '2026-04-01', 'APPROVED'),
      mk('D', IN, 500, '2026-05-01', 'FORECAST'),
      mk('E', OUT, 200, '2026-05-01', 'PENDING_APPROVAL'),
      mk('F', OUT, 100, '2026-06-01', 'DRAFT'),
      mk('G', CAP, 1200, '2026-01-15', 'SETTLED', { settledAmount: 1200, actualDate: '2026-01-15' })
    ];
    state.arapItems = [{ id: 'arap_test1', projectId: state.activeProjectId, kind: 'DEBTOR', partyName: 'Acme Ltd', reference: 'INV-9', accountId: IN,
      totalAmount: 800, settledAmount: 0, invoiceDate: '2026-01-20', dueDate: '2026-03-31', expectedDate: '2026-04-15', autoProject: true, notes: '', createdAt: '2026-01-20T08:00:00Z' }];
    state.entries = syncARAPProjectedEntries(state.entries, state.arapItems);
    state.fixedAssets = [{ id: 'fa1', projectId: state.activeProjectId, name: 'Server', assetTag: 'FA-001', accountId: CAP, purchaseDate: '2026-01-15',
      cost: 1200, residualValue: 0, usefulLifeMonths: 12, status: 'ACTIVE', disposalDate: '', disposalProceeds: 0, linkedTxId: 'G', disposalTxId: '', notes: '', allocationHistory: [] }];
    await saveState(); renderApp();
  });

  const totals = v => p.evaluate(v => {
    const r = calculateProjection(undefined, undefined, undefined, v ? normalizeView(v) : null);
    const sum = k => Math.round(r.periodSummaries.reduce((s, x) => s + x[k], 0) * 100) / 100;
    return { in: sum('totalIn'), opex: sum('totalOpEx'), capex: sum('totalCapex'), inByMonth: r.periodSummaries.map(x => x.totalIn), closing: r.periodSummaries.at(-1).closingBalance };
  }, v);

  let t = await totals(null);
  check(t.in === 2300 && t.opex === 700 && t.capex === 1200 && t.inByMonth[1] === 1000, `planning projection unchanged (in ${t.in}, opex ${t.opex}, capex ${t.capex})`);
  const tDefault = await totals({ mode: 'ALL', basis: 'CASH' });
  check(JSON.stringify(tDefault) === JSON.stringify(t), 'default view equals the planning projection');

  t = await totals({ mode: 'ACTUAL', basis: 'CASH' });
  check(t.in === 1000 && t.opex === 150 && t.capex === 1200, `actual cash: only paid amounts (in ${t.in}, opex ${t.opex}, capex ${t.capex})`);
  check(t.inByMonth[1] === 0 && t.inByMonth[2] === 1000, 'actual cash: receipt counted in March, when it was actually paid');
  check(t.closing === 10000 + 1000 - 150 - 1200, 'actual cash closing balance');

  t = await totals({ mode: 'COMMITTED', basis: 'CASH' });
  check(t.in === 1800 && t.opex === 700 && t.capex === 1200, `actual + committed adds approved, due and unpaid part (in ${t.in}, opex ${t.opex})`);

  t = await totals({ mode: 'CUSTOM', basis: 'CASH', statuses: ['PENDING_APPROVAL', 'DRAFT'] });
  check(t.in === 0 && t.opex === 300 && t.capex === 0, `custom view: pending + draft only (opex ${t.opex})`);

  t = await totals({ mode: 'ALL', basis: 'ACCRUAL' });
  check(t.in === 2300 && t.opex === 700, `accrual: income and costs in full (in ${t.in}, opex ${t.opex})`);
  check(t.inByMonth[0] === 800, 'accrual: invoice counted on its invoice date (January)');
  check(t.capex === 1200 && (await p.evaluate(() => calculateProjection(undefined, undefined, undefined, normalizeView({ mode: 'ALL', basis: 'ACCRUAL' })).periodSummaries.map(x => x.totalCapex).every(v => v === 100))), 'accrual: asset purchase replaced by 100/month depreciation');

  t = await totals({ mode: 'ACTUAL', basis: 'ACCRUAL' });
  check(t.in === 1000 && t.opex === 400 && t.capex === 1200, `accrual + actual: paid items at full value, unpaid invoice excluded (in ${t.in}, opex ${t.opex})`);

  // UI: dashboard filter
  await p.click('[data-view-filter="dashboard"] [data-view-dashboard="ACTUAL"]'); await p.waitForTimeout(400);
  let ui = await p.evaluate(() => ({ kIn: document.getElementById('kpiTotalIn').textContent, head: document.getElementById('kpiProjectionHeading').textContent,
    ro: document.querySelector('#gridTableBody input[onchange^="handleCellCommit"]')?.readOnly, saved: appSettings.view }));
  check(ui.kIn === '$1,000.00' && /Actual cash/.test(ui.head), `dashboard KPIs follow the view (${ui.kIn})`);
  check(ui.ro === true, 'grid cells are read-only outside the planning view');
  check(ui.saved.mode === 'ACTUAL' && ui.saved.basis === 'CASH', 'view saved in settings');
  await p.screenshot({ path: S + '/view-actual.png' });

  // Reports share the same view
  await p.click('[data-nav="reports"]'); await p.waitForTimeout(300);
  ui = await p.evaluate(() => ({ pressed: document.querySelector('[data-view-filter="reports"] [data-view-reports="ACTUAL"]').getAttribute('aria-pressed'), stamp: document.getElementById('reportViewStamp').textContent }));
  check(ui.pressed === 'true' && /Actual cash • Cash basis/.test(ui.stamp), 'reports show the same view');
  await p.click('[data-view-filter="reports"] [data-view-reports="ACCRUAL"]'); await p.waitForTimeout(300);
  await p.click('#rep-tab-INCOME_EXP'); await p.waitForTimeout(300);
  const ie = await p.textContent('#reportContentContainer');
  check(/Accrual Basis/.test(ie) && /DEPRECIATION/.test(ie), 'income & expenditure switches to accrual wording');
  await p.click('#rep-tab-BANK_LEDGER'); await p.waitForTimeout(300);
  const led = await p.textContent('#reportContentContainer');
  check(/Accrual Ledger/.test(led) && /Depreciation — Server/.test(led) && !/Acme Ltd/.test(led), 'accrual ledger lists depreciation; unpaid invoice excluded in Actual view');
  await p.screenshot({ path: S + '/view-accrual-ledger.png' });

  // Custom statuses
  await p.click('[data-view-filter="reports"] [data-view-reports="CUSTOM"]'); await p.waitForTimeout(300);
  check(await p.locator('[data-view-filter="reports"] input[data-view-status]').count() === 6, 'custom view shows six status checkboxes');
  await p.uncheck('[data-view-filter="reports"] input[data-view-status="APPROVED"]'); await p.waitForTimeout(300);
  ui = await p.evaluate(() => appSettings.view);
  check(ui.mode === 'CUSTOM' && !ui.statuses.includes('APPROVED') && ui.statuses.includes('FORECAST'), 'unticking a status updates the custom view');

  // CSV carries the view
  await p.click('#rep-tab-CASH_BANK'); await p.waitForTimeout(200);
  const [dl] = await Promise.all([p.waitForEvent('download'), p.evaluate(() => exportActiveReportCSV())]);
  const csv = require('fs').readFileSync(await dl.path(), 'utf8');
  check(/^View,"Custom: .*Accrual basis"/.test(csv), 'report CSV states the view');

  // Saved across reload
  await p.reload(); await p.waitForTimeout(1800);
  ui = await p.evaluate(() => ({ v: appSettings.view, pressed: document.querySelector('[data-view-dashboard="CUSTOM"]').getAttribute('aria-pressed'), acc: document.querySelector('[data-view-dashboard="ACCRUAL"]').getAttribute('aria-pressed') }));
  check(ui.v.mode === 'CUSTOM' && ui.v.basis === 'ACCRUAL' && ui.pressed === 'true' && ui.acc === 'true', 'view survives a reload');

  // Back to planning view
  await p.click('[data-nav="dashboard"]'); await p.waitForTimeout(300);
  await p.click('[data-view-filter="dashboard"] >> text=Back to the planning view'); await p.waitForTimeout(400);
  ui = await p.evaluate(() => ({ v: appSettings.view, ro: document.querySelector('#gridTableBody input[onchange^="handleCellCommit"]')?.readOnly, k: document.getElementById('kpiTotalIn').textContent }));
  check(ui.v.mode === 'ALL' && ui.v.basis === 'CASH' && ui.ro === false && ui.k === '$2,300.00', 'back to planning view: editable and full totals');

  // Invoice date on debtors
  await p.click('[data-nav="arap"]'); await p.waitForTimeout(300);
  check(await p.inputValue('#arapInvoiceDate') !== '', 'debtor form has an invoice date, pre-filled');
  await p.evaluate(() => editARAPItem('arap_test1')); await p.waitForTimeout(200);
  check(await p.inputValue('#arapInvoiceDate') === '2026-01-20', 'editing shows the saved invoice date');
  check(/Invoiced 2026-01-20/.test(await p.textContent('#arapModal')), 'list shows the invoice date');

  console.log(errs.length ? errs.join('\n') : 'NO PAGE ERRORS');
  await b.close();
})();
