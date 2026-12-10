import { afterEach, describe, expect, it, vi } from 'vitest';
import { parseEnvironment } from '../config/env.js';
import {
  DeepSeekBillReader,
  extractionSchema,
  intakeFlags,
  type IntakeContext,
} from './bill-intake.js';

const now = new Date('2026-12-10T00:00:00Z');
const daysAgo = (days: number) => new Date(now.getTime() - days * 86_400_000);
const address = '0x1111111111111111111111111111111111111111';
const known: IntakeContext = {
  duplicateDocument: false,
  payee: { address },
  recent: [
    { amountAtomic: 100n, createdAt: daysAgo(70) },
    { amountAtomic: 120n, createdAt: daysAgo(100) },
    { amountAtomic: 110n, createdAt: daysAgo(130) },
  ],
};

describe('intakeFlags', () => {
  it('raises nothing for an ordinary bill from a known payee', () => {
    expect(
      intakeFlags({ payeeAddress: address, amountAtomic: 115n }, known, now),
    ).toEqual([]);
  });

  it('flags the same file booked twice', () => {
    expect(
      intakeFlags(
        { payeeAddress: address, amountAtomic: 115n },
        { ...known, duplicateDocument: true },
        now,
      ),
    ).toEqual(['DUPLICATE_DOCUMENT']);
  });

  // A re-sent bill is often a new scan of the same amount: the file hash alone misses it.
  it('flags the same amount to the same payee within 60 days, not after', () => {
    const recent = [{ amountAtomic: 115n, createdAt: daysAgo(59) }];
    expect(
      intakeFlags(
        { payeeAddress: address, amountAtomic: 115n },
        { ...known, recent },
        now,
      ),
    ).toEqual(['POSSIBLE_DUPLICATE']);
    expect(
      intakeFlags(
        { payeeAddress: address, amountAtomic: 115n },
        { ...known, recent: [{ amountAtomic: 115n, createdAt: daysAgo(61) }] },
        now,
      ),
    ).toEqual([]);
  });

  it('flags more than 3x the median, but only with at least 3 bills on record', () => {
    expect(
      intakeFlags({ payeeAddress: address, amountAtomic: 331n }, known, now),
    ).toEqual(['UNUSUAL_AMOUNT']);
    expect(
      intakeFlags({ payeeAddress: address, amountAtomic: 330n }, known, now),
    ).toEqual([]);
    expect(
      intakeFlags(
        { payeeAddress: address, amountAtomic: 10_000n },
        { ...known, recent: known.recent.slice(0, 2) },
        now,
      ),
    ).toEqual([]);
  });

  // The classic invoice fraud: same vendor, new bank details.
  it('flags an address that differs from the pinned one, ignoring letter case', () => {
    const other = '0x2222222222222222222222222222222222222222';
    expect(
      intakeFlags({ payeeAddress: other, amountAtomic: 115n }, known, now),
    ).toEqual(['PAYEE_ADDRESS_CHANGED']);
    expect(
      intakeFlags(
        {
          payeeAddress: address.toUpperCase().replace('0X', '0x'),
          amountAtomic: 115n,
        },
        known,
        now,
      ),
    ).toEqual([]);
  });

  it('flags an unknown vendor and a bill with no address', () => {
    expect(
      intakeFlags(
        { payeeAddress: null, amountAtomic: 1n },
        { duplicateDocument: false, payee: null, recent: [] },
        now,
      ),
    ).toEqual(['NEW_PAYEE', 'ADDRESS_MISSING']);
  });
});

describe('extractionSchema', () => {
  const valid = {
    vendorName: 'Acme',
    payeeAddress: address,
    amount: '12.5',
    dueDate: '2026-12-31',
    invoiceNumber: 'A-1',
  };
  // Model output is untrusted: anything outside the exact shape is refused, not repaired.
  it.each([
    ['an extra field', { ...valid, payNow: true }],
    ['a short address', { ...valid, payeeAddress: '0x1234' }],
    ['a formatted amount', { ...valid, amount: '1,200.00' }],
    ['a negative amount', { ...valid, amount: '-5' }],
    ['a written date', { ...valid, dueDate: 'next Friday' }],
  ])('rejects %s', (_label, output) => {
    expect(extractionSchema.safeParse(output).success).toBe(false);
  });
  it('accepts the exact shape', () => {
    expect(extractionSchema.safeParse(valid).success).toBe(true);
  });
});

describe('DeepSeekBillReader', () => {
  afterEach(() => vi.unstubAllGlobals());

  it('sends the image inline as a data URL, in JSON mode with no thinking', async () => {
    const fetchMock = vi.fn().mockResolvedValue(
      new Response(
        JSON.stringify({
          id: 'c-1',
          choices: [{ finish_reason: 'stop', message: { content: '{"a":1}' } }],
        }),
      ),
    );
    vi.stubGlobal('fetch', fetchMock);
    const reader = new DeepSeekBillReader(
      parseEnvironment({ DEEPSEEK_API_KEY: 'server-only-test-key' }),
    );
    await expect(
      reader.read(Buffer.from('png-bytes'), 'image/png'),
    ).resolves.toEqual({
      id: 'c-1',
      output: { a: 1 },
    });
    const body = JSON.parse(fetchMock.mock.calls[0]![1].body as string);
    expect(body).toMatchObject({
      model: 'deepseek-flash',
      thinking: { type: 'disabled' },
      response_format: { type: 'json_object' },
    });
    expect(body.messages[1]).toEqual({
      role: 'user',
      content: [
        {
          type: 'image_url',
          image_url: {
            url: `data:image/png;base64,${Buffer.from('png-bytes').toString('base64')}`,
          },
        },
      ],
    });
  });
});
