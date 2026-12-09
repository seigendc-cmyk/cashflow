/**
 * Installable web app (PWA).
 *
 * When LedgerFlow is served over https (for example from Cloudflare Pages)
 * it links its manifest and registers a service worker, so the browser
 * offers to install it and it opens offline. Opened as a file (file://)
 * nothing changes: the single file already works offline.
 *
 * Data never leaves the device: each browser/device keeps its own copy.
 */
import { showNotice } from '../transactions/lifecycle.js';

let deferredPrompt = null;

function isWebHosted() {
  return location.protocol === 'https:' || location.protocol === 'http:';
}

function addHeadLink(rel, href, extra = {}) {
  if (document.querySelector(`link[rel="${rel}"]`)) return;
  const link = document.createElement('link');
  link.rel = rel;
  link.href = href;
  for (const [k, v] of Object.entries(extra)) link.setAttribute(k, v);
  document.head.appendChild(link);
}

// Display modes in which LedgerFlow runs as an installed app, not a browser tab.
const APP_MODES = ['standalone', 'fullscreen', 'window-controls-overlay'];
let installedThisSession = false;

function isStandalone() {
  if (window.navigator.standalone === true) return true; // iPhone / iPad home-screen app
  return APP_MODES.some(m => window.matchMedia?.(`(display-mode: ${m})`).matches);
}

// The install button shows only when the browser has offered installation
// (beforeinstallprompt), the app is in an ordinary tab and was not just installed.
function canOfferInstall() {
  return !!deferredPrompt && !isStandalone() && !installedThisSession;
}

function updateInstallUI() {
  const standalone = isStandalone();
  document.documentElement.dataset.displayMode = standalone ? 'standalone' : 'browser';
  if (standalone) deferredPrompt = null;
  const btn = document.getElementById('installAppBtn');
  if (btn) btn.classList.toggle('hidden', !canOfferInstall());
}

function initPWA() {
  updateInstallUI();
  // Follow switches between tab and app window (e.g. "Open in app").
  for (const m of APP_MODES) {
    const mq = window.matchMedia?.(`(display-mode: ${m})`);
    if (mq?.addEventListener) mq.addEventListener('change', updateInstallUI);
  }
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', updateInstallUI, { once: true });
  if (!isWebHosted()) return;
  addHeadLink('manifest', 'manifest.webmanifest');
  addHeadLink('icon', 'icons/favicon-32.png', { type: 'image/png' });
  addHeadLink('apple-touch-icon', 'icons/apple-touch-icon.png');

  window.addEventListener('beforeinstallprompt', (e) => {
    e.preventDefault();
    deferredPrompt = isStandalone() || installedThisSession ? null : e;
    updateInstallUI();
  });
  window.addEventListener('appinstalled', () => {
    installedThisSession = true;
    deferredPrompt = null;
    updateInstallUI();
    if (!isStandalone()) showNotice('LedgerFlow is installed. Open it from your Start menu, desktop or home screen.', 'success');
  });

  // The dev server changes files constantly; caching them would get in the way.
  if (import.meta.env.DEV) return;
  if ('serviceWorker' in navigator && window.isSecureContext) {
    navigator.serviceWorker.register('./sw.js').catch(err => console.warn('Offline support unavailable:', err?.message || err));
  }
}

async function installApp() {
  // Only reachable from the install button, which shows only when installation is available.
  if (!canOfferInstall()) { updateInstallUI(); return; }
  const prompt = deferredPrompt;
  deferredPrompt = null; // a prompt can be shown once; the browser offers a new one later if dismissed
  updateInstallUI();
  try {
    await prompt.prompt();
    const choice = await prompt.userChoice;
    if (choice?.outcome === 'accepted') installedThisSession = true;
  } catch { /* dismissed or not allowed */ }
  updateInstallUI();
}

function pwaStatus() {
  return {
    webHosted: isWebHosted(),
    standalone: isStandalone(),
    canPrompt: canOfferInstall(),
    installButtonVisible: !document.getElementById('installAppBtn')?.classList.contains('hidden'),
    serviceWorker: !!navigator.serviceWorker?.controller
  };
}

export { initPWA, installApp, pwaStatus };
