BEGIN;

CREATE TYPE "VaultInvoiceStatus" AS ENUM ('BOOKING', 'OPEN', 'PAID', 'CANCELLED', 'UNKNOWN');

-- An issued invoice booked on the organization's pay vault: payable once, exactly, and only into the vault.
CREATE TABLE "VaultInvoice" (
    "id" UUID NOT NULL,
    "organizationId" UUID NOT NULL,
    "invoiceId" UUID NOT NULL,
    "invoiceKey" TEXT NOT NULL,
    "docHash" TEXT NOT NULL,
    "vaultAddress" TEXT NOT NULL,
    "amountAtomic" DECIMAL(78,0) NOT NULL,
    "status" "VaultInvoiceStatus" NOT NULL DEFAULT 'BOOKING',
    "pendingAction" TEXT,
    "pendingTxHash" TEXT,
    "pendingSentAt" TIMESTAMP(3),
    "paidTxHash" TEXT,
    "payerAddress" TEXT,
    "paidAt" TIMESTAMP(3),
    "journalId" UUID,
    "version" INTEGER NOT NULL DEFAULT 1,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    CONSTRAINT "VaultInvoice_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "VaultInvoice_amount_positive" CHECK ("amountAtomic" > 0),
    CONSTRAINT "VaultInvoice_invoiceKey_bytes32" CHECK ("invoiceKey" ~ '^0x[0-9a-f]{64}$'),
    CONSTRAINT "VaultInvoice_docHash_bytes32" CHECK ("docHash" ~ '^0x[0-9a-f]{64}$'),
    CONSTRAINT "VaultInvoice_vault_address" CHECK ("vaultAddress" ~ '^0x[0-9a-f]{40}$'),
    CONSTRAINT "VaultInvoice_paid_has_evidence" CHECK ("status" <> 'PAID' OR ("paidTxHash" IS NOT NULL AND "journalId" IS NOT NULL))
);

CREATE UNIQUE INDEX "VaultInvoice_invoiceId_key" ON "VaultInvoice"("invoiceId");
CREATE UNIQUE INDEX "VaultInvoice_invoiceKey_key" ON "VaultInvoice"("invoiceKey");
CREATE INDEX "VaultInvoice_organizationId_status_idx" ON "VaultInvoice"("organizationId", "status");
CREATE UNIQUE INDEX "VaultInvoice_invoiceId_organizationId_key" ON "VaultInvoice"("invoiceId", "organizationId");

ALTER TABLE "VaultInvoice" ADD CONSTRAINT "VaultInvoice_organizationId_fkey" FOREIGN KEY ("organizationId") REFERENCES "Organization"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "VaultInvoice" ADD CONSTRAINT "VaultInvoice_invoiceId_organizationId_fkey" FOREIGN KEY ("invoiceId", "organizationId") REFERENCES "Invoice"("id", "organizationId") ON DELETE RESTRICT ON UPDATE CASCADE;

COMMIT;
