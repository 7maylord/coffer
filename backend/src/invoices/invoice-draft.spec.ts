import { describe, expect, it } from 'vitest';
import { toInvoiceDraft } from './invoice-draft.js';

const valid = {
  customer: { displayName: 'Bolu Foods', email: 'ap@bolu.test' },
  lineItems: [
    { description: 'Catering', amount: '1200.5' },
    { description: 'Delivery', amount: '0.000001' },
  ],
  dueDate: '2026-12-31',
};

describe('toInvoiceDraft', () => {
  it('converts amounts to exact atomic units', () => {
    expect(toInvoiceDraft(valid, 6)).toEqual({
      customer: { displayName: 'Bolu Foods', email: 'ap@bolu.test' },
      lineItems: [
        { description: 'Catering', amountAtomic: '1200500000' },
        { description: 'Delivery', amountAtomic: '1' },
      ],
      dueDate: '2026-12-31T00:00:00.000Z',
    });
  });

  it('drops a null email so the existing create route accepts the draft', () => {
    expect(
      toInvoiceDraft(
        { ...valid, customer: { displayName: 'X', email: null } },
        6,
      )?.customer,
    ).toEqual({ displayName: 'X' });
  });

  // Model output is untrusted: a draft that would bill the wrong amount is refused, not rounded.
  it.each([
    [
      'more decimals than the currency',
      { ...valid, lineItems: [{ description: 'a', amount: '1.0000001' }] },
    ],
    [
      'a formatted amount',
      { ...valid, lineItems: [{ description: 'a', amount: '1,200' }] },
    ],
    [
      'a zero line',
      { ...valid, lineItems: [{ description: 'a', amount: '0' }] },
    ],
    ['an extra key', { ...valid, issueNow: true }],
    ['no lines', { ...valid, lineItems: [] }],
    [
      'more than 20 lines',
      {
        ...valid,
        lineItems: Array.from({ length: 21 }, () => ({
          description: 'a',
          amount: '1',
        })),
      },
    ],
  ])('refuses %s', (_label, output) => {
    expect(toInvoiceDraft(output, 6)).toBeNull();
  });
});
