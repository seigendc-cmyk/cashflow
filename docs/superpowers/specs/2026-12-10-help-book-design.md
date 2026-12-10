# LedgerFlow Help Book — design

Date: 2026-12-10 · Status: approved by the owner in conversation ("yes, go ahead with that design")

## 1. Intent

The owner wants an **interactive, contextual help desk that behaves like a book**,
built into LedgerFlow. People using LedgerFlow should be able to:

- open help on the screen they are on and land on the page about that screen;
- read it like a book: contents, chapters, numbered pages, turn forward and back;
- be shown things, not only told: highlight the real control, jump to the screen,
  explain an accounting word where it appears.

Today the app has only a keyboard-shortcuts dialog (`?`) and a few hint lines.
There is no manual, no search, no per-screen help.

The owner is likely to sell LedgerFlow to small businesses later (on hold), so
the book is written for someone who did not build the app: plain English, no
jargon without the glossary, written from how the app actually behaves.

## 2. Goals

1. A **Help panel** on the right of the app, opened by **F1**, a **Help** button
   in the top bar, or a small **(?)** next to tricky controls. It opens at the
   page for the current screen (and sub-screen: report tab, settings tab, open
   entry form, CAPEX planner). The app stays usable beside it.
2. **Open as a book**: a full-screen reader with the contents on the left and
   the page on the right; page numbers ("Chapter 3 · page 2 of 5"); Prev/Next
   and the arrow keys turn pages; Back/Forward for links followed; one
   bookmark list; it remembers the last page read (per device).
3. **Interactive**:
   - **Show me** — dims the screen and spotlights the real control, with a short
     note beside it; Esc or a click ends it. Opens the right screen first.
   - **Take me there** — opens the screen the page is about.
   - **Glossary words** — marked terms show their meaning on hover/tap/focus;
     click opens the glossary page.
   - **Search** — instant, offline, across all pages; results show the chapter,
     the page title and a snippet with the match marked.
4. **Print** a chapter or the whole book to PDF through the existing print
   layouts (print profiles).
5. First edition of the content (~30 pages), written from the real app:
   - Part 1 Getting started: what LedgerFlow does; your first project; a typical
     day; keeping your data safe.
   - Part 2 Daily work: dashboard and cash grid; adding entries; the stages
     Draft → Forecast → Pending approval → Approved → Due → Settled (and
     Cancelled/Reversed); debtors and creditors; fixed assets and depreciation;
     the CAPEX planner.
   - Part 3 Reports: cash and bank (and bank statement ledger); income and
     expenditure; debtors and creditors aging; profit and loss; balance sheet;
     trial balance; CAPEX plans; the Show and Basis switches; printing and CSV.
   - Part 4 Setting up: projects and currencies; chart of accounts; company
     details and printing; staff, roles and PINs.
   - Part 5 Your data: the data file and several computers; automatic backups
     and the change log; restoring; installing and working offline; computers
     and tablets only.
   - Part 6 Accounting explained: glossary; troubleshooting; common questions.
6. Works offline, on computers and tablets, keyboard-only and with a screen
   reader, like the rest of the app.

## 3. Non-goals (agreed)

