import {
  BadRequestException,
  Inject,
  Injectable,
  NotFoundException,
  type OnModuleDestroy,
} from '@nestjs/common';
import { Prisma, PrismaClient } from '@prisma/client';
import type { LocalAccount } from 'viem';
import { appendCfoLog, cfoLogSigner } from '../automation/cfo-log.js';
import { APP_ENVIRONMENT, type AppEnvironment } from '../config/env.js';
import { parseAtomicAmount } from './money.js';

/** ADR-0030: buckets set money aside on one cash account. RESERVE is the floor. */
export const RESERVE = 'RESERVE';
const CODE = /^[A-Z0-9][A-Z0-9_-]{1,31}$/;

export type BucketSummary = {
  accountId: string;
  assetId: string;
  postedAtomic: string;
  reservedAtomic: string;
  bucketedAtomic: string;
  reserveFloorAtomic: string;
  /** posted − reserved − buckets. Negative when cash fell below the buckets. */
  operatingAtomic: string;
  buckets: { code: string; name: string; amountAtomic: string }[];
};

export function summarize(
  account: {
    id: string;
    assetId: string;
    postedBalanceAtomic: Prisma.Decimal;
    reservedBalanceAtomic: Prisma.Decimal;
  },
  buckets: { code: string; name: string; amountAtomic: Prisma.Decimal }[],
): BucketSummary {
  const posted = BigInt(account.postedBalanceAtomic.toFixed());
  const reserved = BigInt(account.reservedBalanceAtomic.toFixed());
  const amounts = buckets.map((bucket) => ({
    code: bucket.code,
    name: bucket.name,
    amountAtomic: BigInt(bucket.amountAtomic.toFixed()),
  }));
  const bucketed = amounts.reduce((sum, b) => sum + b.amountAtomic, 0n);
  return {
    accountId: account.id,
    assetId: account.assetId,
    postedAtomic: posted.toString(),
    reservedAtomic: reserved.toString(),
    bucketedAtomic: bucketed.toString(),
    reserveFloorAtomic: (
      amounts.find((b) => b.code === RESERVE)?.amountAtomic ?? 0n
    ).toString(),
    operatingAtomic: (posted - reserved - bucketed).toString(),
    buckets: amounts.map((b) => ({
      ...b,
      amountAtomic: b.amountAtomic.toString(),
    })),
  };
}

@Injectable()
export class TreasuryBuckets implements OnModuleDestroy {
  private readonly prisma: PrismaClient;
  private readonly logSigner: LocalAccount | null;

  constructor(@Inject(APP_ENVIRONMENT) environment: AppEnvironment) {
    this.prisma = new PrismaClient({
      datasourceUrl: environment.DATABASE_URL,
      log: [],
      errorFormat: 'minimal',
    });
    this.logSigner = cfoLogSigner(environment.CFO_LOG_SIGNING_KEY);
  }

  async onModuleDestroy() {
    await this.prisma.$disconnect();
  }

  async summary(organizationId: string, accountId: string) {
    return this.read(this.prisma, organizationId, accountId);
  }

  /** The VAULT_CASH summary per asset, for the forecast. */
  async vaultCash(organizationId: string) {
    const accounts = await this.prisma.ledgerAccount.findMany({
      where: { organizationId, code: 'VAULT_CASH', archivedAt: null },
      include: { treasuryBuckets: { orderBy: { code: 'asc' } } },
    });
    return accounts.map((account) =>
      summarize(account, account.treasuryBuckets),
    );
  }

  /** Sets one bucket; 0 removes it. Signed into the CFO log. */
  async set(input: {
    organizationId: string;
    actorUserId: string;
    accountId: string;
    code: string;
    name: string;
    amountAtomic: string;
  }) {
    const name = input.name.trim();
    if (!CODE.test(input.code) || name.length === 0 || name.length > 80) {
      throw new BadRequestException('Invalid bucket code or name');
    }
    const amount =
      input.amountAtomic === '0' ? 0n : parseAtomicAmount(input.amountAtomic);
    return this.prisma.$transaction(async (tx) => {
      // Bumping the version makes a concurrent ledger reservation on this
      // account conflict and retry, so it can't miss the new bucket total.
      const locked = await tx.ledgerAccount.updateMany({
        where: {
          id: input.accountId,
          organizationId: input.organizationId,
          archivedAt: null,
        },
        data: { version: { increment: 1 } },
      });
      if (locked.count !== 1)
        throw new NotFoundException('Ledger account not found');
      const account = await tx.ledgerAccount.findUniqueOrThrow({
        where: { id: input.accountId },
      });
      const existing = await tx.treasuryBucket.findUnique({
        where: { accountId_code: { accountId: account.id, code: input.code } },
      });
      const previous = existing ? BigInt(existing.amountAtomic.toFixed()) : 0n;
      if (
        amount > previous &&
        amount > BigInt(account.postedBalanceAtomic.toFixed())
      ) {
        throw new BadRequestException(
          'A bucket cannot be larger than the account balance',
        );
      }
      if (amount === 0n) {
        if (existing)
          await tx.treasuryBucket.delete({ where: { id: existing.id } });
      } else {
        await tx.treasuryBucket.upsert({
          where: {
            accountId_code: { accountId: account.id, code: input.code },
          },
          create: {
            organizationId: input.organizationId,
            assetId: account.assetId,
            accountId: account.id,
            code: input.code,
            name,
            amountAtomic: new Prisma.Decimal(amount.toString()),
            updatedByUserId: input.actorUserId,
          },
          update: {
            name,
            amountAtomic: new Prisma.Decimal(amount.toString()),
            updatedByUserId: input.actorUserId,
          },
        });
      }
      await appendCfoLog(tx, this.logSigner, {
        organizationId: input.organizationId,
        kind: 'TREASURY_BUCKET',
        entityId: account.id,
        payload: {
          accountId: account.id,
          assetId: account.assetId,
          code: input.code,
          previousAtomic: previous.toString(),
          amountAtomic: amount.toString(),
          actorUserId: input.actorUserId,
        },
      });
      return this.read(tx, input.organizationId, account.id);
    });
  }

  private async read(
    client: Prisma.TransactionClient,
    organizationId: string,
    accountId: string,
  ) {
    const account = await client.ledgerAccount.findFirst({
      where: { id: accountId, organizationId, archivedAt: null },
      include: { treasuryBuckets: { orderBy: { code: 'asc' } } },
    });
    if (!account) throw new NotFoundException('Ledger account not found');
    return summarize(account, account.treasuryBuckets);
  }
}
