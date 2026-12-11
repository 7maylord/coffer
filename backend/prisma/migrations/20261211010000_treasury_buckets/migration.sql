-- AlterEnum
ALTER TYPE "CfoLogKind" ADD VALUE 'TREASURY_BUCKET';

-- CreateTable
CREATE TABLE "TreasuryBucket" (
    "id" UUID NOT NULL,
    "organizationId" UUID NOT NULL,
    "assetId" TEXT NOT NULL,
    "accountId" UUID NOT NULL,
    "code" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "amountAtomic" DECIMAL(78,0) NOT NULL,
    "updatedByUserId" UUID NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "TreasuryBucket_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "TreasuryBucket_amountAtomic_positive" CHECK ("amountAtomic" > 0)
);

-- CreateIndex
CREATE INDEX "TreasuryBucket_organizationId_idx" ON "TreasuryBucket"("organizationId");

-- CreateIndex
CREATE UNIQUE INDEX "TreasuryBucket_accountId_code_key" ON "TreasuryBucket"("accountId", "code");

-- AddForeignKey
ALTER TABLE "TreasuryBucket" ADD CONSTRAINT "TreasuryBucket_accountId_organizationId_assetId_fkey" FOREIGN KEY ("accountId", "organizationId", "assetId") REFERENCES "LedgerAccount"("id", "organizationId", "assetId") ON DELETE RESTRICT ON UPDATE CASCADE;
