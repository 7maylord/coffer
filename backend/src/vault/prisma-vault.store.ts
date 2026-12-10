import { randomUUID } from 'node:crypto';
import { Inject, Injectable, type OnModuleDestroy } from '@nestjs/common';
import {
  PayeeStatus,
  Prisma,
  PrismaClient,
  VaultInvoiceStatus,
  VendorBillStatus,
  type Payee,
  type PayVaultBinding,
  type VaultInvoice,
  type VendorBill,
} from '@prisma/client';
import { APP_ENVIRONMENT, type AppEnvironment } from '../config/env.js';
import { classifyIntake } from './bill-routing.js';
import { appendCfoLog, cfoLogSigner } from '../automation/cfo-log.js';
import type { Address } from './vault-chain.js';
import {
  ADVANCE_TOPIC,
  INVOICE_ADVANCE_TOPIC,
  type InvoiceToBook,
  type VaultInvoiceRecord,
  type BillRecord,
  type BindingRecord,
  type PayeeRecord,
  VaultConflictError,
  VaultNotFoundError,
  type VaultStore,
} from './vault.types.js';

type Tx = Prisma.TransactionClient;

@Injectable()
export class PrismaVaultStore implements VaultStore, OnModuleDestroy {
  private readonly prisma: PrismaClient;

  constructor(
    @Inject(APP_ENVIRONMENT) private readonly environment: AppEnvironment,
  ) {
    this.prisma = new PrismaClient({
      datasourceUrl: environment.DATABASE_URL,
      log: [],
      errorFormat: 'minimal',
    });
  }

  async intakeContext(
    organizationId: string,
    vendorName: string,
    documentSha256: string,
  ) {
    const [duplicate, payee] = await Promise.all([
      this.prisma.vendorBill.findFirst({
        where: { organizationId, documentSha256 },
        select: { id: true },
      }),
      this.prisma.payee.findFirst({
        where: {
          organizationId,
          vendorRef: { equals: vendorName.trim(), mode: 'insensitive' },
        },
        select: { id: true, vendorRef: true, address: true },
      }),
    ]);
    const recent = payee
      ? await this.prisma.vendorBill.findMany({
          where: {
            organizationId,
            payeeId: payee.id,
            status: { not: 'CANCELLED' },
          },
          orderBy: { createdAt: 'desc' },
          take: 10,
          select: { amountAtomic: true, createdAt: true },
        })
      : [];
    return {
      duplicateDocument: duplicate !== null,
      payee: payee && { address: payee.address },
      vendorRef: payee?.vendorRef ?? null,
      recent: recent.map((row) => ({
        amountAtomic: BigInt(row.amountAtomic.toFixed(0)),
        createdAt: row.createdAt,
      })),
    };
  }

  logBillIntake(organizationId: string, payload: unknown) {
    return this.prisma.$transaction((tx) =>
      appendCfoLog(tx, cfoLogSigner(this.environment.CFO_LOG_SIGNING_KEY), {
        organizationId,
        kind: 'BILL_INTAKE',
        entityId: (payload as { documentSha256: string }).documentSha256,
        payload,
      }),
    );
  }

  async binding(organizationId: string) {
    const row = await this.prisma.payVaultBinding.findUnique({
      where: { organizationId },
    });
    return row ? toBinding(row) : null;
  }

  async setCashSyncedBlock(organizationId: string, block: bigint) {
    const value = new Prisma.Decimal(block.toString());
    await this.prisma.payVaultBinding.updateMany({
      where: {
        organizationId,
        OR: [{ cashSyncedBlock: null }, { cashSyncedBlock: { lt: value } }],
      },
      data: { cashSyncedBlock: value },
    });
  }

  async saveBinding(input: Parameters<VaultStore['saveBinding']>[0]) {
    try {
      return await this.saveBindingOnce(input);
    } catch (error) {
      if (
        error instanceof Prisma.PrismaClientKnownRequestError &&
        error.code === 'P2002'
      )
        throw new VaultConflictError(
          'Vault is already bound to another organization',
        );
      throw error;
    }
  }

