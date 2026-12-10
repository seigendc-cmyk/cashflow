// Customer & supplier credit: storage, credit engine, journal, payment screen
// and the customers & suppliers tab. Every scenario must stay hand-shaked:
// checkCreditIntegrity returns no problems and the Trial Balance balances.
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
  p.on('dialog', d => d.accept());
  await p.goto('file://' + APP); await p.waitForTimeout(1800);
  // Accept the app's own confirm dialog for the next action.
  await p.evaluate(() => { window.__okNext = () => setTimeout(() => document.getElementById('confirmOkBtn').click(), 80); });

  // ---------------- Storage ----------------
  const mig = await p.evaluate(() => {
    const item = (id, kind, name, created) => ({ id, projectId: 'px', kind, partyName: name, reference: id, accountId: 'a', totalAmount: 100, settledAmount: 0, dueDate: '2026-01-01', expectedDate: '2026-01-01', invoiceDate: '2026-01-01', autoProject: false, notes: '', createdAt: created });
    const items = [item('i1', 'DEBTOR', 'ABC Traders', '2026-01-01T00:00:00Z'), item('i2', 'DEBTOR', ' abc  traders ', '2026-02-01T00:00:00Z'), item('i3', 'CREDITOR', 'ABC Traders', '2026-01-05T00:00:00Z')];
    let n = 0; const newId = () => 'pt_' + (++n);
    const first = buildPartiesFromItems(items, [], 'px', newId);
    const second = buildPartiesFromItems(first.arapItems, first.parties, 'px', newId);
    return {
      norm: normalizePartyName('  ABC   Traders '),
      count: first.parties.length, created: first.created,
      debtorShare: first.arapItems[0].partyId === first.arapItems[1].partyId && !!first.arapItems[0].partyId,
      creditorOwn: first.arapItems[2].partyId !== first.arapItems[0].partyId,
      latestName: first.parties.find(x => x.id === first.arapItems[0].partyId).name,
      kinds: first.parties.map(x => x.kind).sort().join(','),
      inputUntouched: items.every(i => !i.partyId),
      again: second.created, sameParties: JSON.stringify(second.parties) === JSON.stringify(first.parties)
    };
  }).catch(e => ({ err: e.message }));
  check(!mig.err, 'migration functions exist ' + (mig.err || ''));
  check(mig.norm === 'abc traders', 'names are normalised');
  check(mig.count === 2 && mig.created === 2 && mig.kinds === 'CREDITOR,DEBTOR', 'migration groups names: one customer, one supplier');
  check(mig.debtorShare && mig.creditorOwn, 'differently spelled debtor names share one party; the supplier is separate');
  check(mig.latestName === ' abc  traders '.trim().replace(/\s+/g, ' '), 'party is named after the most recent spelling');
  check(mig.inputUntouched, 'migration does not change its input');
  check(mig.again === 0 && mig.sameParties, 'migration is idempotent');

  const rt = await p.evaluate(async () => {
    const pid = state.activeProjectId;
    const acc = state.accounts.find(a => a.type === 'IN' && a.level === 2).id;
    state.parties = [{ id: 'pty_rt', projectId: pid, kind: 'DEBTOR', name: 'Round Trip Ltd', phone: '011', email: 'a@b.c', address: '1 Road', notes: 'n', createdAt: '2026-01-01T00:00:00Z' }];
    state.arapItems = [{ id: 'ar_rt', projectId: pid, kind: 'DEBTOR', partyId: 'pty_rt', partyName: 'Round Trip Ltd', reference: 'R1', accountId: acc, totalAmount: 100, settledAmount: 0, dueDate: '2026-01-10', expectedDate: '2026-01-10', invoiceDate: '2026-01-01', autoProject: false, notes: '', createdAt: '2026-01-01T00:00:00Z' }];
    state.partyCredits = [{ id: 'cr_rt', projectId: pid, partyId: 'pty_rt', type: 'RECEIPT', date: '2026-01-05', amount: 50, arapId: '', txId: 'tx_cr_rt', reference: 'ADV', notes: '', createdAt: '2026-01-05T00:00:00Z' }];
    state.entries = [normalizeEntry({ id: 'tx_cr_rt', projectId: pid, accountId: acc, periodIndex: 0, periodKey: '2026-01-05', date: '2026-01-05', amount: 50, note: '[Credit on account] Round Trip Ltd', rating: 3, isRecurring: 0, status: 'SETTLED', settledAmount: 50, actualDate: '2026-01-05', creditId: 'cr_rt' })];
    const before = JSON.stringify([state.parties, state.partyCredits, state.arapItems[0].partyId, state.entries[0].creditId]);
    await saveState();
    syncStateFromSQLite();
    const after = JSON.stringify([state.parties, state.partyCredits, state.arapItems[0].partyId, state.entries[0].creditId]);
    return { before, after };
  }).catch(e => ({ err: e.message }));
  check(!rt.err && rt.before === rt.after, 'parties, credits, partyId and creditId survive save and reload ' + (rt.err || ''));

  const perProject = await p.evaluate(async () => {
    const first = state.activeProjectId;
    document.getElementById('newProjectName').value = 'Credit test B';
    await handleCreateProject({ preventDefault() {} });
    const second = state.activeProjectId;
    const inB = { parties: state.parties.length, credits: state.partyCredits.length };
    await switchProject(first);
    const back = { parties: state.parties.length, credits: state.partyCredits.length };
    return { first, second, inB, back };
  }).catch(e => ({ err: e.message }));
  check(!perProject.err && perProject.first !== perProject.second && perProject.inB.parties === 0 && perProject.inB.credits === 0, 'a new project starts with no parties or credits ' + (perProject.err || JSON.stringify(perProject.inB)));
  check(!perProject.err && perProject.back.parties === 1 && perProject.back.credits === 1, 'switching back restores them');

  const del = await p.evaluate(async (second) => {
    __okNext(); await deleteProjectDataset(second);
    return queryAllObjects('SELECT COUNT(*) AS n FROM parties WHERE project_id = ?;', [second])[0].n + queryAllObjects('SELECT COUNT(*) AS n FROM party_credits WHERE project_id = ?;', [second])[0].n;
  }, perProject.second).catch(e => -1);
  check(del === 0, 'deleting a project removes its parties and credits');

  const cleared = await p.evaluate(async () => {
    __okNext(); await clearAllFigures();
    return { credits: state.partyCredits.length, parties: state.parties.length };
  }).catch(e => ({ err: e.message }));
  check(!cleared.err && cleared.credits === 0 && cleared.parties === 1, 'clear all figures removes credits and keeps the list ' + JSON.stringify(cleared));

  // ---------------- Credit engine ----------------
  const eng = await p.evaluate(() => {
    const R = {};
    let n = 0; const id = () => 'g' + (++n);
    const party = (pid, kind = 'DEBTOR', name = pid) => ({ id: pid, projectId: 'px', kind, name, phone: '', email: '', address: '', notes: '', createdAt: '2026-01-01T00:00:00Z' });
    const inv = (iid, pid, total, due, invoiced = '2026-01-01', kind = 'DEBTOR', ref = iid) => ({ id: iid, projectId: 'px', kind, partyId: pid, partyName: pid, reference: ref, accountId: 'acc', totalAmount: total, settledAmount: 0, dueDate: due, expectedDate: due, invoiceDate: invoiced, autoProject: true, notes: '', createdAt: invoiced + 'T00:00:00Z' });
    const cash = (eid, amount, date, extra) => ({ id: eid, projectId: 'px', accountId: 'acc', periodIndex: 0, periodKey: date, date, amount, note: eid, rating: 3, isRecurring: 0, status: 'SETTLED', settledAmount: amount, actualDate: date, txRef: eid, createdAt: date + 'T00:00:00Z', ...extra });
    const move = (data, cid, pid, type, date, amount) => ({
      ...data,
      partyCredits: [...data.partyCredits, { id: cid, projectId: 'px', partyId: pid, type, date, amount, arapId: '', txId: 'tx_' + cid, reference: cid, notes: '', createdAt: date + 'T00:00:00Z' }],
      entries: [...data.entries, cash('tx_' + cid, amount, date, { creditId: cid })]
    });
    const pay = (data, iid, amount, date) => ({
      ...data,
      arapItems: data.arapItems.map(i => i.id === iid ? { ...i, settledAmount: Math.round((i.settledAmount + amount) * 100) / 100 } : i),
      entries: [...data.entries, cash('tx_arap_' + iid + date, amount, date, { arapId: iid })]
    });
    const base = (parties, items) => ({ parties, arapItems: items, partyCredits: [], entries: [] });
    const settled = (d, iid) => d.arapItems.find(i => i.id === iid)?.settledAmount;
    const clean = d => checkCreditIntegrity(d);
    const allClean = [];
    const keep = (name, d) => { const pr = clean(d); if (pr.length) allClean.push(name + ': ' + pr.join('; ')); return d; };
    try {
      // credit held
      let d = base([party('C')], []);
      d = move(d, 'r1', 'C', 'RECEIPT', '2026-01-01', 500);
      d.partyCredits.push({ id: 'a1', projectId: 'px', partyId: 'C', type: 'APPLIED', date: '2026-01-02', amount: 200, arapId: 'x', txId: '', reference: '', notes: '', createdAt: '' });
      d = move(d, 'f1', 'C', 'REFUND', '2026-01-03', 100);
      R.held = creditHeld('C', d.partyCredits);

      // oldest due first
      d = base([party('C')], [inv('m', 'C', 300, '2026-03-01'), inv('j', 'C', 100, '2026-01-15'), inv('f', 'C', 400, '2026-02-01')]);
      d = move(d, 'r', 'C', 'RECEIPT', '2026-01-05', 450);
      const before = JSON.stringify(d);
      const a = keep('oldest', autoApplyCredit(d, 'C', id));
      R.oldest = [settled(a, 'j'), settled(a, 'f'), settled(a, 'm'), creditHeld('C', a.partyCredits)];
      R.pure = JSON.stringify(d) === before;
      R.openOrder = openInvoicesFor('C', d.arapItems).map(i => i.id).join(',');

      // remainder stays as credit + date rule
      d = base([party('C')], [inv('i', 'C', 100, '2026-02-01', '2026-02-20')]);
      d = move(d, 'r', 'C', 'RECEIPT', '2026-02-10', 250);
      const b = keep('remainder', autoApplyCredit(d, 'C', id));
      R.remainder = [settled(b, 'i'), creditHeld('C', b.partyCredits)];
      R.appliedDate = b.partyCredits.find(c => c.type === 'APPLIED').date;

      // lowering an invoice releases credit newest-first; cash untouched
      d = base([party('C')], [inv('i', 'C', 500, '2026-02-01')]);
      d = pay(d, 'i', 200, '2026-01-10');
      d = move(d, 'r', 'C', 'RECEIPT', '2026-01-12', 300);
      d = keep('lower-before', autoApplyCredit(d, 'C', id));
      const prev = d.arapItems[0];
      const lowered = keep('lower', onInvoiceSaved(d, { ...prev, totalAmount: 350 }, prev, id));
      R.lower = [settled(lowered, 'i'), lowered.partyCredits.filter(c => c.type === 'APPLIED').reduce((s, c) => s + c.amount, 0), creditHeld('C', lowered.partyCredits), lowered.entries.filter(e => e.arapId === 'i').length];
      try { onInvoiceSaved(d, { ...prev, totalAmount: 150 }, prev, id); R.belowCash = 'no error'; } catch (e) { R.belowCash = e.message; }

      // changing party releases all credit
      d = base([party('C'), party('D')], [inv('i', 'C', 100, '2026-02-01')]);
      d = move(d, 'r', 'C', 'RECEIPT', '2026-01-12', 100);
      d = autoApplyCredit(d, 'C', id);
      const moved = keep('party-change', onInvoiceSaved(d, { ...d.arapItems[0], partyId: 'D', partyName: 'D' }, d.arapItems[0], id));
      R.partyChange = [creditHeld('C', moved.partyCredits), settled(moved, 'i')];

      // deleting an invoice returns its credit and re-applies
      d = base([party('C')], [inv('A', 'C', 100, '2026-01-10'), inv('B', 'C', 100, '2026-02-10')]);
      d = move(d, 'r', 'C', 'RECEIPT', '2026-01-05', 150);
      d = autoApplyCredit(d, 'C', id);
      const delA = keep('delete', onInvoiceDeleted(d, 'A'));
      R.deleted = [delA.arapItems.length, settled(delA, 'B'), creditHeld('C', delA.partyCredits)];

      // removing a used receipt reopens the invoice
      d = base([party('C')], [inv('A', 'C', 300, '2026-01-10', '2026-01-01', 'DEBTOR', 'INV-A')]);
      d = move(d, 'r', 'C', 'RECEIPT', '2026-01-05', 300);
      d = autoApplyCredit(d, 'C', id);
      const rem = removeCreditMovement(d, 'r');
      keep('remove', rem.data);
      R.removed = [rem.reopened.join(','), settled(rem.data, 'A'), rem.data.entries.length, rem.data.partyCredits.length];

      // merge
      d = base([party('C'), party('C2')], [inv('i', 'C', 100, '2026-02-01')]);
      d = move(d, 'r', 'C2', 'RECEIPT', '2026-01-05', 60);
      const mg = keep('merge', mergeParties(d, 'C2', 'C', id));
      R.merge = [mg.parties.length, settled(mg, 'i'), creditHeld('C', mg.partyCredits)];
      try { mergeParties(base([party('C'), party('S', 'CREDITOR')], []), 'S', 'C', id); R.mergeKinds = 'no error'; } catch (e) { R.mergeKinds = e.message; }

      // ledger card running balance (customer)
      d = base([party('C')], [inv('I1', 'C', 1000, '2026-02-10', '2026-01-10', 'DEBTOR', 'INV-1')]);
      d = pay(d, 'I1', 400, '2026-02-10');
      d = move(d, 'r', 'C', 'RECEIPT', '2026-03-10', 1000);
      d = autoApplyCredit(d, 'C', id);
      d = onInvoiceSaved(d, inv('I2', 'C', 300, '2026-05-10', '2026-04-10', 'DEBTOR', 'INV-2'), null, id);
      d = move(d, 'f', 'C', 'REFUND', '2026-05-10', 100);
      keep('card', d);
      const card = ledgerCardData('C', d, { from: '', to: '2026-12-31', ageEnds: [4, 8] });
      R.cardTypes = card.lines.map(l => l.type).join(',');
      R.cardBal = card.lines.map(l => l.balance);
      R.cardEnd = [card.closing, card.creditHeld, card.lines.filter(l => l.type === 'APPLIED').every(l => l.muted && l.debit === 0 && l.credit === 0)];
      const card2 = ledgerCardData('C', d, { from: '2026-03-01', to: '2026-12-31', ageEnds: [4, 8] });
      R.opening = [card2.opening, card2.lines[0].type];
      const card3 = ledgerCardData('C', d, { from: '', to: '2026-02-20', ageEnds: [4, 8] });
      R.aged = card3.aged.map(x => x.key + ':' + x.amount).join(',');

      // supplier mirror
      d = base([party('S', 'CREDITOR')], []);
      d = move(d, 'r', 'S', 'RECEIPT', '2026-01-05', 200);
      d = keep('supplier', onInvoiceSaved(d, inv('B1', 'S', 500, '2026-02-10', '2026-01-10', 'CREDITOR', 'BILL-1'), null, id));
      const sc = ledgerCardData('S', d, { from: '', to: '2026-12-31', ageEnds: [4, 8] });
      R.supplier = [sc.lines.map(l => l.type).join(','), JSON.stringify(sc.lines.map(l => l.balance)), sc.lines[0].debit, sc.lines[1].credit];

      // integrity catches broken hand-shakes
      const broken1 = { ...d, entries: d.entries.filter(e => e.creditId !== 'r') };
      R.broken1 = clean(broken1);
      const broken2 = { ...d, arapItems: d.arapItems.map(i => ({ ...i, settledAmount: i.settledAmount + 50 })) };
      R.broken2 = clean(broken2);
      R.allClean = allClean;
    } catch (e) { R.err = e.message + ' ' + (e.stack || '').split('\n')[1]; }
    return R;
  });
  check(!eng.err, 'credit engine runs ' + (eng.err || ''));
  check(eng.held === 200, 'credit held = receipts − applied − refunds');
  check(JSON.stringify(eng.oldest) === '[100,350,0,0]' && eng.openOrder === 'j,f,m', 'auto-apply goes oldest due first ' + JSON.stringify(eng.oldest));
  check(eng.pure === true, 'engine never changes its input');
  check(JSON.stringify(eng.remainder) === '[100,150]', 'what is left stays as credit');
  check(eng.appliedDate === '2026-02-20', 'applied date is the later of credit and invoice date');
  check(JSON.stringify(eng.lower) === '[350,150,150,1]', 'lowering an invoice releases credit newest-first, cash untouched ' + JSON.stringify(eng.lower));
  check(/cash/i.test(eng.belowCash || ''), 'an invoice cannot be lowered below the cash already paid on it');
  check(JSON.stringify(eng.partyChange) === '[100,0]', 'changing the party releases all its credit');
  check(JSON.stringify(eng.deleted) === '[1,100,50]', 'deleting an invoice returns its credit and re-applies it ' + JSON.stringify(eng.deleted));
  check(JSON.stringify(eng.removed) === '["A",0,0,0]', 'removing a used receipt reopens its invoice and drops its cash ' + JSON.stringify(eng.removed));
  check(JSON.stringify(eng.merge) === '[1,60,0]', 'merge moves credit and applies it');
  check(/kind/i.test(eng.mergeKinds || ''), 'merge refuses a customer with a supplier');
  check(eng.cardTypes === 'INVOICE,PAYMENT,ON_ACCOUNT,APPLIED,INVOICE,APPLIED,REFUND', 'ledger card line types ' + eng.cardTypes);
  check(JSON.stringify(eng.cardBal) === '[1000,600,-400,-400,-100,-100,0]', 'ledger card running balance ' + JSON.stringify(eng.cardBal));
  check(JSON.stringify(eng.cardEnd) === '[0,0,true]', 'closing, credit held, and muted applied lines');
  check(JSON.stringify(eng.opening) === '[600,"ON_ACCOUNT"]', 'opening balance with a from-date');
  check(eng.aged === 'current:0,b0:0,b1:0,over:600', 'aged as at the end date ' + eng.aged);
  check(eng.supplier && eng.supplier[0] === 'ON_ACCOUNT,INVOICE,APPLIED' && eng.supplier[1] === '[-200,300,300]' && eng.supplier[2] === 200 && eng.supplier[3] === 500, 'supplier signs mirror the customer ' + JSON.stringify(eng.supplier));
  check(eng.broken1 && eng.broken1.length >= 1 && eng.broken1.some(t => /\br\b/.test(t)), 'integrity catches a credit without its cash entry ' + JSON.stringify(eng.broken1));
  check(eng.broken2 && eng.broken2.some(t => /BILL-1/.test(t)), 'integrity catches an invoice paid more than its payments');
  check(eng.allClean && eng.allClean.length === 0, 'integrity: every engine scenario is hand-shaked ' + JSON.stringify(eng.allClean));

  // ---------------- Journal & statements ----------------
  const jr = await p.evaluate(() => {
    const R = {};
    try {
      const pid = state.activeProjectId;
      const inAcc = state.accounts.find(a => a.type === 'IN' && a.level === 2).id;
      const outAcc = state.accounts.find(a => a.type === 'OUT' && a.level === 2 && !/financ|interest/i.test(a.name)).id;
      state.initialOpeningBalance = 0; state.anchorDate = '2026-01-01';
      const cash = (eid, acc, amount, date, extra) => normalizeEntry({ id: eid, projectId: pid, accountId: acc, periodIndex: 0, periodKey: date, date, amount, note: eid, rating: 3, isRecurring: 0, status: 'SETTLED', settledAmount: amount, actualDate: date, ...extra });
      const move = (d, cid, partyId, type, date, amount, acc) => ({ ...d,
        partyCredits: [...d.partyCredits, { id: cid, projectId: pid, partyId, type, date, amount, arapId: '', txId: 'tx_' + cid, reference: cid, notes: '', createdAt: date + 'T00:00:00Z' }],
        entries: [...d.entries, cash('tx_' + cid, acc, amount, date, { creditId: cid })] });
      const inv = (iid, partyId, kind, acc, total, invoiced, ref) => ({ id: iid, projectId: pid, kind, partyId, partyName: partyId, reference: ref, accountId: acc, totalAmount: total, settledAmount: 0, dueDate: invoiced, expectedDate: invoiced, invoiceDate: invoiced, autoProject: false, notes: '', createdAt: invoiced + 'T00:00:00Z' });
      let d = { parties: [
        { id: 'jc', projectId: pid, kind: 'DEBTOR', name: 'Journal Customer', phone: '', email: '', address: '', notes: '', createdAt: '' },
        { id: 'js', projectId: pid, kind: 'CREDITOR', name: 'Journal Supplier', phone: '', email: '', address: '', notes: '', createdAt: '' }
      ], arapItems: [], partyCredits: [], entries: [] };
      // Customer: invoice 1000, pays 1500 (1000 + 500 on account), invoice 300 uses credit, 100 refunded.
      d = onInvoiceSaved(d, inv('j1', 'jc', 'DEBTOR', inAcc, 1000, '2026-01-10', 'J-INV-1'), null);
      d = { ...d, arapItems: d.arapItems.map(i => i.id === 'j1' ? { ...i, settledAmount: 1000 } : i), entries: [...d.entries, cash('tx_arap_j1', inAcc, 1000, '2026-02-01', { arapId: 'j1' })] };
      d = move(d, 'jr1', 'jc', 'RECEIPT', '2026-02-01', 500, inAcc);
      d = onInvoiceSaved(d, inv('j2', 'jc', 'DEBTOR', inAcc, 300, '2026-03-01', 'J-INV-2'), null);
      d = move(d, 'jf1', 'jc', 'REFUND', '2026-04-01', 100, outAcc);
      // Supplier: advance 800, bill 500 uses it, refund 100 received.
      d = move(d, 'jr2', 'js', 'RECEIPT', '2026-01-05', 800, outAcc);
      d = onInvoiceSaved(d, inv('b1', 'js', 'CREDITOR', outAcc, 500, '2026-01-10', 'J-BILL-1'), null);
      d = move(d, 'jf2', 'js', 'REFUND', '2026-02-01', 100, inAcc);
      Object.assign(state, { parties: d.parties, arapItems: d.arapItems, partyCredits: d.partyCredits, entries: d.entries, fixedAssets: [] });
      R.integrity = checkCreditIntegrity(state);
      const st = computeStatements(loadProjectDataset(pid), { from: '2026-01-01', to: '2026-12-31', scope: 'ACTUAL' });
      const line = (rows, name) => (rows.find(r => r.name === name) || {}).amount;
      R.tb = [st.tb.balanced, st.tb.totalDebit, st.tb.totalCredit];
      R.bsBalanced = st.bs.balanced;
      R.custCr = line(st.bs.currentLiabilities, 'Customer credits held');
      R.suppAdv = line(st.bs.currentAssets, 'Advances to suppliers');
      R.bank = line(st.bs.currentAssets, 'Cash at bank');
      R.income = st.pl.totals.revenue + st.pl.totals.otherIncome;
      R.expense = st.pl.totals.costOfSales + st.pl.totals.opex + st.pl.totals.finance;
      R.debtors = line(st.bs.currentAssets, 'Trade debtors') || 0;
      R.creditors = line(st.bs.currentLiabilities, 'Trade creditors') || 0;
    } catch (e) { R.err = e.message + ' ' + (e.stack || '').split('\n')[1]; }
    return R;
  });
  check(!jr.err, 'journal scenario runs ' + (jr.err || ''));
  check(jr.integrity && jr.integrity.length === 0, 'journal scenario is hand-shaked ' + JSON.stringify(jr.integrity));
  check(jr.tb && jr.tb[0] === true, 'Trial Balance balances with credit movements ' + JSON.stringify(jr.tb));
  check(jr.bsBalanced === true, 'Balance Sheet balances');
  check(jr.custCr === 100, 'Balance Sheet shows customer credits held of 100 (' + jr.custCr + ')');
  check(jr.suppAdv === 200, 'Balance Sheet shows advances to suppliers of 200 (' + jr.suppAdv + ')');
  check(jr.bank === 700, 'bank is 700 after receipts, advance and refunds (' + jr.bank + ')');
  check(jr.income === 1300 && jr.expense === 500, 'money on account is not income or expense (' + jr.income + ' / ' + jr.expense + ')');
  check(jr.debtors === 0 && jr.creditors === 0, 'invoices fully cleared by cash and credit');

  // ---------------- Invoice form and payment screen ----------------
  await p.evaluate(async () => {
    window.__reset = async (opening = 100000) => {
      Object.assign(state, { entries: [], arapItems: [], parties: [], partyCredits: [], fixedAssets: [], initialOpeningBalance: opening });
      await saveState();
    };
    window.__iso = days => { const d = new Date(); d.setDate(d.getDate() + days); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`; };
    window.__addInvoice = async (kind, name, amount, ref, dueIn = 10) => {
      openARAPModal(kind);
      document.getElementById('arapPartyName').value = name;
      document.getElementById('arapReference').value = ref;
      document.getElementById('arapTotalAmount').value = String(amount);
      document.getElementById('arapInvoiceDate').value = __iso(0);
      document.getElementById('arapDueDate').value = __iso(dueIn);
      document.getElementById('arapExpectedDate').value = __iso(dueIn);
      runARAPPreFlightCheck();
      await handleARAPSubmit({ preventDefault() {} });
      return state.arapItems.find(i => i.reference === ref);
    };
    window.__settle = async (ref, amount, mode = 'SETTLE_AND_POST') => {
      const item = state.arapItems.find(i => i.reference === ref);
      openARAPSettlePanel(item.id);
      document.getElementById('settleAmount').value = String(amount);
      document.getElementById('settleDate').value = __iso(0);
      document.getElementById('settleActionMode').value = mode;
      runSettlePreFlightCheck();
      const note = document.getElementById('settleExcessNote');
      const info = { noteVisible: !!note && !note.classList.contains('hidden'), noteText: note ? note.textContent : '', blocked: document.getElementById('settleSubmitBtn').disabled };
      if (!info.blocked) await handleARAPSettleSubmit({ preventDefault() {} });
      return info;
    };
    window.__handshake = () => {
      const problems = checkCreditIntegrity(state);
      const tb = computeStatements(loadProjectDataset(state.activeProjectId), { from: '2000-01-01', to: '2099-12-31', scope: 'ACTUAL' }).tb;
      if (!tb.balanced) problems.push('Trial Balance does not balance');
      return problems;
    };
    window.__reloadHandshake = async () => { await saveState(); syncStateFromSQLite(); return __handshake(); };
  });

  const f5 = await p.evaluate(async () => {
    const R = { hs: [] };
    const hs = async name => { const pr = __handshake(); const pr2 = await __reloadHandshake(); if (pr.length || pr2.length) R.hs.push(name + ': ' + [...pr, ...pr2].join('; ')); };
    try {
      await __reset();
      const a = await __addInvoice('DEBTOR', 'Zed Ltd', 1000, 'Z-1');
      const zed = state.parties.find(x => x.name === 'Zed Ltd');
      R.created = !!zed && a.partyId === zed.id && zed.kind === 'DEBTOR';
      const b = await __addInvoice('DEBTOR', '  zed   LTD ', 50, 'Z-0', 400);
      R.reused = b.partyId === zed.id && state.parties.length === 1;
      await hs('created');
      // pay Z-0 later; first overpay Z-1 by 200 ... Z-0 is due later, so it is the next open invoice
      const s = await __settle('Z-1', 1200);
      R.note = s;
      const z1 = state.arapItems.find(i => i.reference === 'Z-1');
      R.z1 = [z1.settledAmount, state.entries.filter(e => e.arapId === z1.id && String(e.id).startsWith('tx_arap_')).map(e => e.settledAmount)];
      const rec = state.partyCredits.find(c => c.type === 'RECEIPT');
      const recCash = rec && state.entries.find(e => e.creditId === rec.id);
      R.receipt = rec ? [rec.amount, recCash && recCash.amount, recCash && recCash.date === rec.date, recCash && recCash.accountId === z1.accountId] : null;
      R.z0 = state.arapItems.find(i => i.reference === 'Z-0').settledAmount;
      R.held = creditHeld(zed.id, state.partyCredits);
      await hs('overpay');
      const c = await __addInvoice('DEBTOR', 'Zed Ltd', 120, 'Z-2', 20);
      R.auto = [c.settledAmount, creditHeld(zed.id, state.partyCredits), state.entries.some(e => e.id === 'arap_proj_' + c.id)];
      await hs('auto');
      const before = state.partyCredits.length;
      const sch = await __settle('Z-2', 999, 'PROJECT_SCHEDULE');
      R.schedule = [state.partyCredits.length === before, sch.noteVisible];
      await hs('schedule');
      // deleting Z-0 (paid 50 by credit) returns its credit to Z-2
      const z0 = state.arapItems.find(i => i.reference === 'Z-0');
      __okNext(); await deleteARAPItem(z0.id);
      R.afterDelete = [state.arapItems.length, state.arapItems.find(i => i.reference === 'Z-2').settledAmount, creditHeld(zed.id, state.partyCredits)];
      await hs('delete');
      // lowering below cash is refused
      const z1b = state.arapItems.find(i => i.reference === 'Z-1');
      editARAPItem(z1b.id);
      document.getElementById('arapTotalAmount').value = '10';
      await handleARAPSubmit({ preventDefault() {} });
      R.lowerRefused = state.arapItems.find(i => i.reference === 'Z-1').totalAmount === 1000;
      await hs('lower');
      // creditor overpayment counts in the pre-flight
      await __reset(100);
      await __addInvoice('CREDITOR', 'Tight Supplies', 50, 'T-1', 0);
      const t = await __settle('T-1', 500);
      R.tight = [t.blocked, /Overdraft/i.test(document.getElementById('settlePreflightBox').textContent), state.partyCredits.length];
      await hs('tight');
    } catch (e) { R.err = e.message + ' ' + (e.stack || '').split('\n')[1]; }
    return R;
  });
  check(!f5.err, 'payment screen scenario runs ' + (f5.err || ''));
  check(f5.created, 'typing a new name creates a customer');
  check(f5.reused, 'the same name in other capitals and spacing reuses the customer');
  check(f5.note && f5.note.noteVisible && /200/.test(f5.note.noteText) && /credit/i.test(f5.note.noteText) && /Zed Ltd/.test(f5.note.noteText), 'paying more than owed shows the credit note ' + JSON.stringify(f5.note));
  check(JSON.stringify(f5.z1) === '[1000,[1000]]', 'the invoice is paid in full with one payment of what was owed ' + JSON.stringify(f5.z1));
  check(JSON.stringify(f5.receipt) === '[200,200,true,true]', 'the extra is a credit with its own cash entry, same date and account ' + JSON.stringify(f5.receipt));
  check(f5.z0 === 50 && f5.held === 150, 'the credit pays the next open invoice and the rest is held (' + f5.z0 + ', ' + f5.held + ')');
  check(JSON.stringify(f5.auto) === '[120,30,false]', 'a new invoice is paid from credit and leaves no forecast ' + JSON.stringify(f5.auto));
  check(JSON.stringify(f5.schedule) === '[true,false]', 'scheduling a future payment never creates credit');
  check(JSON.stringify(f5.afterDelete) === '[2,120,80]', 'deleting an invoice returns its credit ' + JSON.stringify(f5.afterDelete));
  check(f5.lowerRefused === true, 'an invoice cannot be lowered below the cash paid on it');
  check(f5.tight && f5.tight[0] === true && f5.tight[1] === true && f5.tight[2] === 0, 'overpaying a supplier counts the whole amount in the cash check ' + JSON.stringify(f5.tight));
  check(f5.hs && f5.hs.length === 0, 'payment screen: every step hand-shaked, also after reload ' + JSON.stringify(f5.hs));

  // ---------------- Customers & suppliers tab ----------------
  const f6 = await p.evaluate(async () => {
    const R = { hs: [] };
    const hs = async name => { const pr = __handshake(); const pr2 = await __reloadHandshake(); if (pr.length || pr2.length) R.hs.push(name + ': ' + [...pr, ...pr2].join('; ')); };
    const visible = id => { const el = document.getElementById(id); return !!el && !el.classList.contains('hidden'); };
    const fillCredit = async (party, amount, ref) => {
      document.getElementById('creditParty').value = party;
      document.getElementById('creditAmount').value = String(amount);
      document.getElementById('creditDate').value = __iso(0);
      document.getElementById('creditReference').value = ref || '';
      await handleCreditSubmit({ preventDefault() {} });
    };
    const accType = id => state.accounts.find(a => a.id === id)?.type;
    try {
      await __reset();
      openARAPModal('DEBTOR');
      switchARAPTab('PARTIES');
      R.tab = [visible('partiesPanel'), !visible('arapInvoiceForm'), !visible('arapItemsCard')];
      // money on account before any invoice, for a new customer
      openCreditDialog('RECEIPT', 'DEBTOR');
      R.dlgOpen = visible('creditDialog');
      R.dlgTitle = document.getElementById('creditDialogTitle').textContent;
      await fillCredit('Early Bird', 300, 'ADV-1');
      const eb = state.parties.find(x => x.name === 'Early Bird');
      const rec = state.partyCredits.find(c => c.partyId === eb?.id && c.type === 'RECEIPT');
      const cash = rec && state.entries.find(e => e.creditId === rec.id);
      R.receipt = [!!eb, rec?.amount, cash?.amount, accType(cash?.accountId), visible('creditDialog')];
      R.listShows = /Early Bird/.test(document.getElementById('partiesTableBody').textContent) && /300/.test(document.getElementById('partiesTableBody').textContent);
      await hs('receipt');
      // refunds: more than held is refused, 100 is paid from an OUT account
      openCreditDialog('REFUND', 'DEBTOR', eb.id);
      R.refundDefault = document.getElementById('creditAmount').value;
      await fillCredit('Early Bird', 400);
      R.overRefused = state.partyCredits.filter(c => c.type === 'REFUND').length === 0;
      await fillCredit('Early Bird', 100);
      const ref = state.partyCredits.find(c => c.type === 'REFUND');
      R.refund = [ref?.amount, accType(state.entries.find(e => e.creditId === ref?.id)?.accountId), creditHeld(eb.id, state.partyCredits)];
      await hs('refund');
      // supplier advance, then a bill uses it
      openCreditDialog('RECEIPT', 'CREDITOR');
      await fillCredit('Prepaid Parts', 250, 'PP-ADV');
      const pp = state.parties.find(x => x.name === 'Prepaid Parts');
      R.advanceAcc = accType(state.entries.find(e => e.creditId === state.partyCredits.find(c => c.partyId === pp?.id)?.id)?.accountId);
      const bill = await __addInvoice('CREDITOR', 'Prepaid Parts', 400, 'PP-1');
      R.advance = [bill.settledAmount, creditHeld(pp.id, state.partyCredits)];
      await hs('advance');
      // merge: two spellings, each with an invoice or credit
      const m1 = await __addInvoice('DEBTOR', 'Merge Me', 90, 'MM-1');
      openCreditDialog('RECEIPT', 'DEBTOR');
      await fillCredit('Merge Me Ltd', 60, 'MM-ADV');
      const a = state.parties.find(x => x.name === 'Merge Me'), b2 = state.parties.find(x => x.name === 'Merge Me Ltd');
      openMergeDialog(b2.id);
      R.mergeTargets = [...document.getElementById('mergeTarget').options].map(o => o.textContent);
      document.getElementById('mergeTarget').value = a.id;
      __okNext(); await handleMergeSubmit({ preventDefault() {} });
      R.merge = [state.parties.some(x => x.id === b2.id), state.arapItems.find(i => i.reference === 'MM-1').settledAmount, creditHeld(a.id, state.partyCredits)];
      await hs('merge');
      // deleting a party with invoices is refused; an unused one can go
      await deleteParty(a.id);
      R.deleteRefused = state.parties.some(x => x.id === a.id);
      openPartyDialog(null, 'DEBTOR');
      document.getElementById('partyName').value = 'Nobody Yet';
      document.getElementById('partyPhone').value = '012 345';
      await handlePartySubmit({ preventDefault() {} });
      const nob = state.parties.find(x => x.name === 'Nobody Yet');
      R.added = [!!nob, nob?.phone];
      openPartyDialog(null, 'DEBTOR');
      document.getElementById('partyName').value = 'nobody  yet';
      await handlePartySubmit({ preventDefault() {} });
      R.dupRefused = state.parties.filter(x => normalizePartyName(x.name) === 'nobody yet').length === 1;
      __okNext(); await deleteParty(nob.id);
      R.deleted = !state.parties.some(x => x.id === nob.id);
      await hs('delete');
      // deleting a used receipt names the invoice that reopens
      const u1 = await __addInvoice('DEBTOR', 'Used Credit', 75, 'UC-1');
      openCreditDialog('RECEIPT', 'DEBTOR');
      await fillCredit('Used Credit', 75, 'UC-ADV');
      const uc = state.partyCredits.find(c => c.reference === 'UC-ADV');
      const del = deleteCreditMovement(uc.id);
      await new Promise(r => setTimeout(r, 80));
      R.reopenMsg = document.getElementById('confirmMessage').textContent;
      document.getElementById('confirmOkBtn').click(); await del;
      R.reopened = [state.arapItems.find(i => i.reference === 'UC-1').settledAmount, state.partyCredits.some(c => c.id === uc.id), state.entries.some(e => e.creditId === uc.id)];
      await hs('delete-receipt');
      // a viewer cannot record money on account
      closeDialog('creditDialog');
      staffUsers = [{ id: 'u_v', name: 'Vee', roleId: 'role_viewer', active: true, pinHash: 'x' }];
      currentUser = staffUsers[0];
      const n = state.partyCredits.length;
      openCreditDialog('RECEIPT', 'DEBTOR');
      R.viewer = [visible('creditDialog'), state.partyCredits.length === n];
      staffUsers = []; currentUser = null;
    } catch (e) { R.err = e.message + ' ' + (e.stack || '').split('\n')[1]; }
    return R;
  });
  check(!f6.err, 'customers & suppliers scenario runs ' + (f6.err || ''));
  check(f6.tab && f6.tab.every(Boolean), 'the Customers & suppliers tab replaces the invoice form and table ' + JSON.stringify(f6.tab));
  check(f6.dlgOpen && /Receive money on account/.test(f6.dlgTitle || ''), 'Receive money on account opens its dialog');
  check(JSON.stringify(f6.receipt) === '[true,300,300,"IN",false]', 'money on account before any invoice creates the customer, credit and cash in ' + JSON.stringify(f6.receipt));
  check(f6.listShows, 'the list shows the customer and their credit');
  check(f6.refundDefault === '300.00', 'a refund starts at the whole credit held (' + f6.refundDefault + ')');
  check(f6.overRefused, 'a refund cannot be more than the credit held');
  check(JSON.stringify(f6.refund) === '[100,"OUT",200]', 'a refund is cash out and lowers the credit ' + JSON.stringify(f6.refund));
  check(f6.advanceAcc === 'OUT' || f6.advanceAcc === 'CAPEX', 'a supplier advance is cash out (' + f6.advanceAcc + ')');
  check(JSON.stringify(f6.advance) === '[250,0]', 'a new bill uses the supplier advance ' + JSON.stringify(f6.advance));
  check(f6.mergeTargets && f6.mergeTargets.some(t => /Merge Me/.test(t)) && !f6.mergeTargets.some(t => /Prepaid Parts/.test(t)), 'merge only offers the same kind ' + JSON.stringify(f6.mergeTargets));
  check(JSON.stringify(f6.merge) === '[false,60,0]', 'merge joins invoices and credit and applies it ' + JSON.stringify(f6.merge));
  check(f6.deleteRefused, 'a customer with invoices cannot be deleted');
  check(JSON.stringify(f6.added) === '[true,"012 345"]', 'a customer can be added with contact details');
  check(f6.dupRefused, 'the same name cannot be added twice');
  check(f6.deleted, 'an unused customer can be deleted');
  check(/UC-1/.test(f6.reopenMsg || ''), 'deleting a used receipt names the invoice that reopens (' + f6.reopenMsg + ')');
  check(JSON.stringify(f6.reopened) === '[0,false,false]', 'the receipt, its cash and its use are gone ' + JSON.stringify(f6.reopened));
  check(JSON.stringify(f6.viewer) === '[false,true]', 'a viewer cannot record money on account');
  check(f6.hs && f6.hs.length === 0, 'customers & suppliers: every step hand-shaked, also after reload ' + JSON.stringify(f6.hs));

  // ---------------- Final review: hand-shake holes ----------------
  const f9 = await p.evaluate(async () => {
    const R = { hs: [] };
    const hs = async name => { const pr = __handshake(); const pr2 = await __reloadHandshake(); if (pr.length || pr2.length) R.hs.push(name + ': ' + [...pr, ...pr2].join('; ')); };
    try {
      await __reset();
      // 1. a credit's cash entry cannot be reversed in the Transactions register
      openCreditDialog('RECEIPT', 'DEBTOR');
      document.getElementById('creditParty').value = 'Locked Cash';
      document.getElementById('creditAmount').value = '120';
      document.getElementById('creditDate').value = __iso(0);
      await handleCreditSubmit({ preventDefault() {} });
      closeDialog('creditDialog');
      const cash = state.entries.find(e => e.creditId);
      await applyStatusChange(cash.id, 'REVERSED', 'test');
      R.lockedStatus = state.entries.find(e => e.id === cash.id).status;
      openTxRegisterModal();
      R.registerLink = /Customers &amp; suppliers|Customers & suppliers/.test(document.getElementById('txRegisterModal').innerHTML);
      closeTxRegisterModal();
      await hs('register-lock');
      // 2. an asset sold on credit puts the buyer on the customer list
      const capex = state.accounts.find(a => a.type === 'CAPEX');
      state.fixedAssets = [{ id: 'fa_hs', projectId: state.activeProjectId, name: 'Van', assetTag: 'FA-HS', accountId: capex.id, purchaseDate: '2026-01-01',
        cost: 1000, residualValue: 0, usefulLifeMonths: 24, status: 'ACTIVE', disposalDate: '', disposalProceeds: 0, buyerName: '', disposalArapId: '', linkedTxId: '', disposalTxId: '', notes: '', serialNumber: '', allocatedTo: '', allocationHistory: [] }];
      await saveState();
      openCreditDialog('RECEIPT', 'DEBTOR');
      document.getElementById('creditParty').value = 'Asset Buyer';
      document.getElementById('creditAmount').value = '100';
      document.getElementById('creditDate').value = __iso(0);
      await handleCreditSubmit({ preventDefault() {} });
      closeDialog('creditDialog');
      openDisposePanel('fa_hs');
      document.getElementById('disposeDate').value = __iso(0);
      document.getElementById('disposeProceeds').value = '400';
      document.getElementById('disposeBuyer').value = 'Asset Buyer';
      document.getElementById('disposePayLater').checked = true;
      document.getElementById('disposeDueDate').value = __iso(30);
      await confirmDisposeAsset();
      let d = state.arapItems.find(i => i.id === state.fixedAssets[0].disposalArapId);
      const buyer = state.parties.find(x => x.name === 'Asset Buyer');
      R.assetParty = [!!d, !!buyer, d && buyer && d.partyId === buyer.id, buyer && buyer.kind, d && d.settledAmount];
      await hs('asset-sale');
      // 3. correcting the disposal keeps the buyer on the list
      openCorrectDisposalPanel('fa_hs');
      document.getElementById('disposeProceeds').value = '450';
      document.getElementById('disposeBuyer').value = 'Asset Buyer Two';
      await confirmCorrectDisposal();
      d = state.arapItems.find(i => i.id === state.fixedAssets[0].disposalArapId);
      const b2 = state.parties.find(x => x.name === 'Asset Buyer Two');
      R.correctParty = [d.totalAmount, !!b2, b2 && d.partyId === b2.id, d.partyName, d.settledAmount, creditHeld(buyer.id, state.partyCredits)];
      await hs('asset-correct');
    } catch (e) { R.err = e.message + ' ' + (e.stack || '').split('\n')[1]; }
    return R;
  });
  check(!f9.err, 'hand-shake scenario runs ' + (f9.err || ''));
  check(f9.lockedStatus === 'SETTLED', 'a credit\'s cash entry cannot be reversed in the register (' + f9.lockedStatus + ')');
  check(f9.registerLink, 'the register sends a credit\'s cash entry to Customers & suppliers');
  check(JSON.stringify(f9.assetParty) === '[true,true,true,"DEBTOR",100]', 'an asset sold on credit puts the buyer on the customer list and uses their credit ' + JSON.stringify(f9.assetParty));
  check(JSON.stringify(f9.correctParty) === '[450,true,true,"Asset Buyer Two",0,100]', 'correcting the buyer keeps the debtor tied to a customer and gives the first buyer their credit back ' + JSON.stringify(f9.correctParty));
  check(f9.hs && f9.hs.length === 0, 'register and asset sales stay hand-shaked, also after reload ' + JSON.stringify(f9.hs));

  // ---------------- Credit is visible on the Debtors & creditors screen ----------------
  const f10 = await p.evaluate(async () => {
    const R = {};
    try {
      await __reset();
      await __addInvoice('DEBTOR', 'Today & Tomorrow Parts', 210, 'TT-1');
      document.getElementById('appNotice').textContent = '';
      await __settle('TT-1', 320);
      R.notice = document.getElementById('appNotice').textContent.replace('×', '').trim();
      switchARAPTab('DEBTOR');
      const row = [...document.querySelectorAll('#arapTableBody tr')].find(r => /TT-1/.test(r.textContent));
      R.rowCredit = row && row.querySelector('[data-credit-held]') ? row.querySelector('[data-credit-held]').textContent.trim() : '';
      R.customerBadge = (document.getElementById('arapCreditHeldBadge') || {}).textContent || '';
      openCreditDialog('RECEIPT', 'CREDITOR');
      document.getElementById('creditParty').value = 'Prepaid Supplier';
      document.getElementById('creditAmount').value = '45';
      document.getElementById('creditDate').value = __iso(0);
      await handleCreditSubmit({ preventDefault() {} });
      closeDialog('creditDialog');
      renderARAPLedger();
      R.advanceBadge = (document.getElementById('arapAdvancesBadge') || {}).textContent || '';
      // a fully used credit shows no label
      await __addInvoice('DEBTOR', 'Today & Tomorrow Parts', 110, 'TT-2');
      switchARAPTab('DEBTOR');
      R.afterUse = [...document.querySelectorAll('#arapTableBody [data-credit-held]')].length;
      R.customerBadgeAfter = (document.getElementById('arapCreditHeldBadge') || {}).textContent || '';
    } catch (e) { R.err = e.message + ' ' + (e.stack || '').split('\n')[1]; }
    return R;
  });
  check(!f10.err, 'credit visibility scenario runs ' + (f10.err || ''));
  check(f10.notice === "$110.00 more than owed is held as credit on Today & Tomorrow Parts's account.", 'saving an overpayment says where the extra went (' + f10.notice + ')');
  check(f10.rowCredit === 'Credit $110.00', 'the invoice table shows the credit under the name (' + f10.rowCredit + ')');
  check(/\$110\.00/.test(f10.customerBadge), 'the summary shows customer credit held (' + f10.customerBadge + ')');
  check(/\$45\.00/.test(f10.advanceBadge), 'the summary shows advances paid to suppliers (' + f10.advanceBadge + ')');
  check(f10.afterUse === 0 && /\$0\.00/.test(f10.customerBadgeAfter), 'once the credit is used up, the label goes and the summary is 0 (' + f10.afterUse + ', ' + f10.customerBadgeAfter + ')');

  // --- more sections ---

  check(errs.length === 0, 'no page errors ' + errs.join(' | '));
  await b.close();
})();
