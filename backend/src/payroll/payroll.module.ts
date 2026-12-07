import { Module } from '@nestjs/common';
import { AuthModule } from '../auth/auth.module.js';
import { TreasuryModule } from '../treasury/treasury.module.js';
import { VaultModule } from '../vault/vault.module.js';
import { PayrollController, PayslipController } from './payroll.controller.js';
import { PayrollEnvelopeEncryption } from './payroll-crypto.js';
import { PayrollService } from './payroll.service.js';
import { PrismaPayrollStore } from './prisma-payroll.store.js';
import { PAYROLL_STORE } from './payroll.types.js';

@Module({
  imports: [AuthModule, TreasuryModule, VaultModule],
  controllers: [PayrollController, PayslipController],
  providers: [
    PayrollService,
    PayrollEnvelopeEncryption,
    PrismaPayrollStore,
    { provide: PAYROLL_STORE, useExisting: PrismaPayrollStore },
  ],
  exports: [PayrollService],
})
export class PayrollModule {}
