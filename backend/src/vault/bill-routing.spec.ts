import { describe, expect, it } from 'vitest';
import { classifyIntake, routeBill, type RouteInput } from './bill-routing.js';

const supplier = `0x${'a'.repeat(40)}`;
const attacker = `0x${'b'.repeat(40)}`;
const now = 1_800_000_000n;

function input(overrides: Partial<RouteInput> = {}): RouteInput {
  return {
    payee: { status: 'PINNED', address: supplier },
    bill: { payeeAddress: supplier, amountAtomic: 40_000_000n },
    policy: { outcome: 'ALLOW', reasonCodes: [] },
    vault: {
      payeeAllowed: true,
      perBillCap: 100_000_000n,
      weekCap: 250_000_000n,
      spent: 0n,
      weekStart: now - 60n,
    },
    nowSeconds: now,
    screening: 'CLEAR',
    ...overrides,
  };
}

describe('classifyIntake: invoice-fraud stop', () => {
  it('queues the first bill from a new vendor (it still needs the owner to pay it)', () => {
    expect(classifyIntake(null, supplier).billStatus).toBe('QUEUED');
  });

  it('holds a bill whose payout address differs from the pinned one', () => {
    expect(
      classifyIntake({ status: 'PINNED', address: supplier }, attacker),
    ).toEqual({ kind: 'ADDRESS_CHANGED', billStatus: 'HELD' });
  });

  it('keeps holding every bill for a vendor while its address change is unconfirmed, even at the old address', () => {
    expect(
      classifyIntake(
        { status: 'ADDRESS_CHANGED_HOLD', address: supplier },
        supplier,
      ).billStatus,
    ).toBe('HELD');
  });
});

describe('routeBill: when the agent may pay by itself', () => {
  it('autopays a pinned, on-chain-approved supplier inside policy and both caps', () => {
    expect(routeBill(input())).toEqual({ action: 'AUTOPAY', reasons: [] });
  });

  it('never autopays the first payment to a supplier: a human approves it', () => {
    const route = routeBill(
      input({ payee: { status: 'PENDING_FIRST_APPROVAL', address: supplier } }),
    );
    expect(route).toEqual({
      action: 'PROPOSE',
      reasons: ['FIRST_PAYMENT_NEEDS_OWNER'],
    });
  });

  it('holds instead of paying when the bill address no longer matches the pinned payee', () => {
    const route = routeBill(
      input({ bill: { payeeAddress: attacker, amountAtomic: 1n } }),
    );
    expect(route.action).toBe('HOLD');
  });

  it('proposes when Coffer policy does not allow, carrying the policy reasons to the owner', () => {
    const route = routeBill(
      input({
        policy: {
          outcome: 'DENY',
          reasonCodes: ['ORGANIZATION_FROZEN', 'POLICY_EXPIRED'],
        },
      }),
    );
    expect(route).toEqual({
      action: 'PROPOSE',
      reasons: ['POLICY_ORGANIZATION_FROZEN', 'POLICY_POLICY_EXPIRED'],
    });
  });

  it('proposes when policy requires approval, even with no explicit reason', () => {
    const route = routeBill(
      input({ policy: { outcome: 'REQUIRES_APPROVAL', reasonCodes: [] } }),
    );
    expect(route.reasons).toEqual(['POLICY_NOT_ALLOWED']);
  });

  it('proposes when the owner has not allowed the payee on-chain (the contract would revert)', () => {
    const route = routeBill(
      input({ vault: { ...input().vault, payeeAllowed: false } }),
    );
    expect(route.reasons).toEqual(['PAYEE_NOT_ALLOWED_ONCHAIN']);
  });

  it('proposes above the per-bill cap', () => {
    const route = routeBill(
      input({ bill: { payeeAddress: supplier, amountAtomic: 100_000_001n } }),
    );
    expect(route.reasons).toEqual(['OVER_PER_BILL_CAP']);
  });

  it('proposes when this bill would push the week over its cap', () => {
    const route = routeBill(
      input({ vault: { ...input().vault, spent: 220_000_000n } }),
    );
    expect(route.reasons).toEqual(['OVER_WEEK_CAP']);
  });

  it('treats spend as reset once the contract window has passed, exactly like the contract', () => {
    const route = routeBill(
      input({
        vault: {
          ...input().vault,
          spent: 250_000_000n,
          weekStart: now - 7n * 24n * 3600n,
        },
      }),
    );
    expect(route.action).toBe('AUTOPAY');
  });
});

describe('routeBill: sanctions screening (ADR-0026)', () => {
  it('holds a bill to a sanctioned payee even when every other rule would autopay it', () => {
    // The agent must never send Coffer's money to a sanctioned address, and the owner must look first.
    expect(routeBill(input({ screening: 'STOP' }))).toEqual({
      action: 'HOLD',
      reasons: ['SCREENING_SANCTIONED'],
    });
  });

  it('sends a payee who dealt with a sanctioned address to the owner instead of autopaying', () => {
    expect(routeBill(input({ screening: 'HOLD' }))).toEqual({
      action: 'PROPOSE',
      reasons: ['SCREENING_COUNTERPARTY'],
    });
  });

  it('keeps the address-change hold ahead of a counterparty finding', () => {
    expect(
      routeBill(
        input({
          screening: 'HOLD',
          payee: { status: 'ADDRESS_CHANGED_HOLD', address: supplier },
        }),
      ).action,
    ).toBe('HOLD');
  });
});
