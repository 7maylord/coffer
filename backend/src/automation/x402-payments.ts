import { createHash, randomBytes } from 'node:crypto';
import { Inject, Injectable, type OnModuleDestroy } from '@nestjs/common';
import {
  Prisma,
  PrismaClient,
  type X402Payment,
  type X402PaymentState,
} from '@prisma/client';
import { z } from 'zod';
import { APP_ENVIRONMENT, type AppEnvironment } from '../config/env.js';
import { AGENT_SIGNER, type AgentSigner } from '../vault/agent-keys.js';
import { AutomationError, type ServiceOfferView } from './automation.types.js';
import {
  X402_CHAIN,
  type SettlementState,
  type X402Chain,
} from './x402-chain.js';
import {
  CELO_SEPOLIA,
  decodeHeader,
  encodeHeader,
  payToCommitment,
  USDC_DOMAIN,
  X402_NETWORK,
} from './x402.js';

type Hex = `0x${string}`;
const MAX_WINDOW_SECONDS = 300;
const MAX_ATTEMPTS = 3;
const SWEEP_MS = 60_000;
const OPEN: X402PaymentState[] = [
  'SENT',
  'SETTLEMENT_CLAIMED',
  'DECLINED',
  'UNKNOWN',
];

const receiptSchema = z
  .object({ success: z.boolean(), transaction: z.string().max(100) })
  .passthrough();
const deliverableSchema = z
  .object({
    serviceCode: z.literal('document-classification'),
    processedDocuments: z.number().int().min(1).max(100),
    labels: z.array(z.string().max(64)).max(50),
  })
  .strict();

const transferWithAuthorization = {
  TransferWithAuthorization: [
    { name: 'from', type: 'address' },
    { name: 'to', type: 'address' },
    { name: 'value', type: 'uint256' },
    { name: 'validAfter', type: 'uint256' },
    { name: 'validBefore', type: 'uint256' },
    { name: 'nonce', type: 'bytes32' },
  ],
} as const;

type Outcome = {
  state: 'SETTLEMENT_CLAIMED' | 'DECLINED' | 'UNKNOWN';
  claimedTxHash?: string;
  deliverable?: z.infer<typeof deliverableSchema> | null;
  failureCode?: string;
};

/**
 * ADR-0031: signs the approved offer once, records it, sends it once. A payment
 * counts only when the chain shows the authorization used to pay the seller.
 */
@Injectable()
export class X402Payments implements OnModuleDestroy {
  private readonly prisma: PrismaClient;
  private timer?: NodeJS.Timeout;
  private running?: Promise<void>;

  constructor(
    @Inject(APP_ENVIRONMENT) private readonly environment: AppEnvironment,
    @Inject(AGENT_SIGNER) private readonly signer: AgentSigner,
    @Inject(X402_CHAIN) private readonly chain: X402Chain,
  ) {
    this.prisma = new PrismaClient({
      datasourceUrl: environment.DATABASE_URL,
      log: [],
      errorFormat: 'minimal',
    });
  }

  async onModuleDestroy() {
    if (this.timer) clearInterval(this.timer);
    await this.running;
    await this.prisma.$disconnect();
  }

  /** The agent wallet that pays sellers, and its USDC float (ADR-0031). */
  // Read-only and ungated by the live flags: the owner needs the address to fund
  // the float before turning payments on. It never creates or unseals a key.
  async wallet(organizationId: string) {
    const address = await this.signer.addressFor(organizationId);
    const asset = this.environment.CELO_USDC_ADDRESS!;
    return {
      address: address?.toLowerCase() ?? null,
      asset,
      balanceAtomic: address
        ? (await this.chain.usdcBalance(asset, address)).toString()
        : null,
    };
  }

