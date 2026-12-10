-- CreateEnum
CREATE TYPE "CfoLogKind" AS ENUM ('PROPOSAL', 'DECISION', 'AGENT_DECISION', 'FORECAST');

-- CreateTable
CREATE TABLE "CfoLogEntry" (
    "id" UUID NOT NULL,
    "organizationId" UUID NOT NULL,
    "sequence" INTEGER NOT NULL,
    "kind" "CfoLogKind" NOT NULL,
    "entityId" TEXT NOT NULL,
    "payload" JSONB NOT NULL,
    "prevHash" TEXT NOT NULL,
    "entryHash" TEXT NOT NULL,
    "signature" TEXT,
    "signer" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "CfoLogEntry_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "CfoLogEntry_entryHash_key" ON "CfoLogEntry"("entryHash");

-- CreateIndex
CREATE UNIQUE INDEX "CfoLogEntry_organizationId_sequence_key" ON "CfoLogEntry"("organizationId", "sequence");

-- AddForeignKey
ALTER TABLE "CfoLogEntry" ADD CONSTRAINT "CfoLogEntry_organizationId_fkey" FOREIGN KEY ("organizationId") REFERENCES "Organization"("id") ON DELETE RESTRICT ON UPDATE CASCADE;


-- ADR-0027: append-only, with the same test-reset bypass as the audit chain.
CREATE TRIGGER "CfoLogEntry_append_only"
BEFORE UPDATE OR DELETE ON "CfoLogEntry"
FOR EACH ROW EXECUTE FUNCTION reject_audit_mutation();
