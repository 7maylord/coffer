// End to end on a local anvil chain and the local Postgres: real contracts, real viem client, real store, real
// ledger. Proves the money paths of ADR-0020 without any testnet. Requires `forge` and `anvil` on PATH.
import { execSync, spawn, type ChildProcess } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { createHash, randomUUID } from 'node:crypto';
import { PrismaClient } from '@prisma/client';
import {
  createPublicClient,
  createWalletClient,
  defineChain,
  http,
  toHex,
  type Abi,
  type Hex,
} from 'viem';
import { mnemonicToAccount } from 'viem/accounts';
import { parseEnvironment } from '../src/config/env.js';
import { DeterministicPolicyEngine } from '../src/policy/policy-engine.js';
import type { PolicyService } from '../src/policy/policy.service.js';
import type { ActivePolicy } from '../src/policy/policy.types.js';
import { commitment } from '../src/policy/proposal-digest.js';
import { AssetRegistry } from '../src/treasury/asset-registry.js';
import { LedgerService } from '../src/treasury/ledger.service.js';
import { PrismaLedgerStore } from '../src/treasury/prisma-ledger.store.js';
import { LocalKeystoreSigner } from '../src/vault/agent-keys.js';
import { AgentNonces } from '../src/vault/agent-nonce.js';
import { GasTopUps } from '../src/vault/gas-topup.js';
import { PayeeScreening } from '../src/vault/screening.js';
import { PrismaVaultStore } from '../src/vault/prisma-vault.store.js';
import {
  ViemVaultChain,
  type Address,
  type VaultChain,
} from '../src/vault/vault-chain.js';
import { VaultOutboxProcessor } from '../src/vault/vault-outbox.processor.js';
import {
  bindingMessage,
  organizationCommitmentHex,
  VaultService,
} from '../src/vault/vault.service.js';

const PORT = 8601;
const RPC = `http://127.0.0.1:${PORT}`;
const CHAIN_ID = 31337;
// Anvil's public development mnemonic: these accounts hold only local test ETH.
const MNEMONIC = 'test test test test test test test test test test test junk';
const evmRoot = new URL('../../contracts/evm/', import.meta.url).pathname;
const chain = defineChain({
  id: CHAIN_ID,
  name: 'anvil',
  nativeCurrency: { name: 'ETH', symbol: 'ETH', decimals: 18 },
  rpcUrls: { default: { http: [RPC] } },
});

const account = (index: number) =>
  mnemonicToAccount(MNEMONIC, { addressIndex: index });
const owner = account(0);
const agent = account(1);
const supplier = account(2);
const attacker = account(3);
// Coffer's gas funder (ADR-0024); account 4 and 5 are a supplier and a customer.
const funder = account(6);
const lower = (address: string) => address.toLowerCase() as Address;

function artifact(file: string, name: string) {
  const json = JSON.parse(
    readFileSync(`${evmRoot}out/${file}/${name}.json`, 'utf8'),
  ) as {
    abi: Abi;
    bytecode: { object: Hex };
  };
  return { abi: json.abi, bytecode: json.bytecode.object };
}

