import type { Address, TransferReceipt } from '../vault/vault-chain.js';
import { PayrollError } from './payroll.types.js';

/**
 * ADR-0022: a payroll line is paid only by one finalized, successful tx that the
 * signer sent to the token contract, with exactly one matching Transfer log.
 */
export function verifyPayrollTransfer(
  receipt: TransferReceipt | null,
  finalizedBlock: bigint,
  expected: {
    token: Address;
    from: Address;
    to: Address;
    amountAtomic: string;
  },
): 'verified' | 'pending' {
  if (!receipt || receipt.blockNumber > finalizedBlock) return 'pending';
  const amount = BigInt(expected.amountAtomic);
  const matches = receipt.logs.filter(
    (log) =>
      log.address === expected.token &&
      log.from === expected.from &&
      log.to === expected.to &&
      log.value === amount,
  );
  if (
    receipt.status !== 'success' ||
    receipt.from !== expected.from ||
    receipt.to !== expected.token ||
    matches.length !== 1
  ) {
    throw new PayrollError(
      'PAYROLL_PAYOUT_CONFLICT',
      'Transaction is not the exact approved payroll transfer',
    );
  }
  return 'verified';
}
