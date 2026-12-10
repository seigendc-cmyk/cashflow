---
chapter: reports.cash
part: Reports
title: Cash reports
---

## Cash & bank position
<!-- id: report-cash-bank | screens: reports:CASH_BANK | keywords: cash, bank, position, period, closing bank, receipts -->
For each period: the opening bank balance, cash receipts, operating costs ({{OpEx}}), capital spend ({{CAPEX}}), the net movement and the closing bank balance, with totals for the whole horizon.

It answers "how much cash will be in the bank at the end of each period?". The periods are the ones chosen on the dashboard (day, week, month or year, from a start date).

[[Go: reports:CASH_BANK]]

## Bank statement ledger
<!-- id: report-bank-ledger | screens: reports:BANK_LEDGER | keywords: ledger, cashbook, statement, running balance, chronological -->
Every entry in the selected view in date order, like a bank statement, with money in, money out and a running bank balance.

Paid amounts are dated on the day they were paid. Use it to check LedgerFlow against your real bank statement line by line.

On the accrual basis it becomes an accrual ledger, dated when income and costs were incurred.

[[Go: reports:BANK_LEDGER]]

## Income & expenditure
<!-- id: report-income-exp | screens: reports:INCOME_EXP | keywords: income, expenditure, statement, accounts, categories -->
Totals by account for the period: what came in and what went out, grouped as in your chart of accounts.

On the cash basis it is a cash income and expenditure statement. On the accrual basis it counts income and costs when incurred, whether paid or not.

For profit on the proper accrual basis, with depreciation and finance costs, use [Profit & loss](help:report-pnl).

[[Go: reports:INCOME_EXP]]

## Debtors & creditors aging
<!-- id: report-aging | screens: reports:WORKING_CAP | keywords: aging, overdue, debtors, creditors, working capital, 30 60 days -->
Open invoices and bills, sorted by how late they are: **Not yet due**, **1–30 days overdue**, **31–60 days overdue** and **60+ days overdue**, with the total outstanding.

Chase the oldest {{debtor|debtors}} first. This report lists open items, so the Show and Basis switches do not change it.

[[Go: reports:WORKING_CAP]]

## Fixed assets register report
<!-- id: report-assets | screens: reports:FIXED_ASSETS | keywords: assets, register, depreciation, book value, cost -->
Every fixed asset with its purchase date, cost, residual value, life, monthly depreciation, depreciation to date and book value today, and who it is allocated to.

Use it for insurance, audits and asset counts. See [depreciation and selling an asset](help:assets-depreciation).

[[Go: reports:FIXED_ASSETS]]
