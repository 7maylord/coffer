import { randomUUID } from 'node:crypto';
import { Inject, Injectable, type OnModuleDestroy } from '@nestjs/common';
import {
  JournalSide,
  LedgerAccountType,
  Prisma,
  PrismaClient,
} from '@prisma/client';
import type { Hex } from 'viem';
import { privateKeyToAccount, type LocalAccount } from 'viem/accounts';
import { APP_ENVIRONMENT, type AppEnvironment } from '../config/env.js';
import { DeterministicPolicyEngine } from '../policy/policy-engine.js';
import { PolicyService } from '../policy/policy.service.js';
import { commitment } from '../policy/proposal-digest.js';
import { LedgerService } from '../treasury/ledger.service.js';
import { AGENT_SIGNER, type AgentSigner } from './agent-keys.js';
import { AgentNonces } from './agent-nonce.js';
import { GasTopUps } from './gas-topup.js';
import { PayeeScreening } from './screening.js';
import { routeBill, type Screening } from './bill-routing.js';
import {
  VAULT_CHAIN,
  type Address,
  type PaymentEvent,
  type VaultCall,
  type VaultChain,
} from './vault-chain.js';
import {
  VaultService,
  invoiceDocHash,
  invoiceKeyFor,
} from './vault.service.js';
import {
  ADVANCE_TOPIC,
  INVOICE_ADVANCE_TOPIC,
  VAULT_STORE,
  type BillRecord,
  type BindingRecord,
  type VaultInvoiceRecord,
  type VaultStore,
} from './vault.types.js';

/** What the processor should do with the bill's outbox event after one step. */
export type Next = { done: true } | { done: false; afterMs: number };

const DONE: Next = { done: true };
const later = (afterMs: number): Next => ({ done: false, afterMs });
const UNCONFIRMED_AFTER_MS = 10 * 60_000;
const MAX_ATTEMPTS = 200;
const SWEEP_EVERY_MS = 15_000;
const SCREEN_EVERY_MS = 30 * 60_000;

@Injectable()
export class VaultOutboxProcessor implements OnModuleDestroy {
  private readonly prisma: PrismaClient;
  private stopping = false;
  private loop?: Promise<void>;
  private lastSweep = 0;
  private lastScreen = 0;
  /** The slice-1 shared key; signs only for vaults not yet switched to their business agent. */
  private readonly legacyAgent: LocalAccount | null;

