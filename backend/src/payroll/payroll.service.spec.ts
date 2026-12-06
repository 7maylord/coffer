import { parseEnvironment } from '../config/env.js';
import { AssetRegistry } from '../treasury/asset-registry.js';
import { decodeFunctionData, parseAbi } from 'viem';
import type { SessionPrincipal } from '../auth/auth.types.js';
import type { TransferReceipt, VaultChain } from '../vault/vault-chain.js';
import type { VaultService } from '../vault/vault.service.js';
import { PayrollEnvelopeEncryption } from './payroll-crypto.js';
import { PayrollService } from './payroll.service.js';
import type {
  PayrollAttestationVerifier,
  PayrollStore,
  PrivatePayrollAnalyzer,
  StoredPayrollBatch,
  StoredPayrollPayoutRun,
} from './payroll.types.js';

const organizationId = '11111111-1111-4111-8111-111111111111';
const actorUserId = '22222222-2222-4222-8222-222222222222';
const userOne = '33333333-3333-4333-8333-333333333333';
const userTwo = '44444444-4444-4444-8444-444444444444';
const batchId = '55555555-5555-4555-8555-555555555555';
const lineOne = '66666666-6666-4666-8666-666666666666';
const lineTwo = '77777777-7777-4777-8777-777777777777';
const payoutRunId = '88888888-8888-4888-8888-888888888888';
const payoutItemOne = '99999999-9999-4999-8999-999999999999';
const payoutItemTwo = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const transactionOne = `0x${'1'.repeat(64)}`;
const transactionTwo = `0x${'2'.repeat(64)}`;
const chainId = 11142220;
const token = `0x${'7'.repeat(40)}` as const;
const celoAsset = `eip155:${chainId}:erc20:${token}`;
const signer = `0x${'a'.repeat(40)}` as const;
const ada = '0x00000000000000000000000000000000000000ad';
const lin = '0x0000000000000000000000000000000000000011';
const employer: SessionPrincipal = {
  sessionId: 'session-1',
  userId: actorUserId,
  expiresAt: new Date('2099-01-01T00:00:00.000Z'),
  email: null,
  wallets: [{ network: 'eip155', accountId: signer }],
  memberships: [{ organizationId, role: 'OWNER' }],
};
const transferAbi = parseAbi([
  'function transfer(address to, uint256 amount) returns (bool)',
]);
const encryptionKey = Buffer.alloc(32, 9).toString('base64');
const csv = [
  'employee_code,user_id,legal_name,address,payout_account,gross_amount_atomic',
  `EMP-001,${userOne},Ada Example,Synthetic One,${ada},1000000`,
  `EMP-002,${userTwo},Lin Example,Synthetic Two,${lin},3000000`,
].join('\n');

