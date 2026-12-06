import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { exportJWK, generateKeyPair, SignJWT, type CryptoKey } from 'jose';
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
  let publicJwk: string;
  let verifier: PrivyTokenVerifier;
  let jwks: Server;

  beforeAll(async () => {
    const pair = await generateKeyPair('ES256');
    privateKey = pair.privateKey;
    const jwk = {
      ...(await exportJWK(pair.publicKey)),
      alg: 'ES256',
      use: 'sig',
    };
    publicJwk = JSON.stringify(jwk);
    // Stands in for Privy's per-app JWKS endpoint, so the real fetch path runs.
    jwks = createServer((_request, response) => {
      response.setHeader('content-type', 'application/json');
      response.end(JSON.stringify({ keys: [jwk] }));
    });
    await new Promise<void>((resolve) => jwks.listen(0, '127.0.0.1', resolve));
    const { port } = jwks.address() as AddressInfo;
    verifier = new PrivyTokenVerifier(
      parseEnvironment({
        NODE_ENV: 'test',
        PRIVY_APP_ID: APP_ID,
        PRIVY_JWKS_URL: `http://127.0.0.1:${port}/jwks.json`,
      }),
    );
  });

  afterAll(() => new Promise((resolve) => jwks.close(resolve)));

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

  it('rejects a well-formed token signed by a key Privy does not publish', async () => {
    const stranger = await generateKeyPair('ES256');
    const forged = await new SignJWT({})
      .setProtectedHeader({ alg: 'ES256' })
      .setSubject(DID)
      .setIssuer('privy.io')
      .setAudience(APP_ID)
      .setExpirationTime('1h')
      .sign(stranger.privateKey);
    await expect(
      verifier.verify(forged, await identity()),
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
      .sign(new TextEncoder().encode(publicJwk));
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

  it.each(['production', 'development'])(
    'refuses to start in %s with a substituted JWKS (attacker-chosen keys would mint logins)',
    (NODE_ENV) => {
      expect(() =>
        parseEnvironment({
          NODE_ENV,
          PRIVY_APP_ID: APP_ID,
          PRIVY_JWKS_URL: 'https://evil.example/jwks.json',
        }),
      ).toThrow(/PRIVY_JWKS_URL/);
    },
  );

  it('fails closed when Privy is not configured', async () => {
    const unconfigured = new PrivyTokenVerifier(parseEnvironment({}));
    await expect(
      unconfigured.verify(await token(), await identity()),
    ).rejects.toBeInstanceOf(PrivyNotConfigured);
  });
});
