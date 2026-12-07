-- ADR-0023: the AI CFO runs on DeepSeek, which is not attested. A verified
-- decision now means schema- and bounds-validated output from the configured
-- provider. Earlier attested rows keep their TEE evidence.
ALTER TABLE "FinanceAgentRun"
  DROP CONSTRAINT "FinanceAgentRun_inference_result_check";

ALTER TABLE "FinanceAgentRun"
  ADD CONSTRAINT "FinanceAgentRun_inference_result_check" CHECK (
    (
      "inferenceStatus" = 'PENDING' AND
      "decision" IS NULL AND
      "errorCode" IS NULL AND
      "decidedAt" IS NULL
    ) OR (
      "inferenceStatus" = 'VERIFIED' AND
      (
        ("attestationStatus" = 'VERIFIED_PROVIDER_TEE' AND "verificationEvidence" IS NOT NULL) OR
        ("attestationStatus" = 'NOT_REQUESTED' AND "verificationEvidence" IS NULL)
      ) AND
      "inputDigest" ~ '^[0-9a-f]{64}$' AND
      "responseDigest" ~ '^[0-9a-f]{64}$' AND
      "decision" IS NOT NULL AND
      "errorCode" IS NULL AND
      "decidedAt" IS NOT NULL
    ) OR (
      "inferenceStatus" = 'FAILED' AND
      "decision" IS NULL AND
      "errorCode" IS NOT NULL AND
      "decidedAt" IS NOT NULL
    )
  );
