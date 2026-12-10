# Customer & Supplier Credit and Ledger Cards Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Customers and suppliers become a list; money paid beyond an invoice (or before any invoice) is held as credit, auto-applied oldest-first, refundable; each party has an itemised ledger card that prints as a statement; age bands are set in Settings.

**Architecture:** Pure logic lives in two new modules (`src/core/age-bands.js`, `src/arap/credit-engine.js`) that take plain data and return new data, so tests drive them through `page.evaluate`. Two new SQLite tables (`parties`, `party_credits`) load into `store.state.parties` / `store.state.partyCredits`. UI (list tab, credit panel, ledger card) is in new `src/arap/parties.js` and `src/arap/ledger-card.js`; the existing debtors-creditors module calls the engine on save, settle and delete.

**Tech Stack:** Vanilla ES modules, Vite 6 single-file build, sql.js, Tailwind classes, Playwright `.test.cjs` tests run by `tests/run-all.cjs`.

**Spec:** `docs/superpowers/specs/2026-12-10-party-credits-ledger-cards-design.md`

## Global Constraints

- Every new module's exports are added to `src/app/global-bridge.js` (tests and inline `onclick` reach them via `window`).
- Money is rounded with `round2` from `src/transactions/lifecycle.js`; compare with a 0.005 tolerance.
- New state keys: `store.state.parties = []`, `store.state.partyCredits = []` in `src/core/store.js` and in the default state in `src/storage/database.js`.
- Party kinds are `'DEBTOR'` and `'CREDITOR'`, the same strings as `arapItems.kind`.
- Credit types are exactly `'RECEIPT'`, `'APPLIED'`, `'REFUND'`.
- Cash direction and account choice: money in uses `IN` accounts; money out uses `OUT`/`CAPEX` accounts. Customer RECEIPT = in, customer REFUND = out, supplier RECEIPT = out, supplier REFUND = in. An overpayment excess uses the invoice's own account.
- User copy uses "customer"/"supplier", "credit on account", "Receive money on account", "Pay supplier in advance", "Refund credit", "Print statement", "Customers & suppliers".
- Age bands default `[4, 8]` days; 1–6 ends; each integer 1–3650; stored at `store.appSettings.defaults.ageBands`.
- **Every transaction stays hand-shaked (owner's condition).** `checkCreditIntegrity(data) -> string[]` (Task 3) returns no problems after every engine call and every UI action in the tests: each RECEIPT/REFUND has exactly one cash entry whose `creditId` points back to it, with the same date and amount, and no cash entry has a `creditId` without its movement; each APPLIED names an existing invoice of the same party; Σ APPLIED + Σ cash payments per invoice equals its `settledAmount` and never exceeds `totalAmount`; credit held is never negative; every invoice and movement has a `partyId` of an existing party of the right kind; every party's ledger card closing balance equals Σ open invoice balances − credit held. The Trial Balance balances after every scenario.
- Desktop and tablet only (Galaxy Tab S4 fit via `tests/helpers/fit.cjs`); phones stay blocked.
- Commit trailer on every commit:
  `Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>` and
  `Claude-Session: https://claude.ai/code/session_01GahAEquXGForoY6CXb88Z8`.

## Review Focus

1. **Projects without the migration run yet** (old data, names differing only by case/space): every invoice gets a `partyId`, nothing is lost, reopening does not duplicate parties. → Task 2 test "migration is idempotent".
2. **Overpaying a creditor when cash is tight**: the overdraft pre-flight must count the full amount, not just the invoice remainder. → Task 5 test "creditor overpayment counts in pre-flight".
3. **Editing an invoice down below what credit paid**: credit returns to the account and may move to another invoice; cash payments are untouched. → Task 3 test "lowering an invoice releases credit newest-first".
4. **Switching projects**: credits and parties of project A never show in project B. → Task 2 test "parties are per project".
5. **Trial Balance after every credit movement** still balances, and P&L is unchanged by money on account. → Task 4 tests.

---

### Task 1: Age bands in Settings, used by the Reports ageing schedule

**Files:**
- Create: `src/core/age-bands.js`
- Modify: `src/settings/settings-store.js:17` (default `ageBands: [4, 8]`), `src/settings/settings-page.js:155,188` (input + save), `src/reports/reports.js:~490-560` (ageing buckets and table columns), `src/app/global-bridge.js`
- Test: `tests/age-bands.test.cjs`

**Interfaces:**
- Produces:
  - `parseAgeBands(text: string) -> { ok: boolean, ends: number[], error: string }` — accepts "4, 8" style input; sorts, de-duplicates; error text for empty, non-integer, out of range (1–3650), more than 6.
  - `ageBandDefs(ends: number[]) -> Array<{ key: string, label: string, min: number, max: number }>` — `[current (max 0), '1–4 days', '5–8 days', 'Over 8 days' (max Infinity)]`; keys `'current','b0','b1',...,'over'`.
  - `bandIndexFor(daysPastDue: number, ends: number[]) -> number` — index into `ageBandDefs(ends)`.
  - `currentAgeBands() -> number[]` — `store.appSettings.defaults.ageBands`, falling back to `[4, 8]` if missing or invalid.

- [ ] **Step 1: Write the failing test** `tests/age-bands.test.cjs` (Playwright, same boilerplate as `tests/statements.test.cjs`):
  - `parseAgeBands('8, 4, 4')` → `{ ok: true, ends: [4, 8] }`
  - `parseAgeBands('')`, `'0'`, `'4,x'`, `'1,2,3,4,5,6,7'`, `'4000'` → `ok: false`, non-empty `error`
  - `ageBandDefs([4, 8]).map(b => b.label)` → `['Current', '1–4 days', '5–8 days', 'Over 8 days']`
  - `bandIndexFor(0,[4,8])===0`, `(1)→1`, `(4)→1`, `(5)→2`, `(8)→2`, `(9)→3`, `(-3)→0`
  - Settings page: type `3, 10` into `#defAgeBands`, save, reload settings → `currentAgeBands()` is `[3, 10]`; typing `abc` shows the error and keeps `[3, 10]`.
  - Reports: open `WORKING_CAP` with one debtor 6 days overdue → the table has header `5–8 days` (with default bands) and that column holds its balance; no `1-30` header remains.
- [ ] **Step 2:** `npm run build && node tests/age-bands.test.cjs` — Expected: FAIL lines (functions undefined).
- [ ] **Step 3:** Implement `src/core/age-bands.js`; add `ageBands: [4, 8]` to defaults; Settings input `#defAgeBands` (text, label "Age bands for debtors and creditors (days past due, comma-separated)") beside `#defTerms`, saved through `parseAgeBands`, showing `showNotice(error,'error')` and not saving on failure; replace the fixed buckets in `reports.js` with `ageBandDefs(currentAgeBands())` (columns and CSV export both).
- [ ] **Step 4:** `npm run build && node tests/age-bands.test.cjs` — Expected: all PASS, 0 FAIL. Then `npm run test:quick` — Expected: 0 failed.
- [ ] **Step 5:** Commit `Age bands: set in Settings, used by the ageing schedule`.

### Task 2: Storage — parties, credit movements, migration

**Files:**
- Modify: `src/storage/database.js` (tables, columns, save in `writeStateToSQLite`, load in `syncStateFromSQLite`, `loadProjectDataset`, default state, migration), `src/core/store.js`, `src/projects/projects.js:98,115` (new/delete project), `src/backup/backup.js:167-175` (clear all)
- Create: `src/arap/credit-engine.js` (only `normalizePartyName` and `buildPartiesFromItems` in this task)
- Test: `tests/party-credits.test.cjs` (storage section)

**Interfaces:**
- Produces:
  - Table `parties(id TEXT PRIMARY KEY, project_id TEXT NOT NULL, kind TEXT NOT NULL, name TEXT NOT NULL, phone TEXT, email TEXT, address TEXT, notes TEXT, created_at TEXT)`.
  - Table `party_credits(id TEXT PRIMARY KEY, project_id TEXT NOT NULL, party_id TEXT NOT NULL, type TEXT NOT NULL, date TEXT, amount REAL DEFAULT 0, arap_id TEXT, tx_id TEXT, reference TEXT, notes TEXT, created_at TEXT)`.
  - Columns: `arap_items.party_id TEXT`, `transactions.credit_id TEXT`; mapped as `item.partyId` and `entry.creditId` (`''`/`null` when absent). `normalizeEntry` must keep `creditId`.
  - JS shapes: party `{ id, projectId, kind, name, phone, email, address, notes, createdAt }`; credit `{ id, projectId, partyId, type, date, amount, arapId, txId, reference, notes, createdAt }`.
  - `loadProjectDataset(pid)` also returns `parties` and `partyCredits`.
  - `normalizePartyName(name: string) -> string` — trim, collapse whitespace, lower case.
  - `buildPartiesFromItems(arapItems, parties, projectId, newId?) -> { parties, arapItems, created: number }` — items without a valid `partyId` are matched to an existing party of the same kind by normalised name, else grouped into a new party named after the spelling on the most recent item (by `createdAt`); returns items with `partyId` set. Items that already have a valid `partyId` are untouched.
  - Migration runs in `syncStateFromSQLite` for the active project on every load (it is a no-op when every item has a `partyId`), then saves if `created > 0` or any item changed.

- [ ] **Step 1: Write the failing tests** in `tests/party-credits.test.cjs`:
  - "migration groups names": items `ABC Traders`, `abc  traders ` (DEBTOR), `ABC Traders` (CREDITOR) → 2 parties; both debtor items share one `partyId`; name = latest spelling.
  - "migration is idempotent": run `buildPartiesFromItems` twice → second `created === 0`, parties unchanged.
  - "round trip": push a party and a RECEIPT credit and an entry with `creditId`, `await saveState()`, `syncStateFromSQLite()` → all three come back equal.
  - "parties are per project": create a second project, switch to it → `state.parties.length === 0`, `state.partyCredits.length === 0`; switch back → restored.
  - "clear all figures removes credits": after `clearAllFigures` (confirm accepted) → `partyCredits` empty; parties kept (they are like accounts: a list, not figures).
  - "delete project removes its parties and credits" from SQLite (query `SELECT COUNT(*) FROM parties WHERE project_id=?`).
- [ ] **Step 2:** `npm run build && node tests/party-credits.test.cjs` — Expected: FAIL.
- [ ] **Step 3:** Implement the tables (CREATE IF NOT EXISTS + `PRAGMA table_info` guarded `ALTER TABLE` like `invoice_date`), mappers, save/load, store keys, project/clear-all handling, migration.
- [ ] **Step 4:** Re-run the file — Expected: all PASS. `npm run test:quick` — Expected: 0 failed (storage, sync-backup and lifecycle tests prove older data still loads).
- [ ] **Step 5:** Commit `Storage: customers and suppliers list, credit movements`.

### Task 3: Credit engine

**Files:**
- Modify: `src/arap/credit-engine.js`
- Test: `tests/party-credits.test.cjs` (engine section)

**Interfaces:**
- Consumes: shapes from Task 2; `bandIndexFor`, `ageBandDefs` from Task 1.
- Produces (all pure; `data = { parties, arapItems, partyCredits, entries }`; return a new `data` object, never mutate input; `newId` optional `() => string`):
  - `creditHeld(partyId, partyCredits) -> number` — Σ RECEIPT − Σ APPLIED − Σ REFUND, rounded, min 0.
  - `openInvoicesFor(partyId, arapItems) -> item[]` — remaining > 0.005, sorted by `dueDate`, then `invoiceDate`, then `createdAt`.
  - `autoApplyCredit(data, partyId, newId?) -> data` — writes APPLIED rows and raises `settledAmount` on invoices oldest-first until credit or invoices run out. APPLIED `date` = later of the party's latest RECEIPT date and the invoice's `invoiceDate`. Projected entries are re-synced by the caller (`syncARAPProjectedEntries`), not here.
  - `releaseInvoiceCredit(data, arapId, amount | 'ALL') -> data` — reduces/removes that invoice's APPLIED rows newest-first by `amount` and lowers its `settledAmount` by the same.
  - `onInvoiceSaved(data, item, previous | null, newId?) -> data` — replaces/adds `item`; if `previous` had another `partyId`, releases ALL its credit and auto-applies for the old party; else if `previous.settledAmount > item.totalAmount` releases the excess (capped at its applied credit); then auto-applies for `item.partyId`. `item.settledAmount` is recomputed as `min(totalAmount, previous cash + remaining applied)`.
  - `onInvoiceDeleted(data, arapId) -> data` — removes its APPLIED rows (credit returns), removes the item and its `arapId` entries, auto-applies credit for that party to its other invoices.
  - `removeCreditMovement(data, creditId) -> { data, reopened: string[] }` — deletes the movement and its cash entry (`txId`); if credit would go negative, releases APPLIED rows newest-first until ≥ 0; `reopened` = invoice ids whose settledAmount dropped.
  - `mergeParties(data, fromId, toId) -> data` — same kind only (throws `Error('Different kinds')` otherwise); moves items (`partyId`, `partyName`) and credits; deletes `fromId`; auto-applies for `toId`.
  - `checkCreditIntegrity(data) -> string[]` — the hand-shake rules in Global Constraints; each problem is a readable sentence naming the party/invoice/movement.
  - `ledgerCardData(partyId, data, { from, to, ageEnds }) -> { party, opening, lines, closing, creditHeld, aged }` — `lines` sorted by date then created: `{ date, type: 'INVOICE'|'PAYMENT'|'ON_ACCOUNT'|'APPLIED'|'REFUND', reference, debit, credit, balance, accountId, notes, muted }`. Customer: INVOICE and REFUND are debit; PAYMENT and ON_ACCOUNT credit. Supplier: PAYMENT, ON_ACCOUNT and REFUND debit; INVOICE credit. APPLIED lines have debit = credit = 0, `muted: true`, amount in `notes`, and do not move the balance. Balance sign: positive = they owe you (customer) / you owe them (supplier). PAYMENT lines come from entries with `arapId` of the party's invoices, `status` SETTLED/PARTIALLY_SETTLED, not `arap_proj_`, amount `settledAmount`, date `actualDate || date`. `opening` = balance of everything before `from`. `aged` = per band of `ageBandDefs(ageEnds)`: open amount of each invoice as at `to` (total − payments ≤ `to` − applied ≤ `to`) bucketed by days from `dueDate` to `to`; `{ key, label, amount }[]`.

- [ ] **Step 1: Write the failing tests** (engine section), each building `data` by hand:
  - "credit held": RECEIPT 500, APPLIED 200, REFUND 100 → 200.
  - "auto-apply oldest due first": invoices due 2026-03-01 (300 open), 2026-01-15 (100 open), 2026-02-01 (400 open); RECEIPT 450 → applied 100 to Jan, 350 to Feb, 0 to Mar; credit held 0.
  - "auto-apply leaves remainder as credit": one invoice 100 open, RECEIPT 250 → invoice settled 100, credit held 150.
  - "applied date is the later of credit and invoice date".
  - "lowering an invoice releases credit newest-first": invoice 500 paid 200 cash + 300 credit; save with total 350 → APPLIED reduced to 150, settled 350, credit held +150, cash entry untouched.
  - "changing party releases all credit".
  - "deleting an invoice returns its credit and re-applies to the next invoice".
  - "removing a used receipt reopens invoices": RECEIPT 300 applied to INV-A → `removeCreditMovement` → `reopened` = [INV-A], its cash entry gone.
  - "merge moves invoices and credit and auto-applies"; "merge refuses different kinds".
  - "ledger card running balance": customer: INV 1000 (2026-01-10), PAYMENT 400 (2026-02-10), ON_ACCOUNT 1000 (2026-03-10) which auto-applies 600 to the first invoice, INV 300 (2026-04-10) which auto-applies 300, REFUND 100 (2026-05-10) → line types `INVOICE, PAYMENT, ON_ACCOUNT, APPLIED, INVOICE, APPLIED, REFUND`; balances `[1000, 600, -400, -400, -100, -100, 0]`; `closing === 0`; `creditHeld === 0`; APPLIED lines `muted === true`.
  - "ledger card opening balance with from-date".
  - "aged buckets as at the end date" with bands `[4, 8]`.
  - "supplier signs mirror customer".
  - "integrity: clean after every scenario above" — every test in this section ends with `checkCreditIntegrity(data).length === 0`.
  - "integrity catches a broken hand-shake": delete a RECEIPT's cash entry → one problem mentioning the movement; set an invoice's `settledAmount` above its payments → one problem naming the invoice.
- [ ] **Step 2:** Run the file — Expected: FAIL (functions undefined).
- [ ] **Step 3:** Implement the functions in `credit-engine.js`.
- [ ] **Step 4:** Run — Expected: all PASS.
- [ ] **Step 5:** Commit `Credit engine: hold, auto-apply, release, merge, ledger card data`.

### Task 4: Journal postings and Balance Sheet lines

**Files:**
- Modify: `src/reports/accounts-ledger.js` (SYS accounts, `buildJournal`), `src/reports/statements.js` only if its Balance Sheet groups by `section` need the new ids listed
- Test: `tests/party-credits.test.cjs` (journal section)

**Interfaces:**
- Consumes: `dataset.partyCredits`, `dataset.parties`, `entry.creditId` (Task 2).
- Produces: `SYS.CUST_CR = { id: 'sys_cust_cr', code: '2160', name: 'Customer credits held', kind: 'LIABILITY', section: 'CURRENT_LIABILITY' }`, `SYS.SUPP_ADV = { id: 'sys_supp_adv', code: '1160', name: 'Advances to suppliers', kind: 'ASSET', section: 'CURRENT_ASSET' }`.
- Postings (date = movement date): customer RECEIPT Dr Bank / Cr 2160; APPLIED Dr 2160 / Cr Trade debtors; REFUND Dr 2160 / Cr Bank. Supplier RECEIPT Dr 1160 / Cr Bank; APPLIED Dr Trade creditors / Cr 1160; REFUND Dr Bank / Cr 1160. Entries with `creditId` are skipped by the normal entry loop (their cash is posted from the movement).

- [ ] **Step 1: Write the failing tests:** customer scenario (INV 1000 income, RECEIPT 1500 against it via overpayment → 1000 payment + 500 RECEIPT, later INV 300 auto-applied, REFUND 100): Trial Balance debits = credits; Balance Sheet line `Customer credits held` = 100; P&L income = 1300 exactly (money on account adds none); Bank = 1400. Mirror supplier scenario: `Advances to suppliers` = expected; TB balances.
- [ ] **Step 2:** Run — Expected: FAIL.
- [ ] **Step 3:** Implement.
- [ ] **Step 4:** Run file, then `node tests/statements.test.cjs` — Expected: all PASS (existing statements unchanged).
- [ ] **Step 5:** Commit `Statements: customer credits held and advances to suppliers`.

### Task 5: Invoice form and payment screen

**Files:**
- Modify: `src/arap/debtors-creditors.js` (`buildCandidateARAPFromForm`, `handleARAPSubmit`, `deleteARAPItem`, `buildSimulatedSettlementState`, `runSettlePreFlightCheck`, `handleARAPSettleSubmit`, `openARAPSettlePanel`), `src/transactions/entry-form.js:16-40` (`getSavedPartyNames` lists party names from `store.state.parties` first), `index.html:~472-500` (add `<p id="settleExcessNote" class="hidden ...">` in the settle panel)
- Test: `tests/party-credits.test.cjs` (UI section)

**Interfaces:**
- Consumes: `onInvoiceSaved`, `onInvoiceDeleted`, `autoApplyCredit`, `normalizePartyName` (Task 3/2).
- Produces: `findOrCreateParty(kind, name) -> party` in `src/arap/parties.js` (create the file here; it is extended in Task 6) — matches by normalised name in `store.state.parties` for the active project, else appends a new party.

- [ ] **Step 1: Write the failing tests** (drive the real page):
  - "typing a new name creates a party": save debtor invoice for `Zed Ltd` → `state.parties` has `Zed Ltd`, the item's `partyId` matches.
  - "same name, different case reuses the party".
  - "overpayment holds credit": invoice 1000, settle amount 1200 → `#settleExcessNote` visible containing `200` and `credit`; after submit: invoice settled 1000, one `tx_arap_` entry 1000, one RECEIPT 200 with a cash entry of 200 on the same date and account, `creditHeld` 200.
  - "credit auto-applies to a new invoice": then save invoice 150 for the same customer → it shows settled 150 and credit held 50; its projected `arap_proj_` entry is gone.
  - "schedule mode still caps": mode `PROJECT_SCHEDULE` with an amount over the balance → no RECEIPT created.
  - "creditor overpayment counts in pre-flight": opening balance 100, creditor bill 50, pay 500 → pre-flight shows "Overdraft Blocked" and submit is disabled.
  - "deleting an invoice returns credit".
  - Every test above ends with `checkCreditIntegrity(state)` empty, a saved-and-reloaded state also clean, and the Trial Balance balanced.
- [ ] **Step 2:** Run — Expected: FAIL.
- [ ] **Step 3:** Implement. In `buildSimulatedSettlementState` SETTLE mode: `applied = min(remaining, amount)`, `excess = amount − applied`; when `excess > 0.005` add a RECEIPT (`newId` `cr_…`) plus a SETTLED entry (`id tx_cr_…`, `creditId`, invoice's `accountId`, note `[Credit on account] <party>`), then `autoApplyCredit`, then `syncARAPProjectedEntries`; return `nextPartyCredits` too and commit it in `handleARAPSettleSubmit` with an audit line `Credit on account <amount>`. Excess note text: `<amount> more than owed. It will be held as credit on <party>'s account.`
- [ ] **Step 4:** Run file — Expected: all PASS; `npm run test:quick` — Expected: 0 failed.
- [ ] **Step 5:** Commit `Debtors & creditors: pay more than owed, credit auto-applies`.

### Task 6: Customers & suppliers tab, money on account, refunds, merge

**Files:**
- Modify: `src/arap/parties.js`, `index.html` (third tab `#arap-tab-PARTIES` "Customers & suppliers"; buttons `#btnReceiveOnAccount` "Receive money on account" and `#btnPayAdvance` "Pay supplier in advance" in the page header; `<dialog id="partyDialog">` for add/edit; `<dialog id="creditDialog">` for receipt/refund; `<dialog id="mergeDialog">`), `src/arap/debtors-creditors.js` (`switchARAPTab` accepts `'PARTIES'`), `src/staff/permissions.js` (guards), `src/app/global-bridge.js`
- Test: `tests/party-credits.test.cjs` (list section)

**Interfaces:**
- Produces in `src/arap/parties.js`:
  - `renderPartiesList()` — table: name, kind, phone/email, open balance, credit held, actions (Ledger card, Edit, Merge, Delete). `data-help="parties-list"` on the table.
  - `openPartyDialog(id?: string)`, `handlePartySubmit(event)` — name required; duplicate normalised name of the same kind refused with a notice.
  - `deleteParty(id)` — refused with notice "Merge it into another customer or supplier instead." when it has invoices or credit movements; else confirm and delete.
  - `openCreditDialog(mode: 'RECEIPT'|'REFUND', kind: 'DEBTOR'|'CREDITOR', partyId?: string)`, `handleCreditSubmit(event)` — fields `#creditParty`, `#creditDate`, `#creditAmount`, `#creditAccount`, `#creditReference`, `#creditNotes`; account list per the cash-direction rule; REFUND amount defaults to and may not exceed `creditHeld`; creditor RECEIPT runs the overdraft pre-flight like a bill payment; writes the movement + cash entry, auto-applies (RECEIPT), audits, saves, re-renders.
  - `deleteCreditMovement(creditId)` — confirm dialog listing the references of `reopened` invoices (computed first with `removeCreditMovement` on a copy), then commit.
  - `openMergeDialog(fromId)`, `handleMergeSubmit(event)` — target select lists same-kind parties only; confirm; audit.
- Guards: `openPartyDialog`,`handlePartySubmit`,`openCreditDialog`,`handleCreditSubmit`,`openMergeDialog`,`handleMergeSubmit` → `act.submit`; `deleteParty`,`deleteCreditMovement` → `act.delete`.

- [ ] **Step 1: Write the failing tests:**
  - "money on account before any invoice": `openCreditDialog('RECEIPT','DEBTOR')`, new customer typed, 300 → party credit 300; cash entry `creditId` set, IN account; dashboard actual cash +300.
  - "refund cannot exceed credit": refund 400 with 300 held → refused; refund 100 → credit 200, cash entry on an OUT account.
  - "supplier advance then bill auto-applies".
  - "merge": two customers each with an invoice and credit → after merge one party, both invoices under it, credit summed and applied.
  - "delete party with invoices is refused".
  - "deleting a used receipt names the invoice that reopens" (dialog text contains its reference).
  - "viewer role cannot add money on account" (sign-in enabled, Viewer → guard notice).
  - Every test above ends with `checkCreditIntegrity(state)` empty and the Trial Balance balanced.
  - Tablet: page with the three tabs fits `fitsScreen` on Galaxy Tab S4.
- [ ] **Step 2:** Run — Expected: FAIL.
- [ ] **Step 3:** Implement.
- [ ] **Step 4:** Run file — Expected: all PASS; `npm run test:quick` — Expected: 0 failed.
- [ ] **Step 5:** Commit `Customers & suppliers: list, money on account, refunds, merge`.

### Task 7: Ledger card and printed statement

**Files:**
- Create: `src/arap/ledger-card.js`
- Modify: `index.html` (`<dialog id="ledgerCardDialog">` with `#lcFrom`, `#lcTo`, `#lcBody`, buttons Refund credit / Print statement / Close), `src/arap/debtors-creditors.js` (party name in invoice rows becomes a button `openLedgerCard(partyId)`), `src/styles/*` only if needed for muted lines, `src/app/global-bridge.js`, `src/staff/permissions.js` (`openLedgerCard` → `menu.arap`, `printPartyStatement` → `act.export`)
- Test: `tests/ledger-card.test.cjs`

**Interfaces:**
- Consumes: `ledgerCardData` (Task 3), `currentAgeBands`/`ageBandDefs` (Task 1), `companyPrintHeaderHTML` (`src/settings/branding.js`), print window pattern from `printActiveReport` (`src/reports/reports.js:640-680`).
- Produces:
  - `openLedgerCard(partyId)` — default range: earliest activity date to today; opens via `openDialog('ledgerCardDialog')`.
  - `renderLedgerCard()` — header (name, phone, email, address), opening line, item rows (date, type label, reference, debit, credit, balance, account name, notes; muted rows `text-zinc-400`), footer (closing with "owes you"/"in credit" or "you owe"/"in credit with them", credit held, aged table).
  - `ledgerCardStatementHTML(partyId, from, to) -> string` — same lines without account and notes columns, with "Statement" title, party block, period.
  - `printPartyStatement()` — opens the print window with `companyPrintHeaderHTML()` and `ledgerCardStatementHTML`.

- [ ] **Step 1: Write the failing tests:**
  - Build the Task 3 running-balance scenario through the UI helpers, open the card → row count, each balance cell, closing and credit held text match.
  - Changing `#lcFrom` shows an "Opening balance" row with the right figure.
  - Aged table headers equal `ageBandDefs(currentAgeBands())` labels.
  - `ledgerCardStatementHTML` contains the business name from Settings and the party name, and does not contain the account name or a note text.
  - `printPartyStatement` opens a popup (`ctx.waitForEvent('page')`) whose content contains "Statement".
  - Clicking the party name in an invoice row opens the card.
  - Tablet fit of the open card.
- [ ] **Step 2:** `npm run build && node tests/ledger-card.test.cjs` — Expected: FAIL.
- [ ] **Step 3:** Implement.
- [ ] **Step 4:** Run — Expected: all PASS.
- [ ] **Step 5:** Commit `Ledger cards and printed statements`.

### Task 8: Help Book chapter, glossary, README

**Files:**
- Create: `src/help/chapters/02d2-customer-credit.md` (named to sort right after the existing debtors-creditors chapter; same front-matter as it)
- Modify: `src/help/glossary.js` (terms "credit on account", "ledger card", "age bands"), `src/help/context.js` (map `arap:PARTIES` to the new chapter), `index.html` (`data-help` on `#btnReceiveOnAccount`, `#ledgerCardDialog` print button, `#defAgeBands`), `tests/help-content.test.cjs` (expected counts), `README.md` (one paragraph under features)
- Test: `tests/help-content.test.cjs`, `tests/help.test.cjs`

- [ ] **Step 1:** Update `tests/help-content.test.cjs` expected page/target/term counts for the new chapter (pages: paying more than owed; money on account and refunds; ledger cards and statements; age bands) — run, Expected: FAIL on counts.
- [ ] **Step 2:** Write the chapter (plain language, Show me targets for the three `data-help` ids) and glossary terms.
- [ ] **Step 3:** `npm run build && node tests/help-content.test.cjs && node tests/help.test.cjs` — Expected: all PASS.
- [ ] **Step 4:** Commit `Help: customer credit and ledger cards`.

### Task 9: Full suite and delivery

- [ ] **Step 1:** `npm test > .superpowers/full.log 2>&1; tail -5 .superpowers/full.log` — Expected: `N passed, 0 failed` with N > 438.
- [ ] **Step 2:** Final whole-branch review (self-review; tell the owner), fixes RED→GREEN.
- [ ] **Step 3:** Merge `party-credits` into `main` locally; zip changed files into `deliveries/ledgerflow-credit-ledger-cards-2026-12-10.zip`; send with install steps (Expand-Archive, `npm test` expecting the new total, commit, push).
