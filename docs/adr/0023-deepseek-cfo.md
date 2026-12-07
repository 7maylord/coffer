# ADR-0023: Run the AI CFO on DeepSeek; remove payroll AI analysis

- **Status:** Accepted
- **Date:** 2026-12-07
- **Requirements:** FR-AI-004–006, FR-PRV-004–007
- **Supersedes:** ADR-0019 (official NEAR AI SDK for verified private payroll analysis)
- **Gate:** local evidence; a real DeepSeek call is checked manually with the owner's key

## Context

NEAR AI Cloud was the last NEAR dependency. It served two features: the AI
CFO's allocation proposals, and an optional "private AI" payroll analysis whose
privacy claim rested on verified TEE attestation. No replacement provider
offers that attestation, and Coffer must not claim private inference it cannot
verify.

## Decision

1. **The AI CFO calls DeepSeek** (`https://api.deepseek.com`, model
   `deepseek-flash`) through its OpenAI-format chat completions API with plain
   `fetch`: JSON output mode, thinking disabled, temperature 0, a timeout.
   A reply is accepted only if it finished with `stop` and its content parses
   as JSON; the existing schema and bounds validation then decides whether it
   becomes a proposal.
2. **DeepSeek results are not attested.** They are stored with
   `attestationStatus: NOT_REQUESTED`; the UI never calls them private or
   verified. The finance-agent run accepts a decision only from the configured,
   non-mock provider and model, instead of requiring TEE evidence.
3. **Payroll AI analysis is removed.** Only deterministic analysis remains, so
   no salary data reaches any LLM. Requests for `private-ai` mode are rejected.
4. **The mock CFO stays the default** (`AI_CFO_PROVIDER=mock`);
   `AI_CFO_PROVIDER=deepseek` requires `DEEPSEEK_API_KEY`.

## Consequences

- CFO inputs (the scoped finance records the CFO already received) are sent to
  a third party with no confidentiality guarantee. Only synthetic data is used
  in demos.
- AI output remains a proposal only: policy, quorum and human approval are
  unchanged, and the AI has no signing or payment authority.
- Historical analysis and finance-agent rows keep their recorded
  `VERIFIED_PROVIDER_TEE` evidence; no migration rewrites them.
- `@nearai/inference-sdk` and the `NEAR_AI_*`, `FEATURE_PRIVATE_AI` and
  `PRIVATE_AI_PROVIDER` settings are removed; old values are ignored.
