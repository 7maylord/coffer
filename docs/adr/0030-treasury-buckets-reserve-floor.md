# ADR-0030: Treasury buckets and a reserve floor the CFO plans around

- **Status:** Accepted
- **Date:** 2026-12-11
- **Requirements:** PRD §3.1 feature 7, ADR-0020 vault, ADR-0023 AI CFO, ADR-0027 CFO log and forecast
- **Gate:** local evidence. No funds move; buckets are an off-chain check.

## Context

A business wants part of its cash kept aside: a reserve it never spends, and
money set aside for tax or payroll. The CFO should plan only with what is left.
Vault cash lives in the ledger account `VAULT_CASH`, which is synced from the
chain. Approving a CFO proposal reserves its amount on a ledger account, and the
ledger refuses only when `posted − reserved < amount`.

## Decision

1. **Buckets are earmarks on one cash account, not ledger accounts.** A
   `TreasuryBucket` row (account, code, name, amount) sets aside part of that
   account's balance. `RESERVE` is the reserve floor. Other codes such as `TAX`
   are allowed. Operating money is not stored: it is
   `posted − reserved − Σ buckets`. No journal is posted, so `VAULT_CASH` keeps
   matching the chain and reconciliation is unchanged.
2. **The ledger enforces the buckets.** `reserve()` accepts `respectBuckets`.
   The store then reads the bucket total inside the same account lock and
   refuses when `posted − reserved − buckets < amount`. CFO approvals and
   finance agent purchases always pass it, so nothing AI-driven can dip into a
   bucket, even when the floor is raised between proposal and approval. The
   flag is part of the reservation's request digest, so a replay that differs
   only in the flag is a conflict, not a silent reuse.
3. **The CFO plans around the floor.** A proposal larger than operating money
   is refused before the model is called. The model gets the operating total
   and the reserve floor as plain numbers, with no names or payroll data. Its
   output is still only a proposal (ADR-0023).
4. **Bucket changes are signed.** Setting a bucket needs `policy:manage`
   and writes a `TREASURY_BUCKET` CFO log entry with the code and the old and
   new amounts. A bucket can't be set above the account's posted balance.
   Amount 0 removes it.
5. **The forecast shows the floor.** Given an opening balance and a floor, the
   7-day forecast adds a closing balance per day and the first day the balance
   falls below the floor. The weekly report and the CFO page show that date.
   The forecast reads `VAULT_CASH` only.

## Consequences

- Bill payments, payroll and settlement don't pass `respectBuckets`, so the
  floor doesn't block them. They already need a human approval, and blocking
  them would be a payments policy change. The forecast warns instead.
- A balance that falls on chain (for example a bill paid from the vault) can
  leave operating money negative. New CFO approvals are then refused until the
  buckets are lowered or cash comes in.
- Buckets don't exist on chain. Anyone holding the vault keys can still spend
  the reserve. Per-bucket sub-vaults would need a new contract, which is not
  worth it while an off-chain check is enough.
