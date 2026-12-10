---
chapter: daily-work.dashboard
part: Daily work
title: The dashboard and cash grid
---

## The dashboard at a glance
<!-- id: dashboard-overview | screens: dashboard | keywords: kpi, projection, available cash, lowest point, commitments -->
The dashboard answers two questions: how much cash do I have now, and how much will I have later?

**Projection** (top row) covers the periods shown in the grid: opening cash, cash-ins, operating costs, capital spend, the projected closing balance and the **lowest point**, the period where cash is lowest.

**Cash position today** (second row):

- **Actual cash (settled)**: opening balance plus everything received, less everything paid.
- **Approved commitments**: what you have agreed to pay but not yet paid ({{committed}}).
- **Available cash**: actual cash less approved commitments.
- **Owed to you** and **You owe**: open debtors and creditors.

The filter bar above chooses which entries count, from actual cash only up to the full plan with forecasts. See [what the views mean](help:dashboard-views).

## The cashflow grid
<!-- id: dashboard-grid | screens: dashboard | keywords: grid, period, week, month, opening balance, cell, opex funded -->
The **Cashflow projection** grid has one row per account and one column per period.

- **Period** chooses day, week, month or year; **From** and **Number of periods** choose the range.
- Click a sub-account cell to change its amount. Hover over a cell with entries to see their notes and priority.
- **Clear figures** removes all entries, debtors and creditors and the opening balance from this project, after asking. Accounts and settings stay. Make a backup first.
- **OpEx funded by** sets the rule for operating costs: **Opening only** blocks costs above the cash brought forward; **Opening + cash-ins** also allows that period's receipts. If an entry breaks the rule, an **Overdraft blocked** message explains why.

Cells can be changed only in the planning view.

## What the views mean
<!-- id: dashboard-views | screens: | keywords: view, filter, actual, committed, forecast, accrual, cash basis -->
The filter bar decides which entries count, and when.

**Show** chooses which entries count. [[Show me: dashboard-show-switch | Show: which entries count.]]

- **Actual cash**: only money already paid or received, on the day it moved.
- **Actual + committed**: adds approved and due items, and the unpaid part of partly settled items.
- **Actual + committed + forecast**: the full plan. Only in this view can grid figures be changed.
- **Custom**: tick any mix of stages.

**Basis** chooses when they count. {{Accrual|Accrual basis}} counts income and costs on the date they were incurred (or the invoice date), whether paid or not, and shows fixed assets as depreciation instead of the purchase payment. [[Show me: dashboard-basis-switch | Basis: count them when paid (cash), or when incurred (accrual).]]

Low-cash warnings always use the full plan.

[[Go: dashboard]]
