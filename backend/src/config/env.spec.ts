import { parseEnvironment } from './env.js';

describe('environment safety', () => {
  it.each([
    { SETTLEMENT_MODE: 'near-intents' },
    { SETTLEMENT_MODE: 'near-testnet' },
    { API_PORT: '0' },
    { API_PORT: '65536' },
    { API_PORT: '1.5' },
    { DATABASE_URL: 'https://example.test' },
    { REDIS_URL: 'file:///tmp/private' },
    { STRICT_TEE_ATTESTATION: 'false' },
    { FEATURE_PRIVATE_AI: 'true' },
    { FEATURE_PAYROLL_BATCH_PAYOUT: 'true' },
    { FEATURE_MULTI_TENANT_BILLING: 'true' },
  ])('rejects unsupported or unsafe configuration: %o', (input) => {
    expect(() => parseEnvironment(input)).toThrow('Invalid configuration:');
  });

  it('never puts connection credentials in configuration errors', () => {
    expect(() => parseEnvironment({ DATABASE_URL: 'password-secret' })).toThrow(
      'Invalid configuration: DATABASE_URL',
    );
    expect(() =>
      parseEnvironment({
        DATABASE_URL: 'https://user:password-secret@example.test',
      }),
    ).toThrow('Invalid configuration: DATABASE_URL');
  });
  it('defaults to mock settlement with live transfers disabled', () => {
    const result = parseEnvironment({});

    expect(result.SETTLEMENT_MODE).toBe('mock');
    expect(result.LIVE_TRANSFERS_ENABLED).toBe(false);
  });

  it('supports production hosting without enabling fund movement', () => {
    expect(
      parseEnvironment({ NODE_ENV: 'production', API_HOST: '0.0.0.0' }),
    ).toMatchObject({
      NODE_ENV: 'production',
      API_HOST: '0.0.0.0',
      LIVE_TRANSFERS_ENABLED: false,
    });
  });

  it('uses the hosting platform PORT when API_PORT is absent', () => {
    expect(parseEnvironment({ PORT: '8080' }).API_PORT).toBe(8080);
    expect(parseEnvironment({ PORT: '8080', API_PORT: '4100' }).API_PORT).toBe(
      4100,
    );
  });

  it('ignores removed NEAR settings instead of failing to boot', () => {
    // Old .env files must not take the API down after ADR-0022.
    expect(() =>
      parseEnvironment({ NEAR_NETWORK: 'testnet', NEAR_RPC_URL: 'x' }),
    ).not.toThrow();
  });

  it('fails closed when live transfers are enabled in mock mode', () => {
    expect(() =>
      parseEnvironment({
        SETTLEMENT_MODE: 'mock',
        LIVE_TRANSFERS_ENABLED: 'true',
      }),
    ).toThrow();
  });

  it('allows payroll payout only with the live Celo vault config on Celo Sepolia', () => {
    const celo = {
      LIVE_TRANSFERS_ENABLED: 'true',
      CELO_VAULT_ENABLED: 'true',
      CELO_RPC_URL: 'https://forno.celo-sepolia.celo-testnet.org',
      CELO_CHAIN_ID: '11142220',
      CELO_VAULT_FACTORY: `0x${'f'.repeat(40)}`,
      CELO_USDC_ADDRESS: `0x${'7'.repeat(40)}`,
      VAULT_AGENT_PRIVATE_KEY: `0x${'1'.repeat(64)}`,
      FEATURE_PAYROLL_BATCH_PAYOUT: 'true',
    };
    expect(parseEnvironment(celo)).toMatchObject({
      FEATURE_PAYROLL_BATCH_PAYOUT: true,
    });
    // Real money: mainnet payroll waits for an explicit decision (ADR-0022).
    expect(() => parseEnvironment({ ...celo, CELO_CHAIN_ID: '42220' })).toThrow(
      'FEATURE_PAYROLL_BATCH_PAYOUT',
    );
  });

  it('keeps mock automation explicit and requires credentials for NEAR AI', () => {
    expect(parseEnvironment({ FEATURE_AGENT_EXECUTION: 'true' })).toMatchObject(
      {
        FEATURE_AGENT_EXECUTION: true,
        AI_CFO_PROVIDER: 'mock',
        NEAR_AI_CFO_ENABLED: false,
      },
    );
    expect(() => parseEnvironment({ AI_CFO_PROVIDER: 'near-ai' })).toThrow(
      'Invalid configuration: AI_CFO_PROVIDER',
    );
    expect(
      parseEnvironment({
        AI_CFO_PROVIDER: 'near-ai',
        NEAR_AI_CFO_ENABLED: 'true',
        NEAR_AI_API_KEY: 'server-only-test-key',
        NEAR_AI_ALLOWED_DEPLOYMENT_DIGESTS: 'a'.repeat(64),
      }),
    ).toMatchObject({
      AI_CFO_PROVIDER: 'near-ai',
      NEAR_AI_CFO_ENABLED: true,
    });
  });

  it('enables private AI only for the direct provider with an approved deployment', () => {
    const required = {
      FEATURE_PRIVATE_AI: 'true',
      PRIVATE_AI_PROVIDER: 'near-ai',
      NEAR_AI_API_KEY: 'server-only-test-key',
      ENCRYPTION_KEY_BASE64: Buffer.alloc(32, 1).toString('base64'),
      NEAR_AI_ALLOWED_DEPLOYMENT_DIGESTS: 'a'.repeat(64),
    };
    expect(parseEnvironment(required)).toMatchObject({
      FEATURE_PRIVATE_AI: true,
      NEAR_AI_ALLOWED_DEPLOYMENT_DIGESTS: ['a'.repeat(64)],
    });
    expect(() =>
      parseEnvironment({
        ...required,
        NEAR_AI_BASE_URL: 'https://near-ai-proxy.example.test/v1',
      }),
    ).toThrow('Invalid configuration: FEATURE_PRIVATE_AI');
    expect(() =>
      parseEnvironment({
        ...required,
        NEAR_AI_ALLOWED_DEPLOYMENT_DIGESTS: 'not-a-digest',
      }),
    ).toThrow('Invalid configuration: NEAR_AI_ALLOWED_DEPLOYMENT_DIGESTS');
  });

  it.each(['yes', '1', '', 'TRUE', 'tru'])(
    'rejects malformed feature flags: %s',
    (value) => {
      expect(() =>
        parseEnvironment({ LIVE_TRANSFERS_ENABLED: value }),
      ).toThrow();
      expect(() => parseEnvironment({ CELO_VAULT_ENABLED: value })).toThrow();
    },
  );
});
