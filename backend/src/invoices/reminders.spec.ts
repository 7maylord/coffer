import { describe, expect, it } from 'vitest';
import { reminderKind } from './reminders.js';

const now = new Date('2026-12-10T15:00:00Z');
const due = (iso: string) => new Date(iso);

describe('reminderKind', () => {
  it.each([
    ['2026-12-14T00:00:00Z', null], // 4 days out: too early
    ['2026-12-13T23:59:59Z', 'DUE_SOON'], // 3 days out
    ['2026-12-11T00:00:00Z', 'DUE_SOON'],
    ['2026-12-10T00:00:00Z', 'DUE_TODAY'], // earlier the same UTC day still counts as today
    ['2026-12-10T23:59:59Z', 'DUE_TODAY'],
    ['2026-12-04T00:00:00Z', null], // 6 days late: give the customer a week
    ['2026-12-03T00:00:00Z', 'OVERDUE'], // 7 days late
    ['2026-10-01T00:00:00Z', 'OVERDUE'], // long overdue still gets its one reminder
  ] as const)('due %s → %s', (dueDate, kind) => {
    expect(reminderKind(due(dueDate), now)).toBe(kind);
  });
});
