import {
  ConflictException,
  Inject,
  Injectable,
  NotFoundException,
  type OnModuleDestroy,
  ServiceUnavailableException,
} from '@nestjs/common';
import { Prisma, PrismaClient, type RampOrder } from '@prisma/client';
import { APP_ENVIRONMENT, type AppEnvironment } from '../config/env.js';
import { VAULT_STORE, type VaultStore } from './vault.types.js';

/** ADR-0032: what Coffer needs from a fiat on-ramp. A real provider implements the same three calls. */
export interface RampProvider {
  readonly name: string;
  quote(input: { fiatCurrency: 'NGN'; fiatAmountMinor: bigint }): Promise<{
    usdcAtomic: bigint;
    expiresAt: Date;
  }>;
  /** `reference` is Coffer's order id, so a repeated call finds the same provider order. */
  createOrder(input: {
    reference: string;
    fiatAmountMinor: bigint;
    usdcAtomic: bigint;
    destination: string;
  }): Promise<{
    providerOrderId: string;
    instructions: Record<string, string>;
  }>;
  /** A provider's word only: delivery still needs the transfer on chain (ADR-0032). */
  getOrder(input: { providerOrderId: string; confirmedAt: Date }): Promise<{
    status: 'AWAITING_FIAT' | 'PROCESSING' | 'COMPLETED' | 'FAILED' | 'EXPIRED';
    txHash?: string;
  }>;
}

const MINUTE = 60_000;
/** Synthetic: 1 USDC = 1,600 NGN, less a 1% fee. Labelled mock everywhere it shows. */
const MOCK_KOBO_PER_USDC = 160_000n;

export class MockRampProvider implements RampProvider {
  readonly name = 'mock';

  constructor(private readonly clock: () => Date = () => new Date()) {}

  async quote(input: { fiatAmountMinor: bigint }) {
    return {
      usdcAtomic:
        (input.fiatAmountMinor * 1_000_000n * 99n) /
        (MOCK_KOBO_PER_USDC * 100n),
      expiresAt: new Date(this.clock().getTime() + 10 * MINUTE),
    };
  }

  async createOrder(input: { reference: string }) {
    return {
      providerOrderId: `mock-${input.reference}`,
      instructions: {
        bank: 'Mock Bank (no money moves)',
        accountNumber: '0000000000',
        reference: input.reference.slice(0, 8).toUpperCase(),
      },
    };
  }

  /** Pretends the naira arrives after 1 minute and the USDC is sent after 2. */
  async getOrder(input: { providerOrderId: string; confirmedAt: Date }) {
    const age = this.clock().getTime() - input.confirmedAt.getTime();
    if (age < MINUTE) return { status: 'AWAITING_FIAT' as const };
    if (age < 2 * MINUTE) return { status: 'PROCESSING' as const };
    return {
      status: 'COMPLETED' as const,
      txHash: mockTxHash(input.providerOrderId),
    };
  }
}

/** Deterministic fake hash, so only the mock chain recognises it. */
export function mockTxHash(providerOrderId: string): string {
  return `0x${Buffer.from(providerOrderId.padEnd(32, '0').slice(0, 32)).toString('hex')}`;
}

export const RAMP_PROVIDER = Symbol('RAMP_PROVIDER');

/** Confirmed orders that still hold today's cap. */
const COUNTED = [
  'AWAITING_FIAT',
  'PROCESSING',
  'DELIVERED',
  'MISMATCH',
] as const;
const PLATFORM_LOCK = 'ramp:platform';

export function utcDayStart(now: Date): Date {
  return new Date(
    Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate()),
  );
}

@Injectable()
export class RampService implements OnModuleDestroy {
  private readonly prisma: PrismaClient;

  constructor(
    @Inject(APP_ENVIRONMENT) private readonly environment: AppEnvironment,
    @Inject(VAULT_STORE) private readonly vaults: Pick<VaultStore, 'binding'>,
    @Inject(RAMP_PROVIDER) private readonly provider: RampProvider | null,
  ) {
    this.prisma = new PrismaClient({
      datasourceUrl: environment.DATABASE_URL,
      log: [],
      errorFormat: 'minimal',
    });
  }

  async quote(
    organizationId: string,
    userId: string,
    input: { fiatCurrency: 'NGN'; fiatAmountMinor: bigint },
  ) {
    const provider = this.enabled();
    const destination = await this.destination(organizationId);
    const quote = await provider.quote(input);
    if (quote.usdcAtomic <= 0n)
      throw new ConflictException('Amount is too small to quote');
    const row = await this.prisma.rampOrder.create({
      data: {
        organizationId,
        provider: provider.name,
        fiatCurrency: input.fiatCurrency,
        fiatAmountMinor: new Prisma.Decimal(input.fiatAmountMinor.toString()),
        usdcAtomic: new Prisma.Decimal(quote.usdcAtomic.toString()),
        destination,
        quoteExpiresAt: quote.expiresAt,
        createdByUserId: userId,
      },
    });
    return view(row);
  }

