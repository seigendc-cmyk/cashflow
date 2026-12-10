# LedgerFlow

Offline cashflow projection and treasury register. The source lives in one folder per feature under `src/`; the build produces a single self-contained HTML file.

## Build

```
npm install
npm run build
```

Output: `dist/cashflow_manager.html` — open it by double-clicking (Chrome or Edge recommended).

The build prints three notes that `fs`, `path` and `crypto` were "externalized for browser compatibility". They come from sql.js's Node.js code path, which never runs in the browser, and can be ignored.

## Test

First time only, download the test browser:

```
npm run test:setup
```

Then, after every build:

```
npm test
```

## Develop

```
npm run dev
```

## Folders

| Folder | What it holds |
| --- | --- |
| `src/app` | start-up, installable-app (PWA) set-up and the bridge for inline page handlers |
| `src/core` | shared store, dates, number and currency formatting |
| `src/ui` | page router, dialogs, sidebar, keyboard shortcuts and the input guard |
| `src/styles` | Tailwind design system and fonts |
| `src/dashboard`, `src/projection` | cashflow grid, KPIs, projection engine and report views |
| `src/transactions`, `src/register` | entry form, status lifecycle, register and audit |
| `src/arap`, `src/assets`, `src/accounts`, `src/projects`, `src/reports` | feature pages; `src/reports/accounts-ledger.js` derives the double-entry journal behind the statements |
| `public` | PWA manifest, service worker and icons, copied into `dist` |
| `src/settings`, `src/staff`, `src/printing` | company settings, staff sign-in, print profiles |
| `src/storage`, `src/backup` | SQLite, browser storage, disk-file auto-save, backups |

## Input guard

`src/ui/input-guard.js` stops on-screen content being highlighted, copied, dragged or inspected. Highlighting, copy, cut and Select All still work inside editable form fields. The right-click menu is disabled everywhere. Browser shortcuts for Save page, View source, Print and developer tools are blocked. The app's own Print / PDF, Export CSV and backup downloads are unaffected.

It is a deterrent for everyday use, not a security boundary.

## Views (cash, committed, forecast; cash or accrual basis)

`src/projection/views.js` decides which transactions the dashboard, KPIs, reports and CSV exports include, and when they count. `src/ui/view-filter.js` draws the filter bar on the dashboard and on Reports; both bars share one saved view.

- **Actual cash**: only paid or received amounts, on the date they were paid.
- **Actual + committed**: adds approved and due items, plus the unpaid part of partly paid items.
- **Actual + committed + forecast**: the planning view, unchanged from before. It is the only view in which grid figures can be edited.
- **Custom**: tick any mix of paid, due, approved, forecast, pending approval and draft.
- **Accrual basis**: income and costs count in full on the date they were incurred, or the invoice date for debtors and creditors, whether paid or not. Registered fixed assets count as depreciation instead of their purchase payment.

Overdraft checks and low-cash warnings always use the planning view.

## CAPEX planner (when is it safe to buy?)

Fixed assets › **Plan a purchase** (also New entry › Plan a purchase, or press `P`).

- **Safe** means closing cash stays at or above the project's low-cash level
  (Settings › Defaults & warnings) in every period from the first payment
  onward, with no overdraft. Only paid, due and approved items count;
  forecasts are not relied on.
- It checks the date you choose, then finds the **earliest safe date** for
  paying cash and for hire purchase, and compares their total cost.
- **Hire purchase terms:** deposit (amount or %), term in months, annual
  interest rate (flat or reducing balance), balloon with the last instalment,
  and once-off fees paid with the deposit.
- **Record** adds the asset at its cash price plus its payments: one CAPEX
  payment, or the HP deposit and capital instalments on the CAPEX account and
  interest and fees on the chosen OpEx account (default 7010 Interest & Finance Charges, under 7000 Finance Costs; added once to older projects, or 7100/7110 if 7000 is taken). Payments are Approved (or
  Pending approval for staff who cannot approve). On accrual basis the capital
  payments are replaced by depreciation; interest stays a cost.
- **Save plan** keeps a plan for later without recording anything. Saved
  plans are per project; open, re-check or delete them from
  Reports › **CAPEX plans**.

## CAPEX plans report

Reports › **CAPEX plans** (active project):

- **Saved plans**, checked again against today's projection: whether paying
  cash or hire purchase is safe on the plan date, the earliest safe date for
  each, the HP upfront payment and instalment, HP total cost and how much
  more HP costs than cash. Plans that were recorded are marked *Recorded*.
- **Recorded planner purchases**: capital paid and still owed, interest and
  fees paid and still to come, the next payment, overdue payments, what falls
  due in the next 12 months, and today's book value.

## Profit & loss, balance sheet and trial balance

Reports › **Profit & loss**, **Balance sheet** and **Trial balance**. These
use their own filters: period (from / to, or a quick period), project (any
project, or **All projects**, combined per currency with a separate
statement for each currency and no conversion), and what to include
(actual; + committed; + forecast).

