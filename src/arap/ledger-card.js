/**
 * Ledger card: every invoice, payment, credit and refund of one customer or
 * supplier with a running balance, and the same as a printable statement.
 */
import { store } from '../core/store.js';
import { ageBandDefs, currentAgeBands } from '../core/age-bands.js';
import { escapeHTML, formatCurrency } from '../core/format.js';
import { getDefaultPrintProfile, printProfileCSS } from '../printing/print-profiles.js';
import { companyPrintHeaderHTML } from '../settings/branding.js';
import { showNotice, todayISO } from '../transactions/lifecycle.js';
import { openDialog } from '../ui/dialogs.js';
import { ledgerCardData } from './credit-engine.js';

const TYPE_LABELS = {
  DEBTOR: { INVOICE: 'Invoice', PAYMENT: 'Payment received', ON_ACCOUNT: 'Money on account', APPLIED: 'Credit applied', REFUND: 'Credit refunded', OPENING: 'Opening balance' },
  CREDITOR: { INVOICE: 'Bill', PAYMENT: 'Payment made', ON_ACCOUNT: 'Advance paid', APPLIED: 'Advance applied', REFUND: 'Refund received', OPENING: 'Opening balance' }
};

const dataNow = () => ({ parties: store.state.parties || [], arapItems: store.state.arapItems || [], partyCredits: store.state.partyCredits || [], entries: store.state.entries || [] });

function cardFor(partyId, from, to) {
  return ledgerCardData(partyId, dataNow(), { from, to: to || todayISO(), ageEnds: currentAgeBands() });
}

function balanceWords(kind, bal) {
  if (Math.abs(bal) < 0.005) return 'Settled';
  if (kind === 'CREDITOR') return bal > 0 ? `You owe ${formatCurrency(bal)}` : `In credit with them ${formatCurrency(-bal)}`;
  return bal > 0 ? `Owes you ${formatCurrency(bal)}` : `In credit ${formatCurrency(-bal)}`;
}

const money = n => (Math.abs(n) < 0.005 ? '' : formatCurrency(n));

function agedTableHTML(card) {
  return `
    <table class="data-table text-xs">
      <thead><tr>${card.aged.map(a => `<th scope="col" class="text-right" data-band="${a.key}">${escapeHTML(a.label)}</th>`).join('')}</tr></thead>
      <tbody><tr>${card.aged.map(a => `<td class="text-right font-mono">${formatCurrency(a.amount)}</td>`).join('')}</tr></tbody>
    </table>`;
}

function openLedgerCard(partyId) {
  const party = (store.state.parties || []).find(p => p.id === partyId);
  if (!party) return;
  store.ledgerCardPartyId = partyId;
  document.getElementById('lcFrom').value = '';
  document.getElementById('lcTo').value = todayISO();
  renderLedgerCard();
  openDialog('ledgerCardDialog', { initialFocus: '#lcFrom' });
}

