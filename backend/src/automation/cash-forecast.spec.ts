import { describe, expect, it } from 'vitest';
import { forecastCash, type ForecastItem } from './cash-forecast.js';

const USDC = 'celo:usdc';
const now = new Date('2026-12-10T15:30:00Z');
const at = (iso: string) => new Date(iso);
const item = (
  id: string,
  amountAtomic: bigint,
  dueAt: Date | null,
  assetId = USDC,
): ForecastItem => ({ id, assetId, amountAtomic, dueAt });

describe('forecastCash', () => {
  it('puts each item on its UTC due day and nets in exact integer units', () => {
    const forecast = forecastCash(
      now,
      // Larger than 2^53: float math would lose the last digits.
      [item('inv-1', 9_007_199_254_740_993n, at('2026-12-12T23:59:59Z'))],
      [item('bill-1', 1n, at('2026-12-12T00:00:00Z'))],
    );
    expect(forecast.from).toBe('2026-12-10');
    const [usdc] = forecast.assets;
    expect(usdc!.days[2]).toEqual({
      date: '2026-12-12',
      inflowAtomic: '9007199254740993',
      outflowAtomic: '1',
      netAtomic: '9007199254740992',
      closingAtomic: null,
    });
    expect(usdc!.days).toHaveLength(7);
  });

  // Overdue money is the most urgent, so it must not vanish from the forecast.
  it('counts overdue items today and leaves out items after the window', () => {
    const forecast = forecastCash(
      now,
      [
        item('late', 5n, at('2026-11-01T00:00:00Z')),
        item('far', 7n, at('2026-12-17T00:00:00Z')),
      ],
      [item('last-day', 3n, at('2026-12-16T23:59:59Z'))],
    );
    const [usdc] = forecast.assets;
    expect(usdc!.days[0]!.inflowAtomic).toBe('5');
    expect(usdc!.days[6]!.outflowAtomic).toBe('3');
    expect(usdc!.inflowAtomic).toBe('5');
    expect(forecast.invoiceIds).toEqual(['late']);
  });

  it('keeps undated bills as owed without placing them on a day', () => {
    const [usdc] = forecastCash(now, [], [item('undated', 4n, null)]).assets;
    expect(usdc!.outflowAtomic).toBe('0');
    expect(usdc!.undatedOutflowAtomic).toBe('4');
  });

  it('never adds amounts of different assets together', () => {
    const forecast = forecastCash(
      now,
      [item('a', 1n, now, 'celo:usdc'), item('b', 2n, now, 'mock:base:usdc')],
      [],
    );
    expect(
      forecast.assets.map((asset) => [asset.assetId, asset.inflowAtomic]),
    ).toEqual([
      ['celo:usdc', '1'],
      ['mock:base:usdc', '2'],
    ]);
  });

  // ADR-0030: the CFO re-plans around the reserve, so the forecast must say
  // which day the balance would start eating into it.
  it('carries the opening balance day to day and finds the first day below the floor', () => {
    const [usdc] = forecastCash(
      now,
      [item('in', 50n, at('2026-12-14T00:00:00Z'))],
      [
        item('rent', 30n, at('2026-12-11T00:00:00Z')),
        item('tax', 40n, at('2026-12-12T00:00:00Z')),
      ],
      7,
      [{ assetId: USDC, openingAtomic: 100n, floorAtomic: 60n }],
    ).assets;
    expect(usdc!.days.map((d) => d.closingAtomic)).toEqual([
      '100',
      '70',
      '30',
      '30',
      '80',
      '80',
      '80',
    ]);
    // Day 1 closes at 70 (still above 60); day 2 at 30 is the first breach.
    expect(usdc!.floorBreachDate).toBe('2026-12-12');
  });

  it('reports no breach without a floor, and shows a cash position with no items', () => {
    const [usdc] = forecastCash(now, [], [], 7, [
      { assetId: USDC, openingAtomic: 5n, floorAtomic: 0n },
    ]).assets;
    expect(usdc).toMatchObject({
      openingAtomic: '5',
      floorAtomic: '0',
      floorBreachDate: null,
    });
    expect(usdc!.days[6]!.closingAtomic).toBe('5');
  });
});
