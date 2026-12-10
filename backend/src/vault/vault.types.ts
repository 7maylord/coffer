import type { IntakeContext } from './bill-intake.js';
import type { Address } from './vault-chain.js';
import type { PayeeStatus } from './bill-routing.js';

export const VAULT_STORE = Symbol('VAULT_STORE');
export const ADVANCE_TOPIC = 'vault.bill.advance';
export const INVOICE_ADVANCE_TOPIC = 'vault.invoice.advance';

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
  /** ADR-0026: open sanctions findings for the current address; listed by `payees` only. */
  screening?: PayeeFinding[];
}

export interface PayeeFinding {
  level: 'STOP' | 'HOLD';
  source: 'SANCTIONS_ORACLE' | 'USDC_BLACKLIST' | 'DENY_LIST';
  counterparty: Address | null;
  txHash: string | null;
  createdAt: Date;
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

export type VaultInvoiceStatus =
  | 'BOOKING'
  | 'OPEN'
  | 'PAID'
  | 'CANCELLED'
  | 'UNKNOWN';
export type InvoicePendingAction = 'BOOK_INVOICE' | 'CANCEL_INVOICE';

export interface VaultInvoiceRecord {
  id: string;
  organizationId: string;
  invoiceId: string;
  invoiceKey: `0x${string}`;
  docHash: `0x${string}`;
  vaultAddress: Address;
  amountAtomic: string;
  status: VaultInvoiceStatus;
  pendingAction: InvoicePendingAction | null;
  pendingTxHash: `0x${string}` | null;
  pendingSentAt: Date | null;
  paidTxHash: string | null;
  payerAddress: Address | null;
  paidAt: Date | null;
  journalId: string | null;
  createdAt: Date;
  /** The Coffer invoice's own status: VOID or EXPIRED means the on-chain invoice must be cancelled. */
  invoiceStatus: 'DRAFT' | 'ISSUED' | 'EXPIRED' | 'VOID' | 'PAID';
}

/** An issued invoice in a bound vault's asset that is not on chain yet. */
export interface InvoiceToBook {
  organizationId: string;
  invoiceId: string;
  invoiceNumber: string;
  currency: string;
  totalAmountAtomic: string;
  customer: unknown;
  lineItems: unknown;
  dueDate: Date;
  vaultAddress: Address;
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
  /** ADR-0028: this business's records for the bill-intake checks. Reads only. */
  intakeContext(
    organizationId: string,
    vendorName: string,
    documentSha256: string,
  ): Promise<IntakeContext & { vendorRef: string | null }>;
  /** ADR-0028: records one bill reading in the CFO log (ADR-0027). */
  logBillIntake(
    organizationId: string,
    payload: unknown,
  ): Promise<{ sequence: number; entryHash: string }>;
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
  /** Issued invoices in their organization's vault asset that have no on-chain record yet. */
  invoicesToBook(limit: number): Promise<InvoiceToBook[]>;
  /** Creates the record and schedules booking; a second call for the same invoice is a no-op. */
  createVaultInvoice(input: {
    organizationId: string;
    invoiceId: string;
    invoiceKey: `0x${string}`;
    docHash: `0x${string}`;
    vaultAddress: Address;
    amountAtomic: string;
  }): Promise<void>;
  /** Booking or open on chain: the sweep re-checks these for payment or a void. */
  liveVaultInvoices(limit: number): Promise<VaultInvoiceRecord[]>;
  vaultInvoices(organizationId: string): Promise<VaultInvoiceRecord[]>;
  vaultInvoice(
    organizationId: string,
    id: string,
  ): Promise<VaultInvoiceRecord | null>;
  vaultInvoiceFor(invoiceId: string): Promise<VaultInvoiceRecord | null>;
  recordInvoicePending(input: {
    organizationId: string;
    id: string;
    action: InvoicePendingAction;
    txHash: `0x${string}`;
    sentAt: Date;
  }): Promise<void>;
  settleInvoice(input: {
    organizationId: string;
    id: string;
    status: VaultInvoiceStatus;
  }): Promise<void>;
  /** Records the on-chain payment and marks the Coffer invoice paid, atomically. */
  markInvoicePaid(input: {
    organizationId: string;
    id: string;
    payer: Address;
    txHash: string;
    journalId: string;
    paidAt: Date;
  }): Promise<void>;
  markInvoiceUnknown(organizationId: string, id: string): Promise<void>;
  /** Re-enqueues an invoice; audited when a person asked for it. */
  requeueInvoice(
    organizationId: string,
    id: string,
    actorUserId: string | null,
    reason: string,
  ): Promise<void>;
}
