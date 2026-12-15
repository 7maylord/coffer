import { z } from "zod";
import type { operations } from "@/lib/api-schema";

export type SessionPrincipal =
  operations["Auth.session"]["responses"][200]["content"]["application/json"];
export type PrivySessionInput =
  operations["Auth.privy"]["requestBody"]["content"]["application/json"];
export type Organization =
  operations["Organization.list"]["responses"][200]["content"]["application/json"][number];
export type CreateOrganizationInput =
  operations["Organization.create"]["requestBody"]["content"]["application/json"];
export type OrganizationRole = Organization["role"];
export type Invoice =
  operations["Invoice.list"]["responses"][200]["content"]["application/json"][number];
export type CreateInvoiceInput =
  operations["Invoice.create"]["requestBody"]["content"]["application/json"];
export type CreatedInvoice =
  operations["Invoice.create"]["responses"][201]["content"]["application/json"];
export type PublicInvoice =
  operations["PublicInvoice.getInvoice"]["responses"][200]["content"]["application/json"];
export type SettlementAssets =
  operations["PublicInvoice.supportedAssets"]["responses"][200]["content"]["application/json"];
export type PublicQuoteInput =
  operations["PublicInvoice.createQuote"]["requestBody"]["content"]["application/json"];
export type PublicQuote =
  operations["PublicInvoice.createQuote"]["responses"][201]["content"]["application/json"];
export type PublicPayment =
  operations["PublicInvoice.initiate"]["responses"][201]["content"]["application/json"];
export type TreasuryWorkspace =
  operations["TreasuryWorkflow.workspace"]["responses"][200]["content"]["application/json"];
export type TreasuryProposal =
  operations["TreasuryWorkflow.create"]["responses"][201]["content"]["application/json"];
export type TreasurySplitInput =
  operations["TreasuryWorkflow.create"]["requestBody"]["content"]["application/json"];
export type TreasuryPolicyInput =
  operations["TreasuryWorkflow.activatePolicy"]["requestBody"]["content"]["application/json"];
export type CfoWorkspace =
  operations["Automation.cfoWorkspace"]["responses"][200]["content"]["application/json"];
export type CfoProposal = CfoWorkspace["proposals"][number];
export type CashForecast =
  operations["Automation.createForecast"]["responses"][201]["content"]["application/json"];
// The page reads only sequence and kind; the full export is for scripts/verify-cfo-log.ts.
export type CfoLog = z.infer<typeof cfoLogSchema>;
export type CfoProposalInput =
  operations["Automation.createCfo"]["requestBody"]["content"]["application/json"];
export type AgentWorkspace =
  operations["Automation.agentWorkspace"]["responses"][200]["content"]["application/json"];
export type Agent = AgentWorkspace["agents"][number];
export type AgentInput =
  operations["Automation.createAgent"]["requestBody"]["content"]["application/json"];

const roleSchema = z.enum([
  "OWNER",
  "FINANCE_ADMIN",
  "APPROVER",
  "AGENT_OPERATOR",
  "EMPLOYEE",
  "AUDITOR",
  "VIEWER",
]);

const sessionSchema = z
  .object({
    sessionId: z.string().min(1),
    userId: z.string().min(1),
    expiresAt: z.iso.datetime(),
    email: z.email().nullable(),
    wallets: z.array(
      z
        .object({
          network: z.string().min(1),
          accountId: z.string().min(2),
        })
        .strict(),
    ),
    memberships: z.array(
      z
        .object({
          organizationId: z.string().min(1),
          role: roleSchema,
        })
        .strict(),
    ),
  })
  .strict();

const organizationSchema = z
  .object({
    id: z.string().min(1),
    slug: z.string().min(1),
    name: z.string().min(1),
    role: roleSchema,
  })
  .strict();

const organizationMemberSchema = z
  .object({
    userId: z.uuid(),
    displayName: z.string().min(1),
    role: roleSchema,
    wallets: z.array(
      z
        .object({
          network: z.string().min(1),
          accountId: z.string().min(2),
        })
        .strict(),
    ),
  })
  .strict();

const organizationInviteSchema = z
  .object({
    inviteId: z.uuid(),
    token: z.string().regex(/^[A-Za-z0-9_-]{43}$/),
    targetEmail: z.email(),
    role: z.literal("employee"),
    expiresAt: z.iso.datetime(),
  })
  .strict();

const acceptedInviteSchema = z
  .object({ organizationId: z.uuid(), role: roleSchema })
  .strict();

const verifyResultSchema = z
  .object({ userId: z.string().min(1), expiresAt: z.iso.datetime() })
  .strict();

const revokedSchema = z.object({ status: z.literal("revoked") }).strict();

const invoiceStatusSchema = z.enum([
  "DRAFT",
  "ISSUED",
  "EXPIRED",
  "VOID",
  "PAID",
]);
const paymentStateSchema = z.enum([
  "UNPAID",
  "PARTIALLY_PAID",
  "PAID",
  "OVERPAID",
]);
const paymentStatusSchema = z.enum([
  "CREATED",
  "QUOTED",
  "AWAITING_AUTHORIZATION",
  "AWAITING_DEPOSIT",
  "DEPOSIT_OBSERVED",
  "PROCESSING",
  "SETTLED",
  "REFUND_PENDING",
  "REFUNDED",
  "FAILED",
  "EXPIRED",
  "UNDERFUNDED",
  "UNKNOWN_REQUIRES_RECONCILIATION",
]);
const mockScenarioSchema = z.enum([
  "success",
  "refund",
  "unknown",
  "partial_deposit",
  "expired_quote",
  "status_delay",
  "duplicate_callback",
]);
const lineItemSchema = z
  .object({
    description: z.string(),
    amountAtomic: z.string().regex(/^[1-9][0-9]*$/),
  })
  .strict();
const publicInvoiceSchema = z
  .object({
    invoiceNumber: z.string(),
    status: invoiceStatusSchema,
    paymentState: paymentStateSchema,
    currency: z.string(),
    totalAmountAtomic: z.string().regex(/^\d+$/),
    verifiedReceivedAtomic: z.string().regex(/^\d+$/),
    outstandingAmountAtomic: z.string().regex(/^\d+$/),
    payeeDestination: z.string(),
    lineItems: z.array(lineItemSchema),
    dueDate: z.iso.datetime(),
  })
  .strict();
const invoiceSchema = publicInvoiceSchema
  .extend({
    id: z.uuid(),
    organizationId: z.uuid(),
    customer: z
      .object({ displayName: z.string(), email: z.email().optional() })
      .strict(),
    metadata: z.record(z.string(), z.string()),
    revision: z.number().int(),
    version: z.number().int(),
    createdByUserId: z.uuid(),
    createdAt: z.iso.datetime(),
    updatedAt: z.iso.datetime(),
    issuedAt: z.iso.datetime().nullable(),
    expiredAt: z.iso.datetime().nullable(),
    voidedAt: z.iso.datetime().nullable(),
    paidAt: z.iso.datetime().nullable(),
    paymentAttempts: z.array(
      z
        .object({
          id: z.uuid(),
          status: z.string(),
          amountAtomic: z.string().regex(/^\d+$/),
          assetId: z.string(),
          createdAt: z.iso.datetime(),
          settledAt: z.iso.datetime().nullable(),
        })
        .strict(),
    ),
  })
  .strict();
const createdInvoiceSchema = z
  .object({
    invoice: invoiceSchema,
    publicToken: z.string().regex(/^[A-Za-z0-9_-]{43}$/),
  })
  .strict();
const settlementAssetsSchema = z
  .object({
    mode: z.literal("mock"),
    assets: z.array(
      z
        .object({
          id: z.string(),
          chain: z.string(),
          decimals: z.number().int().min(0),
        })
        .strict(),
    ),
  })
  .strict();
const publicQuoteSchema = z
  .object({
    id: z.uuid(),
    sourceAssetId: z.string(),
    destinationAssetId: z.string(),
    amountAtomic: z.string().regex(/^[1-9][0-9]*$/),
    recipient: z.string(),
    refundTo: z.string(),
    slippageBps: z.number().int(),
    confidentiality: z.enum(["none", "basic", "advanced"]),
    scenario: mockScenarioSchema,
    provider: z.literal("mock"),
    expectedAmountAtomic: z.string().regex(/^[1-9][0-9]*$/),
    expiresAt: z.iso.datetime(),
  })
  .strict();
