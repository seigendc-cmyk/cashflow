/**
 * Age bands for debtors and creditors: how many days past the due date an
 * open balance is. The owner sets the band ends in Settings (default 4, 8),
 * giving Current, 1–4 days, 5–8 days, Over 8 days. The ledger cards and the
 * Reports ageing schedule both use these, so they always agree.
 */
import { store } from './store.js';

const DEFAULT_AGE_BANDS = [4, 8];
const MAX_ENDS = 6;
const MAX_DAYS = 3650;

function parseAgeBands(text) {
  const parts = String(text ?? '').split(',').map(s => s.trim()).filter(Boolean);
  if (!parts.length) return { ok: false, ends: [], error: 'Enter at least one band end, for example 4, 8.' };
  const nums = [];
  for (const part of parts) {
    if (!/^\d+$/.test(part)) return { ok: false, ends: [], error: `"${part}" is not a whole number of days.` };
    const n = Number(part);
    if (n < 1 || n > MAX_DAYS) return { ok: false, ends: [], error: `Each band end must be between 1 and ${MAX_DAYS} days.` };
    nums.push(n);
  }
  const ends = [...new Set(nums)].sort((a, b) => a - b);
  if (ends.length > MAX_ENDS) return { ok: false, ends: [], error: `Use at most ${MAX_ENDS} band ends.` };
  return { ok: true, ends, error: '' };
}

function validEnds(ends) {
  return Array.isArray(ends) && ends.length > 0 && ends.length <= MAX_ENDS &&
    ends.every((n, i) => Number.isInteger(n) && n >= 1 && n <= MAX_DAYS && (i === 0 || n > ends[i - 1]));
}

function ageBandDefs(ends) {
  const e = validEnds(ends) ? ends : DEFAULT_AGE_BANDS;
  const defs = [{ key: 'current', label: 'Current', min: -Infinity, max: 0 }];
  let from = 1;
  e.forEach((end, i) => {
    defs.push({ key: 'b' + i, label: `${from}–${end} days`, min: from, max: end });
    from = end + 1;
  });
  defs.push({ key: 'over', label: `Over ${e[e.length - 1]} days`, min: from, max: Infinity });
  return defs;
}

function bandIndexFor(daysPastDue, ends) {
  const defs = ageBandDefs(ends);
  const d = Number(daysPastDue) || 0;
  const i = defs.findIndex(b => d <= b.max);
  return i === -1 ? defs.length - 1 : i;
}

function currentAgeBands() {
  const ends = store.appSettings?.defaults?.ageBands;
  return validEnds(ends) ? [...ends] : [...DEFAULT_AGE_BANDS];
}

export { DEFAULT_AGE_BANDS, ageBandDefs, bandIndexFor, currentAgeBands, parseAgeBands };
