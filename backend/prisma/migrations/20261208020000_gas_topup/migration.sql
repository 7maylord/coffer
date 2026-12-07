CREATE TYPE "GasTopUpStatus" AS ENUM ('PENDING', 'CONFIRMED', 'FAILED', 'UNKNOWN');

CREATE TABLE "GasTopUp" (
    "id" UUID NOT NULL,
    "organizationId" UUID NOT NULL,
    "agentAddress" TEXT NOT NULL,
    "amountWei" DECIMAL(78,0) NOT NULL,
    "txHash" TEXT NOT NULL,
    "status" "GasTopUpStatus" NOT NULL DEFAULT 'PENDING',
    "sentAt" TIMESTAMP(3) NOT NULL,
    CONSTRAINT "GasTopUp_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "GasTopUp_amountWei_check" CHECK ("amountWei" > 0),
    CONSTRAINT "GasTopUp_agentAddress_check" CHECK ("agentAddress" ~ '^0x[0-9a-f]{40}$'),
    CONSTRAINT "GasTopUp_txHash_check" CHECK ("txHash" ~ '^0x[0-9a-f]{64}$')
);

CREATE UNIQUE INDEX "GasTopUp_txHash_key" ON "GasTopUp"("txHash");
CREATE INDEX "GasTopUp_organizationId_sentAt_idx" ON "GasTopUp"("organizationId", "sentAt");
CREATE INDEX "GasTopUp_sentAt_idx" ON "GasTopUp"("sentAt");
-- At most one top-up in flight per agent.
CREATE UNIQUE INDEX "GasTopUp_one_pending_per_agent" ON "GasTopUp"("agentAddress") WHERE "status" = 'PENDING';

ALTER TABLE "GasTopUp" ADD CONSTRAINT "GasTopUp_organizationId_fkey" FOREIGN KEY ("organizationId") REFERENCES "Organization"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
