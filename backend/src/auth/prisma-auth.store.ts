import { Inject, Injectable, type OnModuleDestroy } from '@nestjs/common';
import { PrismaClient } from '@prisma/client';
import { APP_ENVIRONMENT, type AppEnvironment } from '../config/env.js';
import {
  EVM_NETWORK,
  type AuthStore,
  type CreatePrivySessionInput,
  type SessionPrincipal,
} from './auth.types.js';

export class EmailInUse extends Error {}
export class WalletInUse extends Error {}

@Injectable()
export class PrismaAuthStore implements AuthStore, OnModuleDestroy {
  private readonly prisma: PrismaClient;

  constructor(@Inject(APP_ENVIRONMENT) environment: AppEnvironment) {
    this.prisma = new PrismaClient({
      datasourceUrl: environment.DATABASE_URL,
      log: [],
      errorFormat: 'minimal',
    });
  }

  createPrivySession(
    input: CreatePrivySessionInput,
  ): Promise<{ sessionId: string; userId: string }> {
    return this.prisma.$transaction(
      async (transaction) => {
        if (input.email) {
          const holder = await transaction.user.findUnique({
            where: { email: input.email },
            select: { privyDid: true },
          });
          if (holder && holder.privyDid !== input.privyDid) {
            throw new EmailInUse();
          }
        }
        const displayName = input.email ?? input.wallets[0] ?? 'Coffer user';
        const user = await transaction.user.upsert({
          where: { privyDid: input.privyDid },
          update: { email: input.email },
          create: { privyDid: input.privyDid, email: input.email, displayName },
          select: { id: true },
        });
        // The session lists exactly the wallets Privy says are linked now.
        await transaction.walletAccount.deleteMany({
          where: {
            userId: user.id,
            network: EVM_NETWORK,
            accountId: { notIn: input.wallets },
          },
        });
        for (const accountId of input.wallets) {
          const owned = await transaction.walletAccount.upsert({
            where: {
              network_accountId: { network: EVM_NETWORK, accountId },
            },
            update: { verifiedAt: input.now },
            create: {
              network: EVM_NETWORK,
              accountId,
              verifiedAt: input.now,
              userId: user.id,
            },
            select: { userId: true },
          });
          // A wallet still recorded for another user stays theirs until they
          // sign in again without it; this user just doesn't get it.
          if (owned.userId !== user.id) throw new WalletInUse();
        }
        const session = await transaction.authSession.create({
          data: {
            userId: user.id,
            tokenHash: input.sessionTokenHash,
            csrfTokenHash: input.csrfTokenHash,
            expiresAt: input.sessionExpiresAt,
          },
          select: { id: true },
        });
        return { sessionId: session.id, userId: user.id };
      },
      { isolationLevel: 'Serializable' },
    );
  }

  async findActiveSession(
    tokenHash: string,
    now: Date,
  ): Promise<SessionPrincipal | null> {
    const session = await this.prisma.authSession.findFirst({
      where: {
        tokenHash,
        revokedAt: null,
        expiresAt: { gt: now },
      },
      include: {
        user: {
          include: {
            walletAccounts: true,
            memberships: { where: { revokedAt: null } },
          },
        },
      },
    });
    if (!session) return null;
    return {
      sessionId: session.id,
      userId: session.userId,
      expiresAt: session.expiresAt,
      email: session.user.email,
      wallets: session.user.walletAccounts.map(({ network, accountId }) => ({
        network,
        accountId,
      })),
      memberships: session.user.memberships.map(({ organizationId, role }) => ({
        organizationId,
        role,
      })),
    };
  }

  async revokeSession(
    tokenHash: string,
    csrfTokenHash: string,
    now: Date,
  ): Promise<boolean> {
    const result = await this.prisma.authSession.updateMany({
      where: {
        tokenHash,
        csrfTokenHash,
        revokedAt: null,
        expiresAt: { gt: now },
      },
      data: { revokedAt: now },
    });
    return result.count === 1;
  }

  async hasActiveSessionWithCsrf(
    tokenHash: string,
    csrfTokenHash: string,
    now: Date,
  ): Promise<boolean> {
    return (
      (await this.prisma.authSession.count({
        where: {
          tokenHash,
          csrfTokenHash,
          revokedAt: null,
          expiresAt: { gt: now },
        },
      })) === 1
    );
  }

  async onModuleDestroy(): Promise<void> {
    await this.prisma.$disconnect();
  }
}
