import { createHash } from 'node:crypto';
import type { Mock } from 'vitest';
import { AuthService } from './auth.service.js';
import type { AuthStore } from './auth.types.js';
import {
  PrivyTokenRejected,
  type PrivyTokenVerifier,
} from './privy-token.verifier.js';

const sha256 = (value: string) =>
  createHash('sha256').update(value).digest('hex');

describe('AuthService Privy session boundary', () => {
  let service: AuthService;
  let verify: Mock<PrivyTokenVerifier['verify']>;
  let createPrivySession: Mock<AuthStore['createPrivySession']>;
  let revokeSession: Mock<AuthStore['revokeSession']>;
  let findActiveSession: Mock<AuthStore['findActiveSession']>;
  let hasActiveSessionWithCsrf: Mock<AuthStore['hasActiveSessionWithCsrf']>;

  beforeEach(() => {
    verify = vi.fn<PrivyTokenVerifier['verify']>(async () => ({
      privyDid: 'did:privy:alice',
      email: 'alice@example.com',
      wallets: [`0x${'a'.repeat(40)}`],
    }));
    createPrivySession = vi.fn<AuthStore['createPrivySession']>(async () => ({
      sessionId: 'session_1',
      userId: 'user_1',
    }));
    revokeSession = vi.fn<AuthStore['revokeSession']>();
    findActiveSession = vi.fn<AuthStore['findActiveSession']>();
    hasActiveSessionWithCsrf = vi.fn<AuthStore['hasActiveSessionWithCsrf']>();
    service = new AuthService(
      {
        createPrivySession,
        findActiveSession,
        hasActiveSessionWithCsrf,
        revokeSession,
      },
      { verify } as unknown as PrivyTokenVerifier,
    );
  });

  it('T-ID-01 stores only hashes of the session and CSRF tokens it hands out', async () => {
    const now = new Date('2026-12-06T10:00:00.000Z');
    const result = await service.completePrivyAuth('access', 'identity', now);
    expect(verify).toHaveBeenCalledWith('access', 'identity');
    const input = createPrivySession.mock.calls[0]![0];
    // A database leak must not yield usable cookies.
    expect(input.sessionTokenHash).toBe(sha256(result.sessionToken));
    expect(input.csrfTokenHash).toBe(sha256(result.csrfToken));
    expect(result.sessionToken).not.toBe(result.csrfToken);
    expect(input).toMatchObject({
      privyDid: 'did:privy:alice',
      email: 'alice@example.com',
      wallets: [`0x${'a'.repeat(40)}`],
    });
    expect(result.expiresAt).toBe('2026-12-06T18:00:00.000Z');
  });

  it('creates no session when Privy rejects the tokens', async () => {
    verify.mockRejectedValueOnce(new PrivyTokenRejected());
    await expect(
      service.completePrivyAuth('forged', 'forged'),
    ).rejects.toBeInstanceOf(PrivyTokenRejected);
    expect(createPrivySession).not.toHaveBeenCalled();
  });

  it('T-ID-08 requires matching session and CSRF hashes for logout', async () => {
    revokeSession.mockResolvedValueOnce(true);
    await service.logout('session-token', 'csrf-token');
    expect(revokeSession).toHaveBeenCalledWith(
      expect.stringMatching(/^[a-f0-9]{64}$/),
      expect.stringMatching(/^[a-f0-9]{64}$/),
      expect.any(Date),
    );

    revokeSession.mockResolvedValueOnce(false);
    await expect(service.logout('bad', 'bad')).rejects.toThrow('Unauthorized');
  });

  it('validates CSRF against the active server-side session', async () => {
    hasActiveSessionWithCsrf.mockResolvedValueOnce(true);
    await expect(
      service.validateCsrf('session', 'csrf'),
    ).resolves.toBeUndefined();
    expect(hasActiveSessionWithCsrf).toHaveBeenCalledWith(
      expect.stringMatching(/^[a-f0-9]{64}$/),
      expect.stringMatching(/^[a-f0-9]{64}$/),
      expect.any(Date),
    );
    hasActiveSessionWithCsrf.mockResolvedValueOnce(false);
    await expect(service.validateCsrf('session', 'wrong')).rejects.toThrow(
      'Unauthorized',
    );
  });

  it('returns only active sessions and rejects missing ones', async () => {
    const principal = {
      sessionId: 'session_1',
      userId: 'user_1',
      expiresAt: new Date('2026-10-29T18:00:00.000Z'),
      email: null,
      wallets: [],
      memberships: [],
    };
    findActiveSession.mockResolvedValueOnce(principal);
    await expect(service.getSession('token')).resolves.toBe(principal);
    findActiveSession.mockResolvedValueOnce(null);
    await expect(service.getSession('missing')).rejects.toThrow('Unauthorized');
  });
});