- Contacting support / raising tickets.
- AI chat or answers generated on the fly.
- Video.
- Other languages.
- Help that changes by staff role: everyone sees every chapter. (A "Take me
  there" or "Show me" for a screen the user may not open simply says so.)
- Live figures from the user's data inside help pages.

## 4. Anti-goals (failure even if it "works")

- Help that is wrong about the app, or silently drifts out of date when screens
  change. → A test fails if a page's screen, "Show me" target or link no longer
  exists.
- Help that blocks work: the panel must not cover dialogs the user is filling
  in, steal focus unexpectedly, or break existing keyboard shortcuts.
- Slowing start-up: help content must not delay the app starting.
- Breaking the single-file build (`dist/cashflow_manager.html`) or offline use.

## 5. Approaches considered

| | Approach | Trade-off | Decision |
|---|---|---|---|
| A | **Book built into the app** — content in the repo, bundled at build | Offline, knows the current screen, can spotlight real controls, matches the app's look; content changes ship with app releases | **Chosen** |
| B | Separate help website (e.g. help.seigencl.com) | Easy to read and link to; cannot see the current screen or highlight controls; online only; second site to deploy | Rejected |
| C | Third-party help widget (Intercom, Zendesk…) | Monthly cost, online only, data leaves the app, different look | Rejected |

## 6. Decided parts of the how

These were decided (by the owner approving the proposal, or by Claude as the
builder's call where marked):

- **Content as text files in the repo**: one Markdown file per chapter under
  `src/help/chapters/`, each page a level-2 heading section, with a small
  front-matter block per page: `id`, `title`, `screens` (context keys, below),
  `keywords`. Bundled at build time (Vite raw import) so it works offline and in
  the single-file build. *(Claude's call.)*
- **Markup inside pages** is ordinary Markdown plus three small extensions
  *(Claude's call)*:
  - `[[Show me: <target-id> | <note>]]` → Show me button;
  - `[[Go: <route>]]` → Take me there button (`route` = router key such as
    `reports`, `data`, or `reports:PNL`, `settings:STAFF`);
  - `{{term}}` or `{{term|shown text}}` → glossary word.
  Rendered by a small in-house renderer (no new dependency), escaping all text.
- **Context keys**: the router page key, refined by sub-screen where it exists:
  `dashboard`, `register`, `arap`, `assets`, `reports:<TYPE>` (CASH_BANK, PNL,
  BALANCE_SHEET, TRIAL_BALANCE, CAPEX_PLANS, …), `accounts`, `projects`,
  `settings:<TAB>`, `data`, plus dialogs `entry-form`, `capex-planner`.
  Help opens at the first page listing the most specific key, falling back to
  the page key, then to the book's first page.
- **Show me targets** are named with a `data-help="<target-id>"` attribute on
  the real control (added to existing markup; no layout change). The spotlight
  is an overlay with a cut-out around the target, scrolled into view, with the
  note placed beside it and `aria-live` text for screen readers.
- **(?) buttons** next to tricky controls (the Show and Basis switches, the
  entry status field, Data & backup's file/folder cards, the CAPEX planner) open
  the panel at a specific page anchor.
- **Panel**: right side, about 380–420 px on computers; on a tablet in portrait
  it overlays the page full width. Not modal: the app stays usable; Esc closes
  it when focus is inside it. It sits below open dialogs' z-order rules only in
  that a dialog keeps focus; opening help from inside a dialog (F1) is allowed
  and returns focus to the dialog on close.
- **Book reader**: a full-screen dialog using the existing dialog helper (focus
  trap, Esc, focus restore). Contents tree with parts/chapters/pages; current
  page marked; "Chapter n · page k of m"; ←/→ turn pages, Home/End first/last
  page of the chapter.
- **Remembered per device** (localStorage, not the data file): last page,
  bookmarks, panel open/closed. *(Claude's call: help state is about the reader,
  not the business data, so it should not travel in the .sqlite file.)*
- **Search**: simple in-memory index built on first open (titles weighted over
  body, keywords included), no new dependency. *(Claude's call.)*
- **F1** opens help in context (preventing the browser's own F1). The existing
  `?` stays the keyboard-shortcuts dialog, and gains a line "F1 — Help".
- **Print**: "Print this chapter" and "Print the whole book" render the pages
  into the print area and use the default print profile.
- **Delivery in two parts** (agreed):
  1. Panel, book reader, search, contextual opening, F1/Help button, print,
     test harness, and the content of Parts 1–2.
  2. Show me, glossary words, (?) buttons, and the content of Parts 3–6.

## 7. Constraints

- Vite 6 single-file build; no server; works offline; Cloudflare Pages hosting.
- Existing global-bridge pattern for `onclick` handlers and tests.
- Existing dialog helper (`src/ui/dialogs.js`) for focus trap and restore.
- Existing router (`src/ui/router.js`) for screens and `navigate()`.
- Permission guards (`FUNCTION_GUARDS`) apply to navigation; help must not
  bypass them.
- Phones are blocked; tablets and computers supported.
- Tests: Playwright `.test.cjs` files run by `tests/run-all.cjs`; `npm test`
  builds first. The owner runs them on Windows; reloads can close the test
  browser there (see storage/sync-backup tests for the workaround).
- No model identifiers or personal details in content or commits.

## 8. Testing (what "done" means)

- Every context key the app can be in has a help page.
- Every `[[Show me: …]]` target exists as `data-help` in the app; every
  `[[Go: …]]` route exists; every `{{term}}` exists in the glossary; every
  internal link resolves.
- F1 / Help button / (?) open the panel at the expected page for several
  screens and sub-screens; focus returns where it was.
- Book reader: contents, page numbers, Prev/Next/arrow keys, Back/Forward,
  bookmarks and last page survive a restart.
- Search finds pages by title and body text.
- Show me spotlights the control on the right screen and ends on Esc.
- Glossary words show their meaning on hover and keyboard focus.
- No page errors; nothing in help is cut off on a tablet (Galaxy Tab S4,
  iPad Mini) or a 1280-px desktop.
- Start-up time not noticeably changed (help content parsed lazily on first
  open).

## 9. Left to the builder

- Exact visual styling within the existing design system (cards, typography).
- File layout inside `src/help/` and function names.
- Wording of the content, within the chapter list above and checked against
  the app's real behaviour.
- How the spotlight is drawn (overlay technique), as long as it is accessible.
