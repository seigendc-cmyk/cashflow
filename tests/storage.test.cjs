const { chromium } = require('playwright');
const fs = require('fs');
const { APP, LEGACY, OUT: S, NM } = require('./paths.cjs');
const NEW = APP;

(async () => {
  // A profile folder on disk keeps IndexedDB, localStorage and the
  // origin-private files, so the browser can be restarted mid-test.
  const path = require('path');
  const PROFILE = path.join(S, 'storage-profile');
  fs.rmSync(PROFILE, { recursive: true, force: true });
  const setupContext = async (c) => {
    await c.route('**/*', r => {
      const u = r.request().url();
      if (u.includes('sql-wasm.js')) return r.fulfill({ body: fs.readFileSync(NM + '/sql.js/dist/sql-wasm.js'), contentType: 'application/javascript' });
      if (u.endsWith('sql-wasm.wasm')) return r.fulfill({ body: fs.readFileSync(NM + '/sql.js/dist/sql-wasm.wasm'), contentType: 'application/wasm' });
      if (u.includes('tailwindcss')) return r.fulfill({ body: '', contentType: 'application/javascript' });
      // This suite is about storage, not the installable app: no manifest or service worker here.
      if (u.startsWith('http://localhost') && /\/(sw\.js|manifest\.webmanifest|icons\/)/.test(u)) return r.fulfill({ status: 404, body: '' });
      if (u.startsWith('http://localhost')) return r.fulfill({ body: fs.readFileSync(NEW), contentType: 'text/html' });
      if (u.startsWith('file:') || u.startsWith('data:')) return r.continue();
      return r.fulfill({ body: '', contentType: 'application/javascript' });
    });
    // Fake pickers backed by the origin-private file system (real file handles).
    await c.addInitScript(() => {
      const pick = async () => (await navigator.storage.getDirectory()).getFileHandle(localStorage.getItem('__pickName') || 'LedgerFlow-data.sqlite', { create: true });
      window.showSaveFilePicker = async () => pick();
      window.showOpenFilePicker = async () => [await pick()];
      if (localStorage.getItem('__denyPerm') === '1') {
        const proto = Object.getPrototypeOf(Object.getPrototypeOf(FileSystemFileHandle.prototype)) || FileSystemHandle.prototype;
        FileSystemHandle.prototype.queryPermission = async () => 'prompt';
        FileSystemHandle.prototype.requestPermission = async () => { localStorage.setItem('__denyPerm', '0'); return 'granted'; };
      }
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
  let p;
  const openPage = async () => {
    p = await ctx.newPage();
    p.on('pageerror', e => errs.push('PAGEERROR: ' + e.message));
    p.on('console', m => { if (m.type() === 'error') errs.push('console: ' + m.text()); });
    p.on('dialog', d => d.accept());
  };
  await openPage();
  const URL = 'http://localhost:8765/cashflow_manager.html';
  // Restart the app. Some Windows builds of the test browser close the tab,
  // or shut down entirely, during a reload. Reopening on the same profile is
  // the same as restarting the app, so carry on.
  const restart = async (wait) => {
    try {
      await p.reload(); await p.waitForTimeout(wait);
    } catch (e) {
      if (!/closed|crash/i.test(e.message)) throw e;
      try {
        await openPage();
        console.log('note: test browser closed the tab on reload; reopened the app in a new tab');
      } catch (e2) {
        // The whole browser went down: start it again on the same profile.
        console.log('note: test browser shut down on reload; restarted it with the same saved data');
        try { await ctx.close(); } catch (e3) { /* already gone */ }
        ctx = await launch();
        await openPage();
      }
      await p.goto(URL); await p.waitForTimeout(wait);
    }
  };
  await p.goto(URL); await p.waitForTimeout(2000);

  const readFile = () => p.evaluate(async () => {
    const root = await navigator.storage.getDirectory();
    try { const f = await (await root.getFileHandle(localStorage.getItem('__pickName') || 'LedgerFlow-data.sqlite')).getFile(); return { size: f.size, crc: crc32(new Uint8Array(await f.arrayBuffer())) }; } catch (e) { return null; }
  });
  const slots = () => p.evaluate(async () => {
    const a = await idbGet('slot_A'), bb = await idbGet('slot_B');
    return { a: a && a.seq, b: bb && bb.seq, lastSlotIndex, saveSeq };
  });
  const addEntry = (id, amount) => p.evaluate(async ([id, amount]) => {
    const per = generatePeriods();
    state.entries.push(normalizeEntry({ id, projectId: state.activeProjectId, accountId: state.accounts.find(a => a.type === 'IN' && a.parentId).id, date: per[1].startStr, periodKey: per[1].startStr, amount, status: 'FORECAST' }));
    await saveState(); renderApp();
  }, [id, amount]);
  const hasEntry = id => p.evaluate(id => state.entries.some(e => e.id === id), id);

  // 1. Two slots alternate, newest seq wins
  await addEntry('t1', 100);
  await addEntry('t2', 200);
  let s = await slots();
  check(s.a && s.b && Math.abs(s.a - s.b) === 1, `slots A and B both written and alternate (A=${s.a}, B=${s.b})`);
  check(await p.evaluate(async () => !(await idbGet('primary_ledger_db_v2'))), 'old single-copy save removed once both slots exist');

  // 2. Damage the newest slot -> reload loads the previous save
  await p.evaluate(async () => {
    const key = lastSlotIndex === 0 ? 'slot_A' : 'slot_B';
    const rec = await idbGet(key);
    rec.bytes = rec.bytes.slice(); rec.bytes[5000 % rec.bytes.length] ^= 0xff; rec.bytes[200] ^= 0xff;
    await idbPut(key, rec);
    localStorage.removeItem('ledgerflow_sqlite_v3'); // force use of slots only
  });
  await restart(2000);
  const rep = await p.evaluate(() => storageLoadReport);
  check(rep.usedOlderCopy && await hasEntry('t1') && !(await hasEntry('t2')), `damaged newest copy skipped, previous save loaded (${rep.source})`);
  const notice = await p.locator('#appNotice').textContent();
  check(/newest save was damaged/.test(notice), 'user is told the previous save was loaded');
  await addEntry('t3', 300);
  s = await slots();
  check(await p.evaluate(async () => { const x = await idbGet(lastSlotIndex === 0 ? 'slot_A' : 'slot_B'); return crc32(x.bytes) === x.crc; }), 'next save overwrites the damaged slot with a good copy');

  // 3. Link a disk file
  check(!(await p.isVisible('#diskStatusChip')), 'no file chip before linking');
  await p.click('[data-nav="data"]'); await p.waitForTimeout(200);
  await p.click('#diskLinkBtn'); await p.waitForTimeout(800);
  let f = await readFile();
  let appCrc = await p.evaluate(() => crc32(db.export()));
  check(f && f.crc === appCrc, 'linking writes the current data to the file');
  check(await p.evaluate(() => disk.status) === 'connected' && await p.isVisible('#diskStatusChip'), 'status chip shows the file is connected');
  await p.screenshot({ path: S + '/disk_panel.png' });
  await p.evaluate(() => closeBackupModal());
  await addEntry('t4', 400);
  f = await readFile(); appCrc = await p.evaluate(() => crc32(db.export()));
  check(f.crc === appCrc, 'every change is written to the file');

  // 4. Reload, permission still granted, file unchanged -> reconnects silently
  await addEntry('t5', 500);
  await restart(2200);
  check(await p.evaluate(() => disk.status) === 'connected' && await p.isHidden('#diskConflictModal'), 'after restart the unchanged file reconnects without questions');
  await addEntry('t6', 600);
  f = await readFile(); appCrc = await p.evaluate(() => crc32(db.export()));
  check(f.crc === appCrc, 'saving to the file continues after restart');

  // 5. Browser data wiped (like the power-cut case) -> open file restores everything
  await p.evaluate(async () => {
    for (const k of ['slot_A', 'slot_B', 'disk_file_link', 'replaced_copy']) await idbDelete(k);
    localStorage.removeItem('ledgerflow_sqlite_v3');
  });
  await restart(2000);
  check(!(await hasEntry('t6')), 'with browser data wiped the app starts empty');
  await p.click('[data-nav="data"]'); await p.waitForTimeout(200);
  await p.click('#diskOpenBtn'); await p.waitForTimeout(1000);
  check(await hasEntry('t1') && await hasEntry('t6') && await p.evaluate(() => disk.status) === 'connected', 'opening the data file brings back all data and resumes saving to it');
  check(await p.isVisible('#safetyCopyRow'), 'the replaced (empty) copy is kept and downloadable');
  await p.evaluate(() => closeBackupModal());

  // 6. File changed elsewhere (another PC) while this app had nothing new -> loaded automatically
  const otherPcWrites = (sql) => p.evaluate(async (q) => {
    const probe = new SQL.Database(new Uint8Array(await (await disk.handle.getFile()).arrayBuffer()));
    probe.run(q);
    const bytes = probe.export(); probe.close();
    await new Promise(r => setTimeout(r, 30));
    const w = await disk.handle.createWritable(); await w.write(bytes); await w.close();
  }, sql);
  await otherPcWrites(`INSERT INTO projects (id, name, description, opening_balance, period_type, start_date, num_periods, liquidity_mode, currency, created_at) VALUES ('p_other','From other PC','',0,'MONTH','2026-01-01',12,'OPEN_PLUS_REALISED','USD','x')`);
  const otherCrc = (await readFile()).crc;
  await restart(2200);
  check(await p.isHidden('#diskConflictModal') && await p.evaluate(() => disk.status === 'connected' && state.projects.some(x => x.id === 'p_other')), 'a file saved on another computer (no changes here) is loaded at start-up without questions');
  check((await readFile()).crc === otherCrc, 'loading it does not rewrite the file');

  // 6b. Both changed -> conflict chooser, nothing overwritten
  await otherPcWrites(`UPDATE projects SET name = 'Renamed on other PC' WHERE id = 'p_other'`);
  const otherCrc2 = (await readFile()).crc;
  await addEntry('t7', 700).catch(() => {});
  await p.waitForTimeout(500);
  check(await p.isVisible('#diskConflictModal') && await p.evaluate(() => disk.status) === 'conflict', 'when both this app and the file changed, the "which copy" chooser opens');
  await p.screenshot({ path: S + '/disk_conflict.png' });
  check((await readFile()).crc === otherCrc2, 'while undecided the file is not overwritten');
  await p.click('#diskUseFileBtn'); await p.waitForTimeout(800);
  check(await p.evaluate(() => state.projects.some(x => x.name === 'Renamed on other PC')) && await p.evaluate(() => disk.status) === 'connected', '"Use the file on disk" loads it and resumes saving');

  // 7. Conflict -> keep app copy overwrites file
  await otherPcWrites(`DELETE FROM projects WHERE id='p_other'`);
  await addEntry('t7b', 710).catch(() => {});
  await p.waitForTimeout(500);
  await p.click("text=Keep the app's copy"); await p.waitForTimeout(800);
  f = await readFile(); appCrc = await p.evaluate(() => crc32(db.export()));
  check(f.crc === appCrc && await p.evaluate(() => state.projects.some(x => x.id === 'p_other')), '"Keep the app\'s copy" overwrites the file with the app data');

  // 8. Permission needs re-granting after restart -> banner + Reconnect
  await p.evaluate(() => localStorage.setItem('__denyPerm', '1'));
  await restart(2200);
  const bannerVis = await p.isVisible('#diskFileBanner');
  check(bannerVis && await p.evaluate(() => disk.status) === 'needs-permission', 'when Chrome asks again, a Reconnect banner appears');
  await p.screenshot({ path: S + '/disk_reconnect.png' });
  const before = (await readFile()).crc;
  await addEntry('t8', 800);
  check((await readFile()).crc === before, 'no file writes until reconnected');
  await p.click('#diskFileBanner >> text=Reconnect'); await p.waitForTimeout(800);
  f = await readFile(); appCrc = await p.evaluate(() => crc32(db.export()));
  check(f.crc === appCrc && await p.isHidden('#diskFileBanner'), 'Reconnect writes the latest data and the banner disappears');

  // 9. Burst of saves is serialised (no overlapping writes, last state wins)
  await p.evaluate(async () => {
    const per = generatePeriods(); const acc = state.accounts.find(a => a.type === 'IN' && a.parentId).id;
    const ps = [];
    for (let i = 0; i < 8; i++) { state.entries.push(normalizeEntry({ id: 'burst' + i, projectId: state.activeProjectId, accountId: acc, date: per[0].startStr, periodKey: per[0].startStr, amount: 10 + i, status: 'FORECAST' })); ps.push(saveState()); }
    await Promise.all(ps);
  });
  await p.waitForTimeout(500);
  f = await readFile(); appCrc = await p.evaluate(() => crc32(db.export()));
  check(f.crc === appCrc, 'rapid changes: file ends with the latest data');
  await restart(2200);
  check(await hasEntry('burst7'), 'rapid changes survive a restart');

  // 10. Unlink
  await p.click('[data-nav="data"]'); await p.waitForTimeout(200);
  await p.click('#diskUnlinkBtn'); await p.waitForTimeout(300);
  check(await p.evaluate(async () => disk.status === 'none' && !(await idbGet('disk_file_link'))) && await p.isHidden('#diskStatusChip'), 'unlinking stops saving to the file');

  console.log(errs.length ? errs.join('\n') : 'no page errors');
  await ctx.close();
})();
