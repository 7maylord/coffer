import { randomUUID } from 'node:crypto';
import { PrismaClient } from '@prisma/client';
import { parseEnvironment } from '../src/config/env.js';
import { PayrollEnvelopeEncryption } from '../src/payroll/payroll-crypto.js';
import { PayrollService } from '../src/payroll/payroll.service.js';
import { PrismaPayrollStore } from '../src/payroll/prisma-payroll.store.js';
import type {
  PayrollAttestationVerifier,
  PrivatePayrollAnalyzer,
} from '../src/payroll/payroll.types.js';
import { AssetRegistry } from '../src/treasury/asset-registry.js';
import type { TransferReceipt, VaultChain } from '../src/vault/vault-chain.js';
import type { VaultService } from '../src/vault/vault.service.js';

const databaseUrl = process.env.DATABASE_URL;
const describeDatabase = databaseUrl ? describe : describe.skip;

describeDatabase('private payroll persistence invariants', () => {
  const prisma = new PrismaClient({ datasourceUrl: databaseUrl });
  const environment = parseEnvironment({
    DATABASE_URL: databaseUrl,
    ENCRYPTION_KEY_BASE64: Buffer.alloc(32, 11).toString('base64'),
    ENCRYPTION_KEY_VERSION: 'integration-key-v1',
  });
  const store = new PrismaPayrollStore(environment);
  const unavailable: PrivatePayrollAnalyzer = {
    provider: 'fixture',
    model: 'fixture',
    analyze: vi.fn().mockRejectedValue(new Error('unavailable')),
  };
  const verifier: PayrollAttestationVerifier = {
    verify: vi.fn().mockReturnValue(false),
  };
  const service = new PayrollService(
    store,
    unavailable,
    verifier,
    new PayrollEnvelopeEncryption(environment),
    new AssetRegistry(),
    environment,
    {} as VaultService,
    null,
  );
  let organizationId: string;
  let otherOrganizationId: string;
  let financeUserId: string;
  let employeeUserId: string;
  let otherEmployeeUserId: string;
  let batchId: string;
  let lineId: string;

  beforeAll(async () => {
    const suffix = randomUUID();
    const [organization, otherOrganization, finance, employee, otherEmployee] =
      await Promise.all([
        prisma.organization.create({
          data: { slug: `payroll-${suffix}`, name: 'Payroll Fixture' },
        }),
        prisma.organization.create({
          data: { slug: `payroll-other-${suffix}`, name: 'Other Fixture' },
        }),
        prisma.user.create({ data: { displayName: 'Finance Fixture' } }),
        prisma.user.create({ data: { displayName: 'Employee Fixture' } }),
        prisma.user.create({ data: { displayName: 'Other Employee' } }),
      ]);
    organizationId = organization.id;
    otherOrganizationId = otherOrganization.id;
    financeUserId = finance.id;
    employeeUserId = employee.id;
    otherEmployeeUserId = otherEmployee.id;
    await prisma.membership.createMany({
      data: [
        { organizationId, userId: financeUserId, role: 'FINANCE_ADMIN' },
        { organizationId, userId: employeeUserId, role: 'EMPLOYEE' },
        { organizationId, userId: otherEmployeeUserId, role: 'EMPLOYEE' },
      ],
    });
  });

  afterAll(async () => {
    await prisma.payrollAnalysisRun.deleteMany({ where: { organizationId } });
    await prisma.payrollPayoutItem.deleteMany({ where: { organizationId } });
    await prisma.payrollPayoutRun.deleteMany({ where: { organizationId } });
    await prisma.payrollBatch.deleteMany({ where: { organizationId } });
    await prisma.employeeProfile.deleteMany({ where: { organizationId } });
    await prisma.$transaction(async (tx) => {
      await tx.$queryRawUnsafe(
        "SELECT set_config('coffer.audit_reset', 'on', true)",
      );
      await tx.auditEvent.deleteMany({ where: { organizationId } });
    });
    await prisma.membership.deleteMany({ where: { organizationId } });
    await prisma.organization.deleteMany({
      where: { id: { in: [organizationId, otherOrganizationId] } },
    });
    await prisma.user.deleteMany({
      where: {
        id: { in: [financeUserId, employeeUserId, otherEmployeeUserId] },
      },
    });
    await Promise.all([store.onModuleDestroy(), prisma.$disconnect()]);
  });

  it('imports encrypted rows and never stores payroll plaintext', async () => {
    const imported = await service.importSynthetic(
      organizationId,
      financeUserId,
      {
        reference: `SYNTHETIC-${randomUUID()}`,
        assetId: 'mock:base:usdc',
        synthetic: true,
        perEmployeeCapAtomic: '5000000',
        batchCapAtomic: '5000000',
        csv: [
          'employee_code,user_id,legal_name,address,payout_account,gross_amount_atomic',
          `EMP-001,${employeeUserId},Secret Legal Name,Secret Address,0x5ec4e7000000000000000000000000000000beef,1000000`,
        ].join('\n'),
      },
    );
    batchId = imported.id;
    const stored = await prisma.payrollBatch.findUniqueOrThrow({
      where: { id: batchId },
      include: { lines: true },
    });
    lineId = stored.lines[0]!.id;
    expect(stored.wrappedDataKey).toHaveLength(48);
    expect(stored.lines[0]!.profileCiphertext.toString()).not.toContain(
      'Secret Legal Name',
    );
    const profile = await prisma.employeeProfile.findFirstOrThrow({
      where: { organizationId, employeeCode: 'EMP-001' },
    });
    expect(profile.displayName).toBe('EMP-001');
  });

  it('T-ID-05/T-ID-06 enforces tenant and self-only reads and audits denied disclosure', async () => {
    await expect(
      service.batch(otherOrganizationId, batchId, financeUserId),
    ).rejects.toMatchObject({ code: 'PAYROLL_NOT_FOUND' });
    await expect(
      service.payslip(employeeUserId, lineId),
    ).resolves.toMatchObject({
      legalName: 'Secret Legal Name',
      grossAmountAtomic: '1000000',
    });
    await expect(
      service.payslip(otherEmployeeUserId, lineId),
    ).rejects.toMatchObject({ code: 'PAYROLL_NOT_FOUND' });
    await expect(
      prisma.auditEvent.count({
        where: {
          organizationId,
          eventType: { in: ['PAYSLIP_SELF_READ', 'PAYSLIP_ACCESS_DENIED'] },
        },
      }),
    ).resolves.toBe(2);
  });

  it('binds approval to the immutable manifest and rejects row mutation', async () => {
    const batch = await store.batch(organizationId, batchId);
    expect(batch).not.toBeNull();
    await expect(
      service.approve(
        organizationId,
        batchId,
        financeUserId,
        batch!.manifestDigest,
        batch!.version,
      ),
    ).resolves.toMatchObject({ status: 'APPROVED' });
    await expect(
      prisma.payrollLine.update({
        where: { id: lineId },
        data: { amountCommitment: 'f'.repeat(64) },
      }),
    ).rejects.toThrow('append-only');
    await expect(
      prisma.payrollBatch.update({
        where: { id: batchId },
        data: { manifestDigest: 'f'.repeat(64) },
      }),
    ).rejects.toThrow('manifest fields cannot change');
  });

  it('T-PAY-07/T-PAY-10 durably rechecks only the originally submitted payout hash', async () => {
    const chainId = 11142220;
    const token = `0x${'7'.repeat(40)}` as const;
    const signer =
      `0x${randomUUID().replaceAll('-', '').padEnd(40, '0')}` as const;
    const employee = `0x${'e'.repeat(40)}` as const;
    const payoutEnvironment = parseEnvironment({
      DATABASE_URL: databaseUrl,
      ENCRYPTION_KEY_BASE64: Buffer.alloc(32, 11).toString('base64'),
      ENCRYPTION_KEY_VERSION: 'integration-key-v1',
      LIVE_TRANSFERS_ENABLED: 'true',
      CELO_VAULT_ENABLED: 'true',
      CELO_RPC_URL: 'https://forno.celo-sepolia.celo-testnet.org',
      CELO_CHAIN_ID: String(chainId),
      CELO_VAULT_FACTORY: `0x${'f'.repeat(40)}`,
      CELO_USDC_ADDRESS: token,
      VAULT_AGENT_PRIVATE_KEY: `0x${'1'.repeat(64)}`,
      FEATURE_PAYROLL_BATCH_PAYOUT: 'true',
    });
    const transactionHash = `0x${randomUUID().replaceAll('-', '').padEnd(64, '1')}`;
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
    const receipt: TransferReceipt = {
      status: 'success',
      blockNumber: 50n,
      from: signer,
      to: token,
      logs: [{ address: token, from: signer, to: employee, value: 1_000_000n }],
    };
    const chain = {
      transferReceipt: vi
        .fn()
        .mockRejectedValueOnce(new Error('RPC timeout'))
        .mockResolvedValue(receipt),
      finalizedBlock: vi
        .fn()
        .mockResolvedValueOnce(49n)
        .mockResolvedValueOnce(49n)
        .mockResolvedValue(50n),
    };
    const payoutService = new PayrollService(
      store,
      unavailable,
      verifier,
      new PayrollEnvelopeEncryption(payoutEnvironment),
      assets,
      payoutEnvironment,
      vaults as unknown as VaultService,
      chain as unknown as VaultChain,
    );
    const payoutBatch = await payoutService.importSynthetic(
      organizationId,
      financeUserId,
      {
        reference: `SYNTHETIC-PAYOUT-${randomUUID()}`,
        assetId: `eip155:${chainId}:erc20:${token}`,
        synthetic: true,
        perEmployeeCapAtomic: '5000000',
        batchCapAtomic: '5000000',
        csv: [
          'employee_code,user_id,legal_name,address,payout_account,gross_amount_atomic',
          `EMP-001,${employeeUserId},Synthetic Person,Synthetic Address,${employee},1000000`,
        ].join('\n'),
      },
    );
    await payoutService.approve(
      organizationId,
      payoutBatch.id,
      financeUserId,
      payoutBatch.manifestDigest,
      payoutBatch.version,
    );
    const prepared = await payoutService.preparePayout(
      organizationId,
      payoutBatch.id,
      {
        sessionId: 'session-finance',
        userId: financeUserId,
        expiresAt: new Date('2099-01-01T00:00:00.000Z'),
        email: null,
        wallets: [{ network: 'eip155', accountId: signer }],
        memberships: [{ organizationId, role: 'OWNER' }],
      },
      signer,
      `payroll:${payoutBatch.id}:v2`,
    );
    const itemId = prepared.items[0]!.id;
    const reconcile = (hash: string) =>
      payoutService.reconcilePayoutItem(
        organizationId,
        payoutBatch.id,
        itemId,
        financeUserId,
        hash,
      );

    // RPC down: the hash is still bound, so the line is never offered again.
    await expect(reconcile(transactionHash)).rejects.toMatchObject({
      code: 'PROVIDER_UNAVAILABLE',
    });
    await expect(
      prisma.payrollPayoutItem.findUniqueOrThrow({ where: { id: itemId } }),
    ).resolves.toMatchObject({ status: 'RECONCILING', transactionHash });
    await expect(reconcile(`0x${'2'.repeat(64)}`)).rejects.toMatchObject({
      code: 'PAYROLL_PAYOUT_CONFLICT',
    });
    // Mined but not finalized: pending, not settled.
    await expect(reconcile(transactionHash)).resolves.toMatchObject({
      status: 'PROCESSING',
      items: [{ status: 'RECONCILING' }],
    });
    await expect(reconcile(transactionHash)).resolves.toMatchObject({
      status: 'SETTLED',
    });
  });
});
