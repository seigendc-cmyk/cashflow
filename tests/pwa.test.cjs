// Installable web app: manifest, icons, service worker and offline start
// when served over http(s); unchanged when opened as a file.
const http = require('http');
const fs = require('fs');
const path = require('path');
const { chromium } = require('playwright');
const { APP } = require('./paths.cjs');

const DIST = path.dirname(APP);
let swUpdate = ''; // set to simulate a new upload of the app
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
      if (swUpdate && file.endsWith('sw.js')) { res.end(fs.readFileSync(file, 'utf8').replace(/const VERSION = '([0-9a-f]+)'/, `const VERSION = '$1${swUpdate}'`)); return; }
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
  check(man.scope === './' && man.id === './' && man.theme_color === '#18181b' && man.background_color === '#ffffff' && man.short_name === 'LedgerFlow', 'manifest: scope, id, theme and background colours, short name');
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
  await p.evaluate(() => { const e = new Event('beforeinstallprompt'); e.prompt = () => { window.__prompted = true; }; e.userChoice = Promise.resolve({ outcome: 'dismissed' }); window.dispatchEvent(e); });
  check(await p.isVisible('#installAppBtn'), 'install button appears when the browser offers installation');
  await p.click('#installAppBtn'); await p.waitForTimeout(200);
  check(await p.evaluate(() => window.__prompted === true) && await p.isHidden('#installAppBtn'), 'install button shows the browser install prompt');

  // Dismissing the browser prompt leaves no permanent button behind
  await p.evaluate(() => { const e = new Event('beforeinstallprompt'); e.prompt = async () => {}; e.userChoice = Promise.resolve({ outcome: 'dismissed' }); window.dispatchEvent(e); });
  await p.click('#installAppBtn'); await p.waitForTimeout(150);
  check(await p.isHidden('#installAppBtn'), 'after the prompt is dismissed the button goes until the browser offers again');
  // appinstalled hides it and later offers are ignored this session
  await p.evaluate(() => { const e = new Event('beforeinstallprompt'); e.prompt = async () => {}; e.userChoice = Promise.resolve({ outcome: 'accepted' }); window.dispatchEvent(e); });
  check(await p.isVisible('#installAppBtn'), 'a new browser offer shows the button again');
  await p.evaluate(() => window.dispatchEvent(new Event('appinstalled'))); await p.waitForTimeout(100);
  check(await p.isHidden('#installAppBtn'), 'appinstalled hides the button immediately');
  await p.evaluate(() => { const e = new Event('beforeinstallprompt'); e.prompt = async () => {}; window.dispatchEvent(e); });
  check(await p.isHidden('#installAppBtn'), 'once installed, later offers in this tab are ignored');

  // Fresh browser tab: full app, no install button without an offer
  const t = await ctx.newPage();
  await t.goto(base); await t.waitForFunction(() => window.__lfBooted === true, null, { timeout: 20000 });
  const tab = await t.evaluate(() => ({ s: pwaStatus(), mode: document.documentElement.dataset.displayMode, nav: document.querySelectorAll('nav a, nav button, aside button').length }));
  check(!tab.s.standalone && tab.mode === 'browser' && !tab.s.installButtonVisible, 'fresh browser tab: browser mode, no install button until offered');
  await t.evaluate(() => openReportsModal('PNL')); await t.waitForTimeout(200);
  check(await t.isVisible('#reportContentContainer') && tab.nav > 5, 'browser tab keeps full functionality (navigation, reports)');
  await t.close();

  // Installed window (display-mode: standalone)
  // Stands in for Chrome's app window: display-mode queries report the mode set
  // by __setDisplayMode and fire 'change' like the real ones. (This Chromium's
  // DevTools cannot emulate display-mode.)
  const w = await ctx.newPage();
  await w.addInitScript(() => {
    let mode = 'standalone';
    const lists = [];
    const real = window.matchMedia.bind(window);
    window.matchMedia = (q) => {
      const m = /\(display-mode:\s*([a-z-]+)\)/.exec(q);
      if (!m || q.includes(',')) return real(q);
      const target = new EventTarget();
      const mql = Object.assign(target, { media: q, onchange: null, addListener: (f) => target.addEventListener('change', f), removeListener: (f) => target.removeEventListener('change', f) });
      Object.defineProperty(mql, 'matches', { get: () => m[1] === mode });
      lists.push(mql);
      return mql;
    };
    window.__setDisplayMode = (v) => { mode = v; document.documentElement.dataset.fakeMode = v; for (const l of lists) l.dispatchEvent(new Event('change')); };
  });
  const wc = { send: (_m, { features }) => w.evaluate(v => window.__setDisplayMode(v), features[0].value) };
  await w.goto(base); await w.waitForFunction(() => window.__lfBooted === true, null, { timeout: 20000 });
  check(await w.evaluate(() => matchMedia('(display-mode: standalone)').matches && pwaStatus().standalone && document.documentElement.dataset.displayMode === 'standalone'), 'installed window: standalone mode detected');
  await w.evaluate(() => { const e = new Event('beforeinstallprompt'); e.prompt = async () => {}; window.dispatchEvent(e); });
  check(await w.isHidden('#installAppBtn'), 'installed window: no install button even if the browser fires an offer');
  await w.evaluate(() => document.getElementById('installAppBtn').classList.remove('hidden'));
  check(await w.isHidden('#installAppBtn'), 'installed window: the stylesheet keeps the button hidden as a safeguard (html[data-display-mode=standalone])');
  await w.evaluate(() => document.getElementById('installAppBtn').classList.add('hidden'));
  const chromeBits = await w.evaluate(() => {
    const txt = document.body.innerText;
    const clickable = [...document.querySelectorAll('button, a, [role="button"]')].map(el => (el.textContent + ' ' + (el.title || '') + ' ' + (el.getAttribute('aria-label') || '')).toLowerCase());
    return {
      openInChrome: /open in (chrome|browser)/i.test(txt) || clickable.some(c => /open in (chrome|browser)/.test(c)),
      extension: clickable.some(c => /extension|add-on|chrome web store/.test(c)),
      backForward: [...document.querySelectorAll('[onclick]')].some(el => /history\.(back|forward|go)|location\.reload/.test(el.getAttribute('onclick')))
    };
  });
  check(!chromeBits.openInChrome && !chromeBits.extension && !chromeBits.backForward, 'installed window: no Open in Chrome, extension or browser navigation controls in the app ' + JSON.stringify(chromeBits));
  await w.reload(); await w.waitForFunction(() => window.__lfBooted === true, null, { timeout: 20000 });
  check(await w.evaluate(() => pwaStatus().standalone) && await w.isHidden('#installAppBtn'), 'installed window after refresh: still standalone, no install button');

  // Switching display mode while open (tab -> app window)
  await wc.send('Emulation.setEmulatedMedia', { features: [{ name: 'display-mode', value: 'browser' }] });
  await w.waitForTimeout(100);
  await w.evaluate(() => { const e = new Event('beforeinstallprompt'); e.prompt = async () => {}; window.dispatchEvent(e); });
  check(await w.isVisible('#installAppBtn'), 'back in a browser tab the browser offer shows the button');
  await wc.send('Emulation.setEmulatedMedia', { features: [{ name: 'display-mode', value: 'standalone' }] });
  await w.waitForTimeout(150);
  check(await w.isHidden('#installAppBtn') && await w.evaluate(() => document.documentElement.dataset.displayMode === 'standalone'), 'display-mode change to standalone hides the button at once');

  // App update: a new service worker takes over; installed window stays clean and keeps its data
  const before = await w.evaluate(async () => (await caches.keys()).find(k => k.startsWith('ledgerflow-')));
  await w.evaluate(async () => { state.initialOpeningBalance = 2468; await saveState(); });
  swUpdate = 'u2';
  await w.evaluate(async () => { const r = await navigator.serviceWorker.getRegistration(); await r.update(); });
  for (let i = 0; i < 60 && !(await w.evaluate(async () => (await caches.keys()).some(k => k.endsWith('u2')))); i++) await w.waitForTimeout(250);
  for (let i = 0; i < 60 && !(await w.evaluate(async () => (await navigator.serviceWorker.getRegistration())?.active?.scriptURL && !(await navigator.serviceWorker.getRegistration()).waiting && !(await navigator.serviceWorker.getRegistration()).installing)); i++) await w.waitForTimeout(250);
  await w.reload(); await w.waitForFunction(() => window.__lfBooted === true, null, { timeout: 20000 });
  const after = await w.evaluate(async () => ({ keys: (await caches.keys()).filter(k => k.startsWith('ledgerflow-')), bal: state.initialOpeningBalance }));
  check(after.keys.length === 1 && after.keys[0].endsWith('u2') && after.keys[0] !== before, `after an update the new version's cache replaces the old (${before} -> ${after.keys[0]})`);
  check(after.bal === 2468 && await w.isHidden('#installAppBtn') && await w.evaluate(() => pwaStatus().standalone), 'after an update: data kept, still standalone, no install button');
  await w.close();

  // Opened as a file: no manifest, no service worker
  const f = await ctx.newPage();
  await f.goto('file://' + APP); await f.waitForFunction(() => window.__lfBooted === true, null, { timeout: 20000 });
  const fileMode = await f.evaluate(() => ({ manifest: !!document.querySelector('link[rel="manifest"]'), sw: !!navigator.serviceWorker?.controller }));
  check(!fileMode.manifest && !fileMode.sw, 'opened as a file: no manifest or service worker (the file works offline already)');

  check(errs.length === 0, 'no page errors' + (errs.length ? ': ' + errs.slice(0, 3).join(' | ') : ''));
  await b.close();
  server.close();
})();
