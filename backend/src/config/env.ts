import { z } from 'zod';

const disabled = z
  .enum(['false'])
  .default('false')
  .transform(() => false);
const featureFlag = z
  .enum(['true', 'false'])
  .default('false')
  .transform((value) => value === 'true');
const optionalSecret = z.preprocess(
  (value) => (value === '' ? undefined : value),
  z.string().trim().min(1).max(16_384).optional(),
);
const optionalEvmAddress = z.preprocess(
  (value) => (value === '' ? undefined : value),
  z
    .string()
    .regex(/^0x[0-9a-fA-F]{40}$/)
    .transform((value) => value.toLowerCase() as `0x${string}`)
    .optional(),
);
/** A positive amount of wei as a decimal string. */
const wei = (fallback: string) =>
  z
    .string()
    .regex(/^[1-9][0-9]{0,29}$/)
    .default(fallback)
    .transform((value) => BigInt(value));
const serviceUrl = (protocols: string[]) =>
  z
    .string()
    .url()
    .refine((value) => {
      if (!URL.canParse(value)) return false;
      const url = new URL(value);
      return protocols.includes(url.protocol) && !!url.hostname && !url.hash;
    });

const envSchema = z
  .object({
    NODE_ENV: z
      .enum(['development', 'test', 'production'])
      .default('development'),
    API_PORT: z.coerce.number().int().min(1).max(65_535).default(4000),
    // Keep the unauthenticated development shell on loopback until B-02 ships.
    API_HOST: z.enum(['127.0.0.1', '0.0.0.0']).default('127.0.0.1'),
    WEB_URL: serviceUrl(['http:', 'https:']).default('http://localhost:3000'),
    DATABASE_URL: serviceUrl(['postgresql:', 'postgres:']).default(
      'postgresql://coffer:coffer_local@localhost:5433/coffer_dev',
    ),
    REDIS_URL: serviceUrl(['redis:', 'rediss:']).default(
      'redis://localhost:6379',
    ),
    SETTLEMENT_MODE: z.literal('mock').default('mock'),
    LIVE_TRANSFERS_ENABLED: featureFlag,
    FEATURE_AGENT_EXECUTION: featureFlag,
    AI_CFO_PROVIDER: z.enum(['mock', 'deepseek']).default('mock'),
    // ADR-0028: who reads bill photos. Real bills only reach DeepSeek when this says so.
    AI_BILL_READER: z.enum(['mock', 'deepseek']).default('mock'),
    FEATURE_PAYROLL_BATCH_PAYOUT: featureFlag,
    FEATURE_MULTI_TENANT_BILLING: disabled,
    CELO_VAULT_ENABLED: featureFlag,
    CELO_RPC_URL: z.preprocess(
      (value) => (value === '' ? undefined : value),
      serviceUrl(['https:', 'http:']).optional(),
    ),
    CELO_CHAIN_ID: z.preprocess(
      (value) => (value === '' ? undefined : value),
      z.coerce.number().int().positive().optional(),
    ),
    CELO_VAULT_FACTORY: optionalEvmAddress,
    CELO_USDC_ADDRESS: optionalEvmAddress,
    // ADR-0031: agent purchases use the seeded mock vendor unless x402 is chosen.
    AGENT_VENDOR: z.enum(['mock', 'x402']).default('mock'),
    // Signed payments travel in headers: https only, plain http just for a loopback test seller.
    X402_VENDOR_URL: z.preprocess(
      (value) => (value === '' ? undefined : value),
      serviceUrl(['https:', 'http:'])
        .refine((value) => {
          const url = new URL(value);
          return (
            url.protocol === 'https:' ||
            ['127.0.0.1', 'localhost', '[::1]'].includes(url.hostname)
          );
        }, 'x402 seller must use https')
        .optional(),
    ),
    X402_VENDOR_PAY_TO: optionalEvmAddress,
    VAULT_AGENT_PRIVATE_KEY: z.preprocess(
      (value) => (value === '' ? undefined : value),
      z
        .string()
        .regex(/^0x[0-9a-fA-F]{64}$/)
        .optional(),
    ),
    // ADR-0024: funds business agents' gas; a hot testnet key bounded by the caps below.
    GAS_FUNDER_PRIVATE_KEY: z.preprocess(
      (value) => (value === '' ? undefined : value),
      z
        .string()
        .regex(/^0x[0-9a-fA-F]{64}$/)
        .optional(),
    ),
    // ADR-0027: signs CFO log hashes only; never funded, never signs a transaction.
    CFO_LOG_SIGNING_KEY: z.preprocess(
      (value) => (value === '' ? undefined : value),
      z
        .string()
        .regex(/^0x[0-9a-fA-F]{64}$/)
        .optional(),
    ),
    GAS_MIN_WEI: wei('50000000000000000'),
    GAS_TOPUP_WEI: wei('200000000000000000'),
    GAS_ORG_DAILY_CAP_WEI: wei('1000000000000000000'),
    GAS_DAILY_CAP_WEI: wei('10000000000000000000'),
    // ADR-0025: business agents (and the funder) pay gas in USDC via its fee adapter, not the token.
    AGENT_FEE_CURRENCY: z.enum(['CELO', 'USDC']).default('CELO'),
    CELO_USDC_FEE_ADAPTER: optionalEvmAddress,
    // USDC atomic units (6 decimals), never shared with the CELO wei settings above.
    GAS_USDC_MIN_ATOMIC: wei('100000'),
    GAS_USDC_TOPUP_ATOMIC: wei('500000'),
    GAS_USDC_ORG_DAILY_CAP_ATOMIC: wei('2000000'),
    GAS_USDC_DAILY_CAP_ATOMIC: wei('20000000'),
    // ADR-0032: naira on-ramp into the pay vault; caps are USDC atomic units per UTC day.
    RAMP_PROVIDER: z.enum(['off', 'mock']).default('off'),
    RAMP_DAILY_CAP_ATOMIC: wei('1000000000'),
    RAMP_PLATFORM_DAILY_CAP_ATOMIC: wei('10000000000'),
    // ADR-0026: Chainalysis Sanctions Oracle, read-only on Celo mainnet (not deployed on Sepolia).
    SANCTIONS_ORACLE_RPC_URL: serviceUrl(['https:', 'http:']).default(
      'https://forno.celo.org',
    ),
    SANCTIONS_ORACLE_ADDRESS: z
      .string()
      .regex(/^0x[0-9a-fA-F]{40}$/)
      .default('0x40C57923924B5c5c5455c48D93317139ADDaC8fb')
      .transform((value) => value.toLowerCase() as `0x${string}`),
    // Operator deny list, comma-separated; the only way to produce a screening hit on testnet.
    SCREEN_DENY: z.preprocess(
      (value) =>
        typeof value === 'string'
          ? value
              .split(',')
              .map((entry) => entry.trim())
              .filter(Boolean)
          : (value ?? []),
      z.array(
        z
          .string()
          .regex(/^0x[0-9a-fA-F]{40}$/)
          .transform((value) => value.toLowerCase() as `0x${string}`),
      ),
    ),
    PRIVY_APP_ID: optionalSecret,
    // Defaults to Privy's per-app JWKS endpoint; overriding it is rejected outside tests.
    PRIVY_JWKS_URL: z.preprocess(
      (value) => (value === '' ? undefined : value),
      serviceUrl(['https:', 'http:']).optional(),
    ),
    DEEPSEEK_BASE_URL: serviceUrl(['https:']).default(
      'https://api.deepseek.com',
    ),
    DEEPSEEK_API_KEY: optionalSecret,
    ENCRYPTION_KEY_BASE64: optionalSecret,
    ENCRYPTION_KEY_VERSION: z
      .string()
      .trim()
      .min(1)
      .max(100)
      .default('local-ephemeral-v1'),
    DEEPSEEK_MODEL: z
      .string()
      .trim()
      .regex(/^[A-Za-z0-9._-]{3,100}$/)
      .default('deepseek-flash'),
  })
  .superRefine((value, context) => {
    if (value.LIVE_TRANSFERS_ENABLED && !value.CELO_VAULT_ENABLED) {
      context.addIssue({
        code: 'custom',
        path: ['LIVE_TRANSFERS_ENABLED'],
        message: 'Live transfers require an explicitly enabled adapter',
      });
    }
    if (
      value.CELO_VAULT_ENABLED &&
      (!value.LIVE_TRANSFERS_ENABLED ||
        !value.CELO_RPC_URL ||
        !value.CELO_CHAIN_ID ||
        !value.CELO_VAULT_FACTORY ||
        !value.CELO_USDC_ADDRESS)
    ) {
      context.addIssue({
        code: 'custom',
        path: ['CELO_VAULT_ENABLED'],
        message:
          'Celo vault requires the global live gate, RPC URL, chain ID, factory and token',
      });
    }
    if (
      value.GAS_MIN_WEI >= value.GAS_TOPUP_WEI ||
      value.GAS_TOPUP_WEI > value.GAS_ORG_DAILY_CAP_WEI ||
      value.GAS_ORG_DAILY_CAP_WEI > value.GAS_DAILY_CAP_WEI
    ) {
      context.addIssue({
        code: 'custom',
        path: ['GAS_TOPUP_WEI'],
        message:
          'Gas settings need min < top-up <= per-business daily cap <= global daily cap',
      });
    }
    if (value.RAMP_DAILY_CAP_ATOMIC > value.RAMP_PLATFORM_DAILY_CAP_ATOMIC) {
      context.addIssue({
        code: 'custom',
        path: ['RAMP_DAILY_CAP_ATOMIC'],
        message: 'A business on-ramp cap cannot exceed the platform cap',
      });
    }
    if (
      value.AGENT_VENDOR === 'x402' &&
      (!value.X402_VENDOR_URL ||
        !value.X402_VENDOR_PAY_TO ||
        !value.CELO_USDC_ADDRESS ||
        !value.CELO_RPC_URL ||
        value.CELO_CHAIN_ID !== 11_142_220)
    ) {
      context.addIssue({
        code: 'custom',
        path: ['AGENT_VENDOR'],
        message:
          'x402 needs X402_VENDOR_URL, X402_VENDOR_PAY_TO, CELO_USDC_ADDRESS, CELO_RPC_URL and Celo Sepolia (11142220)',
      });
    }
    if (
      value.AGENT_FEE_CURRENCY === 'USDC' &&
      (!value.CELO_USDC_FEE_ADAPTER || !value.CELO_USDC_ADDRESS)
    ) {
      context.addIssue({
        code: 'custom',
        path: ['CELO_USDC_FEE_ADAPTER'],
        message:
          'USDC gas requires CELO_USDC_FEE_ADAPTER and CELO_USDC_ADDRESS',
      });
    }
    if (
      value.GAS_USDC_MIN_ATOMIC >= value.GAS_USDC_TOPUP_ATOMIC ||
      value.GAS_USDC_TOPUP_ATOMIC > value.GAS_USDC_ORG_DAILY_CAP_ATOMIC ||
      value.GAS_USDC_ORG_DAILY_CAP_ATOMIC > value.GAS_USDC_DAILY_CAP_ATOMIC
    ) {
      context.addIssue({
        code: 'custom',
        path: ['GAS_USDC_TOPUP_ATOMIC'],
        message:
          'USDC gas settings need min < top-up <= per-business daily cap <= global daily cap',
      });
    }
    // ADR-0024: agent keys are sealed with it; an ephemeral key would lose them on restart.
    if (value.CELO_VAULT_ENABLED && !value.ENCRYPTION_KEY_BASE64) {
      context.addIssue({
        code: 'custom',
        path: ['ENCRYPTION_KEY_BASE64'],
        message: 'Celo vault requires ENCRYPTION_KEY_BASE64 to seal agent keys',
      });
    }
    if (
      value.NODE_ENV === 'production' &&
      value.CELO_RPC_URL &&
      new URL(value.CELO_RPC_URL).protocol !== 'https:'
    ) {
      context.addIssue({
        code: 'custom',
        path: ['CELO_RPC_URL'],
        message: 'Production Celo RPC must use HTTPS',
      });
    }
    // The JWKS decides who can log in; only tests may point it somewhere else.
    if (value.PRIVY_JWKS_URL && value.NODE_ENV !== 'test') {
      context.addIssue({
        code: 'custom',
        path: ['PRIVY_JWKS_URL'],
        message: 'PRIVY_JWKS_URL is only allowed when NODE_ENV=test',
      });
    }
    if (
      value.FEATURE_PAYROLL_BATCH_PAYOUT &&
      (!value.CELO_VAULT_ENABLED || value.CELO_CHAIN_ID !== 11142220)
    ) {
      // ADR-0022: Celo Sepolia only until a mainnet decision.
      context.addIssue({
        code: 'custom',
        path: ['FEATURE_PAYROLL_BATCH_PAYOUT'],
        message:
          'Payroll payouts require the Celo vault config on Celo Sepolia',
      });
    }
    if (value.AI_CFO_PROVIDER === 'deepseek' && !value.DEEPSEEK_API_KEY) {
      context.addIssue({
        code: 'custom',
        path: ['AI_CFO_PROVIDER'],
        message: 'DeepSeek CFO requires a server API key',
      });
    }
    if (
      value.AI_BILL_READER === 'deepseek' &&
      (!value.DEEPSEEK_API_KEY || !value.CFO_LOG_SIGNING_KEY)
    ) {
      context.addIssue({
        code: 'custom',
        path: ['AI_BILL_READER'],
        message:
          'DeepSeek bill reading requires DEEPSEEK_API_KEY and CFO_LOG_SIGNING_KEY',
      });
    }
    if (value.AI_CFO_PROVIDER === 'deepseek' && !value.CFO_LOG_SIGNING_KEY) {
      context.addIssue({
        code: 'custom',
        path: ['CFO_LOG_SIGNING_KEY'],
        message: 'Real CFO output must be signed into the CFO log (ADR-0027)',
      });
    }
  });

export type AppEnvironment = z.infer<typeof envSchema>;
export const APP_ENVIRONMENT = Symbol('APP_ENVIRONMENT');

export function parseEnvironment(
  input: NodeJS.ProcessEnv = process.env,
): AppEnvironment {
  const result = envSchema.safeParse({
    ...input,
    API_PORT: input.API_PORT ?? input.PORT,
  });
  if (!result.success) {
    // Zod issues can include submitted values. Only schema-owned field names escape.
    throw new Error(
      `Invalid configuration: ${[...new Set(result.error.issues.map((issue) => issue.path[0]))].join(', ')}`,
    );
  }
  return result.data;
}