  private saveBindingOnce(input: Parameters<VaultStore['saveBinding']>[0]) {
    return this.serializable(async (tx) => {
      const existing = await tx.payVaultBinding.findUnique({
        where: { organizationId: input.organizationId },
      });
      if (existing) {
        if (
          existing.vaultAddress === input.vaultAddress &&
          existing.chainId === input.chainId
        )
          return toBinding(existing);
        throw new VaultConflictError('Organization already has a vault');
      }
      const row = await tx.payVaultBinding.create({
        data: {
          organizationId: input.organizationId,
          chainId: input.chainId,
          factoryAddress: input.factoryAddress,
          vaultAddress: input.vaultAddress,
          ownerAddress: input.ownerAddress,
          assetId: input.assetId,
          organizationCommitment: input.organizationCommitment,
          ownerSignature: input.ownerSignature,
          fromBlock: new Prisma.Decimal(input.fromBlock.toString()),
          verifiedAt: input.verifiedAt,
        },
      });
      await audit(
        tx,
        input.organizationId,
        input.actorUserId,
        'PAY_VAULT_BOUND',
        'PAY_VAULT_BINDING',
        row.id,
        {
          chainId: input.chainId,
          vaultAddress: input.vaultAddress,
          ownerAddress: input.ownerAddress,
          assetId: input.assetId,
        },
      );
      return toBinding(row);
    });
  }

  async payees(organizationId: string) {
    const holdSince = new Date(Date.now() - 30 * 86_400_000); // ADR-0026 hop-finding lifetime
    const rows = await this.prisma.payee.findMany({
      where: { organizationId },
      orderBy: { createdAt: 'desc' },
      include: {
        screeningFindings: {
          where: {
            clearedAt: null,
            OR: [{ level: 'STOP' }, { createdAt: { gte: holdSince } }],
          },
          orderBy: { createdAt: 'desc' },
        },
      },
    });
    return rows.map((row) => ({
      ...toPayee(row),
      screening: row.screeningFindings
        .filter((finding) => finding.address === row.address.toLowerCase())
        .map((finding) => ({
          level: finding.level,
          source: finding.source,
          counterparty: (finding.counterparty || null) as Address | null,
          txHash: finding.txHash,
          createdAt: finding.createdAt,
        })),
    }));
  }

  async payee(organizationId: string, payeeId: string) {
    const row = await this.prisma.payee.findFirst({
      where: { id: payeeId, organizationId },
    });
    return row ? toPayee(row) : null;
  }

  async bills(organizationId: string) {
    const rows = await this.prisma.vendorBill.findMany({
      where: { organizationId },
      orderBy: { createdAt: 'desc' },
      take: 200,
    });
    return rows.map(toBill);
  }

  async bill(organizationId: string, billId: string) {
    const row = await this.prisma.vendorBill.findFirst({
      where: { id: billId, organizationId },
    });
    return row ? toBill(row) : null;
  }

