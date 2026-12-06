-- ADR-0022: NEAR Intents swaps and NEAR transfer evidence are removed.
DROP TABLE "IntentsSwapObservation";
DROP TABLE "IntentsSwap";
DROP TABLE "ExternalTransferEvidence";

-- Open invoices in NEAR assets can no longer be paid; void them.
UPDATE "Invoice"
SET "status" = 'VOID', "version" = "version" + 1
WHERE "currency" LIKE 'near:testnet:%' AND "status" IN ('DRAFT', 'ISSUED');

-- Rows already holding mock:near:usdc are immutable history (ledger, policy,
-- proposal and payroll triggers forbid rewriting them) and are left as they are.
-- That asset is no longer registered, so policies using it read as inactive.

-- Pending outbox work for removed NEAR assets cannot be processed any more.
-- Park it (available only in year 9999) with a visible error code instead of deleting it,
-- so operators still see it and nothing is reported as done.
UPDATE "OutboxEvent"
SET "availableAt" = '9999-12-31T00:00:00Z', "lastErrorCode" = 'ASSET_REMOVED_ADR_0022'
WHERE "publishedAt" IS NULL
  AND ("payload"::text LIKE '%mock:near:usdc%' OR "payload"::text LIKE '%near:testnet:%');