const publicPaymentSchema = z
  .object({
    id: z.uuid(),
    quoteId: z.uuid(),
    provider: z.literal("mock"),
    scenario: mockScenarioSchema,
    status: paymentStatusSchema,
    version: z.number().int(),
    settlementPostingCount: z.number().int(),
    refundPostingCount: z.number().int(),
    pollCount: z.number().int(),
    history: z.array(
      z
        .object({
          status: paymentStatusSchema,
          observedAt: z.iso.datetime(),
          eventId: z.string(),
        })
        .strict(),
    ),
  })
  .strict();
const treasuryApprovalSchema = z
  .object({
    approverUserId: z.uuid(),
    approverWalletAddress: z.string(),
    approvedInstructionDigest: z.string().regex(/^[a-f0-9]{64}$/),
    createdAt: z.iso.datetime(),
  })
  .strict();
const treasuryProposalSchema = z
  .object({
    id: z.uuid(),
    organizationId: z.uuid(),
    proposalKey: z.uuid(),
    revision: z.number().int().positive(),
    proposalType: z.literal("treasury_split"),
    status: z.enum([
      "PENDING",
      "APPROVED",
      "CANCELLED",
      "EXPIRED",
      "SUPERSEDED",
      "STALE_POLICY",
    ]),
    policyDefinitionId: z.uuid(),
    policyVersion: z.number().int().positive(),
    policyDigest: z.string().regex(/^[a-f0-9]{64}$/),
    organizationCommitment: z.string().regex(/^[a-f0-9]{64}$/),
    proposalIdCommitment: z.string().regex(/^[a-f0-9]{64}$/),
    instructionDigest: z.string().regex(/^[a-f0-9]{64}$/),
    chainId: z.literal("internal:ledger"),
    assetId: z.literal("mock:celo:usdc"),
    amountAtomic: z.string().regex(/^[1-9][0-9]*$/),
    authorizedMaxAtomic: z.string().regex(/^[1-9][0-9]*$/),
    recipientCommitment: z.string().regex(/^[a-f0-9]{64}$/),
    expiresAt: z.iso.datetime(),
    nonceCommitment: z.string().regex(/^[a-f0-9]{64}$/),
    idempotencyKeyCommitment: z.string().regex(/^[a-f0-9]{64}$/),
    operation: z.string().regex(/^reserve_split:[0-9a-f-]{36}$/),
    environment: z.literal("mock"),
    agentId: z.string().optional(),
    vendorId: z.string().optional(),
    approvalThreshold: z.number().int().min(2),
    createdByUserId: z.uuid(),
    createdAt: z.iso.datetime(),
    approvals: z.array(treasuryApprovalSchema),
  })
  .strict();
const ledgerAccountSchema = z
  .object({
    id: z.uuid(),
    organizationId: z.uuid(),
    assetId: z.literal("mock:celo:usdc"),
    code: z.string(),
    name: z.string(),
    accountType: z.enum(["ASSET", "LIABILITY", "EQUITY", "REVENUE", "EXPENSE"]),
    normalSide: z.enum(["DEBIT", "CREDIT"]),
    postedBalanceAtomic: z.string().regex(/^\d+$/),
    reservedBalanceAtomic: z.string().regex(/^\d+$/),
    availableBalanceAtomic: z.string().regex(/^\d+$/),
    version: z.number().int(),
  })
  .strict();
const activePolicySchema = z
  .object({
    id: z.uuid(),
    organizationId: z.uuid(),
    version: z.number().int().positive(),
    digest: z.string().regex(/^[a-f0-9]{64}$/),
    rules: z.record(z.string(), z.unknown()),
  })
  .strict();
const splitTemplateSchema = z
  .object({
    shares: z.array(
      z
        .object({
          recipientId: z.string(),
          basisPoints: z.number().int().positive(),
        })
        .strict(),
    ),
    remainderRecipientId: z.literal("payroll"),
    recipientCommitment: z.string().regex(/^[a-f0-9]{64}$/),
  })
  .strict();
const treasuryWorkspaceSchema = z
  .object({
    balanceSource: z.literal("ledger-derived internal"),
    custodyStatus: z.literal("not on-chain verified"),
    asset: z
      .object({
        assetId: z.literal("mock:celo:usdc"),
        symbol: z.literal("Mock USDC"),
        decimals: z.literal(6),
        environment: z.literal("mock"),
      })
      .strict(),
    accounts: z.array(ledgerAccountSchema),
    activePolicy: activePolicySchema.nullable(),
    proposals: z.array(treasuryProposalSchema),
    splitTemplate: splitTemplateSchema,
  })
  .strict();
const splitPreviewSchema = z
  .object({
    amountAtomic: z.string().regex(/^[1-9][0-9]*$/),
    allocations: z.array(
      z
        .object({
          recipientId: z.string(),
          basisPoints: z.number().int(),
          amountAtomic: z.string().regex(/^\d+$/),
        })
        .strict(),
    ),
    remainderRecipientId: z.literal("payroll"),
    recipientCommitment: z.string().regex(/^[a-f0-9]{64}$/),
  })
  .strict();
const treasuryPolicySchema = z
  .object({
    id: z.uuid(),
    organizationId: z.uuid(),
    version: z.number().int(),
    digest: z.string().regex(/^[a-f0-9]{64}$/),
    rules: z.record(z.string(), z.unknown()),
  })
  .strict();
const reserveResultSchema = z
  .object({
    verification: z
      .object({
        executable: z.literal(true),
        verification: z.literal("offchain"),
      })
      .strict(),
    reservation: z.record(z.string(), z.unknown()),
    created: z.boolean(),
    split: splitPreviewSchema,
  })
  .strict();
const cfoProposalSchema = z
  .object({
    id: z.uuid(),
    organizationId: z.uuid(),
    inferenceRunId: z.uuid(),
    sourceAccountId: z.uuid(),
    reservationId: z.uuid().nullable(),
    assetId: z.string(),
    maximumAmountAtomic: z.string().regex(/^[1-9][0-9]*$/),
    allocations: z.array(
      z
        .object({
          category: z.string(),
          amountAtomic: z.string().regex(/^[1-9][0-9]*$/),
          reason: z.string(),
          supportingRecordIds: z.array(z.uuid()),
          confidenceBps: z.number().int().min(0).max(10_000),
          uncertainty: z.string(),
        })
        .strict(),
    ),
    supportingRecordIds: z.array(z.uuid()),
    status: z.enum(["PENDING", "APPROVED", "REJECTED"]),
    provider: z.string(),
    model: z.string(),
    attestationStatus: z.string(),
    inputClassification: z.string(),
    promptTemplateVersion: z.string(),
    responseValidationStatus: z.literal("VALIDATED"),
    decisionNote: z.string().nullable(),
    decidedAt: z.iso.datetime().nullable(),
    createdAt: z.iso.datetime(),
  })
  .strict();
const cfoWorkspaceSchema = z
  .object({
    providerMode: z.enum(["mock", "deepseek"]),
    externalCallsEnabled: z.boolean(),
    attestationVerification: z.literal("not-requested"),
    proposals: z.array(cfoProposalSchema),
  })
  .strict();
const atomicString = z.string().regex(/^-?\d+$/);
const hexString = z.string().regex(/^0x[0-9a-fA-F]+$/);
const cashForecastSchema = z
  .object({
    from: z.string(),
    days: z.number().int(),
    assets: z.array(
      z
        .object({
          assetId: z.string(),
          days: z.array(
            z
              .object({
                date: z.string(),
                inflowAtomic: atomicString,
                outflowAtomic: atomicString,
                netAtomic: atomicString,
                closingAtomic: atomicString.nullable(),
              })
              .strict(),
          ),
          inflowAtomic: atomicString,
          outflowAtomic: atomicString,
          netAtomic: atomicString,
          undatedOutflowAtomic: atomicString,
          openingAtomic: atomicString.nullable(),
          floorAtomic: atomicString.nullable(),
          floorBreachDate: z.string().nullable(),
        })
        .strict(),
    ),
    invoiceIds: z.array(z.string()),
    billIds: z.array(z.string()),
    logSequence: z.number().int(),
    entryHash: hexString,
  })
  .strict();
