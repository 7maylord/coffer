# ADR-0024: Per-business vault agents, a nonce allocator and gas top-ups

- **Status:** Accepted
- **Date:** 2026-12-08
- **Requirements:** FR vault autopay; ADR-0020 consequences (shared agent key, single processor)
- **Amends:** ADR-0020 ("one server agent key from env")
- **Gate:** local evidence; a Celo Sepolia run (funder funded from a faucet, a test vault rotated) is checked manually

## Context

Slice 1 signed every vault call with one `VAULT_AGENT_PRIVATE_KEY`. A leak of
that key reached every business's vault, up to each vault's caps. Its nonce came
from the node's pending count, so two processor instances could sign the same
nonce and only one may run.

## Decision

1. **One agent key per business.** On first use the API generates a secp256k1
   key for the organization and stores it sealed with AES-256-GCM under the key
   encryption key (`ENCRYPTION_KEY_BASE64`), bound to the context
   `coffer:vault-agent:v1:<organizationId>`. The key is never logged or returned
   by a route; the API exposes only its address. Signing goes through an
   `AgentSigner` interface so a KMS-backed signer can replace the local store.
2. **The owner rotates.** The vault screen's existing `setAgent` button points
   at the business agent. The processor reads the vault's on-chain `agent`
   before every send and signs with the business key if it matches, with the
   legacy shared key if that matches, and otherwise treats the agent as paused.
   `VAULT_AGENT_PRIVATE_KEY` is optional and only serves unrotated vaults.
3. **Nonces under a database lock.** Every signing address (business agents,
   legacy key, funder) takes a Postgres advisory lock, uses
   `max(stored next nonce, chain pending count)`, signs, records the pending
   hash and stores the next nonce in one transaction, then broadcasts after
   commit. Several processor instances may now run.
4. **Coffer pays the agents' gas.** A funder key (`GAS_FUNDER_PRIVATE_KEY`)
   sends CELO to a business agent whose balance is below a minimum, only when
   that agent is the on-chain agent of a bound, factory-verified vault. At most
   one top-up is pending per agent, and per-organization and global daily caps,
   counted from the database, bound the funder's spend.

## Consequences

- Ceiling: the keys sit in Postgres. Someone with both the database and the key
  encryption key holds every agent key. A KMS signer with non-exportable keys is
  required before mainnet; `CELO_VAULT_ENABLED` now refuses to start without a
  persistent key encryption key.
- The funder is a new hot key. A leak loses its balance, and the caps only bound
  what Coffer itself sends. Keep it funded with small testnet amounts.
- When a pending transaction is given up as unknown, the stored nonce is reset
  to the chain's pending count. A transaction still in a mempool can then be
  replaced. Acceptable on testnet; revisit with the KMS signer.
- Owners must rotate each existing vault once; until then the shared key keeps
  signing for it.
