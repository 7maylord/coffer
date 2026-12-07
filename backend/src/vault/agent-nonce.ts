import { Inject, Injectable, type OnModuleDestroy } from '@nestjs/common';
import { PrismaClient } from '@prisma/client';
import { APP_ENVIRONMENT, type AppEnvironment } from '../config/env.js';

/**
 * Serializes signing per address with a Postgres advisory lock held through broadcast, so the next
 * signer's pending-count read already includes the previous transaction (ADR-0024). Several
 * processors may run. A swallowed broadcast leaves no gap: the next signer reuses its nonce.
 */
/** How long a signer may take to sign and record before it must not broadcast. */
export const SEND_DEADLINE_MS = 40_000;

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

  /**
   * `send` should sign with the nonce, record the hash, then broadcast only while `stillLocked()`:
   * past the deadline the lock may be gone and another signer may hold this nonce. A skipped
   * broadcast is safe; its recorded hash ends UNKNOWN for an operator.
   */
  withNonce<T>(
    chainId: number,
    address: string,
    chainPending: () => Promise<number>,
    send: (nonce: number, stillLocked: () => boolean) => Promise<T>,
  ): Promise<T> {
    const key = `coffer:agent-nonce:${chainId}:${address.toLowerCase()}`;
    return this.prisma.$transaction(
      async (tx) => {
        await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${key}))`;
        // ponytail: trusts the node's pending count; a load-balanced RPC that lags can hand out a
        // nonce twice. Only one of the two can mine; the other ends UNKNOWN for an operator.
        const deadline = Date.now() + SEND_DEADLINE_MS;
        return send(await chainPending(), () => Date.now() < deadline);
      },
      // The transaction (and lock) outlives the deadline by a margin covering the broadcast itself.
      { maxWait: 60_000, timeout: SEND_DEADLINE_MS + 20_000 },
    );
  }

  async onModuleDestroy() {
    await this.prisma.$disconnect();
  }
}
