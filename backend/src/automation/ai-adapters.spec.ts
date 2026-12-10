import { parseEnvironment } from '../config/env.js';
import { DeepSeekCfoInferenceAdapter } from './ai-adapters.js';

const input = {
  assetId: 'mock:base:usdc',
  maximumAmountAtomic: '1000000',
  allowedCategories: ['Operations'],
  records: [
    {
      id: '11111111-1111-4111-8111-111111111111',
      kind: 'invoice' as const,
      assetId: 'mock:base:usdc',
      amountAtomic: '1000000',
      status: 'ISSUED',
    },
  ],
};
const decision = { allocations: [], summary: 'fixture' };

const environment = () =>
  parseEnvironment({
    AI_CFO_PROVIDER: 'deepseek',
    DEEPSEEK_API_KEY: 'server-only-test-key',
    CFO_LOG_SIGNING_KEY: `0x${'1'.repeat(64)}`,
  });

function reply(
  overrides: { content?: string; finishReason?: string; status?: number } = {},
) {
  return new Response(
    JSON.stringify({
      id: 'completion-1',
      model: 'DeepSeek-V4.1-Flash-1017',
      choices: [
        {
          finish_reason: overrides.finishReason ?? 'stop',
          message: { content: overrides.content ?? JSON.stringify(decision) },
        },
      ],
    }),
    { status: overrides.status ?? 200 },
  );
}

describe('DeepSeekCfoInferenceAdapter', () => {
  afterEach(() => vi.unstubAllGlobals());

  it('asks for deterministic JSON with no thinking and keeps the key in the auth header', async () => {
    const fetch = vi.fn().mockResolvedValue(reply());
    vi.stubGlobal('fetch', fetch);

    const result = await new DeepSeekCfoInferenceAdapter(environment()).infer(
      input,
    );

    const [url, init] = fetch.mock.calls[0] as [string, RequestInit];
    expect(url).toBe('https://api.deepseek.com/chat/completions');
    expect(new Headers(init.headers).get('authorization')).toBe(
      'Bearer server-only-test-key',
    );
    const body = JSON.parse(init.body as string) as Record<string, unknown>;
    expect(body).toMatchObject({
      model: 'deepseek-flash',
      thinking: { type: 'disabled' },
      temperature: 0,
      response_format: { type: 'json_object' },
    });
    expect(body).not.toHaveProperty('tools');
    expect(init.body).not.toContain('server-only-test-key');
    // DeepSeek reports a versioned model name; we record what we configured.
    expect(result).toEqual({
      provider: 'deepseek',
      model: 'deepseek-flash',
      providerRequestId: 'completion-1',
      attestationStatus: 'NOT_REQUESTED',
      output: decision,
    });
  });

  // Each of these would feed a partial or unparsed decision into the CFO flow.
  it.each([
    ['blank JSON-mode content', reply({ content: '   ' })],
    ['a truncated reply', reply({ finishReason: 'length' })],
    ['a filtered reply', reply({ finishReason: 'content_filter' })],
    ['non-JSON content', reply({ content: 'not json' })],
    ['an HTTP error', reply({ status: 503 })],
  ])('rejects %s', async (_label, response) => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(response));
    await expect(
      new DeepSeekCfoInferenceAdapter(environment()).infer(input),
    ).rejects.toThrow();
  });

  it('rejects when the request times out', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn().mockRejectedValue(new DOMException('timed out', 'TimeoutError')),
    );
    await expect(
      new DeepSeekCfoInferenceAdapter(environment()).infer(input),
    ).rejects.toThrow();
  });

  it('never calls out when DeepSeek is not the configured provider', async () => {
    const fetch = vi.fn();
    vi.stubGlobal('fetch', fetch);
    await expect(
      new DeepSeekCfoInferenceAdapter(parseEnvironment({})).infer(input),
    ).rejects.toThrow('disabled');
    expect(fetch).not.toHaveBeenCalled();
  });
});
