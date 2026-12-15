import { randomUUID } from 'node:crypto';
import { PrismaClient } from '@prisma/client';
import { afterAll, describe, expect, it } from 'vitest';
import { parseEnvironment } from '../src/config/env.js';
import {
  MockRampProvider,
  RampService,
  type RampProvider,
} from '../src/vault/ramp.js';
import type { VaultChain } from '../src/vault/vault-chain.js';

// ADR-0032: caps are what stop a stolen session turning the vault into a laundering pipe, and
// the destination must be the business's own vault whatever the client asks for.
const prisma = new PrismaClient({
  datasourceUrl: parseEnvironment().DATABASE_URL,
});
const services: RampService[] = [];
const USDC = 1_000_000n;
// 1,000 NGN in kobo buys 0.61875 USDC at the mock rate; 161,616.17 NGN buys 100 USDC.
const NAIRA_FOR_100_USDC = 16_161_617n;
const TOKEN = `0x${'c'.repeat(40)}`;

afterAll(async () => {
  await Promise.all(services.map((s) => s.onModuleDestroy()));
  await prisma.$disconnect();
});

/** Each test lives on its own far-future UTC day, so the platform cap only sees its own orders. */
function setup(
  caps: { business: bigint; platform: bigint },
  provider?: (clock: () => Date) => RampProvider,
  chain: ConstructorParameters<typeof RampService>[3] = null,
) {
  let now = new Date(
    Date.UTC(2100, 0, 1) +
      Math.floor(Math.random() * 1_000_000) * 86_400_000 +
      3_600_000,
  );
  const vaults = new Map<string, string>();
  const ramp = new RampService(
    parseEnvironment({
      DATABASE_URL: process.env.DATABASE_URL,
      RAMP_PROVIDER: 'mock',
      RAMP_DAILY_CAP_ATOMIC: caps.business.toString(),
      RAMP_PLATFORM_DAILY_CAP_ATOMIC: caps.platform.toString(),
      CELO_USDC_ADDRESS: TOKEN,
    }),
    {
      binding: async (org: string) =>
        vaults.has(org) ? ({ vaultAddress: vaults.get(org) } as never) : null,
    },
    (provider ?? ((clock) => new MockRampProvider(clock)))(() => now),
    chain,
  );
  services.push(ramp);
  const business = async () => {
    const { id } = await prisma.organization.create({
      data: { slug: `ramp-${randomUUID()}`, name: 'Ramp Fixture' },
    });
    const { id: userId } = await prisma.user.create({
      data: { displayName: 'Ramp Owner' },
    });
    vaults.set(id, `0x${randomUUID().replaceAll('-', '').padEnd(40, 'a')}`);
    return { id, userId, vault: vaults.get(id)! };
  };
  const order = async (
    org: { id: string; userId: string },
    kobo = NAIRA_FOR_100_USDC,
  ) => {
    const quote = await ramp.quote(org.id, org.userId, {
      fiatCurrency: 'NGN',
      fiatAmountMinor: kobo,
    });
    return ramp.confirm(org.id, quote.id, now);
  };
  return {
    ramp,
    vaults,
    business,
    order,
    now: () => now,
    advance: (ms: number) => (now = new Date(now.getTime() + ms)),
  };
}

