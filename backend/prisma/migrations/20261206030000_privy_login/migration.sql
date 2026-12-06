BEGIN;

ALTER TABLE "User" ADD COLUMN "privyDid" TEXT;
CREATE UNIQUE INDEX "User_privyDid_key" ON "User"("privyDid");

ALTER TABLE "WalletAccount" ALTER COLUMN "lastPublicKey" DROP NOT NULL;

DROP TABLE "AuthChallenge";

-- NEAR-account invites cannot be accepted after Privy login; they are short-lived, so drop them.
DELETE FROM "OrganizationInvite";
ALTER TABLE "OrganizationInvite"
  DROP COLUMN "targetNearAccountId",
  DROP COLUMN "network",
  ADD COLUMN "targetEmail" TEXT NOT NULL,
  ADD CONSTRAINT "OrganizationInvite_targetEmail_lowercase"
    CHECK ("targetEmail" = lower("targetEmail") AND length("targetEmail") <= 254);
CREATE INDEX "OrganizationInvite_targetEmail_expiresAt_idx" ON "OrganizationInvite"("targetEmail", "expiresAt");

COMMIT;
