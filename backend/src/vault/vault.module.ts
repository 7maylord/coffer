import { Module } from '@nestjs/common';
import { AuthModule } from '../auth/auth.module.js';
import { ConfigModule } from '../config/config.module.js';
import { InvoiceModule } from '../invoices/invoice.module.js';
import { APP_ENVIRONMENT, type AppEnvironment } from '../config/env.js';
import { PolicyModule } from '../policy/policy.module.js';
import { TreasuryModule } from '../treasury/treasury.module.js';
import { PrismaVaultStore } from './prisma-vault.store.js';
import { VAULT_CHAIN, ViemVaultChain } from './vault-chain.js';
import { VaultOutboxProcessor } from './vault-outbox.processor.js';
import {
  PublicVaultInvoiceController,
  VaultController,
} from './vault.controller.js';
import { VaultService } from './vault.service.js';
import { VAULT_STORE } from './vault.types.js';

@Module({
  imports: [
    ConfigModule,
    AuthModule,
    TreasuryModule,
    PolicyModule,
    InvoiceModule,
  ],
  controllers: [VaultController, PublicVaultInvoiceController],
  providers: [
    PrismaVaultStore,
    { provide: VAULT_STORE, useExisting: PrismaVaultStore },
    {
      // Null unless fully configured: reads fail closed with 503, and the processor never starts.
      provide: VAULT_CHAIN,
      inject: [APP_ENVIRONMENT],
      useFactory: (env: AppEnvironment) =>
        env.CELO_RPC_URL && env.CELO_CHAIN_ID && env.VAULT_AGENT_PRIVATE_KEY
          ? new ViemVaultChain({
              rpcUrl: env.CELO_RPC_URL,
              chainId: env.CELO_CHAIN_ID,
              agentPrivateKey: env.VAULT_AGENT_PRIVATE_KEY as `0x${string}`,
            })
          : null,
    },
    VaultService,
    VaultOutboxProcessor,
  ],
  exports: [VaultOutboxProcessor, VaultService, VAULT_CHAIN],
})
export class VaultModule {}
