// Ledger cards and printed statements for customers and suppliers.
const { chromium, devices } = require('playwright');
const { APP } = require('./paths.cjs');
const { fitsScreen } = require('./helpers/fit.cjs');

// Builds the worked example from the design: invoice 1000, payment 400,
// money on account 1000 (600 used), invoice 300 (paid by credit), refund 100.
const SEED = async () => {
  const pid = state.activeProjectId;
  const inAcc = state.accounts.find(a => a.type === 'IN' && a.level === 2);
  const outAcc = state.accounts.find(a => a.type === 'OUT' && a.level === 2);
  store.appSettings.company.companyName = 'Statement Test Co';
  const cash = (eid, acc, amount, date, extra) => normalizeEntry({ id: eid, projectId: pid, accountId: acc, periodIndex: 0, periodKey: date, date, amount, note: eid, rating: 3, isRecurring: 0, status: 'SETTLED', settledAmount: amount, actualDate: date, ...extra });
  const inv = (iid, total, invoiced, due, ref, notes = '') => ({ id: iid, projectId: pid, kind: 'DEBTOR', partyId: 'pc', partyName: 'Card Customer', reference: ref, accountId: inAcc.id, totalAmount: total, settledAmount: 0, dueDate: due, expectedDate: due, invoiceDate: invoiced, autoProject: true, notes, createdAt: invoiced + 'T00:00:00Z' });
  const move = (d, cid, type, date, amount, acc) => ({ ...d,
    partyCredits: [...d.partyCredits, { id: cid, projectId: pid, partyId: 'pc', type, date, amount, arapId: '', txId: 'tx_' + cid, reference: cid.toUpperCase(), notes: '', createdAt: date + 'T00:00:00Z' }],
    entries: [...d.entries, cash('tx_' + cid, acc, amount, date, { creditId: cid })] });
  let d = { parties: [{ id: 'pc', projectId: pid, kind: 'DEBTOR', name: 'Card Customer', phone: '011 222 3333', email: 'pay@card.example', address: '5 Market Street', notes: '', createdAt: '' }], arapItems: [], partyCredits: [], entries: [] };
  d = onInvoiceSaved(d, inv('I1', 1000, '2026-01-10', '2026-02-10', 'INV-1', 'SECRET-NOTE'), null);
  d = { ...d, arapItems: d.arapItems.map(i => i.id === 'I1' ? { ...i, settledAmount: 400 } : i), entries: [...d.entries, cash('tx_arap_I1', inAcc.id, 400, '2026-02-10', { arapId: 'I1' })] };
  d = move(d, 'oa1', 'RECEIPT', '2026-03-10', 1000, inAcc.id);
  d = autoApplyCredit(d, 'pc');
  d = onInvoiceSaved(d, inv('I2', 300, '2026-04-10', '2026-05-10', 'INV-2'), null);
  d = move(d, 'rf1', 'REFUND', '2026-05-10', 100, outAcc.id);
  Object.assign(state, { parties: d.parties, arapItems: d.arapItems, partyCredits: d.partyCredits, entries: syncARAPProjectedEntries(d.entries, d.arapItems) });
  await saveState();
  return { inName: inAcc.name, problems: checkCreditIntegrity(state) };
};

