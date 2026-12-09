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

function isStandalone() {
  return window.matchMedia?.('(display-mode: standalone)').matches || window.navigator.standalone === true;
}

function setInstallButton(visible) {
  const btn = document.getElementById('installAppBtn');
  if (btn) btn.classList.toggle('hidden', !visible);
}

function initPWA() {
  if (!isWebHosted()) return;
  addHeadLink('manifest', 'manifest.webmanifest');
  addHeadLink('icon', 'icons/favicon-32.png', { type: 'image/png' });
  addHeadLink('apple-touch-icon', 'icons/apple-touch-icon.png');

  window.addEventListener('beforeinstallprompt', (e) => {
    e.preventDefault();
    deferredPrompt = e;
    setInstallButton(true);
  });
  window.addEventListener('appinstalled', () => {
    deferredPrompt = null;
    setInstallButton(false);
    showNotice('LedgerFlow is installed. Open it from your Start menu, desktop or home screen.', 'success');
  });

  // The dev server changes files constantly; caching them would get in the way.
  if (import.meta.env.DEV) return;
  if ('serviceWorker' in navigator && window.isSecureContext) {
    navigator.serviceWorker.register('./sw.js').catch(err => console.warn('Offline support unavailable:', err?.message || err));
  }
}

async function installApp() {
  if (!deferredPrompt) {
    showNotice(isStandalone()
      ? 'LedgerFlow is already running as an installed app.'
      : 'Use your browser menu to install: in Chrome or Edge choose "Install LedgerFlow"; on iPhone or iPad tap Share, then "Add to Home Screen".', 'info');
    return;
  }
  const prompt = deferredPrompt;
  deferredPrompt = null;
  setInstallButton(false);
  prompt.prompt();
  try { await prompt.userChoice; } catch { /* dismissed */ }
}

function pwaStatus() {
  return {
    webHosted: isWebHosted(),
    standalone: isStandalone(),
    canPrompt: !!deferredPrompt,
    serviceWorker: !!navigator.serviceWorker?.controller
  };
}

export { initPWA, installApp, pwaStatus };
