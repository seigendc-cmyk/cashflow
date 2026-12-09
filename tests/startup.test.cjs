// Start-up: the app reports a failed start instead of showing a blank page.
const { chromium } = require('playwright');
const path = require('path');
const { APP } = require('./paths.cjs');

(async () => {
  const b = await chromium.launch();
  const check = (cond, msg) => console.log((cond ? 'PASS ' : 'FAIL ') + msg);
  const errs = [];

  // 1. Built app starts and keeps developer-tool keys blocked
  let p = await b.newPage();
  p.on('pageerror', e => errs.push('PAGEERROR: ' + e.message));
  await p.goto('file://' + APP); await p.waitForTimeout(1800);
  check(await p.evaluate(() => window.__lfBooted === true), 'built app signals a successful start');
  check(!(await p.$('#bootFailure')), 'no start-up failure panel on a normal start');
  check(await p.evaluate(() => { const e = new KeyboardEvent('keydown', { key: 'F12', cancelable: true, bubbles: true }); document.body.dispatchEvent(e); return e.defaultPrevented; }), 'F12 stays blocked in the built app');

  // 2. Start-up failure: the panel explains it, with copyable details
  p = await b.newPage();
  await p.goto('file://' + APP); await p.waitForTimeout(500);
  await p.evaluate(() => { window.__lfBooted = false; window.__lfBootFailed(new Error('Simulated: SQLite engine did not load')); });
  check(await p.isVisible('#bootFailure') && /did not start/.test(await p.textContent('#bootFailure')), 'a failed start shows "LedgerFlow did not start"');
  check(/Simulated: SQLite engine did not load/.test(await p.inputValue('#bootFailureDetails')), 'the error is listed in a copyable box');

  // 3. Opening the source index.html directly explains what to do
  p = await b.newPage();
  await p.goto('file://' + path.resolve(__dirname, '..', 'index.html')); 
  await p.waitForSelector('#bootFailure', { timeout: 10000 }).catch(() => {});
  const txt = await p.textContent('#bootFailure').catch(() => '');
  check(/This is the source page/.test(txt) && /npm run dev/.test(txt) && /cashflow_manager\.html/.test(txt), 'opening the source index.html directly says to use npm run dev or the built file');

  console.log(errs.length ? errs.join('\n') : 'NO PAGE ERRORS');
  await b.close();
})();