(async () => {
  const b = await chromium.launch();
  const ctx = await b.newContext({ viewport: { width: 1500, height: 1000 } });
  const p = await ctx.newPage();
  const errs = [];
  const check = (cond, msg) => console.log((cond ? 'PASS ' : 'FAIL ') + msg);
  p.on('pageerror', e => errs.push('PAGEERROR: ' + e.message));
  p.on('console', m => { if (m.type() === 'error') errs.push('console: ' + m.text()); });
  await p.goto('file://' + APP); await p.waitForTimeout(1800);

  const seed = await p.evaluate(SEED);
  check(seed.problems.length === 0, 'seeded example is hand-shaked ' + JSON.stringify(seed.problems));

  const card = await p.evaluate(() => {
    const R = {};
    try {
      openLedgerCard('pc');
      const dlg = document.getElementById('ledgerCardDialog');
      R.open = !dlg.classList.contains('hidden');
      R.header = document.getElementById('lcHeader').textContent;
      const rows = [...document.querySelectorAll('#lcBody tr[data-line-type]')];
      R.types = rows.map(r => r.dataset.lineType).join(',');
      R.balances = rows.map(r => Number(r.dataset.balance));
      R.muted = rows.filter(r => r.dataset.lineType === 'APPLIED').every(r => r.classList.contains('text-zinc-400'));
      R.footer = document.getElementById('lcFooter').textContent;
      R.agedHeads = [...document.querySelectorAll('#lcFooter th[data-band]')].map(th => th.textContent.trim());
      R.bandLabels = ageBandDefs(currentAgeBands()).map(x => x.label);
      R.body = document.getElementById('lcBody').textContent;
      document.getElementById('lcFrom').value = '2026-03-01';
      renderLedgerCard();
      const first = document.querySelector('#lcBody tr');
      R.openingRow = first ? [first.dataset.lineType, Number(first.dataset.balance)] : null;
    } catch (e) { R.err = e.message + ' ' + (e.stack || '').split('\n')[1]; }
    return R;
  });
  check(!card.err, 'ledger card opens ' + (card.err || ''));
  check(card.open, 'the ledger card dialog is shown');
  check(/Card Customer/.test(card.header) && /011 222 3333/.test(card.header) && /pay@card\.example/.test(card.header) && /5 Market Street/.test(card.header), 'header shows name and contact details');
  check(card.types === 'INVOICE,PAYMENT,ON_ACCOUNT,APPLIED,INVOICE,APPLIED,REFUND', 'one line per item ' + card.types);
  check(JSON.stringify(card.balances) === '[1000,600,-400,-400,-100,-100,0]', 'running balance ' + JSON.stringify(card.balances));
  check(card.muted, 'credit-applied lines are grey');
  check(/Credit held/i.test(card.footer || ''), 'footer shows credit held');
  check(JSON.stringify(card.agedHeads) === JSON.stringify(card.bandLabels), 'aged summary uses the Settings bands ' + JSON.stringify(card.agedHeads));
  check(/SECRET-NOTE/.test(card.body || '') && card.body.includes(seed.inName), 'on screen the card shows notes and accounts');
  check(JSON.stringify(card.openingRow) === '["OPENING",600]', 'a from-date adds an opening balance line ' + JSON.stringify(card.openingRow));

  const stmt = await p.evaluate(() => ledgerCardStatementHTML('pc', '', '2026-12-31'));
  check(/Statement/.test(stmt) && /Card Customer/.test(stmt) && /INV-1/.test(stmt), 'statement has a title, the customer and the invoices');
  check(!/SECRET-NOTE/.test(stmt) && !stmt.includes(seed.inName), 'statement leaves out notes and account names');

  const [popup] = await Promise.all([ctx.waitForEvent('page'), p.evaluate(() => { document.getElementById('lcFrom').value = ''; printPartyStatement(); })]);
  await popup.waitForLoadState();
  const popText = await popup.evaluate(() => document.body.textContent);
  check(/Statement/.test(popText) && /Statement Test Co/.test(popText) && /Card Customer/.test(popText), 'Print statement opens a page with the business name');
  await popup.close();

  // Click the name on an invoice row
  const viaRow = await p.evaluate(() => {
    closeDialog('ledgerCardDialog');
    openARAPModal('DEBTOR');
    const btn = [...document.querySelectorAll('#arapTableBody button')].find(x => /Card Customer/.test(x.textContent));
    if (!btn) return 'no button';
    btn.click();
    return document.getElementById('ledgerCardDialog').classList.contains('hidden') ? 'not opened' : 'ok';
  });
  check(viaRow === 'ok', 'clicking the customer on an invoice opens the ledger card (' + viaRow + ')');

  // Refund from the card goes through the credit dialog
  const refundBtn = await p.evaluate(() => { openLedgerCard('pc'); return !!document.getElementById('lcRefundBtn'); });
  check(refundBtn, 'the card has a Refund credit button');

  const ctxKey = await p.evaluate(() => { closeDialog('ledgerCardDialog'); openARAPModal('DEBTOR'); switchARAPTab('PARTIES'); const k = currentContextKey(); switchARAPTab('DEBTOR'); return [k, currentContextKey()]; });
  check(JSON.stringify(ctxKey) === '["arap:PARTIES","arap"]', 'help knows when Customers & suppliers is open ' + JSON.stringify(ctxKey));

  check(errs.length === 0, 'no page errors ' + errs.join(' | '));

  // Tablet fit
  const tctx = await b.newContext({ ...devices['Galaxy Tab S4'] });
  const t = await tctx.newPage();
  await t.goto('file://' + APP); await t.waitForTimeout(1800);
  await t.evaluate(SEED);
  await t.evaluate(() => openLedgerCard('pc')); await t.waitForTimeout(300);
  const fit = await fitsScreen(t, devices['Galaxy Tab S4'].viewport.width);
  check(fit.wide <= 0 && !fit.cut.length, 'ledger card fits a tablet ' + JSON.stringify(fit));
  await b.close();
})();