  createBill(input: Parameters<VaultStore['createBill']>[0]) {
    return this.serializable(async (tx) => {
      const replay = await tx.vendorBill.findUnique({
        where: {
          organizationId_idempotencyKey: {
            organizationId: input.organizationId,
            idempotencyKey: input.idempotencyKey,
          },
        },
      });
      if (replay) {
        if (replay.requestDigest !== input.requestDigest)
          throw new VaultConflictError(
            'Idempotency key reused with a different bill',
          );
        return { bill: toBill(replay), replayed: true };
      }
      const existing = await tx.payee.findUnique({
        where: {
          organizationId_vendorRef: {
            organizationId: input.organizationId,
            vendorRef: input.vendorRef,
          },
        },
      });
      const intake = classifyIntake(
        existing
          ? { status: existing.status, address: existing.address }
          : null,
        input.address,
      );
      let payeeId: string;
      if (!existing) {
        payeeId = (
          await tx.payee.create({
            data: {
              organizationId: input.organizationId,
              vendorRef: input.vendorRef,
              address: input.address,
            },
          })
        ).id;
      } else {
        payeeId = existing.id;
        if (intake.kind === 'ADDRESS_CHANGED') {
          await tx.payee.update({
            where: { id: existing.id },
            data: {
              status: PayeeStatus.ADDRESS_CHANGED_HOLD,
              pendingAddress: input.address,
              version: { increment: 1 },
            },
          });
          await audit(
            tx,
            input.organizationId,
            input.actorUserId,
            'PAYEE_ADDRESS_CHANGE_HELD',
            'PAYEE',
            existing.id,
            {
              pinnedAddress: existing.address,
              requestedAddress: input.address,
            },
          );
        }
      }
      const bill = await tx.vendorBill.create({
        data: {
          id: input.id,
          organizationId: input.organizationId,
          payeeId,
          billKey: input.billKey,
          payeeAddress: input.address,
          assetId: input.assetId,
          amountAtomic: new Prisma.Decimal(input.amountAtomic),
          documentSha256: input.documentSha256,
          dueAt: input.dueAt,
          status: intake.billStatus,
          idempotencyKey: input.idempotencyKey,
          requestDigest: input.requestDigest,
          createdById: input.actorUserId,
        },
      });
      if (intake.billStatus === 'QUEUED')
        await enqueue(tx, input.organizationId, bill.id);
      await audit(
        tx,
        input.organizationId,
        input.actorUserId,
        'VENDOR_BILL_CREATED',
        'VENDOR_BILL',
        bill.id,
        {
          payeeId,
          intake: intake.kind,
          amountAtomic: input.amountAtomic,
          assetId: input.assetId,
        },
      );
      return { bill: toBill(bill), replayed: false };
    });
  }

  confirmPayeeAddress(input: Parameters<VaultStore['confirmPayeeAddress']>[0]) {
    return this.serializable(async (tx) => {
      const payee = await tx.payee.findFirst({
        where: { id: input.payeeId, organizationId: input.organizationId },
      });
      if (!payee) throw new VaultNotFoundError('Payee not found');
      if (
        payee.status !== PayeeStatus.ADDRESS_CHANGED_HOLD ||
        !payee.pendingAddress
      )
        throw new VaultConflictError('Payee has no address change to confirm');
      const now = new Date();
      const updated = await tx.payee.update({
        where: { id: payee.id },
        data: {
          address: payee.pendingAddress,
          pendingAddress: null,
          status: PayeeStatus.PENDING_FIRST_APPROVAL,
          // ADR-0026: a new address is screened and scanned from scratch.
          screenedAt: null,
          hopCursorBlock: null,
          pinnedAt: null,
          addressConfirmedById: input.actorUserId,
          addressConfirmedAt: now,
          version: { increment: 1 },
        },
      });
      const held = await tx.vendorBill.findMany({
        where: {
          organizationId: input.organizationId,
          payeeId: payee.id,
          status: VendorBillStatus.HELD,
        },
      });
      for (const bill of held) {
        // Held bills at the confirmed address go ahead; any other held address was never confirmed, so it dies here.
        const proceed = bill.payeeAddress === payee.pendingAddress;
        await tx.vendorBill.update({
          where: { id: bill.id },
          data: {
            status: proceed
              ? VendorBillStatus.QUEUED
              : VendorBillStatus.CANCELLED,
            version: { increment: 1 },
          },
        });
        if (proceed) await enqueue(tx, input.organizationId, bill.id);
      }
      await audit(
        tx,
        input.organizationId,
        input.actorUserId,
        'PAYEE_ADDRESS_CONFIRMED',
        'PAYEE',
        payee.id,
        {
          previousAddress: payee.address,
          confirmedAddress: payee.pendingAddress,
          note: input.note,
        },
      );
      return toPayee(updated);
    });
  }

  async recordPending(input: Parameters<VaultStore['recordPending']>[0]) {
    const result = await this.prisma.vendorBill.updateMany({
      where: {
        id: input.billId,
        organizationId: input.organizationId,
        pendingTxHash: null,
      },
      data: {
        pendingAction: input.action,
        pendingTxHash: input.txHash,
        pendingSentAt: input.sentAt,
        version: { increment: 1 },
      },
    });
    if (result.count !== 1)
      throw new VaultConflictError('Bill already has a pending transaction');
  }

