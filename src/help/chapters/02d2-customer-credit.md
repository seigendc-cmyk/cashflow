---
chapter: daily-work.credit
part: Daily work
title: Customer credit and ledger cards
---

## Recording a payment of more than is owed
<!-- id: arap-overpay | screens: arap | keywords: overpayment, overpaid, paid too much, extra, credit, advance, change -->
A customer may pay more than an invoice, or you may pay a supplier more than a bill.

1. Choose **Receive / Schedule** (or **Pay / Schedule**) on the invoice.
2. Enter the whole amount that moved, and choose **Mark paid and post to cashflow**.
3. A note shows how much more than owed it is. Choose **Apply to cashflow**.

The invoice is paid in full. The extra is kept as {{credit on account}} and is used on that customer's oldest open invoice first, now and whenever you add a new one. Using credit is not new cash, so it is never counted twice.

Only money that has moved can create credit: **Update the scheduled date / amount** never does.

[[Go: arap]]

## Recording money on account and refunds
<!-- id: arap-on-account | screens: arap | keywords: on account, prepayment, deposit, advance, refund, pay back, credit -->
Money can arrive before there is any invoice.

1. Choose **Receive money on account** (or **Pay supplier in advance**). [[Show me: receive-on-account | Record money before there is an invoice.]]
2. Choose the customer or type a new name, then the **Date**, **Amount** and **Account**.
3. Choose **Save**.

It shows in the cashflow as real cash on that day, and waits as credit until an invoice uses it.

To pay credit back, open the customer's {{ledger card}} and choose **Refund credit**. For a supplier, **Record refund** records money they paid back. A refund can't be more than the credit held.

[[Go: arap]]

## Customers, suppliers and ledger cards
<!-- id: arap-parties | screens: arap:PARTIES | keywords: customer list, supplier list, merge, statement, ledger card, account card, print statement, contact -->
The **Customers & suppliers** tab lists everyone you invoice or buy from, with their open balance and credit held. [[Show me: parties-list | Everyone you deal with, their balance and credit.]]

- **+ Add customer** or **+ Add supplier** adds one with phone, email and address. A new name typed on an invoice is added for you.
- **Merge** joins two spellings of the same name. Invoices and credit move to the one you keep.
- **Delete** only works for a name with no invoices or credit.

**Ledger card** lists every invoice, payment, credit and refund with a running balance, and the open invoices by {{age bands|age band}}. **Print statement** prints the same lines with your business name, without accounts or notes, to send to the customer.

[[Go: arap]]

## Setting the age bands
<!-- id: settings-age-bands | screens: settings:DEFAULTS | keywords: aging, ageing, overdue, days past due, bands, buckets -->
{{Age bands}} group open invoices by how many days past their due date they are. They are used on ledger cards and in the **Debtors & creditors aging** report.

1. Open **Settings** and the **Defaults** tab.
2. In **Age bands**, type where each band ends in days, for example 4, 8. [[Show me: age-bands-field | Where each band ends, in days past due.]]
3. Choose **Save Defaults & Warnings**.

4, 8 gives: Current, 1–4 days, 5–8 days and Over 8 days.

[[Go: settings:DEFAULTS]]
