// Finance Costs (7000) group and Interest & Finance Charges (7010) account:
// in the default chart, added once to older projects, used by the planner.
const { chromium } = require('playwright');
const { APP } = require('./paths.cjs');

(async () => {
  const b = await chromium.launch();
  const p = await (await b.newContext()).newPage();
  const errs = [];
  const check = (cond, msg) => console.log((cond ? 'PASS ' : 'FAIL ') + msg);
  p.on('pageerror', e => errs.push('PAGEERROR: ' + e.message));
  p.on('console', m => { if (m.type() === 'error') errs.push('console: ' + m.text()); });
  await p.goto('file://' + APP); await p.waitForTimeout(1800);

  const fin = () => p.evaluate(() => {
    const g = state.accounts.find(a => a.name === 'Finance Costs' && a.level === 1);
    const a = state.accounts.find(x => x.name === 'Interest & Finance Charges');
    return { g: g && `${g.code}/${g.type}`, a: a && `${a.code}/${a.type}/${a.level}`, parentOk: !!(a && g && a.parentId === g.id) };
  });

  // 1. Fresh database
  let r = await fin();
  check(r.g === '7000/OUT' && r.a === '7010/OUT/2' && r.parentOk, `default chart has 7000 Finance Costs › 7010 Interest & Finance Charges (${r.g}, ${r.a})`);
  r = await p.evaluate(() => buildStandardTwoLevelCOA('proj_x').filter(a => /^70[01]0$/.test(a.code)).length);
  check(r === 2, 'new projects get the finance accounts too');

  // 2. An older database without them gets them once, on open
  const legacy = async (extraSQL = '') => p.evaluate(async (sql) => {
    db.run("DELETE FROM coa WHERE name IN ('Finance Costs', 'Interest & Finance Charges');");
    db.run("DELETE FROM settings WHERE key = 'coa_finance_costs_added';");
    if (sql) db.run(sql);
    await loadDatabaseFromBytes(db.export());
  }, extraSQL);
  await legacy(); await p.waitForTimeout(400);
  r = await fin();
  check(r.g === '7000/OUT' && r.a === '7010/OUT/2' && r.parentOk, 'older project gains the finance accounts when opened');

  // 3. Code 7000 already in use: the next free block is used
  await legacy("INSERT INTO coa (id, project_id, parent_id, level, code, name, type, category, created_at) VALUES ('mine_7000', 'proj_default', NULL, 1, '7000', 'Other Income', 'IN', 'Level 1 Group', '2025-01-01');");
  await p.waitForTimeout(400);
  r = await fin();
  check(r.g === '7100/OUT' && r.a === '7110/OUT/2', `existing code 7000 is respected; finance accounts use 7100/7110 (${r.g}, ${r.a})`);

  // 4. A project that already has an interest account is left alone
  await legacy("INSERT INTO coa (id, project_id, parent_id, level, code, name, type, category, created_at) VALUES ('mine_int', 'proj_default', 'proj_default_grp_out_2', 2, '6090', 'Bank Interest', 'OUT', 'Payroll & Operating Overhead', '2025-01-01');");
  await p.waitForTimeout(400);
  r = await fin();
  check(!r.g && !r.a, 'projects with their own interest account are not changed');

  // 5. Deleting the account is respected after a reload
  await legacy("DELETE FROM coa WHERE id IN ('mine_int', 'mine_7000');"); await p.waitForTimeout(400);
  check((await fin()).a, 'account present before deletion');
  await p.evaluate(async () => {
    state.accounts = state.accounts.filter(a => !['Finance Costs', 'Interest & Finance Charges'].includes(a.name));
    await saveState();
  });
  await p.reload(); await p.waitForTimeout(1800);
  r = await fin();
  check(!r.g && !r.a, 'a deleted finance account is not added back on the next open');

  // 6. Planner picks it as the default interest account
  await legacy(); await p.waitForTimeout(400);
  await p.evaluate(async () => { await saveState(); });
  await p.evaluate(() => openCapexPlanner()); await p.waitForTimeout(400);
  const sel = await p.$eval('#cpFinanceAccount', s => s.options[s.selectedIndex].text);
  check(/7010/.test(sel) && /Interest & Finance Charges/.test(sel), `CAPEX planner defaults to it for HP interest (${sel})`);
  check(!/Tip: add a/.test(await p.textContent('#capexPlannerPanel')), 'planner no longer shows the "add a Finance costs account" tip');

  console.log(errs.length ? errs.join('\n') : 'NO PAGE ERRORS');
  await b.close();
})();
