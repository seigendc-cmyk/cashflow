/**
 * CAPEX planner: tells when a capital purchase is safe to make, paid in cash
 * or on hire purchase, and records the asset and its payments in one step.
 *
 * "Safe" means: counting only paid, due and approved items (Actual +
 * committed, cash basis), closing cash stays at or above the project's
 * low-cash warning level in every period from the first payment onward,
 * and no period breaks the overdraft rule.
 */

import { store } from '../core/store.js';
import { formatISODate, generatePeriods, parseLocalDate } from '../core/dates.js';
import { renderApp } from '../dashboard/grid.js';
import { calculateProjection } from '../projection/engine.js';
import { normalizeView } from '../projection/views.js';
import { can } from '../staff/permissions.js';
import { getLowCashThreshold } from '../settings/defaults.js';
import { saveState, setSQLSetting } from '../storage/database.js';
import { persistSQLiteDatabase } from '../storage/persistence.js';
import { readJSONSetting } from '../settings/settings-store.js';
import { logAudit, normalizeEntry, round2, showNotice, todayISO } from '../transactions/lifecycle.js';
import { escapeHTML, formatCurrency } from '../core/format.js';
import { confirmDialog } from '../ui/dialogs.js';
import { capexAccountOptionsHTML, renderAssetRegister } from './fixed-assets.js';

const SAFETY_VIEW = { mode: 'COMMITTED', basis: 'CASH' };
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

store.capexPlan = null; // last evaluated plan, used by the accept buttons

// -------------------------------------------------------------------------
// Pure helpers
// -------------------------------------------------------------------------
function fmtDate(iso) {
  if (!iso) return '';
  const d = parseLocalDate(iso);
  return `${d.getDate()} ${MONTHS[d.getMonth()]} ${d.getFullYear()}`;
}

// Same day k months later; the 31st becomes the last day of a shorter month.
function addMonthsISO(iso, k) {
  const d = parseLocalDate(iso);
  const last = new Date(d.getFullYear(), d.getMonth() + k + 1, 0).getDate();
  return formatISODate(new Date(d.getFullYear(), d.getMonth() + k, Math.min(d.getDate(), last)));
}

/**
 * Hire-purchase schedule.
 * terms: { price, deposit, months, ratePct, rateType: 'FLAT'|'REDUCING', balloon, fees, startDate }
 * Returns { error } or { financed, rows: [{ n, date, capital, interest, fees, total, label }], totals }.
 * Row 0 is the deposit (and fees) on the start date.
 */
function hpSchedule(t) {
  const price = round2(Number(t.price) || 0);
  const deposit = round2(Number(t.deposit) || 0);
  const months = Math.round(Number(t.months) || 0);
  const rate = Math.max(0, Number(t.ratePct) || 0) / 100;
  const balloon = round2(Number(t.balloon) || 0);
  const fees = round2(Math.max(0, Number(t.fees) || 0));
  if (!(price > 0)) return { error: 'Enter the cash price.' };
  if (deposit < 0 || deposit > price) return { error: 'The deposit must be between 0 and the cash price.' };
  if (months < 1 || months > 120) return { error: 'The term must be between 1 and 120 months.' };
  const financed = round2(price - deposit);
  if (balloon < 0 || balloon > financed) return { error: `The balloon payment cannot be more than the amount financed (${formatCurrency(financed)}).` };
  if (!t.startDate) return { error: 'Choose a start date.' };

  const rows = [];
  if (deposit > 0 || fees > 0) {
    rows.push({ n: 0, date: t.startDate, capital: deposit, interest: 0, fees, total: round2(deposit + fees), label: 'Deposit' + (fees > 0 ? ' and fees' : '') });
  }
  const amortised = round2(financed - balloon);
  let capitalLeft = amortised;
  if (t.rateType === 'REDUCING') {
    const i = rate / 12;
    const pmt = i === 0
      ? amortised / months
      : (financed - balloon / Math.pow(1 + i, months)) * i / (1 - Math.pow(1 + i, -months));
    let balance = financed;
    for (let k = 1; k <= months; k++) {
      const interest = round2(balance * i);
      let capital = k === months ? capitalLeft : round2(Math.min(capitalLeft, pmt - interest));
      capitalLeft = round2(capitalLeft - capital);
      balance = round2(balance - capital);
      rows.push({ n: k, date: addMonthsISO(t.startDate, k), capital, interest, fees: 0, total: 0, label: `Instalment ${k} of ${months}` });
    }
  } else {
    const totalInterest = round2(financed * rate * months / 12);
    const capEach = round2(amortised / months);
    const intEach = round2(totalInterest / months);
    let interestLeft = totalInterest;
    for (let k = 1; k <= months; k++) {
      const capital = k === months ? capitalLeft : capEach;
      const interest = k === months ? interestLeft : intEach;
      capitalLeft = round2(capitalLeft - capital);
      interestLeft = round2(interestLeft - interest);
      rows.push({ n: k, date: addMonthsISO(t.startDate, k), capital, interest, fees: 0, total: 0, label: `Instalment ${k} of ${months}` });
    }
  }
  if (balloon > 0) {
    const last = rows[rows.length - 1];
    last.capital = round2(last.capital + balloon);
    last.label += ' + balloon';
  }
  for (const r of rows) r.total = round2(r.capital + r.interest + r.fees);
  const instalments = rows.filter(r => r.n > 0);
  const totals = {
    capital: round2(rows.reduce((s, r) => s + r.capital, 0)),
    interest: round2(rows.reduce((s, r) => s + r.interest, 0)),
    fees,
    total: round2(rows.reduce((s, r) => s + r.total, 0)),
    regular: instalments.length ? instalments[0].total : 0,
    lastDate: rows[rows.length - 1].date
  };
  return { financed, rows, totals };
}