function createStore() {
  let batch: StoredPayrollBatch | null = null;
  let payoutRun: StoredPayrollPayoutRun | null = null;
  const api: PayrollStore = {
    batches: vi.fn().mockImplementation(async () => (batch ? [batch] : [])),
    createBatch: vi
      .fn()
      .mockImplementation(
        async (input: Parameters<PayrollStore['createBatch']>[0]) => {
          batch = {
            id: batchId,
            organizationId,
            reference: input.reference,
            status: 'DRAFT',
            assetId: input.assetId,
            manifestDigest: input.manifestDigest,
            totalGrossAtomic: input.totalGrossAtomic,
            totalNetAtomic: input.totalNetAtomic,
            lineCount: input.lines.length,
            perEmployeeCapAtomic: input.perEmployeeCapAtomic,
            batchCapAtomic: input.batchCapAtomic,
            wrappedDataKey: input.wrappedDataKey,
            dataKeyNonce: input.dataKeyNonce,
            encryptionKeyVersion: input.encryptionKeyVersion,
            calculationAssumption: 'SYNTHETIC_NO_TAX',
            approvedManifestDigest: null,
            approvedByUserId: null,
            approvedAt: null,
            version: 1,
            createdAt: new Date('2026-10-30T12:00:00.000Z'),
            lines: input.lines.map((line, index) => ({
              id: index === 0 ? lineOne : lineTwo,
              organizationId,
              batchId,
              employeeId: index === 0 ? userOne : userTwo,
              employeeCode: line.employeeCode,
              userId: line.userId,
              salaryCiphertext: line.salaryCiphertext,
              salaryNonce: line.salaryNonce,
              netCiphertext: line.netCiphertext,
              netNonce: line.netNonce,
              profileCiphertext: line.profileCiphertext,
              profileNonce: line.profileNonce,
              amountCommitment: line.amountCommitment,
              lineDigest: line.lineDigest,
              encryptionKeyVersion: line.encryptionKeyVersion,
            })),
          };
          return batch;
        },
      ),
    batch: vi.fn().mockImplementation(async () => batch),
    approveBatch: vi.fn().mockImplementation(async (input) => {
      if (!batch) return null;
      batch = {
        ...batch,
        status: 'APPROVED',
        approvedManifestDigest: input.expectedManifestDigest,
        approvedByUserId: input.actorUserId,
        approvedAt: input.now,
        version: 2,
      };
      return batch;
    }),
    payoutRun: vi.fn().mockImplementation(async () => payoutRun),
    createPayoutRun: vi
      .fn()
      .mockImplementation(
        async (input: Parameters<PayrollStore['createPayoutRun']>[0]) => {
          payoutRun = {
            id: payoutRunId,
            organizationId,
            batchId,
            status: 'PREPARED',
            signerAccountId: input.signerAccountId,
            idempotencyKey: input.idempotencyKey,
            requestDigest: input.requestDigest,
            approvedManifestDigest: input.approvedManifestDigest,
            approvedBatchVersion: input.approvedBatchVersion,
            settledAt: null,
            items: input.items.map((item, index) => ({
              id: index === 0 ? payoutItemOne : payoutItemTwo,
              organizationId,
              payoutRunId,
              payrollLineId: item.payrollLineId,
              status: 'PREPARED',
              instructionDigest: item.instructionDigest,
              transactionHash: null,
              evidenceDigest: null,
              verifiedAt: null,
            })),
          };
          return payoutRun;
        },
      ),
    claimPayoutTransaction: vi.fn().mockImplementation(async (input) => {
      if (!payoutRun || !batch) return null;
      const item = payoutRun.items.find(({ id }) => id === input.payoutItemId);
      if (
        !item ||
        (item.transactionHash &&
          item.transactionHash !== input.transactionHash) ||
        (!item.transactionHash && item.status !== 'PREPARED') ||
        // Mirrors the unique index on PayrollPayoutItem.transactionHash.
        payoutRun.items.some(
          ({ id, transactionHash }) =>
            id !== item.id && transactionHash === input.transactionHash,
        )
      ) {
        return null;
      }
      payoutRun = {
        ...payoutRun,
        status: 'PROCESSING',
        items: payoutRun.items.map((candidate) =>
          candidate.id === input.payoutItemId && !candidate.transactionHash
            ? {
                ...candidate,
                status: 'RECONCILING',
                transactionHash: input.transactionHash,
              }
            : candidate,
        ),
      };
      batch = { ...batch, status: 'PROCESSING' };
      return payoutRun;
    }),
    verifyPayoutItem: vi.fn().mockImplementation(async (input) => {
      if (!payoutRun || !batch) return null;
      payoutRun = {
        ...payoutRun,
        status: 'PROCESSING',
        items: payoutRun.items.map((item) =>
          item.id === input.payoutItemId
            ? {
                ...item,
                status: 'VERIFIED',
                transactionHash: input.transactionHash,
                evidenceDigest: input.evidenceDigest,
                verifiedAt: input.verifiedAt,
              }
            : item,
        ),
      };
      batch = { ...batch, status: 'PROCESSING' };
      if (payoutRun.items.every(({ status }) => status === 'VERIFIED')) {
        payoutRun = {
          ...payoutRun,
          status: 'SETTLED',
          settledAt: input.verifiedAt,
        };
        batch = { ...batch, status: 'SETTLED' };
      }
      return payoutRun;
    }),
    payslipForUser: vi
      .fn()
      .mockImplementation(async (userId, requestedLineId) => {
        if (!batch) return null;
        const lines = batch.lines.filter(
          (line) => line.userId === userId && line.id === requestedLineId,
        );
        return lines.length === 1 ? { ...batch, lines } : null;
      }),
    payslipsForUser: vi
      .fn()
      .mockImplementation(async () =>
        batch ? [{ ...batch, lines: batch.lines.slice(0, 1) }] : [],
      ),
    auditDeniedPayslipAccess: vi.fn().mockResolvedValue(undefined),
    recordSensitiveRead: vi.fn().mockResolvedValue(undefined),
    recordAnalysis: vi.fn().mockResolvedValue({ id: 'analysis-1' }),
  };
  return api;
}

