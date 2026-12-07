import { randomUUID } from 'node:crypto';
import { PrismaClient } from '@prisma/client';
import { privateKeyToAccount } from 'viem/accounts';
import { parseEnvironment } from '../src/config/env.js';
import { AgentNonces } from '../src/vault/agent-nonce.js';
import { GasTopUps } from '../src/vault/gas-topup.js';
import type { Address, VaultChain } from '../src/vault/vault-chain.js';

const FUNDER_KEY = `0x${'4'.repeat(64)}` as const;
const FUNDER = privateKeyToAccount(FUNDER_KEY).address.toLowerCase();
const env = (overrides: Record<string, string> = {}) =>
  parseEnvironment({
    DATABASE_URL: process.env.DATABASE_URL,
    CELO_CHAIN_ID: '31337',
    GAS_FUNDER_PRIVATE_KEY: FUNDER_KEY,
    GAS_MIN_WEI: '50',
    GAS_TOPUP_WEI: '100',
    GAS_ORG_DAILY_CAP_WEI: '250',
    // The global cap counts every business in the shared test database; keep it out of the way.
    GAS_DAILY_CAP_WEI: '1' + '0'.repeat(29),
    ...overrides,
  });

/** A chain where only the funder's transfers matter: balances, pending nonce, receipts. */
function fakeChain() {
  const balances = new Map<string, bigint>();
  const receipts = new Map<string, 'success' | 'reverted'>();
  const sent: Array<{
    to: string;
    value: bigint;
    nonce: number;
    from: string;
  }> = [];
  let pending = 0;
  let n = 0;
  const chain = {
    nativeBalance: async (address: Address) => balances.get(address) ?? 0n,
    pendingNonce: async () => pending,
    signNativeTransfer: async (
      account: { address: string },
      to: Address,
      value: bigint,
      nonce: number,
    ) => {
      await new Promise((r) => setTimeout(r, 10));
      sent.push({ to, value, nonce, from: account.address.toLowerCase() });
      const hash = `0x${(Date.now() * 1000 + n++).toString(16).padStart(64, '0')}`;
      return { hash, raw: hash };
    },
    broadcast: async () => {
      pending += 1;
    },
    transferReceipt: async (hash: string) => {
      const status = receipts.get(hash);
      return status
        ? { status, blockNumber: 1n, from: FUNDER, to: null, logs: [] }
        : null;
    },
  } as unknown as VaultChain;
  return { chain, balances, receipts, sent };
}

describe('GasTopUps (Postgres)', () => {
  const prisma = new PrismaClient({ datasourceUrl: process.env.DATABASE_URL });
  const nonces = new AgentNonces(env());
  const orgs: string[] = [];
  const closers: GasTopUps[] = [];

  async function setup(overrides: Record<string, string> = {}) {
    const org = await prisma.organization.create({
      data: { slug: `gas-${randomUUID()}`, name: 'Gas Fixture' },
    });
    orgs.push(org.id);
    const fake = fakeChain();
    const gas = new GasTopUps(env(overrides), fake.chain, nonces);
    closers.push(gas);
    const agent =
      `0x${randomUUID().replace(/-/g, '').padEnd(40, '0')}` as Address;
    return { ...fake, gas, org: org.id, agent };
  }

  afterAll(async () => {
    await prisma.gasTopUp.deleteMany({
      where: { organizationId: { in: orgs } },
    });
    await prisma.organization.deleteMany({ where: { id: { in: orgs } } });
    await Promise.all(closers.map((g) => g.onModuleDestroy()));
    await nonces.onModuleDestroy();
    await prisma.$disconnect();
  });

  // Without a funder nobody pays the agent's gas: wait rather than send a transaction that would fail.
  it('waits without a funder, sending nothing', async () => {
    const { gas, org, agent, sent } = await setup({
      GAS_FUNDER_PRIVATE_KEY: '',
    });
    expect(await gas.ensure(org, agent)).toBe('CAPPED');
    expect(sent).toEqual([]);
  });

  // Past the lock deadline the top-up is never broadcast, so it can't land and must not eat the caps.
  it('does not count a top-up it never broadcast', async () => {
    const { chain, org, agent } = await setup();
    const late = {
      withNonce: (
        _c: number,
        _a: string,
        pending: () => Promise<number>,
        send: (n: number, stillLocked: () => boolean) => Promise<unknown>,
      ) => pending().then((n) => send(n, () => false)),
    } as unknown as AgentNonces;
    const gas = new GasTopUps(env(), chain, late);
    closers.push(gas);
    expect(await gas.ensure(org, agent)).toBe('WAIT');
    const [row] = await prisma.gasTopUp.findMany({
      where: { organizationId: org },
    });
    expect(row!.status).toBe('FAILED');
  });

  it('sends nothing while the agent has enough gas', async () => {
    const { gas, org, agent, balances, sent } = await setup();
    balances.set(agent, 50n);
    expect(await gas.ensure(org, agent)).toBe('READY');
    expect(sent).toEqual([]);
  });

  it('tops up a low agent once from the funder and waits for it', async () => {
    const { gas, org, agent, sent, receipts, balances } = await setup();
    expect(await gas.ensure(org, agent)).toBe('WAIT');
    expect(sent).toEqual([{ to: agent, value: 100n, nonce: 0, from: FUNDER }]);
    // Still unconfirmed: no second transfer.
    expect(await gas.ensure(org, agent)).toBe('WAIT');
    expect(sent).toHaveLength(1);
    const [row] = await prisma.gasTopUp.findMany({
      where: { organizationId: org },
    });
    receipts.set(row!.txHash, 'reverted');
    // A failed top-up is settled from its receipt and does not count; the next one goes out.
    expect(await gas.ensure(org, agent)).toBe('WAIT');
    expect(
      (await prisma.gasTopUp.findUniqueOrThrow({ where: { id: row!.id } }))
        .status,
    ).toBe('FAILED');
    expect(sent).toHaveLength(2);
    balances.set(agent, 100n);
    expect(await gas.ensure(org, agent)).toBe('READY');
  });

  // Several processors may see the same low balance at once; the funder must pay once.
  it('sends one top-up when many callers see the low balance at once', async () => {
    const { gas, org, agent, sent } = await setup();
    await Promise.all(Array.from({ length: 5 }, () => gas.ensure(org, agent)));
    expect(sent).toHaveLength(1);
  });

  // An agent that burns gas (or a key that leaks) must not drain the funder.
  it("stops at the business's daily cap", async () => {
    const { gas, org, agent, sent, receipts } = await setup();
    for (let i = 0; i < 2; i += 1) {
      expect(await gas.ensure(org, agent)).toBe('WAIT');
      const pending = await prisma.gasTopUp.findFirstOrThrow({
        where: { organizationId: org, status: 'PENDING' },
      });
      receipts.set(pending.txHash, 'success');
      expect(await gas.ensure(org, agent)).not.toBe('READY');
    }
    // 200 sent; another 100 would pass the 250 cap.
    expect(await gas.ensure(org, agent)).toBe('CAPPED');
    expect(sent).toHaveLength(2);
  });

  it('stops at the global daily cap across businesses', async () => {
    const first = await setup();
    await first.gas.ensure(first.org, first.agent);
    const { gas, org, agent, sent } = await setup({
      GAS_ORG_DAILY_CAP_WEI: '150',
      GAS_DAILY_CAP_WEI: '150',
    });
    expect(await gas.ensure(org, agent)).toBe('CAPPED');
    expect(sent).toEqual([]);
  });
});