// Payments in the cashflow for a plan: [{ date, accountId, amount, part: 'capital'|'cost', label }]
function planPayments(kind, plan, startDate) {
  if (kind === 'CASH') {
    return [{ date: startDate, accountId: plan.accountId, amount: plan.price, part: 'capital', label: 'Cash purchase' }];
  }
  const sch = hpSchedule({ ...plan.hp, price: plan.price, startDate });
  if (sch.error) return [];
  const out = [];
  for (const r of sch.rows) {
    if (r.capital > 0) out.push({ date: r.date, accountId: plan.accountId, amount: r.capital, part: 'capital', label: r.n === 0 ? 'HP deposit' : `HP ${r.label.toLowerCase()} — capital` });
    const cost = round2(r.interest + r.fees);
    if (cost > 0) out.push({ date: r.date, accountId: plan.financeAccountId, amount: cost, part: 'cost', label: r.n === 0 ? 'HP fees' : `HP ${r.label.toLowerCase()} — interest` });
  }
  return out;
}

function syntheticEntries(payments) {
  return payments.map((p, i) => normalizeEntry({
    id: `plan_${i}`, projectId: store.state.activeProjectId, accountId: p.accountId,
    periodIndex: 0, periodKey: p.date, date: p.date, amount: p.amount,
    note: p.label, rating: 3, isRecurring: 0, status: 'APPROVED', txRef: `PLAN-${i}`
  }));
}

/**
 * Checks a set of payments against the Actual + committed cash projection.
 * Returns { safe, lowest: { balance, period }, breach: summary|null, beyondHorizon, before }.
 */
function assessPayments(payments) {
  const view = normalizeView(SAFETY_VIEW);
  const opening = store.state.initialOpeningBalance;
  const mode = store.state.liquidityMode;
  const threshold = getLowCashThreshold();
  const sim = calculateProjection([...store.state.entries, ...syntheticEntries(payments)], opening, mode, view);
  const periods = sim.periods;
  const first = payments.reduce((m, p) => (!m || p.date < m ? p.date : m), '');
  const last = payments.reduce((m, p) => (!m || p.date > m ? p.date : m), '');
  const horizonStart = periods[0]?.startStr || '';
  const horizonEnd = periods[periods.length - 1]?.endStr || '';
  let fromIdx = periods.findIndex(p => first >= p.startStr && first <= p.endStr);
  if (first && first < horizonStart) fromIdx = 0;
  const outside = !first || fromIdx === -1;
  let lowest = null;
  let breach = null;
  if (!outside) {
    for (const s of sim.periodSummaries.slice(fromIdx)) {
      if (!lowest || s.closingBalance < lowest.balance) lowest = { balance: s.closingBalance, period: s.period };
      if (!breach && (s.closingBalance < threshold - 0.004 || s.isOverdraft)) breach = s;
    }
  }
  return {
    safe: !outside && !breach,
    outside,
    lowest,
    breach,
    threshold,
    beyondHorizon: !!(last && horizonEnd && last > horizonEnd),
    horizonEnd
  };
}

// Earliest start date on or after `from` at which the plan is safe.
function earliestSafeDate(kind, plan, from) {
  const periods = generatePeriods();
  const candidates = [from, ...periods.map(p => p.startStr).filter(d => d > from)];
  for (const d of candidates) {
    const pays = planPayments(kind, plan, d);
    if (!pays.length) return null;
    if (assessPayments(pays).safe) return d;
  }
  return null;
}

// -------------------------------------------------------------------------
// Form
// -------------------------------------------------------------------------
function financeAccountOptionsHTML(selectedId) {
  const subs = store.state.accounts.filter(a => a.type === 'OUT' && a.level === 2);
  const pick = selectedId || defaultFinanceAccountId();
  return subs.map(a => `<option value="${escapeHTML(a.id)}" ${a.id === pick ? 'selected' : ''}>${escapeHTML(a.code)} — ${escapeHTML(a.name)}</option>`).join('');
}

function defaultFinanceAccountId() {
  const subs = store.state.accounts.filter(a => a.type === 'OUT' && a.level === 2);
  return (subs.find(a => /interest|financ/i.test(a.name)) || subs.find(a => /bank/i.test(a.name)) || subs[0])?.id || '';
}

function val(id) { return document.getElementById(id)?.value ?? ''; }
function num(id) { return Number(val(id)) || 0; }

