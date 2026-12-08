// oxlint-disable typescript/unbound-method -- Vitest store methods are mock functions.
import {
  ConflictException,
  ForbiddenException,
  ServiceUnavailableException,
} from '@nestjs/common';
import { describe, expect, it, vi } from 'vitest';
import { parseEnvironment } from '../config/env.js';
import { AssetRegistry } from '../treasury/asset-registry.js';
import type { AgentSigner } from './agent-keys.js';
import type { Address, VaultChain } from './vault-chain.js';
import {
  bindingMessage,
  organizationCommitmentHex,
  VaultService,
} from './vault.service.js';
import type { VaultStore } from './vault.types.js';

const ORG = '11111111-1111-4111-8111-111111111111';
const OTHER_ORG = '22222222-2222-4222-8222-222222222222';
const CHAIN_ID = 11142220;
const TOKEN = `0x${'c'.repeat(40)}` as Address;
const FACTORY = `0x${'f'.repeat(40)}` as Address;
const VAULT = `0x${'d'.repeat(40)}` as Address;
const OWNER = `0x${'b'.repeat(40)}` as Address;
const BUSINESS_AGENT = `0x${'a1'.repeat(20)}` as Address;
const BUSINESS_AGENT_CHECKSUM = BUSINESS_AGENT.toUpperCase().replace(
  '0X',
  '0x',
);
const SIGNATURE = `0x${'5'.repeat(130)}` as const;

const environment = parseEnvironment({
  CELO_RPC_URL: 'http://127.0.0.1:8545',
  CELO_CHAIN_ID: String(CHAIN_ID),
  CELO_VAULT_FACTORY: FACTORY,
  CELO_USDC_ADDRESS: TOKEN,
  ENCRYPTION_KEY_BASE64: Buffer.alloc(32, 3).toString('base64'),
});

function setup(
  options: {
    orgCommitment?: string;
    isVault?: boolean;
    signatureValid?: boolean;
    token?: Address;
    agent?: Address;
  } = {},
) {
  const chain = {
    chainId: vi.fn(async () => CHAIN_ID),
    isVault: vi.fn(async () => options.isVault ?? true),
    vaultState: vi.fn(async () => ({
      owner: OWNER,
      token: options.token ?? TOKEN,
      orgCommitment: options.orgCommitment ?? organizationCommitmentHex(ORG),
      agent: options.agent ?? `0x${'e'.repeat(40)}`,
      perBillCap: 1n,
      weekCap: 1n,
      spent: 0n,
      weekStart: 0n,
    })),
    verifySignature: vi.fn(async () => options.signatureValid ?? true),
    token: vi.fn(async () => ({ symbol: 'USDC', decimals: 6 })),
    latestBlock: vi.fn(async () => 1234n),
    nativeBalance: vi.fn(async () => 7n * 10n ** 16n),
  } as unknown as VaultChain;
  const store = {
    saveBinding: vi.fn(async (input: object) => ({
      ...input,
      cashSyncedBlock: null,
    })),
    binding: vi.fn(async () => null),
    createBill: vi.fn(),
  } as unknown as VaultStore;
  const service = new VaultService(
    store,
    new AssetRegistry(),
    environment,
    chain,
    {
      accountFor: vi.fn(async () => ({ address: BUSINESS_AGENT_CHECKSUM })),
    } as unknown as AgentSigner,
  );
  return { service, chain, store };
}