  async settle(input: Parameters<VaultStore['settle']>[0]) {
    await this.prisma.vendorBill.updateMany({
      where: { id: input.billId, organizationId: input.organizationId },
      data: {
        status: input.status,
        ...(input.routeReasons ? { routeReasons: input.routeReasons } : {}),
        pendingAction: null,
        pendingTxHash: null,
        pendingSentAt: null,
        version: { increment: 1 },
      },
    });
  }

  markPaid(input: Parameters<VaultStore['markPaid']>[0]) {
    return this.serializable(async (tx) => {
      const bill = await tx.vendorBill.findFirst({
        where: { id: input.billId, organizationId: input.organizationId },
      });
      if (!bill) throw new VaultNotFoundError('Bill not found');
      if (bill.status === VendorBillStatus.PAID) return;
      await tx.vendorBill.update({
        where: { id: bill.id },
        data: {
          status: VendorBillStatus.PAID,
          paidBy: input.paidBy,
          paidTxHash: input.txHash,
          paidAt: new Date(),
          journalId: input.journalId,
          pendingAction: null,
          pendingTxHash: null,
          pendingSentAt: null,
          version: { increment: 1 },
        },
      });
      // The owner's own on-chain payment to this address is the human first approval: pin it.
      if (input.paidBy === 'APPROVED')
        await tx.payee.updateMany({
          where: {
            id: bill.payeeId,
            organizationId: input.organizationId,
            status: PayeeStatus.PENDING_FIRST_APPROVAL,
            address: bill.payeeAddress,
          },
          data: {
            status: PayeeStatus.PINNED,
            pinnedAt: new Date(),
            version: { increment: 1 },
          },
        });
      await audit(
        tx,
        input.organizationId,
        null,
        'VENDOR_BILL_PAID',
        'VENDOR_BILL',
        bill.id,
        {
          paidBy: input.paidBy,
          txHash: input.txHash,
          journalId: input.journalId,
        },
      );
    });
  }

  async markUnknown(organizationId: string, billId: string) {
    await this.prisma.$transaction(async (tx) => {
      await tx.vendorBill.updateMany({
        where: { id: billId, organizationId },
        data: { status: VendorBillStatus.UNKNOWN, version: { increment: 1 } },
      });
      await audit(
        tx,
        organizationId,
        null,
        'VENDOR_BILL_UNKNOWN',
        'VENDOR_BILL',
        billId,
        {},
      );
    });
  }

  async requeue(
    organizationId: string,
    billId: string,
    actorUserId: string,
    reason: string,
  ) {
    await this.prisma.$transaction(async (tx) => {
      const bill = await tx.vendorBill.findFirst({
        where: { id: billId, organizationId },
      });
      if (!bill) throw new VaultNotFoundError('Bill not found');
      if (
        bill.status === VendorBillStatus.HELD ||
        bill.status === VendorBillStatus.PAID ||
        bill.status === VendorBillStatus.CANCELLED
      )
        throw new VaultConflictError('Bill is not waiting on the chain');
      await enqueue(tx, organizationId, billId);
      await audit(
        tx,
        organizationId,
        actorUserId,
        'VENDOR_BILL_REQUEUED',
        'VENDOR_BILL',
        billId,
        { reason },
      );
    });
  }

  async autopayCommitted(organizationId: string, assetId: string, since: Date) {
    const rows = await this.prisma.vendorBill.findMany({
      where: {
        organizationId,
        assetId,
        OR: [
          { paidBy: 'AUTOPAID', paidAt: { gte: since } },
          { pendingAction: 'AUTOPAY' },
          { status: VendorBillStatus.UNKNOWN },
        ],
      },
      select: { amountAtomic: true },
    });
    return rows.reduce(
      (sum, row) => sum + BigInt(row.amountAtomic.toFixed(0)),
      0n,
    );
  }