  constructor(
    @Inject(APP_ENVIRONMENT) private readonly environment: AppEnvironment,
    @Inject(VAULT_STORE) private readonly store: VaultStore,
    @Inject(VAULT_CHAIN) private readonly chain: VaultChain,
    @Inject(LedgerService) private readonly ledger: LedgerService,
    @Inject(PolicyService) private readonly policies: PolicyService,
    @Inject(DeterministicPolicyEngine)
    private readonly engine: DeterministicPolicyEngine,
    @Inject(VaultService) private readonly vaults: VaultService,
    @Inject(AGENT_SIGNER) private readonly signer: AgentSigner,
    @Inject(AgentNonces)
    private readonly nonces: Pick<AgentNonces, 'withNonce'>,
    @Inject(GasTopUps) private readonly gas: Pick<GasTopUps, 'ensure'>,
    @Inject(PayeeScreening)
    private readonly screening: Pick<PayeeScreening, 'check' | 'sweep'>,
  ) {
    this.legacyAgent = environment.VAULT_AGENT_PRIVATE_KEY
      ? privateKeyToAccount(environment.VAULT_AGENT_PRIVATE_KEY as Hex)
      : null;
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
    const invoice = event.topic === INVOICE_ADVANCE_TOPIC;
    let next: Next;
    try {
      next =
        event.attempts > MAX_ATTEMPTS
          ? invoice
            ? await this.giveUpInvoice(event.organizationId, event.aggregateId)
            : await this.giveUp(event.organizationId, event.aggregateId)
          : invoice
            ? await this.advanceInvoice(
                event.organizationId,
                event.aggregateId,
                now,
              )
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

  /**
   * Finds work the outbox can't announce itself: issued invoices not yet on chain, and open ones that were paid by a
   * customer or withdrawn in Coffer since we last looked.
   */
  async sweepInvoices(): Promise<void> {
    if (!this.environment.CELO_VAULT_ENABLED) return;
    for (const invoice of await this.store.invoicesToBook(50)) {
      await this.store.createVaultInvoice({
        organizationId: invoice.organizationId,
        invoiceId: invoice.invoiceId,
        invoiceKey: invoiceKeyFor(invoice.organizationId, invoice.invoiceId),
        docHash: invoiceDocHash(invoice),
        vaultAddress: invoice.vaultAddress,
        amountAtomic: invoice.totalAmountAtomic,
      });
    }
    // ponytail: one status read per open invoice per sweep; scan InvoicePaid logs with a cursor when there are hundreds.
    for (const row of await this.store.liveVaultInvoices(500)) {
      if (row.status !== 'OPEN' || row.pendingTxHash) continue;
      const withdrawn =
        row.invoiceStatus === 'VOID' || row.invoiceStatus === 'EXPIRED';
      if (
        withdrawn ||
        (await this.chain.invoice(row.vaultAddress, row.invoiceKey)).status !==
          'OPEN'
      )
        await this.store.requeueInvoice(
          row.organizationId,
          row.id,
          null,
          'sweep',
        );
    }
  }

  /** One step of an on-chain invoice's life: book it, cancel it if Coffer withdrew it, post it once paid. */
  async advanceInvoice(
    organizationId: string,
    id: string,
    now: Date,
  ): Promise<Next> {
    if (!this.environment.CELO_VAULT_ENABLED) return later(5 * 60_000);
    const row = await this.store.vaultInvoice(organizationId, id);
    if (!row || ['PAID', 'CANCELLED', 'UNKNOWN'].includes(row.status))
      return DONE;
    const binding = await this.store.binding(organizationId);
    if (!binding || binding.vaultAddress !== row.vaultAddress) return DONE;

    if (row.pendingTxHash) {
      const receipt = await this.chain.receipt(
        row.vaultAddress,
        row.pendingTxHash,
      );
      if (!receipt) {
        // Never rebroadcast: the transaction may still land.
        if (
          now.getTime() - (row.pendingSentAt?.getTime() ?? 0) >
          UNCONFIRMED_AFTER_MS
        ) {
          await this.store.markInvoiceUnknown(organizationId, id);
          return DONE;
        }
        return later(15_000);
      }
      if (receipt.blockNumber > (await this.chain.finalizedBlock()))
        return later(15_000);
      await this.store.settleInvoice({
        organizationId,
        id,
        status: row.status,
      });
      // A reverted cancel usually means the customer paid first; the read below decides.
      if (
        receipt.status === 'reverted' &&
        row.pendingAction !== 'CANCEL_INVOICE'
      )
        return later(30_000);
    }

    const onChain = await this.chain.invoice(row.vaultAddress, row.invoiceKey);
    if (
      onChain.status !== 'NONE' &&
      (onChain.amount !== BigInt(row.amountAtomic) ||
        onChain.docHash.toLowerCase() !== row.docHash)
    ) {
      // Our key booked something else under this id. Stop and make a human look.
      await this.store.markInvoiceUnknown(organizationId, id);
      return DONE;
    }
    const withdrawn =
      row.invoiceStatus === 'VOID' || row.invoiceStatus === 'EXPIRED';
    switch (onChain.status) {
      case 'NONE':
        if (withdrawn) {
          await this.store.settleInvoice({
            organizationId,
            id,
            status: 'CANCELLED',
          });
          return DONE;
        }
        return this.sendInvoice(
          row,
          {
            fn: 'bookInvoice',
            invoiceKey: row.invoiceKey,
            amount: BigInt(row.amountAtomic),
            docHash: row.docHash,
          },
          now,
        );
      case 'OPEN':
        if (withdrawn)
          return this.sendInvoice(
            row,
            { fn: 'cancelInvoice', invoiceKey: row.invoiceKey },
            now,
          );
        if (row.status !== 'OPEN')
          await this.store.settleInvoice({
            organizationId,
            id,
            status: 'OPEN',
          });
        // Waiting for the customer; the sweep requeues it once paid or withdrawn.
        return DONE;
      case 'CANCELLED':
        await this.store.settleInvoice({
          organizationId,
          id,
          status: 'CANCELLED',
        });
        return DONE;
      case 'PAID':
        return this.postInvoice(binding, row, now);
    }
  }

  private async sendInvoice(
    row: VaultInvoiceRecord,
    call: VaultCall,
    now: Date,
  ): Promise<Next> {
    const state = await this.chain.vaultState(row.vaultAddress);
    const account = await this.agentFor(row.organizationId, state.agent);
    // The owner paused or rotated the agent; it can't book or cancel. Wait for them.
    if (!account) return later(5 * 60_000);
    const gas = await this.gasFor(row.organizationId, account, now);
    if (gas) return gas;
    await this.signRecordBroadcast(account, row.vaultAddress, call, (txHash) =>
      this.store.recordInvoicePending({
        organizationId: row.organizationId,
        id: row.id,
        action: call.fn === 'cancelInvoice' ? 'CANCEL_INVOICE' : 'BOOK_INVOICE',
        txHash,
        sentAt: now,
      }),
    );
    return later(5_000);
  }

  /** Ledger only from a finalized InvoicePaid event for exactly this invoice and amount. */
  private async postInvoice(
    binding: BindingRecord,
    row: VaultInvoiceRecord,
    now: Date,
  ): Promise<Next> {
    const event = await this.chain.invoicePayment(
      row.vaultAddress,
      row.invoiceKey,
      binding.fromBlock,
    );
    if (!event) return later(15_000);
    if (event.amount !== BigInt(row.amountAtomic)) {
      await this.store.markInvoiceUnknown(row.organizationId, row.id);
      return DONE;
    }
    await this.vaults.ensureAsset();
    await this.syncCash(binding, event.blockNumber);
    const posted = await this.journal(
      row.organizationId,
      binding.assetId,
      `vault-invoice:${row.id}`,
      'invoice paid into vault',
      await this.account(row.organizationId, binding.assetId, 'VAULT_CASH'),
      await this.account(
        row.organizationId,
        binding.assetId,
        'INVOICE_RECEIPTS',
      ),
      row.amountAtomic,
    );
    await this.store.markInvoicePaid({
      organizationId: row.organizationId,
      id: row.id,
      payer: event.payer,
      txHash: event.txHash,
      journalId: posted.journal.id,
      paidAt: now,
    });
    return DONE;
  }

  private async giveUpInvoice(organizationId: string, id: string) {
    const row = await this.store.vaultInvoice(organizationId, id);
    if (row && (row.status === 'BOOKING' || row.pendingTxHash))
      await this.store.markInvoiceUnknown(organizationId, id);
    return DONE;
  }

  private async route(
    binding: BindingRecord,
    bill: BillRecord,
    now: Date,
  ): Promise<Next> {
    const { organizationId, id: billId } = bill;
    const state = await this.chain.vaultState(binding.vaultAddress);
    if (!(await this.agentFor(organizationId, state.agent))) {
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
    let screening: Screening;
    try {
      screening = await this.screening.check(payee, now);
    } catch {
      // ADR-0026: a sanctions source that can't answer is never "clear". Sign nothing, look again later.
      await this.store.settle({
        organizationId,
        billId,
        status: 'BOOKED',
        routeReasons: ['SCREENING_UNAVAILABLE'],
      });
      return later(5 * 60_000);
    }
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
      screening,
    });
    if (decision.action === 'HOLD') {
      await this.store.settle({
        organizationId,
        billId,
        status: 'HELD',
        routeReasons: decision.reasons,
      });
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
    const state = await this.chain.vaultState(binding.vaultAddress);
    const account = await this.agentFor(bill.organizationId, state.agent);
    if (!account) return later(5 * 60_000);
    const gas = await this.gasFor(bill.organizationId, account, now);
    if (gas) return gas;
    await this.signRecordBroadcast(
      account,
      binding.vaultAddress,
      call,
      (txHash) =>
        this.store.recordPending({
          organizationId: bill.organizationId,
          billId: bill.id,
          action:
            call.fn === 'book'
              ? 'BOOK'
              : call.fn === 'autopay'
                ? 'AUTOPAY'
                : 'PROPOSE',
          txHash,
          sentAt: now,
        }),
    );
    return later(5_000);
  }

  /**
   * Tops up the business's own agent (never the legacy shared one, funded by hand). Called only
   * after agentFor matched the bound vault's on-chain agent. Null when it can send now.
   */
  private async gasFor(
    organizationId: string,
    account: LocalAccount,
    now: Date,
  ): Promise<Next | null> {
    if (account === this.legacyAgent) return null;
    const state = await this.gas.ensure(
      organizationId,
      account.address.toLowerCase() as Address,
      now,
    );
    if (state === 'READY') return null;
    // ponytail: CAPPED just waits; the vault screen shows the agent's gas balance.
    return later(state === 'WAIT' ? 15_000 : 5 * 60_000);
  }

  /** ADR-0025: business agents pay gas through the USDC adapter when configured; the legacy key only holds CELO. */
  private feeCurrencyFor(account: LocalAccount): Address | undefined {
    if (account === this.legacyAgent) return undefined;
    return this.environment.AGENT_FEE_CURRENCY === 'USDC'
      ? this.environment.CELO_USDC_FEE_ADAPTER
      : undefined;
  }

  /** The key for the vault's on-chain agent: the business's own, else the legacy shared one, else none (paused). */
  private async agentFor(
    organizationId: string,
    onChainAgent: Address,
  ): Promise<LocalAccount | null> {
    const own = await this.signer.accountFor(organizationId);
    if (own.address.toLowerCase() === onChainAgent) return own;
    if (this.legacyAgent?.address.toLowerCase() === onChainAgent)
      return this.legacyAgent;
    return null;
  }

  /**
   * Under the agent's nonce lock: sign, record the hash, then broadcast. A crash after recording
   * leaves a hash we can look up, never a blind resend (ADR-0024).
   */
  private signRecordBroadcast(
    account: LocalAccount,
    vault: Address,
    call: VaultCall,
    record: (txHash: Hex) => Promise<void>,
  ): Promise<void> {
    const address = account.address.toLowerCase() as Address;
    return this.nonces.withNonce(
      this.environment.CELO_CHAIN_ID!,
      address,
      () => this.chain.pendingNonce(address),
      async (nonce, stillLocked) => {
        const { hash, raw } = await this.chain.sign(
          vault,
          call,
          account,
          nonce,
          this.feeCurrencyFor(account),
        );
        await record(hash);
        if (!stillLocked()) return;
        try {
          await this.chain.broadcast(raw);
        } catch {
          // Unknown whether the node took it; the receipt lookup decides.
        }
      },
    );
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
   * Bill payments and invoice payments are skipped here because each bill and invoice posts its own. Every journal is idempotent by reference, so a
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
        const receipt = await this.chain.receipt(vault, t.txHash);
        if (
          !receipt ||
          receipt.invoicePayments.some(
            (p) => p.payer === t.from && p.amount === t.value,
          )
        )
          continue;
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
    code: 'VAULT_CASH' | 'VAULT_FUNDING' | 'VENDOR_BILLS' | 'INVOICE_RECEIPTS',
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
      INVOICE_RECEIPTS: {
        name: 'Invoices paid into pay vault',
        accountType: LedgerAccountType.REVENUE,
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
          AND "topic" IN (${ADVANCE_TOPIC}, ${INVOICE_ADVANCE_TOPIC})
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
        if (Date.now() - this.lastSweep > SWEEP_EVERY_MS) {
          this.lastSweep = Date.now();
          await this.sweepInvoices();
        }
        if (Date.now() - this.lastScreen > SCREEN_EVERY_MS) {
          this.lastScreen = Date.now();
          // ponytail: runs inline with the drain loop; move to its own loop if a sweep gets slow.
          await this.screening.sweep();
        }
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
