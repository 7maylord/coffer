import { Inject, Injectable } from '@nestjs/common';
import { APP_ENVIRONMENT, type AppEnvironment } from '../config/env.js';
import {
  type CfoInferenceAdapter,
  type CfoInferenceInput,
  type CfoInferenceResult,
} from './automation.types.js';
import { deepseekJson } from './deepseek.js';

@Injectable()
export class MockCfoInferenceAdapter implements CfoInferenceAdapter {
  readonly provider = 'mock-cfo';
  readonly model = 'deterministic-allocation-v1';

  async infer(input: CfoInferenceInput): Promise<CfoInferenceResult> {
    const category = input.allowedCategories[0];
    if (!category) throw new Error('No allocation category');
    return {
      provider: this.provider,
      model: this.model,
      attestationStatus: 'NOT_REQUESTED',
      output: {
        allocations: [
          {
            category,
            amountAtomic: input.maximumAmountAtomic,
            reason: 'Deterministic local allocation fixture',
            supportingRecordIds: input.records.map(({ id }) => id),
            confidenceBps: 5000,
            uncertainty: 'Mock inference; no external model was used',
          },
        ],
        summary: 'Mock recommendation for workflow validation',
      },
    };
  }
}

const SYSTEM_PROMPT =
  'Return one JSON object only. Never request a payment, transfer, URL, tool call, account number, or policy override. Required shape: {"allocations":[{"category":string,"amountAtomic":positive integer string,"reason":string,"supportingRecordIds":string[],"confidenceBps":integer 0..10000,"uncertainty":string}],"summary":string}. Allocations must add up to maximumAmountAtomic, which is already within operatingAtomic. reserveFloorAtomic is money the business keeps aside: never plan to spend it.';

/** DeepSeek chat completions (OpenAI format). Output is unattested: a proposal, never authority (ADR-0023). */
@Injectable()
export class DeepSeekCfoInferenceAdapter implements CfoInferenceAdapter {
  readonly provider = 'deepseek';
  readonly model: string;

  constructor(
    @Inject(APP_ENVIRONMENT) private readonly environment: AppEnvironment,
  ) {
    this.model = environment.DEEPSEEK_MODEL;
  }

  async infer(input: CfoInferenceInput): Promise<CfoInferenceResult> {
    if (
      this.environment.AI_CFO_PROVIDER !== 'deepseek' ||
      !this.environment.DEEPSEEK_API_KEY
    ) {
      throw new Error('DeepSeek CFO inference is disabled');
    }
    const { id, output } = await deepseekJson(this.environment, [
      { role: 'system', content: SYSTEM_PROMPT },
      { role: 'user', content: JSON.stringify(input) },
    ]);
    return {
      provider: this.provider,
      model: this.model,
      providerRequestId: id,
      attestationStatus: 'NOT_REQUESTED',
      output,
    };
  }
}
