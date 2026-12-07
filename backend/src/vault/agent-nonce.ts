import { Inject, Injectable, type OnModuleDestroy } from '@nestjs/common';
import { PrismaClient } from '@prisma/client';
import { APP_ENVIRONMENT, type AppEnvironment } from '../config/env.js';

/**
 * Serializes signing per address with a Postgres advisory lock held through broadcast, so the next
 * signer's pending-count read already includes the previous transaction (ADR-0024). Several
 * processors may run. A swallowed broadcast leaves no gap: the next signer reuses its nonce.
 */
@Injectable()
export class AgentNonces implements OnModuleDestroy {
  private readonly prisma: PrismaClient;

  constructor(@Inject(APP_ENVIRONMENT) environment: AppEnvironment) {
    this.prisma = new PrismaClient({
      datasourceUrl: environment.DATABASE_URL,
      log: [],
      errorFormat: 'minimal',
    });
  }

  /** `send` should sign with the nonce, record the hash, then broadcast. */
  withNonce<T>(
    chainId: number,
    address: string,
    chainPending: () => Promise<number>,
    send: (nonce: number) => Promise<T>,
  ): Promise<T> {
    const key = `coffer:agent-nonce:${chainId}:${address.toLowerCase()}`;
    return this.prisma.$transaction(
      async (tx) => {
        await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${key}))`;
        // ponytail: trusts the node's pending count; a load-balanced RPC that lags can hand out a
        // nonce twice. Only one of the two can mine; the other ends UNKNOWN for an operator.
        return send(await chainPending());
      },
      { maxWait: 60_000, timeout: 60_000 },
    );
  }

  async onModuleDestroy() {
    await this.prisma.$disconnect();
  }
}
