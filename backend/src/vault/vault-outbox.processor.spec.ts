// oxlint-disable typescript/unbound-method -- Vitest store methods are mock functions.
import { privateKeyToAccount } from 'viem/accounts';
import { describe, expect, it, vi } from 'vitest';
import { parseEnvironment } from '../config/env.js';
import { DeterministicPolicyEngine } from '../policy/policy-engine.js';
import type { PolicyService } from '../policy/policy.service.js';
import { commitment } from '../policy/proposal-digest.js';
import type { ActivePolicy } from '../policy/policy.types.js';
import { AssetRegistry } from '../treasury/asset-registry.js';
import type { LedgerService } from '../treasury/ledger.service.js';
import type {
  Address,
  InvoicePayment,
  OnChainBill,
  OnChainInvoice,
  VaultChain,
  TokenTransfer,
  VaultReceipt,
  VaultState,
} from './vault-chain.js';
import type { AgentNonces } from './agent-nonce.js';
import type { GasTopUps } from './gas-topup.js';
import type { PayeeScreening } from './screening.js';
import type { AgentSigner } from './agent-keys.js';
import { VaultOutboxProcessor } from './vault-outbox.processor.js';
import type { VaultService } from './vault.service.js';
import { invoiceKeyFor } from './vault.service.js';
import type {
  BillRecord,
  BindingRecord,
  InvoiceToBook,
  PayeeRecord,
  VaultInvoiceRecord,
  VaultStore,
} from './vault.types.js';

const ORG = '11111111-1111-4111-8111-111111111111';
const CHAIN_ID = 11142220;
const TOKEN = `0x${'c'.repeat(40)}` as Address;
const VAULT = `0x${'d'.repeat(40)}` as Address;
const AGENT = `0x${'e'.repeat(40)}` as Address;
const FEE_ADAPTER = `0x${'6'.repeat(40)}` as Address;
const LEGACY_KEY = `0x${'9'.repeat(64)}` as const;
// The address of LEGACY_KEY, the shared slice-1 agent still named by unrotated vaults.
const LEGACY = privateKeyToAccount(LEGACY_KEY).address.toLowerCase() as Address;
const SUPPLIER = `0x${'a'.repeat(40)}` as Address;
const ASSET = `eip155:${CHAIN_ID}:erc20:${TOKEN}`;
const DOC = 'f'.repeat(64);
const KEY = `0x${'1'.repeat(64)}` as const;
const TX = `0x${'2'.repeat(64)}` as const;
const now = new Date('2026-12-06T12:00:00.000Z');
const INVOICE_KEY = `0x${'3'.repeat(64)}` as const;
const INVOICE_DOC = `0x${'4'.repeat(64)}` as const;
const CUSTOMER = `0x${'5'.repeat(40)}` as Address;

const environment = parseEnvironment({
  LIVE_TRANSFERS_ENABLED: 'true',
  CELO_VAULT_ENABLED: 'true',
  CELO_RPC_URL: 'http://127.0.0.1:8545',
  CELO_CHAIN_ID: String(CHAIN_ID),
  CELO_VAULT_FACTORY: `0x${'f'.repeat(40)}`,
  CELO_USDC_ADDRESS: TOKEN,
  ENCRYPTION_KEY_BASE64: Buffer.alloc(32, 3).toString('base64'),
  VAULT_AGENT_PRIVATE_KEY: LEGACY_KEY,
  GAS_FUNDER_PRIVATE_KEY: `0x${'4'.repeat(64)}`,
});

const assets = new AssetRegistry();
assets.registerCeloToken({
  chainId: CHAIN_ID,
  address: TOKEN,
  symbol: 'USDC',
  decimals: 6,
  mainnet: false,
});
const engine = new DeterministicPolicyEngine(assets);
const rules = engine.normalizeRules({
  assetLimits: {
    [ASSET]: {
      perTransactionCapAtomic: '1000000000',
      rollingWindowCapAtomic: '5000000000',
      approvalRequiredAboveAtomic: '1000000000',
    },
  },
  allowedChainIds: [`eip155:${CHAIN_ID}`],
  allowedRecipientCommitments: [
    commitment(
      'coffer:recipient:v1',
      `eip155:${CHAIN_ID}:${SUPPLIER}`,
    ).toString('hex'),
  ],
  rollingWindowSeconds: 86_400,
  approvalThreshold: 1,
  agentCapsAtomic: {},
  vendorCapsAtomic: {},
  expiresAt: '2099-01-01T00:00:00.000Z',
  frozen: false,
});
const policy: ActivePolicy = {
  id: 'p',
  organizationId: ORG,
  version: 1,
  digest: engine.policyDigest(rules),
  rules,
} as ActivePolicy;