function readPlanForm() {
  const price = round2(num('cpPrice'));
  const depMode = val('cpDepositMode') === 'PCT' ? 'PCT' : 'AMOUNT';
  const depRaw = num('cpDeposit');
  const deposit = depMode === 'PCT' ? round2(price * depRaw / 100) : round2(depRaw);
  return {
    name: val('cpName').trim(),
    accountId: val('cpAccount'),
    price,
    date: val('cpDate') || todayISO(),
    lifeYears: num('cpLifeYears') || 5,
    residual: round2(num('cpResidual')),
    financeAccountId: val('cpFinanceAccount'),
    hp: {
      depositMode: depMode,
      depositInput: depRaw,
      deposit,
      months: Math.round(num('cpMonths')),
      ratePct: num('cpRate'),
      rateType: val('cpRateType') === 'REDUCING' ? 'REDUCING' : 'FLAT',
      balloon: round2(num('cpBalloon')),
      fees: round2(num('cpFees'))
    }
  };
}

function planFormHTML() {
  const today = todayISO();
  const cur = '<span data-currency-label>' + escapeHTML(store.state.currency || '') + '</span>';
  return `
    <div class="flex items-start justify-between gap-3">
      <div>
        <h2 id="capexPlannerTitle" class="card-title flex items-center gap-1.5">Plan a purchase <button type="button" class="help-q" data-help-page="capex-planner" aria-label="Help: when is it safe to buy" title="Help: when is it safe to buy">?</button></h2>
        <p class="hint mt-0.5">Finds the earliest date you can buy without closing cash dropping below your low-cash level, counting only paid, due and approved items. Forecasts are not relied on.</p>
      </div>
      <button type="button" onclick="closeCapexPlanner()" class="btn btn-ghost btn-sm shrink-0">Close</button>
    </div>
    <div class="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-12 gap-3">
      <div class="sm:col-span-2 lg:col-span-4">
        <label for="cpName" class="label">Asset name</label>
        <input id="cpName" type="text" placeholder="e.g. Delivery van" class="field" oninput="scheduleCapexPlanUpdate()" />
      </div>
      <div class="sm:col-span-2 lg:col-span-4">
        <label for="cpAccount" class="label">CAPEX account</label>
        <select id="cpAccount" class="field" onchange="scheduleCapexPlanUpdate()">${capexAccountOptionsHTML('')}</select>
      </div>
      <div class="lg:col-span-2">
        <label for="cpPrice" class="label">Cash price (${cur})</label>
        <input id="cpPrice" type="number" step="0.01" min="0" placeholder="0.00" class="field font-mono text-right" oninput="scheduleCapexPlanUpdate()" />
      </div>
      <div class="lg:col-span-2">
        <label for="cpDate" class="label">Buy on or after</label>
        <input id="cpDate" type="date" value="${today}" class="field font-mono" onchange="scheduleCapexPlanUpdate()" />
      </div>
      <div class="lg:col-span-2">
        <label for="cpLifeYears" class="label">Useful life (years)</label>
        <input id="cpLifeYears" type="number" step="0.5" min="0.5" max="100" value="5" class="field font-mono text-right" />
      </div>
      <div class="lg:col-span-2">
        <label for="cpResidual" class="label">Residual value</label>
        <input id="cpResidual" type="number" step="0.01" min="0" value="0" class="field font-mono text-right" />
      </div>
    </div>
    <fieldset class="border-t border-zinc-200 pt-3">
      <legend class="text-sm font-semibold text-zinc-900 pr-2">Hire purchase terms</legend>
      <div class="grid grid-cols-2 lg:grid-cols-12 gap-3 mt-2">
        <div class="col-span-2 lg:col-span-3">
          <label for="cpDeposit" class="label">Deposit</label>
          <div class="flex gap-2">
            <input id="cpDeposit" type="number" step="0.01" min="0" value="10" class="field font-mono text-right" oninput="scheduleCapexPlanUpdate()" />
            <select id="cpDepositMode" class="field w-28 shrink-0" aria-label="Deposit as" onchange="scheduleCapexPlanUpdate()">
              <option value="PCT" selected>%</option>
              <option value="AMOUNT">Amount</option>
            </select>
          </div>
        </div>
        <div class="lg:col-span-2">
          <label for="cpMonths" class="label">Term (months)</label>
          <input id="cpMonths" type="number" step="1" min="1" max="120" value="24" class="field font-mono text-right" oninput="scheduleCapexPlanUpdate()" />
        </div>
        <div class="lg:col-span-2">
          <label for="cpRate" class="label">Interest (% a year)</label>
          <input id="cpRate" type="number" step="0.01" min="0" value="15" class="field font-mono text-right" oninput="scheduleCapexPlanUpdate()" />
        </div>
        <div class="col-span-2 lg:col-span-2">
          <label for="cpRateType" class="label">Rate type</label>
          <select id="cpRateType" class="field" onchange="scheduleCapexPlanUpdate()">
            <option value="FLAT">Flat rate</option>
            <option value="REDUCING">Reducing balance</option>
          </select>
        </div>
        <div class="lg:col-span-3">
          <label for="cpBalloon" class="label">Balloon / final payment</label>
          <input id="cpBalloon" type="number" step="0.01" min="0" value="0" class="field font-mono text-right" oninput="scheduleCapexPlanUpdate()" />
        </div>
        <div class="lg:col-span-3">
          <label for="cpFees" class="label">Fees (paid with deposit)</label>
          <input id="cpFees" type="number" step="0.01" min="0" value="0" class="field font-mono text-right" oninput="scheduleCapexPlanUpdate()" />
        </div>
        <div class="col-span-2 lg:col-span-5">
          <label for="cpFinanceAccount" class="label">Interest and fees account (OpEx)</label>
          <select id="cpFinanceAccount" class="field" onchange="scheduleCapexPlanUpdate()">${financeAccountOptionsHTML('')}</select>
          ${store.state.accounts.some(a => a.type === 'OUT' && a.level === 2 && /interest|financ/i.test(a.name)) ? '' : '<p class="hint mt-1">Tip: add a “Finance costs” OpEx account in the chart of accounts to keep HP interest separate.</p>'}
        </div>
      </div>
    </fieldset>
    <div id="capexPlanResult" aria-live="polite"></div>`;
}

