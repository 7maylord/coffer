# ADR-0027: Sign and chain AI CFO decisions; add a 7-day cash forecast

- **Status:** Accepted
- **Date:** 2026-12-10
- **Requirements:** PRD §3.1 features 4 and 6 (forecast part), FR-AI-004–006, FR-AUD-001–003, ADR-0011 audit chain, ADR-0023 DeepSeek CFO
- **Gate:** local evidence. No funds move; the signing key never signs a transaction.

## Context

Syncly writes each AI decision into a signed, hash-chained log whose hash goes
into the payment's `reason`, so an outsider can replay it. In Coffer the AI CFO
never pays anyone: bill routing is deterministic (ADR-0026) and CFO output is an
unattested proposal (ADR-0023). Coffer's audit events are already hash-chained
(ADR-0011), but only inside PostgreSQL and without a signature, so nobody
outside the database can check them.

## Decision

1. **One log per business, `CfoLogEntry`.** Kinds: `PROPOSAL` (a validated CFO
   allocation), `DECISION` (a human approved or rejected it), `AGENT_DECISION`
   (the after-payment finance agent's decision) and `FORECAST`.
2. **Chain.** `entryHash = sha256(canonical JSON of {organizationId, sequence,
   kind, entityId, payload, prevHash, createdAt})`, keys sorted, the first entry
   chained to 32 zero bytes. Entries are appended under the same per-business
   advisory lock as the audit chain, in the same transaction as the row they
   describe. Database triggers reject updates and deletes, as for audit events.
3. **Signature.** `CFO_LOG_SIGNING_KEY` signs each `entryHash` as an EIP-191
   message, so anyone can recover the signer with standard EVM tools. The
   owner chose to reuse the contract deployer key (2026-12-10); the backend
   uses it only to sign log hashes, never transactions. It is required when
   `AI_CFO_PROVIDER=deepseek`. In mock mode without it, entries are chained but
   unsigned, and the log says so.
4. **Replay.** Owners and auditors export the log (`GET /ai/cfo/log`). Anyone
   holding an export runs `backend/scripts/verify-cfo-log.mjs` to recompute
   every hash, link and signature. There is no unauthenticated endpoint:
   payloads hold business amounts.
5. **No payment `reason`.** The CFO makes no payment, so no log hash goes on
   chain. Only `CofferPayVault.propose` has a `reason`, and putting a hash there
   would need no contract change if a later feature needs it.
6. **7-day cash forecast, deterministic.** Issued invoices due in the window are
   inflows, unpaid vendor bills due in the window are outflows, per asset, in
   integer atomic units. Overdue items count on day 0; bills without a due date
   are listed as undated. No model runs: arithmetic over due dates does not
   need one. Each forecast is a `FORECAST` log entry.

## Consequences

- Changing, dropping or reordering an exported entry is detected at its
  sequence. The export names the configured signer and is verified against it,
  so an unsigned or foreign-signed row fails; outsiders pass that address to
  the script.
- Cutting entries off the end is **not** detectable from the log alone. An
  outsider must compare the last `entryHash` with one they saw earlier until
  the log head is anchored on chain.
- One key per deployment: rotating `CFO_LOG_SIGNING_KEY` makes older entries
  fail verification until a signer history is added.
- The chain proves what Coffer recorded and when it was signed, not that the
  model's output is correct or private (ADR-0023 still holds).
- Because it is the deployer key, a leak of the backend environment also
  exposes the funded deployer and any contract admin rights it holds. A
  dedicated unfunded key, or a KMS, removes that exposure.
- Someone holding the signing key and database superuser rights can rewrite the
  whole log. Anchoring the log head on chain and moving the key to a KMS are
  later work.
- Deferred: the Monday scheduled report and AI-written forecast commentary.
