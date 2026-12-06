import {
  ConflictException,
  ServiceUnavailableException,
  UnauthorizedException,
} from '@nestjs/common';
import type { Response } from 'express';
import { parseEnvironment } from '../config/env.js';
import { AuthController } from './auth.controller.js';
import type { AuthService } from './auth.service.js';
import { EmailInUse } from './prisma-auth.store.js';
import {
  PrivyNotConfigured,
  PrivyTokenRejected,
} from './privy-token.verifier.js';

describe('AuthController session boundary', () => {
  const completeAuth = vi.fn();
  const getSession = vi.fn();
  const logout = vi.fn();
  const setCookie = vi.fn();
  const clearCookie = vi.fn();
  const auth = {
    completePrivyAuth: completeAuth,
    getSession,
    logout,
  } as unknown as AuthService;
  const response = {
    cookie: setCookie,
    clearCookie,
  } as unknown as Response;
  const controller = new AuthController(auth, parseEnvironment({}));
  const validBody = {
    accessToken: 'a'.repeat(40),
    identityToken: 'i'.repeat(40),
  };

  beforeEach(() => vi.clearAllMocks());

  it('sets separate httpOnly session and readable CSRF cookies', async () => {
    completeAuth.mockResolvedValueOnce({
      userId: 'user_1',
      sessionToken: 's'.repeat(43),
      csrfToken: 'c'.repeat(43),
      expiresAt: new Date(Date.now() + 60_000).toISOString(),
    });
    await expect(controller.privy(validBody, response)).resolves.toEqual({
      userId: 'user_1',
      expiresAt: expect.any(String),
    });
    expect(setCookie).toHaveBeenNthCalledWith(
      1,
      'coffer_session',
      's'.repeat(43),
      expect.objectContaining({
        httpOnly: true,
        sameSite: 'strict',
        secure: false,
      }),
    );
    expect(setCookie).toHaveBeenNthCalledWith(
      2,
      'coffer_csrf',
      'c'.repeat(43),
      expect.objectContaining({ httpOnly: false }),
    );
  });

  it('maps malformed or rejected tokens to 401, missing config to 503, identity clashes to 409', async () => {
    await expect(
      controller.privy({ ...validBody, extra: true }, response),
    ).rejects.toBeInstanceOf(UnauthorizedException);

    completeAuth.mockRejectedValueOnce(new PrivyTokenRejected());
    await expect(controller.privy(validBody, response)).rejects.toBeInstanceOf(
      UnauthorizedException,
    );

    // Missing Privy config fails closed instead of accepting unverified tokens.
    completeAuth.mockRejectedValueOnce(new PrivyNotConfigured());
    await expect(controller.privy(validBody, response)).rejects.toBeInstanceOf(
      ServiceUnavailableException,
    );

    completeAuth.mockRejectedValueOnce(new EmailInUse());
    await expect(controller.privy(validBody, response)).rejects.toBeInstanceOf(
      ConflictException,
    );

    const unexpected = new Error('database unavailable');
    completeAuth.mockRejectedValueOnce(unexpected);
    await expect(controller.privy(validBody, response)).rejects.toBe(
      unexpected,
    );
  });

  it('reads only a well-formed session cookie', async () => {
    getSession.mockResolvedValueOnce({ userId: 'user_1' });
    await expect(
      controller.session(`other=value; coffer_session=${'s'.repeat(43)}`),
    ).resolves.toEqual({ userId: 'user_1' });
    expect(getSession).toHaveBeenCalledWith('s'.repeat(43));

    await expect(controller.session(undefined)).rejects.toBeInstanceOf(
      UnauthorizedException,
    );
    await expect(
      controller.session('invalid-part; coffer_session=short'),
    ).rejects.toBeInstanceOf(UnauthorizedException);
  });

  it('requires double-submit CSRF proof and clears cookies after revocation', async () => {
    const sessionToken = 's'.repeat(43);
    const csrfToken = 'c'.repeat(43);
    const cookies = `coffer_session=${sessionToken}; coffer_csrf=${csrfToken}`;

    await expect(
      controller.logout(cookies, 'wrong', response),
    ).rejects.toBeInstanceOf(UnauthorizedException);
    await expect(
      controller.logout(cookies, csrfToken, response),
    ).resolves.toEqual({ status: 'revoked' });
    expect(logout).toHaveBeenCalledWith(sessionToken, csrfToken);
    expect(clearCookie).toHaveBeenCalledTimes(2);
  });
});
