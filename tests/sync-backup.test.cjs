// Linked data file used from several computers (through OneDrive / Google
// Drive), automatic dated backups and the CSV change log.
// "Another computer" is simulated by rewriting the file directly, as a cloud
// sync client would.
const fs = require('fs');
const { chromium } = require('playwright');
const { APP, NM } = require('./paths.cjs');

(async () => {
  // A profile folder on disk keeps IndexedDB and the origin-private files, so
  // the test browser can be started again mid-test (some Windows builds shut
  // the whole browser down when a page reloads).
  const path = require('path');
  const PROFILE = path.join(require('./paths.cjs').OUT, 'sync-profile');
  fs.rmSync(PROFILE, { recursive: true, force: true });
  const setupContext = async (ctx) => {
    await ctx.route('**/*', r => {
      const u = r.request().url();
      if (u.includes('sql-wasm.js')) return r.fulfill({ body: fs.readFileSync(NM + '/sql.js/dist/sql-wasm.js'), contentType: 'application/javascript' });
      if (u.endsWith('sql-wasm.wasm')) return r.fulfill({ body: fs.readFileSync(NM + '/sql.js/dist/sql-wasm.wasm'), contentType: 'application/wasm' });
      if (/\/(sw\.js|manifest\.webmanifest|icons\/)/.test(u)) return r.fulfill({ status: 404, body: '' });
      if (u.startsWith('http://localhost')) return r.fulfill({ body: fs.readFileSync(APP), contentType: 'text/html' });
      return r.fulfill({ body: '', contentType: 'application/javascript' });
    });
    await ctx.addInitScript(() => {
      const root = () => navigator.storage.getDirectory();
      window.showSaveFilePicker = async () => (await root()).getFileHandle('shared.sqlite', { create: true });
      window.showOpenFilePicker = async () => [await (await root()).getFileHandle('shared.sqlite', { create: true })];
      window.showDirectoryPicker = async () => (await root()).getDirectoryHandle('Backups', { create: true });
    });
  };
  const launch = async () => {
    const c = await chromium.launchPersistentContext(PROFILE, { viewport: { width: 1500, height: 950 }, serviceWorkers: 'block' });
    await setupContext(c);
    for (const pg of c.pages()) await pg.close();
    return c;
  };
  let ctx = await launch();
  const errs = [];
  const check = (cond, msg) => console.log((cond ? 'PASS ' : 'FAIL ') + msg);
  const watch = (pg) => {
    pg.on('pageerror', e => errs.push('PAGEERROR: ' + e.message));
    pg.on('console', m => { if (m.type() === 'error') errs.push('console: ' + m.text()); });
    pg.on('dialog', d => d.accept().catch(() => {}));
    return pg;
  };
  let p = watch(await ctx.newPage());
  const URL = 'http://localhost:8766/app.html';
  await p.goto(URL); await p.waitForFunction(() => window.__lfBooted === true, null, { timeout: 20000 });

  const settle = () => p.evaluate(async () => { await (store.saveInFlight || Promise.resolve()); await (store.backupInFlight || Promise.resolve()); await new Promise(r => setTimeout(r, 50)); await (store.backupInFlight || Promise.resolve()); });
  const fileInfo = () => p.evaluate(async () => { const f = await (await (await navigator.storage.getDirectory()).getFileHandle('shared.sqlite')).getFile(); return { mod: f.lastModified, size: f.size }; });
  // Another computer saves the file with a different opening balance
  const otherComputerSaves = (balance) => p.evaluate(async (bal) => {
    await new Promise(r => setTimeout(r, 30)); // a later modification time
    const h = await (await navigator.storage.getDirectory()).getFileHandle('shared.sqlite');
    const db = new store.SQL.Database(new Uint8Array(await (await h.getFile()).arrayBuffer()));
    db.run('UPDATE projects SET opening_balance = ?', [bal]);
    const w = await h.createWritable(); await w.write(db.export()); await w.close(); db.close();
  }, balance);

  // ---- Linked data file ----
  await p.evaluate(() => linkDiskFile()); await settle();
  await p.evaluate(async () => { state.initialOpeningBalance = 1111; await saveState(); }); await settle();
  check(await p.evaluate(() => disk.status === 'connected'), 'data file linked');

  await otherComputerSaves(7777);
  await p.evaluate(() => checkDiskFileForChanges()); await settle();
  let r = await p.evaluate(() => ({ bal: state.initialOpeningBalance, status: disk.status, toast: document.body.innerText.includes('Loaded the latest data from') }));
  check(r.bal === 7777 && r.status === 'connected' && r.toast, `a change saved on another computer is loaded automatically (${r.bal})`);
  const safety = await p.evaluate(async () => (await idbGet(SAFETY_COPY_KEY))?.reason || '');
  check(/before loading the newer/.test(safety), 'the copy it replaced is kept as a safety copy');

  // No ping-pong: loading must not rewrite the file
  const f1 = await fileInfo();
  await p.evaluate(() => checkDiskFileForChanges()); await settle();
  await p.evaluate(async () => { await persistSQLiteDatabase(); }); await settle();
  const f2 = await fileInfo();
  check(f1.mod === f2.mod && f1.size === f2.size, 'after loading, an unchanged app does not rewrite the file (no back-and-forth between computers)');

  // Coming back to the window triggers the check
  await otherComputerSaves(8888);
  await p.evaluate(() => window.dispatchEvent(new Event('focus'))); await p.waitForTimeout(400); await settle();
  check(await p.evaluate(() => state.initialOpeningBalance) === 8888, 'switching back to LedgerFlow loads the newer file');

  // Both changed: never overwrite, ask instead
  await otherComputerSaves(9999);
  await p.evaluate(async () => { state.initialOpeningBalance = 1234; await saveState(); }); await settle();
  r = await p.evaluate(() => ({ status: disk.status, open: document.getElementById('diskConflictModal')?.open || !document.getElementById('diskConflictModal')?.classList.contains('hidden') }));
  const fileBal = await p.evaluate(async () => { const h = await (await navigator.storage.getDirectory()).getFileHandle('shared.sqlite'); const db = new store.SQL.Database(new Uint8Array(await (await h.getFile()).arrayBuffer())); const v = db.exec('SELECT opening_balance FROM projects')[0].values[0][0]; db.close(); return v; });
  check(r.status === 'conflict' && r.open && fileBal === 9999, 'when both copies changed, the file is not overwritten and you are asked which to keep');
  await p.evaluate(() => resolveDiskConflict('app')); await settle();
  check(await p.evaluate(() => disk.status === 'connected' && state.initialOpeningBalance === 1234), 'keeping the app copy resumes saving');

  // ---- Backup folder ----
  await p.evaluate(() => chooseBackupFolder()); await settle();
  const listing = () => p.evaluate(async () => {
    const dir = await (await navigator.storage.getDirectory()).getDirectoryHandle('Backups');
    const names = []; for await (const [n] of dir.entries()) names.push(n);
    const lf = names.includes('LedgerFlow-change-log.csv') ? await (await dir.getFileHandle('LedgerFlow-change-log.csv')).getFile() : null;
    const log = lf ? await lf.text() : '';
    const bom = lf ? [...new Uint8Array(await lf.slice(0, 3).arrayBuffer())].join(',') === '239,187,191' : false;
    return { bom, backups: names.filter(n => /^LedgerFlow-backup-.*\.sqlite$/.test(n)).sort(), log };
  });
  let L = await listing();
  check(L.backups.length === 1 && L.bom && /^Log ID,Date and time,User,Project,Action/.test(L.log), 'choosing a folder writes a first dated copy and the change log with headings (UTF-8 marker for Excel)');
  // Copies are named to the second; a second save in the same second replaces that copy.
  await p.waitForTimeout(1100);

  await p.evaluate(async () => { logAudit({ txRef: 'TX-AAA' }, 'CREATE', '', 'DRAFT', 10, 'First test entry'); state.initialOpeningBalance = 2000; await saveState(); });
  await settle(); await p.waitForTimeout(1100);
  await p.evaluate(async () => { logAudit({ txRef: 'TX-BBB' }, 'STATUS', 'DRAFT', 'APPROVED', 20, 'Second, with "quotes", and commas'); state.initialOpeningBalance = 3000; await saveState(); });
  await settle();
  L = await listing();
  check(L.backups.length === 3, `every change adds a dated copy (${L.backups.length})`);
  check(/TX-AAA/.test(L.log) && /"Second, with ""quotes"", and commas"/.test(L.log), 'the change log gets one row per change, quoted for Excel');
  const lastCopy = await p.evaluate(async () => {
    const dir = await (await navigator.storage.getDirectory()).getDirectoryHandle('Backups');
    const names = []; for await (const [n] of dir.entries()) if (n.endsWith('.sqlite')) names.push(n);
    names.sort();
    const db = new store.SQL.Database(new Uint8Array(await (await (await dir.getFileHandle(names[names.length - 1])).getFile()).arrayBuffer()));
    const v = db.exec('SELECT opening_balance FROM projects')[0].values[0][0]; db.close(); return v;
  });
  check(lastCopy === 3000, 'the newest copy holds the latest data');

  // A save with nothing new adds no copy; log rows are never duplicated
  await p.evaluate(async () => { await persistSQLiteDatabase(); }); await settle();
  await p.evaluate(async () => { await persistSQLiteDatabase(); }); await settle();
  L = await listing();
  const ids = L.log.split(/\r?\n/).slice(1).filter(Boolean).map(l => l.split(',')[0]);
  check(L.backups.length === 3 && ids.length === new Set(ids).size && ids.length >= 2, `no copy without a change, and no duplicate log rows (${ids.length} rows)`);

  // Keep the newest N
  await p.evaluate(async () => {
    const dir = await (await navigator.storage.getDirectory()).getDirectoryHandle('Backups');
    for (let i = 0; i < 25; i++) { const h = await dir.getFileHandle(`LedgerFlow-backup-2020-01-${String(i + 1).padStart(2, '0')}_10-00-00.sqlite`, { create: true }); const w = await h.createWritable(); await w.write('old'); await w.close(); }
    await setBackupKeep('20');
  });
  await settle();
  L = await listing();
  check(L.backups.length === 20 && L.backups[L.backups.length - 1] > 'LedgerFlow-backup-2021' && !L.backups.includes('LedgerFlow-backup-2020-01-01_10-00-00.sqlite'), `only the newest 20 copies are kept, oldest removed first (${L.backups.length})`);

  // UI and restart
  await p.evaluate(() => openBackupModal()); await p.waitForTimeout(200);
  const ui = await p.textContent('#backupFolderStatus');
  check(/Backing up to/.test(ui) && /Backups/.test(ui) && await p.inputValue('#backupKeepSelect') === '20', `Data & backup shows the folder and the number kept (${ui.trim().slice(0, 60)}…)`);
  await p.screenshot({ path: require('./paths.cjs').OUT + '/backup-folder.png', fullPage: true });
  // Restart: let every save finish, then open LedgerFlow again. If the test
  // browser shuts down on the way, start it again on the same saved data.
  await settle(); await p.waitForTimeout(300); await settle();
  const boot = async () => { await p.goto(URL); await p.waitForFunction(() => window.__lfBooted === true, null, { timeout: 30000 }); };
  try {
    await p.close({ runBeforeUnload: false });
    p = watch(await ctx.newPage()); await boot();
  } catch (e) {
    if (!/closed|crash/i.test(e.message)) throw e;
    console.log('note: test browser shut down on restart; started it again with the same saved data');
    try { await ctx.close(); } catch (e2) { /* already gone */ }
    ctx = await launch();
    p = watch(await ctx.newPage()); await boot();
  }
  r = await p.evaluate(() => backupFolderStatus());
  check(r.status === 'connected' && r.keep === 20, 'after a restart the backup folder and setting are remembered');
  await p.evaluate(async () => { logAudit({ txRef: 'TX-CCC' }, 'CREATE', '', 'DRAFT', 5, 'After restart'); state.initialOpeningBalance = 4000; await saveState(); });
  await settle();
  L = await listing();
  const ids2 = L.log.split(/\r?\n/).slice(1).filter(Boolean).map(l => l.split(',')[0]);
  check(/TX-CCC/.test(L.log) && ids2.length === new Set(ids2).size, 'after a restart new changes are logged without repeating earlier rows');

  // Stop
  await p.evaluate(() => stopBackupFolder()); await settle();
  const before = (await listing()).backups.length;
  await p.evaluate(async () => { state.initialOpeningBalance = 5000; await saveState(); }); await settle();
  check((await listing()).backups.length === before && await p.evaluate(() => backupFolderStatus().status === 'none'), 'stopping backups keeps the copies and writes no more');

  // Wording: no "double-click the .html file" requirement left
  const html = fs.readFileSync(APP, 'utf8');
  check(!/opened by double-clicking the \.html file|open LedgerFlow by double-clicking the \.html file/.test(html), 'messages no longer say file saving needs the double-clicked .html file');

  check(errs.length === 0, 'no page errors' + (errs.length ? ': ' + errs.slice(0, 3).join(' | ') : ''));
  await ctx.close();
})();
