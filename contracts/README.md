# Coffer contracts

`evm/` holds Coffer's Solidity contracts for Celo, built and tested with
Foundry:

| Contract | Purpose |
|---|---|
| `CofferVaultFactory` | Creates one `CofferPayVault` per organization. |
| `CofferPayVault` | Receives invoice payments and pays approved bills in a registered ERC-20. |

```bash
pnpm contracts:evm:fmt
pnpm contracts:evm:test
```

Payroll needs no contract: the employer's Privy wallet sends ERC-20 transfers
and the backend verifies each finalized transfer. The NEAR policy, factory and
test-token packages were removed by
[ADR-0022](../docs/adr/0022-remove-near.md); they remain in git history.

All contract packages are distributed under the repository's
[MIT License](../LICENSE).
