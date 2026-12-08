# ADR-0026: Screen bill payees against sanctions lists

- **Status:** Accepted
- **Date:** 2026-12-09
- **Requirements:** PRD §3.1 feature 3 (adopted from Syncly), §5.6 policy, ADR-0020 bounded autopay, ADR-0011 audit chain
- **Gate:** local evidence; read-only lookups against Celo mainnet (oracle) and Celo Sepolia (USDC, transfers) are checked live. No funds move.

## Context

The vault agent pays booked bills to pinned payees by itself (ADR-0020).
Nothing checked whether a payee, or someone it deals with, is sanctioned.
The owner chose to screen **bill payees only**, use **Chainalysis** as the
sanctions source, and look **one hop out**.

Facts checked on 2026-12-09. Chainalysis's documentation pages refuse
automated fetches, so the contract facts were confirmed on chain instead:

- Chainalysis Sanctions Oracle `0x40C57923924B5c5c5455c48D93317139ADDaC8fb`
  is deployed on Celo mainnet (42220) and answers
  `isSanctioned(address) returns (bool)`. It returned `true` for an
  OFAC-listed address. It is **not** deployed on Celo Sepolia.
- Circle's USDC on Celo Sepolia (`0x01C5C0122039549AD1493B8220cABEdD739BC44E`)
  answers `isBlacklisted(address) returns (bool)`.
- The Sepolia forno RPC serves USDC `Transfer` logs over 50,000-block windows.

## Decision

1. An address is **denied** when any source says so: the Chainalysis oracle,
   read with `eth_call` on Celo mainnet (`SANCTIONS_ORACLE_RPC_URL`, default
   forno; nothing is signed or sent there); Circle's `isBlacklisted` on the
   payment chain's USDC; or the operator's `SCREEN_DENY` list. The list is the
   only way to produce a hit on testnet and covers addresses the oracle lacks.
   A lookup that fails **fails closed**: nothing is sent and the bill retries.
2. **Direct hit (stop).** Before the agent signs any autopay or proposal it
   re-checks the payee live. A hit holds the bill (`SCREENING_SANCTIONED`).
3. **One-hop hit (hold).** A sweep every 30 minutes reads the USDC transfers
   each payee made or received since its block cursor (at most 50,000 blocks
   a sweep; the first look goes back 86,400 blocks) and screens the other
   side. Coffer's own vaults and agents and the zero address are skipped. A
   hit records a finding; the payee's bills then go to the owner as proposals
   (`SCREENING_COUNTERPARTY`), never autopay. Hop findings stop applying
   after 30 days.
4. The sweep also re-screens every payee directly once a day. A cleared stop
   finding is kept with `clearedAt`; held bills are released through the
   existing refresh, which re-checks live.
5. Every new finding is a hash-chained audit event. No model is involved:
   lookups and fixed rules only.

## Consequences

- Ceiling: the owner's own wallet can still approve a proposed bill on chain;
  Coffer cannot stop it. The UI shows the finding beside the payee.
- Ceiling: one hop only, and only USDC transfers. A busy payee's hop scan can
  lag the chain by more than a sweep.
- Ceiling: the oracle carries Chainalysis's sanctions list only, read from
  mainnet while payments run on Sepolia; a mainnet RPC outage blocks every
  autopay (fail closed).
- Payroll payouts and invoice payers are not screened (owner decision).