describe('naira on-ramp caps (ADR-0032)', () => {
  it('quotes an exact integer amount into the bound vault', async () => {
    const t = setup({ business: 1000n * USDC, platform: 10_000n * USDC });
    const org = await t.business();
    const quote = await t.ramp.quote(org.id, org.userId, {
      fiatCurrency: 'NGN',
      fiatAmountMinor: 100_000n,
    });
    expect(quote).toMatchObject({
      status: 'QUOTED',
      usdcAtomic: '618750',
      destination: org.vault,
    });
    const placed = await t.ramp.confirm(org.id, quote.id, t.now());
    expect(placed).toMatchObject({
      status: 'AWAITING_FIAT',
      destination: org.vault,
    });
    expect(placed.instructions).toMatchObject({
      bank: expect.stringContaining('Mock'),
    });
  });

  it('refuses the order that would cross the business cap, so one business cannot run unlimited volume', async () => {
    const t = setup({ business: 250n * USDC, platform: 10_000n * USDC });
    const org = await t.business();
    await t.order(org);
    await t.order(org);
    await expect(t.order(org)).rejects.toThrow('Daily on-ramp cap reached');
    const listed = await t.ramp.orders(org.id, t.now());
    expect(BigInt(listed.usedTodayAtomic)).toBeLessThanOrEqual(250n * USDC);
  });

  it('refuses the order that would cross the platform cap across businesses', async () => {
    const t = setup({ business: 250n * USDC, platform: 250n * USDC });
    const [a, b] = [await t.business(), await t.business()];
    await t.order(a);
    await t.order(b);
    await expect(t.order(a)).rejects.toThrow('Daily on-ramp cap reached');
  });

  it('never lets ten parallel orders exceed the cap', async () => {
    const t = setup({ business: 350n * USDC, platform: 10_000n * USDC });
    const org = await t.business();
    const quotes = await Promise.all(
      Array.from({ length: 10 }, () =>
        t.ramp.quote(org.id, org.userId, {
          fiatCurrency: 'NGN',
          fiatAmountMinor: NAIRA_FOR_100_USDC,
        }),
      ),
    );
    const results = await Promise.allSettled(
      quotes.map((q) => t.ramp.confirm(org.id, q.id, t.now())),
    );
    expect(results.filter((r) => r.status === 'fulfilled')).toHaveLength(3);
    const listed = await t.ramp.orders(org.id, t.now());
    expect(BigInt(listed.usedTodayAtomic)).toBeLessThanOrEqual(350n * USDC);
  });

  it('frees the cap for failed and expired orders, and resets at UTC midnight', async () => {
    const t = setup({ business: 150n * USDC, platform: 10_000n * USDC });
    const org = await t.business();
    const first = await t.order(org);
    await expect(t.order(org)).rejects.toThrow('Daily on-ramp cap reached');
    await prisma.rampOrder.update({
      where: { id: first.id },
      data: { status: 'EXPIRED' },
    });
    const second = await t.order(org);
    await prisma.rampOrder.update({
      where: { id: second.id },
      data: { status: 'FAILED' },
    });
    await t.order(org);
    await expect(t.order(org)).rejects.toThrow('Daily on-ramp cap reached');
    t.advance(86_400_000);
    await expect(t.order(org)).resolves.toMatchObject({
      status: 'AWAITING_FIAT',
    });
  });

  it('frees the cap when the provider refuses the order', async () => {
    const failing = (clock: () => Date): RampProvider => {
      const mock = new MockRampProvider(clock);
      return {
        name: 'mock',
        quote: (input) => mock.quote(input),
        createOrder: async () => {
          throw new Error('provider down');
        },
        getOrder: (input) => mock.getOrder(input),
      };
    };
    const t = setup(
      { business: 150n * USDC, platform: 10_000n * USDC },
      failing,
    );
    const org = await t.business();
    await expect(t.order(org)).rejects.toThrow('did not accept');
    expect((await t.ramp.orders(org.id, t.now())).usedTodayAtomic).toBe('0');
  });

  it('refuses an expired quote', async () => {
    const t = setup({ business: 1000n * USDC, platform: 10_000n * USDC });
    const org = await t.business();
    const quote = await t.ramp.quote(org.id, org.userId, {
      fiatCurrency: 'NGN',
      fiatAmountMinor: 100_000n,
    });
    t.advance(11 * 60_000);
    await expect(t.ramp.confirm(org.id, quote.id, t.now())).rejects.toThrow(
      'Quote has expired',
    );
  });

  it('refuses a business with no vault and a quote made for a vault since replaced', async () => {
    const t = setup({ business: 1000n * USDC, platform: 10_000n * USDC });
    const org = await t.business();
    const quote = await t.ramp.quote(org.id, org.userId, {
      fiatCurrency: 'NGN',
      fiatAmountMinor: 100_000n,
    });
    t.vaults.set(org.id, `0x${'b'.repeat(40)}`);
    await expect(t.ramp.confirm(org.id, quote.id, t.now())).rejects.toThrow(
      'no longer valid',
    );
    t.vaults.delete(org.id);
    await expect(
      t.ramp.quote(org.id, org.userId, {
        fiatCurrency: 'NGN',
        fiatAmountMinor: 100_000n,
      }),
    ).rejects.toThrow('Bind a vault');
  });

  it("cannot confirm or list another business's quote", async () => {
    const t = setup({ business: 1000n * USDC, platform: 10_000n * USDC });
    const [a, b] = [await t.business(), await t.business()];
    const quote = await t.ramp.quote(a.id, a.userId, {
      fiatCurrency: 'NGN',
      fiatAmountMinor: 100_000n,
    });
    await expect(t.ramp.confirm(b.id, quote.id, t.now())).rejects.toThrow(
      'Quote not found',
    );
    await t.ramp.confirm(a.id, quote.id, t.now());
    expect((await t.ramp.orders(b.id, t.now())).orders).toEqual([]);
  });

  it('is refused while the provider is off', async () => {
    const ramp = new RampService(
      parseEnvironment({ DATABASE_URL: process.env.DATABASE_URL }),
      { binding: async () => null },
      null,
    );
    services.push(ramp);
    await expect(
      ramp.quote(randomUUID(), randomUUID(), {
        fiatCurrency: 'NGN',
        fiatAmountMinor: 100_000n,
      }),
    ).rejects.toThrow('not enabled');
  });
});