  /** Pays one attempt of an approved purchase. Attempt 1 moves it to PAYMENT_PENDING. */
  async pay(input: {
    organizationId: string;
    purchaseId: string;
    offer: ServiceOfferView;
    attempt: number;
    now: Date;
  }) {
    const env = this.environment;
    const terms = input.offer.controlledTerms.x402;
    if (
      !env.FEATURE_AGENT_EXECUTION ||
      !env.LIVE_TRANSFERS_ENABLED ||
      env.AGENT_VENDOR !== 'x402'
    ) {
      throw new AutomationError(
        'AGENT_DISABLED',
        'x402 payments need agent execution and live transfers enabled',
      );
    }
    // Sign only what was approved and pinned, never what a seller says now.
    if (
      !terms ||
      input.offer.chainId !== X402_NETWORK ||
      terms.payTo !== env.X402_VENDOR_PAY_TO ||
      terms.asset !== env.CELO_USDC_ADDRESS ||
      payToCommitment(terms.payTo) !== input.offer.recipientCommitment
    ) {
      throw new AutomationError(
        'OFFER_INVALID',
        'Offer is not a pinned x402 offer',
      );
    }
    const amount = BigInt(input.offer.priceAtomic);
    const account = await this.signer.accountFor(input.organizationId);
    if ((await this.chain.usdcBalance(terms.asset, account.address)) < amount) {
      throw new AutomationError(
        'FLOAT_TOO_LOW',
        'The agent wallet float is below the purchase amount',
      );
    }
    const { number: fromBlock } = await this.chain.head();
    const nonce = `0x${randomBytes(32).toString('hex')}` as Hex;
    const validBefore = BigInt(
      Math.floor(input.now.getTime() / 1000) +
        Math.min(terms.maxTimeoutSeconds, MAX_WINDOW_SECONDS),
    );
    const message = {
      from: account.address,
      to: terms.payTo as Hex,
      value: amount,
      validAfter: 0n,
      validBefore,
      nonce,
    };
    const signature = await account.signTypedData({
      domain: {
        ...USDC_DOMAIN,
        chainId: CELO_SEPOLIA,
        verifyingContract: terms.asset as Hex,
      },
      types: transferWithAuthorization,
      primaryType: 'TransferWithAuthorization',
      message,
    });
    const authorization = {
      from: account.address.toLowerCase(),
      to: terms.payTo,
      value: amount.toString(),
      validAfter: '0',
      validBefore: validBefore.toString(),
      nonce,
    };

    // Recorded before it leaves. The unique (purchase, attempt) key lets only one
    // signature out; a losing signature is dropped unsent.
    let row: X402Payment;
    try {
      row = await this.prisma.$transaction(async (tx) => {
        if (input.attempt === 1) {
          const moved = await tx.agentPurchase.updateMany({
            where: {
              id: input.purchaseId,
              organizationId: input.organizationId,
              status: 'AWAITING_APPROVAL',
            },
            data: { status: 'PAYMENT_PENDING', version: { increment: 1 } },
          });
          if (moved.count !== 1)
            throw new AutomationError(
              'PURCHASE_NOT_EXECUTABLE',
              'Purchase is already being paid',
            );
        }
        return tx.x402Payment.create({
          data: {
            organizationId: input.organizationId,
            purchaseId: input.purchaseId,
            attempt: input.attempt,
            payer: authorization.from,
            payTo: terms.payTo,
            asset: terms.asset,
            amountAtomic: new Prisma.Decimal(amount.toString()),
            nonce,
            validBefore: new Date(Number(validBefore) * 1000),
            fromBlock: new Prisma.Decimal(fromBlock.toString()),
            authorization,
            signatureDigest: createHash('sha256')
              .update(signature)
              .digest('hex'),
          },
        });
      });
    } catch (error) {
      if (error instanceof AutomationError) throw error;
      if (
        error instanceof Prisma.PrismaClientKnownRequestError &&
        error.code === 'P2002'
      ) {
        throw new AutomationError(
          'PURCHASE_NOT_EXECUTABLE',
          'Purchase is already being paid',
        );
      }
      throw error;
    }

    const outcome = await this.send(
      terms.resource,
      input.offer,
      authorization,
      signature,
    );
    await this.prisma.x402Payment.update({
      where: { id: row.id },
      data: {
        state: outcome.state,
        claimedTxHash: outcome.claimedTxHash ?? null,
        deliverable: outcome.deliverable ?? Prisma.DbNull,
        failureCode: outcome.failureCode ?? null,
      },
    });
    return this.settle(row.id, input.now);
  }

