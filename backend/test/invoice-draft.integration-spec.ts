import { randomUUID } from 'node:crypto';
import { PrismaClient } from '@prisma/client';
import { parseEnvironment } from '../src/config/env.js';
import { AssetRegistry } from '../src/treasury/asset-registry.js';
import { InvoiceService } from '../src/invoices/invoice.service.js';
import { PrismaInvoiceStore } from '../src/invoices/prisma-invoice.store.js';

const environment = parseEnvironment({
  DATABASE_URL: process.env.DATABASE_URL,
});

describe('invoice draft from one sentence (Postgres, ADR-0029)', () => {
  const prisma = new PrismaClient({ datasourceUrl: environment.DATABASE_URL });
  const store = new PrismaInvoiceStore(environment);
  const service = new InvoiceService(
    store,
    new AssetRegistry(),
    undefined,
    // Echoes the customer named in the sentence, like a real model would.
    {
      provider: 'test',
      model: 'echo',
      draft: async () => ({
        output: {
          customer: { displayName: 'Ada Okafor', email: 'ada@okafor.test' },
          lineItems: [{ description: 'Consulting for Ada', amount: '1200' }],
          dueDate: null,
        },
      }),
    },
  );
  let organizationId: string;
  let userId: string;
  const sentence =
    'Bill Ada Okafor 1200 for two days of consulting, due end of month';

  beforeAll(async () => {
    organizationId = (
      await prisma.organization.create({
        data: { slug: `draft-${randomUUID()}`, name: 'Draft Fixture' },
      })
    ).id;
    userId = (await prisma.user.create({ data: { displayName: 'Drafter' } }))
      .id;
  });

  afterAll(async () => {
    await prisma.$transaction(async (tx) => {
      await tx.$queryRawUnsafe(
        "SELECT set_config('coffer.audit_reset', 'on', true)",
      );
      await tx.cfoLogEntry.deleteMany({ where: { organizationId } });
      await tx.auditEvent.deleteMany({ where: { organizationId } });
    });
    await prisma.organization.delete({ where: { id: organizationId } });
    await prisma.user.delete({ where: { id: userId } });
    await Promise.all([store.onModuleDestroy(), prisma.$disconnect()]);
  });

  it('returns a draft in exact units, creates no invoice, and logs only a hash of the sentence', async () => {
    const draft = await service.draftFromText(organizationId, userId, {
      text: sentence,
      currency: 'mock:celo:usdc',
    });
    expect(draft).toMatchObject({
      currency: 'mock:celo:usdc',
      lineItems: [{ amountAtomic: '1200000000' }],
      attestationStatus: 'NOT_REQUESTED',
    });
    // A draft must never become an invoice by itself: a person saves and issues it.
    expect(await prisma.invoice.count({ where: { organizationId } })).toBe(0);
    const [entry] = await prisma.cfoLogEntry.findMany({
      where: { organizationId },
    });
    expect(entry!.kind).toBe('INVOICE_DRAFT');
    // The sentence can name a person; it must not sit in the log.
    const logged = JSON.stringify(entry);
    expect(logged).not.toContain('Ada');
    expect(logged).not.toContain('okafor.test');
    expect(entry!.payload).toMatchObject({ lineAmountsAtomic: ['1200000000'] });
  });

  it('refuses an unknown currency before calling the model', async () => {
    await expect(
      service.draftFromText(organizationId, userId, {
        text: sentence,
        currency: 'fake:coin',
      }),
    ).rejects.toThrow('canonical asset');
  });
});
