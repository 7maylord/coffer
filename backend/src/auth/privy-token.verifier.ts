import { Inject, Injectable } from '@nestjs/common';
import { createRemoteJWKSet, jwtVerify } from 'jose';
import { z } from 'zod';
import { APP_ENVIRONMENT, type AppEnvironment } from '../config/env.js';

export type PrivyIdentity = {
  privyDid: string;
  email: string | null;
  wallets: string[];
};

export class PrivyNotConfigured extends Error {}
export class PrivyTokenRejected extends Error {}

// Privy's identity token carries linked accounts as a JSON string. Only verified
// email and Ethereum wallet entries matter; anything else is ignored.
const linkedAccountsSchema = z.array(
  z.union([
    z.object({
      type: z.literal('email'),
      address: z.string().email().max(254),
    }),
    z.object({
      type: z.literal('wallet'),
      chain_type: z.literal('ethereum'),
      address: z.string().regex(/^0x[0-9a-fA-F]{40}$/),
    }),
    z.object({ type: z.string() }),
  ]),
);

const privyIssuer = 'privy.io';

@Injectable()
export class PrivyTokenVerifier {
  // Fetched from Privy, cached, and refetched when a token names an unknown key (rotation).
  private keys: ReturnType<typeof createRemoteJWKSet> | null = null;

  constructor(
    @Inject(APP_ENVIRONMENT) private readonly environment: AppEnvironment,
  ) {}

  async verify(
    accessToken: string,
    identityToken: string,
  ): Promise<PrivyIdentity> {
    const appId = this.environment.PRIVY_APP_ID;
    if (!appId) throw new PrivyNotConfigured();
    this.keys ??= createRemoteJWKSet(
      new URL(
        this.environment.PRIVY_JWKS_URL ??
          `https://auth.privy.io/api/v1/apps/${encodeURIComponent(appId)}/jwks.json`,
      ),
    );
    const key = this.keys;
    const options = {
      algorithms: ['ES256'],
      issuer: privyIssuer,
      audience: appId,
    };
    let access, identity;
    try {
      access = await jwtVerify(accessToken, key, options);
      identity = await jwtVerify(identityToken, key, options);
    } catch {
      throw new PrivyTokenRejected();
    }
    const privyDid = access.payload.sub;
    if (!privyDid || identity.payload.sub !== privyDid) {
      throw new PrivyTokenRejected();
    }
    let accounts: z.infer<typeof linkedAccountsSchema>;
    try {
      const raw = identity.payload.linked_accounts;
      accounts = linkedAccountsSchema.parse(
        typeof raw === 'string' ? JSON.parse(raw) : raw,
      );
    } catch {
      throw new PrivyTokenRejected();
    }
    let email: string | null = null;
    const wallets = new Set<string>();
    for (const account of accounts) {
      if (account.type === 'email' && 'address' in account) {
        email ??= account.address.toLowerCase();
      } else if ('chain_type' in account) {
        wallets.add(account.address.toLowerCase());
      }
    }
    return { privyDid, email, wallets: [...wallets] };
  }
}
