# Coffer frontend — Next.js (App Router)

This is Coffer's business workspace: invoices, treasury decisions, payroll,
policy approvals, AI CFO proposals and finance-agent evidence. It is a control
surface, not a custodial wallet: the browser asks the signed-in user's Privy
wallet to sign exact, reviewed transactions, and the backend credits nothing
until it verifies finalized chain data.

Requires Node.js 22.22.2+ or 24+.

```sh
pnpm install --frozen-lockfile
pnpm dev
```

Copy `.env.example` to `.env.local`, set `NEXT_PUBLIC_PRIVY_APP_ID`, then open
http://localhost:3000. `/demo/overview` is the public synthetic workspace;
`/overview` requires a backend-issued Coffer session created from a Privy login
(ADR-0021). The Privy dashboard must allow the local/site origin.

`COFFER_API_URL` is server-only. Next.js proxies `/api/coffer/*` to that origin,
so the HttpOnly session cookie remains same-origin. Provider keys (DeepSeek,
the vault agent key) belong only in `backend/.env`; never expose them as
`NEXT_PUBLIC_*` values.

- Generated OpenAPI types live in `src/lib/api-schema.d.ts`; `src/lib/coffer-api.ts` validates every consumed response at runtime.
- `src/lib/vault.ts` holds the viem helpers for the Celo vault and wallet
  transactions. Before the wallet signs a payroll payout, the browser decodes
  the server-prepared calldata and refuses anything but the approved ERC-20
  transfer.
- The Coffer UI lives in `src/components/coffer`, with typed fixtures and exact-cent arithmetic in `src/lib/demo.ts`.
- AI CFO output is shown as unattested; payroll checks are deterministic (ADR-0023).

```sh
pnpm lint
pnpm api:generate
pnpm typecheck
pnpm test
pnpm exec playwright install chromium
pnpm test:e2e
pnpm build
```

Run `pnpm start` to serve the production build. Browser tests start their own
local server on port 3100, or reuse it locally if already running.

See [ADR-0020](../docs/adr/0020-celo-bounded-autopay.md),
[ADR-0021](../docs/adr/0021-privy-login.md),
[ADR-0022](../docs/adr/0022-remove-near.md) and
[ADR-0023](../docs/adr/0023-deepseek-cfo.md) for the current design.

This package is part of Coffer and is distributed under the repository's
[MIT License](../LICENSE).
