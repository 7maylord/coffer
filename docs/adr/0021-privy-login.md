# ADR-0021: Privy login with EVM wallets; invites by verified email

- **Status:** Accepted
- **Date:** 2026-12-06
- **Requirements:** FR-ID-001–004, T-ID-01–08
- **Gate:** local evidence; the Privy login itself is checked manually against the configured Privy app

## Context

Coffer runs on Celo (ADR-0020). People sign in with email,
Google, GitHub or an EVM wallet (MiniPay, MetaMask).

## Decision

1. **Privy is the identity provider; the API verifies it.** After a Privy
   login the browser sends its Privy access token and identity token to
   `POST /v1/auth/privy`. The API verifies both against the public keys at
   Privy's per-app JWKS endpoint
   (`https://auth.privy.io/api/v1/apps/<app-id>/jwks.json`, cached and
   refetched on key rotation): ES256 only, issuer `privy.io`, audience = the Privy app
   id, not expired, and the same subject in both. No Privy app secret is used.
2. **The Coffer session is unchanged.** On success the API issues its own
   HttpOnly, SameSite=Strict session cookie and CSRF token (the existing session
   model). All guards and permissions keep working as before.
3. **Users are keyed by Privy user id.** Each login replaces the user's
   `eip155` wallet list with exactly the Ethereum wallets Privy says are linked,
   and updates the verified email. A wallet unlinked in Privy stops counting.
4. **Invites name a verified email.** Only a session whose Privy-verified email
   equals the invite's email can accept it.
5. **Login methods:** email, Google, GitHub and external wallets; users
   without a wallet get a Privy embedded Ethereum wallet on Celo.

## Consequences

- Trust moves to Privy for "who is this person" and "which wallets are
  theirs". Money paths do not rely on it: binding a pay vault still requires the
  owner wallet's own signature (ADR-0020), and the contracts enforce the rest.
- A stolen Privy access token can open a Coffer session until it expires
  (about an hour); the identity token must belong to the same user.
- Privy's dashboard must return user data in identity tokens, and the API
  needs `PRIVY_APP_ID`; without it the login route fails closed with 503.
  `PRIVY_JWKS_URL` overrides the JWKS endpoint for tests only.