// -------------------------------------------------------------------------
// Evaluation and rendering
// -------------------------------------------------------------------------
function evaluatePlan(plan = readPlanForm()) {
  if (!plan.accountId) return { plan, error: 'Add a CAPEX account in the chart of accounts first.' };
  if (!(plan.price > 0)) return { plan, error: '' };
  const hp = hpSchedule({ ...plan.hp, price: plan.price, startDate: plan.date });
  const hpError = hp.error || (!plan.financeAccountId && (hp.totals?.interest > 0 || plan.hp.fees > 0) ? 'Add an OpEx account for HP interest and fees.' : '');
  const option = (kind) => {
    const pays = planPayments(kind, plan, plan.date);
    const now = assessPayments(pays);
    const earliest = now.safe ? plan.date : earliestSafeDate(kind, plan, plan.date);
    const at = earliest && earliest !== plan.date ? assessPayments(planPayments(kind, plan, earliest)) : now;
    return { kind, now, earliest, at };
  };
  const cash = option('CASH');
  const hire = hpError ? null : option('HP');
  return { plan, hp: hpError ? null : hp, hpError, cash, hire };
}

function verdictHTML(opt, plan) {
  const { now, earliest, at } = opt;
  if (now.outside) {
    return `<p class="text-sm text-zinc-700">The date is outside the projection (${escapeHTML(fmtDate(generatePeriods()[0]?.startStr))} to ${escapeHTML(fmtDate(now.horizonEnd))}). Extend the horizon on the dashboard to check it.</p>`;
  }
  const lowest = at.lowest ? `Lowest closing cash ${formatCurrency(at.lowest.balance)} in ${escapeHTML(at.lowest.period.label)}.` : '';
  if (now.safe) {
    return `<p class="text-sm"><span class="font-semibold text-emerald-700">Safe on ${escapeHTML(fmtDate(plan.date))}.</span> ${lowest}</p>`;
  }
  const why = now.breach.isOverdraft
    ? `it overdraws ${escapeHTML(now.breach.period.label)} by ${formatCurrency(now.breach.shortfall)}`
    : `closing cash falls to ${formatCurrency(now.breach.closingBalance)} in ${escapeHTML(now.breach.period.label)}, below your low-cash level of ${formatCurrency(now.threshold)}`;
  const when = earliest
    ? `<span class="font-semibold text-zinc-900">Earliest safe date: ${escapeHTML(fmtDate(earliest))}.</span> ${lowest} <button type="button" class="btn-link" onclick="useCapexPlanDate('${earliest}')">Use this date</button>`
    : `<span class="font-semibold text-zinc-900">No safe date in the projection.</span> You would need about ${formatCurrency(round2(Math.max(0, now.threshold - (now.lowest?.balance ?? now.breach.closingBalance))))} more cash, or a later horizon.`;
  return `<p class="text-sm"><span class="font-semibold text-rose-700">Not safe on ${escapeHTML(fmtDate(plan.date))}:</span> ${why}.</p><p class="text-sm mt-1">${when}</p>`;
}

