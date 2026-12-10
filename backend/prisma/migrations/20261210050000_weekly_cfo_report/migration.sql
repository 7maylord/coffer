-- AlterEnum
ALTER TYPE "CfoLogKind" ADD VALUE 'WEEKLY_REPORT';

-- CreateTable
CREATE TABLE "WeeklyCfoReport" (
    "id" UUID NOT NULL,
    "organizationId" UUID NOT NULL,
    "weekStart" DATE NOT NULL,
    "payload" JSONB NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "WeeklyCfoReport_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "WeeklyCfoReport_organizationId_weekStart_key" ON "WeeklyCfoReport"("organizationId", "weekStart");

-- AddForeignKey
ALTER TABLE "WeeklyCfoReport" ADD CONSTRAINT "WeeklyCfoReport_organizationId_fkey" FOREIGN KEY ("organizationId") REFERENCES "Organization"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

