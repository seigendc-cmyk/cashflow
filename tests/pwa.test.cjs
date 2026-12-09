// Installable web app: manifest, icons, service worker and offline start
// when served over http(s); unchanged when opened as a file.
const http = require('http');
const fs = require('fs');
const path = require('path');
const { chromium } = require('playwright');
const { APP } = require('./paths.cjs');

const DIST = path.dirname(APP);
const TYPES = { '.html': 'text/html', '.js': 'text/javascript', '.webmanifest': 'application/manifest+json', '.png': 'image/png' };

function serve() {
  return new Promise(resolve => {
    const server = http.createServer((req, res) => {
      let p = decodeURIComponent(new URL(req.url, 'http://x').pathname);
      // Behave like Cloudflare Pages: /index.html and *.html redirect to pretty URLs.
      if (p.endsWith('/index.html')) { res.writeHead(308, { Location: p.slice(0, -'index.html'.length) }); res.end(); return; }
      if (p.endsWith('.html')) { res.writeHead(308, { Location: p.slice(0, -5) }); res.end(); return; }
      if (p.endsWith('/')) p += 'index.html';
      else if (!path.extname(p) && fs.existsSync(path.join(DIST, p + '.html'))) p += '.html';
      const file = path.join(DIST, path.normalize(p).replace(/^([/\\])+/, ''));
      if (!file.startsWith(DIST) || !fs.existsSync(file) || fs.statSync(file).isDirectory()) { res.writeHead(404); res.end('not found'); return; }
      res.writeHead(200, { 'Content-Type': TYPES[path.extname(file)] || 'application/octet-stream', 'Cache-Control': 'no-cache' });
      fs.createReadStream(file).pipe(res);
    });
    server.listen(0, '127.0.0.1', () => resolve(server));
  });
}

(async () => {
  const check = (cond, msg) => console.log((cond ? 'PASS ' : 'FAIL ') + msg);
  const server = await serve();
  const base = `http://localhost:${server.address().port}/`;
  const b = await chromium.launch();
  const ctx = await b.newContext({ viewport: { width: 1300, height: 900 } });
  const p = await ctx.newPage();
  const errs = [];
  p.on('pageerror', e => errs.push('PAGEERROR: ' + e.message));
  p.on('console', m => { if (m.type() === 'error') errs.push('console: ' + m.text()); });

  await p.goto(base); await p.waitForFunction(() => window.__lfBooted === true, null, { timeout: 20000 });
  const head = await p.evaluate(() => ({
    manifest: document.querySelector('link[rel="manifest"]')?.getAttribute('href'),
    apple: !!document.querySelector('link[rel="apple-touch-icon"]'),
    theme: document.querySelector('meta[name="theme-color"]')?.content
  }));
  check(head.manifest === 'manifest.webmanifest' && head.apple && head.theme === '#18181b', 'served over http: manifest, touch icon and theme colour are linked');

  const man = await (await p.request.get(base + 'manifest.webmanifest')).json();
  check(man.display === 'standalone' && man.start_url === './' && man.icons.some(i => i.sizes === '512x512' && i.purpose === 'maskable'), 'manifest: standalone, starts at the app, has a maskable 512 icon');
  for (const i of man.icons) {
    const r = await p.request.get(base + i.src);
    check(r.ok() && r.headers()['content-type'] === 'image/png', `icon ${i.src} is served`);
  }
  const sw = await (await p.request.get(base + 'sw.js')).text();
  check(fs.existsSync(path.join(DIST, '_headers')) && /\/sw\.js\s+Cache-Control: no-cache/.test(fs.readFileSync(path.join(DIST, '_headers'), 'utf8')), 'Cloudflare _headers file is in dist and keeps sw.js uncached');
  check(!sw.includes('__LEDGERFLOW_BUILD__') && /const VERSION = '[0-9a-f]{12}'/.test(sw), 'service worker is stamped with the build id');

  // Service worker takes control; Chrome's own installability check passes
  await p.evaluate(() => navigator.serviceWorker.ready);
  await p.reload(); await p.waitForFunction(() => window.__lfBooted === true, null, { timeout: 20000 });
  check(await p.evaluate(() => !!navigator.serviceWorker.controller), 'service worker controls the page');
  const cdp = await ctx.newCDPSession(p);
  const inst = await cdp.send('Page.getInstallabilityErrors');
  check(inst.installabilityErrors.length === 0, 'Chrome reports the app as installable' + (inst.installabilityErrors.length ? ': ' + JSON.stringify(inst.installabilityErrors) : ''));
  const st = await p.evaluate(() => pwaStatus());
  check(st.webHosted && st.serviceWorker, 'pwaStatus reports web-hosted with offline support');

  // Data entered online is still there offline
  await p.evaluate(async () => { state.initialOpeningBalance = 4321; await saveState(); });
  await ctx.setOffline(true);
  await p.reload(); await p.waitForFunction(() => window.__lfBooted === true, null, { timeout: 20000 });
  check(await p.evaluate(() => state.initialOpeningBalance) === 4321, 'offline: the app opens from the cache with its data');
  check(await p.isVisible('#gridContainer, #dashboardModal, main'), 'offline: the dashboard renders');
  // Pretty-URL redirects (as on Cloudflare Pages) still open offline
  await ctx.setOffline(false);
  await p.goto(base + 'index.html'); await p.waitForFunction(() => window.__lfBooted === true, null, { timeout: 20000 });
  await ctx.setOffline(true);
  await p.goto(base); await p.waitForFunction(() => window.__lfBooted === true, null, { timeout: 20000 });
  check(p.url().split('#')[0] === base, 'offline after a redirected visit: the app still opens (' + p.url() + ' vs ' + base + ')');
  await ctx.setOffline(false);

  // Install button: hidden until the browser offers installation
  check(await p.isHidden('#installAppBtn'), 'install button is hidden until the browser offers it');
  await p.evaluate(() => { const e = new Event('beforeinstallprompt'); e.prompt = () => { window.__prompted = true; }; e.userChoice = Promise.resolve({ outcome: 'accepted' }); window.dispatchEvent(e); });
  check(await p.isVisible('#installAppBtn'), 'install button appears when the browser offers installation');
  await p.click('#installAppBtn'); await p.waitForTimeout(200);
  check(await p.evaluate(() => window.__prompted === true) && await p.isHidden('#installAppBtn'), 'install button shows the browser install prompt');

  // Opened as a file: no manifest, no service worker
  const f = await ctx.newPage();
  await f.goto('file://' + APP); await f.waitForFunction(() => window.__lfBooted === true, null, { timeout: 20000 });
  const fileMode = await f.evaluate(() => ({ manifest: !!document.querySelector('link[rel="manifest"]'), sw: !!navigator.serviceWorker?.controller }));
  check(!fileMode.manifest && !fileMode.sw, 'opened as a file: no manifest or service worker (the file works offline already)');

  check(errs.length === 0, 'no page errors' + (errs.length ? ': ' + errs.slice(0, 3).join(' | ') : ''));
  await b.close();
  server.close();
})();
