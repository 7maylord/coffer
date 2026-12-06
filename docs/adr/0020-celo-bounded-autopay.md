# ADR-0020: Celo bounded autopay vault and payee pinning

- **Status:** Accepted
- **Date:** 2026-12-05
- **Requirements:** FR-AGT-*, FR-PAY-004/005/006, FR-AUD-001
- **Supersedes (in later slices):** ADR-0003, ADR-0013, ADR-0017, ADR-0018, ADR-0019 — NEAR is being dropped
- **Gate:** anvil evidence plus a Celo Sepolia (testnet) deployment; no mainnet deployment is implied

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
7. **Vault cash reaches the ledger before payments leave it.** Before posting
   a bill paid at block B, the processor syncs the vault's token transfers up
   to B: the opening balance at binding (today's balance minus later net
   transfers, so no archive node is needed), owner deposits as `VAULT_FUNDING`
   equity, and withdrawals reversing it. Bill payments are skipped by the sync
   because each bill posts its own journal. Every journal is idempotent by
   reference.
8. **Coffer policy is an extra gate, not a second allowlist to trust.** A bill
   autopays only if the active policy returns `ALLOW` for its recipient
   commitment `sha256("coffer:recipient:v1\neip155:<chainId>:<address>")`.
   Anything else becomes an on-chain proposal for the owner, never a block.
9. **Invoices the business is paid on live in the same vault.** The agent (or
   owner) books an issued invoice with its exact amount and a document hash,
   `sha256("coffer:invoice-doc:v1\n" + canonical JSON)` of number, customer,
   lines, currency, total, due date and vault. Anyone may pay it, once, for
   exactly that amount, and the money can only land in the vault: there is no
   payee field to redirect. Voided or expired invoices are cancelled on chain.
   The ledger posts `VAULT_CASH` / `INVOICE_RECEIPTS` only from a finalized
   `InvoicePaid` event, and the cash sync skips those transfers so a customer
   payment is never also counted as owner funding. (Moved into slice 1 on
   2026-12-06; derived from Syncly's `InvoiceBook`, without its booker
   allowlist, global owner or fee.)

## Consequences

- Slice 1 uses one server agent key from env on testnet only. Ceiling: a
  leaked key can pay owner-approved payees for booked bills up to each vault's
  weekly cap. Per-organization keys in a KMS are required before mainnet.
- NEAR code stays in place until slice 2 removes it (auth moves to SIWE).
- No protocol fee is charged.
- An autopay-eligible payee must be allowed in two places: on-chain
  (`setPayee`) and in the active Coffer policy's recipient commitments. This is
  deliberate defense in depth but adds friction; revisit once owners use it.
- Nonces come from the node's pending count, so only one processor instance
  may run. A nonce manager is needed before scaling out.
- The agent pays gas in CELO; paying gas in USDC (Celo fee abstraction) is
  not implemented.
- Token and fee-currency addresses must be taken from docs.celo.org and
  Circle's official address list at deploy time, never from memory.
- **Deployed to Celo Sepolia on 2026-12-06:** factory
  `0x82cE012544F85E33930C5272bdeAE76736A8F22b`, USDC
  `0x01C5C0122039549AD1493B8220cABEdD739BC44E`. Evidence and transaction
  hashes are in `docs/provider-matrix.md`.
- Open invoices are re-checked with one status read each per 15-second sweep;
  switch to a cursor over `InvoicePaid` logs when there are hundreds.
