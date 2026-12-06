BEGIN;

-- CreateEnum
CREATE TYPE "PayeeStatus" AS ENUM ('PENDING_FIRST_APPROVAL', 'PINNED', 'ADDRESS_CHANGED_HOLD');

-- CreateEnum
CREATE TYPE "VendorBillStatus" AS ENUM ('HELD', 'QUEUED', 'BOOKED', 'PROPOSED', 'PAID', 'CANCELLED', 'UNKNOWN');

-- CreateTable
CREATE TABLE "PayVaultBinding" (
    "id" UUID NOT NULL,
    "organizationId" UUID NOT NULL,
    "chainId" INTEGER NOT NULL,
    "factoryAddress" TEXT NOT NULL,
    "vaultAddress" TEXT NOT NULL,
    "ownerAddress" TEXT NOT NULL,
    "assetId" TEXT NOT NULL,
    "organizationCommitment" TEXT NOT NULL,
    "ownerSignature" TEXT NOT NULL,
    "fromBlock" DECIMAL(78,0) NOT NULL,
    "verifiedAt" TIMESTAMP(3) NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "PayVaultBinding_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "Payee" (
    "id" UUID NOT NULL,
    "organizationId" UUID NOT NULL,
    "vendorRef" TEXT NOT NULL,
    "address" TEXT NOT NULL,
    "pendingAddress" TEXT,
    "status" "PayeeStatus" NOT NULL DEFAULT 'PENDING_FIRST_APPROVAL',
    "pinnedAt" TIMESTAMP(3),
    "addressConfirmedById" UUID,
    "addressConfirmedAt" TIMESTAMP(3),
    "version" INTEGER NOT NULL DEFAULT 1,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "Payee_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "VendorBill" (
    "id" UUID NOT NULL,
    "organizationId" UUID NOT NULL,
    "payeeId" UUID NOT NULL,
    "billKey" TEXT NOT NULL,
    "payeeAddress" TEXT NOT NULL,
    "assetId" TEXT NOT NULL,
    "amountAtomic" DECIMAL(78,0) NOT NULL,
    "documentSha256" TEXT NOT NULL,
    "dueAt" TIMESTAMP(3),
    "status" "VendorBillStatus" NOT NULL,
    "routeReasons" JSONB NOT NULL DEFAULT '[]',
    "pendingAction" TEXT,
    "pendingTxHash" TEXT,
    "pendingSentAt" TIMESTAMP(3),
    "paidTxHash" TEXT,
    "paidAt" TIMESTAMP(3),
    "paidBy" TEXT,
    "journalId" UUID,
    "idempotencyKey" TEXT NOT NULL,
    "requestDigest" TEXT NOT NULL,
    "createdById" UUID NOT NULL,
    "version" INTEGER NOT NULL DEFAULT 1,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "VendorBill_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "PayVaultBinding_organizationId_key" ON "PayVaultBinding"("organizationId");

-- CreateIndex
CREATE UNIQUE INDEX "PayVaultBinding_chainId_vaultAddress_key" ON "PayVaultBinding"("chainId", "vaultAddress");

-- CreateIndex
CREATE INDEX "Payee_organizationId_status_idx" ON "Payee"("organizationId", "status");

-- CreateIndex
CREATE UNIQUE INDEX "Payee_id_organizationId_key" ON "Payee"("id", "organizationId");

-- CreateIndex
CREATE UNIQUE INDEX "Payee_organizationId_vendorRef_key" ON "Payee"("organizationId", "vendorRef");

-- CreateIndex
CREATE UNIQUE INDEX "VendorBill_billKey_key" ON "VendorBill"("billKey");

-- CreateIndex
CREATE INDEX "VendorBill_organizationId_status_createdAt_idx" ON "VendorBill"("organizationId", "status", "createdAt");

-- CreateIndex
CREATE INDEX "VendorBill_payeeId_status_idx" ON "VendorBill"("payeeId", "status");

-- CreateIndex
CREATE UNIQUE INDEX "VendorBill_id_organizationId_key" ON "VendorBill"("id", "organizationId");

-- CreateIndex
CREATE UNIQUE INDEX "VendorBill_organizationId_idempotencyKey_key" ON "VendorBill"("organizationId", "idempotencyKey");

-- AddForeignKey
ALTER TABLE "PayVaultBinding" ADD CONSTRAINT "PayVaultBinding_organizationId_fkey" FOREIGN KEY ("organizationId") REFERENCES "Organization"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Payee" ADD CONSTRAINT "Payee_organizationId_fkey" FOREIGN KEY ("organizationId") REFERENCES "Organization"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "VendorBill" ADD CONSTRAINT "VendorBill_organizationId_fkey" FOREIGN KEY ("organizationId") REFERENCES "Organization"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "VendorBill" ADD CONSTRAINT "VendorBill_payeeId_organizationId_fkey" FOREIGN KEY ("payeeId", "organizationId") REFERENCES "Payee"("id", "organizationId") ON DELETE RESTRICT ON UPDATE CASCADE;


-- Money and identifiers are validated in the database too, not only in the API.
ALTER TABLE "VendorBill" ADD CONSTRAINT "VendorBill_amount_positive" CHECK ("amountAtomic" > 0);
ALTER TABLE "VendorBill" ADD CONSTRAINT "VendorBill_document_sha256" CHECK ("documentSha256" ~ '^[0-9a-f]{64}$');
ALTER TABLE "VendorBill" ADD CONSTRAINT "VendorBill_bill_key" CHECK ("billKey" ~ '^0x[0-9a-f]{64}$');
ALTER TABLE "VendorBill" ADD CONSTRAINT "VendorBill_payee_address" CHECK ("payeeAddress" ~ '^0x[0-9a-f]{40}$');
ALTER TABLE "Payee" ADD CONSTRAINT "Payee_address" CHECK ("address" ~ '^0x[0-9a-f]{40}$');
ALTER TABLE "Payee" ADD CONSTRAINT "Payee_pending_address" CHECK ("pendingAddress" IS NULL OR "pendingAddress" ~ '^0x[0-9a-f]{40}$');
ALTER TABLE "PayVaultBinding" ADD CONSTRAINT "PayVaultBinding_addresses" CHECK (
  "vaultAddress" ~ '^0x[0-9a-f]{40}$' AND "ownerAddress" ~ '^0x[0-9a-f]{40}$' AND "factoryAddress" ~ '^0x[0-9a-f]{40}$'
);

COMMIT;
