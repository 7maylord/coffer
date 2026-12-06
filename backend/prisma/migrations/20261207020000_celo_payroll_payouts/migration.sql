-- ADR-0022: payroll payouts become Celo token transfers. Existing runs were NEAR
-- testnet transfers on synthetic data. In-flight batches return to APPROVED; settled ones stay settled.
-- The unique index on "PayrollPayoutItem"."transactionHash" already exists.
DELETE FROM "PayrollPayoutItem";
DELETE FROM "PayrollPayoutRun";
UPDATE "PayrollBatch" SET "status" = 'APPROVED' WHERE "status" = 'PROCESSING';
