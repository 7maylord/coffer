import { randomUUID } from 'node:crypto';
import {
  Inject,
  Injectable,
  Optional,
  type OnModuleDestroy,
} from '@nestjs/common';
import {
  PrismaClient,
  type ScreeningLevel,
  type ScreeningSource,
} from '@prisma/client';
import { createPublicClient, http, parseAbi, type Hex } from 'viem';
import { privateKeyToAccount } from 'viem/accounts';
import { APP_ENVIRONMENT, type AppEnvironment } from '../config/env.js';
import type { Screening } from './bill-routing.js';
import { VAULT_CHAIN, type Address, type VaultChain } from './vault-chain.js';

export const SANCTIONS_LOOKUPS = Symbol('SANCTIONS_LOOKUPS');

/** Both lookups throw when the source can't answer: callers fail closed. */
export interface SanctionsLookups {
  /** Chainalysis Sanctions Oracle. */
  sanctioned(address: Address): Promise<boolean>;
  /** Circle's USDC blacklist on the payment chain. */
  blacklisted(address: Address): Promise<boolean>;
}

const oracleAbi = parseAbi([
  'function isSanctioned(address addr) view returns (bool)',
]);
const usdcAbi = parseAbi([
  'function isBlacklisted(address account) view returns (bool)',
]);

const SANCTIONS_API_TIMEOUT_MS = 5_000;

/**
 * Queries an HTTPS sanctions API (`GET <base>/v1/check/<address>?only=sanctions`).
 * Fails closed (throws) on non-HTTPS URLs, embedded credentials, non-2xx responses,
 * timeouts, incomplete coverage, or unrecognized statuses.
 */
export async function checkSanctionedViaApi(
  address: Address,
  apiUrl: string,
  apiKey?: string,
): Promise<boolean> {
  let base: URL;
  try {
    base = new URL(apiUrl.trim());
  } catch {
    throw new Error('Invalid SANCTIONS_API_URL');
  }
  if (base.protocol !== 'https:' || base.username || base.password) {
    throw new Error(
      'SANCTIONS_API_URL must use https without embedded credentials',
    );
  }
  const basePath = base.pathname.replace(/\/+$/, '');
  const endpoint = new URL(base.origin);
  endpoint.pathname = `${basePath}/v1/check/${encodeURIComponent(address)}`;
  endpoint.searchParams.set('only', 'sanctions');

  const headers: Record<string, string> = { Accept: 'application/json' };
  const trimmedKey = apiKey?.trim();
  if (trimmedKey) headers.Authorization = `Bearer ${trimmedKey}`;

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), SANCTIONS_API_TIMEOUT_MS);
  try {
    const res = await fetch(endpoint.toString(), {
      headers,
      signal: controller.signal,
    });
    if (!res.ok) throw new Error(`Sanctions API HTTP ${res.status}`);
    const body = (await res.json()) as {
      sanctions?: { complete?: unknown; status?: unknown };
    };
    if (body?.sanctions?.complete !== true) {
      throw new Error('Sanctions API returned incomplete coverage');
    }
    const status = body.sanctions.status;
    if (status === 'SANCTIONED') return true;
    if (status === 'NONE' || status === 'UNSANCTIONED') return false;
    throw new Error('Sanctions API returned unrecognized status');
  } finally {
    clearTimeout(timer);
  }
}

export class ViemSanctionsLookups implements SanctionsLookups {
  private readonly oracleClient;
  private readonly paymentClient;
  private readonly apiUrl?: string;
  private readonly apiKey?: string;

  constructor(
    private readonly oracle: { rpcUrl: string; address: Address },
    private readonly usdc: { rpcUrl?: string; token?: Address },
    api?: { url?: string; apiKey?: string },
  ) {
    this.oracleClient = createPublicClient({ transport: http(oracle.rpcUrl) });
    this.paymentClient = usdc.rpcUrl
      ? createPublicClient({ transport: http(usdc.rpcUrl) })
      : null;
    this.apiUrl = api?.url?.trim() || undefined;
    this.apiKey = api?.apiKey?.trim() || undefined;
  }