describe('VaultService.bind: only the real owner can attach their own vault', () => {
  it('binds a factory vault created for this organization, signed by its owner', async () => {
    const { service, chain, store } = setup();
    await service.bind(ORG, 'user-1', {
      vaultAddress: VAULT,
      signature: SIGNATURE,
    });
    expect(chain.verifySignature).toHaveBeenCalledWith(
      OWNER,
      bindingMessage({
        organizationCommitment: organizationCommitmentHex(ORG),
        vaultAddress: VAULT,
        chainId: CHAIN_ID,
        factoryAddress: FACTORY,
      }),
      SIGNATURE,
    );
    expect(store.saveBinding).toHaveBeenCalledWith(
      expect.objectContaining({
        ownerAddress: OWNER,
        assetId: `eip155:${CHAIN_ID}:erc20:${TOKEN}`,
        fromBlock: 1234n,
      }),
    );
  });

  it("rejects another organization's vault even with a valid owner signature", async () => {
    const { service, store } = setup({
      orgCommitment: organizationCommitmentHex(OTHER_ORG),
    });
    await expect(
      service.bind(ORG, 'user-1', {
        vaultAddress: VAULT,
        signature: SIGNATURE,
      }),
    ).rejects.toBeInstanceOf(ForbiddenException);
    expect(store.saveBinding).not.toHaveBeenCalled();
  });

  it('rejects a lookalike contract the factory did not create', async () => {
    const { service } = setup({ isVault: false });
    await expect(
      service.bind(ORG, 'user-1', {
        vaultAddress: VAULT,
        signature: SIGNATURE,
      }),
    ).rejects.toBeInstanceOf(ForbiddenException);
  });

  it('rejects a signature that is not from the on-chain owner', async () => {
    const { service } = setup({ signatureValid: false });
    await expect(
      service.bind(ORG, 'user-1', {
        vaultAddress: VAULT,
        signature: SIGNATURE,
      }),
    ).rejects.toBeInstanceOf(ForbiddenException);
  });

  it('rejects a vault holding a token other than the configured one', async () => {
    const { service } = setup({ token: `0x${'4'.repeat(40)}` });
    await expect(
      service.bind(ORG, 'user-1', {
        vaultAddress: VAULT,
        signature: SIGNATURE,
      }),
    ).rejects.toBeInstanceOf(ForbiddenException);
  });

  it('fails closed when the chain cannot be read', async () => {
    const { service, chain } = setup();
    vi.mocked(chain.isVault).mockRejectedValueOnce(new Error('rpc down'));
    await expect(
      service.bind(ORG, 'user-1', {
        vaultAddress: VAULT,
        signature: SIGNATURE,
      }),
    ).rejects.toBeInstanceOf(ServiceUnavailableException);
  });

  it('is unavailable when Celo is not configured', async () => {
    const service = new VaultService(
      {} as VaultStore,
      new AssetRegistry(),
      parseEnvironment({}),
      null,
    );
    await expect(
      service.bind(ORG, 'user-1', {
        vaultAddress: VAULT,
        signature: SIGNATURE,
      }),
    ).rejects.toBeInstanceOf(ServiceUnavailableException);
  });
});

describe('bindingMessage', () => {
  it('is the exact text the frontend asks the owner to sign (frontend/tests/vault.test.ts pins the same literal)', () => {
    const org = `0x${'ab'.repeat(32)}` as const;
    expect(
      bindingMessage({
        organizationCommitment: org,
        vaultAddress: VAULT,
        chainId: 11142220,
        factoryAddress: FACTORY,
      }),
    ).toBe(
      [
        'Coffer vault binding',
        `organization: ${org}`,
        `vault: ${VAULT}`,
        'chain: 11142220',
        `factory: ${FACTORY}`,
      ].join('\n'),
    );
  });
});