function renderLedgerCard() {
  const dlg = document.getElementById('ledgerCardDialog');
  const partyId = store.ledgerCardPartyId;
  const party = (store.state.parties || []).find(p => p.id === partyId);
  if (!dlg || !party) return;
  const from = document.getElementById('lcFrom').value;
  const to = document.getElementById('lcTo').value || todayISO();
  const card = cardFor(partyId, from, to);
  const labels = TYPE_LABELS[party.kind] || TYPE_LABELS.DEBTOR;
  const accName = new Map(store.state.accounts.map(a => [a.id, `${a.code} — ${a.name}`]));
  document.getElementById('lcHeader').innerHTML = `
    <h2 id="lcTitle" class="dialog-title">${escapeHTML(party.name)} <span class="text-zinc-400 font-normal">· ${party.kind === 'CREDITOR' ? 'supplier' : 'customer'} ledger card</span></h2>
    <p class="dialog-desc">${[party.phone, party.email, party.address].filter(Boolean).map(escapeHTML).join(' · ') || 'No contact details yet.'}</p>`;
  const rows = [];
  if (from) rows.push(`<tr data-line-type="OPENING" data-balance="${card.opening}" class="bg-zinc-50"><td class="font-mono">${escapeHTML(from)}</td><td colspan="5" class="font-semibold">Opening balance</td><td class="text-right font-mono font-semibold">${formatCurrency(card.opening)}</td><td></td></tr>`);
  for (const l of card.lines) {
    const canDelete = l.creditId && (l.type === 'ON_ACCOUNT' || l.type === 'REFUND');
    rows.push(`
      <tr data-line-type="${l.type}" data-balance="${l.balance}" class="${l.muted ? 'text-zinc-400' : ''}">
        <td class="font-mono whitespace-nowrap">${escapeHTML(l.date)}</td>
        <td>${escapeHTML(labels[l.type] || l.type)}</td>
        <td class="font-mono">${escapeHTML(l.reference || '')}</td>
        <td class="text-xs">${l.accountId ? escapeHTML(accName.get(l.accountId) || '') : ''}${l.notes ? `<div class="${l.muted ? '' : 'text-zinc-500'}">${escapeHTML(l.notes)}</div>` : ''}</td>
        <td class="text-right font-mono">${money(l.debit)}</td>
        <td class="text-right font-mono">${money(l.credit)}</td>
        <td class="text-right font-mono font-semibold">${formatCurrency(l.balance)}</td>
        <td class="text-right">${canDelete ? `<button type="button" class="btn btn-ghost btn-xs" onclick="deleteCreditMovement('${l.creditId}')" aria-label="Delete this line">Delete</button>` : ''}</td>
      </tr>`);
  }
  if (!rows.length) rows.push('<tr><td colspan="8" class="px-4 py-6 text-center text-zinc-400">Nothing in this period.</td></tr>');
  document.getElementById('lcBody').innerHTML = rows.join('');
  document.getElementById('lcFooter').innerHTML = `
    <div class="flex flex-wrap gap-x-6 gap-y-1 text-sm">
      <div><span class="text-zinc-500">Closing balance:</span> <strong>${balanceWords(party.kind, card.closing)}</strong></div>
      <div><span class="text-zinc-500">Credit held:</span> <strong class="font-mono">${formatCurrency(card.creditHeld)}</strong></div>
    </div>
    <div class="overflow-x-auto scroll-thin"><p class="text-2xs text-zinc-500 mb-1">Open ${party.kind === 'CREDITOR' ? 'bills' : 'invoices'} by days past due, as at ${escapeHTML(to)}</p>${agedTableHTML(card)}</div>`;
  const refund = document.getElementById('lcRefundBtn');
  refund.disabled = card.creditHeld <= 0.005 && (store.state.partyCredits || []).every(c => c.partyId !== partyId || c.type !== 'RECEIPT');
  refund.textContent = party.kind === 'CREDITOR' ? 'Record refund' : 'Refund credit';
}

function refundFromLedgerCard() {
  const party = (store.state.parties || []).find(p => p.id === store.ledgerCardPartyId);
  if (party && typeof window.openCreditDialog === 'function') window.openCreditDialog('REFUND', party.kind, party.id);
}