function scheduleTableHTML(hp) {
  const rows = hp.rows.map(r => `
    <tr class="border-t border-zinc-100">
      <td class="px-3 py-1.5 font-mono whitespace-nowrap">${escapeHTML(r.date)}</td>
      <td class="px-3 py-1.5">${escapeHTML(r.label)}</td>
      <td class="px-3 py-1.5 text-right font-mono">${formatCurrency(r.capital)}</td>
      <td class="px-3 py-1.5 text-right font-mono">${formatCurrency(round2(r.interest + r.fees))}</td>
      <td class="px-3 py-1.5 text-right font-mono font-semibold">${formatCurrency(r.total)}</td>
    </tr>`).join('');
  return `
    <details class="mt-2">
      <summary class="text-sm text-zinc-700 cursor-pointer">Payment schedule (${hp.rows.length} payments)</summary>
      <div class="max-h-72 overflow-y-auto scroll-thin mt-2 border border-zinc-200 rounded-lg">
        <table class="w-full text-xs" id="capexPlanSchedule">
          <thead class="bg-zinc-50 text-zinc-600 sticky top-0"><tr>
            <th class="px-3 py-1.5 text-left">Date</th><th class="px-3 py-1.5 text-left">Payment</th>
            <th class="px-3 py-1.5 text-right">Capital</th><th class="px-3 py-1.5 text-right">Interest / fees</th><th class="px-3 py-1.5 text-right">Total</th>
          </tr></thead>
          <tbody>${rows}</tbody>
          <tfoot class="bg-zinc-50 font-semibold"><tr class="border-t border-zinc-200">
            <td class="px-3 py-1.5" colspan="2">Total</td>
            <td class="px-3 py-1.5 text-right font-mono">${formatCurrency(hp.totals.capital)}</td>
            <td class="px-3 py-1.5 text-right font-mono">${formatCurrency(round2(hp.totals.interest + hp.totals.fees))}</td>
            <td class="px-3 py-1.5 text-right font-mono">${formatCurrency(hp.totals.total)}</td>
          </tr></tfoot>
        </table>
      </div>
    </details>`;
}

function recommendationText(r) {
  const c = r.cash, h = r.hire;
  if (!h) return c.now.safe ? 'Paying cash is safe on the date you chose.' : c.earliest ? `Paying cash is safe from ${fmtDate(c.earliest)}.` : 'Paying cash is not safe within the projection.';
  const extra = round2(r.hp.totals.total - r.plan.price);
  if (c.now.safe) return `Paying cash is safe now and saves ${formatCurrency(extra)} compared with hire purchase.`;
  if (h.now.safe) return `Hire purchase lets you buy now; paying cash would have to wait${c.earliest ? ' until ' + fmtDate(c.earliest) : ' beyond the projection'}. Hire purchase costs ${formatCurrency(extra)} more in total.`;
  if (c.earliest && h.earliest) {
    return h.earliest < c.earliest
      ? `Hire purchase is safe sooner (${fmtDate(h.earliest)}) than paying cash (${fmtDate(c.earliest)}), but costs ${formatCurrency(extra)} more.`
      : `Paying cash is safe from ${fmtDate(c.earliest)}, no later than hire purchase (${fmtDate(h.earliest)}), and saves ${formatCurrency(extra)}.`;
  }
  if (h.earliest) return `Only hire purchase becomes safe within the projection, from ${fmtDate(h.earliest)}.`;
  if (c.earliest) return `Paying cash is safe from ${fmtDate(c.earliest)}; hire purchase does not become safe within the projection.`;
  return 'Neither option is safe within the projection. Delay the purchase, reduce the price or raise more cash first.';
}

