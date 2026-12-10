# ADR-0029: Invoice drafts from one sentence, invoice reminders, Monday CFO report

- **Status:** Accepted
- **Date:** 2026-12-10
- **Requirements:** PRD §3.1 feature 6, FR-INV-004, FR-AI-004–006, ADR-0023, ADR-0027 CFO log, ADR-0028 bill intake
- **Gate:** local evidence. No email is sent; reminders use a mock sender.

## Context

The 7-day cash forecast is built (ADR-0027). The rest of PRD feature 6 is an
invoice drafted from one sentence, automatic reminders and a Monday CFO report.
Coffer has no email provider, and real email needs explicit approval. Only the
hash of an invoice's public pay token is stored, so the server cannot rebuild
the pay link after the invoice is issued.

## Decision

1. **Invoice from one sentence.** `POST /v1/orgs/:orgId/invoices/draft-from-text`
   takes up to 500 characters and a currency and returns a proposal: customer,
   line items and due date. The model only extracts. Amounts are converted to
   integer atomic units by the exact decimal parser, and invalid output is
   refused. Nothing is created: the person saves a draft through the normal
   create route, and issuing stays a separate human step. The provider follows
   `AI_CFO_PROVIDER`. Each draft is an `INVOICE_DRAFT` CFO log entry under a
   random draft id. Because the log is append-only and can never be erased, it
   holds no personal data: only currency, line amounts, due date, provider and
   model. It holds no sentence, no hash of it (a short sentence's hash can be
   guessed), and no customer name, email or line description.
2. **Reminders** are deterministic: `DUE_SOON` three days before the due date,
   `DUE_TODAY`, and `OVERDUE` seven days after, only for issued invoices whose
   customer has an email. A unique `(invoiceId, kind)` row means each goes out
   at most once. Delivery goes through a `ReminderSender`; the only one is a
   mock that records the reminder and sends nothing. Reminders point to the
   link in the original invoice instead of rebuilding it.
3. **Monday CFO report** is deterministic: on Mondays from 08:00 UTC each
   business gets one report for the week, holding the 7-day forecast, overdue
   invoices, bills waiting on the owner and last week's reminders. One row per
   business per week, written with a `WEEKLY_REPORT` CFO log entry in the same
   transaction.
4. One in-process sweep runs both every hour, alongside the existing outbox
   processors.

## Consequences

- No customer is contacted until a real email provider is chosen and approved.
- Sentences may name customers; with `AI_CFO_PROVIDER=deepseek` they reach
  DeepSeek with no confidentiality guarantee (ADR-0023).
- The sweep reads every business each hour; it needs paging past a few
  hundred businesses.
- Deferred: a real email provider, pay links in reminders, recurring invoices,
  AI commentary in the report.
