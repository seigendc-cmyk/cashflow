const { chromium } = require('playwright');
const fs = require('fs');
const zlib = require('zlib');
const { APP, LEGACY, OUT: S, NM } = require('./paths.cjs');
const NEW = APP;
function tinyPng() { // 2x2 red PNG
  const crc = b => { let c, t = []; for (let n = 0; n < 256; n++) { c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; t[n] = c >>> 0; } let r = 0xffffffff; for (const x of b) r = t[(r ^ x) & 255] ^ (r >>> 8); return (r ^ 0xffffffff) >>> 0; };
  const chunk = (type, data) => { const len = Buffer.alloc(4); len.writeUInt32BE(data.length); const td = Buffer.concat([Buffer.from(type), data]); const c = Buffer.alloc(4); c.writeUInt32BE(crc(td)); return Buffer.concat([len, td, c]); };
  const ihdr = Buffer.alloc(13); ihdr.writeUInt32BE(2, 0); ihdr.writeUInt32BE(2, 4); ihdr[8] = 8; ihdr[9] = 2;
  const raw = Buffer.from([0, 255, 0, 0, 255, 0, 0, 0, 255, 0, 0, 255, 0, 0]);
  return Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk('IHDR', ihdr), chunk('IDAT', zlib.deflateSync(raw)), chunk('IEND', Buffer.alloc(0))]);
}
(async () => {
  fs.writeFileSync(S + '/logo.png', tinyPng());
  const b = await chromium.launch();
  const ctx = await b.newContext({ viewport: { width: 1500, height: 950 } });
  await ctx.route('**/*', r => {
    const u = r.request().url();
    if (u.includes('sql-wasm.js')) return r.fulfill({ body: fs.readFileSync(NM + '/sql.js/dist/sql-wasm.js'), contentType: 'application/javascript' });
    if (u.endsWith('sql-wasm.wasm')) return r.fulfill({ body: fs.readFileSync(NM + '/sql.js/dist/sql-wasm.wasm'), contentType: 'application/wasm' });
    if (u.includes('tailwindcss')) return r.fulfill({ body: '', contentType: 'application/javascript' });
    if (u.startsWith('file:') || u.startsWith('data:')) return r.continue();
    return r.fulfill({ body: '', contentType: 'application/javascript' });
  });
  const errs = [];
  const check = (cond, msg) => console.log((cond ? 'PASS ' : 'FAIL ') + msg);
  const p = await ctx.newPage();
  p.on('pageerror', e => errs.push('PAGEERROR: ' + e.message)); p.on('console', m => { if (m.type()==='error') errs.push('console: '+m.text()); });
  p.on('dialog', d => d.accept());
  await p.goto('file://' + NEW); await p.waitForTimeout(2000);
  const visible = async sel => p.locator(sel).first().isVisible();
  const NAV = { 'Staff & Roles': 'staff', 'Company Settings': 'settings', 'Backup': 'data', 'Financial': 'reports', 'Transaction Register': 'register' };
  const menuHas = async text => {
    if (NAV[text]) return p.locator(`[data-nav="${NAV[text]}"]`).isVisible();
    if (!(await p.locator('#newEntryBtn').isVisible())) return false;
    await p.click('#newEntryBtn'); const v = await p.locator('#newEntryMenu [role="menuitem"]', { hasText: text === 'Record CAPEX' || text === 'CAPEX' ? 'Capital expense' : text === 'Record Cash-In' ? 'Cash-in receipt' : text }).first().isVisible();
    await p.evaluate(() => closeNewEntryMenu()); return v;
  };

  // Company
  await p.click('[data-nav="settings"]'); await p.waitForTimeout(200);
  await p.fill('#setCompanyName', 'Acme Holdings (Pvt) Ltd');
  await p.fill('#setTradingName', 'Acme Logistics');
  await p.fill('#setTaxId', 'VAT-123');
  await p.click('text=Save Company Details'); await p.waitForTimeout(300);
  await p.setInputFiles('#setLogoFile', S + '/logo.png'); await p.waitForTimeout(600);
  let r = await p.evaluate(() => ({ t: document.getElementById('brandTitle').textContent, logo: !document.getElementById('brandLogo').classList.contains('hidden'), url: appSettings.company.logoDataUrl.slice(0, 22) }));
  check(r.t === 'Acme Logistics' && r.logo && r.url === 'data:image/png;base64,', 'company name and logo shown in header');

  // Defaults + low cash
  await p.click('#setTab-DEFAULTS'); await p.waitForTimeout(150);
  await p.selectOption('#defCurrency', 'ZAR');
  await p.selectOption('#defPeriods', '24');
  await p.fill('#defTerms', '14');
  await p.fill('#defLowCash', '40000');
  await p.fill('#defOperator', 'Tessa Treasury');
  await p.fill('#defApprover', 'Dan Director');
  await p.click('text=Save Defaults & Warnings'); await p.waitForTimeout(300);
  await p.evaluate(async () => {
    closeSettingsModal();
    state.initialOpeningBalance = 50000;
    const per = generatePeriods();
    state.entries.push(normalizeEntry({ id: 'tx_rent', projectId: state.activeProjectId, accountId: 'proj_default_acc_out_4', date: per[2].startStr, periodKey: per[2].startStr, amount: 15000, status: 'PENDING_APPROVAL' }));
    await saveState(); renderApp();
    await applyStatusChange('tx_rent', 'APPROVED', '');
  });
  await p.waitForTimeout(200);
  r = await p.evaluate(() => ({ banner: document.getElementById('lowCashBanner').textContent, hidden: document.getElementById('lowCashBanner').classList.contains('hidden'), amber: document.querySelectorAll('#gridTableBody td.bg-amber-50').length, actor: getAuditLog()[0].actor }));
  console.log(r.banner.trim().slice(0, 90), '| amber cells', r.amber, '| actor', r.actor);
  check(!r.hidden && r.amber > 0, 'low-cash warning banner and amber cells');
  check(r.actor === 'Dan Director', 'approval stamped with approver name while sign-in is off');
  await p.screenshot({ path: S + '/lowcash.png' });
  r = await p.evaluate(() => { openARAPModal('DEBTOR'); resetARAPForm(); const v = document.getElementById('arapDueDate').value; closeARAPModal(); return v; });
  const exp = new Date(); exp.setDate(exp.getDate() + 14);
  // Local calendar date, like the app (toISOString() would give the UTC date)
  const localISO = d => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
  check(r === localISO(exp), `invoice due date pre-filled with 14-day terms (${r})`);
  await p.evaluate(() => openProjectModal());
  await p.fill('#newProjectName', 'Cape Town');
  await p.click('#projectModal button[type="submit"]'); await p.waitForTimeout(400);
  r = await p.evaluate(() => ({ c: state.currency, n: state.periodCount }));
  check(r.c === 'ZAR' && r.n === 24, 'new project uses default currency ZAR and 24 periods');
  await p.evaluate(async () => { closeProjectModal(); await switchProject(state.projects[0].id); });

  // Printing profile
  await p.evaluate(() => openSettingsModal('PRINTING')); await p.waitForTimeout(150);
  await p.fill('#prtName', 'Till 58mm');
  await p.selectOption('#prtPaper', '58mm');
  await p.fill('#prtMargin', '2'); await p.fill('#prtScale', '50');
  await p.click('text=Save Profile'); await p.waitForTimeout(200);
  await p.locator('#settingsContent tr', { hasText: 'Till 58mm' }).locator('input[type=radio]').check(); await p.waitForTimeout(200);
  await p.evaluate(() => { closeSettingsModal(); openReportsModal('CASH_BANK'); });
  const sel = await p.evaluate(() => document.getElementById('printProfileSelect').selectedOptions[0].textContent);
  check(/Till 58mm/.test(sel), 'reports default to the chosen print profile');
  const [popup] = await Promise.all([p.waitForEvent('popup'), p.evaluate(() => printActiveReport())]);
  await popup.waitForLoadState('load'); await popup.waitForTimeout(500);
  const html = await popup.content(); fs.writeFileSync(S + '/popup.html', html); await popup.setViewportSize({width: 900, height: 700}); await popup.screenshot({ path: S + '/print.png' });
  check(/size: 58mm 297mm/.test(html) && /margin: 2mm/.test(html) && /zoom: 0.5/.test(html), 'print window uses the profile page setup');
  check(/Acme Holdings \(Pvt\) Ltd/.test(html) && /VAT-123/.test(html) && /data:image\/png/.test(html), 'printout shows company details and logo');
  await popup.close();
  await p.evaluate(() => closeReportsModal());

  // Staff
  await p.evaluate(() => openSettingsModal('STAFF')); await p.waitForTimeout(150);
  await p.fill('#admName', 'Ada Admin'); await p.fill('#admPin', '1234'); await p.fill('#admPin2', '1234');
  await p.click('text=Create Administrator & Turn On Sign-In'); await p.waitForTimeout(400);
  const code = (await p.locator('#settingsContent .tracking-widest').textContent()).trim();
  console.log('recovery code', code);
  check(/^[A-Z0-9]{4}-[A-Z0-9]{4}-[A-Z0-9]{4}$/.test(code), 'recovery code shown once');
  await p.click("text=I've written it down");
  for (const [n, role, pin] of [['Clara Clerk', 'role_clerk', '5555'], ['Vic Viewer', 'role_viewer', '7777']]) {
    await p.fill('#newStaffName', n); await p.selectOption('#newStaffRole', role); await p.fill('#newStaffPin', pin);
    await p.click('text=+ Add Staff Member'); await p.waitForTimeout(300);
  }
  r = await p.evaluate(() => staffUsers.map(u => u.name + ':' + u.roleId + ':' + (u.pinHash.length)));
  console.log(r);
  check(r.length === 3 && !JSON.stringify(r).includes('5555'), 'staff saved with hashed PINs');
  r = await p.evaluate(async () => { await changeUserRole(staffUsers[0].id, 'role_clerk'); return staffUsers[0].roleId; });
  check(r === 'role_admin', 'cannot demote the last administrator');
  await p.screenshot({ path: S + '/staff.png' });
  await p.evaluate(() => closeSettingsModal());

  // Sign in as clerk
  await p.click('#userChip button'); await p.waitForTimeout(200);
  check(await visible('#lockScreen'), 'Lock shows the sign-in screen');
  await p.selectOption('#lockUserSelect', { label: 'Clara Clerk — Accounts Clerk' });
  await p.fill('#lockPinInput', '0000'); await p.click('#lockSubmitBtn'); await p.waitForTimeout(300);
  check(/Wrong PIN/.test(await p.textContent('#lockError')), 'wrong PIN refused');
  await p.fill('#lockPinInput', '5555'); await p.click('#lockSubmitBtn'); await p.waitForTimeout(400);
  check(!(await visible('#lockScreen')) && /Clara/.test(await p.textContent('#userChipName')), 'clerk signed in');
  check(await menuHas('Record CAPEX') || await menuHas('CAPEX'), 'clerk sees Record CAPEX');
  check(!(await menuHas('Staff & Roles')) && !(await menuHas('Company Settings')) && !(await menuHas('Backup')), 'clerk does not see Settings, Staff or Backup');
  check(!(await visible('text=Clear Figures')), 'Clear Figures hidden for clerk');
  await p.evaluate(() => openTransactionModal('OUT')); await p.waitForTimeout(150);
  r = await p.evaluate(() => Array.from(document.getElementById('txStatus').options).filter(o => !o.disabled).map(o => o.value));
  check(!r.includes('APPROVED') && !r.includes('SETTLED') && r.includes('PENDING_APPROVAL'), 'clerk can only create draft/forecast/pending entries');
  await p.evaluate(() => closeTransactionModal());
  await p.evaluate(async () => {
    const per = generatePeriods();
    state.entries.push(normalizeEntry({ id: 'tx_clerk', projectId: state.activeProjectId, accountId: 'proj_default_acc_out_4', date: per[4].startStr, periodKey: per[4].startStr, amount: 100, status: 'PENDING_APPROVAL' }));
    await saveState(); renderApp();
    openTxRegisterModal();
  });
  await p.waitForTimeout(300);
  const row = p.locator('#regContent tr', { hasText: '100.00' }).first();
  const btns = await row.locator('button:visible').allTextContents();
  console.log('clerk buttons on pending item:', btns);
  check(!btns.some(t => /Approve|Reject/.test(t)), 'clerk sees no Approve/Reject');
  await p.evaluate(async () => { await applyStatusChange('tx_clerk', 'APPROVED', ''); });
  r = await p.evaluate(() => ({ st: state.entries.find(e => e.id === 'tx_clerk').status, n: document.getElementById('appNotice').textContent }));
  check(r.st === 'PENDING_APPROVAL' && /permission/.test(r.n), 'direct approval call blocked for clerk');
  await p.evaluate(() => closeTxRegisterModal());
  check(!(await p.locator('#gridTableBody input').first().evaluate(i => i.readOnly)), 'clerk can edit grid cells');

  // Viewer
  await p.evaluate(() => lockApp()); await p.waitForTimeout(200);
  await p.selectOption('#lockUserSelect', { label: 'Vic Viewer — Viewer' });
  await p.fill('#lockPinInput', '7777'); await p.click('#lockSubmitBtn'); await p.waitForTimeout(400);
  check(await p.locator('#gridTableBody input').first().evaluate(i => i.readOnly), 'viewer grid is read-only');
  check(await menuHas('Financial') && !(await menuHas('Record Cash-In')) && !(await menuHas('Transaction Register')), 'viewer menu shows reports only');
  await p.screenshot({ path: S + '/viewer.png' });

  // Reload -> lock; admin recovery
  await p.reload(); await p.waitForTimeout(2200);
  check(await visible('#lockScreen'), 'reopening the app asks for sign-in');
  for (let i = 0; i < 5; i++) { await p.fill('#lockPinInput', '1111'); await p.click('#lockSubmitBtn'); await p.waitForTimeout(150); }
  check(/paused/.test(await p.textContent('#lockError')), '5 wrong PINs pause sign-in');
  await p.click('text=Forgot the administrator PIN?');
  await p.fill('#recoveryCodeInput', code.toLowerCase()); await p.fill('#recoveryNewPin', '9999');
  await p.click('#lockRecoveryForm button[type=submit]'); await p.waitForTimeout(400);
  const newCode = (await p.locator('#recoveryCodeReveal .tracking-widest').textContent()).trim();
  check(newCode !== code && /^[A-Z0-9-]{14}$/.test(newCode), 'recovery code resets admin PIN and issues a new code');
  await p.click('text=Continue to sign in'); await p.waitForTimeout(200);
  await p.evaluate(() => { signInBlockedUntil = 0; });
  await p.selectOption('#lockUserSelect', { label: 'Ada Admin — Administrator' });
  await p.fill('#lockPinInput', '9999'); await p.click('#lockSubmitBtn'); await p.waitForTimeout(400);
  check(!(await visible('#lockScreen')) && await menuHas('Staff & Roles'), 'admin signs in with new PIN and sees everything');

  // Role edit takes effect
  await p.evaluate(() => openSettingsModal('STAFF')); await p.waitForTimeout(150);
  await p.locator('input[aria-label="Viewer: Transaction Register"]').check(); await p.waitForTimeout(200);
  r = await p.evaluate(() => getRole('role_viewer').permissions.includes('menu.register'));
  check(r, 'ticking a permission updates the role');
  await p.evaluate(() => { closeSettingsModal(); openTxRegisterModal(); switchRegisterTab('AUDIT'); });
  await p.waitForTimeout(300);
  const audit = await p.textContent('#regContent');
  check(/Ada Admin/.test(audit) && /Clara Clerk/.test(audit) && /SIGN IN/.test(audit), 'audit log shows who did what');
  await p.screenshot({ path: S + '/audit2.png' });
  console.log(errs.length ? errs.join('\n') : 'NO PAGE ERRORS');
  await b.close();
})();
