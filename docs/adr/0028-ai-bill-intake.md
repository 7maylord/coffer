# ADR-0028: Read bill photos into checked proposals

- **Status:** Accepted
- **Date:** 2026-12-10
- **Requirements:** PRD §3.1 feature 5, FR-AI-004–006, ADR-0020 bounded autopay, ADR-0023 DeepSeek, ADR-0026 screening, ADR-0027 CFO log
- **Gate:** local evidence. The DeepSeek path is checked manually with a synthetic bill image only.

## Context

A person types each vendor bill into the bills form; the browser hashes the
file and `POST /vault/bills` books it. Booked bills can be autopaid within the
vault's caps (ADR-0020). Syncly lets an AI read a photographed bill and warn
about duplicates, unusual amounts and a changed payee before booking.

DeepSeek's `deepseek-flash` model, which Coffer already uses, accepts JPEG,
PNG, GIF and WebP images in Chat Completions as inline base64 data URLs
(api-docs.deepseek.com/guides/vision, read 2026-12-10).

## Decision

1. **`POST /v1/orgs/:orgId/vault/bills/intake`** (`bill:write`, CSRF) takes one
   image, at most 4 MB, and returns a proposal. It books nothing and creates no
   payee. The person reviews the pre-filled form and submits it through the
   existing booking route, so payee pinning, screening and autopay caps apply
   unchanged.
2. **The model only extracts:** vendor name, payout address, amount, due date
   and invoice number, validated by a strict schema. The amount is converted to
   integer atomic units by the exact decimal parser; more decimals than the
   asset has are rejected.
3. **Code does the checks**, from the business's own records: same document
   fingerprint (`DUPLICATE_DOCUMENT`), same payee and amount within 60 days
   (`POSSIBLE_DUPLICATE`), more than 3× the median of the payee's last 10 bills
   with at least 3 on record (`UNUSUAL_AMOUNT`), unknown vendor (`NEW_PAYEE`),
   address differing from the pinned one (`PAYEE_ADDRESS_CHANGED`) and no
   address found (`ADDRESS_MISSING`).
4. **The image is not stored or logged.** Only its SHA-256 is kept, the same
   fingerprint the form already sends. It is sent inline to DeepSeek, never as
   a URL or uploaded file.
5. **Each reading is a `BILL_INTAKE` entry in the CFO log** (ADR-0027) with the
   fingerprint, extraction, flags, provider and model.
6. `AI_BILL_READER=mock|deepseek`, default `mock`. DeepSeek needs
   `DEEPSEEK_API_KEY` and `CFO_LOG_SIGNING_KEY`.

## Consequences

- Bill images reach a third party with no confidentiality guarantee; demos use
  synthetic bills only. Output is unattested (ADR-0023).
- A misread amount or address can only pre-fill a form a person submits; a
  changed address is still held for the owner by payee pinning.
- Deferred: PDFs (DeepSeek reads images only), multi-page bills, keeping the
  image, email intake.