  sanctioned(address: Address) {
    if (this.apiUrl) {
      return checkSanctionedViaApi(address, this.apiUrl, this.apiKey);
    }
    return this.oracleClient.readContract({
      address: this.oracle.address,
      abi: oracleAbi,
      functionName: 'isSanctioned',
      args: [address],
    });
  }

  blacklisted(address: Address) {
    const token = this.usdc.token;
    if (!this.paymentClient || !token)
      throw new Error('USDC blacklist is not configured');
    return this.paymentClient.readContract({
      address: token,
      abi: usdcAbi,
      functionName: 'isBlacklisted',
      args: [address],
    });
  }
}

const ZERO = '0x0000000000000000000000000000000000000000';
const RESCREEN_MS = 20 * 3_600_000;
const HOP_TTL_MS = 30 * 86_400_000;
const HOP_WINDOW = 50_000n; // the Sepolia RPC serves this many blocks per log query
const FIRST_LOOKBACK = 86_400n; // about a day of 1-second Celo blocks
// ponytail: one sweep reads every payee in turn; page by screenedAt if payees pass a few hundred.
const MAX_PAYEES = 200;

interface PayeeRef {
  id: string;
  organizationId: string;
  address: string;
}

/** ADR-0026: screens bill payees, directly and one hop out. No model: lookups and fixed rules. */
@Injectable()
export class PayeeScreening implements OnModuleDestroy {
  private readonly prisma: PrismaClient;
  private readonly deny: Set<string>;

  constructor(
    @Inject(APP_ENVIRONMENT) private readonly environment: AppEnvironment,
    @Inject(SANCTIONS_LOOKUPS) private readonly lookups: SanctionsLookups,
    @Optional()
    @Inject(VAULT_CHAIN)
    private readonly chain: VaultChain | null = null,
  ) {
    this.prisma = new PrismaClient({
      datasourceUrl: environment.DATABASE_URL,
      log: [],
      errorFormat: 'minimal',
    });
    this.deny = new Set(environment.SCREEN_DENY);
  }

  /** Why the address must not be paid, or null. Throws when a source can't answer. */
  async denied(address: string): Promise<ScreeningSource | null> {
    const lower = address.toLowerCase() as Address;
    if (this.deny.has(lower)) return 'DENY_LIST';
    const [sanctioned, blacklisted] = await Promise.all([
      this.lookups.sanctioned(lower),
      this.lookups.blacklisted(lower),
    ]);
    if (sanctioned) return 'SANCTIONS_ORACLE';
    if (blacklisted) return 'USDC_BLACKLIST';
    return null;
  }

  /** Checked live before the agent signs for this payee. Throws when a lookup fails: send nothing. */
  async check(payee: PayeeRef, now = new Date()): Promise<Screening> {
    if (await this.screenDirect(payee, now)) return 'STOP';
    const hold = await this.prisma.screeningFinding.findFirst({
      where: {
        payeeId: payee.id,
        address: payee.address.toLowerCase(),
        level: 'HOLD',
        clearedAt: null,
        createdAt: { gte: new Date(now.getTime() - HOP_TTL_MS) },
      },
      select: { id: true },
    });
    return hold ? 'HOLD' : 'CLEAR';
  }

