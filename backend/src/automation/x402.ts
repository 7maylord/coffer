/**
 * ADR-0031: x402 v2 buyer for Celo Sepolia USDC (EIP-3009, scheme "exact").
 * The seller's 402 is untrusted; only an entry matching the pinned terms becomes an offer.
 */
import { createHash } from 'node:crypto';
import { Inject, Injectable } from '@nestjs/common';
import { z } from 'zod';
import { APP_ENVIRONMENT, type AppEnvironment } from '../config/env.js';
import {
  MOCK_SERVICE_CODE,
  MOCK_VENDOR_ID,
  MOCK_VENDOR_RECIPIENT_COMMITMENT,
} from './mock-vendor.adapter.js';
import type {
  MockVendorAdapter,
  ServiceOfferView,
  VendorOffer,
} from './automation.types.js';

export const CELO_SEPOLIA = 11_142_220;
export const X402_NETWORK = `eip155:${CELO_SEPOLIA}`;
/** The EIP-712 domain of Celo Sepolia USDC, pinned rather than taken from the seller. */
export const USDC_DOMAIN = { name: 'USDC', version: '2' } as const;
const OFFER_TTL_MS = 60 * 60_000;

const sha256 = (value: string) =>
  createHash('sha256').update(value).digest('hex');
export const payToCommitment = (payTo: string) =>
  sha256(`coffer:x402-pay-to:v1:${payTo.toLowerCase()}`);

/** What a purchase may be bought with: the seeded mock, or one pinned x402 seller. */
export type VendorProfile = {
  vendorId: string;
  assetId: string;
  chainId: string;
  recipientCommitment: string;
};

export function vendorProfile(env: AppEnvironment): VendorProfile {
  if (env.AGENT_VENDOR !== 'x402') {
    return {
      vendorId: MOCK_VENDOR_ID,
      assetId: 'mock:base:usdc',
      chainId: 'mock:base',
      recipientCommitment: MOCK_VENDOR_RECIPIENT_COMMITMENT,
    };
  }
  return {
    vendorId: `x402:${new URL(env.X402_VENDOR_URL!).host}`,
    assetId: `eip155:${CELO_SEPOLIA}:erc20:${env.CELO_USDC_ADDRESS!}`,
    chainId: X402_NETWORK,
    recipientCommitment: payToCommitment(env.X402_VENDOR_PAY_TO!),
  };
}

const address = z.string().regex(/^0x[0-9a-fA-F]{40}$/);
const requirementSchema = z
  .object({
    scheme: z.string(),
    network: z.string(),
    amount: z.string().regex(/^[1-9][0-9]{0,77}$/),
    asset: address,
    payTo: address,
    maxTimeoutSeconds: z.number().int().positive(),
    extra: z.record(z.string(), z.unknown()).optional(),
  })
  .passthrough();
export type PaymentRequirement = z.infer<typeof requirementSchema>;

const paymentRequiredSchema = z
  .object({
    x402Version: z.literal(2),
    error: z.string().optional(),
    resource: z.object({ url: z.string() }).passthrough().optional(),
    accepts: z.array(requirementSchema).min(1).max(20),
    extensions: z.unknown().optional(),
  })
  .strict();

/** Decodes a base64 JSON header; null when it isn't one. */
export function decodeHeader(value: string | null): unknown {
  if (!value || value.length > 16_384) return null;
  try {
    return JSON.parse(Buffer.from(value, 'base64').toString('utf8'));
  } catch {
    return null;
  }
}

export const encodeHeader = (value: unknown) =>
  Buffer.from(JSON.stringify(value), 'utf8').toString('base64');

/** The single accepts entry Coffer may pay, or null. */
export function selectRequirement(
  paymentRequired: unknown,
  pinned: { asset: string; payTo: string; maxAmountAtomic: bigint },
): PaymentRequirement | null {
  const parsed = paymentRequiredSchema.safeParse(paymentRequired);
  if (!parsed.success) return null;
  const matches = parsed.data.accepts.filter(
    (entry) =>
      entry.scheme === 'exact' &&
      entry.network === X402_NETWORK &&
      entry.asset.toLowerCase() === pinned.asset.toLowerCase() &&
      entry.payTo.toLowerCase() === pinned.payTo.toLowerCase() &&
      entry.extra?.name === USDC_DOMAIN.name &&
      entry.extra?.version === USDC_DOMAIN.version &&
      BigInt(entry.amount) <= pinned.maxAmountAtomic,
  );
  return matches.length === 1 ? matches[0]! : null;
}

export class X402OfferError extends Error {}

/** Reads the seller's 402 into an offer. Payment happens later, on the approved offer only. */
@Injectable()
export class X402VendorAdapter implements MockVendorAdapter {
  constructor(
    @Inject(APP_ENVIRONMENT) private readonly environment: AppEnvironment,
  ) {}

  resourceUrl(documentCount: number, profile: 'standard' | 'financial') {
    const url = new URL(this.environment.X402_VENDOR_URL!);
    url.searchParams.set('documents', String(documentCount));
    url.searchParams.set('profile', profile);
    return url.toString();
  }

  async requestOffer(input: {
    requestDigest: string;
    documentCount: number;
    classificationProfile: 'standard' | 'financial';
    now: Date;
  }): Promise<VendorOffer> {
    const profile = vendorProfile(this.environment);
    const resource = this.resourceUrl(
      input.documentCount,
      input.classificationProfile,
    );
    // No payment is attached, so this request can't move money.
    const response = await fetch(resource, {
      redirect: 'error',
      signal: AbortSignal.timeout(10_000),
    });
    if (response.status !== 402)
      throw new X402OfferError('Seller did not ask for payment');
    const requirement = selectRequirement(
      decodeHeader(response.headers.get('payment-required')),
      {
        asset: this.environment.CELO_USDC_ADDRESS!,
        payTo: this.environment.X402_VENDOR_PAY_TO!,
        maxAmountAtomic: 2n ** 96n,
      },
    );
    if (!requirement)
      throw new X402OfferError('No acceptable x402 payment option');
    return {
      vendorId: profile.vendorId,
      externalOfferId: sha256(JSON.stringify([resource, requirement])),
      serviceCode: MOCK_SERVICE_CODE,
      requestDigest: input.requestDigest,
      assetId: profile.assetId,
      chainId: profile.chainId,
      priceAtomic: requirement.amount,
      recipientCommitment: payToCommitment(requirement.payTo),
      expiresAt: new Date(input.now.getTime() + OFFER_TTL_MS).toISOString(),
      controlledTerms: {
        documentCount: input.documentCount,
        classificationProfile: input.classificationProfile,
        deliverable: 'classification-labels',
        x402: {
          resource,
          payTo: requirement.payTo.toLowerCase(),
          asset: requirement.asset.toLowerCase(),
          maxTimeoutSeconds: requirement.maxTimeoutSeconds,
        },
      },
    };
  }

  fulfill(_offer: ServiceOfferView): never {
    throw new Error('x402 offers are paid through X402Payer, not fulfill');
  }
}
