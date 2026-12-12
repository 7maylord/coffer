import { randomUUID } from 'node:crypto';
import { PrismaClient } from '@prisma/client';
import { parseEnvironment } from '../src/config/env.js';
import { LocalKeystoreSigner } from '../src/vault/agent-keys.js';

const environment = parseEnvironment({
  DATABASE_URL: process.env.DATABASE_URL,
  ENCRYPTION_KEY_BASE64: Buffer.alloc(32, 9).toString('base64'),
});

describe('LocalKeystoreSigner (Postgres)', () => {
  const prisma = new PrismaClient({ datasourceUrl: environment.DATABASE_URL });
  const signer = new LocalKeystoreSigner(environment);
  const organizationIds: string[] = [];

  async function organization() {
    const row = await prisma.organization.create({
      data: { slug: `agent-${randomUUID()}`, name: 'Agent Key Fixture' },
    });
    organizationIds.push(row.id);
    return row.id;
  }

  afterAll(async () => {
    await prisma.vaultAgent.deleteMany({
      where: { organizationId: { in: organizationIds } },
    });
    await prisma.organization.deleteMany({
      where: { id: { in: organizationIds } },
    });
    await prisma.$disconnect();
    await signer.onModuleDestroy();
  });

  // Racing first uses must agree on one agent, or a vault could be pointed at a key we then lose.
  it('creates one key per business, even when first uses race', async () => {
    const id = await organization();
    const accounts = await Promise.all(
      Array.from({ length: 5 }, () => signer.accountFor(id)),
    );
    expect(new Set(accounts.map((a) => a.address)).size).toBe(1);
    expect(
      await prisma.vaultAgent.count({ where: { organizationId: id } }),
    ).toBe(1);
  });

  // A read (the x402 wallet panel) must never mint a key as a side effect.
  it('reads the agent address without creating a key', async () => {
    const id = await organization();
    expect(await signer.addressFor(id)).toBeNull();
    expect(
      await prisma.vaultAgent.count({ where: { organizationId: id } }),
    ).toBe(0);
    const account = await signer.accountFor(id);
    expect(await signer.addressFor(id)).toBe(account.address.toLowerCase());
  });

  it('gives different businesses different agents', async () => {
    const [a, b] = await Promise.all([organization(), organization()]);
    expect((await signer.accountFor(a)).address).not.toBe(
      (await signer.accountFor(b)).address,
    );
  });

  it('refuses to edit a sealed key in place', async () => {
    const id = await organization();
    await signer.accountFor(id);
    await expect(
      prisma.vaultAgent.update({
        where: { organizationId: id },
        data: { keyVersion: 'other' },
      }),
    ).rejects.toThrow();
  });

  // Without the key encryption key the keys cannot be opened; fail closed rather than mint throwaway agents.
  it('fails closed without a key encryption key', async () => {
    const id = await organization();
    const keyless = new LocalKeystoreSigner(
      parseEnvironment({ DATABASE_URL: process.env.DATABASE_URL }),
    );
    await expect(keyless.accountFor(id)).rejects.toThrow('ENCRYPTION_KEY');
    await keyless.onModuleDestroy();
  });
});
