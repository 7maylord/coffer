# Coffer

Coffer is an AI-native financial operating system for businesses. It turns the
fragmented work of collecting revenue, planning treasury, paying a team, and
moving value across chains into one governed operating loop:

**earn → verify → analyze → constrain → approve → pay → reconcile.**

An incoming invoice payment can create a finance-agent run. Coffer’s AI CFO
reviews only the authorized financial evidence and returns a typed treasury or
operational proposal. Deterministic policy then checks exact integer amounts,
budgets, recipient allowlists, approval quorum, and expiry before an authorized
person can sign an external transaction. AI never receives a wallet key, cannot
change policy, cannot approve its own proposal, and cannot move money by itself.

## Why Celo

Coffer settles on Celo (see [ADR-0022](docs/adr/0022-remove-near.md)):

- **Privy wallets** give each business user a sign-in and an EVM wallet; every
  approval is bound to a wallet the session proved it holds.
- **NEAR AI Cloud powers the AI CFO**: it produces constrained, schema-checked
  financial recommendations from a minimal authorized context. Coffer verifies
  the configured provider-TEE evidence and approved deployment identity before
  accepting an inference result; an AI recommendation is still never payment
  authority.
- **Celo vault contracts** receive invoice payments and pay bills; payroll is
  paid as ERC-20 transfers from the employer's wallet, credited only after the
  backend verifies the finalized transfer on chain.

The result is autonomy in operations—not autonomous custody. Coffer helps a
business act faster while preserving a clear, auditable human and policy
boundary around money.

## What is in this repository

| Area | What it does |
| --- | --- |
| `frontend/` | Next.js workspace for invoice, treasury, payroll, AI CFO, policy, and audit workflows. |
| `backend/` | NestJS API, tenant-scoped ledger, deterministic policy engine, reconciliation, API-owned outbox processing, and provider adapters. |
| `contracts/` | Solidity (Foundry) Celo vault and vault factory. |
| `docs/` | Architecture decisions, API contract, runbooks, demo narrative, evidence, and submission material. |

Demo payroll data is synthetic.

## Requirements

- Node.js 24.22.1 (`nvm use` reads `.nvmrc`)
- pnpm 10.25.0
- Docker with Compose
- Foundry for the Solidity contracts

## Run locally

```bash
nvm use
corepack enable
cp .env.example .env
cp backend/.env.example backend/.env
cp frontend/.env.example frontend/.env.local
pnpm --dir frontend install --frozen-lockfile
pnpm --dir backend install --frozen-lockfile
docker compose up -d postgres redis
pnpm db:migrate:deploy
pnpm db:seed:synthetic
pnpm dev
```

Open the frontend at `http://localhost:3000` and the API at
`http://localhost:4000`. `/demo/overview` is the public synthetic demo;
`/overview` starts the Privy-authenticated workspace; it needs
`NEXT_PUBLIC_PRIVY_APP_ID` in `frontend/.env.local`.
The versioned API contract is `docs/api/openapi.json`.

Local infrastructure uses PostgreSQL on port `5433` and Redis on `6379` by default. Both ports can be changed through `.env`.

`frontend` and `backend` are independent pnpm projects. Each has its own `package.json`, `pnpm-lock.yaml`, and `node_modules`; there is no root pnpm workspace and no root dependency installation. The root `package.json` only forwards convenience commands to the two projects. Run one app alone with `pnpm dev:frontend` or `pnpm dev:backend`.

## Verify

```bash
pnpm --dir frontend install --frozen-lockfile
pnpm --dir backend install --frozen-lockfile
pnpm format:check
pnpm lint
pnpm typecheck
pnpm test
pnpm test:integration
pnpm test:e2e
pnpm test:e2e:fullstack
pnpm build
pnpm contracts:evm:fmt
pnpm contracts:evm:test
```

`test:e2e:fullstack` starts the real frontend and backend on loopback, creates
an isolated synthetic owner session in the local database, and proves J-01
from invoice creation through mock settlement and reconciliation. It requires
the migrated local PostgreSQL and Redis services; it never opens a wallet or
moves testnet/mainnet funds.

## Invite employees

1. Sign in as the workspace owner and open **Settings**.
2. Enter the employee's email address and create the invitation.
3. Send the displayed single-use link only to that employee. It expires after
   24 hours; its secret stays in the URL fragment rather than server logs.
4. The employee opens the link, signs in with the targeted email, and accepts.
   Another account, an expired link, or a reused link is rejected.
5. The owner can remove any non-owner member from the same Settings page.

There is no email delivery provider yet. Coffer returns the link once and stores
only its SHA-256 digest. The employee role exposes only the self-scoped payroll
surface; it cannot import, approve, or execute payroll.

## Mock settlement

The mock adapter supports only the explicitly fictional assets returned by `GET /v1/settlement/assets`. Create a quote with `POST /v1/orgs/:orgId/payments/quotes`, initiate it with `POST /v1/orgs/:orgId/payments` and an `Idempotency-Key`, then advance the deterministic scenario with `POST /v1/orgs/:orgId/payments/:paymentId/poll`.

Supported scenarios are `success`, `refund`, `unknown`, `partial_deposit`, `expired_quote`, `status_delay`, and `duplicate_callback`. The mock adapter rejects confidentiality claims and never signs or broadcasts a transaction.

## Safety defaults

- `SETTLEMENT_MODE=mock`
- `LIVE_TRANSFERS_ENABLED=false`
- no provider credentials in the browser or repository
- salary values are encrypted in the synthetic seed; the ephemeral seed key is discarded
- PostgreSQL settlement persistence, the transactional outbox, and reconciliation are authoritative; wallet or frontend success text is never settlement evidence

The [documentation index](docs/README.md) links the product plan, provider
matrix, architecture decisions, evidence, pitch, and submission material.

The selected delivery sequence and milestone gates are documented in [`docs/implementation-plan.md`](docs/implementation-plan.md). Contract-first scope and its non-custodial boundary are recorded in [`docs/adr/0002-contract-first-delivery.md`](docs/adr/0002-contract-first-delivery.md). The move from NEAR to Celo is recorded in [`docs/adr/0022-remove-near.md`](docs/adr/0022-remove-near.md).

## Hackathon, provenance, and license

Coffer was built for **NEAR Hackathon 2026**. The project’s core product,
frontend, API, contracts, and integration work are in this repository. The
initial repository foundation was committed on October 22, 2026; the complete
commit history is available for review. We use open-source libraries and
developer AI assistance in the normal course of development; all project source
and integration code is reviewable here.

This project is available under the [MIT License](LICENSE). The NEAR Hackathon
rules permit any license and specifically identify MIT as acceptable; the
repository must remain public through judging. See [HACKATHON.md](HACKATHON.md)
and the [submission checklist](docs/submission-checklist.md) for the remaining
owner-controlled submission checks.

## Scope and safety

Coffer is non-custodial: the API does not retain user wallet keys and no AI
output can create an unrestricted transfer. Network execution, provider
credentials, and production rollout remain deliberately gated through
environment configuration and human authorization. See the documented
provider boundaries in [docs/provider-matrix.md](docs/provider-matrix.md) and
the technical requirements in [COFFER_PRD_TRD.md](COFFER_PRD_TRD.md).