/** A provider that says whatever the test tells it, with its own name so the sweep sees only its orders. */
function scripted() {
  const said: {
    status: 'PROCESSING' | 'COMPLETED' | 'FAILED';
    txHash?: string;
  } = {
    status: 'PROCESSING',
  };
  const mock = new MockRampProvider();
  const name = `bank-${randomUUID()}`;
  const provider = (clock: () => Date): RampProvider => {
    const priced = new MockRampProvider(clock);
    return {
      name,
      quote: (input) => priced.quote(input),
      createOrder: (input) => mock.createOrder(input),
      getOrder: async () => ({ ...said }),
    };
  };
  return { said, provider };
}

const hash = () => `0x${randomUUID().replaceAll('-', '').repeat(2)}`;

describe('naira on-ramp delivery (ADR-0032)', () => {
  const receipts = new Map<
    string,
    Awaited<ReturnType<VaultChain['transferReceipt']>>
  >();
  let finalized = 100n;
  const chain = {
    transferReceipt: async (h: string) => receipts.get(h) ?? null,
    finalizedBlock: async () => finalized,
  };
  const transfer = (
    to: string,
    value: bigint,
    blockNumber = 90n,
    address = TOKEN,
  ) => ({
    status: 'success' as const,
    blockNumber,
    from: `0x${'1'.repeat(40)}` as const,
    to: address as `0x${string}`,
    logs: [
      {
        address: address as `0x${string}`,
        from: `0x${'1'.repeat(40)}` as const,
        to: to as `0x${string}`,
        value,
      },
    ],
  });
  const status = async (id: string) =>
    (await prisma.rampOrder.findUniqueOrThrow({ where: { id } })).status;

  it('delivers only on a finalized transfer of the order amount into the vault, and writes no ledger entry', async () => {
    const s = scripted();
    const t = setup(
      { business: 1000n * USDC, platform: 10_000n * USDC },
      s.provider,
      chain,
    );
    const org = await t.business();
    const placed = await t.order(org);
    const tx = hash();
    s.said.status = 'COMPLETED';
    s.said.txHash = tx;
    receipts.set(tx, transfer(org.vault, BigInt(placed.usdcAtomic), 150n));
    await t.ramp.sweepOnce(t.now());
    expect(await status(placed.id)).toBe('PROCESSING'); // not finalized yet
    finalized = 200n;
    await t.ramp.sweepOnce(t.now());
    expect(await status(placed.id)).toBe('DELIVERED');
    expect(
      await prisma.journalTransaction.count({ where: { organizationId: org.id } }),
    ).toBe(0);
  });

  it('flags a "completed" whose transfer paid another address, another amount or another token', async () => {
    const s = scripted();
    const t = setup(
      { business: 1000n * USDC, platform: 10_000n * USDC },
      s.provider,
      chain,
    );
    const org = await t.business();
    const cases = [
      (amount: bigint) => transfer(`0x${'d'.repeat(40)}`, amount),
      (amount: bigint) => transfer(org.vault, amount - 1n),
      (amount: bigint) =>
        transfer(org.vault, amount, 90n, `0x${'e'.repeat(40)}`),
    ];
    for (const make of cases) {
      const placed = await t.order(org, 1_000_000n);
      const tx = hash();
      receipts.set(tx, make(BigInt(placed.usdcAtomic)));
      s.said.status = 'COMPLETED';
      s.said.txHash = tx;
      await t.ramp.sweepOnce(t.now());
      expect(
        await prisma.rampOrder.findUniqueOrThrow({ where: { id: placed.id } }),
      ).toMatchObject({
        status: 'MISMATCH',
        failureCode: 'WRONG_TRANSFER',
      });
    }
  });

  it('never lets one transfer prove two orders', async () => {
    const s = scripted();
    const t = setup(
      { business: 1000n * USDC, platform: 10_000n * USDC },
      s.provider,
      chain,
    );
    const org = await t.business();
    const first = await t.order(org, 1_000_000n);
    const second = await t.order(org, 1_000_000n);
    const tx = hash();
    receipts.set(tx, transfer(org.vault, BigInt(first.usdcAtomic)));
    s.said.status = 'COMPLETED';
    s.said.txHash = tx;
    await t.ramp.sweepOnce(t.now());
    const rows = await prisma.rampOrder.findMany({
      where: { id: { in: [first.id, second.id] } },
    });
    expect(rows.map((r) => r.status).sort()).toEqual(['DELIVERED', 'MISMATCH']);
    expect(rows.find((r) => r.status === 'MISMATCH')?.failureCode).toBe(
      'TX_ALREADY_USED',
    );
  });

  it('records a provider failure, which frees the cap', async () => {
    const s = scripted();
    const t = setup(
      { business: 150n * USDC, platform: 10_000n * USDC },
      s.provider,
      chain,
    );
    const org = await t.business();
    const placed = await t.order(org);
    s.said.status = 'FAILED';
    await t.ramp.sweepOnce(t.now());
    expect(await status(placed.id)).toBe('FAILED');
    await expect(t.order(org)).resolves.toMatchObject({
      status: 'AWAITING_FIAT',
    });
  });

  it('walks the mock through to delivered with its own hash, and nothing else', async () => {
    const name = `mock-${randomUUID()}`;
    class NamedMock extends MockRampProvider {
      override readonly name = name;
    }
    const t = setup(
      { business: 1000n * USDC, platform: 10_000n * USDC },
      (clock) => new NamedMock(clock),
    );
    const org = await t.business();
    const placed = await t.order(org, 1_000_000n);
    await t.ramp.sweepOnce(t.now());
    expect(await status(placed.id)).toBe('AWAITING_FIAT');
    t.advance(90_000);
    await t.ramp.sweepOnce(t.now());
    expect(await status(placed.id)).toBe('PROCESSING');
    t.advance(60_000);
    await t.ramp.sweepOnce(t.now());
    expect(await status(placed.id)).toBe('DELIVERED');
  });
});