function fixture(
  options: {
    privateEnabled?: boolean;
    analyzer?: PrivatePayrollAnalyzer;
    verifier?: PayrollAttestationVerifier;
    payoutEnabled?: boolean;
    persistentEncryption?: boolean;
  } = {},
) {
  const environment = parseEnvironment({
    ENCRYPTION_KEY_BASE64:
      options.persistentEncryption === false ? undefined : encryptionKey,
    ENCRYPTION_KEY_VERSION: 'test-key-v1',
    ...(options.privateEnabled
      ? {
          FEATURE_PRIVATE_AI: 'true',
          PRIVATE_AI_PROVIDER: 'near-ai',
          NEAR_AI_API_KEY: 'test-api-key',
          NEAR_AI_ALLOWED_DEPLOYMENT_DIGESTS: 'a'.repeat(64),
        }
      : {}),
    ...(options.payoutEnabled
      ? {
          LIVE_TRANSFERS_ENABLED: 'true',
          CELO_VAULT_ENABLED: 'true',
          CELO_RPC_URL: 'https://forno.celo-sepolia.celo-testnet.org',
          CELO_CHAIN_ID: String(chainId),
          CELO_VAULT_FACTORY: `0x${'f'.repeat(40)}`,
          CELO_USDC_ADDRESS: token,
          VAULT_AGENT_PRIVATE_KEY: `0x${'1'.repeat(64)}`,
          FEATURE_PAYROLL_BATCH_PAYOUT: 'true',
        }
      : {}),
  });
  const store = createStore();
  const analyzer =
    options.analyzer ??
    ({
      provider: 'fixture-ai',
      model: 'fixture/model',
      analyze: vi.fn().mockRejectedValue(new Error('unavailable')),
    } satisfies PrivatePayrollAnalyzer);
  const verifier = options.verifier ?? {
    verify: vi.fn().mockReturnValue(false),
  };
  const assets = new AssetRegistry();
  const vaults = {
    ensureAsset: vi.fn(async () =>
      assets.registerCeloToken({
        chainId,
        address: token,
        symbol: 'USDC',
        decimals: 6,
        mainnet: false,
      }),
    ),
  };
  // Each hash maps to the receipt the chain returns for it; finalized up to block 100.
  const receipts = new Map<string, TransferReceipt>();
  const chain = {
    transferReceipt: vi.fn(async (hash: string) => receipts.get(hash) ?? null),
    finalizedBlock: vi.fn(async () => 100n),
  };
  const service = new PayrollService(
    store,
    analyzer,
    verifier,
    new PayrollEnvelopeEncryption(environment),
    assets,
    environment,
    vaults as unknown as VaultService,
    chain as unknown as VaultChain,
  );
  return { service, store, analyzer, verifier, vaults, chain, receipts };
}

async function imported(
  test: ReturnType<typeof fixture>,
  assetId = 'mock:base:usdc',
) {
  return test.service.importSynthetic(organizationId, actorUserId, {
    reference: 'SYNTHETIC-2026-10',
    assetId,
    synthetic: true,
    perEmployeeCapAtomic: '5000000',
    batchCapAtomic: '10000000',
    csv,
  });
}