function renderPlanResult() {
  const box = document.getElementById('capexPlanResult');
  if (!box) return;
  const r = evaluatePlan();
  store.capexPlan = r;
  if (r.error !== undefined) {
    box.innerHTML = r.error ? `<div class="callout callout-danger text-sm mt-2">${escapeHTML(r.error)}</div>` : '<p class="hint mt-2">Enter a cash price to see when it is safe to buy.</p>';
    return;
  }
  const threshold = getLowCashThreshold();
  const canRecord = can('act.submit');
  const cashBtn = canRecord ? `<button type="button" id="capexAcceptCash" onclick="acceptCapexPlan('CASH')" class="btn btn-secondary btn-sm">Record cash purchase on ${escapeHTML(fmtDate(r.plan.date))}</button>` : '';
  const hpBtn = canRecord && r.hire ? `<button type="button" id="capexAcceptHP" onclick="acceptCapexPlan('HP')" class="btn btn-secondary btn-sm">Record hire purchase from ${escapeHTML(fmtDate(r.plan.date))}</button>` : '';
  const hpBody = r.hire
    ? `${verdictHTML(r.hire, r.plan)}
       <dl class="grid grid-cols-2 gap-x-4 gap-y-1 text-sm mt-2">
         <dt class="text-zinc-500">Deposit${r.plan.hp.fees ? ' + fees' : ''}</dt><dd class="font-mono text-right">${formatCurrency(round2(r.plan.hp.deposit + r.plan.hp.fees))}</dd>
         <dt class="text-zinc-500">${r.plan.hp.months} monthly instalments</dt><dd class="font-mono text-right">${formatCurrency(r.hp.totals.regular)}</dd>
         ${r.plan.hp.balloon ? `<dt class="text-zinc-500">Balloon with the last instalment</dt><dd class="font-mono text-right">${formatCurrency(r.plan.hp.balloon)}</dd>` : ''}
         <dt class="text-zinc-500">Interest and fees</dt><dd class="font-mono text-right">${formatCurrency(round2(r.hp.totals.interest + r.hp.totals.fees))}</dd>
         <dt class="text-zinc-700 font-semibold">Total cost</dt><dd class="font-mono text-right font-semibold" id="capexHpTotal">${formatCurrency(r.hp.totals.total)}</dd>
       </dl>
       ${r.hire.now.beyondHorizon ? `<p class="hint mt-1">Payments after ${escapeHTML(fmtDate(r.hire.now.horizonEnd))} are beyond the projection and were not checked.</p>` : ''}
       ${scheduleTableHTML(r.hp)}`
    : `<p class="text-sm text-rose-700">${escapeHTML(r.hpError)}</p>`;
  const saved = savedPlanByName(r.plan.name);
  box.innerHTML = `
    <div class="callout mt-2 text-sm" id="capexRecommendation">${escapeHTML(recommendationText(r))}</div>
    <div class="flex flex-wrap items-center gap-2 mt-2">
      <button type="button" id="capexSavePlan" onclick="saveCapexPlan()" class="btn btn-secondary btn-sm">${saved ? 'Update saved plan' : 'Save plan'}</button>
      <span class="hint">${saved ? `Saved ${escapeHTML(fmtDate(String(saved.savedAt).slice(0, 10)))}. ` : ''}Saved plans appear in Reports › CAPEX plans.</span>
    </div>
    <p class="hint mt-2">Low-cash level: ${formatCurrency(threshold)}${threshold ? '' : ' (not set; change it in Settings › Defaults &amp; warnings)'}. Checked against paid, due and approved items only.</p>
    <div class="grid grid-cols-1 lg:grid-cols-2 gap-3 mt-3">
      <section class="border border-zinc-200 rounded-xl p-4 space-y-2" id="capexCashOption" aria-labelledby="capexCashHead">
        <h3 id="capexCashHead" class="font-semibold text-zinc-900">Pay cash</h3>
        ${verdictHTML(r.cash, r.plan)}
        <dl class="grid grid-cols-2 gap-x-4 gap-y-1 text-sm mt-2">
          <dt class="text-zinc-700 font-semibold">Total cost</dt><dd class="font-mono text-right font-semibold">${formatCurrency(r.plan.price)}</dd>
        </dl>
        <div class="pt-1">${cashBtn}</div>
      </section>
      <section class="border border-zinc-200 rounded-xl p-4 space-y-2" id="capexHpOption" aria-labelledby="capexHpHead">
        <h3 id="capexHpHead" class="font-semibold text-zinc-900">Hire purchase</h3>
        ${hpBody}
        <div class="pt-1">${hpBtn}</div>
      </section>
    </div>`;
}

let planTimer = null;
function scheduleCapexPlanUpdate() {
  clearTimeout(planTimer);
  planTimer = setTimeout(renderPlanResult, 120);
}

function updateCapexPlan() {
  clearTimeout(planTimer);
  renderPlanResult();
}

function useCapexPlanDate(iso) {
  const el = document.getElementById('cpDate');
  if (el) el.value = iso;
  updateCapexPlan();
}

function openCapexPlanner() {
  const panel = document.getElementById('capexPlannerPanel');
  if (!panel) return;
  if (!document.getElementById('assetModal') || document.getElementById('assetModal').classList.contains('hidden')) {
    window.openAssetModal();
  }
  if (panel.classList.contains('hidden') || !panel.innerHTML.trim()) {
    panel.innerHTML = planFormHTML();
    panel.classList.remove('hidden');
  }
  renderPlanResult();
  panel.scrollIntoView({ block: 'start', behavior: 'smooth' });
  document.getElementById('cpName')?.focus();
}

function closeCapexPlanner() {
  const panel = document.getElementById('capexPlannerPanel');
  if (panel) { panel.classList.add('hidden'); panel.innerHTML = ''; }
  store.capexPlan = null;
}

// -------------------------------------------------------------------------
// Saved plans (kept in the settings table, per project)
// -------------------------------------------------------------------------
function allSavedPlans() {
  if (!Array.isArray(store.capexPlans)) {
    const raw = readJSONSetting('capex_plans');
    store.capexPlans = Array.isArray(raw) ? raw.filter(p => p && p.id && p.plan) : [];
  }
  return store.capexPlans;
}

function savedCapexPlans(projectId = store.state.activeProjectId) {
  return allSavedPlans().filter(p => p.projectId === projectId).sort((a, b) => String(a.plan.date).localeCompare(String(b.plan.date)));
}

function savedPlanByName(name) {
  const key = String(name || '').trim().toLowerCase();
  return key ? savedCapexPlans().find(p => String(p.name).trim().toLowerCase() === key) : null;
}

async function persistSavedPlans() {
  if (!store.db) return;
  setSQLSetting('capex_plans', JSON.stringify(store.capexPlans || []));
  await persistSQLiteDatabase();
}