They are drawn up on the **accrual basis** from a double-entry journal that
LedgerFlow derives from what you already enter; data entry does not change.

| What you entered | How it is booked |
| --- | --- |
| Opening bank balance | Bank / Capital introduced, on the project start date |
| Income or expense entry | Income or expense on its date, against accrued income or accruals; the paid part moves the bank on the paid date |
| Debtor invoice / creditor bill | Income or expense on the invoice date, against trade debtors or creditors; settlements move the bank |
| Fixed asset | At cost; monthly depreciation (as in the asset register) to accumulated depreciation |
| Hire purchase | Asset at cost against the HP liability; capital instalments reduce it; interest and fees are finance costs. The part due within 12 months is a current liability |
| Asset sale | Cost and depreciation removed; gain or loss on disposal; proceeds against the bank or a debtor |

- **P&L:** revenue (the first income group), cost of sales (expense groups
  coded 5xxx) to gross profit, other income, operating expenses (including
  depreciation and disposal gains or losses), finance costs (7xxx or
  interest/finance accounts), net profit.
- **Balance sheet** as at the *To* date: fixed assets at cost less
  depreciation, current assets and liabilities (a negative bank balance shows
  as an overdraft), long-term HP, and capital and reserves (capital
  introduced, retained earnings from before the *From* date, profit for the
  period). It always balances; the page shows the check.
- **Trial balance** as at the *To* date: balance-sheet accounts at that date,
  income and expenses for the period, earlier profit as retained earnings.
- Drafts, items pending approval, cancelled and reversed items are never
  included. Debtor and creditor invoices and registered assets always are.

## Customer & supplier credit and ledger cards

Debtors & creditors has a **Customers & suppliers** tab: one list entry per
customer or supplier (names already on invoices were turned into the list
the first time the app opened). Paying more than an invoice, **Receive money
on account** and **Pay supplier in advance** hold the money as credit, which
is used on that party's oldest open invoice first. **Refund credit** pays it
back. Each party has a **ledger card** with a running balance and age bands
(set in Settings → Defaults), and **Print statement** prints it for the party.

Code: `src/arap/credit-engine.js` (pure rules, plus `checkCreditIntegrity`,
which proves every credit movement and its cash entry are tied together),
`src/arap/parties.js` (list, credit dialog, merge) and
`src/arap/ledger-card.js`. Tables: `parties`, `party_credits`; columns
`arap_items.party_id`, `transactions.credit_id`. On the Balance Sheet, credit
shows as *Customer credits held* (2160) and *Advances to suppliers* (1160).
Tests: `tests/party-credits.test.cjs`, `tests/ledger-card.test.cjs`,
`tests/age-bands.test.cjs`.

## Help

Press **F1** on any screen, or click **Help** in the top bar. The help opens
beside the screen (over it on narrow screens) at the page for that screen; an
open form stays open and keeps what you typed. Search the whole book, follow
links, and use **Take me there** to open the screen a page is about. **Open
as a book** reads it from the start, with contents, ← / → page turning,
bookmarks, and printing of a chapter or the whole book. Help works offline.

Content lives in `src/help/chapters/`, one Markdown file per chapter; file
names sort into book order. A file starts with front matter:

```
---
chapter: daily-work.dashboard
part: Daily work
title: The dashboard and cash grid
---
```

