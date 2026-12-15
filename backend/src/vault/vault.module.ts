import {
  BILL_READER,
  DeepSeekBillReader,
  MockBillReader,
} from './bill-intake.js';
import { Module } from '@nestjs/common';
import { AuthModule } from '../auth/auth.module.js';
import { ConfigModule } from '../config/config.module.js';
import { InvoiceModule } from '../invoices/invoice.module.js';
import { APP_ENVIRONMENT, type AppEnvironment } from '../config/env.js';
import { PolicyModule } from '../policy/policy.module.js';
import { TreasuryModule } from '../treasury/treasury.module.js';
import { AGENT_SIGNER, LocalKeystoreSigner } from './agent-keys.js';
import { AgentNonces } from './agent-nonce.js';
import { GasTopUps } from './gas-topup.js';
import { MockRampProvider, RAMP_PROVIDER, RampService } from './ramp.js';
import { PrismaVaultStore } from './prisma-vault.store.js';
import {
  PayeeScreening,
  SANCTIONS_LOOKUPS,
  ViemSanctionsLookups,
} from './screening.js';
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
    {
      provide: BILL_READER,
      inject: [APP_ENVIRONMENT],
      useFactory: (env: AppEnvironment) =>
        env.AI_BILL_READER === 'deepseek'
          ? new DeepSeekBillReader(env)
          : new MockBillReader(),
    },
    PrismaVaultStore,
    { provide: VAULT_STORE, useExisting: PrismaVaultStore },
    {
      // Null unless fully configured: reads fail closed with 503, and the processor never starts.
      provide: VAULT_CHAIN,
      inject: [APP_ENVIRONMENT],
      useFactory: (env: AppEnvironment) =>
        env.CELO_RPC_URL && env.CELO_CHAIN_ID
          ? new ViemVaultChain({
              rpcUrl: env.CELO_RPC_URL,
              chainId: env.CELO_CHAIN_ID,
            })
          : null,
    },
    LocalKeystoreSigner,
    { provide: AGENT_SIGNER, useExisting: LocalKeystoreSigner },
    AgentNonces,
    GasTopUps,
    {
      provide: SANCTIONS_LOOKUPS,
      inject: [APP_ENVIRONMENT],
      useFactory: (env: AppEnvironment) =>
        new ViemSanctionsLookups(
          {
            rpcUrl: env.SANCTIONS_ORACLE_RPC_URL,
            address: env.SANCTIONS_ORACLE_ADDRESS,
          },
          { rpcUrl: env.CELO_RPC_URL, token: env.CELO_USDC_ADDRESS },
        ),
    },
    PayeeScreening,
    VaultService,
    VaultOutboxProcessor,
    {
      provide: RAMP_PROVIDER,
      inject: [APP_ENVIRONMENT],
      useFactory: (env: AppEnvironment) =>
        env.RAMP_PROVIDER === 'mock' ? new MockRampProvider() : null,
    },
    RampService,
  ],
  exports: [VaultOutboxProcessor, VaultService, VAULT_CHAIN, AGENT_SIGNER],
})
export class VaultModule {}
