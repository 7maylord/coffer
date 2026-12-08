import { randomUUID } from 'node:crypto';
import { PrismaClient } from '@prisma/client';
import { privateKeyToAccount } from 'viem/accounts';
import { parseEnvironment } from '../src/config/env.js';
import {
  PayeeScreening,
  type SanctionsLookups,
} from '../src/vault/screening.js';
import type {
  Address,
  TokenTransfer,
  VaultChain,
} from '../src/vault/vault-chain.js';

const TOKEN = '0x01c5c0122039549ad1493b8220cabedd739bc44e';
const FUNDER_KEY = `0x${'4'.repeat(64)}` as const;
const FUNDER = privateKeyToAccount(FUNDER_KEY).address.toLowerCase();
const DENIED = `0x${'d'.repeat(40)}`;
const addr = () =>
  `0x${randomUUID().replace(/-/g, '').padEnd(40, '0')}` as Address;
const env = () =>
  parseEnvironment({
    DATABASE_URL: process.env.DATABASE_URL,
    CELO_USDC_ADDRESS: TOKEN,
    GAS_FUNDER_PRIVATE_KEY: FUNDER_KEY,
    SCREEN_DENY: DENIED,
  });

describe('PayeeScreening (Postgres)', () => {
  const prisma = new PrismaClient({ datasourceUrl: process.env.DATABASE_URL });
  const closers: PayeeScreening[] = [];

  async function setup(address: Address = addr()) {
    const org = await prisma.organization.create({
      data: { slug: `screen-${randomUUID()}`, name: 'Screening Fixture' },
    });
    const payee = await prisma.payee.create({
      data: { organizationId: org.id, vendorRef: 'v-1', address },
    });
    const sanctioned = new Set<string>();
    let down = false;
    const lookups: SanctionsLookups = {
      sanctioned: async (a) => {
        if (down) throw new Error('oracle RPC down');
        return sanctioned.has(a);
      },
      blacklisted: async () => false,
    };
    const transfers: TokenTransfer[] = [];
    const ranges: Array<[bigint, bigint]> = [];
    const chain = {
      latestBlock: async () => 200_000n,
      tokenTransfers: async (
        _token: Address,
        holder: Address,
        from: bigint,
        to: bigint,
      ) => {
        if (holder !== address) return [];
        ranges.push([from, to]);
        return transfers.filter(
          (t) => t.blockNumber >= from && t.blockNumber <= to,
        );
      },
    } as unknown as VaultChain;
    const screening = new PayeeScreening(env(), lookups, chain);
    closers.push(screening);
    const audits = () =>
      prisma.auditEvent.findMany({
        where: { organizationId: org.id, entityId: payee.id },
      });
    return {
      screening,
      payee,
      sanctioned,
      transfers,
      ranges,
      audits,
      setDown: (v: boolean) => (down = v),
    };
  }

  // Audit rows are append-only, so fixture organizations stay, as in the other vault specs.
  afterAll(async () => {
    await Promise.all(closers.map((s) => s.onModuleDestroy()));
    await prisma.$disconnect();
  });

  // The operator's list must stop a payee even though the oracle has never heard of it.
  it('stops a payee on the deny list, recording and auditing the hit once', async () => {
    const { screening, payee, audits } = await setup(DENIED as Address);
    expect(await screening.check(payee)).toBe('STOP');
    expect(await screening.check(payee)).toBe('STOP');
    const findings = await prisma.screeningFinding.findMany({
      where: { payeeId: payee.id },
    });
    expect(findings).toMatchObject([
      { level: 'STOP', source: 'DENY_LIST', clearedAt: null },
    ]);
    expect((await audits()).map((a) => a.eventType)).toEqual([
      'PAYEE_SANCTIONS_HIT',
    ]);
  });

  // A lookup that can't answer must never read as "clear": the agent would pay a sanctioned address.
  it('fails closed when a sanctions source is down', async () => {
    const { screening, payee, setDown } = await setup();
    setDown(true);
    await expect(screening.check(payee)).rejects.toThrow('oracle RPC down');
  });

  // Delisting happens; a cleared hit must stop blocking, and a re-listing must count as new evidence.
  it('clears a stop once the address is delisted, and revives it on a new hit', async () => {
    const { screening, payee, sanctioned, audits } = await setup();
    sanctioned.add(payee.address);
    expect(await screening.check(payee)).toBe('STOP');
    sanctioned.clear();
    expect(await screening.check(payee)).toBe('CLEAR');
    const [cleared] = await prisma.screeningFinding.findMany({
      where: { payeeId: payee.id },
    });
    expect(cleared!.clearedAt).not.toBeNull();
    sanctioned.add(payee.address);
    expect(await screening.check(payee)).toBe('STOP');
    expect(await audits()).toHaveLength(2);
  });

  // One hop: a payee that trades with a sanctioned wallet is held for a person, but our own
  // vaults, agents and funder are never exposure.
  it('holds a payee that dealt with a sanctioned address, skipping our own addresses', async () => {
    const { screening, payee, sanctioned, transfers, ranges, audits } =
      await setup();
    const bad = addr();
    sanctioned.add(bad);
    sanctioned.add(FUNDER); // even if listed, the funder is ours: not a counterparty
    const tx = (n: number) => `0x${n.toString(16).padStart(64, '0')}` as const;
    transfers.push(
      { txHash: tx(1), blockNumber: 120_000n, logIndex: 0, from: FUNDER as Address, to: payee.address as Address, value: 1n },
      { txHash: tx(2), blockNumber: 150_000n, logIndex: 0, from: payee.address as Address, to: bad, value: 5n },
      { txHash: tx(3), blockNumber: 190_000n, logIndex: 0, from: bad, to: payee.address as Address, value: 7n },
    );
    expect(await screening.check(payee)).toBe('CLEAR');
    await screening.sweep();
    // First look goes back a day; one sweep reads at most 50,000 blocks, so the 190,000 transfer waits.
    expect(ranges).toEqual([[113_600n, 163_599n]]);
    const [finding] = await prisma.screeningFinding.findMany({
      where: { payeeId: payee.id },
    });
    expect(finding).toMatchObject({
      level: 'HOLD',
      counterparty: bad,
      txHash: tx(2),
      source: 'SANCTIONS_ORACLE',
    });
    expect(await screening.check(payee)).toBe('HOLD');
    await screening.sweep();
    expect(ranges[1]).toEqual([163_600n, 200_000n]);
    // Same counterparty again: no second finding, no second audit.
    expect(
      await prisma.screeningFinding.count({ where: { payeeId: payee.id } }),
    ).toBe(1);
    expect((await audits()).map((a) => a.eventType)).toEqual([
      'PAYEE_SANCTIONED_COUNTERPARTY',
    ]);
  });

  // A one-hop finding is a reason to look, not a permanent ban.
  it('stops applying a one-hop finding after 30 days', async () => {
    const { screening, payee } = await setup();
    await prisma.screeningFinding.create({
      data: {
        organizationId: payee.organizationId,
        payeeId: payee.id,
        address: payee.address,
        level: 'HOLD',
        source: 'SANCTIONS_ORACLE',
        counterparty: addr(),
        createdAt: new Date(Date.now() - 31 * 86_400_000),
      },
    });
    expect(await screening.check(payee)).toBe('CLEAR');
  });
});
