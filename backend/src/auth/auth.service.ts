import { Inject, Injectable, UnauthorizedException } from '@nestjs/common';
import { createHash, randomBytes } from 'node:crypto';
import {
  AUTH_STORE,
  type AuthStore,
  type SessionPrincipal,
} from './auth.types.js';
import { PrivyTokenVerifier } from './privy-token.verifier.js';

const sessionLifetimeMilliseconds = 8 * 60 * 60 * 1000;

const digest = (value: string | Uint8Array) =>
  createHash('sha256').update(value).digest('hex');

@Injectable()
export class AuthService {
  constructor(
    @Inject(AUTH_STORE) private readonly store: AuthStore,
    @Inject(PrivyTokenVerifier) private readonly privy: PrivyTokenVerifier,
  ) {}

  /** Throws PrivyNotConfigured or PrivyTokenRejected from the verifier. */
  async completePrivyAuth(
    accessToken: string,
    identityToken: string,
    now = new Date(),
  ) {
    const identity = await this.privy.verify(accessToken, identityToken);
    const sessionToken = randomBytes(32).toString('base64url');
    const csrfToken = randomBytes(32).toString('base64url');
    const sessionExpiresAt = new Date(
      now.getTime() + sessionLifetimeMilliseconds,
    );
    const created = await this.store.createPrivySession({
      ...identity,
      sessionTokenHash: digest(sessionToken),
      csrfTokenHash: digest(csrfToken),
      now,
      sessionExpiresAt,
    });
    return {
      userId: created.userId,
      sessionToken,
      csrfToken,
      expiresAt: sessionExpiresAt.toISOString(),
    };
  }

  async getSession(
    sessionToken: string,
    now = new Date(),
  ): Promise<SessionPrincipal> {
    const session = await this.store.findActiveSession(
      digest(sessionToken),
      now,
    );
    if (!session) throw new UnauthorizedException();
    return session;
  }

  async logout(sessionToken: string, csrfToken: string, now = new Date()) {
    const revoked = await this.store.revokeSession(
      digest(sessionToken),
      digest(csrfToken),
      now,
    );
    if (!revoked) throw new UnauthorizedException();
  }

  async validateCsrf(
    sessionToken: string,
    csrfToken: string,
    now = new Date(),
  ): Promise<void> {
    const valid = await this.store.hasActiveSessionWithCsrf(
      digest(sessionToken),
      digest(csrfToken),
      now,
    );
    if (!valid) throw new UnauthorizedException();
  }
}