describe('Celo pay vault on anvil (ADR-0020)', () => {
  const publicClient = createPublicClient({ chain, transport: http(RPC) });
  const ownerWallet = createWalletClient({
    chain,
    account: owner,
    transport: http(RPC),
  });
  const attackerWallet = createWalletClient({
    chain,
    account: attacker,
    transport: http(RPC),
  });
  const prisma = new PrismaClient();
  const suffix = randomUUID().slice(0, 8);
  const usdc = artifact('CofferPayVault.t.sol', 'USDC');
  const factoryArtifact = artifact(
    'CofferVaultFactory.sol',
    'CofferVaultFactory',
  );
  const vaultArtifact = artifact('CofferPayVault.sol', 'CofferPayVault');

  let anvil: ChildProcess;
  let token: Address;
  let factory: Address;
  let vault: Address;
  let organizationId: string;
  let userId: string;
  let store: PrismaVaultStore;
  let ledgerStore: PrismaLedgerStore;
  let service: VaultService;
  let realChain: ViemVaultChain;
  let processor: VaultOutboxProcessor;
  let signer: LocalKeystoreSigner;
  let nonces: AgentNonces;
  let gas: GasTopUps;
  let screening: PayeeScreening;
  let makeProcessor: (chainOverride: VaultChain) => VaultOutboxProcessor;

  async function deploy(abi: Abi, bytecode: Hex, args: unknown[] = []) {
    const hash = await ownerWallet.deployContract({ abi, bytecode, args });
    const receipt = await publicClient.waitForTransactionReceipt({ hash });
    return lower(receipt.contractAddress!);
  }

  async function write(
    functionName: string,
    address: Address,
    abi: Abi,
    args: unknown[],
  ) {
    const hash = await ownerWallet.writeContract({
      address,
      abi,
      functionName,
      args,
    });
    await publicClient.waitForTransactionReceipt({ hash });
  }

  const mine = () =>
    publicClient.request({
      method: 'anvil_mine' as never,
      params: [toHex(80)] as never,
    });
  const balance = (address: Address) =>
    publicClient.readContract({
      address: token,
      abi: usdc.abi,
      functionName: 'balanceOf',
      args: [address],
    }) as Promise<bigint>;

  /** Run the processor until the bill reaches one of `until` with nothing in flight. */
  async function drive(
    billId: string,
    until: string[],
    p = processor,
    at = () => new Date(),
  ) {
    for (let step = 0; step < 25; step += 1) {
      const bill = await store.bill(organizationId, billId);
      if (bill && until.includes(bill.status) && !bill.pendingTxHash)
        return bill;
      await mine();
      await p.advance(organizationId, billId, at());
    }
    throw new Error(
      `bill ${billId} never reached ${until.join('|')}: ${(await store.bill(organizationId, billId))?.status}`,
    );
  }

  const doc = (text: string) => createHash('sha256').update(text).digest('hex');

  beforeAll(async () => {
    execSync('forge build -q', { cwd: evmRoot, stdio: 'ignore' });
    anvil = spawn('anvil', ['--port', String(PORT), '--silent'], {
      stdio: 'ignore',
    });
    for (let i = 0; i < 50; i += 1) {
      try {
        await publicClient.getChainId();
        break;
      } catch {
        await new Promise((resolve) => setTimeout(resolve, 100));
      }
    }

    // Anvil restarts at the same addresses, so bindings from earlier runs on chain 31337 would collide.
    await prisma.payVaultBinding.deleteMany({ where: { chainId: CHAIN_ID } });
    token = await deploy(usdc.abi, usdc.bytecode);
    factory = await deploy(factoryArtifact.abi, factoryArtifact.bytecode);

    const organization = await prisma.organization.create({
      data: { slug: `vault-${suffix}`, name: `Vault ${suffix}` },
    });
    organizationId = organization.id;
    userId = (
      await prisma.user.create({ data: { displayName: `Owner ${suffix}` } })
    ).id;

    // The owner creates the vault from their own wallet: 100 USDC per bill, 250 per week, supplier pre-approved.
    await write('create', factory, factoryArtifact.abi, [
      token,
      organizationCommitmentHex(organizationId),
      agent.address,
      100_000_000n,
      250_000_000n,
      [supplier.address],
    ]);
    const [created] = await publicClient.getContractEvents({
      address: factory,
      abi: factoryArtifact.abi,
      eventName: 'VaultCreated',
      fromBlock: 0n,
    });
    vault = lower(
      (created as unknown as { args: { vault: string } }).args.vault,
    );
    await write('mint', token, usdc.abi, [vault, 1_000_000_000n]);

    const agentKey = toHex(agent.getHdKey().privateKey!);
    const environment = parseEnvironment({
      DATABASE_URL: process.env.DATABASE_URL,
      LIVE_TRANSFERS_ENABLED: 'true',
      CELO_VAULT_ENABLED: 'true',
      CELO_RPC_URL: RPC,
      CELO_CHAIN_ID: String(CHAIN_ID),
      CELO_VAULT_FACTORY: factory,
      CELO_USDC_ADDRESS: token,
      ENCRYPTION_KEY_BASE64: Buffer.alloc(32, 3).toString('base64'),
      GAS_FUNDER_PRIVATE_KEY: toHex(funder.getHdKey().privateKey!),
      VAULT_AGENT_PRIVATE_KEY: agentKey,
    });
    const assets = new AssetRegistry();
    const assetId = `eip155:${CHAIN_ID}:erc20:${token}`;
    assets.registerCeloToken({
      chainId: CHAIN_ID,
      address: token,
      symbol: 'USDC',
      decimals: 6,
      mainnet: false,
    });
    const engine = new DeterministicPolicyEngine(assets);
    const rules = engine.normalizeRules({
      assetLimits: {
        [assetId]: {
          perTransactionCapAtomic: '1000000000',
          rollingWindowCapAtomic: '5000000000',
          approvalRequiredAboveAtomic: '1000000000',
        },
      },
      allowedChainIds: [`eip155:${CHAIN_ID}`],
      allowedRecipientCommitments: [supplier.address, account(4).address].map(
        (address) =>
          commitment(
            'coffer:recipient:v1',
            `eip155:${CHAIN_ID}:${lower(address)}`,
          ).toString('hex'),
      ),
      rollingWindowSeconds: 86_400,
      approvalThreshold: 1,
      agentCapsAtomic: {},
      vendorCapsAtomic: {},
      expiresAt: '2099-01-01T00:00:00.000Z',
      frozen: false,
    });
    const policy = {
      id: 'p',
      organizationId,
      version: 1,
      digest: engine.policyDigest(rules),
      rules,
    } as ActivePolicy;
    const policies = {
      activeOrNull: async () => policy,
    } as unknown as PolicyService;

    store = new PrismaVaultStore(environment);
    ledgerStore = new PrismaLedgerStore(environment);
    const ledger = new LedgerService(ledgerStore, assets);
    realChain = new ViemVaultChain({ rpcUrl: RPC, chainId: CHAIN_ID });
    signer = new LocalKeystoreSigner(environment);
    nonces = new AgentNonces(environment);
    gas = new GasTopUps(environment, realChain, nonces);
    // Anvil has no sanctions oracle or USDC blacklist: real screening over a clean lookup.
    screening = new PayeeScreening(
      environment,
      { sanctioned: async () => false, blacklisted: async () => false },
      realChain,
    );
    service = new VaultService(store, assets, environment, realChain, signer);
    makeProcessor = (c) =>
      new VaultOutboxProcessor(
        environment,
        store,
        c,
        ledger,
        policies,
        engine,
        service,
        signer,
        nonces,
        gas,
        screening,
      );
    processor = makeProcessor(realChain);
  }, 120_000);

  afterAll(async () => {
    anvil?.kill();
    await store?.onModuleDestroy();
    await signer?.onModuleDestroy();
    await nonces?.onModuleDestroy();
    await gas?.onModuleDestroy();
    await screening?.onModuleDestroy();
    await ledgerStore?.onModuleDestroy?.();
    await prisma.$disconnect();
  });

  it('refuses a binding signed by anyone but the on-chain owner', async () => {
    const message = bindingMessage({
      organizationCommitment: organizationCommitmentHex(organizationId),
      vaultAddress: vault,
      chainId: CHAIN_ID,
      factoryAddress: factory,
    });
    const forged = await attackerWallet.signMessage({ message });
    await expect(
      service.bind(organizationId, userId, {
        vaultAddress: vault,
        signature: forged,
      }),
    ).rejects.toThrow('Signature is not from the vault owner');
  });

  it('binds the vault with the owner wallet signature', async () => {
    const message = bindingMessage({
      organizationCommitment: organizationCommitmentHex(organizationId),
      vaultAddress: vault,
      chainId: CHAIN_ID,
      factoryAddress: factory,
    });
    const signature = await ownerWallet.signMessage({ message });
    const binding = await service.bind(organizationId, userId, {
      vaultAddress: vault,
      signature,
    });
    expect(binding.ownerAddress).toBe(lower(owner.address));
  });

  it('proposes the first bill to a new supplier; the owner pays it on-chain; Coffer posts it and pins the supplier', async () => {
    const { bill } = await service.createBill(
      organizationId,
      userId,
      `first-${suffix}`,
      {
        vendorRef: 'acme',
        address: lower(supplier.address),
        amountAtomic: '40000000',
        documentSha256: doc('invoice-1'),
        dueAt: null,
      },
    );
    const proposed = await drive(bill.id, ['PROPOSED']);
    expect(proposed.routeReasons).toEqual(['FIRST_PAYMENT_NEEDS_OWNER']);
    expect(await balance(lower(supplier.address))).toBe(0n);

    await write('approve', vault, vaultArtifact.abi, [bill.billKey]);
    const paid = await drive(bill.id, ['PAID']);
    expect(paid.paidBy).toBe('APPROVED');
    expect(await balance(lower(supplier.address))).toBe(40_000_000n);
    const journal = await prisma.journalTransaction.findFirst({
      where: { organizationId, reference: `vault-bill:${bill.id}` },
    });
    expect(journal?.id).toBe(paid.journalId);
    expect((await store.payee(organizationId, paid.payeeId))?.status).toBe(
      'PINNED',
    );
  }, 60_000);

  it('autopays the next bill to the now-pinned supplier with no human involved', async () => {
    const { bill } = await service.createBill(
      organizationId,
      userId,
      `second-${suffix}`,
      {
        vendorRef: 'acme',
        address: lower(supplier.address),
        amountAtomic: '30000000',
        documentSha256: doc('invoice-2'),
        dueAt: null,
      },
    );
    const paid = await drive(bill.id, ['PAID']);
    expect(paid.paidBy).toBe('AUTOPAID');
    expect(await balance(lower(supplier.address))).toBe(70_000_000n);
  }, 60_000);

  it('proposes instead of autopaying above the per-bill cap', async () => {
    const { bill } = await service.createBill(
      organizationId,
      userId,
      `big-${suffix}`,
      {
        vendorRef: 'acme',
        address: lower(supplier.address),
        amountAtomic: '150000000',
        documentSha256: doc('invoice-big'),
        dueAt: null,
      },
    );
    const proposed = await drive(bill.id, ['PROPOSED']);
    expect(proposed.routeReasons).toEqual(['OVER_PER_BILL_CAP']);
    expect(await balance(lower(supplier.address))).toBe(70_000_000n);
  }, 60_000);

  it('holds a bill whose supplier address changed and puts nothing on-chain', async () => {
    const { bill } = await service.createBill(
      organizationId,
      userId,
      `swap-${suffix}`,
      {
        vendorRef: 'acme',
        address: lower(attacker.address),
        amountAtomic: '10000000',
        documentSha256: doc('invoice-new-bank-details'),
        dueAt: null,
      },
    );
    expect(bill.status).toBe('HELD');
    expect(
      await processor.advance(organizationId, bill.id, new Date()),
    ).toEqual({ done: true });
    expect((await realChain.bill(vault, bill.billKey)).status).toBe('NONE');
    expect(await balance(lower(attacker.address))).toBe(0n);
  });

  it('marks a vanished transaction UNKNOWN without resending, then pays exactly once after operator reconcile', async () => {
    // A second supplier so the held "acme" payee doesn't block this bill.
    await write('setPayee', vault, vaultArtifact.abi, [
      account(4).address,
      true,
    ]);
    const first = await service.createBill(
      organizationId,
      userId,
      `beta-1-${suffix}`,
      {
        vendorRef: 'beta',
        address: lower(account(4).address),
        amountAtomic: '5000000',
        documentSha256: doc('beta-1'),
        dueAt: null,
      },
    );
    // Book it, have the owner pay it, so "beta" gets pinned.
    await drive(first.bill.id, ['PROPOSED']);
    await write('approve', vault, vaultArtifact.abi, [first.bill.billKey]);
    await drive(first.bill.id, ['PAID']);

    const { bill } = await service.createBill(
      organizationId,
      userId,
      `beta-2-${suffix}`,
      {
        vendorRef: 'beta',
        address: lower(account(4).address),
        amountAtomic: '6000000',
        documentSha256: doc('beta-2'),
        dueAt: null,
      },
    );
    // A node that swallows our transactions.
    const blackHole: VaultChain = Object.assign(
      Object.create(Object.getPrototypeOf(realChain)),
      realChain,
      {
        broadcast: async () => undefined,
      },
    );
    const lossy = makeProcessor(blackHole);
    await lossy.advance(organizationId, bill.id, new Date());
    expect((await store.bill(organizationId, bill.id))?.pendingAction).toBe(
      'BOOK',
    );
    const elevenMinutesLater = new Date(Date.now() + 11 * 60_000);
    expect(
      await lossy.advance(organizationId, bill.id, elevenMinutesLater),
    ).toEqual({ done: true });
    expect((await store.bill(organizationId, bill.id))?.status).toBe('UNKNOWN');
    // Refresh can't paper over UNKNOWN; only an operator reconcile can.
    await expect(
      service.refresh(organizationId, userId, bill.id),
    ).rejects.toThrow('operator');

    const before = await balance(lower(account(4).address));
    await service.reconcile(organizationId, userId, bill.id);
    const paid = await drive(bill.id, ['PAID']);
    expect(paid.paidBy).toBe('AUTOPAID');
    expect((await balance(lower(account(4).address))) - before).toBe(
      6_000_000n,
    );
  }, 90_000);

  describe('invoices paid into the vault', () => {
    const customer = account(5);
    const customerWallet = createWalletClient({
      chain,
      account: customer,
      transport: http(RPC),
    });

    async function issue(number: string, amountAtomic: string) {
      return prisma.invoice.create({
        data: {
          organizationId,
          invoiceNumber: `${number}-${suffix}`,
          status: 'ISSUED',
          currency: `eip155:${CHAIN_ID}:erc20:${token}`,
          totalAmountAtomic: amountAtomic,
          publicTokenHash: createHash('sha256')
            .update(randomUUID())
            .digest('hex'),
          payeeDestination: vault,
          customer: { displayName: 'Ada Customer' },
          lineItems: [{ description: 'Design work', amountAtomic }],
          metadata: {},
          dueDate: new Date(Date.now() + 7 * 86_400_000),
          issuedAt: new Date(),
          createdByUserId: userId,
        },
      });
    }

    /** Sweep and advance until the invoice's vault record reaches one of `until` with nothing in flight. */
    async function driveInvoice(invoiceId: string, until: string[]) {
      for (let step = 0; step < 25; step += 1) {
        await processor.sweepInvoices();
        const row = await store.vaultInvoiceFor(invoiceId);
        if (row && until.includes(row.status) && !row.pendingTxHash) return row;
        await mine();
        if (row)
          await processor.advanceInvoice(organizationId, row.id, new Date());
      }
      throw new Error(
        `invoice ${invoiceId} never reached ${until.join('|')}: ${(await store.vaultInvoiceFor(invoiceId))?.status}`,
      );
    }

    async function customerPays(invoiceKey: Hex, amount: bigint) {
      await write('mint', token, usdc.abi, [customer.address, amount]);
      for (const [address, abi, functionName, args] of [
        [token, usdc.abi, 'approve', [vault, amount]],
        [vault, vaultArtifact.abi, 'payInvoice', [invoiceKey]],
      ] as const) {
        const hash = await customerWallet.writeContract({
          address,
          abi,
          functionName,
          args: [...args],
        });
        await publicClient.waitForTransactionReceipt({ hash });
      }
    }

    it('books an issued invoice, takes the customer payment into the vault once, and posts it as revenue, not funding', async () => {
      const invoice = await issue('INV-A', '75000000');
      const open = await driveInvoice(invoice.id, ['OPEN']);
      const onChain = await realChain.invoice(vault, open.invoiceKey);
      expect(onChain).toEqual({
        amount: 75_000_000n,
        docHash: open.docHash,
        status: 'OPEN',
      });

      const before = await balance(vault);
      await customerPays(open.invoiceKey, 75_000_000n);
      const paid = await driveInvoice(invoice.id, ['PAID']);
      expect(paid.payerAddress).toBe(lower(customer.address));
      expect((await balance(vault)) - before).toBe(75_000_000n);

      const updated = await prisma.invoice.findUniqueOrThrow({
        where: { id: invoice.id },
      });
      expect(updated.status).toBe('PAID');
      expect(updated.verifiedReceivedAtomic.toFixed(0)).toBe('75000000');
      const journals = await prisma.journalTransaction.findMany({
        where: { organizationId },
        select: { id: true, reference: true },
      });
      expect(
        journals.find((j) => j.reference === `vault-invoice:${paid.id}`)?.id,
      ).toBe(paid.journalId);
      // The same money must not also show up as an owner deposit.
      expect(
        journals.filter((j) =>
          j.reference.startsWith(`vault-transfer:${paid.paidTxHash}`),
        ),
      ).toEqual([]);
    }, 90_000);

    it('cancels an invoice on chain once it is voided in Coffer, after which it cannot be paid', async () => {
      const invoice = await issue('INV-B', '20000000');
      const open = await driveInvoice(invoice.id, ['OPEN']);
      await prisma.invoice.update({
        where: { id: invoice.id },
        data: { status: 'VOID', voidedAt: new Date() },
      });
      await driveInvoice(invoice.id, ['CANCELLED']);
      expect((await realChain.invoice(vault, open.invoiceKey)).status).toBe(
        'CANCELLED',
      );
      await expect(
        customerPays(open.invoiceKey, 20_000_000n),
      ).rejects.toThrow();
    }, 90_000);
  });
  // ADR-0024: once the owner points the vault at this business's own agent, that key signs and the
  // shared slice-1 key can no longer act for this vault.
  it("autopays with the business's own agent after the owner switches the vault to it", async () => {
    const before = await service.overview(organizationId);
    expect(before.agentRotationNeeded).toBe(true);
    const businessAgent = before.agentAddress!;
    expect(businessAgent).not.toBe(lower(agent.address));

    // No manual funding: the funder tops the new agent up before its first transaction.
    expect(await publicClient.getBalance({ address: businessAgent })).toBe(0n);
    await write('setAgent', vault, vaultArtifact.abi, [businessAgent]);
    expect((await service.overview(organizationId)).agentRotationNeeded).toBe(
      false,
    );

    const { bill } = await service.createBill(
      organizationId,
      userId,
      `rotated-${suffix}`,
      {
        vendorRef: 'beta',
        address: lower(account(4).address),
        amountAtomic: '10000000',
        documentSha256: doc('invoice-rotated'),
        dueAt: null,
      },
    );
    const paid = await drive(bill.id, ['PAID']);
    expect(paid.paidBy).toBe('AUTOPAID');
    const sent = await publicClient.getTransaction({
      hash: paid.paidTxHash as Hex,
    });
    expect(lower(sent.from)).toBe(businessAgent);
    const topUps = await prisma.gasTopUp.findMany({
      where: { organizationId },
    });
    expect(topUps).toHaveLength(1);
    expect(
      lower(
        (await publicClient.getTransaction({ hash: topUps[0]!.txHash as Hex }))
          .from,
      ),
    ).toBe(lower(funder.address));
  }, 60_000);
});