  /** Holds the cap first, then asks the provider; a provider error frees the cap again. */
  async confirm(organizationId: string, quoteId: string, now = new Date()) {
    const provider = this.enabled();
    const destination = await this.destination(organizationId);
    const held = await this.prisma.$transaction(async (tx) => {
      // ponytail: one platform-wide lock serializes every confirm; per-business locks if volume grows.
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${PLATFORM_LOCK}))`;
      const order = await tx.rampOrder.findFirst({
        where: { id: quoteId, organizationId, status: 'QUOTED' },
      });
      if (!order) throw new NotFoundException('Quote not found');
      if (order.provider !== provider.name || order.destination !== destination)
        throw new ConflictException('Quote is no longer valid');
      if (order.quoteExpiresAt <= now)
        throw new ConflictException('Quote has expired');
      const amount = BigInt(order.usdcAtomic.toFixed());
      const [business, everyone] = await Promise.all([
        this.usedSince(tx, utcDayStart(now), organizationId),
        this.usedSince(tx, utcDayStart(now)),
      ]);
      if (
        business + amount > this.environment.RAMP_DAILY_CAP_ATOMIC ||
        everyone + amount > this.environment.RAMP_PLATFORM_DAILY_CAP_ATOMIC
      )
        throw new ConflictException('Daily on-ramp cap reached');
      return tx.rampOrder.update({
        where: { id: order.id },
        data: { status: 'AWAITING_FIAT', confirmedAt: now },
      });
    });
    try {
      const created = await provider.createOrder({
        reference: held.id,
        fiatAmountMinor: BigInt(held.fiatAmountMinor.toFixed()),
        usdcAtomic: BigInt(held.usdcAtomic.toFixed()),
        destination: held.destination,
      });
      return view(
        await this.prisma.rampOrder.update({
          where: { id: held.id },
          data: {
            providerOrderId: created.providerOrderId,
            instructions: created.instructions,
          },
        }),
      );
    } catch {
      await this.prisma.rampOrder.update({
        where: { id: held.id },
        data: { status: 'FAILED', failureCode: 'PROVIDER_REJECTED' },
      });
      throw new ServiceUnavailableException(
        'The on-ramp did not accept the order',
      );
    }
  }

  async orders(organizationId: string, now = new Date()) {
    const used = await this.usedSince(
      this.prisma,
      utcDayStart(now),
      organizationId,
    );
    const cap = this.environment.RAMP_DAILY_CAP_ATOMIC;
    const rows = await this.prisma.rampOrder.findMany({
      where: { organizationId, status: { not: 'QUOTED' } },
      orderBy: { confirmedAt: 'desc' },
      take: 50,
    });
    return {
      provider: this.provider?.name ?? 'off',
      dailyCapAtomic: cap.toString(),
      usedTodayAtomic: used.toString(),
      remainingTodayAtomic: (used >= cap ? 0n : cap - used).toString(),
      orders: rows.map(view),
    };
  }

  async onModuleDestroy() {
    await this.prisma.$disconnect();
  }

  private enabled(): RampProvider {
    if (!this.provider)
      throw new ServiceUnavailableException('On-ramp is not enabled');
    return this.provider;
  }

  private async destination(organizationId: string): Promise<string> {
    const binding = await this.vaults.binding(organizationId);
    if (!binding)
      throw new ConflictException('Bind a vault before adding funds');
    return binding.vaultAddress.toLowerCase();
  }

  private async usedSince(
    db: Pick<PrismaClient, 'rampOrder'>,
    since: Date,
    organizationId?: string,
  ): Promise<bigint> {
    const sum = await db.rampOrder.aggregate({
      _sum: { usdcAtomic: true },
      where: {
        ...(organizationId ? { organizationId } : {}),
        confirmedAt: { gte: since, lt: new Date(since.getTime() + 86_400_000) },
        status: { in: [...COUNTED] },
      },
    });
    return BigInt(sum._sum.usdcAtomic?.toFixed() ?? '0');
  }
}

function view(row: RampOrder) {
  return {
    id: row.id,
    provider: row.provider,
    status: row.status,
    fiatCurrency: row.fiatCurrency,
    fiatAmountMinor: row.fiatAmountMinor.toFixed(),
    usdcAtomic: row.usdcAtomic.toFixed(),
    destination: row.destination,
    quoteExpiresAt: row.quoteExpiresAt.toISOString(),
    confirmedAt: row.confirmedAt?.toISOString() ?? null,
    instructions: row.instructions ?? null,
    txHash: row.txHash,
    failureCode: row.failureCode,
  };
}
