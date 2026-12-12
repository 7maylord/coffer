-- CreateEnum
CREATE TYPE "X402PaymentState" AS ENUM ('SENT', 'SETTLEMENT_CLAIMED', 'SETTLED', 'DECLINED', 'UNKNOWN', 'EXPIRED', 'MISMATCH');

-- AlterEnum
ALTER TYPE "AgentPurchaseStatus" ADD VALUE 'PAYMENT_PENDING';

-- AlterTable
ALTER TABLE "AgentPurchase" ADD COLUMN     "paymentTxHash" TEXT;

-- CreateTable
CREATE TABLE "X402Payment" (
    "id" UUID NOT NULL,
    "organizationId" UUID NOT NULL,
    "purchaseId" UUID NOT NULL,
    "attempt" INTEGER NOT NULL,
    "payer" TEXT NOT NULL,
    "payTo" TEXT NOT NULL,
    "asset" TEXT NOT NULL,
    "amountAtomic" DECIMAL(78,0) NOT NULL,
    "nonce" TEXT NOT NULL,
    "validBefore" TIMESTAMP(3) NOT NULL,
    "fromBlock" DECIMAL(78,0) NOT NULL,
    "authorization" JSONB NOT NULL,
    "signatureDigest" TEXT NOT NULL,
    "state" "X402PaymentState" NOT NULL DEFAULT 'SENT',
    "claimedTxHash" TEXT,
    "settledTxHash" TEXT,
    "deliverable" JSONB,
    "failureCode" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "X402Payment_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "X402Payment_nonce_key" ON "X402Payment"("nonce");

-- CreateIndex
CREATE INDEX "X402Payment_state_validBefore_idx" ON "X402Payment"("state", "validBefore");

-- CreateIndex
CREATE UNIQUE INDEX "X402Payment_purchaseId_attempt_key" ON "X402Payment"("purchaseId", "attempt");

-- AddForeignKey
ALTER TABLE "X402Payment" ADD CONSTRAINT "X402Payment_purchaseId_organizationId_fkey" FOREIGN KEY ("purchaseId", "organizationId") REFERENCES "AgentPurchase"("id", "organizationId") ON DELETE RESTRICT ON UPDATE CASCADE;