  async invoicesToBook(limit: number): Promise<InvoiceToBook[]> {
    const rows = await this.prisma.$queryRaw<
      Array<{
        organizationId: string;
        invoiceId: string;
        invoiceNumber: string;
        currency: string;
        totalAmountAtomic: string;
        customer: unknown;
        lineItems: unknown;
        dueDate: Date;
        vaultAddress: string;
      }>
    >(Prisma.sql`
      SELECT i."organizationId", i."id" AS "invoiceId", i."invoiceNumber", i."currency",
             i."totalAmountAtomic"::text AS "totalAmountAtomic", i."customer", i."lineItems",
             i."dueDate", b."vaultAddress"
      FROM "Invoice" i
      JOIN "PayVaultBinding" b
        ON b."organizationId" = i."organizationId" AND b."assetId" = i."currency"
      LEFT JOIN "VaultInvoice" v ON v."invoiceId" = i."id"
      WHERE i."status" = 'ISSUED' AND v."id" IS NULL
      ORDER BY i."issuedAt"
      LIMIT ${limit}
    `);
    return rows.map((row) => ({
      ...row,
      vaultAddress: row.vaultAddress as Address,
    }));
  }

  async createVaultInvoice(
    input: Parameters<VaultStore['createVaultInvoice']>[0],
  ) {
    try {
      await this.prisma.$transaction(async (tx) => {
        const row = await tx.vaultInvoice.create({
          data: {
            organizationId: input.organizationId,
            invoiceId: input.invoiceId,
            invoiceKey: input.invoiceKey,
            docHash: input.docHash,
            vaultAddress: input.vaultAddress,
            amountAtomic: new Prisma.Decimal(input.amountAtomic),
          },
        });
        await enqueue(tx, input.organizationId, row.id, INVOICE_ADVANCE_TOPIC);
        await audit(
          tx,
          input.organizationId,
          null,
          'VAULT_INVOICE_CREATED',
          'VAULT_INVOICE',
          row.id,
          {
            invoiceId: input.invoiceId,
            invoiceKey: input.invoiceKey,
            docHash: input.docHash,
            amountAtomic: input.amountAtomic,
          },
        );
      });
    } catch (error) {
      // Another sweep got there first.
      if (
        error instanceof Prisma.PrismaClientKnownRequestError &&
        error.code === 'P2002'
      )
        return;
      throw error;
    }
  }

  async liveVaultInvoices(limit: number) {
    const rows = await this.prisma.vaultInvoice.findMany({
      where: {
        status: { in: [VaultInvoiceStatus.BOOKING, VaultInvoiceStatus.OPEN] },
      },
      include: { invoice: { select: { status: true } } },
      orderBy: { updatedAt: 'asc' },
      take: limit,
    });
    return rows.map(toVaultInvoice);
  }

  async vaultInvoices(organizationId: string) {
    const rows = await this.prisma.vaultInvoice.findMany({
      where: { organizationId },
      include: { invoice: { select: { status: true } } },
      orderBy: { createdAt: 'desc' },
      take: 200,
    });
    return rows.map(toVaultInvoice);
  }

  async vaultInvoice(organizationId: string, id: string) {
    const row = await this.prisma.vaultInvoice.findFirst({
      where: { id, organizationId },
      include: { invoice: { select: { status: true } } },
    });
    return row ? toVaultInvoice(row) : null;
  }

  async vaultInvoiceFor(invoiceId: string) {
    const row = await this.prisma.vaultInvoice.findUnique({
      where: { invoiceId },
      include: { invoice: { select: { status: true } } },
    });
    return row ? toVaultInvoice(row) : null;
  }

  async recordInvoicePending(
    input: Parameters<VaultStore['recordInvoicePending']>[0],
  ) {
    const result = await this.prisma.vaultInvoice.updateMany({
      where: {
        id: input.id,
        organizationId: input.organizationId,
        pendingTxHash: null,
      },
      data: {
        pendingAction: input.action,
        pendingTxHash: input.txHash,
        pendingSentAt: input.sentAt,
        version: { increment: 1 },
      },
    });
    if (result.count !== 1)
      throw new VaultConflictError('Invoice already has a pending transaction');
  }

