import { exportSPKI, generateKeyPair, SignJWT, type CryptoKey } from 'jose';
import { parseEnvironment } from '../config/env.js';
import {
  PrivyNotConfigured,
  PrivyTokenRejected,
  PrivyTokenVerifier,
} from './privy-token.verifier.js';

const APP_ID = 'app-under-test';
const DID = 'did:privy:alice';
const WALLET = `0x${'Ab'.repeat(20)}`;
const linked = JSON.stringify([
  { type: 'email', address: 'Alice@Example.com', verified_at: 1 },
  { type: 'wallet', chain_type: 'ethereum', address: WALLET, verified_at: 1 },
  { type: 'wallet', chain_type: 'solana', address: 'So1ana', verified_at: 1 },
  { type: 'google_oauth', subject: 'g-1', verified_at: 1 },
]);

const b64 = (value: object) =>
  Buffer.from(JSON.stringify(value)).toString('base64url');

describe('PrivyTokenVerifier', () => {
  let privateKey: CryptoKey;
  let publicPem: string;
  let verifier: PrivyTokenVerifier;

  beforeAll(async () => {
    const pair = await generateKeyPair('ES256');
    privateKey = pair.privateKey;
    publicPem = await exportSPKI(pair.publicKey);
    verifier = new PrivyTokenVerifier(
      parseEnvironment({
        PRIVY_APP_ID: APP_ID,
        // As pasted into .env on one line.
        PRIVY_VERIFICATION_KEY: publicPem.replace(/\n/g, '\\n'),
      }),
    );
  });

  function token(
    claims: Record<string, unknown> = {},
    options: { aud?: string; iss?: string; exp?: string | number } = {},
  ) {
    return new SignJWT(claims)
      .setProtectedHeader({ alg: 'ES256' })
      .setSubject((claims.sub as string | undefined) ?? DID)
      .setIssuer(options.iss ?? 'privy.io')
      .setAudience(options.aud ?? APP_ID)
      .setIssuedAt()
      .setExpirationTime(options.exp ?? '1h')
      .sign(privateKey);
  }

  const identity = (claims: Record<string, unknown> = {}) =>
    token({ linked_accounts: linked, ...claims });

  it('returns the verified email and Ethereum wallets, lowercased, ignoring other accounts', async () => {
    await expect(
      verifier.verify(await token(), await identity()),
    ).resolves.toEqual({
      privyDid: DID,
      email: 'alice@example.com',
      wallets: [WALLET.toLowerCase()],
    });
  });

  it.each([
    ['a token minted for another Privy app', { aud: 'other-app' }],
    ['a token from another issuer', { iss: 'evil.example' }],
    ['an expired token', { exp: Math.floor(Date.now() / 1000) - 60 }],
  ])('rejects %s', async (_name, options) => {
    await expect(
      verifier.verify(await token({}, options), await identity()),
    ).rejects.toBeInstanceOf(PrivyTokenRejected);
  });

  it('rejects an unsigned alg:none token', async () => {
    const unsigned = `${b64({ alg: 'none' })}.${b64({
      sub: DID,
      iss: 'privy.io',
      aud: APP_ID,
      exp: Math.floor(Date.now() / 1000) + 600,
    })}.`;
    await expect(
      verifier.verify(unsigned, await identity()),
    ).rejects.toBeInstanceOf(PrivyTokenRejected);
  });

  it('rejects HS256 signed with the public key (algorithm confusion)', async () => {
    const forged = await new SignJWT({})
      .setProtectedHeader({ alg: 'HS256' })
      .setSubject(DID)
      .setIssuer('privy.io')
      .setAudience(APP_ID)
      .setExpirationTime('1h')
      .sign(new TextEncoder().encode(publicPem));
    await expect(
      verifier.verify(forged, await identity()),
    ).rejects.toBeInstanceOf(PrivyTokenRejected);
  });

  it("rejects pairing my access token with someone else's identity token", async () => {
    // Otherwise an attacker could claim another user's email or wallets.
    await expect(
      verifier.verify(
        await token(),
        await identity({ sub: 'did:privy:mallory' }),
      ),
    ).rejects.toBeInstanceOf(PrivyTokenRejected);
  });

  it.each([
    ['not JSON', '{oops'],
    ['not a list', JSON.stringify({ type: 'email' })],
    ['an entry without a type', JSON.stringify([{ address: 'x' }])],
  ])('rejects linked accounts that are %s', async (_name, value) => {
    await expect(
      verifier.verify(
        await token(),
        await identity({ linked_accounts: value }),
      ),
    ).rejects.toBeInstanceOf(PrivyTokenRejected);
  });

  it('fails closed when Privy is not configured', async () => {
    const unconfigured = new PrivyTokenVerifier(parseEnvironment({}));
    await expect(
      unconfigured.verify(await token(), await identity()),
    ).rejects.toBeInstanceOf(PrivyNotConfigured);
  });
});
