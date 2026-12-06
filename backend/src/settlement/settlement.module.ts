import { Module } from '@nestjs/common';
import { MockSettlementAdapter } from './mock-settlement.adapter.js';
import { SettlementController } from './settlement.controller.js';
import { AuthModule } from '../auth/auth.module.js';
import { TreasuryModule } from '../treasury/treasury.module.js';
import { PrismaSettlementStore } from './prisma-settlement.store.js';
import { SettlementService } from './settlement.service.js';
import {
  SETTLEMENT_OPERATIONS,
  type SettlementOperations,
} from './settlement.store.js';
import { SettlementOutboxProcessor } from './settlement-outbox.processor.js';

@Module({
  imports: [AuthModule, TreasuryModule],
  controllers: [SettlementController],
  providers: [
    MockSettlementAdapter,
    PrismaSettlementStore,
    {
      provide: SettlementService,
      inject: [PrismaSettlementStore, MockSettlementAdapter],
      useFactory: (
        store: PrismaSettlementStore,
        mock: MockSettlementAdapter,
      ): SettlementOperations => new SettlementService(store, mock),
    },
    {
      provide: SETTLEMENT_OPERATIONS,
      useExisting: SettlementService,
    },
    SettlementOutboxProcessor,
  ],
  exports: [SETTLEMENT_OPERATIONS, SettlementOutboxProcessor],
})
export class SettlementModule {}