  async settleInvoice(input: Parameters<VaultStore['settleInvoice']>[0]) {
    await this.prisma.vaultInvoice.updateMany({
      where: { id: input.id, organizationId: input.organizationId },
      data: {
        status: input.status,
        pendingAction: null,
        pendingTxHash: null,
        pendingSentAt: null,
        version: { increment: 1 },
      },
    });
  }

  markInvoicePaid(input: Parameters<VaultStore['markInvoicePaid']>[0]) {
    return this.serializable(async (tx) => {
      const row = await tx.vaultInvoice.findFirst({
        where: { id: input.id, organizationId: input.organizationId },
      });
      if (!row) throw new VaultNotFoundError('Vault invoice not found');
      if (row.status === VaultInvoiceStatus.PAID) return;
      await tx.vaultInvoice.update({
        where: { id: row.id },
        data: {
          status: VaultInvoiceStatus.PAID,
          paidTxHash: input.txHash,
          payerAddress: input.payer,
          paidAt: input.paidAt,
          journalId: input.journalId,
          pendingAction: null,
          pendingTxHash: null,
          pendingSentAt: null,
          version: { increment: 1 },
        },
      });
      // A void invoice that was still paid keeps its status; the money and its journal are recorded above.
      const invoice = await tx.invoice.updateMany({
        where: {
          id: row.invoiceId,
          organizationId: input.organizationId,
          status: { in: ['ISSUED', 'EXPIRED'] },
        },
        data: {
          status: 'PAID',
          paidAt: input.paidAt,
          verifiedReceivedAtomic: row.amountAtomic,
          version: { increment: 1 },
        },
      });
      await audit(
        tx,
        input.organizationId,
        null,
        'VAULT_INVOICE_PAID',
        'VAULT_INVOICE',
        row.id,
        {
          invoiceId: row.invoiceId,
          payer: input.payer,
          txHash: input.txHash,
          journalId: input.journalId,
          invoiceMarkedPaid: invoice.count === 1,
        },
      );
    });
  }

  async markInvoiceUnknown(organizationId: string, id: string) {
    await this.prisma.$transaction(async (tx) => {
      await tx.vaultInvoice.updateMany({
        where: { id, organizationId },
        data: { status: VaultInvoiceStatus.UNKNOWN, version: { increment: 1 } },
      });
      await audit(
        tx,
        organizationId,
        null,
        'VAULT_INVOICE_UNKNOWN',
        'VAULT_INVOICE',
        id,
        {},
      );
    });
  }

  async requeueInvoice(
    organizationId: string,
    id: string,
    actorUserId: string | null,
    reason: string,
  ) {
    await this.prisma.$transaction(async (tx) => {
      await enqueue(tx, organizationId, id, INVOICE_ADVANCE_TOPIC);
      if (actorUserId)
        await audit(
          tx,
          organizationId,
          actorUserId,
          'VAULT_INVOICE_REQUEUED',
          'VAULT_INVOICE',
          id,
          { reason },
        );
    });
  }

  async onModuleDestroy() {
    await this.prisma.$disconnect();
  }

  private async serializable<T>(work: (tx: Tx) => Promise<T>): Promise<T> {
    for (let attempt = 1; attempt <= 4; attempt += 1) {
      try {
        return await this.prisma.$transaction(work, {
          isolationLevel: Prisma.TransactionIsolationLevel.Serializable,
          maxWait: 5_000,
          timeout: 10_000,
        });
      } catch (error: unknown) {
        if (!serializationConflict(error) || attempt === 4) throw error;
      }
    }
    throw new Error('Unreachable serializable transaction retry');
  }
}

