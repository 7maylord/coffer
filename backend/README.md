# Coffer backend

The Coffer backend is an independent NestJS and Prisma project. It owns the API,
database migrations, settlement adapters, and reconciliation logic. Its durable
outbox processor runs inside the API process, so no second worker service is
required. The frontend has its own package installation and does not share a
pnpm workspace with this project.

It is the enforcement layer behind Coffer’s autonomous-business loop. A
verified settlement can trigger a bounded finance-agent run; the AI CFO
(**DeepSeek**, or a deterministic mock by default) returns a typed
recommendation from scoped financial evidence. DeepSeek output is not attested
and is never called private (ADR-0023). The backend validates that result, applies deterministic policy,
locks an immutable proposal, and requires the applicable human approval and
wallet signature before an external transfer is possible. It never accepts an
LLM response, browser callback, or provider notification as payment success on
its own.

The current implementation includes the B-01 foundation through the automated
B-11 local hardening gate. B-04 supplies
deterministic policy decisions, immutable versioned financial proposals,
distinct-human approvals tied to each approver's session EVM wallet, and
execution-time policy/quorum revalidation (ADR-0022).

The ledger uses canonical asset IDs and integer atomic units. PostgreSQL
enforces same-tenant/same-asset relationships, nonnegative available balances,
deferred debit/credit equality, and append-only posted records. Serializable
account locks protect reservations and posting from concurrent overdrafts;
corrections create linked reversals instead of editing history.

Safe defaults are enforced at startup:

```text
SETTLEMENT_MODE=mock
LIVE_TRANSFERS_ENABLED=false
```

No backend route signs or sends a blockchain transaction.

## Railway and Vercel

Deploy `backend` as one Railway service with PostgreSQL and Redis attached. Use
`pnpm install --frozen-lockfile && pnpm prisma:generate && pnpm build` as the
build command, `pnpm prisma:migrate:deploy && pnpm start:prod` as the start
command, and `/health/ready` as the health check. Set:

```text
NODE_ENV=production
API_HOST=0.0.0.0
WEB_URL=https://<vercel-domain>
DATABASE_URL=<railway-postgres-url>
REDIS_URL=<railway-redis-url>
```

Railway's injected `PORT` is accepted automatically. Vercel's root directory is
`frontend`; set its server-only `COFFER_API_URL` to the Railway HTTPS origin and
set `NEXT_PUBLIC_PRIVY_APP_ID` only when Privy is enabled. Browser API requests
remain same-origin through the Next.js rewrite, so session cookies are not
shared directly across the Vercel/Railway origins.

## Celo integration

Invoices are paid into and bills paid from a per-business Celo vault
(ADR-0020). Payroll is paid as ERC-20 transfers from the employer's Privy
wallet; the backend credits a line only after verifying the finalized transfer
on chain (ADR-0022). The NEAR contracts, transfer adapter and Intents
integration were removed and remain in git history.

## Local setup

Use Node.js 24 and pnpm 10. Install this project independently:

```bash
cp backend/.env.example backend/.env
pnpm --dir backend install
docker compose up -d postgres redis
pnpm --dir backend prisma:generate
pnpm --dir backend prisma:migrate:deploy
pnpm --dir backend prisma:seed
pnpm --dir backend dev
```

The API loads `backend/.env` in development and test only. Deployed
environments must inject variables through their secret manager. The frontend
never receives the DeepSeek key, the Privy secret or the vault agent key.

## Checks

```bash
pnpm --dir backend format:check
pnpm --dir backend lint
pnpm --dir backend typecheck
pnpm --dir backend test:critical
pnpm --dir backend test:integration
pnpm --dir backend test:e2e
pnpm --dir backend build
pnpm --dir backend test:performance
pnpm --dir backend openapi:check
```

Integration tests require the local Docker services. See `docs/backend-hardening.md` for the B-11 evidence and remaining independent review requirement.

## OpenAPI

`pnpm --dir backend openapi:generate` writes the generated OpenAPI 3.1 document
to `docs/api/openapi.json`. CI runs `openapi:check` and fails when controller
metadata and the committed document differ.

Every JSON money amount is a positive base-10 integer string in the asset's
atomic units. Asset symbols are display metadata and cannot identify an asset.

This package is distributed under the repository’s [MIT License](../LICENSE).