const cfoLogSchema = z
  .object({
    expectedSigner: hexString.nullable(),
    verification: z.object({
      ok: z.boolean(),
      entries: z.number().int().optional(),
      signer: hexString.nullable().optional(),
      brokenAt: z.number().int().optional(),
      reason: z
        .enum([
          "SEQUENCE_GAP",
          "BROKEN_LINK",
          "HASH_MISMATCH",
          "BAD_SIGNATURE",
          "WRONG_SIGNER",
          "UNSIGNED",
        ])
        .optional(),
    }),
    entries: z.array(
      z.object({ sequence: z.number().int(), kind: z.string() }).passthrough(),
    ),
  })
  .strict();
const agentSchema = z
  .object({
    id: z.uuid(),
    organizationId: z.uuid(),
    ownerUserId: z.uuid(),
    purpose: z.string(),
    provider: z.string(),
    status: z.enum(["ACTIVE", "REVOKED"]),
    allowedActions: z.array(z.string()),
    assetId: z.string(),
    chainId: z.string(),
    maxAmountAtomic: z.string().regex(/^[1-9][0-9]*$/),
    rollingBudgetAtomic: z.string().regex(/^[1-9][0-9]*$/),
    rollingWindowSeconds: z.number().int(),
    vendorAllowlist: z.array(z.string()),
    expiresAt: z.iso.datetime(),
    revokedAt: z.iso.datetime().nullable(),
    version: z.number().int(),
  })
  .strict();
const offerSchema = z
  .object({
    id: z.uuid(),
    organizationId: z.uuid(),
    agentId: z.uuid(),
    vendorId: z.string(),
    // A UUID from the mock vendor, a digest of the seller's 402 for x402 (ADR-0031).
    externalOfferId: z.string().regex(/^([0-9a-f-]{36}|[0-9a-f]{64})$/),
    serviceCode: z.string(),
    requestDigest: z.string().regex(/^[a-f0-9]{64}$/),
    offerDigest: z.string().regex(/^[a-f0-9]{64}$/),
    assetId: z.string(),
    chainId: z.string(),
    priceAtomic: z.string().regex(/^[1-9][0-9]*$/),
    recipientCommitment: z.string().regex(/^[a-f0-9]{64}$/),
    controlledTerms: z
      .object({
        documentCount: z.number().int(),
        classificationProfile: z.enum(["standard", "financial"]),
        deliverable: z.literal("classification-labels"),
        x402: z
          .object({
            resource: z.string(),
            payTo: z.string(),
            asset: z.string(),
            maxTimeoutSeconds: z.number().int(),
          })
          .strict()
          .optional(),
      })
      .strict(),
    expiresAt: z.iso.datetime(),
  })
  .strict();
const financialProposalSchema = z
  .object({
    id: z.uuid(),
    status: z.enum([
      "PENDING",
      "APPROVED",
      "CANCELLED",
      "EXPIRED",
      "SUPERSEDED",
      "STALE_POLICY",
    ]),
    policyVersion: z.number().int(),
    policyDigest: z.string().regex(/^[a-f0-9]{64}$/),
    instructionDigest: z.string().regex(/^[a-f0-9]{64}$/),
    expiresAt: z.iso.datetime(),
    approvalThreshold: z.number().int().min(2),
    approvals: z.array(treasuryApprovalSchema),
  })
  .loose();
const purchaseSchema = z
  .object({
    id: z.uuid(),
    organizationId: z.uuid(),
    agentId: z.uuid(),
    offerId: z.uuid(),
    financialProposalId: z.uuid().nullable(),
    status: z.enum([
      "CLAIMED",
      "AWAITING_APPROVAL",
      "PAYMENT_PENDING",
      "COMPLETED",
      "DENIED",
      "FAILED",
    ]),
    requestDigest: z.string().regex(/^[a-f0-9]{64}$/),
    failureCode: z.string().nullable(),
    mockPaymentReference: z.string().nullable(),
    paymentTxHash: z.string().nullable(),
    deliverable: z.record(z.string(), z.unknown()).nullable(),
    completedAt: z.iso.datetime().nullable(),
    version: z.number().int(),
  })
  .strict();
const purchaseWithProposalSchema = purchaseSchema.extend({
  financialProposal: financialProposalSchema.nullable(),
});
const agentWalletSchema = z
  .object({
    vendor: z.enum(["mock", "x402"]),
    address: z.string().nullable(),
    asset: z.string().nullable(),
    balanceAtomic: z.string().regex(/^\d+$/).nullable(),
  })
  .strict();
export type AgentWallet = z.infer<typeof agentWalletSchema>;
const agentWorkspaceSchema = z
  .object({
    executionEnabled: z.boolean(),
    settlementMode: z.literal("mock"),
    vendor: z
      .object({
        id: z.string(),
        serviceCode: z.string(),
        recipientCommitment: z.string().regex(/^[a-f0-9]{64}$/),
        untrustedTextUsedForAuthorization: z.literal(false),
      })
      .strict(),
    agents: z.array(agentSchema),
    offers: z.array(offerSchema),
    purchases: z.array(purchaseWithProposalSchema),
  })
  .strict();
const payrollStatusSchema = z.enum([
  "DRAFT",
  "REVIEW",
  "APPROVED",
  "PROCESSING",
  "SETTLED",
  "FAILED",
]);
const payrollSummarySchema = z
  .object({
    id: z.uuid(),
    organizationId: z.uuid(),
    reference: z.string(),
    status: payrollStatusSchema,
    assetId: z.string(),
    manifestDigest: z.string().regex(/^[a-f0-9]{64}$/),
    totalGrossAtomic: z.string().regex(/^\d+$/),
    totalNetAtomic: z.string().regex(/^\d+$/),
    lineCount: z.number().int().nonnegative(),
    calculationAssumption: z.literal("SYNTHETIC_NO_TAX"),
    approvedManifestDigest: z
      .string()
      .regex(/^[a-f0-9]{64}$/)
      .nullable(),
    approvedAt: z.iso.datetime().nullable(),
    version: z.number().int().positive(),
    confidentiality: z.string(),
  })
  .strict();
const payrollBatchSchema = payrollSummarySchema
  .extend({
    lines: z.array(
      z
        .object({
          id: z.uuid(),
          employeeCode: z.string(),
          userId: z.uuid().nullable(),
          grossAmountAtomic: z.string().regex(/^\d+$/),
          netAmountAtomic: z.string().regex(/^\d+$/),
          profile: z
            .object({
              legalName: z.string(),
              address: z.string(),
              payoutAccount: z.string(),
            })
            .strict(),
        })
        .strict(),
    ),
  })
  .strict();
const payslipSchema = z
  .object({
    id: z.uuid(),
    batchId: z.uuid(),
    reference: z.string(),
    status: payrollStatusSchema,
    assetId: z.string(),
    employeeCode: z.string(),
    legalName: z.string(),
    address: z.string(),
    payoutAccount: z.string(),
    grossAmountAtomic: z.string().regex(/^\d+$/),
    netAmountAtomic: z.string().regex(/^\d+$/),
    calculationAssumption: z.literal("SYNTHETIC_NO_TAX"),
    confidentiality: z.string(),
  })
  .strict();
const payrollAnalysisSchema = z
  .object({
    id: z.string(),
    mode: z.literal("deterministic"),
    findings: z.array(
      z
        .object({
          lineId: z.uuid(),
          code: z.enum([
            "ABOVE_2X_MEDIAN",
            "DUPLICATE_AMOUNT",
            "REVIEW_RECOMMENDED",
          ]),
          severity: z.enum(["LOW", "MEDIUM", "HIGH"]),
          explanation: z.string(),
        })
        .strict(),
    ),
    attestationStatus: z.literal("NOT_REQUESTED"),
    confidentiality: z.string(),
  })
  .strict();
const payrollPayoutTransactionSchema = z
  .object({
    chainId: z.number().int().positive(),
    to: z.string().regex(/^0x[0-9a-f]{40}$/),
    data: z.string().regex(/^0x[0-9a-f]+$/),
  })
  .strict();
