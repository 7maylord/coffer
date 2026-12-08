// Pure, deterministic rules for vendor bills paid from a CofferPayVault. No I/O here: the processor reads the
// chain and the database, then asks these functions what is allowed. The contract re-checks payee and caps on
// every payment, so these rules can only make Coffer more careful than the chain, never less.

export type PayeeStatus =
  | 'PENDING_FIRST_APPROVAL'
  | 'PINNED'
  | 'ADDRESS_CHANGED_HOLD';

export type IntakeDecision =
  | { kind: 'NEW_PAYEE'; billStatus: 'QUEUED' }
  | { kind: 'MATCH'; billStatus: 'QUEUED' }
  | { kind: 'ADDRESS_CHANGED'; billStatus: 'HELD' }
  | { kind: 'PAYEE_ON_HOLD'; billStatus: 'HELD' };

/**
 * A new bill names a vendor and a payout address. A changed address is a stop, not a warning: "we have new bank
 * details" is the classic invoice fraud, so the bill is held until the owner confirms the change out of band.
 */
export function classifyIntake(
  existing: { status: PayeeStatus; address: string } | null,
  address: string,
): IntakeDecision {
  if (!existing) return { kind: 'NEW_PAYEE', billStatus: 'QUEUED' };
  if (existing.status === 'ADDRESS_CHANGED_HOLD')
    return { kind: 'PAYEE_ON_HOLD', billStatus: 'HELD' };
  if (existing.address !== address)
    return { kind: 'ADDRESS_CHANGED', billStatus: 'HELD' };
  return { kind: 'MATCH', billStatus: 'QUEUED' };
}

export type RouteReason =
  | 'FIRST_PAYMENT_NEEDS_OWNER'
  | 'PAYEE_NOT_ALLOWED_ONCHAIN'
  | 'OVER_PER_BILL_CAP'
  | 'OVER_WEEK_CAP'
  | 'SCREENING_SANCTIONED'
  | 'SCREENING_COUNTERPARTY'
  | `POLICY_${string}`;

/** ADR-0026: STOP is a direct sanctions hit on the payee; HOLD means it dealt with a sanctioned address. */
export type Screening = 'CLEAR' | 'STOP' | 'HOLD';

export interface RouteInput {
  payee: { status: PayeeStatus; address: string };
  bill: { payeeAddress: string; amountAtomic: bigint };
  policy: { outcome: string; reasonCodes: readonly string[] };
  vault: {
    payeeAllowed: boolean;
    perBillCap: bigint;
    weekCap: bigint;
    spent: bigint;
    weekStart: bigint; // unix seconds
  };
  nowSeconds: bigint;
  screening: Screening;
}

export type Route =
  | { action: 'HOLD'; reasons: RouteReason[] }
  | { action: 'AUTOPAY'; reasons: [] }
  | { action: 'PROPOSE'; reasons: RouteReason[] };

const WEEK = 7n * 24n * 60n * 60n;

/** Decide whether the agent may pay a booked bill itself, or must ask the owner. */
export function routeBill(input: RouteInput): Route {
  if (
    input.payee.status === 'ADDRESS_CHANGED_HOLD' ||
    input.payee.address !== input.bill.payeeAddress
  )
    return { action: 'HOLD', reasons: [] };
  if (input.screening === 'STOP')
    return { action: 'HOLD', reasons: ['SCREENING_SANCTIONED'] };

  const reasons: RouteReason[] = [];
  if (input.screening === 'HOLD') reasons.push('SCREENING_COUNTERPARTY');
  if (input.payee.status === 'PENDING_FIRST_APPROVAL')
    reasons.push('FIRST_PAYMENT_NEEDS_OWNER');
  if (input.policy.outcome !== 'ALLOW')
    for (const code of input.policy.reasonCodes) reasons.push(`POLICY_${code}`);
  if (input.policy.outcome !== 'ALLOW' && input.policy.reasonCodes.length === 0)
    reasons.push('POLICY_NOT_ALLOWED');
  if (!input.vault.payeeAllowed) reasons.push('PAYEE_NOT_ALLOWED_ONCHAIN');
  const amount = input.bill.amountAtomic;
  if (amount > input.vault.perBillCap) reasons.push('OVER_PER_BILL_CAP');
  // Mirror the contract's fixed window so we don't spend gas on an autopay that must revert.
  const spent =
    input.nowSeconds >= input.vault.weekStart + WEEK ? 0n : input.vault.spent;
  if (spent + amount > input.vault.weekCap) reasons.push('OVER_WEEK_CAP');

  return reasons.length > 0
    ? { action: 'PROPOSE', reasons }
    : { action: 'AUTOPAY', reasons: [] };
}
