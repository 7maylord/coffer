import { Inject, Injectable, type OnModuleDestroy } from '@nestjs/common';
import { PrismaClient } from '@prisma/client';
import type { Hex } from 'viem';
import {
  generatePrivateKey,
  privateKeyToAccount,
  type LocalAccount,
} from 'viem/accounts';
import { APP_ENVIRONMENT, type AppEnvironment } from '../config/env.js';
import { decodeKey, open, seal } from '../payroll/payroll-crypto.js';
import type { Address } from './vault-chain.js';

/** Signs for one business's vault agent. A KMS-backed signer can replace the local store (ADR-0024). */
export interface AgentSigner {
  accountFor(organizationId: string): Promise<LocalAccount>;
  /** The agent address if a key exists. Read-only: never creates or unseals a key. */
  addressFor(organizationId: string): Promise<Address | null>;
}

export const AGENT_SIGNER = Symbol('AGENT_SIGNER');

export interface SealedAgentKey {
  address: Address;
  sealedKey: Buffer;
  keyNonce: Buffer;
}

const context = (organizationId: string) =>
  `coffer:vault-agent:v1:${organizationId}`;

export function sealAgentKey(
  kek: Buffer,
  organizationId: string,
  key: Hex,
): SealedAgentKey {
  const sealed = seal(
    kek,
    Buffer.from(key.slice(2), 'hex'),
    context(organizationId),
  );
  return {
    address: privateKeyToAccount(key).address.toLowerCase() as Address,
    sealedKey: sealed.ciphertext,
    keyNonce: sealed.nonce,
  };
}

export function openAgentKey(
  kek: Buffer,
  organizationId: string,
  row: SealedAgentKey,
): Hex {
  const key =
    `0x${open(kek, row.sealedKey, row.keyNonce, context(organizationId)).toString('hex')}` as Hex;
  if (privateKeyToAccount(key).address.toLowerCase() !== row.address)
    throw new Error('Agent key does not match its stored address');
  return key;
}

/** Per-business keys sealed in Postgres under ENCRYPTION_KEY_BASE64. Testnet only: KMS before mainnet. */
@Injectable()
export class LocalKeystoreSigner implements AgentSigner, OnModuleDestroy {
  private readonly prisma: PrismaClient;
  private readonly kek: Buffer | null;
  private readonly keyVersion: string;

  constructor(@Inject(APP_ENVIRONMENT) environment: AppEnvironment) {
    this.prisma = new PrismaClient({
      datasourceUrl: environment.DATABASE_URL,
      log: [],
      errorFormat: 'minimal',
    });
    this.kek = environment.ENCRYPTION_KEY_BASE64
      ? decodeKey(environment.ENCRYPTION_KEY_BASE64)
      : null;
    this.keyVersion = environment.ENCRYPTION_KEY_VERSION;
  }

  async addressFor(organizationId: string) {
    const row = await this.prisma.vaultAgent.findUnique({
      where: { organizationId },
      select: { address: true },
    });
    return (row?.address as Address | undefined) ?? null;
  }

  async accountFor(organizationId: string) {
    if (!this.kek) throw new Error('Agent keys need ENCRYPTION_KEY_BASE64');
    let row = await this.prisma.vaultAgent.findUnique({
      where: { organizationId },
    });
    if (!row) {
      const sealed = sealAgentKey(
        this.kek,
        organizationId,
        generatePrivateKey(),
      );
      // Two callers may race; the unique organizationId keeps the first key.
      await this.prisma.vaultAgent.createMany({
        data: [
          {
            organizationId,
            keyVersion: this.keyVersion,
            address: sealed.address,
            sealedKey: Uint8Array.from(sealed.sealedKey),
            keyNonce: Uint8Array.from(sealed.keyNonce),
          },
        ],
        skipDuplicates: true,
      });
      row = await this.prisma.vaultAgent.findUniqueOrThrow({
        where: { organizationId },
      });
    }
    if (row.keyVersion !== this.keyVersion)
      throw new Error('Agent key encryption version unavailable');
    return privateKeyToAccount(
      openAgentKey(this.kek, organizationId, {
        address: row.address as Address,
        sealedKey: Buffer.from(row.sealedKey),
        keyNonce: Buffer.from(row.keyNonce),
      }),
    );
  }

  async onModuleDestroy() {
    await this.prisma.$disconnect();
  }
}
