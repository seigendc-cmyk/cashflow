// Profit & Loss account, Balance Sheet and Trial Balance from the derived
// double-entry ledger, checked against a scenario worked out by hand.
const { chromium } = require('playwright');
const { APP, OUT: S } = require('./paths.cjs');

(async () => {
  const b = await chromium.launch();
  const ctx = await b.newContext({ viewport: { width: 1500, height: 1000 }, acceptDownloads: true });
  const p = await ctx.newPage();
  const errs = [];
  const check = (cond, msg) => console.log((cond ? 'PASS ' : 'FAIL ') + msg);
  p.on('pageerror', e => errs.push('PAGEERROR: ' + e.message));
  p.on('console', m => { if (m.type() === 'error') errs.push('console: ' + m.text()); });
  await p.goto('file://' + APP); await p.waitForTimeout(1800);

  // Scenario, year 2025 (all in the past), opening bank 10,000 on 1 Jan 2025:
  //  Sales 5,000 (paid)               Cost of sales 2,000 (1,500 paid)
  //  Rent 1,000 (due, unpaid)         Salary 800 in Dec 2024 (prior period)
  //  Debtor invoice 2,500 (1,000 in)  Creditor bill 600 (open)
  //  IT hardware 12,000 cash, 12-month life      -> 1,000 a month
  //  Van 6,000 on HP, 24-month life              -> 250 a month
  //    deposit 600, 18 × 300 capital from Mar 2025, 50 interest a month
  //  Printer 3,000 cash, 10-month life, sold 20 May 2025 for 2,000
  const ids = await p.evaluate(async () => {
    const pid = state.activeProjectId;
    const acc = code => state.accounts.find(a => a.code === code).id;
    const fin = state.accounts.find(a => a.type === 'OUT' && a.level === 2 && /financ|interest/i.test(a.name)).id;
    state.initialOpeningBalance = 10000;
    state.anchorDate = '2025-01-01';
    state.entries = [];
    state.arapItems = [];
    state.fixedAssets = [];
    const tx = (id, code, date, amount, status, extra = {}) => state.entries.push(normalizeEntry({
      id, projectId: pid, accountId: typeof code === 'string' && code.length === 4 ? acc(code) : code, periodIndex: 0, periodKey: date, date, amount, note: id, rating: 3, isRecurring: 0, status,
      settledAmount: status === 'SETTLED' ? amount : 0, actualDate: status === 'SETTLED' ? date : '', ...extra }));
    tx('t_sales', '4010', '2025-02-10', 5000, 'SETTLED', { actualDate: '2025-02-15' });
    tx('t_cos', '5010', '2025-03-01', 2000, 'PARTIALLY_SETTLED', { settledAmount: 1500, actualDate: '2025-03-05' });
    tx('t_rent', '6020', '2025-04-01', 1000, 'DUE');
    tx('t_salary', '6010', '2024-12-15', 800, 'SETTLED');
    tx('t_draft', '6020', '2025-04-02', 999, 'DRAFT');
    tx('t_cancel', '6020', '2025-04-03', 777, 'CANCELLED');
    state.arapItems.push({ id: 'ar_1', projectId: pid, kind: 'DEBTOR', partyName: 'Acme', reference: 'INV1', accountId: acc('4020'), totalAmount: 2500, settledAmount: 1000, dueDate: '2025-04-10', expectedDate: '2025-04-10', invoiceDate: '2025-03-10', autoProject: false, notes: '', createdAt: '2025-03-10T00:00:00Z' });
    tx('tx_arap_1', '4020', '2025-03-20', 1000, 'SETTLED', { arapId: 'ar_1' });
    state.arapItems.push({ id: 'ap_1', projectId: pid, kind: 'CREDITOR', partyName: 'Ads Co', reference: 'B7', accountId: acc('6030'), totalAmount: 600, settledAmount: 0, dueDate: '2025-05-05', expectedDate: '2025-05-05', invoiceDate: '2025-04-05', autoProject: false, notes: '', createdAt: '2025-04-05T00:00:00Z' });

    const asset = (id, code, name, date, cost, life, extra = {}) => state.fixedAssets.push({ id, projectId: pid, name, assetTag: id.toUpperCase(), accountId: acc(code), purchaseDate: date, cost, residualValue: 0, usefulLifeMonths: life, notes: '', serialNumber: '', allocatedTo: '', allocationHistory: [], status: 'ACTIVE', disposalDate: '', disposalProceeds: 0, buyerName: '', disposalArapId: '', linkedTxId: '', disposalTxId: '', createdAt: date, ...extra });
    tx('t_it', '1510', '2025-01-15', 12000, 'SETTLED');
    asset('fa_it', '1510', 'Servers', '2025-01-15', 12000, 12, { linkedTxId: 't_it' });
    tx('t_pr', '1510', '2025-01-01', 3000, 'SETTLED');
    tx('t_pr_sale', '4510', '2025-05-20', 2000, 'SETTLED');
    asset('fa_pr', '1510', 'Printer', '2025-01-01', 3000, 10, { linkedTxId: 't_pr', status: 'DISPOSED', disposalDate: '2025-05-20', disposalProceeds: 2000, buyerName: 'Bob', disposalTxId: 't_pr_sale' });
    const capexTxIds = ['hp_dep'];
    const costTxIds = [];
    tx('hp_dep', '1520', '2025-02-01', 600, 'SETTLED');
    for (let i = 0; i < 18; i++) {
      const d = new Date(2025, 2 + i, 1);
      const ds = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-01`;
      const paid = ds <= '2025-06-01';
      tx('hp_c' + i, '1520', ds, 300, paid ? 'SETTLED' : 'APPROVED');
      tx('hp_i' + i, fin, ds, 50, paid ? 'SETTLED' : 'APPROVED');
      capexTxIds.push('hp_c' + i); costTxIds.push('hp_i' + i);
    }
    asset('fa_van', '1520', 'Van', '2025-02-01', 6000, 24, { financing: { type: 'HP', startDate: '2025-02-01', price: 6000, deposit: 600, months: 18, ratePct: 10, rateType: 'FLAT', balloon: 0, fees: 0, instalment: 350, totalInterest: 900, totalCost: 6900, lastDate: '2026-08-01', financeAccountId: fin, capexTxIds, costTxIds } });
    // Far-future items to check the scope setting
    tx('t_fut_app', '4010', '2099-03-01', 1000, 'APPROVED');
    tx('t_fut_fc', '4010', '2099-04-01', 500, 'FORECAST');
    await saveState(); renderApp();
    return { pid };
  });

  const H = await p.evaluate(() => {
    const ds = loadProjectDataset(state.activeProjectId);
    const r = computeStatements(ds, { from: '2025-01-01', to: '2025-06-30', scope: 'ACTUAL' });
    const j = buildJournal(ds, 'ALL', '2099-12-31').lines;
    const dr = j.reduce((s, l) => s + l.dr, 0), cr = j.reduce((s, l) => s + l.cr, 0);
    const scope = s => computeStatements(ds, { from: '2099-01-01', to: '2099-12-31', scope: s }).pl.totals.revenue;
    const find = (rows, name) => (rows.find(x => x.name === name) || {}).amount;
    return {
      t: r.pl.totals, pl: r.pl, bs: r.bs, tb: r.tb, jBalanced: Math.abs(dr - cr) < 0.01,
      dep: find(r.pl.opex, 'Depreciation'), gain: find(r.pl.opex, 'Loss / (gain) on disposal of fixed assets'),
      overdraft: find(r.bs.currentLiabilities, 'Bank overdraft'), ar: find(r.bs.currentAssets, 'Trade debtors'),
      ap: find(r.bs.currentLiabilities, 'Trade creditors'), accr: find(r.bs.currentLiabilities, 'Accruals'),
      hpCur: find(r.bs.currentLiabilities, 'Hire purchase (due within 12 months)'), hpLong: find(r.bs.longTermLiabilities, 'Hire purchase (due after 12 months)'),
      eq: r.bs.equity.map(e => e.amount), sA: scope('ACTUAL'), sC: scope('COMMITTED'), sF: scope('ALL')
    };
  });
  check(H.jBalanced, 'every journal posts equal debits and credits');
  check(H.t.revenue === 7500, `revenue = sales 5,000 + invoiced 2,500 (${H.t.revenue})`);
  check(H.t.costOfSales === 2000 && H.t.grossProfit === 5500, `cost of sales 2,000 in full though only 1,500 paid; gross profit 5,500 (${H.t.grossProfit})`);
  check(H.dep === 8750, `depreciation 6,000 + 1,250 + 1,500 to disposal (${H.dep})`);
  check(H.gain === -500, `gain on disposal: 2,000 proceeds less 1,500 book value (${H.gain})`);
  check(H.t.opex === 9850, `operating expenses: rent 1,000 + bill 600 + depreciation less gain; drafts and cancelled left out (${H.t.opex})`);
  check(H.t.finance === 200, `finance costs: 4 months of HP interest (${H.t.finance})`);
  check(H.t.netProfit === -4550, `net loss 4,550 (${H.t.netProfit})`);
  check(H.bs.fixedCost === 18000 && H.bs.accDep === 7250 && H.bs.nbv === 10750, `fixed assets 18,000 less 7,250 = 10,750; the sold printer is gone (${H.bs.fixedCost}, ${H.bs.accDep})`);
  check(H.overdraft === 1300, `bank is overdrawn by 1,300 and shown as a liability (${H.overdraft})`);
  check(H.ar === 1500 && H.ap === 600 && H.accr === 1500, `debtors 1,500, creditors 600, accruals 1,500 (${H.ar}, ${H.ap}, ${H.accr})`);
  check(H.hpCur === 3600 && H.hpLong === 600, `HP 4,200 split: 3,600 due within a year, 600 after (${H.hpCur}, ${H.hpLong})`);
  check(H.eq.join('|') === '10000|-800|-4550', `capital 10,000, retained −800 from Dec 2024, loss for the period (${H.eq.join('|')})`);
  check(H.bs.netAssets === 4650 && H.bs.balanced, `balance sheet balances at 4,650 (${H.bs.netAssets} vs ${H.bs.totalEquity})`);
  check(H.tb.balanced && H.tb.totalDebit > 0, `trial balance: debits ${H.tb.totalDebit} = credits ${H.tb.totalCredit}`);
  check(H.sA === 0 && H.sC === 1000 && H.sF === 1500, `scope: actual ${H.sA}, + committed ${H.sC}, + forecast ${H.sF}`);

  // ---- UI ----
  await p.evaluate(() => { store.statementFilter = { from: '2025-01-01', to: '2025-06-30', projectId: state.activeProjectId, scope: 'ACTUAL' }; openReportsModal('PNL'); });
  await p.waitForTimeout(300);
  check(await p.isVisible('#statementFilterBar') && await p.isHidden('[data-view-filter="reports"]'), 'statement tabs show their own filters, not the cash view filter');
  let txt = await p.textContent('#reportContentContainer');
  check(/Profit & Loss Account/.test(txt) && /Gross profit/.test(txt) && /\([^)]*4,550\.00\)/.test(txt), 'P&L tab shows gross profit and the net loss in brackets');
  await p.screenshot({ path: S + '/statement-pnl.png', fullPage: true });

  await p.click('#rep-tab-BALANCE_SHEET'); await p.waitForTimeout(200);
  txt = await p.textContent('#reportContentContainer');
  check(/Balance Sheet as at/.test(txt) && await p.locator('[data-statement="BALANCE_SHEET"] ~ [data-balanced="true"]').count() === 1, 'balance sheet tab shows it balances');
  check(/Hire purchase \(due after 12 months\)/.test(txt) && /Bank overdraft/.test(txt), 'balance sheet lists long-term HP and the overdraft');
  await p.screenshot({ path: S + '/statement-bs.png', fullPage: true });

  await p.click('#rep-tab-TRIAL_BALANCE'); await p.waitForTimeout(200);
  check(await p.textContent('#tbTotalDebit') === await p.textContent('#tbTotalCredit'), 'trial balance tab totals agree');

  // Date filter: moving the period start pushes earlier profit into retained earnings
  await p.fill('#stmtFrom', '2025-04-01'); await p.dispatchEvent('#stmtFrom', 'change'); await p.waitForTimeout(200);
  const moved = await p.evaluate(() => store.statementFilter.from);
  await p.click('#rep-tab-BALANCE_SHEET'); await p.waitForTimeout(200);
  check(moved === '2025-04-01' && await p.locator('[data-balanced="true"]').count() === 1, 'changing the period start keeps the balance sheet balanced');

  // CSV export
  await p.click('#rep-tab-TRIAL_BALANCE'); await p.waitForTimeout(150);
  const [dl] = await Promise.all([p.waitForEvent('download'), p.evaluate(() => exportActiveReportCSV())]);
  const csv = require('fs').readFileSync(await dl.path(), 'utf8');
  check(/trial_balance_2025-04-01_2025-06-30\.csv$/.test(dl.suggestedFilename()) && /Totals/.test(csv) && /Debit,Credit/.test(csv), `trial balance CSV downloads (${dl.suggestedFilename()})`);

  // Back to the cash view: the shared filter returns
  await p.click('#rep-tab-CASH_BANK'); await p.waitForTimeout(200);
  check(await p.isHidden('#statementFilterBar') && await p.isVisible('[data-view-filter="reports"]'), 'cash reports bring back the shared view filter');

  // ---- All projects, grouped by currency ----
  await p.evaluate(() => closeReportsModal());
  const multi = await p.evaluate(async () => {
    const first = state.activeProjectId;
    const n = (state.projects || []).length;
    openProjectModal && openProjectModal();
    document.getElementById('newProjectName').value = 'Second shop';
    const cur = document.getElementById('newProjectCurrency');
    const other = [...cur.options].map(o => o.value).find(v => v && v !== state.currency);
    cur.value = other;
    document.getElementById('newProjectTemplate').value = 'BLANK_COA';
    return { first, n, other };
  });
  await p.click('#projectModal form button[type="submit"]'); await p.waitForTimeout(800);
  const G = await p.evaluate(({ first }) => {
    const second = state.activeProjectId;
    const groups = statementsFor('ALL', { from: '2025-01-01', to: '2025-06-30', scope: 'ACTUAL' });
    const one = statementsFor(first, { from: '2025-01-01', to: '2025-06-30', scope: 'ACTUAL' });
    return { second, switched: second !== first, groups: groups.map(g => g.currency + ':' + g.projects.length), firstNet: one[0].result.pl.totals.netProfit, firstBal: one[0].result.bs.balanced };
  }, multi);
  check(G.switched && G.groups.length === 2, `all projects in two currencies give two statements (${G.groups.join(', ')})`);
  check(G.firstNet === -4550 && G.firstBal, 'a project that is not open still reports from the saved database');

  // Same currency: combined
  const C = await p.evaluate(async ({ first }) => {
    state.currency = (state.projects.find(x => x.id === first) || {}).currency;
    const pr = state.projects.find(x => x.id === state.activeProjectId);
    if (pr) pr.currency = state.currency;
    const inAcc = state.accounts.find(a => a.type === 'IN' && a.level === 2).id;
    state.initialOpeningBalance = 500; state.anchorDate = '2025-01-01';
    state.entries = [normalizeEntry({ id: 's2_sale', projectId: state.activeProjectId, accountId: inAcc, periodIndex: 0, periodKey: '2025-02-01', date: '2025-02-01', amount: 1000, note: '', rating: 3, isRecurring: 0, status: 'SETTLED', settledAmount: 1000, actualDate: '2025-02-01' })];
    await saveState();
    const g = statementsFor('ALL', { from: '2025-01-01', to: '2025-06-30', scope: 'ACTUAL' });
    return { n: g.length, rev: g[0].result.pl.totals.revenue, bal: g[0].result.bs.balanced, tb: g[0].result.tb.balanced, cap: g[0].result.bs.equity[0].amount };
  }, multi);
  check(C.n === 1 && C.rev === 8500 && C.bal && C.tb && C.cap === 10500, `same currency combines: revenue 7,500 + 1,000, capital 10,500, balanced (${C.rev}, ${C.cap})`);

  await p.evaluate(() => { openReportsModal('PNL'); store.statementFilter.projectId = 'ALL'; renderFinancialReport(); });
  await p.waitForTimeout(200);
  check(/All projects \(combined by currency\)/.test(await p.textContent('#stmtProject')) && await p.inputValue('#stmtProject') === 'ALL', 'the project filter offers All projects');

  check(errs.length === 0, 'no page errors' + (errs.length ? ': ' + errs.slice(0, 3).join(' | ') : ''));
  await b.close();
})();