  /** One request, no retry: anything but a clear 402 or a 200 receipt is unknown. */
  private async send(
    resource: string,
    offer: ServiceOfferView,
    authorization: Record<string, string>,
    signature: string,
  ): Promise<Outcome> {
    const terms = offer.controlledTerms.x402!;
    const header = encodeHeader({
      x402Version: 2,
      resource: { url: resource },
      accepted: {
        scheme: 'exact',
        network: X402_NETWORK,
        amount: offer.priceAtomic,
        asset: terms.asset,
        payTo: terms.payTo,
        maxTimeoutSeconds: terms.maxTimeoutSeconds,
        extra: USDC_DOMAIN,
      },
      payload: { signature, authorization },
    });
    let response: Response;
    try {
      response = await fetch(resource, {
        headers: { 'PAYMENT-SIGNATURE': header },
        redirect: 'error',
        signal: AbortSignal.timeout(30_000),
      });
    } catch {
      return { state: 'UNKNOWN', failureCode: 'NO_RESPONSE' };
    }
    if (response.status === 402)
      return { state: 'DECLINED', failureCode: 'SELLER_DECLINED' };
    if (response.status !== 200)
      return { state: 'UNKNOWN', failureCode: `HTTP_${response.status}` };
    const receipt = receiptSchema.safeParse(
      decodeHeader(response.headers.get('payment-response')),
    );
    if (!receipt.success || !receipt.data.success) {
      return { state: 'UNKNOWN', failureCode: 'RECEIPT_UNREADABLE' };
    }
    const body = await response.text().catch(() => '');
    let deliverable: Outcome['deliverable'] = null;
    try {
      const parsed = deliverableSchema.safeParse(
        body.length <= 65_536 ? JSON.parse(body) : null,
      );
      if (parsed.success) deliverable = parsed.data;
    } catch {
      deliverable = null;
    }
    return {
      state: 'SETTLEMENT_CLAIMED',
      claimedTxHash: receipt.data.transaction,
      deliverable,
    };
  }

  /** Checks the chain for one attempt and moves the purchase when the money is final. */
  async settle(paymentId: string, now: Date) {
    const row = await this.prisma.x402Payment.findUniqueOrThrow({
      where: { id: paymentId },
    });
    if (!OPEN.includes(row.state)) return row;
    return this.apply(row, await this.find(row), now);
  }

  private find(row: X402Payment, toBlock?: bigint) {
    return this.chain.findSettlement({
      toBlock,
      asset: row.asset,
      payer: row.payer,
      payTo: row.payTo,
      amountAtomic: BigInt(row.amountAtomic.toFixed()),
      nonce: row.nonce,
      fromBlock: BigInt(row.fromBlock.toFixed()),
    });
  }

  private async apply(row: X402Payment, found: SettlementState, now: Date) {
    if (found.state === 'SETTLED') {
      return this.prisma.$transaction(async (tx) => {
        const settled = await tx.x402Payment.update({
          where: { id: row.id },
          data: { state: 'SETTLED', settledTxHash: found.txHash },
        });
        await tx.agentPurchase.updateMany({
          where: {
            id: row.purchaseId,
            organizationId: row.organizationId,
            status: 'PAYMENT_PENDING',
          },
          data: {
            status: 'COMPLETED',
            paymentTxHash: found.txHash,
            deliverable: row.deliverable ?? Prisma.DbNull,
            // Paid, but the seller's reply was lost or unreadable: a person follows up.
            failureCode: row.deliverable ? null : 'DELIVERABLE_MISSING',
            completedAt: now,
            version: { increment: 1 },
          },
        });
        return settled;
      });
    }
    if (found.state === 'MISMATCH') {
      return this.prisma.$transaction(async (tx) => {
        const mismatched = await tx.x402Payment.update({
          where: { id: row.id },
          data: {
            state: 'MISMATCH',
            settledTxHash: found.txHash,
            failureCode: 'PAYMENT_MISMATCH',
          },
        });
        await tx.agentPurchase.updateMany({
          where: {
            id: row.purchaseId,
            organizationId: row.organizationId,
            status: 'PAYMENT_PENDING',
          },
          data: {
            status: 'FAILED',
            failureCode: 'PAYMENT_MISMATCH',
            version: { increment: 1 },
          },
        });
        return mismatched;
      });
    }
    return row;
  }

