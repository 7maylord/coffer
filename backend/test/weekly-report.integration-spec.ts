import { randomUUID } from 'node:crypto';
import { PrismaClient } from '@prisma/client';
import { generatePrivateKey } from 'viem/accounts';
import { parseEnvironment } from '../src/config/env.js';
import { PrismaAutomationStore } from '../src/automation/prisma-automation.store.js';
import { verifyCfoLog } from '../src/automation/cfo-log.js';
import { WeeklyReportSweep } from '../src/automation/weekly-report.js';

const environment = parseEnvironment({
  DATABASE_URL: process.env.DATABASE_URL,
  CFO_LOG_SIGNING_KEY: generatePrivateKey(),
});
const monday = new Date('2026-12-07T09:00:00Z');

describe('Monday CFO report (Postgres, ADR-0029)', () => {
  const prisma = new PrismaClient({ datasourceUrl: environment.DATABASE_URL });
  const store = new PrismaAutomationStore(environment);
  const sweeps = [
    new WeeklyReportSweep(environment, store),
    new WeeklyReportSweep(environment, store),
  ];
  let organizationId: string;
  let userId: string;

  beforeAll(async () => {
    organizationId = (
      await prisma.organization.create({
        data: { slug: `report-${randomUUID()}`, name: 'Report Fixture' },
      })
    ).id;
    userId = (
      await prisma.user.create({ data: { displayName: 'Report Operator' } })
    ).id;
    await prisma.invoice.create({
      data: {
        organizationId,
        invoiceNumber: `LATE-${randomUUID().slice(0, 8)}`,
        status: 'ISSUED',
        currency: 'mock:celo:usdc',
        // Above 2^53: totals must stay exact.
        totalAmountAtomic: '9007199254740993',
        publicTokenHash: randomUUID().replaceAll('-', ''),
        payeeDestination: 'merchant.test',
        customer: {
          displayName: 'Private Customer Name',
          email: 'private@customer.test',
        },
        lineItems: [
          { description: 'Synthetic', amountAtomic: '9007199254740993' },
        ],
        metadata: {},
        dueDate: new Date('2026-12-01T00:00:00Z'),
        createdByUserId: userId,
      },
    });
  });

  afterAll(async () => {
    const where = { organizationId };
    await prisma.weeklyCfoReport.deleteMany({ where });
    await prisma.invoiceReminder.deleteMany({ where });
    await prisma.invoice.deleteMany({ where });
    await prisma.$transaction(async (tx) => {
      await tx.$queryRawUnsafe(
        "SELECT set_config('coffer.audit_reset', 'on', true)",
      );
      await tx.cfoLogEntry.deleteMany({ where });
      await tx.auditEvent.deleteMany({ where });
    });
    await prisma.organization.delete({ where: { id: organizationId } });
    await prisma.user.delete({ where: { id: userId } });
    await Promise.all([
      ...sweeps.map((s) => s.onModuleDestroy()),
      store.onModuleDestroy(),
      prisma.$disconnect(),
    ]);
  });

  it('writes nothing before Monday 08:00 UTC', async () => {
    await sweeps[0]!.runOnce(new Date('2026-12-07T07:00:00Z'));
    expect(
      await prisma.weeklyCfoReport.count({ where: { organizationId } }),
    ).toBe(0);
  });

  it('writes one signed report per week even when sweeps race, with exact totals and no names', async () => {
    await Promise.all(sweeps.map((sweep) => sweep.runOnce(monday)));
    await sweeps[0]!.runOnce(new Date('2026-12-09T12:00:00Z')); // same week, later: no second report
    const reports = await prisma.weeklyCfoReport.findMany({
      where: { organizationId },
    });
    expect(reports).toHaveLength(1);
    expect(reports[0]!.payload).toMatchObject({
      weekStart: '2026-12-07',
      overdueInvoices: {
        count: 1,
        byAsset: [
          { assetId: 'mock:celo:usdc', amountAtomic: '9007199254740993' },
        ],
      },
    });
    expect(JSON.stringify(reports[0]!.payload)).not.toContain('Private');

    const log = await store.cfoLog(organizationId);
    expect(log.map((entry) => entry.kind)).toEqual(['WEEKLY_REPORT']);
    expect((await verifyCfoLog(log)).ok).toBe(true);
    await expect(
      store.latestWeeklyReport(organizationId),
    ).resolves.toMatchObject({
      weekStart: '2026-12-07',
    });
  }, 120_000); // the sweep covers every business in the shared dev database
});
