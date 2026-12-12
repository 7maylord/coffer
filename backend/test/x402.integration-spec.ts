import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { randomBytes, randomUUID } from 'node:crypto';
import { PrismaClient } from '@prisma/client';
import { verifyTypedData, type LocalAccount } from 'viem';
import { generatePrivateKey, privateKeyToAccount } from 'viem/accounts';
import { parseEnvironment } from '../src/config/env.js';
import type { ServiceOfferView } from '../src/automation/automation.types.js';
import type { X402Chain } from '../src/automation/x402-chain.js';
import { X402Payments } from '../src/automation/x402-payments.js';
import {
  decodeHeader,
  encodeHeader,
  payToCommitment,
} from '../src/automation/x402.js';

const USDC = '0x01c5c0122039549ad1493b8220cabedd739bc44e';
const PAY_TO = '0x1111111111111111111111111111111111111111';
const NETWORK = 'eip155:11142220';

type Authorization = {
  from: `0x${string}`;
  to: `0x${string}`;
  value: string;
  validAfter: string;
  validBefore: string;
  nonce: `0x${string}`;
};
type Behaviour = 'settle' | 'decline' | 'reset' | 'lost-reply' | 'wrong-payee';

/** ADR-0031: the seller is untrusted and the chain is the only proof of payment. */
describe('x402 payments (in-process seller, fake chain)', () => {
  const prisma = new PrismaClient({
    datasourceUrl: parseEnvironment().DATABASE_URL,
  });
  // Fake chain: which authorizations were used, and whom they paid.
  const used = new Map<string, { to: string; value: bigint; tx: string }>();
  let float = 10_000_000n;
  // The chain's own clock; a stale RPC is simulated by not moving it.
  let chainTime = Date.now();
  const chain: X402Chain = {
    usdcBalance: async () => float,
    head: async () => ({ number: 100n, timestamp: new Date(chainTime) }),
    findSettlement: async ({ nonce, payTo, amountAtomic }) => {
      const hit = used.get(nonce);
      if (!hit) return { state: 'UNUSED' };
      return hit.to === payTo && hit.value === amountAtomic
        ? { state: 'SETTLED', txHash: hit.tx }
        : { state: 'MISMATCH', txHash: hit.tx };
    },
  };

  let server: Server;
  let url = '';
  let behaviour: Behaviour = 'settle';
  // Paid requests per payer, so one test's leftovers don't count in another's.
  const requests = new Map<string, number>();
  // One wallet per business, like the sealed keystore.
  const wallets = new Map<string, LocalAccount>();
  const walletFor = (organizationId: string) => {
    if (!wallets.has(organizationId))
      wallets.set(organizationId, privateKeyToAccount(generatePrivateKey()));
    return wallets.get(organizationId)!;
  };
  let signatureValid = false;

  beforeAll(async () => {
    server = createServer((request, response) => {
      void (async () => {
        const header = request.headers['payment-signature'];
        if (typeof header !== 'string') {
          response.statusCode = 402;
          response.end('{}');
          return;
        }
        const payment = decodeHeader(header) as {
          payload: { signature: `0x${string}`; authorization: Authorization };
        };
        const auth = payment.payload.authorization;
        requests.set(
          auth.from.toLowerCase(),
          (requests.get(auth.from.toLowerCase()) ?? 0) + 1,
        );
        signatureValid = await verifyTypedData({
          address: auth.from,
          domain: {
            name: 'USDC',
            version: '2',
            chainId: 11_142_220,
            verifyingContract: USDC,
          },
          types: {
            TransferWithAuthorization: [
              { name: 'from', type: 'address' },
              { name: 'to', type: 'address' },
              { name: 'value', type: 'uint256' },
              { name: 'validAfter', type: 'uint256' },
              { name: 'validBefore', type: 'uint256' },
              { name: 'nonce', type: 'bytes32' },
            ],
          },
          primaryType: 'TransferWithAuthorization',
          message: {
            ...auth,
            value: BigInt(auth.value),
            validAfter: BigInt(auth.validAfter),
            validBefore: BigInt(auth.validBefore),
          },
          signature: payment.payload.signature,
        });
        const settleOnChain = (to = auth.to) =>
          used.set(auth.nonce, {
            to,
            value: BigInt(auth.value),
            tx: `0x${'ab'.repeat(32)}`,
          });
        if (behaviour === 'decline') {
          response.statusCode = 402;
          response.end('{}');
        } else if (behaviour === 'reset') {
          request.socket.destroy();
        } else if (behaviour === 'lost-reply') {
          settleOnChain();
          request.socket.destroy();
        } else {
          settleOnChain(
            behaviour === 'wrong-payee'
              ? '0x2222222222222222222222222222222222222222'
              : auth.to,
          );
          response.setHeader(
            'PAYMENT-RESPONSE',
            encodeHeader({
              success: true,
              transaction: `0x${'ab'.repeat(32)}`,
              network: NETWORK,
              payer: auth.from,
            }),
          );
          response.setHeader('content-type', 'application/json');
          response.end(
            JSON.stringify({
              serviceCode: 'document-classification',
              processedDocuments: 1,
              labels: ['invoice'],
            }),
          );
        }
      })();
    });
    await new Promise<void>((resolve) =>
      server.listen(0, '127.0.0.1', resolve),
    );
    url = `http://127.0.0.1:${(server.address() as AddressInfo).port}/classify`;
  });

  afterAll(async () => {
    await new Promise((resolve) => server.close(resolve));
    await prisma.$disconnect();
  });

  // Retries re-run the execute checks; here they return the approved offer or refuse.
  const approved = new Map<string, ServiceOfferView>();
  let approvalStillHolds = true;
  function payments() {
    const environment = parseEnvironment({
      DATABASE_URL: process.env.DATABASE_URL,
      AGENT_VENDOR: 'x402',
      FEATURE_AGENT_EXECUTION: 'true',
      LIVE_TRANSFERS_ENABLED: 'true',
      CELO_VAULT_ENABLED: 'true',
      CELO_VAULT_FACTORY: '0x4444444444444444444444444444444444444444',
      ENCRYPTION_KEY_BASE64: Buffer.alloc(32, 7).toString('base64'),
      X402_VENDOR_URL: url,
      X402_VENDOR_PAY_TO: PAY_TO,
      CELO_USDC_ADDRESS: USDC,
      CELO_RPC_URL: 'https://rpc.example.test',
      CELO_CHAIN_ID: '11142220',
    });
    const instance = new X402Payments(
      environment,
      {
        accountFor: async (organizationId) => walletFor(organizationId),
        addressFor: async (organizationId) =>
          wallets.get(organizationId)?.address ?? null,
      },
      chain,
    );
    instance.useRetryVerifier(async (_organizationId, purchaseId) => {
      const offer = approved.get(purchaseId);
      if (!offer || !approvalStillHolds) throw new Error('Approval expired');
      return offer;
    });
    return instance;
  }

  /** An approved x402 purchase, as executePurchase hands it over. */
  async function approvedPurchase(priceAtomic = '100000') {
    const { id: organizationId } = await prisma.organization.create({
      data: { slug: `x402-${randomUUID()}`, name: 'x402 Fixture' },
    });
    const agentAccount = walletFor(organizationId);
    const paidRequests = () =>
      requests.get(agentAccount.address.toLowerCase()) ?? 0;
    const { id: ownerUserId } = await prisma.user.create({
      data: { displayName: 'x402 Owner' },
    });
    const agent = await prisma.agentIdentity.create({
      data: {
        organizationId,
        ownerUserId,
        purpose: 'classify',
        provider: 'coffer',
        allowedActions: ['purchase:document-classification'],
        assetId: `eip155:11142220:erc20:${USDC}`,
        chainId: NETWORK,
        maxAmountAtomic: '1000000',
        rollingBudgetAtomic: '1000000',
        vendorAllowlist: ['x402:seller'],
        expiresAt: new Date(Date.now() + 86_400_000),
      },
    });
    const controlledTerms = {
      documentCount: 1,
      classificationProfile: 'financial' as const,
      deliverable: 'classification-labels' as const,
      x402: {
        resource: url,
        payTo: PAY_TO,
        asset: USDC,
        maxTimeoutSeconds: 300,
      },
    };
    const offerRow = await prisma.serviceOffer.create({
      data: {
        organizationId,
        agentId: agent.id,
        vendorId: 'x402:seller',
        externalOfferId: randomUUID(),
        serviceCode: 'document-classification',
        requestDigest: 'a'.repeat(64),
        offerDigest: randomBytes(32).toString('hex'),
        assetId: agent.assetId,
        chainId: NETWORK,
        priceAtomic,
        recipientCommitment: payToCommitment(PAY_TO),
        controlledTerms,
        expiresAt: new Date(Date.now() + 3_600_000),
      },
    });
    const purchase = await prisma.agentPurchase.create({
      data: {
        organizationId,
        agentId: agent.id,
        offerId: offerRow.id,
        status: 'AWAITING_APPROVAL',
        requestDigest: 'b'.repeat(64),
      },
    });
    const offer: ServiceOfferView = {
      id: offerRow.id,
      organizationId,
      agentId: agent.id,
      vendorId: offerRow.vendorId,
      externalOfferId: offerRow.externalOfferId,
      serviceCode: offerRow.serviceCode,
      requestDigest: offerRow.requestDigest,
      offerDigest: offerRow.offerDigest,
      assetId: offerRow.assetId,
      chainId: offerRow.chainId,
      priceAtomic,
      recipientCommitment: offerRow.recipientCommitment,
      expiresAt: offerRow.expiresAt,
      controlledTerms,
    };
    approved.set(purchase.id, offer);
    const pay = () =>
      payments().pay({
        organizationId,
        purchaseId: purchase.id,
        offer,
        attempt: 1,
        now: new Date(),
      });
    const read = () =>
      prisma.agentPurchase.findUniqueOrThrow({
        where: { id: purchase.id },
        include: { x402Payments: true },
      });
    const instance = payments();
    const reconcile = (secondsFromNow: number, chainMoves = true) => {
      const at = Date.now() + secondsFromNow * 1000;
      if (chainMoves) chainTime = at;
      return instance.reconcileOnce(new Date(at));
    };
    return { pay, read, reconcile, paidRequests };
  }

  beforeEach(() => {
    behaviour = 'settle';
    signatureValid = false;
    float = 10_000_000n;
    chainTime = Date.now();
    approvalStillHolds = true;
  });

  it('pays once with a valid agent signature and completes only after the chain shows it', async () => {
    const { pay, read, paidRequests } = await approvedPurchase();
    await pay();
    const purchase = await read();
    expect(signatureValid).toBe(true);
    expect(paidRequests()).toBe(1);
    expect(purchase).toMatchObject({
      status: 'COMPLETED',
      paymentTxHash: `0x${'ab'.repeat(32)}`,
      deliverable: { labels: ['invoice'] },
    });
    expect(purchase.x402Payments).toHaveLength(1);
    expect(purchase.x402Payments[0]).toMatchObject({
      state: 'SETTLED',
      payTo: PAY_TO,
      amountAtomic: expect.anything(),
    });
  });

  it('signs nothing when the agent float is below the price', async () => {
    float = 99_999n;
    const { pay, read, paidRequests } = await approvedPurchase();
    await expect(pay()).rejects.toMatchObject({ code: 'FLOAT_TOO_LOW' });
    expect(paidRequests()).toBe(0);
    expect(await read()).toMatchObject({
      status: 'AWAITING_APPROVAL',
      x402Payments: [],
    });
  });

  it('never resends after a dropped connection and leaves the money unknown, not failed', async () => {
    behaviour = 'reset';
    const { pay, read, paidRequests } = await approvedPurchase();
    await pay();
    const purchase = await read();
    expect(paidRequests()).toBe(1);
    expect(purchase.status).toBe('PAYMENT_PENDING');
    expect(purchase.x402Payments[0]).toMatchObject({
      state: 'UNKNOWN',
      failureCode: 'NO_RESPONSE',
    });
  });

  it('finds a payment the seller settled even when its reply was lost', async () => {
    behaviour = 'lost-reply';
    const { pay, read, paidRequests } = await approvedPurchase();
    await pay();
    expect(await read()).toMatchObject({
      status: 'COMPLETED',
      failureCode: 'DELIVERABLE_MISSING',
      x402Payments: [expect.objectContaining({ state: 'SETTLED' })],
    });
    expect(paidRequests()).toBe(1);
  });

  it('records a decline without paying or retrying', async () => {
    behaviour = 'decline';
    const { pay, read, paidRequests } = await approvedPurchase();
    await pay();
    expect(paidRequests()).toBe(1);
    expect(await read()).toMatchObject({
      status: 'PAYMENT_PENDING',
      x402Payments: [expect.objectContaining({ state: 'DECLINED' })],
    });
  });

  it('does not count a "success" that paid someone else', async () => {
    behaviour = 'wrong-payee';
    const { pay, read } = await approvedPurchase();
    await pay();
    expect(await read()).toMatchObject({
      status: 'FAILED',
      failureCode: 'PAYMENT_MISMATCH',
      paymentTxHash: null,
    });
  });

  it('lets only one of two concurrent executes send a signature', async () => {
    const { pay, read, paidRequests } = await approvedPurchase();
    const results = await Promise.allSettled([pay(), pay()]);
    expect(results.filter((r) => r.status === 'fulfilled')).toHaveLength(1);
    expect(paidRequests()).toBe(1);
    expect((await read()).x402Payments).toHaveLength(1);
  });

  // ADR-0031: an unused signature stays valid until validBefore, so a retry
  // signed earlier could be settled alongside it: both would pay.
  it('retries a decline only after the old signature expired unused, then completes', async () => {
    behaviour = 'decline';
    const { pay, read, reconcile, paidRequests } = await approvedPurchase();
    await pay();
    await reconcile(60);
    expect(paidRequests()).toBe(1);
    behaviour = 'settle';
    await reconcile(600);
    const purchase = await read();
    expect(paidRequests()).toBe(2);
    expect(purchase.status).toBe('COMPLETED');
    const [first, second] = purchase.x402Payments.sort(
      (a, b) => a.attempt - b.attempt,
    );
    expect(first).toMatchObject({
      state: 'EXPIRED',
      failureCode: 'SELLER_DECLINED',
    });
    expect(second).toMatchObject({ attempt: 2, state: 'SETTLED' });
    expect(second!.nonce).not.toBe(first!.nonce);
  });

  it('gives up after three declines', async () => {
    behaviour = 'decline';
    const { pay, read, reconcile, paidRequests } = await approvedPurchase();
    await pay();
    await reconcile(600);
    await reconcile(1200);
    await reconcile(1800);
    expect(paidRequests()).toBe(3);
    expect(await read()).toMatchObject({
      status: 'FAILED',
      failureCode: 'SELLER_DECLINED',
    });
  });

  it('never retries an unknown outcome: once expired unused it fails', async () => {
    behaviour = 'reset';
    const { pay, read, reconcile, paidRequests } = await approvedPurchase();
    await pay();
    await reconcile(600);
    expect(paidRequests()).toBe(1);
    expect(await read()).toMatchObject({
      status: 'FAILED',
      failureCode: 'PAYMENT_EXPIRED',
      x402Payments: [expect.objectContaining({ state: 'EXPIRED' })],
    });
  });

  it('settles a "declined" attempt the seller paid anyway, without retrying', async () => {
    behaviour = 'decline';
    const { pay, read, reconcile, paidRequests } = await approvedPurchase();
    await pay();
    const [declined] = (await read()).x402Payments;
    used.set(declined!.nonce, {
      to: PAY_TO,
      value: 100_000n,
      tx: `0x${'cd'.repeat(32)}`,
    });
    await reconcile(600);
    expect(paidRequests()).toBe(1);
    expect(await read()).toMatchObject({
      status: 'COMPLETED',
      paymentTxHash: `0x${'cd'.repeat(32)}`,
    });
  });

  it('shows each business its own agent wallet and float', async () => {
    const instance = payments();
    const [a, b] = [randomUUID(), randomUUID()];
    // No key yet: the read shows nothing rather than creating one.
    expect(await instance.wallet(a)).toEqual({
      address: null,
      asset: USDC,
      balanceAtomic: null,
    });
    expect(wallets.has(a)).toBe(false);
    walletFor(a);
    walletFor(b);
    const walletA = await instance.wallet(a);
    expect(walletA).toEqual({
      address: walletFor(a).address.toLowerCase(),
      asset: USDC,
      balanceAtomic: '10000000',
    });
    expect((await instance.wallet(b)).address).not.toBe(walletA.address);
  });

  it('waits while the RPC still shows a head before validBefore, however late our clock says it is', async () => {
    behaviour = 'decline';
    const { pay, read, reconcile, paidRequests } = await approvedPurchase();
    await pay();
    await reconcile(3600, false);
    expect(paidRequests()).toBe(1);
    expect((await read()).x402Payments[0]).toMatchObject({ state: 'DECLINED' });
  });

  it('does not sign a retry once the approval no longer holds', async () => {
    behaviour = 'decline';
    const { pay, read, reconcile, paidRequests } = await approvedPurchase();
    await pay();
    approvalStillHolds = false;
    await reconcile(600);
    expect(paidRequests()).toBe(1);
    expect(await read()).toMatchObject({
      status: 'FAILED',
      failureCode: 'RETRY_NOT_APPROVED',
    });
  });
});
