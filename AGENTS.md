# Coffer — Shared Instructions for Coding Agents

**Mandatory source of truth:** Read `COFFER_PRD_TRD.md` (especially sections 0, 2–5, 7–10, 13 and 16) and the ADRs in `docs/adr/` before proposing or writing implementation code. Treat provider docs (Celo, viem, Privy, DeepSeek, Foundry) as changing; cite the current page when selecting APIs.

## Required workflow
1. Examine actual repo, branches, scripts and environment before acting. Never assume specified project scripts exist until you create/verify them.
2. For each change name the related `FR-*`, `T-*`, `COF-*`, `ADR-*` and milestone gate. Give a short implementation plan and request authorization before work that affects funds/secrets/deployments.
3. Implement tests first or alongside code, in small reviewable slices. Run `pnpm lint`, `pnpm typecheck`, `pnpm test`, integration and e2e tests relevant to the change. Never falsely claim passing tests.
4. Use TypeScript strict mode and runtime validation. Keep controllers thin, domain pure, exact money integer arithmetic, provider adapters behind typed interfaces, DB migrations transactional.
5. Maintain tenant isolation, audited immutable approvals, deterministic policy evaluation, proper money ledger, idempotency and reconciliation. Treat AI/provider/user input as untrusted.
6. No unrestricted agent signing and no direct payments through LLM output. All payment instructions must be canonical, policy checked, human/authorized signer approved, and live execution manually enabled.
7. Defaults: `SETTLEMENT_MODE=mock`, `LIVE_TRANSFERS_ENABLED=false`, `AI_CFO_PROVIDER=mock`; don't fund real wallets, use Celo mainnet, post to X, publish repos, send real email, or deploy without explicit human approval.
8. Do not put payroll PII, wallet keys, access tokens or vendor credentials in code, fixtures, browser bundles, Git or logs. Only synthetic payroll in demo. Never send salary data to an LLM, and never describe model output as private, confidential or attested (ADR-0023).
9. Celo is an EVM chain: contracts are Solidity under `contracts/evm` (Foundry), the backend and browser use viem, and a payment counts only after the backend verifies the finalized on-chain event or transfer. Never trust a wallet or browser "success".
10. Finish by listing files changed, tests run (or not run), actual outputs, provider assumptions, security/privacy implications and next smallest task. Update ADRs and OpenAPI.

## Architecture defaults
- Two independent pnpm projects: Next.js `frontend/` and NestJS `backend/` (API plus in-process outbox processors), PostgreSQL + Redis, Solidity `contracts/evm`. There is no root workspace.
- Identity is Privy; each session carries a verified `eip155` wallet. Approvals and payroll payouts are bound to that wallet (ADR-0021, ADR-0022).
- Settlement: a per-business Celo vault for invoices and bills (ADR-0020); payroll as ERC-20 transfers from the employer wallet (ADR-0022); a deterministic mock adapter for demos. Celo Sepolia only until a mainnet decision.
- AI CFO: DeepSeek or the deterministic mock; output is an unattested proposal only (ADR-0023).
- For production-minded code: strict tenant authorization, idempotent external effects, transactional outbox, versioned proposals, integer token amounts, correlation/audit IDs, fail-closed security, no AI tool with authority to sign/transfer.

## First research task
Before integrating a provider, read its current official docs (Celo, viem, Privy, DeepSeek, Foundry) and record the SDK/API version, request/response schema, testnet limits and failure modes in an ADR.

## Forbidden shortcuts
Never use JavaScript floating point for money; never accept payment “success” from an unverified callback; never retry unknown external spends blindly; never claim private payroll by hiding values in UI; never let an AI grant itself permissions or change approval hashes; never sign server-supplied calldata without checking it against the approved instruction; never implement a new contract when an existing one or an off-chain check suffices.
