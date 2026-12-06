import { randomUUID } from 'node:crypto';
import { Inject, Injectable, type OnModuleDestroy } from '@nestjs/common';
import {
  JournalSide,
  LedgerAccountType,
  Prisma,
  PrismaClient,
} from '@prisma/client';
import { APP_ENVIRONMENT, type AppEnvironment } from '../config/env.js';
import { DeterministicPolicyEngine } from '../policy/policy-engine.js';
import { PolicyService } from '../policy/policy.service.js';
import { commitment } from '../policy/proposal-digest.js';
import { LedgerService } from '../treasury/ledger.service.js';
import { routeBill } from './bill-routing.js';
import {
  VAULT_CHAIN,
  type Address,
  type PaymentEvent,
  type VaultCall,
  type VaultChain,
} from './vault-chain.js';
import { VaultService } from './vault.service.js';
import {
  ADVANCE_TOPIC,
  VAULT_STORE,
  type BillRecord,
  type BindingRecord,
  type VaultStore,
} from './vault.types.js';

/** What the processor should do with the bill's outbox event after one step. */
export type Next = { done: true } | { done: false; afterMs: number };

const DONE: Next = { done: true };
const later = (afterMs: number): Next => ({ done: false, afterMs });
const UNCONFIRMED_AFTER_MS = 10 * 60_000;
const MAX_ATTEMPTS = 200;

@Injectable()
export class VaultOutboxProcessor implements OnModuleDestroy {
  private readonly prisma: PrismaClient;
  private stopping = false;
  private loop?: Promise<void>;

  constructor(
    @Inject(APP_ENVIRONMENT) private readonly environment: AppEnvironment,
    @Inject(VAULT_STORE) private readonly store: VaultStore,
    @Inject(VAULT_CHAIN) private readonly chain: VaultChain,
    @Inject(LedgerService) private readonly ledger: LedgerService,
    @Inject(PolicyService) private readonly policies: PolicyService,
    @Inject(DeterministicPolicyEngine)
    private readonly engine: DeterministicPolicyEngine,
    @Inject(VaultService) private readonly vaults: VaultService,
  ) {
    this.prisma = new PrismaClient({
      datasourceUrl: environment.DATABASE_URL,
      log: [],
      errorFormat: 'minimal',
    });
  }

  start(): void {
    if (!this.environment.CELO_VAULT_ENABLED) return;
    this.loop ??= this.run();
  }

  async drainOnce(now = new Date()): Promise<boolean> {
    const event = await this.claim(now);
    if (!event) return false;
    let next: Next;
    try {
      next =
        event.attempts > MAX_ATTEMPTS
          ? await this.giveUp(event.organizationId, event.aggregateId)
          : await this.advance(event.organizationId, event.aggregateId, now);
    } catch {
      next = later(30_000);
    }
    await this.prisma.outboxEvent.updateMany({
      where: { id: event.id, claimToken: event.claimToken, publishedAt: null },
      data: next.done
        ? {
            publishedAt: now,
            claimedAt: null,
            claimToken: null,
            lastErrorCode: null,
          }
        : {
            claimedAt: null,
            claimToken: null,
            availableAt: new Date(now.getTime() + next.afterMs),
          },
    });
    return true;
  }

