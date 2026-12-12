import { WeeklyReportSweep } from './weekly-report.js';
import { Module } from '@nestjs/common';
import { AuthModule } from '../auth/auth.module.js';
import { APP_ENVIRONMENT, type AppEnvironment } from '../config/env.js';
import { PolicyModule } from '../policy/policy.module.js';
import { TreasuryModule } from '../treasury/treasury.module.js';
import { AutomationController } from './automation.controller.js';
import { AutomationService } from './automation.service.js';
import {
  MockCfoInferenceAdapter,
  DeepSeekCfoInferenceAdapter,
} from './ai-adapters.js';
import {
  AUTOMATION_STORE,
  CFO_INFERENCE_ADAPTER,
  MOCK_VENDOR_ADAPTER,
} from './automation.types.js';
import { SeededMockVendorAdapter } from './mock-vendor.adapter.js';
import { X402VendorAdapter } from './x402.js';
import { X402_CHAIN, ViemX402Chain, type X402Chain } from './x402-chain.js';
import { X402Payments } from './x402-payments.js';
import { VaultModule } from '../vault/vault.module.js';
import { AGENT_SIGNER, type AgentSigner } from '../vault/agent-keys.js';
import { PrismaAutomationStore } from './prisma-automation.store.js';
import { FinanceAgentOutboxProcessor } from './finance-agent-outbox.processor.js';

@Module({
  imports: [AuthModule, TreasuryModule, PolicyModule, VaultModule],
  controllers: [AutomationController],
  providers: [
    AutomationService,
    PrismaAutomationStore,
    MockCfoInferenceAdapter,
    DeepSeekCfoInferenceAdapter,
    FinanceAgentOutboxProcessor,
    WeeklyReportSweep,
    SeededMockVendorAdapter,
    { provide: AUTOMATION_STORE, useExisting: PrismaAutomationStore },
    X402VendorAdapter,
    {
      // Null unless x402 is configured; X402Payments is then not built either.
      provide: X402_CHAIN,
      inject: [APP_ENVIRONMENT],
      useFactory: (env: AppEnvironment) =>
        env.AGENT_VENDOR === 'x402' && env.CELO_RPC_URL
          ? new ViemX402Chain(env.CELO_RPC_URL)
          : null,
    },
    {
      provide: X402Payments,
      inject: [APP_ENVIRONMENT, AGENT_SIGNER, X402_CHAIN],
      useFactory: (
        env: AppEnvironment,
        signer: AgentSigner,
        chain: X402Chain | null,
      ) => (chain ? new X402Payments(env, signer, chain) : null),
    },
    {
      provide: MOCK_VENDOR_ADAPTER,
      inject: [APP_ENVIRONMENT, SeededMockVendorAdapter, X402VendorAdapter],
      useFactory: (
        environment: AppEnvironment,
        mock: SeededMockVendorAdapter,
        x402: X402VendorAdapter,
      ) => (environment.AGENT_VENDOR === 'x402' ? x402 : mock),
    },
    {
      provide: CFO_INFERENCE_ADAPTER,
      inject: [
        APP_ENVIRONMENT,
        MockCfoInferenceAdapter,
        DeepSeekCfoInferenceAdapter,
      ],
      useFactory: (
        environment: AppEnvironment,
        mock: MockCfoInferenceAdapter,
        deepseek: DeepSeekCfoInferenceAdapter,
      ) => (environment.AI_CFO_PROVIDER === 'deepseek' ? deepseek : mock),
    },
  ],
  exports: [AutomationService, FinanceAgentOutboxProcessor],
})
export class AutomationModule {}