const payrollPayoutRunSchema = z
  .object({
    id: z.uuid(),
    batchId: z.uuid(),
    status: z.enum(["PREPARED", "PROCESSING", "SETTLED"]),
    signerAccountId: z.string().min(2),
    approvedManifestDigest: z.string().regex(/^[a-f0-9]{64}$/),
    settledAt: z.iso.datetime().nullable(),
    items: z.array(
      z
        .object({
          id: z.uuid(),
          payrollLineId: z.uuid(),
          status: z.enum(["PREPARED", "RECONCILING", "VERIFIED"]),
          transactionHash: z.string().nullable(),
          evidenceDigest: z
            .string()
            .regex(/^[a-f0-9]{64}$/)
            .nullable(),
          verifiedAt: z.iso.datetime().nullable(),
          transaction: payrollPayoutTransactionSchema.nullable(),
        })
        .strict(),
    ),
  })
  .strict();
const reconciliationCaseSchema = z
  .object({
    id: z.uuid(),
    reasonCode: z.string(),
    status: z.string(),
    createdAt: z.iso.datetime(),
  })
  .strict();
const operationAttemptSchema = z
  .object({
    id: z.uuid(),
    provider: z.string(),
    status: paymentStatusSchema,
    version: z.number().int(),
    pollCount: z.number().int(),
    createdAt: z.iso.datetime(),
    updatedAt: z.iso.datetime(),
    reconciliationCase: reconciliationCaseSchema.nullable(),
  })
  .strict();
const operationsDashboardSchema = z
  .object({
    generatedAt: z.iso.datetime(),
    stuckThresholdSeconds: z.number().int().positive(),
    queued: z.array(
      z
        .object({
          id: z.uuid(),
          topic: z.string(),
          aggregateId: z.string(),
          attempts: z.number().int(),
          availableAt: z.iso.datetime(),
          lastErrorCode: z.string().nullable(),
          createdAt: z.iso.datetime(),
        })
        .strict(),
    ),
    pending: z.array(operationAttemptSchema),
    stuck: z.array(operationAttemptSchema),
    refunded: z.array(operationAttemptSchema),
    completed: z.array(operationAttemptSchema),
  })
  .strict();
const operationsMetricsSchema = z
  .object({
    generatedAt: z.iso.datetime(),
    paymentsByStatus: z.record(z.string(), z.number().int().nonnegative()),
    queuedOutboxEvents: z.number().int().nonnegative(),
    openReconciliationCases: z.number().int().nonnegative(),
    stalePendingPayments: z.number().int().nonnegative(),
    oldestQueuedAt: z.iso.datetime().nullable(),
  })
  .strict();
const financeAgentTimelineStepSchema = z
  .object({
    code: z.enum([
      "TRIGGER",
      "EVIDENCE",
      "INFERENCE",
      "POLICY",
      "RESERVATION",
      "APPROVAL_BOUNDARY",
      "RECONCILIATION",
    ]),
    status: z.enum(["COMPLETE", "PENDING", "BLOCKED", "FAILED"]),
    title: z.string(),
    detail: z.string(),
    occurredAt: z.iso.datetime().nullable(),
  })
  .strict();
const financeAgentRunSchema = z
  .object({
    id: z.uuid(),
    state: z.string(),
    triggerType: z.string(),
    objective: z.string(),
    correlationId: z.string(),
    evidence: z
      .object({
        invoiceId: z.uuid(),
        paymentAttemptId: z.uuid(),
        settlementPostingId: z.uuid(),
        journalId: z.uuid().nullable(),
      })
      .strict(),
    inference: z
      .object({
        status: z.string(),
        provider: z.string().nullable(),
        model: z.string().nullable(),
        attestationStatus: z.string(),
        inputDigest: z.string().nullable(),
        responseDigest: z.string().nullable(),
        errorCode: z.string().nullable(),
      })
      .strict(),
    policy: z
      .object({
        outcome: z.string().nullable(),
        reasonCodes: z.array(z.string()),
        digest: z.string().nullable(),
        version: z.number().int().nullable(),
        instructionDigest: z.string().nullable(),
      })
      .strict(),
    reservation: z
      .object({
        id: z.uuid(),
        status: z.string(),
        assetId: z.string().nullable(),
        amountAtomic: z.string().nullable(),
        expiresAt: z.iso.datetime().nullable(),
      })
      .strict()
      .nullable(),
    approvalBoundary: z
      .object({
        backendSigning: z.literal(false),
        mode: z.literal("HUMAN_APPROVAL_REQUIRED"),
        transferExecution: z.literal("SEEDED_FULFILMENT_ONLY"),
        proposalId: z.uuid().nullable(),
        proposalStatus: z.string(),
        approvalCount: z.number().int().nonnegative(),
        approvalThreshold: z.number().int().positive().nullable(),
      })
      .strict(),
    procurement: z
      .object({
        agentId: z.uuid().nullable(),
        offerId: z.uuid().nullable(),
        purchaseId: z.uuid(),
        status: z.string(),
        providerMode: z.literal("SEEDED_PROTOTYPE"),
        liveSettlement: z.literal(false),
      })
      .strict()
      .nullable(),
    reconciliation: z
      .object({
        paymentStatus: z.string(),
        provider: z.string(),
        settlementCompletedAt: z.iso.datetime().nullable(),
        caseStatus: z.string().nullable(),
        reasonCode: z.string().nullable(),
      })
      .strict(),
    steps: z.array(financeAgentTimelineStepSchema).length(7),
    createdAt: z.iso.datetime(),
    updatedAt: z.iso.datetime(),
  })
  .strict();
const auditPageSchema = z
  .object({
    events: z.array(
      z
        .object({
          id: z.uuid(),
          sequence: z.number().int().positive(),
          actorId: z.uuid().nullable(),
          eventType: z.string(),
          entityType: z.string(),
          entityId: z.string(),
          correlationId: z.string(),
          traceId: z.string().nullable(),
          previousHash: z.string().nullable(),
          eventHash: z.string(),
          metadata: z.record(z.string(), z.unknown()),
          createdAt: z.iso.datetime(),
        })
        .strict(),
    ),
    nextCursor: z.uuid().nullable(),
    integrity: z
      .object({
        verified: z.boolean(),
        eventCount: z.number().int().nonnegative(),
        headHash: z.string().nullable(),
        algorithm: z.literal("SHA-256"),
      })
      .strict(),
  })
  .strict();
const recheckSchema = z
  .object({
    actionId: z.uuid(),
    caseId: z.uuid(),
    paymentId: z.uuid(),
    action: z.literal("RECHECK_EXISTING_PAYMENT"),
    status: z.literal("QUEUED"),
    createdAt: z.iso.datetime(),
  })
  .strict();

export type PayrollSummary = z.infer<typeof payrollSummarySchema>;
export type OrganizationMember = z.infer<typeof organizationMemberSchema>;
export type OrganizationInvite = z.infer<typeof organizationInviteSchema>;
export type PayrollBatch = z.infer<typeof payrollBatchSchema>;
export type Payslip = z.infer<typeof payslipSchema>;
export type PayrollAnalysis = z.infer<typeof payrollAnalysisSchema>;
export type PayrollPayoutTransaction = z.infer<
  typeof payrollPayoutTransactionSchema
>;
export type PayrollPayoutRun = z.infer<typeof payrollPayoutRunSchema>;
export type OperationsDashboard = z.infer<typeof operationsDashboardSchema>;
export type OperationsMetrics = z.infer<typeof operationsMetricsSchema>;
export type FinanceAgentRun = z.infer<typeof financeAgentRunSchema>;
export type AuditPage = z.infer<typeof auditPageSchema>;
const evmAddressSchema = z
  .string()
  .regex(/^0x[0-9a-f]{40}$/)
  .transform((value) => value as `0x${string}`);
const vaultBindingSchema = z
  .object({
    organizationId: z.string().min(1),
    chainId: z.number().int().positive(),
    factoryAddress: evmAddressSchema,
    vaultAddress: evmAddressSchema,
    ownerAddress: evmAddressSchema,
    assetId: z.string().min(1),
    organizationCommitment: z.string().regex(/^0x[0-9a-f]{64}$/),
    fromBlock: z.string().regex(/^\d+$/),
    cashSyncedBlock: z.string().regex(/^\d+$/).nullable(),
    verifiedAt: z.iso.datetime(),
  })
  .strict();
