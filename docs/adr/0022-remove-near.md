# ADR-0022: Remove NEAR; approve with the session EVM wallet; payroll as Celo token transfers

- **Status:** Accepted
- **Date:** 2026-12-07
- **Requirements:** FR-PAY-004–007, FR-POL approvals, T-PAY-04/05/10/11
- **Supersedes:** ADR-0003 (testnet payment fallback), ADR-0004 (test token), ADR-0013 (already superseded by ADR-0021), ADR-0017 (policy instance factory), ADR-0018 (wallet-signed payroll payouts, NEAR form)
- **Gate:** local evidence; a real Celo Sepolia payroll transfer is checked manually

## Context

After ADR-0021 every session wallet is an `eip155` address. Approvals still
required a NEAR testnet account, so nobody could approve. Payroll payouts sent
NEAR transfers. NEAR Intents swaps, NEAR invoice payment, the NEAR policy
contract, its factory and the test token are no longer used.

## Decision

1. **Approvals name the session's EVM wallet.** Approval bodies carry
   `walletAddress` (`0x` + 40 hex, lowercased). The API accepts it only if the
   session's wallets contain `{network: 'eip155', accountId: walletAddress}`,
   and records `network: 'eip155'` and `approverWalletAddress`. Old approval
   rows keep their NEAR values as history.
2. **Payroll pays out by direct ERC-20 transfers from the employer's wallet.**
   Payout accounts are EVM addresses. The payroll asset is a registered Celo
   token. The API prepares one unsigned `transfer(employee, amount)` call per
   line; the browser's Privy wallet sends it; the API never holds a key and
   never re-sends anything.
3. **A payout is settled only when the chain proves it.** For the submitted
   hash the API reads the receipt and accepts it only if: status is success;
   the block is finalized; the tx was sent by the signer to the token contract;
   exactly one `Transfer` log from that token matches from = signer,
   to = employee, value = amount; and the hash is not used by another payout
   item (unique index). An unfinalized tx stays SUBMITTED and the client polls.
4. **Gates:** `FEATURE_PAYROLL_BATCH_PAYOUT`, `LIVE_TRANSFERS_ENABLED` and the
   Celo config; payouts are refused unless `CELO_CHAIN_ID` is 11142220 (Celo
   Sepolia) until a mainnet decision.
5. **Deleted:** NEAR testnet transfers, NEAR Intents (1Click) swaps, NEAR
   invoice payment routes, the NEAR policy contract and factory, the test
   token, the NEAR wallet libraries, NEAR env vars and CI steps. The mock
   settlement stays, with asset `mock:celo:usdc`. NEAR AI is out of scope and
   unchanged.

## Consequences

- Existing NEAR payout runs are deleted (synthetic data); imports holding NEAR
  payout accounts must be re-imported with EVM addresses.
- Open invoices in `near:testnet:native` are voided.
- `mock:near:usdc` rows stay as immutable history (ledger, policy and payroll
  triggers forbid rewriting them). The asset is unregistered, so policies using
  it read as inactive; owners re-activate with `mock:celo:usdc`. Pending outbox
  events for removed assets are parked, not deleted.
- Policy proposals and their digests remain off chain; there is no on-chain
  policy contract until a Celo design is decided.
