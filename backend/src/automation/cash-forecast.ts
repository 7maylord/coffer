/** ADR-0027: deterministic 7-day cash forecast from due dates. No model: arithmetic only. */
export type ForecastItem = {
  id: string;
  assetId: string;
  amountAtomic: bigint;
  dueAt: Date | null;
};

export type CashForecast = {
  from: string; // UTC date of day 0
  days: number;
  assets: {
    assetId: string;
    days: {
      date: string;
      inflowAtomic: string;
      outflowAtomic: string;
      netAtomic: string;
    }[];
    inflowAtomic: string;
    outflowAtomic: string;
    netAtomic: string;
    /** Unpaid bills with no due date: owed, but not placed on a day. */
    undatedOutflowAtomic: string;
  }[];
  invoiceIds: string[];
  billIds: string[];
};

const DAY_MS = 86_400_000;

/**
 * Invoices are inflows and bills outflows on their UTC due day. Overdue items count on
 * day 0; items due after the window are left out. Callers pass only unpaid items.
 */
export function forecastCash(
  now: Date,
  invoices: ForecastItem[],
  bills: ForecastItem[],
  days = 7,
): CashForecast {
  const start = Math.floor(now.getTime() / DAY_MS) * DAY_MS;
  const day = (dueAt: Date) =>
    Math.max(0, Math.floor((dueAt.getTime() - start) / DAY_MS));
  const totals = new Map<
    string,
    { inflow: bigint[]; outflow: bigint[]; undated: bigint }
  >();
  const forAsset = (assetId: string) => {
    let entry = totals.get(assetId);
    if (!entry) {
      entry = {
        inflow: Array.from({ length: days }, () => 0n),
        outflow: Array.from({ length: days }, () => 0n),
        undated: 0n,
      };
      totals.set(assetId, entry);
    }
    return entry;
  };
  const invoiceIds: string[] = [];
  const billIds: string[] = [];
  for (const invoice of invoices) {
    if (!invoice.dueAt || day(invoice.dueAt) >= days) continue;
    forAsset(invoice.assetId).inflow[day(invoice.dueAt)]! +=
      invoice.amountAtomic;
    invoiceIds.push(invoice.id);
  }
  for (const bill of bills) {
    if (!bill.dueAt) forAsset(bill.assetId).undated += bill.amountAtomic;
    else if (day(bill.dueAt) < days)
      forAsset(bill.assetId).outflow[day(bill.dueAt)]! += bill.amountAtomic;
    else continue;
    billIds.push(bill.id);
  }
  const sum = (values: bigint[]) => values.reduce((a, b) => a + b, 0n);
  return {
    from: new Date(start).toISOString().slice(0, 10),
    days,
    assets: [...totals.entries()]
      .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
      .map(([assetId, { inflow, outflow, undated }]) => ({
        assetId,
        days: inflow.map((value, index) => ({
          date: new Date(start + index * DAY_MS).toISOString().slice(0, 10),
          inflowAtomic: value.toString(),
          outflowAtomic: outflow[index]!.toString(),
          netAtomic: (value - outflow[index]!).toString(),
        })),
        inflowAtomic: sum(inflow).toString(),
        outflowAtomic: sum(outflow).toString(),
        netAtomic: (sum(inflow) - sum(outflow)).toString(),
        undatedOutflowAtomic: undated.toString(),
      })),
    invoiceIds: invoiceIds.sort(),
    billIds: billIds.sort(),
  };
}
