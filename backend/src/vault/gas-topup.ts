import { Inject, Injectable, type OnModuleDestroy } from '@nestjs/common';
import { Prisma, PrismaClient } from '@prisma/client';
import type { Hex } from 'viem';
import { privateKeyToAccount, type LocalAccount } from 'viem/accounts';
import { APP_ENVIRONMENT, type AppEnvironment } from '../config/env.js';
import { AgentNonces } from './agent-nonce.js';
import { VAULT_CHAIN, type Address, type VaultChain } from './vault-chain.js';

/** READY: send now. WAIT: a top-up is on its way. CAPPED: a daily cap stops further top-ups. */
export type GasState = 'READY' | 'WAIT' | 'CAPPED';

const DAY_MS = 86_400_000;
/** Same window the processor gives its own transactions before calling them unknown. */
const UNCONFIRMED_AFTER_MS = 10 * 60_000;

/**
 * Keeps business agents in gas from Coffer's funder (ADR-0024). Callers must only ask for an agent
 * that is the on-chain agent of a bound, factory-verified vault, so new sign-ups cannot drain it.
 */
@Injectable()
export class GasTopUps implements OnModuleDestroy {
  private readonly prisma: PrismaClient;
  private readonly funder: LocalAccount | null;

  constructor(
    @Inject(APP_ENVIRONMENT) private readonly environment: AppEnvironment,
    @Inject(VAULT_CHAIN) private readonly chain: VaultChain,
    @Inject(AgentNonces)
    private readonly nonces: Pick<AgentNonces, 'withNonce'>,
  ) {
    this.prisma = new PrismaClient({
      datasourceUrl: environment.DATABASE_URL,
      log: [],
      errorFormat: 'minimal',
    });
    this.funder = environment.GAS_FUNDER_PRIVATE_KEY
      ? privateKeyToAccount(environment.GAS_FUNDER_PRIVATE_KEY as Hex)
      : null;
  }

  async ensure(
    organizationId: string,
    agent: Address,
    now = new Date(),
  ): Promise<GasState> {
    const gas = this.settings();
    if ((await this.balance(gas, agent)) >= gas.min) return 'READY';
    if (await this.inFlight(agent, now)) return 'WAIT';
    const funder = this.funder;
    // No funder configured: nobody pays this agent's gas, so wait rather than send a failing tx.
    if (!funder) return 'CAPPED';
    const address = funder.address.toLowerCase() as Address;
    // The funder's lock serializes every top-up, so the pending and cap checks below can't race.
    return this.nonces.withNonce(
      this.environment.CELO_CHAIN_ID!,
      address,
      () => this.chain.pendingNonce(address),
      async (nonce, stillLocked) => {
        if (await this.inFlight(agent, now)) return 'WAIT';
        const amount = gas.topUp;
        const since = new Date(now.getTime() - DAY_MS);
        const [business, everyone] = await Promise.all([
          this.sentSince(gas.currency, since, organizationId),
          this.sentSince(gas.currency, since),
        ]);
        if (business + amount > gas.orgCap || everyone + amount > gas.globalCap)
          return 'CAPPED';
        const { hash, raw } = await this.chain.signTransfer(
          funder,
          agent,
          amount,
          nonce,
          { token: gas.token, feeCurrency: gas.feeCurrency },
        );
        const row = await this.prisma.gasTopUp.create({
          data: {
            organizationId,
            agentAddress: agent,
            currency: gas.currency,
            amountAtomic: new Prisma.Decimal(amount.toString()),
            txHash: hash,
            sentAt: now,
          },
        });
        if (!stillLocked()) {
          // Never broadcast, so it can never land: it must not count toward the caps.
          await this.settle(row.id, 'FAILED');
          return 'WAIT';
        }
        try {
          await this.chain.broadcast(raw);
        } catch {
          // Unknown whether the node took it; the receipt lookup decides.
        }
        return 'WAIT';
      },
    );
  }

  /** Settles this agent's pending top-up from its receipt; true while one is still on its way. */
  private async inFlight(agent: Address, now: Date) {
    const pending = await this.prisma.gasTopUp.findFirst({
      where: { agentAddress: agent, status: 'PENDING' },
    });
    if (!pending) return false;
    const receipt = await this.chain.transferReceipt(pending.txHash as Hex);
    if (!receipt) {
      // Never resent; an unknown top-up still counts toward the caps.
      if (now.getTime() - pending.sentAt.getTime() <= UNCONFIRMED_AFTER_MS)
        return true;
      await this.settle(pending.id, 'UNKNOWN');
      return false;
    }
    await this.settle(
      pending.id,
      receipt.status === 'success' ? 'CONFIRMED' : 'FAILED',
    );
    return false;
  }

  private settle(id: string, status: 'CONFIRMED' | 'FAILED' | 'UNKNOWN') {
    return this.prisma.gasTopUp.updateMany({
      where: { id, status: 'PENDING' },
      data: { status },
    });
  }

  /** What gas is paid in, and the top-up amounts in its atomic units (ADR-0024, ADR-0025). */
  private settings() {
    const e = this.environment;
    return e.AGENT_FEE_CURRENCY === 'USDC'
      ? {
          currency: 'USDC' as const,
          token: e.CELO_USDC_ADDRESS,
          feeCurrency: e.CELO_USDC_FEE_ADAPTER,
          min: e.GAS_USDC_MIN_ATOMIC,
          topUp: e.GAS_USDC_TOPUP_ATOMIC,
          orgCap: e.GAS_USDC_ORG_DAILY_CAP_ATOMIC,
          globalCap: e.GAS_USDC_DAILY_CAP_ATOMIC,
        }
      : {
          currency: 'CELO' as const,
          token: undefined,
          feeCurrency: undefined,
          min: e.GAS_MIN_WEI,
          topUp: e.GAS_TOPUP_WEI,
          orgCap: e.GAS_ORG_DAILY_CAP_WEI,
          globalCap: e.GAS_DAILY_CAP_WEI,
        };
  }

  private async balance(
    gas: ReturnType<GasTopUps['settings']>,
    agent: Address,
  ) {
    return gas.token
      ? this.chain.tokenBalance(
          gas.token,
          agent,
          await this.chain.latestBlock(),
        )
      : this.chain.nativeBalance(agent);
  }

  private async sentSince(
    currency: 'CELO' | 'USDC',
    since: Date,
    organizationId?: string,
  ) {
    const total = await this.prisma.gasTopUp.aggregate({
      _sum: { amountAtomic: true },
      where: {
        currency,
        sentAt: { gte: since },
        status: { not: 'FAILED' },
        ...(organizationId ? { organizationId } : {}),
      },
    });
    return BigInt(
      (total._sum.amountAtomic ?? new Prisma.Decimal(0)).toFixed(0),
    );
  }

  async onModuleDestroy() {
    await this.prisma.$disconnect();
  }
}