const vaultOverviewSchema = z
  .object({
    binding: vaultBindingSchema.nullable(),
    asset: z
      .object({
        assetId: z.string().min(1),
        symbol: z.string().min(1),
        decimals: z.number().int().min(0).max(36),
      })
      .strict()
      .nullable(),
    organizationCommitment: z
      .string()
      .regex(/^0x[0-9a-f]{64}$/)
      .transform((value) => value as `0x${string}`),
    chainId: z.number().int().positive().nullable(),
    factoryAddress: evmAddressSchema.nullable(),
    tokenAddress: evmAddressSchema.nullable(),
    agentAddress: evmAddressSchema.nullable(),
    // ADR-0024/0025: the agent's gas, in the currency it pays fees in.
    agentGas: z
      .object({
        symbol: z.enum(["CELO", "USDC"]),
        decimals: z.number().int().min(0).max(36),
        balanceAtomic: z.string().regex(/^(0|[1-9][0-9]{0,77})$/),
      })
      .strict()
      .nullable(),
    onChainAgent: evmAddressSchema.nullable(),
    agentRotationNeeded: z.boolean(),
    liveEnabled: z.boolean(),
  })
  .strict();
const payeeSchema = z
  .object({
    id: z.uuid(),
    organizationId: z.string().min(1),
    vendorRef: z.string().min(1),
    address: evmAddressSchema,
    pendingAddress: evmAddressSchema.nullable(),
    status: z.enum([
      "PENDING_FIRST_APPROVAL",
      "PINNED",
      "ADDRESS_CHANGED_HOLD",
    ]),
    pinnedAt: z.iso.datetime().nullable(),
    // ADR-0026: open sanctions findings for the payee's current address.
    screening: z.array(
      z
        .object({
          level: z.enum(["STOP", "HOLD"]),
          source: z.enum(["SANCTIONS_ORACLE", "USDC_BLACKLIST", "DENY_LIST"]),
          counterparty: evmAddressSchema.nullable(),
          txHash: z.string().nullable(),
          createdAt: z.iso.datetime(),
        })
        .strict(),
    ),
  })
  .strict();
const vendorBillSchema = z
  .object({
    id: z.uuid(),
    organizationId: z.string().min(1),
    payeeId: z.uuid(),
    billKey: z
      .string()
      .regex(/^0x[0-9a-f]{64}$/)
      .transform((value) => value as `0x${string}`),
    payeeAddress: evmAddressSchema,
    assetId: z.string().min(1),
    amountAtomic: z.string().regex(/^[1-9]\d*$/),
    documentSha256: z.string().regex(/^[0-9a-f]{64}$/),
    dueAt: z.iso.datetime().nullable(),
    status: z.enum([
      "HELD",
      "QUEUED",
      "BOOKED",
      "PROPOSED",
      "PAID",
      "CANCELLED",
      "UNKNOWN",
    ]),
    routeReasons: z.array(z.string()),
    pendingAction: z.enum(["BOOK", "AUTOPAY", "PROPOSE"]).nullable(),
    pendingTxHash: z.string().nullable(),
    pendingSentAt: z.iso.datetime().nullable(),
    paidTxHash: z.string().nullable(),
    paidBy: z.enum(["AUTOPAID", "APPROVED"]).nullable(),
    journalId: z.string().nullable(),
    createdAt: z.iso.datetime(),
  })
  .strict();
const queuedSchema = z.object({ queued: z.literal(true) }).strict();
const bytes32Schema = z
  .string()
  .regex(/^0x[0-9a-f]{64}$/)
  .transform((value) => value as `0x${string}`);
const vaultInvoiceStatusSchema = z.enum([
  "BOOKING",
  "OPEN",
  "PAID",
  "CANCELLED",
  "UNKNOWN",
]);
const vaultInvoiceSchema = z
  .object({
    id: z.uuid(),
    invoiceId: z.uuid(),
    status: vaultInvoiceStatusSchema,
    invoiceKey: bytes32Schema,
    docHash: bytes32Schema,
    vaultAddress: evmAddressSchema,
    amountAtomic: z.string().regex(/^[1-9]\d*$/),
    paidTxHash: z.string().nullable(),
    payerAddress: evmAddressSchema.nullable(),
    paidAt: z.iso.datetime().nullable(),
    createdAt: z.iso.datetime(),
  })
  .strict();
const payableInvoiceSchema = z
  .object({
    chainId: z.number().int().positive(),
    vaultAddress: evmAddressSchema,
    tokenAddress: evmAddressSchema,
    invoiceKey: bytes32Schema,
    docHash: bytes32Schema,
    amountAtomic: z.string().regex(/^[1-9]\d*$/),
    status: vaultInvoiceStatusSchema,
    paidTxHash: z.string().nullable(),
  })
  .strict();

export type VaultOverview = z.infer<typeof vaultOverviewSchema>;
export type VaultPayee = z.infer<typeof payeeSchema>;
export type VendorBill = z.infer<typeof vendorBillSchema>;
const billIntakeSchema = z
  .object({
    documentSha256: z.string().regex(/^[0-9a-f]{64}$/),
    extracted: z
      .object({
        vendorRef: z.string(),
        payeeAddress: z
          .string()
          .regex(/^0x[0-9a-f]{40}$/)
          .nullable(),
        amountAtomic: z.string().regex(/^[1-9][0-9]*$/),
        dueAt: z.string().nullable(),
        invoiceNumber: z.string().nullable(),
      })
      .strict(),
    flags: z.array(
      z.enum([
        "DUPLICATE_DOCUMENT",
        "POSSIBLE_DUPLICATE",
        "UNUSUAL_AMOUNT",
        "NEW_PAYEE",
        "PAYEE_ADDRESS_CHANGED",
        "ADDRESS_MISSING",
      ]),
    ),
    provider: z.string(),
    model: z.string(),
    attestationStatus: z.literal("NOT_REQUESTED"),
    logSequence: z.number().int(),
  })
  .strict();
export type BillIntake = z.infer<typeof billIntakeSchema>;
const invoiceDraftSchema = z
  .object({
    currency: z.string(),
    customer: z
      .object({ displayName: z.string(), email: z.string().optional() })
      .strict(),
    lineItems: z
      .array(
        z
          .object({
            description: z.string(),
            amountAtomic: z.string().regex(/^[1-9][0-9]*$/),
          })
          .strict(),
      )
      .min(1),
    dueDate: z.string().nullable(),
    provider: z.string(),
    model: z.string(),
    attestationStatus: z.literal("NOT_REQUESTED"),
    draftId: z.uuid(),
    logSequence: z.number().int(),
  })
  .strict();
export type InvoiceDraft = z.infer<typeof invoiceDraftSchema>;
const invoiceRemindersSchema = z.array(
  z
    .object({
      kind: z.enum(["DUE_SOON", "DUE_TODAY", "OVERDUE"]),
      recipientEmail: z.string(),
      channel: z.string(),
      sentAt: z.string(),
    })
    .strict(),
);
export type InvoiceReminder = z.infer<typeof invoiceRemindersSchema>[number];
const treasuryBucketsSchema = z
  .object({
    accountId: z.uuid(),
    assetId: z.string(),
    postedAtomic: atomicString,
    reservedAtomic: atomicString,
    bucketedAtomic: atomicString,
    reserveFloorAtomic: atomicString,
    operatingAtomic: atomicString,
    buckets: z.array(
      z
        .object({
          code: z.string(),
          name: z.string(),
          amountAtomic: atomicString,
        })
        .strict(),
    ),
  })
  .strict();
export type TreasuryBuckets = z.infer<typeof treasuryBucketsSchema>;
const weeklyReportSchema = z
  .object({
    report: z
      .object({
        weekStart: z.string(),
        payload: z.object({
          weekStart: z.string(),
          forecast: z
            .object({
              assets: z.array(
                z
                  .object({
                    assetId: z.string(),
                    inflowAtomic: z.string(),
                    outflowAtomic: z.string(),
                    netAtomic: z.string(),
                    // Reports written before ADR-0030 have no floor.
                    floorBreachDate: z.string().nullable().optional(),
                  })
                  .passthrough(),
              ),
            })
            .passthrough(),
          overdueInvoices: z.object({
            count: z.number().int(),
            byAsset: z.array(
              z.object({ assetId: z.string(), amountAtomic: z.string() }),
            ),
          }),
          billsWaitingOnOwner: z.number().int(),
          remindersLastWeek: z.number().int(),
        }),
        createdAt: z.string(),
      })
      .strict()
      .nullable(),
  })
  .strict();
export type WeeklyReport = NonNullable<
  z.infer<typeof weeklyReportSchema>["report"]
>;
export type VaultInvoice = z.infer<typeof vaultInvoiceSchema>;