function setup(
  options: {
    bill?: Partial<BillRecord>;
    payee?: Partial<PayeeRecord>;
    onChain?: Partial<OnChainBill>;
    receipt?: VaultReceipt | null;
    finalized?: bigint;
    vault?: Partial<VaultState>;
    payeeAllowed?: boolean;
    enabled?: boolean;
    gas?: 'READY' | 'WAIT' | 'CAPPED';
    lockLost?: boolean;
    usdcGas?: boolean;
    screening?: 'CLEAR' | 'STOP' | 'HOLD' | 'DOWN';
    cashSyncedBlock?: bigint | null;
    transfers?: TokenTransfer[];
    balance?: bigint;
    invoice?: Partial<VaultInvoiceRecord>;
    onChainInvoice?: Partial<OnChainInvoice>;
    invoicePayment?: InvoicePayment | null;
    toBook?: InvoiceToBook[];
    live?: VaultInvoiceRecord[];
  } = {},
) {
  const calls: string[] = [];
  const bill: BillRecord = {
    id: 'bill-1',
    organizationId: ORG,
    payeeId: 'payee-1',
    billKey: KEY,
    payeeAddress: SUPPLIER,
    assetId: ASSET,
    amountAtomic: '40000000',
    documentSha256: DOC,
    dueAt: null,
    status: 'QUEUED',
    routeReasons: [],
    pendingAction: null,
    pendingTxHash: null,
    pendingSentAt: null,
    paidTxHash: null,
    paidBy: null,
    journalId: null,
    createdAt: now,
    ...options.bill,
  };
  const binding: BindingRecord = {
    organizationId: ORG,
    chainId: CHAIN_ID,
    factoryAddress: `0x${'f'.repeat(40)}`,
    vaultAddress: VAULT,
    ownerAddress: `0x${'b'.repeat(40)}`,
    assetId: ASSET,
    organizationCommitment: '0x',
    fromBlock: 1n,
    cashSyncedBlock:
      options.cashSyncedBlock === undefined ? 1_000n : options.cashSyncedBlock,
    verifiedAt: now,
  };
  const payee: PayeeRecord = {
    id: 'payee-1',
    organizationId: ORG,
    vendorRef: 'acme',
    address: SUPPLIER,
    pendingAddress: null,
    status: 'PINNED',
    pinnedAt: now,
    ...options.payee,
  };
  const invoice: VaultInvoiceRecord = {
    id: 'vinv-1',
    organizationId: ORG,
    invoiceId: 'invoice-1',
    invoiceKey: INVOICE_KEY,
    docHash: INVOICE_DOC,
    vaultAddress: VAULT,
    amountAtomic: '75000000',
    status: 'BOOKING',
    pendingAction: null,
    pendingTxHash: null,
    pendingSentAt: null,
    paidTxHash: null,
    payerAddress: null,
    paidAt: null,
    journalId: null,
    createdAt: now,
    invoiceStatus: 'ISSUED',
    ...options.invoice,
  };
  const store = {
    vaultInvoice: vi.fn(async () => ({ ...invoice })),
    invoicesToBook: vi.fn(async () => options.toBook ?? []),
    createVaultInvoice: vi.fn(async () => {
      calls.push('createVaultInvoice');
    }),
    liveVaultInvoices: vi.fn(async () => options.live ?? []),
    requeueInvoice: vi.fn(async (_org: string, id: string) => {
      calls.push(`requeue:${id}`);
    }),
    recordInvoicePending: vi.fn(async (input: { action: string }) => {
      calls.push(`record:${input.action}`);
    }),
    settleInvoice: vi.fn(async (input: { status: string }) => {
      calls.push(`settle:${input.status}`);
    }),
    markInvoicePaid: vi.fn(async () => {
      calls.push('markInvoicePaid');
    }),
    markInvoiceUnknown: vi.fn(async () => {
      calls.push('unknown');
    }),
    bill: vi.fn(async () => ({ ...bill })),
    binding: vi.fn(async () => binding),
    payee: vi.fn(async () => payee),
    recordPending: vi.fn(async (input: { action: string }) => {
      calls.push(`record:${input.action}`);
    }),
    settle: vi.fn(async (input: { status: string }) => {
      calls.push(`settle:${input.status}`);
    }),
    markPaid: vi.fn(async () => {
      calls.push('markPaid');
    }),
    markUnknown: vi.fn(async () => {
      calls.push('unknown');
    }),
    autopayCommitted: vi.fn(async () => 0n),
    setCashSyncedBlock: vi.fn(async () => undefined),
  } as unknown as VaultStore;
  const chain = {
    pendingNonce: vi.fn(async () => 7),
    invoice: vi.fn(async () => ({
      amount: 75_000_000n,
      docHash: INVOICE_DOC,
      status: 'NONE',
      ...options.onChainInvoice,
    })),
    invoicePayment: vi.fn(async () =>
      options.invoicePayment === undefined
        ? {
            invoiceKey: INVOICE_KEY,
            payer: CUSTOMER,
            amount: 75_000_000n,
            txHash: TX,
            blockNumber: 60n,
          }
        : options.invoicePayment,
    ),
    bill: vi.fn(async () => ({
      payee: SUPPLIER,
      amount: 40_000_000n,
      docHash: `0x${DOC}`,
      status: 'NONE',
      ...options.onChain,
    })),
    vaultState: vi.fn(async () => ({
      owner: binding.ownerAddress,
      token: TOKEN,
      orgCommitment: '0x',
      agent: AGENT,
      perBillCap: 100_000_000n,
      weekCap: 250_000_000n,
      spent: 0n,
      weekStart: BigInt(Math.floor(now.getTime() / 1000)) - 60n,
      ...options.vault,
    })),
    payeeAllowed: vi.fn(async () => options.payeeAllowed ?? true),
    tokenTransfers: vi.fn(async () => options.transfers ?? []),
    tokenBalance: vi.fn(async () => options.balance ?? 0n),
    receipt: vi.fn(async () =>
      options.receipt === undefined ? null : options.receipt,
    ),
    finalizedBlock: vi.fn(async () => options.finalized ?? 100n),
    paymentEvent: vi.fn(async () => ({
      kind: 'APPROVED' as const,
      billKey: KEY,
      payee: SUPPLIER,
      amount: 40_000_000n,
      txHash: TX,
      blockNumber: 50n,
    })),
    sign: vi.fn(async (_vault: Address, call: { fn: string }) => {
      calls.push(`sign:${call.fn}`);
      return { hash: TX, raw: '0xraw' as const };
    }),
    broadcast: vi.fn(async () => {
      calls.push('broadcast');
    }),
  } as unknown as VaultChain;
  const ledger = {
    ensureAccount: vi.fn(async (input: { code: string }) => ({
      id: input.code,
    })),
    post: vi.fn(async () => {
      calls.push('ledger');
      return { journal: { id: 'journal-1' }, created: true };
    }),
  } as unknown as LedgerService;
  const policies = {
    activeOrNull: vi.fn(async () => policy),
  } as unknown as PolicyService;
  const vaults = {
    ensureAsset: vi.fn(async () => ({})),
  } as unknown as VaultService;
  const env =
    options.enabled === false
      ? { ...environment, CELO_VAULT_ENABLED: false }
      : options.usdcGas
        ? {
            ...environment,
            AGENT_FEE_CURRENCY: 'USDC' as const,
            CELO_USDC_FEE_ADAPTER: FEE_ADAPTER,
          }
        : environment;
  // The business's own agent; its key never leaves the signer.
  const signer = {
    accountFor: vi.fn(async () => ({ address: AGENT.toUpperCase() })),
  } as unknown as AgentSigner;
  const nonces = {
    withNonce: vi.fn(
      async (
        _chainId: number,
        _address: string,
        pending: () => Promise<number>,
        sign: (nonce: number, stillLocked: () => boolean) => Promise<unknown>,
      ) => sign(await pending(), () => !options.lockLost),
    ),
  } as unknown as AgentNonces;
  const gas = {
    ensure: vi.fn(async () => options.gas ?? 'READY'),
  } as unknown as GasTopUps;
  const screening = {
    check: vi.fn(async () => {
      if (options.screening === 'DOWN') throw new Error('oracle RPC down');
      return options.screening ?? 'CLEAR';
    }),
    sweep: vi.fn(async () => undefined),
  } as unknown as PayeeScreening;
  const processor = new VaultOutboxProcessor(
    env,
    store,
    chain,
    ledger,
    policies,
    engine,
    vaults,
    signer,
    nonces,
    gas,
    screening,
  );
  return { processor, store, chain, ledger, calls, nonces, gas };
}

