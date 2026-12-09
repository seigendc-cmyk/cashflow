// CAPEX plans report: saved plans (checked against today's projection) and
// purchases recorded from the planner.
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

  await p.evaluate(async () => {
    state.entries = []; state.fixedAssets = []; state.initialOpeningBalance = 20000;
    appSettings.lowCash = { ...(appSettings.lowCash || {}), [state.activeProjectId]: 2000 };
    await saveState(); renderApp();
  });

  // Save two plans
  await p.evaluate(() => openCapexPlanner()); await p.waitForTimeout(300);
  await p.fill('#cpName', 'Generator'); await p.fill('#cpPrice', '8000');
  await p.evaluate(() => updateCapexPlan());
  check(await p.textContent('#capexSavePlan') === 'Save plan', 'planner offers Save plan');
  await p.click('#capexSavePlan'); await p.waitForTimeout(400);
  check(await p.textContent('#capexSavePlan') === 'Update saved plan', 'after saving, the button updates the same plan');
  await p.fill('#cpPrice', '9000'); await p.evaluate(() => updateCapexPlan());
  await p.click('#capexSavePlan'); await p.waitForTimeout(400);
  await p.fill('#cpName', 'Tractor'); await p.fill('#cpPrice', '60000'); await p.evaluate(() => updateCapexPlan());
  await p.click('#capexSavePlan'); await p.waitForTimeout(400);
  let r = await p.evaluate(() => savedCapexPlans().map(x => `${x.name}:${x.plan.price}`).join('|'));
  check(r === 'Generator:9000|Tractor:60000' || r === 'Tractor:60000|Generator:9000', `saving under the same name updates it (${r})`);

  // Record the generator on hire purchase
  await p.fill('#cpName', 'Generator'); await p.fill('#cpPrice', '9000'); await p.evaluate(() => updateCapexPlan());
  await p.click('#capexAcceptHP'); await p.waitForTimeout(500);

  // Report
  await p.evaluate(() => openReportsModal('CAPEX_PLANS')); await p.waitForTimeout(300);
  check(await p.isHidden('[data-view-filter="reports"]') && await p.isHidden('#statementFilterBar'), 'CAPEX report hides the cash view filter');
  const saved = await p.textContent('#capexSavedPlansTable');
  check(/Generator/.test(saved) && /Tractor/.test(saved), 'saved plans are listed');
  check(/Safe on plan date/.test(saved), 'an affordable plan shows as safe on its date');
  check(/No safe date|Safe from/.test(saved), 'an unaffordable plan shows when (or that it is not) safe');
  const rec = await p.textContent('#capexRecordedTable');
  r = await p.evaluate(() => recordedCapexPurchases()[0]);
  check(/Generator/.test(rec) && /Hire purchase/.test(rec), 'the recorded HP purchase is listed');
  check(/Recorded/.test(await p.textContent('#capexSavedPlansTable tr:has-text("Generator")')), 'a saved plan that was recorded is marked Recorded');
  check(r.capitalDue + r.capitalPaid === 9000 && r.interestDue > 0 && r.nextDate && r.paymentsLeft >= 24, `HP figures: capital owed ${r.capitalDue}, interest to come ${r.interestDue}, ${r.paymentsLeft} payments left, next ${r.nextDate}`);
  await p.screenshot({ path: S + '/capex-report.png', fullPage: true });

  // CSV
  const [dl] = await Promise.all([p.waitForEvent('download'), p.evaluate(() => exportActiveReportCSV())]);
  const csv = require('fs').readFileSync(await dl.path(), 'utf8');
  check(/capex_plans\.csv$/.test(dl.suggestedFilename()) && /Saved plan,/.test(csv) && /Recorded asset,/.test(csv) && /"Tractor"/.test(csv), 'CAPEX report CSV has both sections');

  // Open a saved plan in the planner
  await p.click('[data-plan-id] >> text=Open >> nth=0'); await p.waitForTimeout(500);
  const opened = await p.inputValue('#cpName');
  check(await p.isVisible('#capexPlannerPanel') && ['Generator', 'Tractor'].includes(opened) && Number(await p.inputValue('#cpPrice')) > 0, `Open loads the plan into the planner (${opened})`);

  // Persists after reload, then delete
  await p.reload(); await p.waitForTimeout(1800);
  r = await p.evaluate(() => savedCapexPlans().length);
  check(r === 2, 'saved plans persist after reload');
  await p.evaluate(() => openReportsModal('CAPEX_PLANS')); await p.waitForTimeout(300);
  await p.click('tr:has-text("Tractor") >> text=Delete'); await p.waitForTimeout(300);
  check(await p.isVisible('#confirmDialog'), 'delete asks for confirmation');
  await p.click('#confirmOkBtn'); await p.waitForTimeout(500);
  check(!/Tractor/.test(await p.textContent('#capexSavedPlansTable')) && await p.evaluate(() => savedCapexPlans().length) === 1, 'deleted plan leaves the report');

  // Plans belong to their project
  r = await p.evaluate(() => savedCapexPlans('some_other_project').length);
  check(r === 0, 'plans are kept per project');

  check(errs.length === 0, 'no page errors' + (errs.length ? ': ' + errs.slice(0, 3).join(' | ') : ''));
  await b.close();
})();
