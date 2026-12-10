import { randomUUID } from 'node:crypto';
import { PrismaClient } from '@prisma/client';
import { generatePrivateKey, privateKeyToAccount } from 'viem/accounts';
import { parseEnvironment } from '../src/config/env.js';
import {
  appendCfoLog,
  verifyCfoLog,
  type CfoLogEntryData,
} from '../src/automation/cfo-log.js';

const environment = parseEnvironment({
  DATABASE_URL: process.env.DATABASE_URL,
});

describe('CFO decision log (Postgres, ADR-0027)', () => {
  const prisma = new PrismaClient({ datasourceUrl: environment.DATABASE_URL });
  const signer = privateKeyToAccount(generatePrivateKey());
  const organizationIds: string[] = [];

  async function organization() {
    const row = await prisma.organization.create({
      data: { slug: `cfo-log-${randomUUID()}`, name: 'CFO Log Fixture' },
    });
    organizationIds.push(row.id);
    return row.id;
  }

  const append = (organizationId: string, n: number) =>
    prisma.$transaction((tx) =>
      appendCfoLog(tx, signer, {
        organizationId,
        kind: 'PROPOSAL',
        entityId: `proposal-${n}`,
        payload: { amountAtomic: `${n}000000`, note: { z: 1, a: [n] } },
      }),
    );

  const read = async (organizationId: string) =>
    (
      await prisma.cfoLogEntry.findMany({
        where: { organizationId },
        orderBy: { sequence: 'asc' },
      })
    ).map(({ id: _id, ...row }) => row as unknown as CfoLogEntryData);

  afterAll(async () => {
    await prisma.$transaction(async (tx) => {
      await tx.$queryRawUnsafe(
        "SELECT set_config('coffer.audit_reset', 'on', true)",
      );
      await tx.cfoLogEntry.deleteMany({
        where: { organizationId: { in: organizationIds } },
      });
    });
    await prisma.organization.deleteMany({
      where: { id: { in: organizationIds } },
    });
    await prisma.$disconnect();
  });

  // Racing appends must not fork the chain: a fork would make an honest log fail replay.
  it('keeps one gapless chain when decisions are logged at the same time, and it replays from the database', async () => {
    const id = await organization();
    await Promise.all(Array.from({ length: 8 }, (_, n) => append(id, n)));
    const entries = await read(id);
    expect(entries.map((entry) => entry.sequence)).toEqual([
      1, 2, 3, 4, 5, 6, 7, 8,
    ]);
    // JSONB reorders keys; the stored rows must still verify.
    expect(await verifyCfoLog(entries, signer.address)).toEqual({
      ok: true,
      entries: 8,
      signer: signer.address,
    });
  });

  it('keeps each business on its own chain', async () => {
    const [a, b] = await Promise.all([organization(), organization()]);
    await append(a, 1);
    const first = await append(b, 1);
    expect(first.sequence).toBe(1);
  });

  it('logs nothing when the decision it describes rolls back', async () => {
    const id = await organization();
    await expect(
      prisma.$transaction(async (tx) => {
        await appendCfoLog(tx, signer, {
          organizationId: id,
          kind: 'DECISION',
          entityId: 'x',
          payload: {},
        });
        throw new Error('decision failed');
      }),
    ).rejects.toThrow('decision failed');
    expect(
      await prisma.cfoLogEntry.count({ where: { organizationId: id } }),
    ).toBe(0);
  });

  it('refuses to edit or delete a logged entry', async () => {
    const id = await organization();
    const entry = await append(id, 1);
    await expect(
      prisma.cfoLogEntry.update({
        where: { entryHash: entry.entryHash },
        data: { payload: { amountAtomic: '1' } },
      }),
    ).rejects.toThrow();
    await expect(
      prisma.cfoLogEntry.delete({ where: { entryHash: entry.entryHash } }),
    ).rejects.toThrow();
  });
});