  /**
   * Resolves every open attempt from the chain. A signature that is past
   * `validBefore` and still unused can never move money, so only then does a
   * decline get a new attempt and an unknown one fail.
   */
  async reconcileOnce(now = new Date()) {
    // ponytail: first 100 open attempts across businesses; page past that.
    const open = await this.prisma.x402Payment.findMany({
      where: { state: { in: OPEN } },
      orderBy: { createdAt: 'asc' },
      take: 100,
    });
    for (const row of open) {
      try {
        await this.reconcile(row, now);
      } catch {
        // Retried on the next sweep.
      }
    }
  }

  private async reconcile(row: X402Payment, now: Date) {
    const head = await this.chain.head();
    const found = await this.find(row, head.number);
    if (found.state !== 'UNUSED') return this.apply(row, found, now);
    // Dead only by the chain's own clock: once a block is past validBefore, the
    // token refuses this authorization, and nothing used it up to that block.
    // A stale RPC shows an old head, so it waits instead of retrying early.
    if (head.timestamp.getTime() <= row.validBefore.getTime()) return row;

    const declined = row.state === 'DECLINED';
    // Claim the dead attempt first so two sweeps can't both retry it.
    const claimed = await this.prisma.x402Payment.updateMany({
      where: { id: row.id, state: row.state },
      data: {
        state: 'EXPIRED',
        failureCode: declined ? 'SELLER_DECLINED' : 'PAYMENT_EXPIRED',
      },
    });
    if (claimed.count !== 1) return row;
    if (!declined || row.attempt >= MAX_ATTEMPTS) {
      return this.failPurchase(
        row,
        declined ? 'SELLER_DECLINED' : 'PAYMENT_EXPIRED',
      );
    }
    // A retry is a new signature: the approval, offer and agent are checked again,
    // exactly as on the first execute. No verifier, no retry.
    let offer: ServiceOfferView;
    try {
      if (!this.retryVerifier) throw new Error('No retry verifier');
      offer = await this.retryVerifier(row.organizationId, row.purchaseId, now);
    } catch (error) {
      return this.failPurchase(
        row,
        error instanceof AutomationError ? error.code : 'RETRY_NOT_APPROVED',
      );
    }
    try {
      return await this.pay({
        organizationId: row.organizationId,
        purchaseId: row.purchaseId,
        offer,
        attempt: row.attempt + 1,
        now,
      });
    } catch (error) {
      // pay() raises AutomationError only before anything is signed or sent.
      if (error instanceof AutomationError) {
        return this.failPurchase(row, error.code);
      }
      // Anything else may have happened after the new attempt was recorded and
      // sent: leave the purchase pending for the sweep. If no new attempt
      // exists, nothing left, so reopen the decline to retry next sweep.
      const next = await this.prisma.x402Payment.findUnique({
        where: {
          purchaseId_attempt: {
            purchaseId: row.purchaseId,
            attempt: row.attempt + 1,
          },
        },
      });
      if (!next) {
        await this.prisma.x402Payment.updateMany({
          where: { id: row.id, state: 'EXPIRED' },
          data: { state: 'DECLINED', failureCode: 'SELLER_DECLINED' },
        });
      }
      return row;
    }
  }

  private retryVerifier?: (
    organizationId: string,
    purchaseId: string,
    now: Date,
  ) => Promise<ServiceOfferView>;

  /** Set by AutomationService: re-runs the execute-time checks before a retry signs. */
  useRetryVerifier(verifier: NonNullable<X402Payments['retryVerifier']>) {
    this.retryVerifier = verifier;
  }

  private async failPurchase(row: X402Payment, failureCode: string) {
    await this.prisma.agentPurchase.updateMany({
      where: {
        id: row.purchaseId,
        organizationId: row.organizationId,
        status: 'PAYMENT_PENDING',
      },
      data: { status: 'FAILED', failureCode, version: { increment: 1 } },
    });
    return this.prisma.x402Payment.findUniqueOrThrow({ where: { id: row.id } });
  }

  start(): void {
    const tick = () => {
      this.running ??= this.reconcileOnce()
        .catch(() => undefined)
        .finally(() => (this.running = undefined));
    };
    tick();
    this.timer ??= setInterval(tick, SWEEP_MS);
  }
}