describe('PayrollService', () => {
  it('fails closed before persisting payroll without a stable encryption key', async () => {
    const test = fixture({ persistentEncryption: false });

    await expect(imported(test)).rejects.toMatchObject({
      code: 'PAYROLL_ENCRYPTION_UNAVAILABLE',
    });
    expect(test.store.createBatch).not.toHaveBeenCalled();
  });

  it('lists only summary batches and self-scoped decrypted payslips', async () => {
    const test = fixture();
    await imported(test);
    await expect(test.service.batches(organizationId)).resolves.toMatchObject([
      { id: batchId, lineCount: 2 },
    ]);
    await expect(test.service.payslips(userOne)).resolves.toMatchObject([
      { id: lineOne, legalName: 'Ada Example', grossAmountAtomic: '1000000' },
    ]);
    expect(test.store.recordSensitiveRead).toHaveBeenCalledWith(
      expect.objectContaining({
        actorUserId: userOne,
        entityId: lineOne,
        eventType: 'PAYSLIP_SELF_READ',
      }),
    );
  });

  it('encrypts every sensitive field and produces an exact no-tax manifest', async () => {
    const test = fixture();
    await expect(imported(test)).resolves.toMatchObject({
      totalGrossAtomic: '4000000',
      totalNetAtomic: '4000000',
      calculationAssumption: 'SYNTHETIC_NO_TAX',
      lineCount: 2,
    });
    const stored = vi.mocked(test.store.createBatch).mock.calls[0]![0];
    const bytes = Buffer.concat([
      stored.wrappedDataKey,
      ...stored.lines.flatMap((line) => [
        line.salaryCiphertext,
        line.netCiphertext,
        line.profileCiphertext,
      ]),
    ]).toString('utf8');
    expect(bytes).not.toContain('Ada Example');
    expect(bytes).not.toContain(ada);
    expect(stored.lines[0]!.lineDigest).toMatch(/^[0-9a-f]{64}$/);
  });

  it('decrypts finance and self-only views and audits both reads', async () => {
    const test = fixture();
    await imported(test);
    await expect(
      test.service.batch(organizationId, batchId, actorUserId),
    ).resolves.toMatchObject({
      lines: [
        expect.objectContaining({
          grossAmountAtomic: '1000000',
          profile: expect.objectContaining({ legalName: 'Ada Example' }),
        }),
        expect.anything(),
      ],
    });
    await expect(test.service.payslip(userOne, lineOne)).resolves.toMatchObject(
      {
        legalName: 'Ada Example',
        grossAmountAtomic: '1000000',
        netAmountAtomic: '1000000',
      },
    );
    expect(test.store.recordSensitiveRead).toHaveBeenCalledTimes(2);
  });

  it('T-PRV-04/T-PRV-06 hides another employee payslip and audits the denial', async () => {
    const test = fixture();
    await imported(test);
    await expect(test.service.payslip(userTwo, lineOne)).rejects.toMatchObject({
      code: 'PAYROLL_NOT_FOUND',
    });
    expect(test.store.auditDeniedPayslipAccess).toHaveBeenCalledWith(
      userTwo,
      lineOne,
    );
  });

  it('T-PRV-09 binds approval to the exact manifest and version', async () => {
    const test = fixture();
    const batch = await imported(test);
    await expect(
      test.service.approve(
        organizationId,
        batchId,
        actorUserId,
        'f'.repeat(64),
        1,
      ),
    ).rejects.toMatchObject({ code: 'PAYROLL_MANIFEST_MISMATCH' });
    await expect(
      test.service.approve(
        organizationId,
        batchId,
        actorUserId,
        batch.manifestDigest,
        1,
      ),
    ).resolves.toMatchObject({
      status: 'APPROVED',
      approvedManifestDigest: batch.manifestDigest,
    });
  });

  it('runs deterministic fallback without making a TEE claim', async () => {
    const test = fixture();
    await imported(test);
    await expect(
      test.service.analyze(
        organizationId,
        batchId,
        actorUserId,
        'deterministic',
      ),
    ).resolves.toMatchObject({
      attestationStatus: 'NOT_REQUESTED',
      findings: [expect.objectContaining({ lineId: lineTwo })],
    });
  });

  it('T-PRV-08 blocks strict private analysis when disabled or unverified', async () => {
    const disabled = fixture();
    await imported(disabled);
    await expect(
      disabled.service.analyze(
        organizationId,
        batchId,
        actorUserId,
        'private-ai',
      ),
    ).rejects.toMatchObject({ code: 'PRIVATE_AI_DISABLED' });

    const analyzer: PrivatePayrollAnalyzer = {
      provider: 'near-ai-cloud',
      model: 'fixture/model',
      analyze: vi.fn().mockResolvedValue({
        provider: 'near-ai-cloud',
        model: 'fixture/model',
        requestStartedAt: new Date(),
        requestBody: Buffer.from('{}'),
        responseBody: Buffer.from('{}'),
        output: { findings: [], summary: 'fixture' },
      }),
    };
    const unverified = fixture({ privateEnabled: true, analyzer });
    await imported(unverified);
    await expect(
      unverified.service.analyze(
        organizationId,
        batchId,
        actorUserId,
        'private-ai',
      ),
    ).rejects.toMatchObject({ code: 'PRIVATE_AI_UNVERIFIED' });
    expect(unverified.store.recordAnalysis).toHaveBeenCalledWith(
      expect.objectContaining({
        attestationStatus: 'UNVERIFIED',
        errorCode: 'ATTESTATION_INVALID',
      }),
    );
  });

  it('accepts only schema-bounded findings after strict verification', async () => {
    const analyzer: PrivatePayrollAnalyzer = {
      provider: 'near-ai-cloud',
      model: 'fixture/model',
      analyze: vi.fn().mockResolvedValue({
        provider: 'near-ai-cloud',
        model: 'fixture/model',
        providerRequestId: 'request-1',
        requestStartedAt: new Date(),
        requestBody: Buffer.from('{}'),
        responseBody: Buffer.from('{}'),
        output: {
          findings: [
            {
              lineId: lineOne,
              code: 'REVIEW_RECOMMENDED',
              severity: 'MEDIUM',
              explanation: 'Review synthetic fixture',
            },
          ],
          summary: 'fixture',
        },
      }),
    };
    const test = fixture({
      privateEnabled: true,
      analyzer,
      verifier: { verify: vi.fn().mockReturnValue(true) },
    });
    await imported(test);
    await expect(
      test.service.analyze(organizationId, batchId, actorUserId, 'private-ai'),
    ).resolves.toMatchObject({
      attestationStatus: 'VERIFIED_PROVIDER_TEE',
      findings: [expect.objectContaining({ lineId: lineOne })],
    });
  });

  it('T-PRV-10 keeps sensitive values out of manifest and analysis records', async () => {
    const test = fixture();
    const batch = await imported(test);
    expect(JSON.stringify(batch)).not.toContain('Ada Example');
    expect(JSON.stringify(batch)).not.toContain(ada);
    await test.service.analyze(
      organizationId,
      batchId,
      actorUserId,
      'deterministic',
    );
    expect(
      JSON.stringify(vi.mocked(test.store.recordAnalysis).mock.calls),
    ).not.toContain('Ada Example');
  });

  it('T-PAY-04/T-PRV-09 prepares one unsigned token transfer per approved line', async () => {
    const test = fixture({ payoutEnabled: true });
    const batch = await approvedCeloBatch(test);
    const result = await prepare(test);
    expect(result).toMatchObject({
      status: 'PREPARED',
      approvedManifestDigest: batch.manifestDigest,
      items: [
        { payrollLineId: lineOne, transaction: { chainId, to: token } },
        { payrollLineId: lineTwo, transaction: { chainId, to: token } },
      ],
    });
    // The wallet signs exactly transfer(employee, net amount) on the payroll token.
    expect(
      result.items.map(
        ({ transaction }) =>
          decodeFunctionData({ abi: transferAbi, data: transaction!.data })
            .args,
      ),
    ).toEqual([
      [expect.stringMatching(new RegExp(ada, 'i')), 1_000_000n],
      [expect.stringMatching(new RegExp(lin, 'i')), 3_000_000n],
    ]);
    expect(test.store.createPayoutRun).toHaveBeenCalledTimes(1);
    // The same key with another signer is a different spend, not a retry.
    await expect(
      test.service.preparePayout(
        organizationId,
        batchId,
        {
          ...employer,
          wallets: [{ network: 'eip155', accountId: `0x${'b'.repeat(40)}` }],
        },
        `0x${'b'.repeat(40)}`,
        'payroll-2026-10-v1',
      ),
    ).rejects.toMatchObject({ code: 'PAYROLL_PAYOUT_CONFLICT' });
  });

  it('prepares only for a signer wallet held by the session', async () => {
    const test = fixture({ payoutEnabled: true });
    await approvedCeloBatch(test);
    // Naming someone else's wallet would make the browser ask a wallet it cannot use.
    await expect(
      test.service.preparePayout(
        organizationId,
        batchId,
        employer,
        `0x${'b'.repeat(40)}`,
        'payroll-2026-10-v1',
      ),
    ).rejects.toMatchObject({ code: 'PAYROLL_ACCESS_DENIED' });
    expect(test.store.createPayoutRun).not.toHaveBeenCalled();
  });

  it('refuses payout for a non-Celo payroll asset', async () => {
    const test = fixture({ payoutEnabled: true });
    const batch = await imported(test, 'mock:base:usdc');
    await test.service.approve(
      organizationId,
      batchId,
      actorUserId,
      batch.manifestDigest,
      1,
    );
    await expect(prepare(test)).rejects.toMatchObject({
      code: 'PAYROLL_PAYOUT_NOT_READY',
    });
  });

  it('T-PAY-10/T-PAY-11 settles only after every exact transfer is finalized', async () => {
    const test = fixture({ payoutEnabled: true });
    await approvedCeloBatch(test);
    await prepare(test);
    test.receipts.set(transactionOne, paid(ada, 1_000_000n));
    test.receipts.set(transactionTwo, paid(lin, 3_000_000n, 101n));
    await expect(
      reconcile(test, payoutItemOne, transactionOne),
    ).resolves.toMatchObject({
      status: 'PROCESSING',
      items: [{ status: 'VERIFIED' }, { status: 'PREPARED' }],
    });
    // Block 101 is not finalized yet: recorded, not settled.
    await expect(
      reconcile(test, payoutItemTwo, transactionTwo),
    ).resolves.toMatchObject({
      status: 'PROCESSING',
      items: [
        { status: 'VERIFIED' },
        { status: 'RECONCILING', transaction: null },
      ],
    });
    test.chain.finalizedBlock.mockResolvedValue(101n);
    await expect(
      reconcile(test, payoutItemTwo, transactionTwo),
    ).resolves.toMatchObject({
      status: 'SETTLED',
    });
  });

  it('rejects a transfer to the wrong employee and keeps the hash bound', async () => {
    const test = fixture({ payoutEnabled: true });
    await approvedCeloBatch(test);
    await prepare(test);
    test.receipts.set(transactionOne, paid(lin, 1_000_000n));
    await expect(
      reconcile(test, payoutItemOne, transactionOne),
    ).rejects.toMatchObject({ code: 'PAYROLL_PAYOUT_CONFLICT' });
    // The line is never offered for signing again, so it cannot be paid twice.
    const retained = await prepare(test);
    expect(retained.items[0]).toMatchObject({
      status: 'RECONCILING',
      transactionHash: transactionOne,
      transaction: null,
    });
  });

  it('T-PAY-07/T-PAY-10 rejects malformed and reused hashes', async () => {
    const test = fixture({ payoutEnabled: true });
    await approvedCeloBatch(test);
    await prepare(test);
    await expect(
      reconcile(test, payoutItemOne, 'not-a-transaction-hash'),
    ).rejects.toBeInstanceOf(Error);
    expect(test.store.claimPayoutTransaction).not.toHaveBeenCalled();
    test.receipts.set(transactionOne, paid(ada, 1_000_000n));
    await reconcile(test, payoutItemOne, transactionOne);
    // One transaction cannot pay two lines.
    await expect(
      reconcile(test, payoutItemTwo, transactionOne),
    ).rejects.toMatchObject({ code: 'PAYROLL_PAYOUT_CONFLICT' });
    // A verified line keeps its original evidence.
    await expect(
      reconcile(test, payoutItemOne, transactionTwo),
    ).rejects.toMatchObject({ code: 'PAYROLL_PAYOUT_CONFLICT' });
  });
});

async function approvedCeloBatch(test: ReturnType<typeof fixture>) {
  const batch = await imported(test, celoAsset);
  await test.service.approve(
    organizationId,
    batchId,
    actorUserId,
    batch.manifestDigest,
    1,
  );
  return batch;
}

function prepare(test: ReturnType<typeof fixture>) {
  return test.service.preparePayout(
    organizationId,
    batchId,
    employer,
    signer,
    'payroll-2026-10-v1',
  );
}

function reconcile(
  test: ReturnType<typeof fixture>,
  itemId: string,
  hash: string,
) {
  return test.service.reconcilePayoutItem(
    organizationId,
    batchId,
    itemId,
    actorUserId,
    hash,
  );
}

function paid(to: string, value: bigint, blockNumber = 100n): TransferReceipt {
  return {
    status: 'success',
    blockNumber,
    from: signer,
    to: token,
    logs: [{ address: token, from: signer, to: to as `0x${string}`, value }],
  };
}
