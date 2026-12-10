import { Inject, Injectable, type OnModuleDestroy } from '@nestjs/common';
import { PrismaClient, type InvoiceReminderKind } from '@prisma/client';
import { APP_ENVIRONMENT, type AppEnvironment } from '../config/env.js';

/** ADR-0029: deterministic invoice reminders. No model, and no real email until a provider is approved. */
export const REMINDER_SENDER = Symbol('REMINDER_SENDER');

export interface ReminderSender {
  /** Delivery channel recorded on the reminder row. */
  readonly channel: string;
  send(reminder: {
    recipientEmail: string;
    invoiceNumber: string;
    kind: InvoiceReminderKind;
    dueDate: Date;
  }): Promise<void>;
}

/** Records the reminder and sends nothing. */
export class MockReminderSender implements ReminderSender {
  readonly channel = 'mock';
  send() {
    return Promise.resolve();
  }
}

const DAY_MS = 86_400_000;

/** Which reminder, if any, an invoice due on `dueDate` needs today (UTC days). */
export function reminderKind(
  dueDate: Date,
  now: Date,
): InvoiceReminderKind | null {
  const today = Math.floor(now.getTime() / DAY_MS);
  const due = Math.floor(dueDate.getTime() / DAY_MS);
  if (due === today) return 'DUE_TODAY';
  if (due > today && due - today <= 3) return 'DUE_SOON';
  if (today - due >= 7) return 'OVERDUE';
  return null;
}

const HOUR_MS = 3_600_000;

@Injectable()
export class ReminderSweep implements OnModuleDestroy {
  private readonly prisma: PrismaClient;
  private timer?: NodeJS.Timeout;
  private running?: Promise<unknown>;

  constructor(
    @Inject(APP_ENVIRONMENT) environment: AppEnvironment,
    @Inject(REMINDER_SENDER) private readonly sender: ReminderSender,
  ) {
    this.prisma = new PrismaClient({
      datasourceUrl: environment.DATABASE_URL,
      log: [],
      errorFormat: 'minimal',
    });
  }

  start(): void {
    const tick = () => {
      // One sweep at a time; a failed sweep is retried next hour.
      this.running ??= this.runOnce()
        .catch(() => undefined)
        .finally(() => (this.running = undefined));
    };
    tick();
    this.timer ??= setInterval(tick, HOUR_MS);
  }

  /** Records and sends each reminder that is due. Returns how many were recorded. */
  async runOnce(now = new Date()): Promise<number> {
    // ponytail: every issued invoice due within 4 days or overdue, across businesses; page past a few thousand.
    const invoices = await this.prisma.invoice.findMany({
      where: {
        status: 'ISSUED',
        dueDate: { lt: new Date(now.getTime() + 4 * DAY_MS) },
      },
      select: {
        id: true,
        organizationId: true,
        invoiceNumber: true,
        dueDate: true,
        customer: true,
      },
    });
    let recorded = 0;
    for (const invoice of invoices) {
      const kind = reminderKind(invoice.dueDate, now);
      const email = (invoice.customer as { email?: unknown } | null)?.email;
      if (!kind || typeof email !== 'string' || !email) continue;
      // The unique (invoiceId, kind) row is the claim: only the sweep that inserts it sends.
      const claimed = await this.prisma.invoiceReminder.createMany({
        data: [
          {
            organizationId: invoice.organizationId,
            invoiceId: invoice.id,
            kind,
            recipientEmail: email,
            channel: this.sender.channel,
            sentAt: now,
          },
        ],
        skipDuplicates: true,
      });
      if (!claimed.count) continue;
      // At most once: a failed send is not retried, so a customer is never reminded twice.
      await this.sender
        .send({
          recipientEmail: email,
          invoiceNumber: invoice.invoiceNumber,
          kind,
          dueDate: invoice.dueDate,
        })
        .catch(() => undefined);
      recorded += 1;
    }
    return recorded;
  }

  async onModuleDestroy() {
    if (this.timer) clearInterval(this.timer);
    await this.running;
    await this.prisma.$disconnect();
  }
}
