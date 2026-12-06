import { createHash, randomUUID } from 'node:crypto';
import { MembershipRole, PrismaClient } from '@prisma/client';
import { parseEnvironment } from '../src/config/env.js';
import { PrismaAuthStore } from '../src/auth/prisma-auth.store.js';

const hash = (value: string) =>
  createHash('sha256').update(value).digest('hex');

describe('durable authentication invariants', () => {
  const environment = parseEnvironment();
  const prisma = new PrismaClient({ datasourceUrl: environment.DATABASE_URL });
  const store = new PrismaAuthStore(environment);
  const suffix = randomUUID().slice(0, 8);
  const privyDid = `did:privy:auth-${suffix}`;
  const email = `auth-${suffix}@example.com`;
  const walletA = `0x${suffix.padEnd(40, 'a')}`;
  const walletB = `0x${suffix.padEnd(40, 'b')}`;
  const organizationSlug = `auth-${suffix}`;
  let userId: string | undefined;
  let organizationId: string | undefined;

  afterAll(async () => {
    if (organizationId) {
      await prisma.$transaction(async (tx) => {
        await tx.$queryRawUnsafe(
          "SELECT set_config('coffer.audit_reset', 'on', true)",
        );
        await tx.auditEvent.deleteMany({ where: { organizationId } });
      });
      await prisma.organization.deleteMany({ where: { id: organizationId } });
    }
    await prisma.user.deleteMany({ where: { privyDid: `${privyDid}-other` } });
    if (userId) await prisma.user.deleteMany({ where: { id: userId } });
    await store.onModuleDestroy();
    await prisma.$disconnect();
  });

  it('T-ID-04 atomically filters revoked membership from an active session', async () => {
    const now = new Date('2026-10-29T13:00:00.000Z');
    const consumeInput = {
      privyDid,
      email,
      wallets: [walletA, walletB],
      sessionTokenHash: hash(`session-${suffix}`),
      csrfTokenHash: hash(`csrf-${suffix}`),
      now,
      sessionExpiresAt: new Date('2026-10-29T21:00:00.000Z'),
    };
    const created = await store.createPrivySession(consumeInput);
    userId = created.userId;

    const organization = await prisma.organization.create({
      data: { slug: organizationSlug, name: 'Auth Integration' },
    });
    organizationId = organization.id;
    await prisma.membership.create({
      data: {
        organizationId,
        userId: userId!,
        role: MembershipRole.OWNER,
      },
    });
    await expect(
      store.findActiveSession(
        consumeInput.sessionTokenHash,
        new Date('2026-10-29T13:01:00.000Z'),
      ),
    ).resolves.toMatchObject({
      userId,
      email,
      memberships: [{ organizationId, role: 'OWNER' }],
    });

    await prisma.membership.update({
      where: {
        organizationId_userId: { organizationId, userId: userId! },
      },
      data: { revokedAt: new Date('2026-10-29T13:02:00.000Z') },
    });
    const afterRevocation = await store.findActiveSession(
      consumeInput.sessionTokenHash,
      new Date('2026-10-29T13:03:00.000Z'),
    );
    expect(afterRevocation?.memberships).toEqual([]);

    await expect(
      store.revokeSession(
        consumeInput.sessionTokenHash,
        hash('wrong-csrf'),
        new Date('2026-10-29T13:03:00.000Z'),
      ),
    ).resolves.toBe(false);
    await expect(
      store.revokeSession(
        consumeInput.sessionTokenHash,
        consumeInput.csrfTokenHash,
        new Date('2026-10-29T13:03:00.000Z'),
      ),
    ).resolves.toBe(true);
    await expect(
      store.findActiveSession(
        consumeInput.sessionTokenHash,
        new Date('2026-10-29T13:04:00.000Z'),
      ),
    ).resolves.toBeNull();
  });

  it('T-ID-01 reuses the user per Privy id and lists only currently linked wallets', async () => {
    const now = new Date('2026-10-29T14:00:00.000Z');
    const second = await store.createPrivySession({
      privyDid,
      email,
      wallets: [walletB],
      sessionTokenHash: hash(`session2-${suffix}`),
      csrfTokenHash: hash(`csrf2-${suffix}`),
      now,
      sessionExpiresAt: new Date('2026-10-29T22:00:00.000Z'),
    });
    expect(second.userId).toBe(userId);
    // walletA was unlinked in Privy, so it must stop counting for this user.
    const principal = await store.findActiveSession(
      hash(`session2-${suffix}`),
      now,
    );
    expect(principal?.wallets).toEqual([
      { network: 'eip155', accountId: walletB },
    ]);
  });

  it('refuses a different Privy user claiming an email or wallet this user holds', async () => {
    const now = new Date('2026-10-29T15:00:00.000Z');
    const attempt = (claims: { email: string | null; wallets: string[] }) =>
      store.createPrivySession({
        privyDid: `${privyDid}-other`,
        ...claims,
        sessionTokenHash: hash(`other-${randomUUID()}`),
        csrfTokenHash: hash(`other-${randomUUID()}`),
        now,
        sessionExpiresAt: new Date('2026-10-29T23:00:00.000Z'),
      });
    await expect(attempt({ email, wallets: [] })).rejects.toThrow();
    await expect(
      attempt({ email: null, wallets: [walletB] }),
    ).rejects.toThrow();
    // Rolled back: no session or user was left behind for the intruder.
    await expect(
      prisma.user.count({ where: { privyDid: `${privyDid}-other` } }),
    ).resolves.toBe(0);
  });
});