async function saveCapexPlan() {
  const r = evaluatePlan();
  if (r.error !== undefined) { showNotice(r.error || 'Enter a cash price before saving the plan.', 'error'); return; }
  const name = r.plan.name || 'Untitled purchase';
  const existing = savedPlanByName(name);
  const record = {
    id: existing?.id || `cplan_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
    projectId: store.state.activeProjectId,
    name,
    plan: { ...r.plan, name },
    savedAt: new Date().toISOString(),
    savedBy: store.currentUser ? store.currentUser.name : ''
  };
  allSavedPlans();
  store.capexPlans = existing ? store.capexPlans.map(p => p.id === existing.id ? record : p) : [...store.capexPlans, record];
  await persistSavedPlans();
  logAudit({ txRef: name }, 'ASSET_PLAN', '', '', r.plan.price, `${existing ? 'Updated' : 'Saved'} CAPEX plan ${name}`);
  showNotice(`${existing ? 'Updated' : 'Saved'} the plan for ${name}. See Reports › CAPEX plans.`, 'success');
  renderPlanResult();
}

async function deleteCapexPlan(id) {
  const rec = allSavedPlans().find(p => p.id === id);
  if (!rec) return;
  const ok = await confirmDialog({ title: 'Delete saved plan?', message: `Delete the saved plan for ${rec.name}? Recorded purchases are not affected.`, confirmText: 'Delete plan', danger: true });
  if (!ok) return;
  store.capexPlans = store.capexPlans.filter(p => p.id !== id);
  await persistSavedPlans();
  logAudit({ txRef: rec.name }, 'ASSET_PLAN', '', '', 0, `Deleted CAPEX plan ${rec.name}`);
  showNotice(`Deleted the plan for ${rec.name}.`, 'success');
  if (typeof window.renderFinancialReport === 'function' && store.activeReportTab === 'CAPEX_PLANS') window.renderFinancialReport();
}

function openSavedCapexPlan(id) {
  const rec = allSavedPlans().find(p => p.id === id);
  if (!rec) return;
  openCapexPlanner();
  const p = rec.plan;
  const set = (fid, v) => { const el = document.getElementById(fid); if (el && v !== undefined && v !== null) el.value = v; };
  set('cpName', p.name); set('cpAccount', p.accountId); set('cpPrice', p.price); set('cpDate', p.date);
  set('cpLifeYears', p.lifeYears); set('cpResidual', p.residual); set('cpFinanceAccount', p.financeAccountId);
  set('cpDepositMode', p.hp?.depositMode); set('cpDeposit', p.hp?.depositInput ?? p.hp?.deposit); set('cpMonths', p.hp?.months);
  set('cpRate', p.hp?.ratePct); set('cpRateType', p.hp?.rateType); set('cpBalloon', p.hp?.balloon); set('cpFees', p.hp?.fees);
  updateCapexPlan();
}

/** A saved plan checked against today's projection. */
function summarizeSavedPlan(rec) {
  const r = evaluatePlan(rec.plan);
  if (r.error !== undefined) return { rec, error: r.error || 'No price' };
  const opt = o => o ? { safeNow: !o.now.outside && o.now.safe, outside: o.now.outside, earliest: o.earliest || '', lowest: o.at?.lowest ? o.at.lowest.balance : null } : null;
  return {
    rec, plan: r.plan, cash: opt(r.cash), hire: opt(r.hire), hpError: r.hpError,
    hpTotal: r.hp ? r.hp.totals.total : null,
    hpExtra: r.hp ? round2(r.hp.totals.total - r.plan.price) : null,
    hpRegular: r.hp ? r.hp.totals.regular : null,
    hpUpfront: r.hp ? round2(r.plan.hp.deposit + r.plan.hp.fees) : null
  };
}

// -------------------------------------------------------------------------
// Accept: create the asset and its payments
// -------------------------------------------------------------------------
function planEntry(p, status, n) {
  const periods = generatePeriods();
  const idx = periods.findIndex(x => p.date >= x.startStr && p.date <= x.endStr);
  return normalizeEntry({
    id: `tx_capex_${Date.now()}_${n}_${Math.random().toString(36).slice(2, 6)}`,
    projectId: store.state.activeProjectId,
    accountId: p.accountId,
    periodIndex: idx !== -1 ? idx : 0,
    periodKey: p.date,
    date: p.date,
    amount: p.amount,
    note: p.note,
    rating: 3,
    isRecurring: 0,
    status,
    txRef: `TX-${Date.now().toString(36).toUpperCase().slice(-4)}${String(n).padStart(3, '0')}`,
    updatedAt: new Date().toISOString()
  });
}

async function acceptCapexPlan(kind) {
  const r = evaluatePlan();
  if (r.error !== undefined) { if (r.error) showNotice(r.error, 'error'); return; }
  const plan = r.plan;
  if (!plan.name) { showNotice('Give the asset a name first.', 'error'); document.getElementById('cpName')?.focus(); return; }
  if (plan.residual > plan.price) { showNotice('Residual value cannot be more than the cash price.', 'error'); return; }
  if (kind === 'HP' && !r.hire) { showNotice(r.hpError || 'Check the hire purchase terms.', 'error'); return; }
  const opt = kind === 'HP' ? r.hire : r.cash;
  const label = kind === 'HP' ? 'hire purchase' : 'cash purchase';

  if (!opt.now.safe) {
    const ok = await confirmDialog({
      title: 'Not safe on this date',
      message: `This ${label} takes closing cash below your low-cash level${opt.earliest ? `. The earliest safe date is ${fmtDate(opt.earliest)}` : ''}. Record it on ${fmtDate(plan.date)} anyway?`,
      confirmText: 'Record anyway'
    });
    if (!ok) return;
  }

  const status = can('act.approve') ? 'APPROVED' : 'PENDING_APPROVAL';
  const pays = planPayments(kind, plan, plan.date);
  const tag = plan.name;
  const entries = pays.map((p, i) => planEntry({ ...p, note: `[${kind === 'HP' ? 'HP' : 'Asset'}] ${tag} — ${p.label}` }, status, i));

  // Overdraft rule (planning projection): never add a new overdraft.
  if (status === 'APPROVED') {
    const before = calculateProjection(store.state.entries);
    const after = calculateProjection([...store.state.entries, ...entries]);
    const worse = after.periodSummaries.find((s, i) => s.isOverdraft && s.shortfall > (before.periodSummaries[i]?.shortfall || 0) + 0.004);
    if (worse) {
      showNotice(`Overdraft blocked: this ${label} overdraws ${worse.period.label} by ${formatCurrency(worse.shortfall)}. Choose a later date.`, 'error');
      return;
    }
  }

  const capexIds = entries.filter((e, i) => pays[i].part === 'capital').map(e => e.id);
  const costIds = entries.filter((e, i) => pays[i].part === 'cost').map(e => e.id);
  const months = Math.max(1, Math.round(plan.lifeYears * 12));
  const asset = {
    id: `fa_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
    projectId: store.state.activeProjectId,
    name: plan.name, assetTag: '', serialNumber: '',
    accountId: plan.accountId, purchaseDate: plan.date, cost: plan.price,
    residualValue: plan.residual, usefulLifeMonths: months,
    allocatedTo: '', allocationHistory: [],
    notes: kind === 'HP'
      ? `Hire purchase: ${formatCurrency(plan.hp.deposit)} deposit, ${plan.hp.months} × ${formatCurrency(r.hp.totals.regular)} at ${plan.hp.ratePct}% ${plan.hp.rateType === 'REDUCING' ? 'reducing' : 'flat'}${plan.hp.balloon ? `, ${formatCurrency(plan.hp.balloon)} balloon` : ''}`
      : '',
    status: 'ACTIVE', disposalDate: '', disposalProceeds: 0, buyerName: '', disposalArapId: '',
    linkedTxId: kind === 'CASH' ? entries[0].id : '',
    disposalTxId: '',
    financing: kind === 'HP' ? {
      type: 'HP',
      startDate: plan.date,
      price: plan.price,
      deposit: plan.hp.deposit,
      months: plan.hp.months,
      ratePct: plan.hp.ratePct,
      rateType: plan.hp.rateType,
      balloon: plan.hp.balloon,
      fees: plan.hp.fees,
      instalment: r.hp.totals.regular,
      totalInterest: r.hp.totals.interest,
      totalCost: r.hp.totals.total,
      lastDate: r.hp.totals.lastDate,
      financeAccountId: plan.financeAccountId,
      capexTxIds: capexIds,
      costTxIds: costIds
    } : null,
    createdAt: new Date().toISOString()
  };

  store.state.fixedAssets = [...(store.state.fixedAssets || []), asset];
  store.state.entries = [...store.state.entries, ...entries];
  for (const e of entries) logAudit(e, 'CREATE', '', e.status, e.amount, `${kind === 'HP' ? 'Hire purchase' : 'Purchase'} of fixed asset ${asset.name}: ${e.note}`);
  logAudit(entries[0] || { txRef: asset.name }, 'ASSET_PLAN', '', status, kind === 'HP' ? r.hp.totals.total : plan.price,
    `${asset.name} recorded from the CAPEX planner as a ${label}${opt.now.safe ? '' : ' (below the low-cash level)'}`);
  await saveState();
  const savedPlan = savedPlanByName(plan.name);
  if (savedPlan) {
    store.capexPlans = store.capexPlans.map(x => x.id === savedPlan.id ? { ...x, recorded: { assetId: asset.id, kind, date: plan.date, at: new Date().toISOString() } } : x);
    await persistSavedPlans();
  }
  closeCapexPlanner();
  renderAssetRegister();
  renderApp();
  const statusLabel = status === 'APPROVED' ? 'Approved' : 'Pending approval';
  showNotice(kind === 'HP'
    ? `Added ${asset.name} with a hire purchase plan: ${entries.length} ${statusLabel} payments totalling ${formatCurrency(r.hp.totals.total)}.`
    : `Added ${asset.name} with a ${statusLabel} cash payment of ${formatCurrency(plan.price)}.`, 'success');
}

export {
  acceptCapexPlan,
  deleteCapexPlan,
  openSavedCapexPlan,
  saveCapexPlan,
  savedCapexPlans,
  summarizeSavedPlan,
  addMonthsISO,
  assessPayments,
  closeCapexPlanner,
  earliestSafeDate,
  evaluatePlan,
  hpSchedule,
  openCapexPlanner,
  planPayments,
  scheduleCapexPlanUpdate,
  updateCapexPlan,
  useCapexPlanDate
};
