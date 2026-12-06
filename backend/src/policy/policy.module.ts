import { Module } from '@nestjs/common';
import { AuthModule } from '../auth/auth.module.js';
import { TreasuryModule } from '../treasury/treasury.module.js';
import { DeterministicPolicyEngine } from './policy-engine.js';
import { PolicyController } from './policy.controller.js';
import { PolicyService } from './policy.service.js';
import { POLICY_STORE } from './policy.types.js';
import { PrismaPolicyStore } from './prisma-policy.store.js';
import { AssetRegistry } from '../treasury/asset-registry.js';

@Module({
  imports: [AuthModule, TreasuryModule],
  controllers: [PolicyController],
  providers: [
    PrismaPolicyStore,
    {
      provide: POLICY_STORE,
      useExisting: PrismaPolicyStore,
    },
    {
      provide: DeterministicPolicyEngine,
      inject: [AssetRegistry],
      useFactory: (assets: AssetRegistry) =>
        new DeterministicPolicyEngine(assets),
    },
    PolicyService,
  ],
  exports: [PolicyService, DeterministicPolicyEngine],
})
export class PolicyModule {}