/** (Re)schedules the record's single advance event; the processor runs it until it needs nobody. */
async function enqueue(
  tx: Tx,
  organizationId: string,
  aggregateId: string,
  topic = ADVANCE_TOPIC,
) {
  await tx.outboxEvent.upsert({
    where: { topic_aggregateId: { topic, aggregateId } },
    create: {
      organizationId,
      topic,
      aggregateId,
      payload:
        topic === ADVANCE_TOPIC
          ? { billId: aggregateId }
          : { vaultInvoiceId: aggregateId },
    },
    update: {
      publishedAt: null,
      availableAt: new Date(),
      claimedAt: null,
      claimToken: null,
      lastErrorCode: null,
    },
  });
}

async function audit(
  tx: Tx,
  organizationId: string,
  actorId: string | null,
  eventType: string,
  entityType: string,
  entityId: string,
  metadata: Prisma.InputJsonObject,
) {
  await tx.auditEvent.create({
    data: {
      organizationId,
      actorId,
      eventType,
      entityType,
      entityId,
      correlationId: randomUUID(),
      metadata,
    },
  });
}

function toBinding(row: PayVaultBinding): BindingRecord {
  return {
    organizationId: row.organizationId,
    chainId: row.chainId,
    factoryAddress: row.factoryAddress as Address,
    vaultAddress: row.vaultAddress as Address,
    ownerAddress: row.ownerAddress as Address,
    assetId: row.assetId,
    organizationCommitment: row.organizationCommitment,
    fromBlock: BigInt(row.fromBlock.toFixed(0)),
    cashSyncedBlock:
      row.cashSyncedBlock === null
        ? null
        : BigInt(row.cashSyncedBlock.toFixed(0)),
    verifiedAt: row.verifiedAt,
  };
}

function toPayee(row: Payee): PayeeRecord {
  return {
    id: row.id,
    organizationId: row.organizationId,
    vendorRef: row.vendorRef,
    address: row.address as Address,
    pendingAddress: row.pendingAddress as Address | null,
    status: row.status,
    pinnedAt: row.pinnedAt,
  };
}

function toBill(row: VendorBill): BillRecord {
  return {
    id: row.id,
    organizationId: row.organizationId,
    payeeId: row.payeeId,
    billKey: row.billKey as `0x${string}`,
    payeeAddress: row.payeeAddress as Address,
    assetId: row.assetId,
    amountAtomic: row.amountAtomic.toFixed(0),
    documentSha256: row.documentSha256,
    dueAt: row.dueAt,
    status: row.status,
    routeReasons: row.routeReasons as string[],
    pendingAction: row.pendingAction as BillRecord['pendingAction'],
    pendingTxHash: row.pendingTxHash as `0x${string}` | null,
    pendingSentAt: row.pendingSentAt,
    paidTxHash: row.paidTxHash,
    paidBy: row.paidBy as BillRecord['paidBy'],
    journalId: row.journalId,
    createdAt: row.createdAt,
  };
}

function toVaultInvoice(
  row: VaultInvoice & { invoice: { status: string } },
): VaultInvoiceRecord {
  return {
    id: row.id,
    organizationId: row.organizationId,
    invoiceId: row.invoiceId,
    invoiceKey: row.invoiceKey as `0x${string}`,
    docHash: row.docHash as `0x${string}`,
    vaultAddress: row.vaultAddress as Address,
    amountAtomic: row.amountAtomic.toFixed(0),
    status: row.status,
    pendingAction: row.pendingAction as VaultInvoiceRecord['pendingAction'],
    pendingTxHash: row.pendingTxHash as `0x${string}` | null,
    pendingSentAt: row.pendingSentAt,
    paidTxHash: row.paidTxHash,
    payerAddress: row.payerAddress as Address | null,
    paidAt: row.paidAt,
    journalId: row.journalId,
    createdAt: row.createdAt,
    invoiceStatus: row.invoice.status as VaultInvoiceRecord['invoiceStatus'],
  };
}

function serializationConflict(error: unknown): boolean {
  if (!(error instanceof Prisma.PrismaClientKnownRequestError)) return false;
  return (
    error.code === 'P2034' ||
    (error.code === 'P2010' &&
      typeof error.meta === 'object' &&
      error.meta !== null &&
      'code' in error.meta &&
      error.meta.code === '40001')
  );
}
