BEGIN;

-- Last block whose vault token transfers are reflected in the ledger; NULL until the first sync posts the opening balance.
ALTER TABLE "PayVaultBinding" ADD COLUMN "cashSyncedBlock" DECIMAL(78,0);

COMMIT;
