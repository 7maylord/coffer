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
const deploymentDigests = z.preprocess(
  (value) =>
    typeof value === 'string' && value.trim()
      ? value.split(',').map((entry) => entry.trim())
      : [],
  z
    .array(z.string().regex(/^[0-9a-f]{64}$/))
    .min(0)
    .max(20),
);
const optionalEvmAddress = z.preprocess(
  (value) => (value === '' ? undefined : value),
  z
    .string()
    .regex(/^0x[0-9a-fA-F]{40}$/)
    .transform((value) => value.toLowerCase() as `0x${string}`)
    .optional(),
);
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
    NEAR_AI_CFO_ENABLED: featureFlag,
    AI_CFO_PROVIDER: z.enum(['mock', 'near-ai']).default('mock'),
    FEATURE_PRIVATE_AI: featureFlag,
    PRIVATE_AI_PROVIDER: z
      .enum(['unavailable', 'near-ai'])
      .default('unavailable'),
    FEATURE_PAYROLL_BATCH_PAYOUT: featureFlag,
    FEATURE_MULTI_TENANT_BILLING: disabled,
    STRICT_TEE_ATTESTATION: z
      .literal('true')
      .default('true')
      .transform(() => true),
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
    VAULT_AGENT_PRIVATE_KEY: z.preprocess(
      (value) => (value === '' ? undefined : value),
      z
        .string()
        .regex(/^0x[0-9a-fA-F]{64}$/)
        .optional(),
    ),
    PRIVY_APP_ID: optionalSecret,
    // Defaults to Privy's per-app JWKS endpoint; overriding it is rejected outside tests.
    PRIVY_JWKS_URL: z.preprocess(
      (value) => (value === '' ? undefined : value),
      serviceUrl(['https:', 'http:']).optional(),
    ),
    NEAR_AI_BASE_URL: serviceUrl(['https:']).default(
      'https://cloud-api.near.ai/v1',
    ),
    NEAR_AI_API_KEY: optionalSecret,
    NEAR_AI_ALLOWED_DEPLOYMENT_DIGESTS: deploymentDigests,
    ENCRYPTION_KEY_BASE64: optionalSecret,
    ENCRYPTION_KEY_VERSION: z
      .string()
      .trim()
      .min(1)
      .max(100)
      .default('local-ephemeral-v1'),
    NEAR_AI_MODEL: z
      .string()
      .trim()
      .min(3)
      .max(200)
      .regex(/^[A-Za-z0-9._-]+\/[A-Za-z0-9._-]+$/)
      .default('z-ai/glm-5.3-flash'),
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
        !value.CELO_USDC_ADDRESS ||
        !value.VAULT_AGENT_PRIVATE_KEY)
    ) {
      context.addIssue({
        code: 'custom',
        path: ['CELO_VAULT_ENABLED'],
        message:
          'Celo vault requires the global live gate, RPC URL, chain ID, factory, token and agent key',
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
    if (
      value.AI_CFO_PROVIDER === 'near-ai' &&
      (!value.NEAR_AI_CFO_ENABLED ||
        !value.NEAR_AI_API_KEY ||
        value.NEAR_AI_ALLOWED_DEPLOYMENT_DIGESTS.length === 0 ||
        new URL(value.NEAR_AI_BASE_URL).origin !== 'https://cloud-api.near.ai')
    ) {
      context.addIssue({
        code: 'custom',
        path: ['AI_CFO_PROVIDER'],
        message:
          'NEAR AI CFO requires its feature flag, server API key, pinned provider, and approved deployment digest',
      });
    }
    if (value.NEAR_AI_CFO_ENABLED && value.AI_CFO_PROVIDER !== 'near-ai') {
      context.addIssue({
        code: 'custom',
        path: ['NEAR_AI_CFO_ENABLED'],
        message: 'NEAR AI CFO flag requires the near-ai provider',
      });
    }
    if (
      value.FEATURE_PRIVATE_AI &&
      (value.PRIVATE_AI_PROVIDER !== 'near-ai' ||
        !value.NEAR_AI_API_KEY ||
        !value.ENCRYPTION_KEY_BASE64 ||
        value.NEAR_AI_ALLOWED_DEPLOYMENT_DIGESTS.length === 0 ||
        new URL(value.NEAR_AI_BASE_URL).origin !== 'https://cloud-api.near.ai')
    ) {
      context.addIssue({
        code: 'custom',
        path: ['FEATURE_PRIVATE_AI'],
        message:
          'Private AI requires the direct NEAR AI provider, API key, persistent encryption key, and approved deployment digest',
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
