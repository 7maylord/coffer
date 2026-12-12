import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { parseEnvironment } from '../config/env.js';
import {
  encodeHeader,
  payToCommitment,
  selectRequirement,
  vendorProfile,
  X402OfferError,
  X402VendorAdapter,
} from './x402.js';

const USDC = '0x01c5c0122039549ad1493b8220cabedd739bc44e';
const PAY_TO = '0x1111111111111111111111111111111111111111';
const entry = (overrides: Record<string, unknown> = {}) => ({
  scheme: 'exact',
  network: 'eip155:11142220',
  amount: '100000',
  asset: USDC,
  payTo: PAY_TO,
  maxTimeoutSeconds: 300,
  extra: { name: 'USDC', version: '2' },
  ...overrides,
});
const required = (...accepts: unknown[]) => ({ x402Version: 2, accepts });
const pinned = { asset: USDC, payTo: PAY_TO, maxAmountAtomic: 1_000_000n };

// ADR-0031: the seller's 402 is untrusted. Anything but the pinned terms must
// produce no offer, so nothing is ever signed for it.
describe('selectRequirement', () => {
  it('accepts the one entry matching the pinned USDC, payee and domain', () => {
    expect(selectRequirement(required(entry()), pinned)).toMatchObject({
      amount: '100000',
    });
  });

  it.each([
    ['another payee', { payTo: '0x2222222222222222222222222222222222222222' }],
    ['another token', { asset: '0x3333333333333333333333333333333333333333' }],
    ['Celo mainnet', { network: 'eip155:42220' }],
    ['another scheme', { scheme: 'upto' }],
    ['another EIP-712 domain', { extra: { name: 'USD Coin', version: '2' } }],
    ['a price above the agent limit', { amount: '1000001' }],
    ['a fractional amount', { amount: '1.5' }],
  ])('refuses %s', (_label, overrides) => {
    expect(selectRequirement(required(entry(overrides)), pinned)).toBeNull();
  });

  it('refuses x402 v1 and unknown top-level keys', () => {
    expect(
      selectRequirement({ x402Version: 1, accepts: [entry()] }, pinned),
    ).toBeNull();
    expect(
      selectRequirement({ ...required(entry()), payNow: true }, pinned),
    ).toBeNull();
  });

  it('refuses two matching entries rather than guessing', () => {
    expect(
      selectRequirement(required(entry(), entry({ amount: '5' })), pinned),
    ).toBeNull();
  });
});

describe('X402VendorAdapter', () => {
  let server: Server;
  let reply: { status: number; header?: unknown } = { status: 402 };
  let seenPaymentHeader = false;
  let url = '';

  beforeAll(async () => {
    server = createServer((request, response) => {
      seenPaymentHeader ||= Boolean(request.headers['payment-signature']);
      if (reply.header !== undefined)
        response.setHeader('PAYMENT-REQUIRED', encodeHeader(reply.header));
      response.statusCode = reply.status;
      response.end('{}');
    });
    await new Promise<void>((resolve) =>
      server.listen(0, '127.0.0.1', resolve),
    );
    url = `http://127.0.0.1:${(server.address() as AddressInfo).port}/classify`;
  });
  afterAll(() => new Promise((resolve) => server.close(resolve)));

  const adapter = () =>
    new X402VendorAdapter(
      parseEnvironment({
        AGENT_VENDOR: 'x402',
        X402_VENDOR_URL: url,
        X402_VENDOR_PAY_TO: PAY_TO,
        CELO_USDC_ADDRESS: USDC,
        CELO_RPC_URL: 'https://rpc.example.test',
        CELO_CHAIN_ID: '11142220',
      }),
    );
  const now = new Date('2026-12-12T10:00:00Z');
  const ask = () =>
    adapter().requestOffer({
      requestDigest: 'a'.repeat(64),
      documentCount: 2,
      classificationProfile: 'financial',
      now,
    });

  it('turns a matching 402 into an offer bound to the pinned payee, without paying', async () => {
    reply = { status: 402, header: required(entry()) };
    const offer = await ask();
    expect(offer).toMatchObject({
      vendorId: `x402:${new URL(url).host}`,
      assetId: `eip155:11142220:erc20:${USDC}`,
      chainId: 'eip155:11142220',
      priceAtomic: '100000',
      recipientCommitment: payToCommitment(PAY_TO),
      controlledTerms: {
        documentCount: 2,
        x402: { payTo: PAY_TO, asset: USDC, maxTimeoutSeconds: 300 },
      },
    });
    expect(offer.controlledTerms.x402?.resource).toContain('documents=2');
    expect(vendorProfile(adapter()['environment']).recipientCommitment).toBe(
      offer.recipientCommitment,
    );
    expect(seenPaymentHeader).toBe(false);
  });

  it('gives no offer when the seller asks to be paid elsewhere or does not ask at all', async () => {
    reply = {
      status: 402,
      header: required(
        entry({ payTo: '0x2222222222222222222222222222222222222222' }),
      ),
    };
    await expect(ask()).rejects.toBeInstanceOf(X402OfferError);
    reply = { status: 200 };
    await expect(ask()).rejects.toBeInstanceOf(X402OfferError);
  });
});

describe('x402 configuration', () => {
  it('refuses a plain-http seller that is not on this machine', () => {
    expect(() =>
      parseEnvironment({
        AGENT_VENDOR: 'x402',
        X402_VENDOR_URL: 'http://seller.example.test/classify',
        X402_VENDOR_PAY_TO: PAY_TO,
        CELO_USDC_ADDRESS: USDC,
        CELO_RPC_URL: 'https://rpc.example.test',
        CELO_CHAIN_ID: '11142220',
      }),
    ).toThrow();
  });

  it('refuses x402 outside Celo Sepolia', () => {
    expect(() =>
      parseEnvironment({
        AGENT_VENDOR: 'x402',
        X402_VENDOR_URL: 'https://seller.example.test',
        X402_VENDOR_PAY_TO: PAY_TO,
        CELO_USDC_ADDRESS: USDC,
        CELO_RPC_URL: 'https://rpc.example.test',
        CELO_CHAIN_ID: '42220',
      }),
    ).toThrow();
  });
});