/** The statement sent to the customer or supplier: no accounts, no notes. */
function ledgerCardStatementHTML(partyId, from, to) {
  const party = (store.state.parties || []).find(p => p.id === partyId);
  if (!party) return '';
  const end = to || todayISO();
  const card = cardFor(partyId, from, end);
  const labels = TYPE_LABELS[party.kind] || TYPE_LABELS.DEBTOR;
  const cell = 'padding:4px 6px;border-bottom:1px solid #e4e4e7';
  const right = cell + ';text-align:right;font-family:monospace';
  const rows = [];
  if (from) rows.push(`<tr><td style="${cell}">${escapeHTML(from)}</td><td style="${cell}" colspan="4"><b>Opening balance</b></td><td style="${right}"><b>${formatCurrency(card.opening)}</b></td></tr>`);
  for (const l of card.lines) {
    const desc = l.type === 'APPLIED' ? `${labels.APPLIED} ${formatCurrency(l.amount)}` : labels[l.type];
    rows.push(`<tr style="${l.muted ? 'color:#a1a1aa' : ''}"><td style="${cell}">${escapeHTML(l.date)}</td><td style="${cell}">${escapeHTML(desc)}</td><td style="${cell}">${escapeHTML(l.reference || '')}</td><td style="${right}">${money(l.debit)}</td><td style="${right}">${money(l.credit)}</td><td style="${right}">${formatCurrency(l.balance)}</td></tr>`);
  }
  const aged = card.aged.map(a => `<td style="${right}"><div style="font-size:10px;color:#71717a;font-family:sans-serif">${escapeHTML(a.label)}</div>${formatCurrency(a.amount)}</td>`).join('');
  return `
    <div class="statement">
      <div style="display:flex;justify-content:space-between;gap:16px;margin-bottom:12px">
        <div>
          <div style="font-size:18px;font-weight:700">Statement</div>
          <div style="font-size:13px;font-weight:600;margin-top:6px">${escapeHTML(party.name)}</div>
          ${[party.address, party.phone, party.email].filter(Boolean).map(l => `<div style="font-size:11px;color:#475569">${escapeHTML(l)}</div>`).join('')}
        </div>
        <div style="font-size:11px;color:#475569;text-align:right">
          <div>Statement date: ${escapeHTML(end)}</div>
          <div>Period: ${from ? escapeHTML(from) : 'from the start'} to ${escapeHTML(end)}</div>
        </div>
      </div>
      <table style="width:100%;border-collapse:collapse;font-size:12px">
        <thead><tr style="text-align:left;color:#52525b"><th style="${cell}">Date</th><th style="${cell}">Item</th><th style="${cell}">Reference</th><th style="${cell};text-align:right">Debit</th><th style="${cell};text-align:right">Credit</th><th style="${cell};text-align:right">Balance</th></tr></thead>
        <tbody>${rows.join('')}</tbody>
      </table>
      <div style="margin-top:12px;font-size:13px"><b>${balanceWords(party.kind, card.closing)}</b>${card.creditHeld > 0.005 ? ` · Credit held: ${formatCurrency(card.creditHeld)}` : ''}</div>
      <table style="width:100%;border-collapse:collapse;font-size:12px;margin-top:8px"><tr>${aged}</tr></table>
    </div>`;
}

function printPartyStatement() {
  const partyId = store.ledgerCardPartyId;
  const party = (store.state.parties || []).find(p => p.id === partyId);
  if (!party) return;
  const content = ledgerCardStatementHTML(partyId, document.getElementById('lcFrom').value, document.getElementById('lcTo').value);
  const profile = getDefaultPrintProfile();
  const win = window.open('', '_blank', 'width=900,height=800');
  if (!win) {
    showNotice('The print window was blocked. Allow pop-ups for this page and try again.', 'error');
    return;
  }
  win.document.write(`<!DOCTYPE html><html><head><title>Statement — ${escapeHTML(party.name)}</title>
    <style>body{font-family:system-ui,-apple-system,'Segoe UI',sans-serif;color:#18181b;padding:32px}${printProfileCSS(profile)}</style></head>
    <body>
      <div style="margin-bottom:16px;padding-bottom:12px;border-bottom:1px solid #d4d4d8">${companyPrintHeaderHTML()}</div>
      ${content}
      ${store.appSettings.printing.footerNote ? `<div style="margin-top:24px;padding-top:6px;border-top:1px solid #e4e4e7;font-size:10px;color:#71717a">${escapeHTML(store.appSettings.printing.footerNote)}</div>` : ''}
      <script>window.onload = function() { setTimeout(function() { window.print(); }, 400); };<\/script>
    </body></html>`);
  win.document.close();
}

export { ledgerCardStatementHTML, openLedgerCard, printPartyStatement, refundFromLedgerCard, renderLedgerCard };
