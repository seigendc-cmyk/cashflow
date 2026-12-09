// CAPEX planner: when is it safe to buy, cash versus hire purchase, and
// recording the asset with its payments.
const { chromium } = require('playwright');
const { APP, OUT: S } = require('./paths.cjs');

(async () => {
  const b = await chromium.launch();
  const ctx = await b.newContext({ viewport: { width: 1500, height: 1000 } });
  const p = await ctx.newPage();
  const errs = [];
  const check = (cond, msg) => console.log((cond ? 'PASS ' : 'FAIL ') + msg);
  p.on('pageerror', e => errs.push('PAGEERROR: ' + e.message));
  p.on('console', m => { if (m.type() === 'error') errs.push('console: ' + m.text()); });
  await p.goto('file://' + APP); await p.waitForTimeout(1800);

  // 1. Pure schedule maths
  let r = await p.evaluate(() => {
    const flat = hpSchedule({ price: 15000, deposit: 1500, months: 24, ratePct: 15, rateType: 'FLAT', balloon: 0, fees: 0, startDate: '2027-01-31' });
    const red = hpSchedule({ price: 15000, deposit: 1500, months: 24, ratePct: 12, rateType: 'REDUCING', balloon: 0, fees: 0, startDate: '2027-01-15' });
    const bal = hpSchedule({ price: 15000, deposit: 1500, months: 12, ratePct: 10, rateType: 'REDUCING', balloon: 4000, fees: 250, startDate: '2027-01-15' });
    const bad = hpSchedule({ price: 15000, deposit: 1500, months: 12, ratePct: 10, rateType: 'FLAT', balloon: 20000, fees: 0, startDate: '2027-01-15' });
    const sum = (s, k) => Math.round(s.rows.reduce((t, x) => t + x[k], 0) * 100) / 100;
    return {
      flatInst: flat.rows[1].total, flatInterest: flat.totals.interest, flatCap: sum(flat, 'capital'), flatDates: flat.rows[1].date + '|' + flat.rows[2].date,
      redInst: red.rows[1].total, redCap: sum(red, 'capital'), redFirstInt: red.rows[1].interest, redLastInt: red.rows[24].interest,
      balLast: bal.rows[bal.rows.length - 1], balDep: bal.rows[0], balCap: sum(bal, 'capital'),
      bad: bad.error || '', feb: addMonthsISO('2027-01-31', 1)
    };
  });
  check(r.flatInst === 731.25 && r.flatInterest === 4050 && r.flatCap === 15000, `flat rate: 13,500 at 15% over 24 months is 24 × 731.25 with 4,050 interest (${r.flatInst}, ${r.flatInterest})`);
  check(r.flatDates === '2027-02-28|2027-03-31', `instalments fall monthly, month-end safe (${r.flatDates})`);
  check(Math.abs(r.redInst - 635.49) < 0.02 && r.redCap === 15000 && r.redFirstInt === 135 && r.redLastInt < 10, `reducing balance: level instalment ≈ 635.49, interest falls each month (${r.redInst})`);
  check(r.balLast.capital > 4000 && /balloon/.test(r.balLast.label) && r.balCap === 15000, 'balloon is paid with the last instalment and capital adds up to the price');
  check(r.balDep.capital === 1500 && r.balDep.fees === 250 && r.balDep.total === 1750, 'fees are paid with the deposit');
  check(/balloon payment cannot be more/i.test(r.bad), 'a balloon larger than the amount financed is refused');
  check(r.feb === '2027-02-28', '31 Jan plus one month is 28 Feb');

  // 2. Scenario: 10,000 cash, low-cash level 2,000, an approved receipt of
  //    12,000 in period 4 and a forecast of 50,000 that must not be relied on.
  const setup = await p.evaluate(async () => {
    const pers = generatePeriods();
    const inAcc = state.accounts.find(a => a.type === 'IN' && a.level === 2).id;
    state.entries = [];
    state.fixedAssets = [];
    state.initialOpeningBalance = 10000;
    state.liquidityMode = 'OPEN_PLUS_REALISED';
    appSettings.lowCash = { ...(appSettings.lowCash || {}), [state.activeProjectId]: 2000 };
    state.entries.push(normalizeEntry({ id: 'tx_t_in', projectId: state.activeProjectId, accountId: inAcc, periodIndex: 3, periodKey: pers[3].startStr, date: pers[3].startStr, amount: 12000, note: 'Contract payment', rating: 3, isRecurring: 0, status: 'APPROVED' }));
    state.entries.push(normalizeEntry({ id: 'tx_t_fc', projectId: state.activeProjectId, accountId: inAcc, periodIndex: 0, periodKey: pers[0].startStr, date: pers[0].startStr, amount: 50000, note: 'Hoped-for sale', rating: 2, isRecurring: 0, status: 'FORECAST' }));
    await saveState(); renderApp();
    return { start: pers[0].startStr, p3: pers[3].startStr, today: todayISO() };
  });

  // Open from the New entry menu
  await p.click('#newEntryBtn'); await p.waitForTimeout(150);
  await p.click('#newEntryMenu >> text=Plan a purchase'); await p.waitForTimeout(400);
  check(await p.isVisible('#capexPlannerPanel') && await p.isVisible('#assetModal'), 'New entry › Plan a purchase opens the planner on the Fixed assets page');
  check(await p.inputValue('#cpDate') === setup.today, 'buy date defaults to today');
  await p.fill('#cpName', 'Delivery van');
  await p.fill('#cpPrice', '15000');
  await p.evaluate(() => updateCapexPlan());
  const cashTxt = await p.textContent('#capexCashOption');
  check(/Not safe on/.test(cashTxt), 'paying cash now is not safe (forecast receipt is ignored)');
  const expected = await p.evaluate(d => { const x = new Date(d + 'T00:00:00'); return `${x.getDate()} ${['Jan','Feb','Mar','Apr','May','Jun','Jul','Aug','Sep','Oct','Nov','Dec'][x.getMonth()]} ${x.getFullYear()}`; }, setup.p3);
  check(cashTxt.includes('Earliest safe date: ' + expected), `earliest safe cash date is when the approved receipt lands (${expected})`);
  const hpTxt = await p.textContent('#capexHpOption');
  check(/Safe on/.test(hpTxt), 'hire purchase (10% deposit) is safe now');
  check((await p.textContent('#capexHpTotal')).replace(/[^\d.]/g, '') === '19050.00', 'hire purchase total cost = price + 4,050 interest');
  const rec = await p.textContent('#capexRecommendation');
  check(/Hire purchase lets you buy now/.test(rec) && /4,050\.00 more/.test(rec), `recommendation compares the options (${rec.trim()})`);
  await p.click('#capexPlanResult summary'); await p.waitForTimeout(100);
  check(await p.locator('#capexPlanSchedule tbody tr').count() === 25, 'schedule lists the deposit and 24 instalments');
  await p.screenshot({ path: S + '/capex-planner.png', fullPage: true });

  // Low-cash level matters: raise it so even hire purchase is not safe now
  await p.evaluate(() => { appSettings.lowCash[state.activeProjectId] = 9000; updateCapexPlan(); });
  check(/Not safe on/.test(await p.textContent('#capexHpOption')), 'a higher low-cash level makes hire purchase unsafe too');
  await p.evaluate(() => { appSettings.lowCash[state.activeProjectId] = 2000; updateCapexPlan(); });

  // Reducing-rate option and fees reach the finance account
  await p.selectOption('#cpRateType', 'REDUCING');
  await p.fill('#cpFees', '200');
  await p.evaluate(() => updateCapexPlan());
  check(/Deposit \+ fees/.test(await p.textContent('#capexHpOption')), 'fees shown with the deposit');

  // 3. Record the hire purchase
  await p.click('#capexAcceptHP'); await p.waitForTimeout(500);
  r = await p.evaluate(() => {
    const a = state.fixedAssets.find(x => x.name === 'Delivery van');
    const f = a && a.financing;
    const cap = state.entries.filter(e => f.capexTxIds.includes(e.id));
    const cost = state.entries.filter(e => f.costTxIds.includes(e.id));
    const capAcc = new Set(cap.map(e => e.accountId)), costAcc = new Set(cost.map(e => e.accountId));
    const acct = id => state.accounts.find(x => x.id === id);
    return {
      cost: a.cost, status: a.status, linked: a.linkedTxId, type: f.type, rateType: f.rateType,
      capN: cap.length, costN: cost.length, capSum: Math.round(cap.reduce((s, e) => s + e.amount, 0) * 100) / 100,
      capAccType: [...capAcc].map(id => acct(id).type).join(), costAccType: [...costAcc].map(id => acct(id).type).join(),
      allApproved: [...cap, ...cost].every(e => e.status === 'APPROVED' || (e.status === 'DUE' && e.date <= todayISO())),
      feeOnStart: cost.some(e => e.date === a.purchaseDate && e.amount === 200),
      audit: getAuditLog().some(l => l.action === 'ASSET_PLAN')
    };
  });
  check(r.cost === 15000 && r.status === 'ACTIVE' && r.type === 'HP' && r.rateType === 'REDUCING', 'asset added at its cash price with the HP plan stored');
  check(r.capN === 25 && r.capSum === 15000 && r.capAccType === 'CAPEX', 'deposit and capital instalments recorded on the CAPEX account');
  check(r.costN === 25 && r.costAccType === 'OUT' && r.feeOnStart, 'interest and fees recorded on the OpEx finance account');
  check(r.allApproved && r.audit, 'payments are Approved (Due once their date arrives) and the plan is in the audit log');
  check(!(await p.isVisible('#capexPlannerPanel')), 'planner closes after recording');
  const reg = await p.textContent('#assetListContainer');
  check(/Hire purchase/.test(reg) && /24 ×/.test(reg), 'register shows the hire purchase plan');

  // Accrual basis: capital payments become depreciation; interest stays a cost
  r = await p.evaluate(() => {
    const f = state.fixedAssets[0].financing;
    const lines = viewLines(state.entries, normalizeView({ mode: 'COMMITTED', basis: 'ACCRUAL' }));
    return {
      cap: lines.filter(l => l.entry && f.capexTxIds.includes(l.entry.id)).length,
      cost: lines.filter(l => l.entry && f.costTxIds.includes(l.entry.id)).length,
      dep: lines.some(l => l.kind === 'depreciation')
    };
  });
  check(r.cap === 0 && r.cost > 0 && r.dep, 'accrual basis: HP capital excluded, interest included, depreciation charged');

  // 4. Cash purchase at the earliest safe date via "Use this date"
  await p.keyboard.press('p'); await p.waitForTimeout(400);
  check(await p.isVisible('#capexPlannerPanel'), 'P shortcut opens the planner');
  await p.fill('#cpName', 'Forklift');
  await p.fill('#cpPrice', '3000');
  await p.evaluate(() => updateCapexPlan());
  const cashNow = await p.textContent('#capexCashOption');
  // After the van's deposit and instalments, 3,000 cash now may or may not
  // be safe; either way the button must record on the date shown.
  if (/Use this date/.test(cashNow)) { await p.click('#capexCashOption >> text=Use this date'); await p.waitForTimeout(200); }
  const useDate = await p.inputValue('#cpDate');
  check(/Safe on/.test(await p.textContent('#capexCashOption')), `cash purchase is safe on ${useDate}`);
  await p.click('#capexAcceptCash'); await p.waitForTimeout(500);
  r = await p.evaluate(() => {
    const a = state.fixedAssets.find(x => x.name === 'Forklift');
    const e = state.entries.find(x => x.id === a.linkedTxId);
    return { date: a.purchaseDate, eDate: e && e.date, amt: e && e.amount, st: e && e.status, fin: a.financing };
  });
  check(r.date === useDate && r.eDate === useDate && r.amt === 3000 && ['APPROVED', 'DUE'].includes(r.st) && !r.fin, `cash purchase records one committed payment (${r.st}) linked to the asset`);

  // 5. Unsafe purchase asks for confirmation; cancelling records nothing
  await p.evaluate(() => openCapexPlanner()); await p.waitForTimeout(300);
  await p.fill('#cpName', 'Crane');
  await p.fill('#cpPrice', '90000');
  await p.evaluate(() => updateCapexPlan());
  check(/No safe date in the projection/.test(await p.textContent('#capexCashOption')), 'an unaffordable purchase has no safe date');
  await p.click('#capexAcceptCash'); await p.waitForTimeout(300);
  check(await p.isVisible('#confirmDialog') && /Not safe on this date/.test(await p.textContent('#confirmDialog')), 'recording an unsafe purchase asks for confirmation');
  await p.click('#confirmCancelBtn'); await p.waitForTimeout(200);
  check(!(await p.evaluate(() => state.fixedAssets.some(a => a.name === 'Crane'))), 'cancelling records nothing');
  await p.click('#capexPlannerPanel >> text=Close');

  // 6. Persists after reload
  await p.reload(); await p.waitForTimeout(1800);
  r = await p.evaluate(() => {
    const a = state.fixedAssets.find(x => x.name === 'Delivery van');
    return a && a.financing && a.financing.capexTxIds.length === 25 && a.financing.costTxIds.length === 25 && a.financing.totalCost > 15000;
  });
  check(r, 'hire purchase plan persists after reload');

  // 7. Permissions
  r = await p.evaluate(() => {
    const viewer = (staffRoles || []).find(x => x.id === 'role_viewer');
    return viewer && !viewer.permissions.includes('menu.assets');
  });
  check(r, 'roles without Fixed Assets access cannot open the planner (guarded by menu.assets)');

  console.log(errs.length ? errs.join('\n') : 'NO PAGE ERRORS');
  await b.close();
})();
