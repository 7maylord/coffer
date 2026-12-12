# ADR-0031: Agent service purchases over x402 on Celo Sepolia

- **Status:** Accepted
- **Date:** 2026-12-12
- **Requirements:** PRD §3.1 feature 8, J-03, ADR-0020 vault, ADR-0024 sealed agent keys, ADR-0030 buckets
- **Gate:** local evidence. Tests use an in-process seller; nothing is sent on chain in this slice.

## Context

J-03 buys a document classification from a seeded mock vendor. x402 lets an
agent pay an HTTP API per request. Checked 2026-12-12 against the
[Celo x402 docs](https://docs.celo.org/build-on-celo/build-with-ai/x402), the
[x402 v2 specification](https://github.com/x402-foundation/x402/blob/main/specs/x402-specification-v2.md),
the [exact EVM scheme](https://github.com/x402-foundation/x402/blob/main/specs/schemes/exact/scheme_exact_evm.md)
and [celo-org/x402-celo-example](https://github.com/celo-org/x402-celo-example):

- Protocol version 2. The seller answers `402` with a base64 `PAYMENT-REQUIRED`
  header whose `accepts[]` entries carry `scheme`, `network` (CAIP-2), `amount`,
  `asset`, `payTo`, `maxTimeoutSeconds` and `extra` (EIP-712 `name`, `version`).
  The buyer resends with `PAYMENT-SIGNATURE`; the receipt comes back in
  `PAYMENT-RESPONSE` (`success`, `transaction`, `network`, `payer`).
- Celo runs facilitators at `api.x402.celo.org` (42220) and
  `api.x402.sepolia.celo.org` (11142220). Sepolia settles USDC only,
  `0x01C5C0122039549AD1493B8220cABEdD739BC44E`, through EIP-3009
  `transferWithAuthorization` with domain `{ name: "USDC", version: "2" }`.
- EIP-3009 recovers the signature to `authorization.from`, so the payer must be
  a plain key. The pay vault is a contract and cannot pay.

## Decision

1. **Payer.** The business's sealed agent key (ADR-0024) signs. It holds a
   small USDC float. The owner tops it up with an ordinary vault bill to the
   agent address, which the vault's payee allowlist and caps already govern.
   No new contract.
2. **Offer.** One seller is configured (`X402_VENDOR_URL`, `X402_VENDOR_PAY_TO`).
   Its 402 is untrusted: an offer exists only for an `exact` entry on
   `eip155:11142220` in the configured USDC with domain `USDC`/`2`, paid to the
   pinned address, and within the agent's limits. It becomes a normal
   `ServiceOffer`, so the policy, budget and human approval of J-03 apply.
3. **Signing.** The authorization is built from the stored, approved offer,
   never from a fresh 402. Each attempt is recorded with its random nonce and
   `validBefore` before signing, and marked sent before the request leaves.
   A unique key per purchase attempt stops two executes from both signing.
   x402 requires `FEATURE_AGENT_EXECUTION`, `LIVE_TRANSFERS_ENABLED` and Celo
   Sepolia. The default `AGENT_VENDOR=mock` keeps J-03 unchanged.
4. **One send, no retry loop.** A signed payment is sent once. A seller `200`
   with a receipt is only a claim: the payment counts after the backend finds
   the USDC transfer from the agent to the payee for the amount, and the
   nonce used on chain. A repeated `402` is a decline. A timeout, network
   error, 5xx or unreadable reply is unknown and is never resent.
5. **Retry only after a decline, once the old signature is dead.** An unused
   authorization stays valid until `validBefore`, so a new one signed earlier
   could be settled alongside it. A reconciler retries a declined attempt with
   a new nonce only after `validBefore` has passed and the old nonce is still
   unused, at most three attempts. An unknown attempt is settled if its nonce
   was used on chain; once expired and unused it fails without a retry.

## Consequences

- A retry waits up to the authorization window (at most five minutes).
  Cancelling the old authorization on chain would be faster but costs gas.
- If a seller settles but its reply is lost, the money is found on chain but
  the deliverable is not; the purchase is flagged for a person.
- Live use needs a real seller, test USDC in the agent wallet and explicit
  approval. Permit2 tokens, mainnet and a vendor registry are later work.
