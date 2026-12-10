// The old address cashflow.pages.dev sends people to ledgerflow.seigencl.com,
// keeping the page they asked for. Preview links and other addresses stay put.
const fs = require('fs');
const { chromium } = require('playwright');
const { APP, NM } = require('./paths.cjs');

(async () => {
  const b = await chromium.launch();
  const ctx = await b.newContext({ serviceWorkers: 'block' });
  await ctx.route('**/*', r => {
    const u = r.request().url();
    if (u.includes('sql-wasm.js')) return r.fulfill({ body: fs.readFileSync(NM + '/sql.js/dist/sql-wasm.js'), contentType: 'application/javascript' });
    if (u.endsWith('sql-wasm.wasm')) return r.fulfill({ body: fs.readFileSync(NM + '/sql.js/dist/sql-wasm.wasm'), contentType: 'application/wasm' });
    if (/\/(sw\.js|manifest\.webmanifest|icons\/)/.test(u)) return r.fulfill({ status: 404, body: '' });
    if (/^https:\/\/ledgerflow\.seigencl\.com\//.test(u)) return r.fulfill({ body: '<!doctype html><title>new address</title><p>new</p>', contentType: 'text/html' });
    if (/^(https:\/\/([a-z0-9-]+\.)?cashflow\.pages\.dev|http:\/\/localhost)/.test(u)) return r.fulfill({ body: fs.readFileSync(APP), contentType: 'text/html' });
    return r.fulfill({ body: '', contentType: 'application/javascript' });
  });
  const check = (cond, msg) => console.log((cond ? 'PASS ' : 'FAIL ') + msg);
  const p = await ctx.newPage();

  await p.goto('https://cashflow.pages.dev/cashflow_manager.html?x=1#reports');
  await p.waitForURL(/ledgerflow\.seigencl\.com/, { timeout: 10000 }).catch(() => {});
  check(p.url() === 'https://ledgerflow.seigencl.com/cashflow_manager.html?x=1#reports', `the old address opens the new one, same page (${p.url()})`);

  await p.goto('https://cashflow.pages.dev/');
  await p.waitForURL(/ledgerflow\.seigencl\.com/, { timeout: 10000 }).catch(() => {});
  check(p.url() === 'https://ledgerflow.seigencl.com/', 'the old home page opens the new home page');

  for (const u of ['https://3f9a2c1b.cashflow.pages.dev/', 'http://localhost:8767/app.html']) {
    await p.goto(u);
    const booted = await p.waitForFunction(() => window.__lfBooted === true, null, { timeout: 20000 }).then(() => true, () => false);
    check(booted && new URL(p.url()).host === new URL(u).host, `${new URL(u).host} is not redirected and LedgerFlow starts`);
  }
  await b.close();
})();
