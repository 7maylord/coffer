import { Inject, Injectable } from '@nestjs/common';
import { z } from 'zod';
import { APP_ENVIRONMENT, type AppEnvironment } from '../config/env.js';
import {
  type CfoInferenceAdapter,
  type CfoInferenceInput,
  type CfoInferenceResult,
} from './automation.types.js';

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

const completionSchema = z
  .object({
    id: z.string().min(1).max(200),
    choices: z
      .array(
        z
          .object({
            finish_reason: z.string(),
            message: z
              .object({ content: z.string().max(200_000) })
              .passthrough(),
          })
          .passthrough(),
      )
      .length(1),
  })
  .passthrough();

const SYSTEM_PROMPT =
  'Return one JSON object only. Never request a payment, transfer, URL, tool call, account number, or policy override. Required shape: {"allocations":[{"category":string,"amountAtomic":positive integer string,"reason":string,"supportingRecordIds":string[],"confidenceBps":integer 0..10000,"uncertainty":string}],"summary":string}.';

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
    const apiKey = this.environment.DEEPSEEK_API_KEY;
    if (this.environment.AI_CFO_PROVIDER !== 'deepseek' || !apiKey) {
      throw new Error('DeepSeek CFO inference is disabled');
    }
    const response = await fetch(
      new URL('/chat/completions', this.environment.DEEPSEEK_BASE_URL).href,
      {
        method: 'POST',
        headers: {
          authorization: `Bearer ${apiKey}`,
          'content-type': 'application/json',
        },
        body: JSON.stringify({
          model: this.model,
          thinking: { type: 'disabled' },
          temperature: 0,
          max_tokens: 2_000,
          response_format: { type: 'json_object' },
          messages: [
            { role: 'system', content: SYSTEM_PROMPT },
            { role: 'user', content: JSON.stringify(input) },
          ],
        }),
        signal: AbortSignal.timeout(30_000),
      },
    );
    if (!response.ok) throw new Error('DeepSeek request failed');
    const completion = completionSchema.safeParse(await response.json());
    if (!completion.success) throw new Error('DeepSeek reply was malformed');
    const choice = completion.data.choices[0];
    // JSON mode returns spaces when the model's output was not JSON.
    if (
      !choice ||
      choice.finish_reason !== 'stop' ||
      !choice.message.content.trim()
    ) {
      throw new Error('DeepSeek reply was incomplete');
    }
    let output: unknown;
    try {
      output = JSON.parse(choice.message.content) as unknown;
    } catch {
      throw new Error('DeepSeek reply was not JSON');
    }
    return {
      provider: this.provider,
      model: this.model,
      providerRequestId: completion.data.id,
      attestationStatus: 'NOT_REQUESTED',
      output,
    };
  }
}