  /** One step of a bill's life. The chain decides; the database only remembers what we sent. */
  async advance(
    organizationId: string,
    billId: string,
    now: Date,
  ): Promise<Next> {
    if (!this.environment.CELO_VAULT_ENABLED) return later(5 * 60_000);
    let bill = await this.store.bill(organizationId, billId);
    if (!bill || ['HELD', 'PAID', 'CANCELLED', 'UNKNOWN'].includes(bill.status))
      return DONE;
    const binding = await this.store.binding(organizationId);
    if (!binding) return DONE;
    const vault = binding.vaultAddress;

    let ourPayment: PaymentEvent | undefined;
    if (bill.pendingTxHash) {
      const receipt = await this.chain.receipt(vault, bill.pendingTxHash);
      if (!receipt) {
        // Never rebroadcast: the transaction may still land. An operator decides (see VaultService.reconcile).
        if (
          now.getTime() - (bill.pendingSentAt?.getTime() ?? 0) >
          UNCONFIRMED_AFTER_MS
        ) {
          await this.store.markUnknown(organizationId, billId);
          return DONE;
        }
        return later(15_000);
      }
      if (receipt.blockNumber > (await this.chain.finalizedBlock()))
        return later(15_000);
      if (receipt.status === 'success' && bill.pendingAction === 'PROPOSE') {
        await this.store.settle({ organizationId, billId, status: 'PROPOSED' });
        return later(60_000);
      }
      ourPayment = receipt.payments.find((p) => p.billKey === bill?.billKey);
      await this.store.settle({ organizationId, billId, status: bill.status });
      if (receipt.status === 'reverted') return later(30_000);
      bill = { ...bill, pendingTxHash: null, pendingAction: null };
    }

    const onChain = await this.chain.bill(vault, bill.billKey);
    if (
      onChain.status !== 'NONE' &&
      (onChain.payee !== bill.payeeAddress ||
        onChain.amount !== BigInt(bill.amountAtomic) ||
        onChain.docHash.toLowerCase() !== `0x${bill.documentSha256}`)
    ) {
      // Our key booked something else under this id. Stop and make a human look.
      await this.store.markUnknown(organizationId, billId);
      return DONE;
    }

    switch (onChain.status) {
      case 'PAID':
        return this.post(binding, bill, ourPayment);
      case 'CANCELLED':
        await this.store.settle({
          organizationId,
          billId,
          status: 'CANCELLED',
        });
        return DONE;
      case 'NONE':
        return this.send(
          binding,
          bill,
          {
            fn: 'book',
            billKey: bill.billKey,
            payee: bill.payeeAddress,
            amount: BigInt(bill.amountAtomic),
            docHash: `0x${bill.documentSha256}`,
          },
          now,
        );
      case 'BOOKED':
        // Proposed: the owner decides on-chain; keep watching, never propose twice.
        if (bill.status === 'PROPOSED') return later(60_000);
        if (bill.status !== 'BOOKED')
          await this.store.settle({ organizationId, billId, status: 'BOOKED' });
        return this.route(binding, bill, now);
    }
  }

  private async route(
    binding: BindingRecord,
    bill: BillRecord,
    now: Date,
  ): Promise<Next> {
    const { organizationId, id: billId } = bill;
    const state = await this.chain.vaultState(binding.vaultAddress);
    if (state.agent !== this.chain.agentAddress()) {
      // The owner paused or rotated the agent: we can't even propose. Wait for them.
      await this.store.settle({
        organizationId,
        billId,
        status: 'BOOKED',
        routeReasons: ['AGENT_PAUSED'],
      });
      return later(5 * 60_000);
    }
    const policy = await this.policies.activeOrNull(organizationId);
    const windowSeconds = policy?.rules.rollingWindowSeconds ?? 86_400;
    const committed = await this.store.autopayCommitted(
      organizationId,
      bill.assetId,
      new Date(now.getTime() - windowSeconds * 1000),
    );
    const chainId = `eip155:${binding.chainId}`;
    const evaluation = this.engine.evaluateFailClosed(
      policy,
      {
        organizationId,
        actorId: 'coffer-vault-agent',
        assetId: bill.assetId,
        chainId,
        recipientCommitment: commitment(
          'coffer:recipient:v1',
          `${chainId}:${bill.payeeAddress}`,
        ).toString('hex'),
        amountAtomic: bill.amountAtomic,
        rollingCommittedAtomic: committed.toString(),
      },
      now,
    );
    const payee = await this.store.payee(organizationId, bill.payeeId);
    if (!payee) return DONE;
    const decision = routeBill({
      payee: { status: payee.status, address: payee.address },
      bill: {
        payeeAddress: bill.payeeAddress,
        amountAtomic: BigInt(bill.amountAtomic),
      },
      policy: evaluation,
      vault: {
        payeeAllowed: await this.chain.payeeAllowed(
          binding.vaultAddress,
          bill.payeeAddress,
        ),
        perBillCap: state.perBillCap,
        weekCap: state.weekCap,
        spent: state.spent,
        weekStart: state.weekStart,
      },
      nowSeconds: BigInt(Math.floor(now.getTime() / 1000)),
    });
    if (decision.action === 'HOLD') {
      await this.store.settle({ organizationId, billId, status: 'HELD' });
      return DONE;
    }
    if (decision.action === 'AUTOPAY')
      return this.send(
        binding,
        bill,
        { fn: 'autopay', billKey: bill.billKey },
        now,
      );
    await this.store.settle({
      organizationId,
      billId,
      status: 'BOOKED',
      routeReasons: decision.reasons,
    });
    return this.send(
      binding,
      bill,
      {
        fn: 'propose',
        billKey: bill.billKey,
        reason: decision.reasons.join(','),
      },
      now,
    );
  }

