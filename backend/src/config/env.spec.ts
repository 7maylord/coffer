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
    { FEATURE_PAYROLL_BATCH_PAYOUT: 'true' },
    { FEATURE_MULTI_TENANT_BILLING: 'true' },
    // A typo in the deny list must stop the boot, not silently drop an address from screening.
    { SCREEN_DENY: '0x1234,0x40C57923924B5c5c5455c48D93317139ADDaC8fb' },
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
  it('reads the sanctions deny list case-insensitively and defaults to the Chainalysis oracle', () => {
    const result = parseEnvironment({
      SCREEN_DENY: ' 0xAbCdEf0123456789abcdef0123456789ABCDEF01 , ',
    });
    expect(result.SCREEN_DENY).toEqual([
      '0xabcdef0123456789abcdef0123456789abcdef01',
    ]);
    expect(result.SANCTIONS_ORACLE_ADDRESS).toBe(
      '0x40c57923924b5c5c5455c48d93317139addac8fb',
    );
    expect(parseEnvironment({}).SCREEN_DENY).toEqual([]);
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

  // Agent keys are sealed with this key; an ephemeral one would lose every agent on restart.
  // ADR-0025: gas is paid through the fee adapter, never the token; no adapter, no USDC gas.
  it('refuses USDC agent gas without a fee adapter or with mis-ordered USDC settings', () => {
    const usdc = {
      AGENT_FEE_CURRENCY: 'USDC',
      CELO_USDC_ADDRESS: `0x${'7'.repeat(40)}`,
      CELO_USDC_FEE_ADAPTER: `0x${'8'.repeat(40)}`,
    };
    expect(parseEnvironment(usdc)).toMatchObject({
      AGENT_FEE_CURRENCY: 'USDC',
      GAS_USDC_TOPUP_ATOMIC: 500_000n,
    });
    expect(() =>
      parseEnvironment({ ...usdc, CELO_USDC_FEE_ADAPTER: '' }),
    ).toThrow('CELO_USDC_FEE_ADAPTER');
    expect(() =>
      parseEnvironment({ ...usdc, GAS_USDC_MIN_ATOMIC: '600000' }),
    ).toThrow('GAS_USDC_TOPUP_ATOMIC');
  });

  it('refuses the Celo vault without a persistent key encryption key', () => {
    expect(() =>
      parseEnvironment({
        LIVE_TRANSFERS_ENABLED: 'true',
        CELO_VAULT_ENABLED: 'true',
        CELO_RPC_URL: 'https://forno.celo-sepolia.celo-testnet.org',
        CELO_CHAIN_ID: '11142220',
        CELO_VAULT_FACTORY: `0x${'f'.repeat(40)}`,
        CELO_USDC_ADDRESS: `0x${'7'.repeat(40)}`,
        VAULT_AGENT_PRIVATE_KEY: `0x${'1'.repeat(64)}`,
        GAS_FUNDER_PRIVATE_KEY: `0x${'4'.repeat(64)}`,
      }),
    ).toThrow('ENCRYPTION_KEY_BASE64');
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
      GAS_FUNDER_PRIVATE_KEY: `0x${'4'.repeat(64)}`,
      ENCRYPTION_KEY_BASE64: Buffer.alloc(32, 5).toString('base64'),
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

  it('keeps mock automation explicit and requires a key for DeepSeek', () => {
    expect(parseEnvironment({ FEATURE_AGENT_EXECUTION: 'true' })).toMatchObject(
      { FEATURE_AGENT_EXECUTION: true, AI_CFO_PROVIDER: 'mock' },
    );
    expect(() => parseEnvironment({ AI_CFO_PROVIDER: 'deepseek' })).toThrow(
      'Invalid configuration: AI_CFO_PROVIDER',
    );
    // ADR-0028: bill photos go to DeepSeek only when explicitly chosen, and readings are signed.
    expect(parseEnvironment({})).toMatchObject({ AI_BILL_READER: 'mock' });
    expect(() =>
      parseEnvironment({
        AI_BILL_READER: 'deepseek',
        DEEPSEEK_API_KEY: 'server-only-test-key',
      }),
    ).toThrow('AI_BILL_READER');
    // ADR-0027: real model output is never logged unsigned.
    expect(() =>
      parseEnvironment({
        AI_CFO_PROVIDER: 'deepseek',
        DEEPSEEK_API_KEY: 'server-only-test-key',
      }),
    ).toThrow('CFO_LOG_SIGNING_KEY');
    expect(
      parseEnvironment({
        AI_CFO_PROVIDER: 'deepseek',
        DEEPSEEK_API_KEY: 'server-only-test-key',
        CFO_LOG_SIGNING_KEY: `0x${'1'.repeat(64)}`,
      }),
    ).toMatchObject({
      AI_CFO_PROVIDER: 'deepseek',
      DEEPSEEK_BASE_URL: 'https://api.deepseek.com',
      DEEPSEEK_MODEL: 'deepseek-flash',
    });
    // The key travels in a header; never send it to a plain-HTTP endpoint.
    expect(() =>
      parseEnvironment({
        AI_CFO_PROVIDER: 'deepseek',
        DEEPSEEK_API_KEY: 'server-only-test-key',
        CFO_LOG_SIGNING_KEY: `0x${'1'.repeat(64)}`,
        DEEPSEEK_BASE_URL: 'http://api.deepseek.com',
      }),
    ).toThrow('DEEPSEEK_BASE_URL');
  });

  it('ignores removed NEAR AI settings and no longer offers private AI', () => {
    // ADR-0023: old .env files must not take the API down.
    const parsed = parseEnvironment({
      NEAR_AI_API_KEY: 'old-key',
      NEAR_AI_CFO_ENABLED: 'true',
      FEATURE_PRIVATE_AI: 'true',
    });
    expect(parsed).not.toHaveProperty('FEATURE_PRIVATE_AI');
    expect(parsed).not.toHaveProperty('NEAR_AI_API_KEY');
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
