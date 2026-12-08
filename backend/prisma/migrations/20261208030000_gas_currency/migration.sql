-- ADR-0025: top-ups may be USDC; amounts are atomic units of their currency.
CREATE TYPE "GasCurrency" AS ENUM ('CELO', 'USDC');

ALTER TABLE "GasTopUp" ADD COLUMN "currency" "GasCurrency" NOT NULL DEFAULT 'CELO';
ALTER TABLE "GasTopUp" RENAME COLUMN "amountWei" TO "amountAtomic";
ALTER TABLE "GasTopUp" RENAME CONSTRAINT "GasTopUp_amountWei_check" TO "GasTopUp_amountAtomic_check";
