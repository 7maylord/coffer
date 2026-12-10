import { Module } from '@nestjs/common';
import {
  MockReminderSender,
  REMINDER_SENDER,
  ReminderSweep,
} from './reminders.js';
import { APP_ENVIRONMENT, type AppEnvironment } from '../config/env.js';
import {
  DeepSeekInvoiceDrafter,
  INVOICE_DRAFTER,
  MockInvoiceDrafter,
} from './invoice-draft.js';
import { AuthModule } from '../auth/auth.module.js';
import { TreasuryModule } from '../treasury/treasury.module.js';
import {
  InvoiceController,
  PublicInvoiceController,
} from './invoice.controller.js';
import { InvoiceService } from './invoice.service.js';
import { INVOICE_STORE } from './invoice.types.js';
import { PrismaInvoiceStore } from './prisma-invoice.store.js';
import { SettlementModule } from '../settlement/settlement.module.js';

@Module({
  imports: [AuthModule, TreasuryModule, SettlementModule],
  controllers: [InvoiceController, PublicInvoiceController],
  providers: [
    InvoiceService,
    ReminderSweep,
    // ADR-0029: the only sender until an email provider is approved.
    { provide: REMINDER_SENDER, useClass: MockReminderSender },
    {
      provide: INVOICE_DRAFTER,
      inject: [APP_ENVIRONMENT],
      useFactory: (env: AppEnvironment) =>
        env.AI_CFO_PROVIDER === 'deepseek'
          ? new DeepSeekInvoiceDrafter(env)
          : new MockInvoiceDrafter(),
    },
    PrismaInvoiceStore,
    { provide: INVOICE_STORE, useExisting: PrismaInvoiceStore },
  ],
  exports: [InvoiceService, ReminderSweep],
})
export class InvoiceModule {}