describe('VaultService responses', () => {
  it('serializes to JSON once a vault is bound (block numbers are bigint internally)', async () => {
    const { service, store } = setup();
    vi.mocked(store.binding).mockResolvedValueOnce({
      organizationId: ORG,
      chainId: CHAIN_ID,
      factoryAddress: FACTORY,
      vaultAddress: VAULT,
      ownerAddress: OWNER,
      assetId: `eip155:${CHAIN_ID}:erc20:${TOKEN}`,
      organizationCommitment: organizationCommitmentHex(ORG),
      fromBlock: 1234n,
      cashSyncedBlock: null,
      verifiedAt: new Date(0),
    });
    const overview = JSON.parse(JSON.stringify(await service.overview(ORG)));
    expect(overview.binding.fromBlock).toBe('1234');
    expect(overview.asset).toEqual({
      assetId: `eip155:${CHAIN_ID}:erc20:${TOKEN}`,
      symbol: 'USDC',
      decimals: 6,
    });
  });

  // The owner points the vault at this address; it must be this business's own agent (ADR-0024).
  it("names the business's own agent and asks to switch a vault still on another agent", async () => {
    const { service, store } = setup();
    vi.mocked(store.binding).mockResolvedValueOnce(boundVault());
    expect(await service.overview(ORG)).toMatchObject({
      agentAddress: BUSINESS_AGENT,
      agentGas: {
        symbol: 'CELO',
        decimals: 18,
        balanceAtomic: '70000000000000000',
      },
      onChainAgent: `0x${'e'.repeat(40)}`,
      agentRotationNeeded: true,
    });
  });

  // ADR-0025: in USDC mode the agent's gas is its USDC, read from the token (6 decimals), not CELO.
  it("reports the agent's gas in USDC when agents pay gas in USDC", async () => {
    const { chain } = setup();
    const service = new VaultService(
      { binding: vi.fn(async () => null) } as unknown as VaultStore,
      new AssetRegistry(),
      {
        ...environment,
        AGENT_FEE_CURRENCY: 'USDC',
        CELO_USDC_FEE_ADAPTER: `0x${'6'.repeat(40)}`,
      },
      Object.assign(chain, {
        tokenBalance: vi.fn(async () => 420_000n),
      }),
      {
        accountFor: vi.fn(async () => ({ address: BUSINESS_AGENT })),
      } as unknown as AgentSigner,
    );
    expect((await service.overview(ORG)).agentGas).toEqual({
      symbol: 'USDC',
      decimals: 6,
      balanceAtomic: '420000',
    });
    expect(chain.tokenBalance).toHaveBeenCalledWith(
      TOKEN,
      BUSINESS_AGENT,
      1234n,
    );
  });

  it('asks nothing once the vault names the business agent, or while it is paused', async () => {
    for (const agent of [BUSINESS_AGENT, `0x${'0'.repeat(40)}` as Address]) {
      const { service, store } = setup({ agent });
      vi.mocked(store.binding).mockResolvedValueOnce(boundVault());
      expect(await service.overview(ORG)).toMatchObject({
        agentRotationNeeded: false,
      });
    }
  });

  it('reads no on-chain agent before a vault is bound', async () => {
    const { service } = setup();
    expect(await service.overview(ORG)).toMatchObject({
      agentAddress: BUSINESS_AGENT,
      onChainAgent: null,
      agentRotationNeeded: false,
    });
  });

  it('returns a JSON-safe binding from bind', async () => {
    const { service } = setup();
    const binding = await service.bind(ORG, 'user-1', {
      vaultAddress: VAULT,
      signature: SIGNATURE,
    });
    expect(() => JSON.stringify(binding)).not.toThrow();
  });
});

describe('VaultService.createBill', () => {
  const bill = {
    vendorRef: 'acme',
    address: `0x${'a'.repeat(40)}` as Address,
    amountAtomic: '40000000',
    documentSha256: 'f'.repeat(64),
    dueAt: null,
  };

  it('refuses bills before a vault is bound: there is nothing to pay them from', async () => {
    const { service } = setup();
    await expect(
      service.createBill(ORG, 'user-1', 'key-12345', bill),
    ).rejects.toBeInstanceOf(ConflictException);
  });

  it('refuses an amount the vault contract could not hold (uint96)', async () => {
    const { service, store } = setup();
    vi.mocked(store.binding).mockResolvedValueOnce({ assetId: 'x' } as never);
    await expect(
      service.createBill(ORG, 'user-1', 'key-12345', {
        ...bill,
        amountAtomic: (1n << 96n).toString(),
      }),
    ).rejects.toThrow('Amount exceeds the vault limit');
    expect(store.createBill).not.toHaveBeenCalled();
  });
});

function boundVault() {
  return {
    organizationId: ORG,
    chainId: CHAIN_ID,
    factoryAddress: FACTORY,
    vaultAddress: VAULT,
    ownerAddress: OWNER,
    assetId: `eip155:${CHAIN_ID}:erc20:${TOKEN}`,
    organizationCommitment: organizationCommitmentHex(ORG),
    fromBlock: 1234n,
    cashSyncedBlock: null,
    verifiedAt: new Date(0),
  };
}