// ADR-0032: naira on-ramp into the bound vault.
const rampOrderSchema = z
  .object({
    id: z.string().uuid(),
    provider: z.string(),
    status: z.enum([
      "QUOTED",
      "AWAITING_FIAT",
      "PROCESSING",
      "DELIVERED",
      "FAILED",
      "EXPIRED",
      "MISMATCH",
    ]),
    fiatCurrency: z.literal("NGN"),
    fiatAmountMinor: z.string().regex(/^\d+$/),
    usdcAtomic: z.string().regex(/^\d+$/),
    destination: evmAddressSchema,
    quoteExpiresAt: z.string().datetime(),
    confirmedAt: z.string().datetime().nullable(),
    instructions: z.record(z.string(), z.string()).nullable(),
    txHash: z.string().nullable(),
    failureCode: z.string().nullable(),
  })
  .strict();
const rampOrdersSchema = z
  .object({
    provider: z.string(),
    dailyCapAtomic: z.string().regex(/^\d+$/),
    usedTodayAtomic: z.string().regex(/^\d+$/),
    remainingTodayAtomic: z.string().regex(/^\d+$/),
    orders: z.array(rampOrderSchema),
  })
  .strict();
export type RampOrder = z.infer<typeof rampOrderSchema>;
export type RampOrders = z.infer<typeof rampOrdersSchema>;
export type PayableInvoice = z.infer<typeof payableInvoiceSchema>;
export type CreateBillInput = {
  vendorRef: string;
  address: string;
  amountAtomic: string;
  documentSha256: string;
  dueAt?: string;
};

export class ApiError extends Error {
  constructor(
    readonly status: number,
    readonly code:
      | "UNAUTHORIZED"
      | "FORBIDDEN"
      | "INVALID_RESPONSE"
      | "UNAVAILABLE"
      | "CONFLICT"
      | "REQUEST_FAILED",
  ) {
    super(code);
    this.name = "ApiError";
  }
}

function csrfToken(): string {
  if (typeof document === "undefined") return "";
  const value = document.cookie
    .split(";")
    .map((part) => part.trim())
    .find((part) => part.startsWith("coffer_csrf="))
    ?.slice("coffer_csrf=".length);
  return value && /^[A-Za-z0-9_-]{43}$/.test(value)
    ? decodeURIComponent(value)
    : "";
}

function errorForStatus(status: number): ApiError {
  if (status === 401) return new ApiError(status, "UNAUTHORIZED");
  if (status === 403) return new ApiError(status, "FORBIDDEN");
  if (status === 409) return new ApiError(status, "CONFLICT");
  if (status === 502 || status === 503 || status === 504)
    return new ApiError(status, "UNAVAILABLE");
  return new ApiError(status, "REQUEST_FAILED");
}

async function request<T>(
  path: string,
  schema: z.ZodType<T>,
  init: RequestInit = {},
  useCsrf = false,
): Promise<T> {
  const headers = new Headers(init.headers);
  headers.set("accept", "application/json");
  // FormData sets its own multipart boundary.
  if (init.body && !(init.body instanceof FormData))
    headers.set("content-type", "application/json");
  if (useCsrf) {
    const token = csrfToken();
    if (!token) throw new ApiError(401, "UNAUTHORIZED");
    headers.set("x-csrf-token", token);
  }

  let response: Response;
  try {
    response = await fetch(`/api/coffer${path}`, {
      ...init,
      headers,
      credentials: "same-origin",
      cache: "no-store",
    });
  } catch {
    throw new ApiError(0, "UNAVAILABLE");
  }
  if (!response.ok) throw errorForStatus(response.status);

  let payload: unknown;
  try {
    payload = await response.json();
  } catch {
    throw new ApiError(response.status, "INVALID_RESPONSE");
  }
  const parsed = schema.safeParse(payload);
  if (!parsed.success) throw new ApiError(response.status, "INVALID_RESPONSE");
  return parsed.data;
}

/** What to show for "Signed in as": the verified email, else a short wallet address. */
export function signedInAs(session: SessionPrincipal | null): string {
  if (session?.email) return session.email;
  const wallet = session?.wallets[0]?.accountId;
  if (!wallet) return "your account";
  return /^0x[0-9a-f]{40}$/.test(wallet)
    ? `${wallet.slice(0, 6)}…${wallet.slice(-4)}`
    : wallet;
}