describe('VaultOutboxProcessor.advance', () => {
  it('does nothing at all while the Celo vault is disabled', async () => {
    const { processor, calls } = setup({ enabled: false });
    expect(await processor.advance(ORG, 'bill-1', now)).toEqual({
      done: false,
      afterMs: 300_000,
    });
    expect(calls).toEqual([]);
  });

  it('books a new bill, storing the signed hash before broadcasting it', async () => {
    const { processor, calls } = setup();
    await processor.advance(ORG, 'bill-1', now);
    expect(calls).toEqual(['sign:book', 'record:BOOK', 'broadcast']);
  });

  it('keeps the hash when broadcast fails, so the receipt lookup decides instead of a blind resend', async () => {
    const { processor, chain, store } = setup();
    vi.mocked(chain.broadcast).mockRejectedValueOnce(new Error('network'));
    expect(await processor.advance(ORG, 'bill-1', now)).toEqual({
      done: false,
      afterMs: 5_000,
    });
    expect(store.recordPending).toHaveBeenCalledOnce();
  });

  it('autopays a booked bill to a pinned, allowed supplier inside policy and caps', async () => {
    const { processor, calls } = setup({
      bill: { status: 'BOOKED' },
      onChain: { status: 'BOOKED' },
    });
    await processor.advance(ORG, 'bill-1', now);
    expect(calls).toEqual(['sign:autopay', 'record:AUTOPAY', 'broadcast']);
  });

  // ADR-0026: the agent must never send Coffer's money to a sanctioned address.
  it('holds, signing nothing, a bill whose payee is sanctioned', async () => {
    const { processor, store, calls } = setup({
      bill: { status: 'BOOKED' },
      onChain: { status: 'BOOKED' },
      screening: 'STOP',
    });
    await processor.advance(ORG, 'bill-1', now);
    expect(calls.filter((c) => c.startsWith('sign'))).toEqual([]);
    expect(store.settle).toHaveBeenCalledWith(
      expect.objectContaining({
        status: 'HELD',
        routeReasons: ['SCREENING_SANCTIONED'],
      }),
    );
  });

  // A sanctions source that cannot answer is not a "no": fail closed and retry.
  it('signs nothing while a sanctions lookup fails, and retries later', async () => {
    const { processor, store, calls } = setup({
      bill: { status: 'BOOKED' },
      onChain: { status: 'BOOKED' },
      screening: 'DOWN',
    });
    expect(await processor.advance(ORG, 'bill-1', now)).toEqual({
      done: false,
      afterMs: 300_000,
    });
    expect(calls.filter((c) => c.startsWith('sign'))).toEqual([]);
    expect(store.settle).toHaveBeenCalledWith(
      expect.objectContaining({ routeReasons: ['SCREENING_UNAVAILABLE'] }),
    );
  });

  it('asks the owner instead of autopaying a payee that dealt with a sanctioned address', async () => {
    const { processor, calls } = setup({
      bill: { status: 'BOOKED' },
      onChain: { status: 'BOOKED' },
      screening: 'HOLD',
    });
    await processor.advance(ORG, 'bill-1', now);
    expect(calls).toContain('sign:propose');
    expect(calls).not.toContain('sign:autopay');
  });

  it('proposes, never autopays, the first payment to a new supplier', async () => {
    const { processor, store, calls } = setup({
      bill: { status: 'BOOKED' },
      onChain: { status: 'BOOKED' },
      payee: { status: 'PENDING_FIRST_APPROVAL', pinnedAt: null },
    });
    await processor.advance(ORG, 'bill-1', now);
    expect(calls).toContain('sign:propose');
    expect(calls).not.toContain('sign:autopay');
    expect(store.settle).toHaveBeenCalledWith(
      expect.objectContaining({ routeReasons: ['FIRST_PAYMENT_NEEDS_OWNER'] }),
    );
  });

  it('proposes when the policy does not list the recipient', async () => {
    const { processor, calls } = setup({
      bill: { status: 'BOOKED', payeeAddress: `0x${'7'.repeat(40)}` },
      payee: { address: `0x${'7'.repeat(40)}` },
      onChain: { status: 'BOOKED', payee: `0x${'7'.repeat(40)}` },
    });
    await processor.advance(ORG, 'bill-1', now);
    expect(calls).toContain('sign:propose');
  });

  it('never proposes twice: a proposed bill just waits for the owner', async () => {
    const { processor, chain, store } = setup({
      bill: { status: 'PROPOSED' },
      onChain: { status: 'BOOKED' },
    });
    expect(await processor.advance(ORG, 'bill-1', now)).toEqual({
      done: false,
      afterMs: 60_000,
    });
    expect(chain.sign).not.toHaveBeenCalled();
    expect(store.settle).not.toHaveBeenCalled();
  });

  it('sends nothing when the owner has paused the agent', async () => {
    const { processor, chain } = setup({
      bill: { status: 'BOOKED' },
      onChain: { status: 'BOOKED' },
      vault: { agent: `0x${'0'.repeat(40)}` },
    });
    await processor.advance(ORG, 'bill-1', now);
    expect(chain.sign).not.toHaveBeenCalled();
  });

  it("signs with the business's own agent and the allocated nonce when the vault names it", async () => {
    const { processor, chain, nonces } = setup({});
    await processor.advance(ORG, 'bill-1', now);
    expect(nonces.withNonce).toHaveBeenCalledWith(
      CHAIN_ID,
      AGENT,
      expect.any(Function),
      expect.any(Function),
    );
    expect(chain.sign).toHaveBeenCalledWith(
      VAULT,
      expect.objectContaining({ fn: 'book' }),
      expect.objectContaining({ address: AGENT.toUpperCase() }),
      7,
      undefined, // CELO mode: no fee currency
    );
  });

  // ADR-0025: business agents pay gas in USDC through the adapter; the legacy key holds only CELO.
  it('pays gas through the USDC adapter for the business agent only', async () => {
    const own = setup({ usdcGas: true });
    await own.processor.advance(ORG, 'bill-1', now);
    expect(own.chain.sign).toHaveBeenCalledWith(
      VAULT,
      expect.objectContaining({ fn: 'book' }),
      expect.anything(),
      7,
      FEE_ADAPTER,
    );
    const legacy = setup({ usdcGas: true, vault: { agent: LEGACY } });
    await legacy.processor.advance(ORG, 'bill-1', now);
    expect(legacy.chain.sign).toHaveBeenCalledWith(
      VAULT,
      expect.objectContaining({ fn: 'book' }),
      expect.anything(),
      7,
      undefined,
    );
  });

  // Unrotated vaults keep working until the owner switches them (ADR-0024).
  it('signs with the shared key for a vault that still names it', async () => {
    const { processor, chain } = setup({ vault: { agent: LEGACY } });
    await processor.advance(ORG, 'bill-1', now);
    expect(chain.sign).toHaveBeenCalledWith(
      VAULT,
      expect.objectContaining({ fn: 'book' }),
      expect.objectContaining({
        address: privateKeyToAccount(LEGACY_KEY).address,
      }),
      7,
      undefined, // CELO mode: no fee currency
    );
  });

  // ADR-0024: an agent without gas would fail on chain; wait for the top-up instead of sending.
  it("waits for gas before the business's agent sends, and sends nothing meanwhile", async () => {
    for (const [state, afterMs] of [
      ['WAIT', 15_000],
      ['CAPPED', 300_000],
    ] as const) {
      const { processor, chain, gas } = setup({ gas: state });
      expect(await processor.advance(ORG, 'bill-1', now)).toEqual({
        done: false,
        afterMs,
      });
      expect(gas.ensure).toHaveBeenCalledWith(ORG, AGENT, now);
      expect(chain.sign).not.toHaveBeenCalled();
    }
  });

  // The shared key is funded by hand; the funder pays only for business agents.
  it('never tops up the legacy shared agent', async () => {
    const { processor, chain, gas } = setup({
      vault: { agent: LEGACY },
      gas: 'CAPPED',
    });
    await processor.advance(ORG, 'bill-1', now);
    expect(gas.ensure).not.toHaveBeenCalled();
    expect(chain.sign).toHaveBeenCalled();
  });

  // Past the lock deadline another signer may hold this nonce; the recorded hash decides later.
  it('records but does not broadcast once the signing lock may be lost', async () => {
    const { processor, calls } = setup({ lockLost: true });
    await processor.advance(ORG, 'bill-1', now);
    expect(calls).toContain('record:BOOK');
    expect(calls).not.toContain('broadcast');
  });

  // Another business's agent, or any key we don't hold, is as good as paused.
  it('sends nothing when the vault names an agent we do not hold', async () => {
    const { processor, chain } = setup({
      bill: { status: 'BOOKED' },
      onChain: { status: 'BOOKED' },
      vault: { agent: `0x${'b'.repeat(40)}` },
    });
    await processor.advance(ORG, 'bill-1', now);
    expect(chain.sign).not.toHaveBeenCalled();
  });

  it('marks UNKNOWN and does not resend when a sent transaction has no receipt after 10 minutes', async () => {
    const { processor, chain, calls } = setup({
      bill: {
        status: 'BOOKED',
        pendingAction: 'AUTOPAY',
        pendingTxHash: TX,
        pendingSentAt: new Date(now.getTime() - 11 * 60_000),
      },
      receipt: null,
    });
    expect(await processor.advance(ORG, 'bill-1', now)).toEqual({ done: true });
    expect(calls).toEqual(['unknown']);
    expect(chain.sign).not.toHaveBeenCalled();
  });

  it('waits, without resending, while a recent transaction has no receipt', async () => {
    const { processor, chain } = setup({
      bill: {
        status: 'BOOKED',
        pendingAction: 'AUTOPAY',
        pendingTxHash: TX,
        pendingSentAt: new Date(now.getTime() - 60_000),
      },
      receipt: null,
    });
    expect(await processor.advance(ORG, 'bill-1', now)).toEqual({
      done: false,
      afterMs: 15_000,
    });
    expect(chain.sign).not.toHaveBeenCalled();
  });

  it('does not post to the ledger until the payment block is finalized', async () => {
    const { processor, ledger } = setup({
      bill: {
        status: 'BOOKED',
        pendingAction: 'AUTOPAY',
        pendingTxHash: TX,
        pendingSentAt: now,
      },
      receipt: {
        status: 'success',
        blockNumber: 101n,
        payments: [],
        invoicePayments: [],
      },
      finalized: 100n,
      onChain: { status: 'PAID' },
    });
    expect(await processor.advance(ORG, 'bill-1', now)).toEqual({
      done: false,
      afterMs: 15_000,
    });
    expect(ledger.post).not.toHaveBeenCalled();
  });

  it('posts a finalized, matching payment to the ledger once, then marks the bill paid', async () => {
    const { processor, calls, ledger } = setup({
      bill: { status: 'PROPOSED' },
      onChain: { status: 'PAID' },
    });
    expect(await processor.advance(ORG, 'bill-1', now)).toEqual({ done: true });
    expect(calls).toEqual(['ledger', 'markPaid']);
    expect(ledger.post).toHaveBeenCalledWith(
      expect.objectContaining({
        reference: 'vault-bill:bill-1',
        assetId: ASSET,
      }),
    );
  });

  it('refuses to post a payment event whose amount differs from the bill', async () => {
    const { processor, chain, ledger, calls } = setup({
      bill: { status: 'PROPOSED' },
      onChain: { status: 'PAID' },
    });
    vi.mocked(chain.paymentEvent).mockResolvedValueOnce({
      kind: 'APPROVED',
      billKey: KEY,
      payee: SUPPLIER,
      amount: 1n,
      txHash: TX,
      blockNumber: 50n,
    });
    await processor.advance(ORG, 'bill-1', now);
    expect(ledger.post).not.toHaveBeenCalled();
    expect(calls).toEqual(['unknown']);
  });

  it('stops for a human when the chain holds different terms under our bill id', async () => {
    const { processor, chain, calls } = setup({
      bill: { status: 'BOOKED' },
      onChain: { status: 'BOOKED', payee: `0x${'6'.repeat(40)}` },
    });
    await processor.advance(ORG, 'bill-1', now);
    expect(calls).toEqual(['unknown']);
    expect(chain.sign).not.toHaveBeenCalled();
  });
});

