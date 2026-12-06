import {
  Body,
  ConflictException,
  Controller,
  Get,
  Headers,
  Inject,
  Post,
  Res,
  ServiceUnavailableException,
  UnauthorizedException,
} from '@nestjs/common';
import {
  ApiBody,
  ApiCookieAuth,
  ApiOperation,
  ApiResponse,
  ApiTags,
  type SchemaObject,
} from '@nestjs/swagger';
import type { Response } from 'express';
import { z } from 'zod';
import { APP_ENVIRONMENT, type AppEnvironment } from '../config/env.js';
import { AuthService } from './auth.service.js';
import { EmailInUse, WalletInUse } from './prisma-auth.store.js';
import {
  PrivyNotConfigured,
  PrivyTokenRejected,
} from './privy-token.verifier.js';
import { readCookie } from './session-cookie.js';

// Privy JWTs are a few KB; the cap only bounds parsing work.
const privySchema = z
  .object({
    accessToken: z.string().min(20).max(16_384),
    identityToken: z.string().min(20).max(16_384),
  })
  .strict();

const sessionResponseSchema: SchemaObject = {
  type: 'object',
  additionalProperties: false,
  required: [
    'sessionId',
    'userId',
    'expiresAt',
    'email',
    'wallets',
    'memberships',
  ],
  properties: {
    sessionId: { type: 'string' },
    userId: { type: 'string' },
    expiresAt: { type: 'string', format: 'date-time' },
    email: { type: 'string', format: 'email', nullable: true },
    wallets: {
      type: 'array',
      items: {
        type: 'object',
        additionalProperties: false,
        required: ['network', 'accountId'],
        properties: {
          network: { type: 'string' },
          accountId: { type: 'string' },
        },
      },
    },
    memberships: {
      type: 'array',
      items: {
        type: 'object',
        additionalProperties: false,
        required: ['organizationId', 'role'],
        properties: {
          organizationId: { type: 'string' },
          role: { type: 'string' },
        },
      },
    },
  },
};

@ApiTags('authentication')
@Controller('v1/auth')
export class AuthController {
  private readonly secureCookies: boolean;

  constructor(
    @Inject(AuthService) private readonly auth: AuthService,
    @Inject(APP_ENVIRONMENT) environment: AppEnvironment,
  ) {
    this.secureCookies = new URL(environment.WEB_URL).protocol === 'https:';
  }

  @Post('privy')
  @ApiOperation({
    summary: 'Exchange verified Privy tokens for a Coffer session',
  })
  @ApiBody({
    schema: {
      type: 'object',
      additionalProperties: false,
      required: ['accessToken', 'identityToken'],
      properties: {
        accessToken: { type: 'string' },
        identityToken: { type: 'string' },
      },
    },
  })
  @ApiResponse({
    status: 201,
    description: 'Authenticated session created',
    schema: {
      type: 'object',
      additionalProperties: false,
      required: ['userId', 'expiresAt'],
      properties: {
        userId: { type: 'string' },
        expiresAt: { type: 'string', format: 'date-time' },
      },
    },
  })
  @ApiResponse({ status: 401, description: 'Invalid or expired Privy token' })
  @ApiResponse({
    status: 409,
    description: 'Email or wallet already belongs to another Coffer user',
  })
  @ApiResponse({ status: 503, description: 'Privy login is not configured' })
  async privy(
    @Body() body: unknown,
    @Res({ passthrough: true }) response: Response,
  ) {
    const parsed = privySchema.safeParse(body);
    if (!parsed.success) throw new UnauthorizedException();
    let result;
    try {
      result = await this.auth.completePrivyAuth(
        parsed.data.accessToken,
        parsed.data.identityToken,
      );
    } catch (error) {
      if (error instanceof PrivyTokenRejected) {
        throw new UnauthorizedException();
      }
      if (error instanceof PrivyNotConfigured) {
        throw new ServiceUnavailableException();
      }
      if (error instanceof EmailInUse || error instanceof WalletInUse) {
        throw new ConflictException();
      }
      throw error;
    }
    const cookieOptions = {
      secure: this.secureCookies,
      sameSite: 'strict' as const,
      path: '/',
      maxAge: new Date(result.expiresAt).getTime() - Date.now(),
    };
    response.cookie('coffer_session', result.sessionToken, {
      ...cookieOptions,
      httpOnly: true,
    });
    response.cookie('coffer_csrf', result.csrfToken, {
      ...cookieOptions,
      httpOnly: false,
    });
    return { userId: result.userId, expiresAt: result.expiresAt };
  }

  @Get('session')
  @ApiCookieAuth('coffer_session')
  @ApiOperation({ summary: 'Read the active session and memberships' })
  @ApiResponse({
    status: 200,
    description: 'Active session principal',
    schema: sessionResponseSchema,
  })
  @ApiResponse({ status: 401, description: 'Missing or inactive session' })
  async session(@Headers('cookie') cookieHeader: string | undefined) {
    const token = readCookie(cookieHeader, 'coffer_session');
    if (!token) throw new UnauthorizedException();
    return this.auth.getSession(token);
  }

  @Post('logout')
  @ApiCookieAuth('coffer_session')
  @ApiOperation({ summary: 'Revoke the active session' })
  @ApiResponse({ status: 201, description: 'Session revoked' })
  @ApiResponse({ status: 401, description: 'Missing session or CSRF proof' })
  async logout(
    @Headers('cookie') cookieHeader: string | undefined,
    @Headers('x-csrf-token') csrfToken: string | undefined,
    @Res({ passthrough: true }) response: Response,
  ) {
    const sessionToken = readCookie(cookieHeader, 'coffer_session');
    const csrfCookie = readCookie(cookieHeader, 'coffer_csrf');
    if (
      !sessionToken ||
      !csrfCookie ||
      !csrfToken ||
      csrfCookie !== csrfToken
    ) {
      throw new UnauthorizedException();
    }
    await this.auth.logout(sessionToken, csrfToken);
    response.clearCookie('coffer_session', { path: '/' });
    response.clearCookie('coffer_csrf', { path: '/' });
    return { status: 'revoked' };
  }
}