export const cofferApi = {
  privySession: (input: PrivySessionInput) =>
    request("/v1/auth/privy", verifyResultSchema, {
      method: "POST",
      body: JSON.stringify(input),
    }),
  session: () => request("/v1/auth/session", sessionSchema),
  organizations: () =>
    request("/v1/organizations", z.array(organizationSchema)),
  organizationMembers: (organizationId: string) =>
    request(
      `/v1/orgs/${encodeURIComponent(organizationId)}/members`,
      z.array(organizationMemberSchema),
    ),
  inviteEmployee: (organizationId: string, targetEmail: string) =>
    request(
      `/v1/orgs/${encodeURIComponent(organizationId)}/invites`,
      organizationInviteSchema,
      {
        method: "POST",
        body: JSON.stringify({ targetEmail, role: "employee" }),
      },
      true,
    ),
  acceptInvitation: (token: string) =>
    request(
      "/v1/invites/accept",
      acceptedInviteSchema,
      { method: "POST", body: JSON.stringify({ token }) },
      true,
    ),
  revokeOrganizationMember: (organizationId: string, userId: string) =>
    request(
      `/v1/orgs/${encodeURIComponent(organizationId)}/members/${encodeURIComponent(userId)}`,
      revokedSchema,
      { method: "DELETE" },
      true,
    ),
  createOrganization: (input: CreateOrganizationInput) =>
    request(
      "/v1/organizations",
      organizationSchema,
      { method: "POST", body: JSON.stringify(input) },
      true,
    ),
  logout: () =>
    request("/v1/auth/logout", revokedSchema, { method: "POST" }, true),
  invoices: (organizationId: string) =>
    request(
      `/v1/orgs/${encodeURIComponent(organizationId)}/invoices`,
      z.array(invoiceSchema),
    ),
  createInvoice: (organizationId: string, input: CreateInvoiceInput) =>
    request(
      `/v1/orgs/${encodeURIComponent(organizationId)}/invoices`,
      createdInvoiceSchema,
      { method: "POST", body: JSON.stringify(input) },
      true,
    ),
  updateInvoice: (
    organizationId: string,
    invoiceId: string,
    input: Partial<CreateInvoiceInput>,
  ) =>
    request(
      `/v1/orgs/${encodeURIComponent(organizationId)}/invoices/${encodeURIComponent(invoiceId)}`,
      invoiceSchema,
      { method: "PATCH", body: JSON.stringify(input) },
      true,
    ),
  issueInvoice: (organizationId: string, invoiceId: string) =>
    request(
      `/v1/orgs/${encodeURIComponent(organizationId)}/invoices/${encodeURIComponent(invoiceId)}/issue`,
      invoiceSchema,
      { method: "POST" },
      true,
    ),
  voidInvoice: (organizationId: string, invoiceId: string) =>
    request(
      `/v1/orgs/${encodeURIComponent(organizationId)}/invoices/${encodeURIComponent(invoiceId)}/void`,
      invoiceSchema,
      { method: "POST" },
      true,
    ),
  publicInvoice: (publicToken: string) =>
    request(
      `/v1/public/invoices/${encodeURIComponent(publicToken)}`,
      publicInvoiceSchema,
    ),
  publicSettlementAssets: (publicToken: string) =>
    request(
      `/v1/public/invoices/${encodeURIComponent(publicToken)}/settlement/assets`,
      settlementAssetsSchema,
    ),
  createPublicQuote: (publicToken: string, input: PublicQuoteInput) =>
    request(
      `/v1/public/invoices/${encodeURIComponent(publicToken)}/quotes`,
      publicQuoteSchema,
      { method: "POST", body: JSON.stringify(input) },
    ),
  initiatePublicPayment: (
    publicToken: string,
    quoteId: string,
    idempotencyKey: string,
  ) =>
    request(
      `/v1/public/invoices/${encodeURIComponent(publicToken)}/payments`,
      publicPaymentSchema,
      {
        method: "POST",
        headers: { "Idempotency-Key": idempotencyKey },
        body: JSON.stringify({ quoteId }),
      },
    ),
  publicPayment: (publicToken: string, paymentId: string) =>
    request(
      `/v1/public/invoices/${encodeURIComponent(publicToken)}/payments/${encodeURIComponent(paymentId)}`,
      publicPaymentSchema,
    ),
  pollPublicPayment: (publicToken: string, paymentId: string) =>
    request(
      `/v1/public/invoices/${encodeURIComponent(publicToken)}/payments/${encodeURIComponent(paymentId)}/poll`,
      publicPaymentSchema,
      { method: "POST" },
    ),
  treasuryBuckets: (organizationId: string, accountId: string) =>
    request(
      `/v1/orgs/${encodeURIComponent(organizationId)}/treasury/buckets?accountId=${encodeURIComponent(accountId)}`,
      treasuryBucketsSchema,
    ),
  setTreasuryBucket: (
    organizationId: string,
    code: string,
    input: { accountId: string; name: string; amountAtomic: string },
  ) =>
    request(
      `/v1/orgs/${encodeURIComponent(organizationId)}/treasury/buckets/${encodeURIComponent(code)}`,
      treasuryBucketsSchema,
      { method: "PUT", body: JSON.stringify(input) },
      true,
    ),
  treasuryWorkspace: (organizationId: string) =>
    request(
      `/v1/orgs/${encodeURIComponent(organizationId)}/treasury`,
      treasuryWorkspaceSchema,
    ),
  activateTreasuryPolicy: (
    organizationId: string,
    input: TreasuryPolicyInput,
  ) =>
    request(
      `/v1/orgs/${encodeURIComponent(organizationId)}/treasury/policy`,
      treasuryPolicySchema,
      { method: "POST", body: JSON.stringify(input) },
      true,
    ),
  previewTreasurySplit: (organizationId: string, amountAtomic: string) =>
    request(
      `/v1/orgs/${encodeURIComponent(organizationId)}/treasury/split-proposals/preview`,
      splitPreviewSchema,
      { method: "POST", body: JSON.stringify({ amountAtomic }) },
      true,
    ),
  createTreasurySplit: (organizationId: string, input: TreasurySplitInput) =>
    request(
      `/v1/orgs/${encodeURIComponent(organizationId)}/treasury/split-proposals`,
      treasuryProposalSchema,
      {
        method: "POST",
        headers: { "Idempotency-Key": crypto.randomUUID() },
        body: JSON.stringify(input),
      },
      true,
    ),
  reviseTreasurySplit: (
    organizationId: string,
    proposalId: string,
    input: TreasurySplitInput,
  ) =>
    request(
      `/v1/orgs/${encodeURIComponent(organizationId)}/treasury/split-proposals/${encodeURIComponent(proposalId)}/revisions`,
      treasuryProposalSchema,
      {
        method: "POST",
        headers: { "Idempotency-Key": crypto.randomUUID() },
        body: JSON.stringify(input),
      },
      true,
    ),
  approveTreasurySplit: (
    organizationId: string,
    proposalId: string,
    walletAddress: string,
  ) =>
    request(
      `/v1/orgs/${encodeURIComponent(organizationId)}/treasury/split-proposals/${encodeURIComponent(proposalId)}/approvals`,
      treasuryProposalSchema,
      { method: "POST", body: JSON.stringify({ walletAddress }) },
      true,
    ),
  cancelTreasurySplit: (organizationId: string, proposalId: string) =>
    request(
      `/v1/orgs/${encodeURIComponent(organizationId)}/treasury/split-proposals/${encodeURIComponent(proposalId)}/cancel`,
      treasuryProposalSchema,
      { method: "POST" },
      true,
    ),
  reserveTreasurySplit: (organizationId: string, proposalId: string) =>
    request(
      `/v1/orgs/${encodeURIComponent(organizationId)}/treasury/split-proposals/${encodeURIComponent(proposalId)}/reserve`,
      reserveResultSchema,
      { method: "POST" },
      true,
    ),
  cfoWorkspace: (organizationId: string) =>
    request(
      `/v1/orgs/${encodeURIComponent(organizationId)}/ai/cfo/workspace`,
      cfoWorkspaceSchema,
    ),
  createCfoProposal: (organizationId: string, input: CfoProposalInput) =>
    request(
      `/v1/orgs/${encodeURIComponent(organizationId)}/ai/cfo/proposals`,
      cfoProposalSchema,
      { method: "POST", body: JSON.stringify(input) },
      true,
    ),
  decideCfoProposal: (
    organizationId: string,
    proposalId: string,
    decision: "APPROVED" | "REJECTED",
    note?: string,
  ) =>
    request(
      `/v1/orgs/${encodeURIComponent(organizationId)}/ai/cfo/proposals/${encodeURIComponent(proposalId)}/decision`,
      cfoProposalSchema,
      {
        method: "POST",
        body: JSON.stringify({ decision, ...(note ? { note } : {}) }),
      },
      true,
    ),
  createCashForecast: (organizationId: string) =>
    request(
      `/v1/orgs/${encodeURIComponent(organizationId)}/ai/cfo/forecasts`,
      cashForecastSchema,
      { method: "POST" },
      true,
    ),
  latestWeeklyReport: (organizationId: string) =>
    request(
      `/v1/orgs/${encodeURIComponent(organizationId)}/ai/cfo/reports/latest`,
      weeklyReportSchema,
    ),
  /** ADR-0029: an unverified draft from one sentence; creates nothing. */
  draftInvoiceFromText: (
    organizationId: string,
    input: { text: string; currency: string },
  ) =>
    request(
      `/v1/orgs/${encodeURIComponent(organizationId)}/invoices/draft-from-text`,
      invoiceDraftSchema,
      { method: "POST", body: JSON.stringify(input) },
      true,
    ),
  invoiceReminders: (organizationId: string, invoiceId: string) =>
    request(
      `/v1/orgs/${encodeURIComponent(organizationId)}/invoices/${encodeURIComponent(invoiceId)}/reminders`,
      invoiceRemindersSchema,
    ),
  cfoLog: (organizationId: string) =>
    request(
      `/v1/orgs/${encodeURIComponent(organizationId)}/ai/cfo/log`,
      cfoLogSchema,
    ),
  agentWallet: (organizationId: string) =>
    request(
      `/v1/orgs/${encodeURIComponent(organizationId)}/agent-wallet`,
      agentWalletSchema,
    ),
  agentWorkspace: (organizationId: string) =>
    request(
      `/v1/orgs/${encodeURIComponent(organizationId)}/agent-workspace`,
      agentWorkspaceSchema,
    ),
  createAgent: (organizationId: string, input: AgentInput) =>
    request(
      `/v1/orgs/${encodeURIComponent(organizationId)}/agents`,
      agentSchema,
      { method: "POST", body: JSON.stringify(input) },
      true,
    ),
  revokeAgent: (organizationId: string, agentId: string) =>
    request(
      `/v1/orgs/${encodeURIComponent(organizationId)}/agents/${encodeURIComponent(agentId)}/revoke`,
      agentSchema,
      { method: "POST" },
      true,
    ),
  activateAgentPolicy: (organizationId: string, agentId: string) =>
    request(
      `/v1/orgs/${encodeURIComponent(organizationId)}/agents/${encodeURIComponent(agentId)}/policy`,
      treasuryPolicySchema,
      { method: "POST" },
      true,
    ),
  requestAgentOffer: (
    organizationId: string,
    agentId: string,
    documentCount: number,
    classificationProfile: "standard" | "financial",
  ) =>
    request(
      `/v1/orgs/${encodeURIComponent(organizationId)}/agents/${encodeURIComponent(agentId)}/offers`,
      offerSchema,
      {
        method: "POST",
        body: JSON.stringify({
          serviceCode: "document-classification",
          documentCount,
          classificationProfile,
        }),
      },
      true,
    ),
  createAgentPurchase: (
    organizationId: string,
    agentId: string,
    offerId: string,
  ) =>
    request(
      `/v1/orgs/${encodeURIComponent(organizationId)}/agents/${encodeURIComponent(agentId)}/purchase-proposals`,
      purchaseSchema,
      { method: "POST", body: JSON.stringify({ offerId }) },
      true,
    ),
  approveAgentPurchase: (
    organizationId: string,
    purchaseId: string,
    walletAddress: string,
  ) =>
    request(
      `/v1/orgs/${encodeURIComponent(organizationId)}/agent-purchases/${encodeURIComponent(purchaseId)}/approvals`,
      financialProposalSchema,
      { method: "POST", body: JSON.stringify({ walletAddress }) },
      true,
    ),
  executeAgentPurchase: (organizationId: string, purchaseId: string) =>
    request(
      `/v1/orgs/${encodeURIComponent(organizationId)}/agent-purchases/${encodeURIComponent(purchaseId)}/execute`,
      purchaseSchema,
      { method: "POST" },
      true,
    ),
  payrollBatches: (organizationId: string) =>
    request(
      `/v1/orgs/${encodeURIComponent(organizationId)}/payroll/batches`,
      z.array(payrollSummarySchema),
    ),
  payrollBatch: (organizationId: string, batchId: string) =>
    request(
      `/v1/orgs/${encodeURIComponent(organizationId)}/payroll/batches/${encodeURIComponent(batchId)}`,
      payrollBatchSchema,
    ),
  importPayroll: (
    organizationId: string,
    input: {
      reference: string;
      assetId: string;
      synthetic: true;
      perEmployeeCapAtomic: string;
      batchCapAtomic: string;
      csv: string;
    },
  ) =>
    request(
      `/v1/orgs/${encodeURIComponent(organizationId)}/payroll/imports`,
      payrollSummarySchema,
      { method: "POST", body: JSON.stringify(input) },
      true,
    ),
  analyzePayroll: (organizationId: string, batchId: string) =>
    request(
      `/v1/orgs/${encodeURIComponent(organizationId)}/payroll/batches/${encodeURIComponent(batchId)}/analysis`,
      payrollAnalysisSchema,
      { method: "POST", body: JSON.stringify({ mode: "deterministic" }) },
      true,
    ),
  approvePayroll: (
    organizationId: string,
    batchId: string,
    expectedManifestDigest: string,
    expectedVersion: number,
  ) =>
    request(
      `/v1/orgs/${encodeURIComponent(organizationId)}/payroll/batches/${encodeURIComponent(batchId)}/approve`,
      payrollSummarySchema,
      {
        method: "POST",
        body: JSON.stringify({ expectedManifestDigest, expectedVersion }),
      },
      true,
    ),
  preparePayrollPayout: (
    organizationId: string,
    batchId: string,
    signerAddress: string,
    idempotencyKey: string,
  ) =>
    request(
      `/v1/orgs/${encodeURIComponent(organizationId)}/payroll/batches/${encodeURIComponent(batchId)}/payouts`,
      payrollPayoutRunSchema,
      {
        method: "POST",
        headers: { "Idempotency-Key": idempotencyKey },
        body: JSON.stringify({ signerAddress }),
      },
      true,
    ),
  reconcilePayrollPayout: (
    organizationId: string,
    batchId: string,
    itemId: string,
    transactionHash: string,
  ) =>
    request(
      `/v1/orgs/${encodeURIComponent(organizationId)}/payroll/batches/${encodeURIComponent(batchId)}/payouts/items/${encodeURIComponent(itemId)}/reconcile`,
      payrollPayoutRunSchema,
      {
        method: "POST",
        body: JSON.stringify({ transactionHash }),
      },
      true,
    ),
  payslips: () => request("/v1/me/payslips", z.array(payslipSchema)),
  operationsDashboard: (organizationId: string) =>
    request(
      `/v1/orgs/${encodeURIComponent(organizationId)}/operations/settlements`,
      operationsDashboardSchema,
    ),
  operationsMetrics: (organizationId: string) =>
    request(
      `/v1/orgs/${encodeURIComponent(organizationId)}/operations/metrics`,
      operationsMetricsSchema,
    ),
  financeAgentRuns: (organizationId: string) =>
    request(
      `/v1/orgs/${encodeURIComponent(organizationId)}/operations/finance-agent-runs?limit=10`,
      z.array(financeAgentRunSchema),
    ),
  auditEvents: (
    organizationId: string,
    eventType?: string,
    cursor?: string,
  ) => {
    const query = new URLSearchParams({ limit: "25" });
    if (eventType) query.set("eventType", eventType);
    if (cursor) query.set("cursor", cursor);
    return request(
      `/v1/orgs/${encodeURIComponent(organizationId)}/audit?${query}`,
      auditPageSchema,
    );
  },
  recheckReconciliation: (organizationId: string, caseId: string) =>
    request(
      `/v1/orgs/${encodeURIComponent(organizationId)}/operations/reconciliation/${encodeURIComponent(caseId)}/recheck`,
      recheckSchema,
      { method: "POST", headers: { "Idempotency-Key": crypto.randomUUID() } },
      true,
    ),
  vaultOverview: (organizationId: string) =>
    request(
      `/v1/orgs/${encodeURIComponent(organizationId)}/vault`,
      vaultOverviewSchema,
    ),
  bindVault: (
    organizationId: string,
    input: { vaultAddress: string; signature: string },
  ) =>
    request(
      `/v1/orgs/${encodeURIComponent(organizationId)}/vault/binding`,
      vaultBindingSchema,
      { method: "POST", body: JSON.stringify(input) },
      true,
    ),
  vaultPayees: (organizationId: string) =>
    request(
      `/v1/orgs/${encodeURIComponent(organizationId)}/vault/payees`,
      z.array(payeeSchema),
    ),
  confirmPayeeAddress: (
    organizationId: string,
    payeeId: string,
    note: string,
  ) =>
    request(
      `/v1/orgs/${encodeURIComponent(organizationId)}/vault/payees/${encodeURIComponent(payeeId)}/confirm-address`,
      payeeSchema,
      { method: "POST", body: JSON.stringify({ note }) },
      true,
    ),
  vaultInvoices: (organizationId: string) =>
    request(
      `/v1/orgs/${encodeURIComponent(organizationId)}/vault/invoices`,
      z.array(vaultInvoiceSchema),
    ),
  publicInvoiceVault: (publicToken: string) =>
    request(
      `/v1/public/invoices/${encodeURIComponent(publicToken)}/vault`,
      payableInvoiceSchema,
    ),
  vendorBills: (organizationId: string) =>
    request(
      `/v1/orgs/${encodeURIComponent(organizationId)}/vault/bills`,
      z.array(vendorBillSchema),
    ),
  /** ADR-0028: an unverified reading of a bill photo; books nothing. */
  readBillImage: (organizationId: string, image: File) => {
    const body = new FormData();
    body.append("image", image);
    return request(
      `/v1/orgs/${encodeURIComponent(organizationId)}/vault/bills/intake`,
      billIntakeSchema,
      { method: "POST", body },
      true,
    );
  },
  createVendorBill: (
    organizationId: string,
    input: CreateBillInput,
    idempotencyKey: string,
  ) =>
    request(
      `/v1/orgs/${encodeURIComponent(organizationId)}/vault/bills`,
      z.object({ bill: vendorBillSchema, replayed: z.boolean() }).strict(),
      {
        method: "POST",
        body: JSON.stringify(input),
        headers: { "Idempotency-Key": idempotencyKey },
      },
      true,
    ),
  refreshVendorBill: (organizationId: string, billId: string) =>
    request(
      `/v1/orgs/${encodeURIComponent(organizationId)}/vault/bills/${encodeURIComponent(billId)}/refresh`,
      queuedSchema,
      { method: "POST" },
      true,
    ),
  reconcileVendorBill: (organizationId: string, billId: string) =>
    request(
      `/v1/orgs/${encodeURIComponent(organizationId)}/vault/bills/${encodeURIComponent(billId)}/reconcile`,
      queuedSchema,
      { method: "POST" },
      true,
    ),
  rampOrders: (organizationId: string) =>
    request(
      `/v1/orgs/${encodeURIComponent(organizationId)}/vault/ramp/orders`,
      rampOrdersSchema,
    ),
  rampQuote: (organizationId: string, fiatAmountMinor: string) =>
    request(
      `/v1/orgs/${encodeURIComponent(organizationId)}/vault/ramp/quotes`,
      rampOrderSchema,
      {
        method: "POST",
        body: JSON.stringify({ fiatCurrency: "NGN", fiatAmountMinor }),
      },
      true,
    ),
  rampOrder: (organizationId: string, quoteId: string) =>
    request(
      `/v1/orgs/${encodeURIComponent(organizationId)}/vault/ramp/orders`,
      rampOrderSchema,
      { method: "POST", body: JSON.stringify({ quoteId }) },
      true,
    ),
};
