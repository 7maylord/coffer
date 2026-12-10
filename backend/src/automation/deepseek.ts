import { z } from 'zod';
import type { AppEnvironment } from '../config/env.js';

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

export type DeepSeekMessage = {
  role: 'system' | 'user';
  content:
    | string
    | (
        | { type: 'text'; text: string }
        | { type: 'image_url'; image_url: { url: string } }
      )[];
};

/**
 * One DeepSeek chat completion in JSON mode (ADR-0023): no thinking, temperature 0, a timeout,
 * and only a reply that finished with `stop` and parses as JSON. The caller validates the shape.
 */
export async function deepseekJson(
  environment: Pick<
    AppEnvironment,
    'DEEPSEEK_API_KEY' | 'DEEPSEEK_BASE_URL' | 'DEEPSEEK_MODEL'
  >,
  messages: DeepSeekMessage[],
): Promise<{ id: string; output: unknown }> {
  const apiKey = environment.DEEPSEEK_API_KEY;
  if (!apiKey) throw new Error('DeepSeek is not configured');
  const response = await fetch(
    new URL('/chat/completions', environment.DEEPSEEK_BASE_URL).href,
    {
      method: 'POST',
      headers: {
        authorization: `Bearer ${apiKey}`,
        'content-type': 'application/json',
      },
      body: JSON.stringify({
        model: environment.DEEPSEEK_MODEL,
        thinking: { type: 'disabled' },
        temperature: 0,
        max_tokens: 2_000,
        response_format: { type: 'json_object' },
        messages,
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
  try {
    return {
      id: completion.data.id,
      output: JSON.parse(choice.message.content) as unknown,
    };
  } catch {
    throw new Error('DeepSeek reply was not JSON');
  }
}
