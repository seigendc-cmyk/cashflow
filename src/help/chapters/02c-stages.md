---
chapter: daily-work.stages
part: Daily work
title: The stages of an entry
---

## From draft to settled
<!-- id: stages | screens: register | keywords: status, draft, forecast, pending approval, approved, due, settled, lifecycle -->
Every entry moves through stages: **Draft → Forecast → Pending approval → Approved → Due → Settled**.

- **Draft**: still being prepared. Not counted anywhere.
- **Forecast**: expected. Counts in the projection only, never as actual cash.
- **Pending approval**: waiting for someone to authorise it. Not counted until approved.
- **Approved**: agreed. Counts as a commitment.
- **Due**: an approved item whose date has arrived. LedgerFlow changes Approved to Due on its own.
- **Partially settled**: part paid. The paid part is actual cash; the rest stays projected.
- **Settled**: paid or received. Counts as actual cash.

The **Transactions** screen shows every entry with buttons for the next steps your role allows, and an **Audit log** of every change.

[[Go: register]]

## Settling, cancelling and reversing
<!-- id: settle-cancel-reverse | screens: register | keywords: settle, pay, partial, cancel, reverse, reason, audit -->
In **Transactions**, use the buttons at the end of each row.

- **Settle**: enter the **Amount settled now** and the **Actual payment / receipt date**, then **Confirm Settlement**. Settling less than the full amount marks the item Partially settled.
- **Cancel**: for an item that will not go ahead. A reason is required.
- **Reverse**: for an item that was paid and then undone, such as a bounced payment. A reason is required.

Cancelled and reversed items stay in the list and the audit log, but no longer count.

Debtor and creditor items are settled in **Debtors & creditors** instead.

[[Go: register]]
