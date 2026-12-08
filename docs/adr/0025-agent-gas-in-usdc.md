# ADR-0025: Business agents pay gas in USDC

- **Status:** Accepted
- **Date:** 2026-12-08
- **Requirements:** ADR-0020 consequence ("paying gas in USDC is not implemented"), ADR-0024 gas top-ups
- **Gate:** local evidence; a Celo Sepolia run (USDC top-up, then an agent transaction paid in USDC) is checked live

## Context

Since ADR-0024 each business agent pays gas in CELO, and Coffer's funder tops
it up in CELO. Coffer would then hold and price two assets. Celo's fee
abstraction lets a transaction pay gas in an allowlisted ERC-20 such as USDC
(docs.celo.org/build/fee-abstraction, read 2026-12-08).

Facts from those docs, checked on Celo Sepolia:

- A CIP-64 transaction (type `0x7b`) names a `feeCurrency`. For USDC this must
  be the **adapter**, not the token: the adapter presents USDC's 6 decimals as
  18. Sepolia adapter `0xbf1441Ea57f43f35f713431001f35742c88071c7` for token
  `0x01C5C0122039549AD1493B8220cABEdD739BC44E`; mainnet adapter
  `0x2F25deB3848C207fc8E0c34035B3Ba7fC157602B` for token
  `0xcebA9300f2b948710d2653dD7B07f33A8B32118C`. Re-check against
  `FeeCurrencyDirectory` before use.
- The network debits the fee from the **sender's own** USDC before execution;
  the balance must cover gas limit × `maxFeePerGas`. No allowance is involved.
- RPC gas prices for a fee currency (`eth_gasPrice(adapter)`) are in 18
  decimals.

## Decision

1. `AGENT_FEE_CURRENCY=USDC` makes business agents sign CIP-64 transactions with
   `feeCurrency = CELO_USDC_FEE_ADAPTER`. The default stays `CELO`.
2. The funder tops agents up in USDC (an ERC-20 `transfer` to the agent, its own
   gas also paid in USDC), with separate USDC settings in 6-decimal atomic units
   (`GAS_USDC_*`), so a CELO amount is never read as USDC.
3. The legacy shared agent keeps paying in CELO; it holds no USDC.
4. The backend builds its viem chain from `viem/celo` so fees are estimated in
   the fee currency and transactions serialize as CIP-64.

## Consequences

- Coffer's funder needs only USDC. Each top-up is recorded with its currency,
  and caps count per currency.
- A fee currency the network does not list is rejected by the RPC; signing fails
  closed and the processor retries later. Swapping adapter and token is the
  documented mistake; tests pin both.
- Anvil has no CIP-64, so local chain tests stay on CELO; USDC gas is proven by
  unit tests on the serialized transaction and a live Sepolia run.
- Wallet support does not matter here: only server-held agent keys sign these.
