import type { Address } from './vault-chain.js';
import type { PayeeStatus } from './bill-routing.js';

export const VAULT_STORE = Symbol('VAULT_STORE');
export const ADVANCE_TOPIC = 'vault.bill.advance';

export type BillStatus =
  | 'HELD'
  | 'QUEUED'
  | 'BOOKED'
  | 'PROPOSED'
  | 'PAID'
  | 'CANCELLED'
  | 'UNKNOWN';
export type PendingAction = 'BOOK' | 'AUTOPAY' | 'PROPOSE';

export interface BindingRecord {
  organizationId: string;
  chainId: number;
  factoryAddress: Address;
  vaultAddress: Address;
  ownerAddress: Address;
  assetId: string;
  organizationCommitment: string;
  fromBlock: bigint;
  /** Last block whose vault token transfers are in the ledger; null before the opening balance is posted. */
  cashSyncedBlock: bigint | null;
  verifiedAt: Date;
}

export interface PayeeRecord {
  id: string;
  organizationId: string;
  vendorRef: string;
  address: Address;
  pendingAddress: Address | null;
  status: PayeeStatus;
  pinnedAt: Date | null;
}

export interface BillRecord {
  id: string;
  organizationId: string;
  payeeId: string;
  billKey: `0x${string}`;
  payeeAddress: Address;
  assetId: string;
  amountAtomic: string;
  documentSha256: string;
  dueAt: Date | null;
  status: BillStatus;
  routeReasons: string[];
  pendingAction: PendingAction | null;
  pendingTxHash: `0x${string}` | null;
  pendingSentAt: Date | null;
  paidTxHash: string | null;
  paidBy: 'AUTOPAID' | 'APPROVED' | null;
  journalId: string | null;
  createdAt: Date;
}

export class VaultConflictError extends Error {}
export class VaultNotFoundError extends Error {}

export interface VaultStore {
  binding(organizationId: string): Promise<BindingRecord | null>;
  saveBinding(
    input: Omit<BindingRecord, 'cashSyncedBlock'> & {
      actorUserId: string;
      ownerSignature: string;
    },
  ): Promise<BindingRecord>;
  /** Moves the cash-sync cursor forward only. */
  setCashSyncedBlock(organizationId: string, block: bigint): Promise<void>;
  payees(organizationId: string): Promise<PayeeRecord[]>;
  bills(organizationId: string): Promise<BillRecord[]>;
  bill(organizationId: string, billId: string): Promise<BillRecord | null>;
  payee(organizationId: string, payeeId: string): Promise<PayeeRecord | null>;
  /** Pins or holds the payee and creates the bill atomically; replays the same bill for the same key and payload. */
  createBill(input: {
    id: string;
    organizationId: string;
    actorUserId: string;
    vendorRef: string;
    address: Address;
    billKey: `0x${string}`;
    assetId: string;
    amountAtomic: string;
    documentSha256: string;
    dueAt: Date | null;
    idempotencyKey: string;
    requestDigest: string;
  }): Promise<{ bill: BillRecord; replayed: boolean }>;
  /** Owner confirmed a changed address out of band: it becomes the payee's address, first payment needs the owner again. */
  confirmPayeeAddress(input: {
    organizationId: string;
    payeeId: string;
    actorUserId: string;
    note: string;
  }): Promise<PayeeRecord>;
  recordPending(input: {
    organizationId: string;
    billId: string;
    action: PendingAction;
    txHash: `0x${string}`;
    sentAt: Date;
  }): Promise<void>;
  /** Moves the bill on after its pending transaction settled; clears the pending fields. */
  settle(input: {
    organizationId: string;
    billId: string;
    status: BillStatus;
    routeReasons?: string[];
  }): Promise<void>;
  markPaid(input: {
    organizationId: string;
    billId: string;
    paidBy: 'AUTOPAID' | 'APPROVED';
    txHash: string;
    journalId: string;
  }): Promise<void>;
  markUnknown(organizationId: string, billId: string): Promise<void>;
  /** Re-enqueues a bill for the processor (after an owner action or an operator reconcile). */
  requeue(
    organizationId: string,
    billId: string,
    actorUserId: string,
    reason: string,
  ): Promise<void>;
  /** Autopaid or autopay-in-flight amounts for an asset since `since`: what the policy's rolling window has used. */
  autopayCommitted(
    organizationId: string,
    assetId: string,
    since: Date,
  ): Promise<bigint>;
}