Each page is a `## Title` followed by
`<!-- id: page-id | screens: dashboard | keywords: word, word -->` and its
text. Keep ids stable: other pages link to them. Extra markup:
`[[Go: reports:PNL]]` (Take me there; a route from `src/ui/router.js`, or
`reports:<TAB>`, `settings:<TAB>`, `entry-form:IN|OUT|CAPEX`,
`capex-planner`), and `[text](help:page-id)` for a link to another page.
Keep pages under 250 words. `tests/help-content.test.cjs` checks all of
this when you run `npm test`, including that every screen has a page (put
its key, such as `reports:PNL`, in the page's `screens`).

- **Show me:** give the control `data-help="some-name"` (in `index.html` or
  the JS template that draws it), then write
  `[[Show me: some-name | A short note.]]` in a page. If the control lives
  on another screen, LedgerFlow goes to the page's first Take me there
  screen first; add the name to `TARGET_ROUTES` in `src/help/spotlight.js`
  if no page says where it is.
- **Glossary words:** add `- **Term** — meaning` to
  `src/help/chapters/06a-glossary.md`, then mark the word in a page with
  `{{Term}}` or `{{Term|shown text}}`. Case does not matter.
- **(?) buttons:** `<button type="button" class="help-q"
  data-help-page="page-id" aria-label="Help: topic">?</button>` next to a
  control opens help at that page.

## Data file, automatic backups and change log

Data & backup (Chrome or Edge on a computer: the installed app, a browser
tab or the downloaded `.html` file; phones and tablets cannot write files).

- **Data file:** every change is saved to a `.sqlite` file you choose.
- **Several computers, one at a time:** put the data file in OneDrive or
  Google Drive and use *Open existing data file* on each computer. Before
  every save LedgerFlow checks the file; when you come back to the app (and
  every 20 seconds while it is in front) it loads changes saved on the other
  computer. If both changed, it asks which copy to keep and keeps the other
  as a safety copy. An unchanged app never rewrites the file, so two open
  computers do not keep re-saving to each other.
- **Automatic backups:** choose a backup folder. After every change
  LedgerFlow writes `LedgerFlow-backup-YYYY-MM-DD_HH-MM-SS.sqlite` (saves in
  the same second share one copy) and keeps the newest 20–500 (default 50).
  Restore one with *Restore from a backup*.
- **Change log:** `LedgerFlow-change-log.csv` in the same folder gets one row
  per change (log id, date and time, user, project, action, reference,
  statuses, amount, details). Opens in Excel; never trimmed; rows are not
  repeated when several computers write to it.
- Saving happens only while LedgerFlow is open; a web app cannot run after it
  is closed. After Chrome restarts, click *Reconnect* once for the file and
  the folder.

## Install as an app (PWA) and hosting

**Computers and tablets only.** On a phone (screen shorter side under 600px
with touch, or a mobile browser) LedgerFlow shows a message instead of the
app, does not start and offers no install. The check is in a small script at
the top of `index.html`; it uses the screen size, so a narrow window on a
computer still opens the app. Tablets get the full app (they cannot save to a
file or backup folder; they use Download backup file).

The app lives at https://ledgerflow.seigencl.com. The old address
https://cashflow.pages.dev opens the new one (the same page), set in a
small script at the top of `index.html`. Cloudflare preview links
(`xyz.cashflow.pages.dev`) are not redirected.

LedgerFlow can be installed like an app (Start menu, desktop, phone home
screen) and opens offline, when it is served over **https**. Opened as a
file it works as before.

1. `npm run build`
2. Upload the whole `dist` folder (`index.html`, `cashflow_manager.html`,
   `manifest.webmanifest`, `sw.js`, `icons/`) to any static host. With
   **Cloudflare Pages**: Workers & Pages › Create › Pages › *Upload assets*,
   then drag in the `dist` folder. Netlify Drop and GitHub Pages work the same.
3. Open the site address. Chrome or Edge show **Install app** in the sidebar
   (or use the browser menu › Install LedgerFlow). On iPhone or iPad: Share ›
   *Add to Home Screen*.

**From GitHub (publishes on every push):** push this folder to a GitHub
repository, then in Cloudflare: Workers & Pages › Create › Pages › *Connect
to Git*, pick the repository and set **Build command** `npm run build`,
**Build output directory** `dist`. `.nvmrc` pins Node 22 for the build.
`public/_headers` keeps `sw.js` uncached on Cloudflare.

**Install button.** *Install app* appears in the sidebar only in an
ordinary browser tab, and only when the browser offers installation. It
never appears inside the installed app (display mode `standalone`, or an
iPhone/iPad home-screen app), and it goes away as soon as the app is
installed. In a browser tab everything else works the same.

**Browser controls around the installed window.** The title bar of an
installed app (the ⋮ menu with *Open in Chrome*, extension icons, the
back/reload arrows Chrome adds when needed) belongs to Chrome, not to
LedgerFlow, and a web app cannot remove it. LedgerFlow adds no such controls
of its own. Extension icons show only for extensions allowed on the site:
right-click the icon › *This can read and change site data* › *When you
click the extension*.

Each upload gets a new build id, so installed copies pick up the new version
the next time they open online.

**Your data stays on each device.** The hosted site only serves the app
file; entries are kept in that browser's storage on that device and are never
uploaded. A different device or browser starts empty, so move data with
Data & backup (export, then restore on the other device), or link a disk
file. Data in a browser installed copy is separate from data in the file
you open by double-clicking.

LedgerFlow is **single-organisation**, not multi-tenant: one company's
settings and staff on each device, with any number of projects. There is no
server, no shared database and no separation between organisations.

## Troubleshooting

- `npm test` builds the app first, then tests it; `npm run test:quick` skips the build.
- **`npm test` says the browser is not downloaded:** run `npm run test:setup`
  once after Playwright is installed or updated, then `npm test` again.
- **Blank page in development:** `npm run dev` now opens the browser itself,
  normally at http://localhost:5180/. If another project already uses that
  port, Vite picks the next one and opens that instead; an old tab on another
  port may show a different project. Don't open `index.html` itself. If LedgerFlow cannot start it
  now shows "LedgerFlow did not start" with the error in a box you can copy.
- Under `npm run dev` the developer-tools keys (F12, Ctrl+Shift+I) work; the
  built app still blocks them.
