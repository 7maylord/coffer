-- CreateEnum
CREATE TYPE "RampOrderStatus" AS ENUM ('QUOTED', 'AWAITING_FIAT', 'PROCESSING', 'DELIVERED', 'FAILED', 'EXPIRED', 'MISMATCH');

-- CreateTable
CREATE TABLE "RampOrder" (
    "id" UUID NOT NULL,
    "organizationId" UUID NOT NULL,
    "provider" TEXT NOT NULL,
    "providerOrderId" TEXT,
    "fiatCurrency" TEXT NOT NULL,
    "fiatAmountMinor" DECIMAL(78,0) NOT NULL,
    "usdcAtomic" DECIMAL(78,0) NOT NULL,
    "destination" TEXT NOT NULL,
    "quoteExpiresAt" TIMESTAMP(3) NOT NULL,
    "confirmedAt" TIMESTAMP(3),
    "instructions" JSONB,
    "status" "RampOrderStatus" NOT NULL DEFAULT 'QUOTED',
    "txHash" TEXT,
    "failureCode" TEXT,
    "createdByUserId" UUID NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "RampOrder_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "RampOrder_amounts_positive" CHECK ("fiatAmountMinor" > 0 AND "usdcAtomic" > 0),
    CONSTRAINT "RampOrder_confirmed" CHECK (("status" = 'QUOTED') = ("confirmedAt" IS NULL))
);

-- CreateIndex
CREATE UNIQUE INDEX "RampOrder_provider_providerOrderId_key" ON "RampOrder"("provider", "providerOrderId");
CREATE INDEX "RampOrder_organizationId_confirmedAt_idx" ON "RampOrder"("organizationId", "confirmedAt");
CREATE INDEX "RampOrder_confirmedAt_idx" ON "RampOrder"("confirmedAt");

-- AddForeignKey
ALTER TABLE "RampOrder" ADD CONSTRAINT "RampOrder_organizationId_fkey" FOREIGN KEY ("organizationId") REFERENCES "Organization"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
