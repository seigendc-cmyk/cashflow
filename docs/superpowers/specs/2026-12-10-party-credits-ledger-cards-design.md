# Customer & supplier credit and ledger cards — design

Date: 2026-12-10. Status: approved by the owner in conversation.

## Purpose

Customers may pay more than they owe, or pay before any invoice exists. The
extra is held as credit on their account and used automatically on their
next open invoice. Each customer and supplier gets a detailed, itemised
ledger card that can be printed as a statement. Suppliers work the same way
in mirror image (advances paid to them, refunds received from them).

## Decisions taken with the owner

| Question | Answer |
|---|---|
| Does extra money come with an invoice payment? | Yes |
| Do customers/suppliers pay before an invoice exists? | Yes |
| Party identity | A customer & supplier list (not free-text names) |
| Can credit be refunded as cash? | Yes, both ways |
| Who reads the ledger card? | The owner on screen, and the party as a printed statement |
| Storage approach | Keep per-invoice payments; add a separate credit record per party |
| Age bands | Days past due, set in Settings; default 1–4, 5–8, over 8; Reports ageing uses the same |
| Auto-apply order | Oldest open invoice first by due date (then invoice date, then created) |

## 1. Customer & supplier list (`parties`)

- New table `parties`: `id, project_id, kind ('DEBTOR'|'CREDITOR'), name,
  phone, email, address, notes, created_at`. Per project, like `arap_items`.
- `arap_items` gains `party_id TEXT`. `party_name` is kept and kept in step
  with the party's name (old code paths and backups still read it).
- New tab **Customers & suppliers** on the Debtors & Creditors page: list with
  name, contact, open balance and credit held; add, edit, delete (delete only
  when the party has no invoices and no credit movements), **Merge**.
- The invoice form picks the party from the list (searchable datalist); typing
  a new name creates the party on save.
- **Migration** (once per project, guarded by a settings key): group existing
  `arap_items` by `kind` + name normalised (trim, collapse spaces, lower case);
  create one party per group, named after the most recent spelling; set
  `party_id` on each item. Never re-runs, never deletes.
- **Merge A into B**: moves every invoice and credit movement of A to B,
  updates `party_name`, deletes A, writes an audit entry. Only same kind.

## 2. Credit movements (`party_credits`)

New table `party_credits`: `id, project_id, party_id, type, date, amount,
arap_id, tx_id, reference, notes, created_at`.

| type | Meaning | Cash entry? |
|---|---|---|
| `RECEIPT` | Customer: money on account. Supplier: advance paid. | Yes (`tx_id`) |
| `APPLIED` | Credit used on invoice `arap_id` | No |
| `REFUND` | Customer: credit paid back. Supplier: refund received. | Yes (`tx_id`) |

- Credit held = Σ RECEIPT − Σ APPLIED − Σ REFUND, never below 0.
- The cash entry for RECEIPT / REFUND is a normal SETTLED transaction in
  `transactions` with a new column `credit_id` pointing to the movement. Its
  account is chosen by the user (default: the account of the party's latest
  invoice). Direction: customer RECEIPT and supplier REFUND are money in;
  customer REFUND and supplier RECEIPT are money out. It shows in cashflow,
  the register and the dashboard as real cash on its date.
- An `APPLIED` movement adds its amount to the invoice's `settledAmount`
  without cash. `syncARAPProjectedEntries` then projects only what is still
  owed, so the forecast drops with it.

## 3. Paying more than owed

- In the settle panel's **Mark paid** mode, the amount may exceed the
  remaining balance. A live note says: "<amount> more than owed. It will be
  held as credit on <party>'s account." The invoice is settled in full as
  today; the excess becomes a `RECEIPT` movement with its own cash entry on
  the same date and account, then auto-apply runs.
- **Schedule** mode still caps at the remaining balance (a forecast is not
  money received).
- The creditor overdraft pre-flight check counts the whole amount paid.
- New buttons on the page: **Receive money on account** (customers) and
  **Pay supplier in advance** (suppliers): party, date, amount, account,
  reference, notes.

## 4. Auto-apply

`autoApplyCredit(partyId)` runs after: a RECEIPT is saved, an invoice is saved
(new or edited) for a party with credit, an overpayment, a merge. It walks the
party's open invoices oldest-first (due date, invoice date, created) and
writes `APPLIED` movements until credit or invoices run out. Date of an
APPLIED movement = the later of the credit date and the invoice date.

