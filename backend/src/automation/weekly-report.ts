import { Inject, Injectable, type OnModuleDestroy } from '@nestjs/common';
import { Prisma, PrismaClient } from '@prisma/client';
import { APP_ENVIRONMENT, type AppEnvironment } from '../config/env.js';
import { AUTOMATION_STORE, type AutomationStore } from './automation.types.js';
import { forecastCash } from './cash-forecast.js';
import { appendCfoLog, cfoLogSigner } from './cfo-log.js';

/** ADR-0029: the Monday CFO report. Deterministic; holds numbers and counts, never names. */
const DAY_MS = 86_400_000;
const HOUR_MS = 3_600_000;

/** Monday 00:00 UTC of the week containing `now`. */
export function weekStartOf(now: Date): Date {
  const today = Math.floor(now.getTime() / DAY_MS) * DAY_MS;
  const sinceMonday = (new Date(today).getUTCDay() + 6) % 7;
  return new Date(today - sinceMonday * DAY_MS);
}

/** Reports are due from Monday 08:00 UTC; a sweep later in the week catches up a missed one. */
export const reportDue = (now: Date) =>
  now.getTime() >= weekStartOf(now).getTime() + 8 * HOUR_MS;

@Injectable()
export class WeeklyReportSweep implements OnModuleDestroy {
  private readonly prisma: PrismaClient;
  private timer?: NodeJS.Timeout;
  private running?: Promise<unknown>;

  constructor(
    @Inject(APP_ENVIRONMENT) private readonly environment: AppEnvironment,
    @Inject(AUTOMATION_STORE)
    private readonly store: Pick<AutomationStore, 'forecastItems'>,
  ) {
    this.prisma = new PrismaClient({
      datasourceUrl: environment.DATABASE_URL,
      log: [],
      errorFormat: 'minimal',
    });
  }

  start(): void {
    const tick = () => {
      this.running ??= this.runOnce()
        .catch(() => undefined)
        .finally(() => (this.running = undefined));
    };
    tick();
    this.timer ??= setInterval(tick, HOUR_MS);
  }

  /** Writes this week's report for every business that lacks one. Returns how many were written. */
  async runOnce(now = new Date()): Promise<number> {
    if (!reportDue(now)) return 0;
    const weekStart = weekStartOf(now);
    // ponytail: every business each hour; page through them past a few hundred.
    const organizations = await this.prisma.organization.findMany({
      where: { weeklyCfoReports: { none: { weekStart } } },
      select: { id: true },
    });
    let written = 0;
    for (const { id } of organizations) {
      try {
        if (await this.writeReport(id, weekStart, now)) written += 1;
      } catch {
        // This business is retried next hour.
      }
    }
    return written;
  }

  private async writeReport(
    organizationId: string,
    weekStart: Date,
    now: Date,
  ) {
    const today = new Date(Math.floor(now.getTime() / DAY_MS) * DAY_MS);
    const { invoices, bills, cash } =
      await this.store.forecastItems(organizationId);
    const overdue = invoices.filter(
      (invoice) => invoice.dueAt && invoice.dueAt < today,
    );
    const overdueByAsset = new Map<string, bigint>();
    for (const invoice of overdue)
      overdueByAsset.set(
        invoice.assetId,
        (overdueByAsset.get(invoice.assetId) ?? 0n) + invoice.amountAtomic,
      );
    const [billsWaitingOnOwner, remindersLastWeek] = await Promise.all([
      this.prisma.vendorBill.count({
        where: { organizationId, status: { in: ['HELD', 'PROPOSED'] } },
      }),
      this.prisma.invoiceReminder.count({
        where: {
          organizationId,
          sentAt: {
            gte: new Date(weekStart.getTime() - 7 * DAY_MS),
            lt: weekStart,
          },
        },
      }),
    ]);
    const forecast = forecastCash(now, invoices, bills, 7, cash);
    const payload = {
      weekStart: weekStart.toISOString().slice(0, 10),
      forecast: { ...forecast, invoiceIds: undefined, billIds: undefined },
      overdueInvoices: {
        count: overdue.length,
        byAsset: [...overdueByAsset.entries()]
          .sort(([a], [b]) => (a < b ? -1 : 1))
          .map(([assetId, amountAtomic]) => ({
            assetId,
            amountAtomic: amountAtomic.toString(),
          })),
      },
      billsWaitingOnOwner,
      remindersLastWeek,
    };
    // Drop undefined keys so the stored JSON is exactly what gets hashed.
    const json = JSON.parse(JSON.stringify(payload)) as Prisma.InputJsonValue;
    return this.prisma.$transaction(async (tx) => {
      // The unique (organizationId, weekStart) row is the claim: a racing sweep writes nothing.
      const created = await tx.weeklyCfoReport.createMany({
        data: [{ organizationId, weekStart, payload: json }],
        skipDuplicates: true,
      });
      if (!created.count) return false;
      await appendCfoLog(
        tx,
        cfoLogSigner(this.environment.CFO_LOG_SIGNING_KEY),
        {
          organizationId,
          kind: 'WEEKLY_REPORT',
          entityId: payload.weekStart,
          payload: json,
        },
      );
      return true;
    });
  }

  async onModuleDestroy() {
    if (this.timer) clearInterval(this.timer);
    await this.running;
    await this.prisma.$disconnect();
  }
}
