import { randomUUID } from 'node:crypto';
import { PrismaClient, type InvoiceStatus } from '@prisma/client';
import { parseEnvironment } from '../src/config/env.js';
import {
  ReminderSweep,
  type ReminderSender,
} from '../src/invoices/reminders.js';

const environment = parseEnvironment({
  DATABASE_URL: process.env.DATABASE_URL,
});
const now = new Date('2026-12-10T09:00:00Z');
const day = 86_400_000;

describe('invoice reminders (Postgres, ADR-0029)', () => {
  const prisma = new PrismaClient({ datasourceUrl: environment.DATABASE_URL });
  const sent: string[] = [];
  const sender: ReminderSender = {
    channel: 'test',
    send: async (reminder) => {
      sent.push(`${reminder.invoiceNumber}:${reminder.kind}`);
    },
  };
  const sweeps = [
    new ReminderSweep(environment, sender),
    new ReminderSweep(environment, sender),
  ];
  let organizationId: string;
  let userId: string;

  async function invoice(
    number: string,
    status: InvoiceStatus,
    dueInDays: number,
    email: string | null,
  ) {
    return prisma.invoice.create({
      data: {
        organizationId,
        invoiceNumber: `${number}-${randomUUID().slice(0, 8)}`,
        status,
        currency: 'mock:celo:usdc',
        totalAmountAtomic: 1_000_000,
        publicTokenHash: randomUUID().replaceAll('-', ''),
        payeeDestination: 'merchant.test',
        customer: email
          ? { displayName: 'Customer', email }
          : { displayName: 'Customer' },
        lineItems: [{ description: 'Synthetic', amountAtomic: '1000000' }],
        metadata: {},
        dueDate: new Date(now.getTime() + dueInDays * day),
        createdByUserId: userId,
      },
    });
  }

  beforeAll(async () => {
    organizationId = (
      await prisma.organization.create({
        data: { slug: `remind-${randomUUID()}`, name: 'Reminder Fixture' },
      })
    ).id;
    userId = (
      await prisma.user.create({ data: { displayName: 'Reminder Operator' } })
    ).id;
  });

  afterAll(async () => {
    await prisma.invoiceReminder.deleteMany({ where: { organizationId } });
    await prisma.invoice.deleteMany({ where: { organizationId } });
    await prisma.$transaction(async (tx) => {
      await tx.$queryRawUnsafe(
        "SELECT set_config('coffer.audit_reset', 'on', true)",
      );
      await tx.auditEvent.deleteMany({ where: { organizationId } });
    });
    await prisma.organization.delete({ where: { id: organizationId } });
    await prisma.user.delete({ where: { id: userId } });
    await Promise.all([
      ...sweeps.map((s) => s.onModuleDestroy()),
      prisma.$disconnect(),
    ]);
  });

  it('reminds each due invoice once, even when two sweeps race', async () => {
    const soon = await invoice('SOON', 'ISSUED', 2, 'ap@a.test');
    const late = await invoice('LATE', 'ISSUED', -8, 'ap@b.test');
    // None of these may be reminded: paid, voided, still a draft, no email, or not due yet.
    await invoice('PAID', 'PAID', 0, 'ap@c.test');
    await invoice('VOID', 'VOID', 0, 'ap@d.test');
    await invoice('DRAFT', 'DRAFT', 0, 'ap@e.test');
    await invoice('NOMAIL', 'ISSUED', 0, null);
    await invoice('LATER', 'ISSUED', 10, 'ap@f.test');

    await Promise.all(sweeps.map((sweep) => sweep.runOnce(now)));
    await sweeps[0]!.runOnce(now);

    const rows = await prisma.invoiceReminder.findMany({
      where: { organizationId },
      orderBy: { kind: 'asc' },
    });
    expect(
      rows.map((row) => [
        row.invoiceId,
        row.kind,
        row.recipientEmail,
        row.channel,
      ]),
    ).toEqual([
      [soon.id, 'DUE_SOON', 'ap@a.test', 'test'],
      [late.id, 'OVERDUE', 'ap@b.test', 'test'],
    ]);
    const ours = sent.filter((line) =>
      /^(SOON|LATE|PAID|VOID|DRAFT|NOMAIL|LATER)-/.test(line),
    );
    expect(ours.sort()).toEqual(
      [
        `${late.invoiceNumber}:OVERDUE`,
        `${soon.invoiceNumber}:DUE_SOON`,
      ].sort(),
    );
  });

  it('sends the next kind when the due date arrives, but never repeats one', async () => {
    const due = await invoice('ROLL', 'ISSUED', 1, 'ap@g.test');
    await sweeps[0]!.runOnce(now);
    await sweeps[0]!.runOnce(new Date(now.getTime() + day));
    await sweeps[0]!.runOnce(new Date(now.getTime() + day + 3_600_000));
    const kinds = (
      await prisma.invoiceReminder.findMany({
        where: { invoiceId: due.id },
        orderBy: { sentAt: 'asc' },
      })
    ).map((row) => row.kind);
    expect(kinds).toEqual(['DUE_SOON', 'DUE_TODAY']);
  });
});