Reversals:
- Invoice deleted → its APPLIED movements are deleted (credit returns).
- Invoice amount lowered below what is settled → APPLIED movements on it are
  reduced, newest first, by the excess (credit returns). Then auto-apply.
- RECEIPT deleted → confirm dialog naming the invoices that will reopen; the
  newest APPLIED movements of that party are removed until credit ≥ 0; the
  cash entry is deleted.
- REFUND cannot exceed credit held.

## 5. Refunds

**Refund credit** on the ledger card: amount (≤ credit held, default all),
date, account, reference. Writes a REFUND movement and its cash entry.

## 6. Ledger card

Opened by clicking a party (list tab or the party name on an invoice row).

- Header: name, phone, email, address; date range (default: first activity to
  today).
- Opening balance at the start of the range.
- One line per item, by date: Invoice / Bill, Payment, Money on account /
  Advance, Credit applied, Refund. Columns: date, type, reference, debit,
  credit, running balance. Customers: invoices and refunds are debits,
  payments and money on account are credits. Suppliers: payments, advances and
  refunds received are debits; bills are credits.
- Credit-applied lines are shown in grey with the amount as a note; they do
  not move the running balance (the party owes the same overall).
- Footer: closing balance (owed / in credit), credit held, aged summary of
  open invoice balances at the range end, using the age bands from Settings
  (section 6a).
- On screen also shows the cash account of each payment and the notes.
- **Print statement**: clean page with the business name, logo and details
  from Settings (existing print header), without accounts or notes. Uses the
  browser print, so it can be saved as PDF.

## 6a. Age bands (Settings)

- Settings gets **Age bands for debtors and creditors**: a list of band ends
  in days past the due date. Default `4, 8`, giving: current (not yet due),
  1–4 days, 5–8 days, over 8 days.
- The owner can add, change or remove band ends (whole numbers, ascending,
  1 to 6 ends, each 1–3650). Invalid input is refused with a message; saved
  values are sorted and de-duplicated.
- Stored as a business setting (all projects), like the other Settings.
- One shared function builds the bands and labels; both the ledger card and
  the existing ageing schedule in Reports use it, so they always agree. The
  Reports schedule's fixed 1–30 / 31–60 / 60+ columns are replaced.

## 7. Accounts & reports

Journal (src/reports/accounts-ledger.js):
- New system accounts: `2160 Customer credits held` (liability) and
  `1160 Advances to suppliers` (asset).
- Customer: RECEIPT Dr Bank / Cr 2160; APPLIED Dr 2160 / Cr Trade debtors;
  REFUND Dr 2160 / Cr Bank.
- Supplier: RECEIPT Dr 1160 / Cr Bank; APPLIED Dr Trade creditors / Cr 1160;
  REFUND Dr Bank / Cr 1160.
- Cash entries with `credit_id` are never income or expense in P&L.
- The Trial Balance must still balance.

## 8. Everything else

- Storage: both tables in the SQLite file, so IndexedDB, the linked data file
  and `.sqlite` backups carry them. Whatever export/import and "Clear all
  figures" do for `arap_items`, they also do for the two new tables.
- Permissions: list and card → `menu.arap`; add/edit party, money on account,
  refund, merge → `act.submit` / `act.settle` as fits; delete → `act.delete`.
- Audit log entries for receipt, refund, merge, party delete.
- Help Book: new chapter "Customer credit and ledger cards" with Show me
  targets for the new buttons; glossary terms "credit on account", "ledger
  card".
- Desktop and tablet layouts; phones stay blocked.

## Out of scope

- One payment shared across several invoices in one step.
- Emailing statements from the app.
- Interest on overdue balances, credit limits.
- Customer/supplier list shared across projects.

## Testing

- Unit-level (node, `.test.cjs`): migration grouping, credit balance,
  auto-apply order, reversals, journal postings, trial balance.
- Browser (Playwright): overpay an invoice → credit shown → new invoice is
  auto-paid; money on account before invoices; refund; merge; ledger card
  lines and running balance; print statement hides accounts; tablet fit.

## Owner's condition: every transaction stays hand-shaked

Approved on condition that all transactions remain tied together. An
integrity check (`checkCreditIntegrity`) proves after every action in the
tests that each credit movement has exactly one matching cash entry and
back, applied credit only touches invoices of the same party, invoice paid
amounts equal their payments plus applied credit, credit never goes below
zero, every ledger card agrees with the open invoices and credit held, and
the Trial Balance balances.
