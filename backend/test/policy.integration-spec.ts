import { randomUUID } from 'node:crypto';
import { MembershipRole, PrismaClient } from '@prisma/client';
import { parseEnvironment } from '../src/config/env.js';
import { DeterministicPolicyEngine } from '../src/policy/policy-engine.js';
import { PolicyService } from '../src/policy/policy.service.js';
import { PrismaPolicyStore } from '../src/policy/prisma-policy.store.js';
import type { PolicyRules } from '../src/policy/policy.types.js';

describe('policy and proposal transaction invariants', () => {
  const environment = parseEnvironment();
  const prisma = new PrismaClient({ datasourceUrl: environment.DATABASE_URL });
  const store = new PrismaPolicyStore(environment);
  const service = new PolicyService(store, new DeterministicPolicyEngine());
  const suffix = randomUUID().slice(0, 8);
  const wallets: Record<string, string> = {
    owner: `0x01${suffix}`.padEnd(42, '0'),
    'approver-a': `0x0a${suffix}`.padEnd(42, '0'),
    'approver-b': `0x0b${suffix}`.padEnd(42, '0'),
    'approver-a-alt': `0x0c${suffix}`.padEnd(42, '0'),
  };
  const recipient = 'a'.repeat(64);
  const rules: PolicyRules = {
    assetLimits: {
      'mock:celo:usdc': {
        perTransactionCapAtomic: '1000',
        rollingWindowCapAtomic: '2500',
        approvalRequiredAboveAtomic: '100',
      },
    },
    allowedChainIds: ['eip155:11142220'],
    allowedRecipientCommitments: [recipient],
    rollingWindowSeconds: 86_400,
    approvalThreshold: 2,
    agentCapsAtomic: {},
    vendorCapsAtomic: {},
    expiresAt: '2099-01-01T00:00:00.000Z',
    frozen: false,
  };
  let organizationId: string;
  let otherOrganizationId: string;
  let ownerId: string;
  let approverAId: string;
  let approverBId: string;

  beforeAll(async () => {
    const [owner, approverA, approverB] = await Promise.all(
      ['owner', 'approver-a', 'approver-b'].map((name) =>
        prisma.user.create({
          data: {
            displayName: name,
            walletAccounts: {
              create: {
                network: 'eip155',
                accountId: wallets[name],
                verifiedAt: new Date(),
              },
            },
          },
        }),
      ),
    );
    ownerId = owner.id;
    approverAId = approverA.id;
    approverBId = approverB.id;
    await prisma.walletAccount.create({
      data: {
        userId: approverAId,
        network: 'eip155',
        accountId: wallets['approver-a-alt'],
        verifiedAt: new Date(),
      },
    });
    const organization = await prisma.organization.create({
      data: {
        slug: `policy-${suffix}`,
        name: 'Policy Integration Fixture',
        memberships: {
          create: [
            { userId: ownerId, role: MembershipRole.OWNER },
            { userId: approverAId, role: MembershipRole.APPROVER },
            { userId: approverBId, role: MembershipRole.APPROVER },
          ],
        },
      },
    });
    organizationId = organization.id;
    otherOrganizationId = (
      await prisma.organization.create({
        data: { slug: `other-policy-${suffix}`, name: 'Other Tenant' },
      })
    ).id;
  });

  afterAll(async () => {
    await store.onModuleDestroy();
    await prisma.$disconnect();
  });

  it('activates a policy and creates a deterministic immutable proposal', async () => {
    const policy = await service.activate(ownerId, organizationId, rules);
    expect(policy).toMatchObject({ organizationId, version: 1 });
    expect(policy.digest).toMatch(/^[0-9a-f]{64}$/);
    const proposal = await service.create(
      ownerId,
      organizationId,
      material('101', new Date('2026-11-01T00:00:00.000Z')),
      new Date('2026-10-30T00:00:00.000Z'),
    );
    expect(proposal).toMatchObject({
      organizationId,
      revision: 1,
      status: 'PENDING',
      approvalThreshold: 2,
      approvals: [],
    });
    expect(proposal.instructionDigest).toMatch(/^[0-9a-f]{64}$/);
    await expect(
      service.get(otherOrganizationId, proposal.id),
    ).rejects.toThrow();
  });

  it('recovers one purchase-keyed proposal after the linkage crash window', async () => {
    const proposalKey = randomUUID();
    const proposalMaterial = material(
      '103',
      new Date('2026-11-01T12:00:00.000Z'),
    );
    const created = await service.createIdempotent(
      ownerId,
      organizationId,
      proposalKey,
      proposalMaterial,
      new Date('2026-10-30T00:00:30.000Z'),
    );
    await expect(
      service.createIdempotent(
        ownerId,
        organizationId,
        proposalKey,
        proposalMaterial,
        new Date('2026-10-30T00:00:31.000Z'),
      ),
    ).resolves.toEqual(created);
    expect(
      await prisma.financialProposal.count({
        where: { organizationId, proposalKey, revision: 1 },
      }),
    ).toBe(1);
  });

  it('T-POL-06 counts one human once even when that user has two verified wallets', async () => {
    const proposal = await latest();
    const principalA = {
      sessionId: 'session-a',
      userId: approverAId,
      expiresAt: new Date('2099-01-01T00:00:00.000Z'),
      email: null,
      wallets: [
        { network: 'eip155', accountId: wallets['approver-a'] },
        { network: 'eip155', accountId: wallets['approver-a-alt'] },
      ],
      memberships: [{ organizationId, role: 'APPROVER' }],
    };
    await expect(
      service.approve(
        principalA,
        organizationId,
        proposal.id,
        wallets['approver-a'],
        new Date('2026-10-30T00:01:00.000Z'),
      ),
    ).resolves.toMatchObject({
      status: 'PENDING',
      approvals: [expect.anything()],
    });
    await expect(
      service.approve(
        principalA,
        organizationId,
        proposal.id,
        wallets['approver-a-alt'],
        new Date('2026-10-30T00:02:00.000Z'),
      ),
    ).rejects.toThrow('Approver already approved');
    await expect(
      service.approve(
        {
          sessionId: 'session-b',
          userId: approverBId,
          expiresAt: new Date('2099-01-01T00:00:00.000Z'),
          email: null,
          wallets: [{ network: 'eip155', accountId: wallets['approver-b'] }],
          memberships: [{ organizationId, role: 'APPROVER' }],
        },
        organizationId,
        proposal.id,
        wallets['approver-b'],
        new Date('2026-10-30T00:03:00.000Z'),
      ),
    ).resolves.toMatchObject({ status: 'APPROVED', approvals: [{}, {}] });
  });

  it('T-POL-05 material revision changes the digest and does not inherit approvals', async () => {
    const previous = await latest();
    const revised = await service.revise(
      ownerId,
      organizationId,
      previous.id,
      material('102', new Date('2026-11-02T00:00:00.000Z')),
      new Date('2026-10-30T00:04:00.000Z'),
    );
    expect(revised).toMatchObject({
      proposalKey: previous.proposalKey,
      revision: 2,
      status: 'PENDING',
      approvals: [],
    });
    expect(revised.instructionDigest).not.toBe(previous.instructionDigest);
    await expect(
      service.get(organizationId, previous.id),
    ).resolves.toMatchObject({
      status: 'SUPERSEDED',
      approvals: [{}, {}],
    });
  });

  it('marks open revisions stale when the owner activates a new policy', async () => {
    const current = await latest();
    const next = await service.activate(ownerId, organizationId, {
      ...rules,
      assetLimits: {
        'mock:celo:usdc': {
          ...rules.assetLimits['mock:celo:usdc'],
          rollingWindowCapAtomic: '2600',
        },
      },
    });
    expect(next.version).toBe(2);
    await expect(
      service.get(organizationId, current.id),
    ).resolves.toMatchObject({
      status: 'STALE_POLICY',
    });
  });

  it('serializes concurrent proposals so the rolling cap cannot be overspent', async () => {
    await service.activate(ownerId, organizationId, {
      ...rules,
      assetLimits: {
        'mock:celo:usdc': {
          perTransactionCapAtomic: '2000',
          rollingWindowCapAtomic: '2500',
          approvalRequiredAboveAtomic: '100',
        },
      },
    });
    const now = new Date('2026-10-30T00:10:00.000Z');
    const originalRollingCommitted = store.rollingCommitted.bind(store);
    let waiting = 0;
    let release!: () => void;
    const bothEvaluated = new Promise<void>((resolve) => {
      release = resolve;
    });
    store.rollingCommitted = async (input) => {
      const committed = await originalRollingCommitted(input);
      waiting += 1;
      if (waiting === 2) release();
      await bothEvaluated;
      return committed;
    };
    const results = await Promise.allSettled([
      service.create(
        ownerId,
        organizationId,
        material('1400', new Date('2026-11-03T00:00:00.000Z')),
        now,
      ),
      service.create(
        ownerId,
        organizationId,
        material('1400', new Date('2026-11-03T00:00:00.000Z')),
        now,
      ),
    ]).finally(() => {
      store.rollingCommitted = originalRollingCommitted;
    });
    expect(results.filter(({ status }) => status === 'fulfilled')).toHaveLength(
      1,
    );
    expect(results.filter(({ status }) => status === 'rejected')).toHaveLength(
      1,
    );
    expect(results.find(({ status }) => status === 'rejected')).toMatchObject({
      reason: expect.objectContaining({
        message: expect.stringContaining('Rolling window cap'),
      }),
    });
  });

  it('rechecks approver membership revocation immediately before execution', async () => {
    await service.activate(ownerId, organizationId, rules);
    const proposal = await service.create(
      ownerId,
      organizationId,
      material('101', new Date('2026-11-04T00:00:00.000Z')),
      new Date('2026-10-30T00:20:00.000Z'),
    );
    await service.approve(
      principal(approverAId, wallets['approver-a']),
      organizationId,
      proposal.id,
      wallets['approver-a'],
      new Date('2026-10-30T00:21:00.000Z'),
    );
    await service.approve(
      principal(approverBId, wallets['approver-b']),
      organizationId,
      proposal.id,
      wallets['approver-b'],
      new Date('2026-10-30T00:22:00.000Z'),
    );
    await expect(
      service.verifyForExecution(
        organizationId,
        proposal.id,
        new Date('2026-10-30T00:23:00.000Z'),
      ),
    ).resolves.toEqual({ executable: true, verification: 'offchain' });
    await prisma.membership.update({
      where: { organizationId_userId: { organizationId, userId: approverBId } },
      data: { revokedAt: new Date('2026-10-30T00:23:30.000Z') },
    });
    await expect(
      service.verifyForExecution(
        organizationId,
        proposal.id,
        new Date('2026-10-30T00:24:00.000Z'),
      ),
    ).rejects.toThrow('Approval quorum is no longer authorized');
  });

  async function latest() {
    const proposal = await prisma.financialProposal.findFirstOrThrow({
      where: { organizationId },
      orderBy: [{ revision: 'desc' }, { createdAt: 'desc' }],
    });
    return service.get(organizationId, proposal.id);
  }

  function material(amountAtomic: string, expiresAt: Date) {
    return {
      proposalType: 'invoice_payment',
      chainId: 'eip155:11142220',
      assetId: 'mock:celo:usdc',
      amountAtomic,
      authorizedMaxAtomic: amountAtomic,
      recipientCommitment: recipient,
      expiresAt,
      nonceCommitment: 'b'.repeat(64),
      idempotencyKeyCommitment: randomUUID()
        .replaceAll('-', '')
        .padEnd(64, '0'),
      operation: 'transfer',
      environment: 'testnet',
    };
  }

  function principal(userId: string, accountId: string) {
    return {
      sessionId: `session-${userId}`,
      userId,
      expiresAt: new Date('2099-01-01T00:00:00.000Z'),
      email: null,
      wallets: [{ network: 'eip155', accountId }],
      memberships: [{ organizationId, role: 'APPROVER' as const }],
    };
  }
});
