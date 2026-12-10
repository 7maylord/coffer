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
import { PrismaAutomationStore } from './prisma-automation.store.js';
import { FinanceAgentOutboxProcessor } from './finance-agent-outbox.processor.js';

@Module({
  imports: [AuthModule, TreasuryModule, PolicyModule],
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
    { provide: MOCK_VENDOR_ADAPTER, useExisting: SeededMockVendorAdapter },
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