describe('VaultOutboxProcessor cash sync: the ledger sees vault money arrive before it sees it leave', () => {
  const OWNER = `0x${'b'.repeat(40)}` as Address;
  const transfer = (
    n: number,
    from: Address,
    to: Address,
    value: bigint,
  ): TokenTransfer => ({
    txHash: `0x${String(n).repeat(64)}` as `0x${string}`,
    blockNumber: 10n + BigInt(n),
    logIndex: 0,
    from,
    to,
    value,
  });
  const references = (post: ReturnType<typeof vi.fn>) =>
    post.mock.calls.map(([input]) => {
      const { reference, lines } = input as {
        reference: string;
        lines: { accountId: string; side: string; amountAtomic: string }[];
      };
      return `${reference.split(':')[0]} ${lines[0]?.accountId}->${lines[1]?.accountId} ${lines[0]?.amountAtomic}`;
    });

  it("posts the balance held at binding as opening funding, derived from today's balance and later transfers", async () => {
    // Today 900; since binding the owner deposited 500 and withdrew 100, so 500 was there at binding.
    const { processor, ledger, chain } = setup({
      bill: { status: 'PROPOSED' },
      onChain: { status: 'PAID' },
      cashSyncedBlock: null,
      balance: 900n,
      transfers: [
        transfer(1, OWNER, VAULT, 500n),
        transfer(2, VAULT, OWNER, 100n),
      ],
    });
    vi.mocked(chain.receipt).mockResolvedValue({
      status: 'success',
      blockNumber: 12n,
      payments: [],
      invoicePayments: [],
    });
    await processor.advance(ORG, 'bill-1', now);
    expect(references(vi.mocked(ledger.post))).toEqual([
      'vault-opening VAULT_CASH->VAULT_FUNDING 500',
      'vault-transfer VAULT_CASH->VAULT_FUNDING 500',
      'vault-transfer VAULT_FUNDING->VAULT_CASH 100',
      'vault-bill VENDOR_BILLS->VAULT_CASH 40000000',
    ]);
  });

  it('does not count a bill payment twice: its transfer out is skipped by the sync', async () => {
    const { processor, ledger, chain } = setup({
      bill: { status: 'PROPOSED' },
      onChain: { status: 'PAID' },
      cashSyncedBlock: 10n,
      transfers: [transfer(3, VAULT, SUPPLIER, 40_000_000n)],
    });
    vi.mocked(chain.receipt).mockResolvedValue({
      status: 'success',
      blockNumber: 13n,
      invoicePayments: [],
      payments: [
        {
          kind: 'AUTOPAID',
          billKey: KEY,
          payee: SUPPLIER,
          amount: 40_000_000n,
          txHash: TX,
          blockNumber: 13n,
        },
      ],
    });
    await processor.advance(ORG, 'bill-1', now);
    expect(references(vi.mocked(ledger.post))).toEqual([
      'vault-bill VENDOR_BILLS->VAULT_CASH 40000000',
    ]);
  });

  it('refuses to invent money when the history does not add up', async () => {
    const { processor, ledger, store } = setup({
      bill: { status: 'PROPOSED' },
      onChain: { status: 'PAID' },
      cashSyncedBlock: null,
      balance: 0n,
      transfers: [transfer(1, OWNER, VAULT, 500n)],
    });
    await expect(processor.advance(ORG, 'bill-1', now)).rejects.toThrow(
      'inconsistent',
    );
    expect(ledger.post).not.toHaveBeenCalled();
    expect(store.markPaid).not.toHaveBeenCalled();
  });
});

