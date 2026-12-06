import { verifyPayrollTransfer } from './payroll-transfer.js';
import type { TransferReceipt } from '../vault/vault-chain.js';

const token = `0x${'7'.repeat(40)}` as const;
const signer = `0x${'a'.repeat(40)}` as const;
const employee = `0x${'e'.repeat(40)}` as const;
const expected = { token, from: signer, to: employee, amountAtomic: '1000000' };

function receipt(overrides: Partial<TransferReceipt> = {}): TransferReceipt {
  return {
    status: 'success',
    blockNumber: 100n,
    from: signer,
    to: token,
    logs: [{ address: token, from: signer, to: employee, value: 1_000_000n }],
    ...overrides,
  };
}

describe('verifyPayrollTransfer', () => {
  it('accepts exactly one finalized matching transfer from the signer', () => {
    expect(verifyPayrollTransfer(receipt(), 100n, expected)).toBe('verified');
  });

  it('stays pending until the transaction is mined and finalized', () => {
    // A reorg could drop an unfinalized transfer, so it must not settle payroll yet.
    expect(verifyPayrollTransfer(null, 100n, expected)).toBe('pending');
    expect(verifyPayrollTransfer(receipt(), 99n, expected)).toBe('pending');
  });

  it.each([
    // A failed transfer moved no money.
    ['reverted', receipt({ status: 'reverted' })],
    // Someone else's transfer cannot be claimed as the employer's payout.
    ['other sender', receipt({ from: `0x${'b'.repeat(40)}` })],
    // A call to another contract that merely emits a lookalike event is not a token transfer.
    ['other target', receipt({ to: `0x${'c'.repeat(40)}` })],
    // Paying the wrong person must not mark this employee paid.
    [
      'wrong recipient',
      receipt({
        logs: [{ address: token, from: signer, to: signer, value: 1_000_000n }],
      }),
    ],
    // Underpaying must not settle the line.
    [
      'wrong amount',
      receipt({
        logs: [{ address: token, from: signer, to: employee, value: 999_999n }],
      }),
    ],
    // A worthless token with the same event shape is not the payroll asset.
    [
      'wrong token',
      receipt({
        logs: [
          {
            address: `0x${'d'.repeat(40)}`,
            from: signer,
            to: employee,
            value: 1_000_000n,
          },
        ],
      }),
    ],
    // One tx paying the same line twice is ambiguous; reject it rather than guess.
    [
      'two matching logs',
      receipt({
        logs: [
          { address: token, from: signer, to: employee, value: 1_000_000n },
          { address: token, from: signer, to: employee, value: 1_000_000n },
        ],
      }),
    ],
  ])('rejects %s', (_name, value) => {
    expect(() => verifyPayrollTransfer(value, 100n, expected)).toThrow();
  });
});
