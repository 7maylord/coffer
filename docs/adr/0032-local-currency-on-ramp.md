# ADR-0032: Local-currency on-ramp into the pay vault, with daily caps

- **Status:** Accepted
- **Date:** 2026-12-14
- **Requirements:** PRD §3.1 feature 9, ADR-0020 vault and cash sync, ADR-0030 buckets
- **Gate:** local evidence with a mock provider. No real provider, no money, no KYC.

## Context

A business should be able to turn naira into USDC in its pay vault, with a
daily limit. Checked 2026-12-14:

- MiniPay offers Mini Apps only; its ramps live inside the wallet, with no API
  a backend can call ([MiniPay docs](https://docs.minipay.xyz/)).
- Bridge has a sandboxed API that pays USDC out on Celo, but from USD, EUR,
  MXN, BRL, GBP and COP only, not naira
  ([Bridge payment routes](https://apidocs.bridge.xyz/get-started/introduction/what-we-support/payment-routes.md)).
- Celo lists naira ramps (Yellow Card, Cashramp, Fonbnk, Paychant, Partna)
  without API documentation it can vouch for
  ([Celo ramps](https://docs.celo.org/learn/ramps)).

No real provider is chosen yet.

## Decision

1. **Provider behind an interface, mock first.** `quote`, `createOrder`,
   `getOrder`. The mock serves NGN at a fixed synthetic rate and is labelled
   mock everywhere. `RAMP_PROVIDER` defaults to `off`.
2. **A quote is stored server-side** as a `QUOTED` order. The client confirms
   it by id and never sends an amount back. Quotes last ten minutes.
3. **Daily caps in the database.** Confirming takes a per-business and a
   platform advisory lock and sums today's (UTC) confirmed orders that have not
   failed or expired. It refuses past `RAMP_DAILY_CAP_ATOMIC` per business or
   `RAMP_PLATFORM_DAILY_CAP_ATOMIC` overall.
4. **The destination is always the business's bound vault**, read on the
   server. No vault, no ramp.
5. **Delivered only on chain evidence.** A sweep polls the provider. Its
   "completed" with a transaction hash is a claim: the order is delivered only
   when that transaction is finalized and moved the order's USDC amount into
   this vault. Any other transfer is a mismatch for a person to check. Coffer
   polls the provider; webhooks come with a real provider.
6. **The ramp never writes the ledger.** USDC arriving in the vault is booked
   by the existing vault cash sync as an owner deposit, once, from the chain.

## Consequences

- In mock mode a mock chain confirms the mock's own transaction hashes. No
  money moves and nothing reaches the ledger.
- A real provider needs your choice, its API docs and sandbox keys, and for
  live use its KYB of each business. Off-ramps and other currencies are later.
