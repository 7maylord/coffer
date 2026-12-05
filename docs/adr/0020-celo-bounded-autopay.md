# ADR-0020: Celo bounded autopay vault and payee pinning

- **Status:** Accepted
- **Date:** 2026-12-05
- **Requirements:** FR-AGT-*, FR-PAY-004/005/006, FR-AUD-001
- **Supersedes (in later slices):** ADR-0003, ADR-0013, ADR-0017, ADR-0018, ADR-0019 — NEAR is being dropped
- **Gate:** local and anvil evidence only; no testnet or mainnet deployment is implied

## Context

Coffer is moving from a NEAR hackathon build to a product on Celo. Before
this ADR, agent autonomy was enforced only by Coffer's API: agents proposed
and a human signed every payment. A product claiming "bounded autonomous
agents" needs the bound enforced by a contract the server cannot argue with.

Syncly (MIT, © 2026 Syncly, github.com/neromtoobad) runs this pattern on Arc
mainnet with `PayVault` and `InvoiceBook`. Coffer derives its vault from them.

## Decision

1. **One `CofferPayVault` per business**, created by `CofferVaultFactory`.
   The caller becomes the immutable owner. The vault holds a single ERC-20
   (USDC on Celo); its balance is `token.balanceOf(vault)`.
2. **The agent key** may only `book` a bill (payee, exact amount and document
   hash fixed forever), `autopay` a booked bill to an owner-approved payee
   under per-bill and weekly caps, `propose` anything else, and `cancel` an
   unpaid bill. It cannot withdraw, change rules, or pay a bill twice.
3. **The owner** approves payees, sets caps, pays proposed bills outside the
   caps, withdraws, and rotates or pauses (`address(0)`) the agent. There is
   no admin above the owner.
4. **Payee pinning (off-chain, deterministic):** the first bill to a new payee
   needs a human; after that the address is pinned. A bill whose address
   differs from the pinned one is held and never autopaid until the owner
   confirms the change and updates the on-chain allowlist.
5. **The chain decides.** A broadcast that times out is `UNKNOWN`, never
   rebroadcast; reconciliation reads `bills(id)`. The ledger posts only from a
   finalized `Autopaid`/`Approved` event matching vault, bill, payee and amount.
6. Weekly cap uses a fixed 7-day window (Syncly's design), not a rolling one.

## Consequences

- Slice 1 uses one server agent key from env on testnet only. Ceiling: a
  leaked key can pay owner-approved payees for booked bills up to each vault's
  weekly cap. Per-organization keys in a KMS are required before mainnet.
- NEAR code stays in place until slice 2 removes it (auth moves to SIWE).
- No protocol fee is charged.
- Token and fee-currency addresses must be taken from docs.celo.org and
  Circle's official address list at deploy time, never from memory.
