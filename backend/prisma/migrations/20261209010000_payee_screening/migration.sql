-- ADR-0026: payee sanctions screening findings and per-payee scan state.
-- CreateEnum
CREATE TYPE "ScreeningLevel" AS ENUM ('STOP', 'HOLD');

-- CreateEnum
CREATE TYPE "ScreeningSource" AS ENUM ('SANCTIONS_ORACLE', 'USDC_BLACKLIST', 'DENY_LIST');

-- AlterTable
ALTER TABLE "Payee" ADD COLUMN     "hopCursorBlock" BIGINT,
ADD COLUMN     "screenedAt" TIMESTAMP(3);

-- CreateTable
CREATE TABLE "ScreeningFinding" (
    "id" UUID NOT NULL,
    "organizationId" UUID NOT NULL,
    "payeeId" UUID NOT NULL,
    "address" TEXT NOT NULL,
    "level" "ScreeningLevel" NOT NULL,
    "source" "ScreeningSource" NOT NULL,
    "counterparty" TEXT NOT NULL DEFAULT '',
    "txHash" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "clearedAt" TIMESTAMP(3),

    CONSTRAINT "ScreeningFinding_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "ScreeningFinding_organizationId_idx" ON "ScreeningFinding"("organizationId");

-- CreateIndex
CREATE UNIQUE INDEX "ScreeningFinding_payeeId_address_level_counterparty_key" ON "ScreeningFinding"("payeeId", "address", "level", "counterparty");

-- AddForeignKey
ALTER TABLE "ScreeningFinding" ADD CONSTRAINT "ScreeningFinding_organizationId_fkey" FOREIGN KEY ("organizationId") REFERENCES "Organization"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ScreeningFinding" ADD CONSTRAINT "ScreeningFinding_payeeId_organizationId_fkey" FOREIGN KEY ("payeeId", "organizationId") REFERENCES "Payee"("id", "organizationId") ON DELETE RESTRICT ON UPDATE CASCADE;

