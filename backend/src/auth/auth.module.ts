import { Module } from '@nestjs/common';
import { AuthController } from './auth.controller.js';
import { AuthService } from './auth.service.js';
import { AUTH_STORE } from './auth.types.js';
import { PrivyTokenVerifier } from './privy-token.verifier.js';
import { PrismaAuthStore } from './prisma-auth.store.js';
import {
  CsrfGuard,
  OrganizationPermissionGuard,
  SessionGuard,
} from './auth.guards.js';

@Module({
  controllers: [AuthController],
  providers: [
    AuthService,
    PrismaAuthStore,
    PrivyTokenVerifier,
    SessionGuard,
    CsrfGuard,
    OrganizationPermissionGuard,
    { provide: AUTH_STORE, useExisting: PrismaAuthStore },
  ],
  exports: [AuthService, SessionGuard, CsrfGuard, OrganizationPermissionGuard],
})
export class AuthModule {}