describe('VaultOutboxProcessor invoices: paid once, only into the vault, posted only from the chain', () => {
  const liveRow = (
    overrides: Partial<VaultInvoiceRecord>,
  ): VaultInvoiceRecord =>
    ({
      id: 'vinv-1',
      organizationId: ORG,
      invoiceKey: INVOICE_KEY,
      vaultAddress: VAULT,
      status: 'OPEN',
      pendingTxHash: null,
      invoiceStatus: 'ISSUED',
      ...overrides,
    }) as VaultInvoiceRecord;

  it('the sweep books issued invoices under a key that reveals neither the organization nor the invoice id', async () => {
    const { processor, store } = setup({
      toBook: [
        {
          organizationId: ORG,
          invoiceId: '22222222-2222-4222-8222-222222222222',
          invoiceNumber: 'INV-1',
          currency: ASSET,
          totalAmountAtomic: '75000000',
          customer: { displayName: 'Ada' },
          lineItems: [{ description: 'Work', amountAtomic: '75000000' }],
          dueDate: now,
          vaultAddress: VAULT,
        },
      ],
    });
    await processor.sweepInvoices();
    const created = vi.mocked(store.createVaultInvoice).mock.calls[0]?.[0];
    expect(created?.invoiceKey).toBe(
      invoiceKeyFor(ORG, '22222222-2222-4222-8222-222222222222'),
    );
    expect(created?.invoiceKey).not.toContain('2222');
    expect(created?.docHash).toMatch(/^0x[0-9a-f]{64}$/);
    expect(created?.amountAtomic).toBe('75000000');
  });

  it('the sweep wakes an open invoice once the customer paid on chain, and leaves unpaid ones alone', async () => {
    const { processor, calls, chain } = setup({
      live: [liveRow({ id: 'paid' }), liveRow({ id: 'unpaid' })],
    });
    vi.mocked(chain.invoice)
      .mockResolvedValueOnce({
        amount: 75_000_000n,
        docHash: INVOICE_DOC,
        status: 'PAID',
      })
      .mockResolvedValueOnce({
        amount: 75_000_000n,
        docHash: INVOICE_DOC,
        status: 'OPEN',
      });
    await processor.sweepInvoices();
    expect(calls).toEqual(['requeue:paid']);
  });

  it('the sweep wakes an open invoice voided in Coffer, so it stops being payable', async () => {
    const { processor, calls } = setup({
      live: [liveRow({ id: 'void', invoiceStatus: 'VOID' })],
    });
    await processor.sweepInvoices();
    expect(calls).toEqual(['requeue:void']);
  });

  it('books a new invoice, storing the signed hash before broadcasting it', async () => {
    const { processor, calls } = setup();
    await processor.advanceInvoice(ORG, 'vinv-1', now);
    expect(calls).toEqual([
      'sign:bookInvoice',
      'record:BOOK_INVOICE',
      'broadcast',
    ]);
  });

  it('a voided invoice that never reached the chain is closed without a transaction', async () => {
    const { processor, calls, chain } = setup({
      invoice: { invoiceStatus: 'VOID' },
    });
    expect(await processor.advanceInvoice(ORG, 'vinv-1', now)).toEqual({
      done: true,
    });
    expect(calls).toEqual(['settle:CANCELLED']);
    expect(chain.sign).not.toHaveBeenCalled();
  });

  it('cancels an open invoice on chain once Coffer voided or expired it', async () => {
    const { processor, calls } = setup({
      invoice: { status: 'OPEN', invoiceStatus: 'EXPIRED' },
      onChainInvoice: { status: 'OPEN' },
    });
    await processor.advanceInvoice(ORG, 'vinv-1', now);
    expect(calls).toEqual([
      'sign:cancelInvoice',
      'record:CANCEL_INVOICE',
      'broadcast',
    ]);
  });

  it('sends nothing when the owner has paused the agent', async () => {
    const { processor, chain } = setup({
      vault: { agent: `0x${'0'.repeat(40)}` },
    });
    expect(await processor.advanceInvoice(ORG, 'vinv-1', now)).toEqual({
      done: false,
      afterMs: 300_000,
    });
    expect(chain.sign).not.toHaveBeenCalled();
  });

  it('marks UNKNOWN and does not resend when a booking has no receipt after 10 minutes', async () => {
    const { processor, calls, chain } = setup({
      invoice: {
        pendingAction: 'BOOK_INVOICE',
        pendingTxHash: TX,
        pendingSentAt: new Date(now.getTime() - 11 * 60_000),
      },
      receipt: null,
    });
    await processor.advanceInvoice(ORG, 'vinv-1', now);
    expect(calls).toEqual(['unknown']);
    expect(chain.sign).not.toHaveBeenCalled();
  });

  it('stops for a human when the chain holds a different amount or document under our invoice key', async () => {
    const { processor, calls, chain } = setup({
      onChainInvoice: { status: 'OPEN', amount: 1n },
    });
    await processor.advanceInvoice(ORG, 'vinv-1', now);
    expect(calls).toEqual(['unknown']);
    expect(chain.sign).not.toHaveBeenCalled();
  });

  it('does not post until the payment is finalized', async () => {
    const { processor, ledger } = setup({
      invoice: { status: 'OPEN' },
      onChainInvoice: { status: 'PAID' },
      invoicePayment: null,
    });
    expect(await processor.advanceInvoice(ORG, 'vinv-1', now)).toEqual({
      done: false,
      afterMs: 15_000,
    });
    expect(ledger.post).not.toHaveBeenCalled();
  });

  it('posts a finalized payment as vault cash and invoice revenue, then marks the invoice paid', async () => {
    const { processor, calls, ledger, store } = setup({
      invoice: { status: 'OPEN' },
      onChainInvoice: { status: 'PAID' },
    });
    expect(await processor.advanceInvoice(ORG, 'vinv-1', now)).toEqual({
      done: true,
    });
    expect(calls).toEqual(['ledger', 'markInvoicePaid']);
    expect(ledger.post).toHaveBeenCalledWith(
      expect.objectContaining({
        reference: 'vault-invoice:vinv-1',
        assetId: ASSET,
        lines: [
          expect.objectContaining({
            accountId: 'VAULT_CASH',
            side: 'DEBIT',
            amountAtomic: '75000000',
          }),
          expect.objectContaining({
            accountId: 'INVOICE_RECEIPTS',
            side: 'CREDIT',
            amountAtomic: '75000000',
          }),
        ],
      }),
    );
    expect(store.markInvoicePaid).toHaveBeenCalledWith(
      expect.objectContaining({ payer: CUSTOMER, txHash: TX }),
    );
  });

  it('refuses to post a payment whose amount differs from the invoice', async () => {
    const { processor, ledger, calls } = setup({
      invoice: { status: 'OPEN' },
      onChainInvoice: { status: 'PAID' },
      invoicePayment: {
        invoiceKey: INVOICE_KEY,
        payer: CUSTOMER,
        amount: 1n,
        txHash: TX,
        blockNumber: 60n,
      },
    });
    await processor.advanceInvoice(ORG, 'vinv-1', now);
    expect(ledger.post).not.toHaveBeenCalled();
    expect(calls).toEqual(['unknown']);
  });

  it("the cash sync does not book a customer's invoice payment as owner funding, but still books real deposits", async () => {
    const OWNER = `0x${'b'.repeat(40)}` as Address;
    const { processor, ledger, chain } = setup({
      invoice: { status: 'OPEN' },
      onChainInvoice: { status: 'PAID' },
      cashSyncedBlock: 10n,
      transfers: [
        {
          txHash: `0x${'7'.repeat(64)}`,
          blockNumber: 55n,
          logIndex: 0,
          from: OWNER,
          to: VAULT,
          value: 500n,
        },
        {
          txHash: TX,
          blockNumber: 60n,
          logIndex: 0,
          from: CUSTOMER,
          to: VAULT,
          value: 75_000_000n,
        },
      ],
    });
    vi.mocked(chain.receipt).mockImplementation(async (_vault, hash) => ({
      status: 'success',
      blockNumber: 60n,
      payments: [],
      invoicePayments:
        hash === TX
          ? [
              {
                invoiceKey: INVOICE_KEY,
                payer: CUSTOMER,
                amount: 75_000_000n,
                txHash: TX,
                blockNumber: 60n,
              },
            ]
          : [],
    }));
    await processor.advanceInvoice(ORG, 'vinv-1', now);
    expect(
      vi
        .mocked(ledger.post)
        .mock.calls.map(
          ([input]) =>
            `${input.reference.split(':')[0]} ${input.lines[0]?.accountId}->${input.lines[1]?.accountId}`,
        ),
    ).toEqual([
      'vault-transfer VAULT_CASH->VAULT_FUNDING',
      'vault-invoice VAULT_CASH->INVOICE_RECEIPTS',
    ]);
  });
});
