export const AUTH_STORE = Symbol('AUTH_STORE');

export const EVM_NETWORK = 'eip155';

export type SessionPrincipal = {
  sessionId: string;
  userId: string;
  expiresAt: Date;
  email: string | null;
  wallets: Array<{ network: string; accountId: string }>;
  memberships: Array<{ organizationId: string; role: string }>;
};

export type CreatePrivySessionInput = {
  privyDid: string;
  email: string | null;
  wallets: string[];
  sessionTokenHash: string;
  csrfTokenHash: string;
  now: Date;
  sessionExpiresAt: Date;
};

export interface AuthStore {
  createPrivySession(
    input: CreatePrivySessionInput,
  ): Promise<{ sessionId: string; userId: string }>;
  findActiveSession(
    tokenHash: string,
    now: Date,
  ): Promise<SessionPrincipal | null>;
  hasActiveSessionWithCsrf(
    tokenHash: string,
    csrfTokenHash: string,
    now: Date,
  ): Promise<boolean>;
  revokeSession(
    tokenHash: string,
    csrfTokenHash: string,
    now: Date,
  ): Promise<boolean>;
}