  /** Daily direct re-screen and the one-hop scan of every payee's USDC transfers. */
  async sweep(now = new Date()): Promise<void> {
    const token = this.environment.CELO_USDC_ADDRESS;
    if (!this.chain || !token) return;
    const [payees, own, latest] = await Promise.all([
      this.prisma.payee.findMany({
        orderBy: { screenedAt: { sort: 'asc', nulls: 'first' } },
        take: MAX_PAYEES,
      }),
      this.ownAddresses(),
      this.chain.latestBlock(),
    ]);
    const verdicts = new Map<string, Promise<ScreeningSource | null>>();
    for (const payee of payees) {
      const address = payee.address.toLowerCase() as Address;
      try {
        const rescreen =
          !payee.screenedAt ||
          now.getTime() - payee.screenedAt.getTime() > RESCREEN_MS;
        if (rescreen) await this.screenDirect(payee, now);
        const from =
          payee.hopCursorBlock === null
            ? latest > FIRST_LOOKBACK
              ? latest - FIRST_LOOKBACK
              : 0n
            : payee.hopCursorBlock + 1n;
        const to =
          from + HOP_WINDOW - 1n < latest ? from + HOP_WINDOW - 1n : latest;
        for (const transfer of await this.chain.tokenTransfers(
          token,
          address,
          from,
          to,
        )) {
          const other = transfer.from === address ? transfer.to : transfer.from;
          if (other === address || own.has(other)) continue;
          if (!verdicts.has(other)) verdicts.set(other, this.denied(other));
          const source = await verdicts.get(other)!;
          if (source)
            await this.record(payee, 'HOLD', source, now, other, transfer.txHash);
        }
        // Only this address's cursor: a confirmed address change resets both fields.
        await this.prisma.payee.updateMany({
          where: { id: payee.id, address: payee.address },
          data: {
            ...(to >= from ? { hopCursorBlock: to } : {}),
            ...(rescreen ? { screenedAt: now } : {}),
          },
        });
      } catch {
        // This payee retries next sweep. check() still screens it directly before any payment.
      }
    }
  }

  private async screenDirect(payee: PayeeRef, now: Date): Promise<boolean> {
    const source = await this.denied(payee.address);
    if (source) await this.record(payee, 'STOP', source, now);
    else
      await this.prisma.screeningFinding.updateMany({
        where: {
          payeeId: payee.id,
          address: payee.address.toLowerCase(),
          level: 'STOP',
          clearedAt: null,
        },
        data: { clearedAt: now },
      });
    return source !== null;
  }

  /** Stores a finding once, revives a cleared or expired one, and audits only when it is new. */
  private async record(
    payee: PayeeRef,
    level: ScreeningLevel,
    source: ScreeningSource,
    now: Date,
    counterparty = '',
    txHash?: Hex,
  ) {
    const key = {
      payeeId: payee.id,
      address: payee.address.toLowerCase(),
      level,
      counterparty,
    };
    await this.prisma.$transaction(async (tx) => {
      const created = await tx.screeningFinding.createMany({
        data: [
          {
            ...key,
            organizationId: payee.organizationId,
            source,
            txHash: txHash ?? null,
            createdAt: now,
          },
        ],
        skipDuplicates: true,
      });
      const revived = created.count
        ? 0
        : (
            await tx.screeningFinding.updateMany({
              where: {
                ...key,
                OR: [
                  { clearedAt: { not: null } },
                  {
                    level: 'HOLD',
                    createdAt: { lt: new Date(now.getTime() - HOP_TTL_MS) },
                  },
                ],
              },
              data: {
                clearedAt: null,
                createdAt: now,
                source,
                txHash: txHash ?? null,
              },
            })
          ).count;
      if (!created.count && !revived) return;
      await tx.auditEvent.create({
        data: {
          organizationId: payee.organizationId,
          actorId: null,
          eventType:
            level === 'STOP'
              ? 'PAYEE_SANCTIONS_HIT'
              : 'PAYEE_SANCTIONED_COUNTERPARTY',
          entityType: 'PAYEE',
          entityId: payee.id,
          correlationId: randomUUID(),
          metadata: {
            address: key.address,
            source,
            counterparty: counterparty || null,
            txHash: txHash ?? null,
          },
        },
      });
    });
  }

  /** Money moving between Coffer's own vaults, agents and funder is not exposure. */
  private async ownAddresses(): Promise<Set<string>> {
    const [vaults, agents] = await Promise.all([
      this.prisma.payVaultBinding.findMany({ select: { vaultAddress: true } }),
      this.prisma.vaultAgent.findMany({ select: { address: true } }),
    ]);
    const keys = [
      this.environment.VAULT_AGENT_PRIVATE_KEY,
      this.environment.GAS_FUNDER_PRIVATE_KEY,
    ].flatMap((key) => (key ? [privateKeyToAccount(key as Hex).address] : []));
    return new Set(
      [
        ZERO,
        ...vaults.map((row) => row.vaultAddress),
        ...agents.map((row) => row.address),
        ...keys,
      ].map((address) => address.toLowerCase()),
    );
  }

  async onModuleDestroy() {
    await this.prisma.$disconnect();
  }
}