  /** Sign, remember the hash, then broadcast: a crash between the two leaves a hash we can look up, never a blind resend. */
  private async send(
    binding: BindingRecord,
    bill: BillRecord,
    call: VaultCall,
    now: Date,
  ): Promise<Next> {
    const { hash, raw } = await this.chain.sign(binding.vaultAddress, call);
    await this.store.recordPending({
      organizationId: bill.organizationId,
      billId: bill.id,
      action:
        call.fn === 'book'
          ? 'BOOK'
          : call.fn === 'autopay'
            ? 'AUTOPAY'
            : 'PROPOSE',
      txHash: hash,
      sentAt: now,
    });
    try {
      await this.chain.broadcast(raw);
    } catch {
      // Unknown whether the node took it; the receipt lookup decides.
    }
    return later(5_000);
  }

  /** Ledger only from a finalized payment event that matches the bill exactly. */
  private async post(
    binding: BindingRecord,
    bill: BillRecord,
    fromReceipt?: PaymentEvent,
  ): Promise<Next> {
    const event =
      fromReceipt ??
      (await this.chain.paymentEvent(
        binding.vaultAddress,
        bill.billKey,
        binding.fromBlock,
      ));
    if (!event) return later(15_000);
    if (
      event.payee !== bill.payeeAddress ||
      event.amount !== BigInt(bill.amountAtomic)
    ) {
      await this.store.markUnknown(bill.organizationId, bill.id);
      return DONE;
    }
    await this.vaults.ensureAsset();
    await this.syncCash(binding, event.blockNumber);
    const posted = await this.journal(
      bill.organizationId,
      bill.assetId,
      `vault-bill:${bill.id}`,
      `vendor bill ${event.kind === 'AUTOPAID' ? 'autopaid' : 'paid by owner'} from vault`,
      await this.account(bill.organizationId, bill.assetId, 'VENDOR_BILLS'),
      await this.account(bill.organizationId, bill.assetId, 'VAULT_CASH'),
      bill.amountAtomic,
    );
    await this.store.markPaid({
      organizationId: bill.organizationId,
      billId: bill.id,
      paidBy: event.kind,
      txHash: event.txHash,
      journalId: posted.journal.id,
    });
    return DONE;
  }

