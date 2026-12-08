/**
 * Company branding in the header and printouts.
 */

import { store } from '../core/store.js';
import { escapeHTML } from '../ui/header-menu.js';

// ---------------- Company branding ----------------
function applyCompanyBranding() {
  const c = store.appSettings.company;
  const display = c.tradingName || c.companyName;
  const title = document.getElementById('brandTitle');
  if (title) title.textContent = display || 'LedgerFlow';
  const sub = document.getElementById('brandSubtitle');
  if (sub) sub.textContent = display
    ? [c.tradingName && c.companyName && c.tradingName !== c.companyName ? c.companyName : '', c.regNumber ? `Reg ${c.regNumber}` : '', c.taxId ? `Tax ${c.taxId}` : ''].filter(Boolean).join(' • ') || 'LedgerFlow Treasury'
    : 'Multi-Project Cashflow Projection, 2-Level COA & Strict Overdraft Protection';
  const logo = document.getElementById('brandLogo');
  const icon = document.getElementById('brandIcon');
  if (logo && icon) {
    if (c.logoDataUrl) { logo.src = c.logoDataUrl; logo.classList.remove('hidden'); icon.classList.add('hidden'); }
    else { logo.removeAttribute('src'); logo.classList.add('hidden'); icon.classList.remove('hidden'); }
  }
  const lockName = document.getElementById('lockCompanyName');
  if (lockName) lockName.textContent = display || 'LedgerFlow';
  const lockLogo = document.getElementById('lockLogo');
  if (lockLogo) {
    if (c.logoDataUrl) { lockLogo.src = c.logoDataUrl; lockLogo.classList.remove('hidden'); }
    else lockLogo.classList.add('hidden');
  }
  document.title = display ? `${display} — LedgerFlow` : document.title;
}

function companyPrintHeaderHTML() {
  const c = store.appSettings.company;
  const name = c.companyName || c.tradingName || 'LedgerFlow Treasury';
  const lines = [
    c.tradingName && c.companyName && c.tradingName !== c.companyName ? `Trading as ${c.tradingName}` : '',
    [c.regNumber ? `Reg. No. ${c.regNumber}` : '', c.taxId ? `Tax ID ${c.taxId}` : ''].filter(Boolean).join(' • '),
    c.address,
    [c.phone, c.email].filter(Boolean).join(' • ')
  ].filter(Boolean);
  return `
    <div style="display:flex;gap:12px;align-items:center">
      ${c.logoDataUrl ? `<img src="${c.logoDataUrl}" alt="" style="height:48px;max-width:140px;object-fit:contain" />` : ''}
      <div>
        <div style="font-size:16px;font-weight:700">${escapeHTML(name)}</div>
        ${lines.map(l => `<div style="font-size:11px;color:#475569;white-space:pre-line">${escapeHTML(l)}</div>`).join('')}
      </div>
    </div>`;
}

export {
  applyCompanyBranding,
  companyPrintHeaderHTML
};
