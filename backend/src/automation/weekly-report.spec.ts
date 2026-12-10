import { describe, expect, it } from 'vitest';
import { reportDue, weekStartOf } from './weekly-report.js';

describe('weekStartOf / reportDue', () => {
  it('maps every day of a week to its Monday, including Sunday night', () => {
    // 2026-12-07 is a Monday.
    for (const iso of [
      '2026-12-07T00:00:00Z',
      '2026-12-10T12:00:00Z',
      '2026-12-13T23:59:59Z',
    ])
      expect(weekStartOf(new Date(iso)).toISOString()).toBe(
        '2026-12-07T00:00:00.000Z',
      );
    expect(weekStartOf(new Date('2026-12-14T00:00:00Z')).toISOString()).toBe(
      '2026-12-14T00:00:00.000Z',
    );
  });

  // The report is for Monday morning; later in the week it catches up a missed run.
  it('is due from Monday 08:00 UTC onward', () => {
    expect(reportDue(new Date('2026-12-07T07:59:59Z'))).toBe(false);
    expect(reportDue(new Date('2026-12-07T08:00:00Z'))).toBe(true);
    expect(reportDue(new Date('2026-12-10T12:00:00Z'))).toBe(true);
  });
});