  /**
   * Bring vault cash in the ledger up to `upTo`: the opening balance at binding, owner deposits and withdrawals.
   * Bill payments are skipped here because each bill posts its own. Every journal is idempotent by reference, so a
   * crash mid-sync only repeats work. Afterwards ledger cash >= real vault balance + unposted bill payments >= 0.
   */
  private async syncCash(binding: BindingRecord, upTo: bigint): Promise<void> {
    const synced = binding.cashSyncedBlock;
    if (synced !== null && synced >= upTo) return;
    const { organizationId, assetId, vaultAddress: vault } = binding;
    const token = assetId.split(':').at(-1) as Address;
    const transfers = await this.chain.tokenTransfers(
      token,
      vault,
      (synced ?? binding.fromBlock) + 1n,
      upTo,
    );
    const cash = await this.account(organizationId, assetId, 'VAULT_CASH');
    const funding = await this.account(
      organizationId,
      assetId,
      'VAULT_FUNDING',
    );
    if (synced === null) {
      // Balance at binding = balance now minus everything that moved since; needs only recent state and logs.
      const net = transfers.reduce(
        (sum, t) => (t.to === vault ? sum + t.value : sum - t.value),
        0n,
      );
      const opening = (await this.chain.tokenBalance(token, vault, upTo)) - net;
      if (opening < 0n)
        throw new Error('Vault balance history is inconsistent');
      if (opening > 0n)
        await this.journal(
          organizationId,
          assetId,
          `vault-opening:${vault}`,
          'pay vault opening balance',
          cash,
          funding,
          opening.toString(),
        );
    }
    for (const t of transfers) {
      const reference = `vault-transfer:${t.txHash}:${t.logIndex}`;
      if (t.to === vault && t.from !== vault) {
        await this.journal(
          organizationId,
          assetId,
          reference,
          'owner deposit to pay vault',
          cash,
          funding,
          t.value.toString(),
        );
      } else if (t.from === vault && t.to !== vault) {
        const receipt = await this.chain.receipt(vault, t.txHash);
        if (!receipt || receipt.payments.length > 0) continue;
        await this.journal(
          organizationId,
          assetId,
          reference,
          'owner withdrawal from pay vault',
          funding,
          cash,
          t.value.toString(),
        );
      }
    }
    await this.store.setCashSyncedBlock(organizationId, upTo);
  }

  private async account(
    organizationId: string,
    assetId: string,
    code: 'VAULT_CASH' | 'VAULT_FUNDING' | 'VENDOR_BILLS',
  ) {
    const spec = {
      VAULT_CASH: {
        name: 'Pay vault cash',
        accountType: LedgerAccountType.ASSET,
      },
      VAULT_FUNDING: {
        name: 'Owner funding of pay vault',
        accountType: LedgerAccountType.EQUITY,
      },
      VENDOR_BILLS: {
        name: 'Vendor bills',
        accountType: LedgerAccountType.EXPENSE,
      },
    }[code];
    return (
      await this.ledger.ensureAccount({
        organizationId,
        assetId,
        code,
        ...spec,
      })
    ).id;
  }

  private journal(
    organizationId: string,
    assetId: string,
    reference: string,
    description: string,
    debitAccountId: string,
    creditAccountId: string,
    amountAtomic: string,
  ) {
    return this.ledger.post({
      organizationId,
      assetId,
      reference,
      description,
      lines: [
        { accountId: debitAccountId, side: JournalSide.DEBIT, amountAtomic },
        { accountId: creditAccountId, side: JournalSide.CREDIT, amountAtomic },
      ],
    });
  }

  private async giveUp(organizationId: string, billId: string): Promise<Next> {
    const bill = await this.store.bill(organizationId, billId);
    if (
      bill &&
      !['HELD', 'PAID', 'CANCELLED', 'UNKNOWN', 'PROPOSED'].includes(
        bill.status,
      )
    )
      await this.store.markUnknown(organizationId, billId);
    return DONE;
  }

  private async claim(now: Date) {
    const claimToken = randomUUID();
    return this.prisma.$transaction(async (tx) => {
      const rows = await tx.$queryRaw<Array<{ id: string }>>(Prisma.sql`
        SELECT "id" FROM "OutboxEvent"
        WHERE "publishedAt" IS NULL
          AND "topic" = ${ADVANCE_TOPIC}
          AND "availableAt" <= ${now}
          AND ("claimedAt" IS NULL OR "claimedAt" < ${new Date(now.getTime() - 5 * 60_000)})
        ORDER BY "availableAt"
        FOR UPDATE SKIP LOCKED
        LIMIT 1
      `);
      if (!rows[0]) return null;
      const event = await tx.outboxEvent.update({
        where: { id: rows[0].id },
        data: { claimedAt: now, claimToken, attempts: { increment: 1 } },
      });
      return { ...event, claimToken };
    });
  }

  private async run(): Promise<void> {
    while (!this.stopping) {
      try {
        if (!(await this.drainOnce())) await delay(1000);
      } catch {
        await delay(1000);
      }
    }
  }

  async onModuleDestroy(): Promise<void> {
    this.stopping = true;
    await this.loop;
    await this.prisma.$disconnect();
  }
}

function delay(milliseconds: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, milliseconds));
}
