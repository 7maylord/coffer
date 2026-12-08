import {
  createPublicClient,
  createWalletClient,
  decodeEventLog,
  defineChain,
  encodeFunctionData,
  http,
  keccak256,
  parseAbi,
  type Hex,
  type PublicClient,
  type SerializeTransactionFn,
  type Transport,
  type TransactionSerializable,
  type WalletClient,
} from 'viem';
import type { LocalAccount } from 'viem/accounts';
import { chainConfig as celoChainConfig } from 'viem/celo';

export type Address = `0x${string}`;

export const vaultAbi = parseAbi([
  'function owner() view returns (address)',
  'function token() view returns (address)',
  'function orgCommitment() view returns (bytes32)',
  'function agent() view returns (address)',
  'function perBillCap() view returns (uint96)',
  'function weekCap() view returns (uint96)',
  'function spent() view returns (uint96)',
  'function weekStart() view returns (uint64)',
  'function allowed(address) view returns (bool)',
  'function bills(bytes32) view returns (address payee, uint96 amount, bytes32 docHash, uint8 status)',
  'function book(bytes32 id, address payee, uint96 amount, bytes32 docHash)',
  'function autopay(bytes32 id)',
  'function propose(bytes32 id, string reason)',
  'event Autopaid(bytes32 indexed id, address indexed payee, uint96 amount, uint96 spentThisWeek)',
  'event Approved(bytes32 indexed id, address indexed payee, uint96 amount)',
  'function invoices(bytes32) view returns (uint96 amount, bytes32 docHash, uint8 status)',
  'function bookInvoice(bytes32 id, uint96 amount, bytes32 docHash)',
  'function cancelInvoice(bytes32 id)',
  'event InvoicePaid(bytes32 indexed id, address indexed payer, uint96 amount)',
]);
const factoryAbi = parseAbi(['function isVault(address) view returns (bool)']);
const erc20Abi = parseAbi([
  'function transfer(address to, uint256 value) returns (bool)',
  'function decimals() view returns (uint8)',
  'function symbol() view returns (string)',
  'function balanceOf(address) view returns (uint256)',
  'event Transfer(address indexed from, address indexed to, uint256 value)',
]);

/** Matches CofferPayVault.Status. */
export const onChainBillStatus = [
  'NONE',
  'BOOKED',
  'PAID',
  'CANCELLED',
] as const;
export type OnChainBillStatus = (typeof onChainBillStatus)[number];

/** Matches CofferPayVault.InvoiceStatus. */
export const onChainInvoiceStatus = [
  'NONE',
  'OPEN',
  'PAID',
  'CANCELLED',
] as const;
export type OnChainInvoiceStatus = (typeof onChainInvoiceStatus)[number];

export interface OnChainInvoice {
  amount: bigint;
  docHash: Hex;
  status: OnChainInvoiceStatus;
}

export interface InvoicePayment {
  invoiceKey: Hex;
  payer: Address;
  amount: bigint;
  txHash: Hex;
  blockNumber: bigint;
}

export interface VaultState {
  owner: Address;
  token: Address;
  orgCommitment: Hex;
  agent: Address;
  perBillCap: bigint;
  weekCap: bigint;
  spent: bigint;
  weekStart: bigint;
}

export interface OnChainBill {
  payee: Address;
  amount: bigint;
  docHash: Hex;
  status: OnChainBillStatus;
}

export interface PaymentEvent {
  kind: 'AUTOPAID' | 'APPROVED';
  billKey: Hex;
  payee: Address;
  amount: bigint;
  txHash: Hex;
  blockNumber: bigint;
}

export type VaultCall =
  | {
      fn: 'book';
      billKey: Hex;
      payee: Address;
      amount: bigint;
      docHash: Hex;
    }
  | { fn: 'autopay'; billKey: Hex }
  | { fn: 'propose'; billKey: Hex; reason: string }
  | { fn: 'bookInvoice'; invoiceKey: Hex; amount: bigint; docHash: Hex }
  | { fn: 'cancelInvoice'; invoiceKey: Hex };

export interface VaultReceipt {
  status: 'success' | 'reverted';
  blockNumber: bigint;
  payments: PaymentEvent[];
  invoicePayments: InvoicePayment[];
}

export interface VaultChain {
  chainId(): Promise<number>;
  /** The address's next nonce including pooled transactions. */
  pendingNonce(address: Address): Promise<number>;
  /** Native CELO balance, which pays gas. */
  nativeBalance(address: Address): Promise<bigint>;
  /** Sign without sending: CELO to `to`, or `token`'s transfer(to, amount); gas in `feeCurrency` if given. */
  signTransfer(
    account: LocalAccount,
    to: Address,
    amount: bigint,
    nonce: number,
    options: { token?: Address; feeCurrency?: Address },
  ): Promise<{ hash: Hex; raw: Hex }>;
  isVault(factory: Address, vault: Address): Promise<boolean>;
  vaultState(vault: Address): Promise<VaultState>;
  payeeAllowed(vault: Address, payee: Address): Promise<boolean>;
  bill(vault: Address, billKey: Hex): Promise<OnChainBill>;
  invoice(vault: Address, invoiceKey: Hex): Promise<OnChainInvoice>;
  /** The finalized InvoicePaid event for this invoice, if any. */
  invoicePayment(
    vault: Address,
    invoiceKey: Hex,
    fromBlock: bigint,
  ): Promise<InvoicePayment | null>;
  token(address: Address): Promise<{ symbol: string; decimals: number }>;
  verifySignature(
    address: Address,
    message: string,
    signature: Hex,
  ): Promise<boolean>;
  latestBlock(): Promise<bigint>;
  finalizedBlock(): Promise<bigint>;
  /** Sign without sending, so the hash is stored before anything reaches the network. */
  /** `feeCurrency` is a fee adapter (ADR-0025); without it gas is paid in CELO. */
  sign(
    vault: Address,
    call: VaultCall,
    account: LocalAccount,
    nonce: number,
    feeCurrency?: Address,
  ): Promise<{ hash: Hex; raw: Hex }>;
  broadcast(raw: Hex): Promise<void>;
  receipt(vault: Address, hash: Hex): Promise<VaultReceipt | null>;
  paymentEvent(
    vault: Address,
    billKey: Hex,
    fromBlock: bigint,
  ): Promise<PaymentEvent | null>;
  tokenBalance(
    token: Address,
    holder: Address,
    blockNumber: bigint,
  ): Promise<bigint>;
  /** Any tx's receipt with every ERC-20 Transfer log in it; null if not mined. */
  transferReceipt(hash: Hex): Promise<TransferReceipt | null>;
  /** Token transfers into or out of `holder` in [fromBlock, toBlock], in chain order. */
  tokenTransfers(
    token: Address,
    holder: Address,
    fromBlock: bigint,
    toBlock: bigint,
  ): Promise<TokenTransfer[]>;
}

export interface TokenTransfer {
  txHash: Hex;
  blockNumber: bigint;
  logIndex: number;
  from: Address;
  to: Address;
  value: bigint;
}

export interface TransferReceipt {
  status: 'success' | 'reverted';
  blockNumber: bigint;
  from: Address;
  to: Address | null;
  logs: Array<{ address: Address; from: Address; to: Address; value: bigint }>;
}

export const VAULT_CHAIN = Symbol('VAULT_CHAIN');

export class ViemVaultChain implements VaultChain {
  private readonly client: PublicClient;
  private readonly wallet: WalletClient;
  private readonly serializer: SerializeTransactionFn;

  constructor(config: {
    rpcUrl: string;
    chainId: number;
    transport?: Transport;
  }) {
    // Celo's formatters, fee estimation and CIP-64 serializer, so a feeCurrency is honoured (ADR-0025).
    const chain = defineChain({
      ...celoChainConfig,
      id: config.chainId,
      name: `eip155:${config.chainId}`,
      nativeCurrency: { name: 'CELO', symbol: 'CELO', decimals: 18 },
      rpcUrls: { default: { http: [config.rpcUrl] } },
    });
    this.serializer = chain.serializers.transaction as SerializeTransactionFn;
    const transport =
      config.transport ?? http(config.rpcUrl, { timeout: 15_000 });
    // Typed as the generic clients; the Celo chain config still drives formatting and fees.
    this.client = createPublicClient({
      chain,
      transport,
    }) as unknown as PublicClient;
    this.wallet = createWalletClient({
      chain,
      transport,
    }) as unknown as WalletClient;
  }

  chainId() {
    return this.client.getChainId();
  }

  pendingNonce(address: Address) {
    return this.client.getTransactionCount({ address, blockTag: 'pending' });
  }

  nativeBalance(address: Address) {
    return this.client.getBalance({ address });
  }

  signTransfer(
    account: LocalAccount,
    to: Address,
    amount: bigint,
    nonce: number,
    options: { token?: Address; feeCurrency?: Address },
  ) {
    return options.token
      ? this.signRequest(account, nonce, options.feeCurrency, {
          to: options.token,
          data: encodeFunctionData({
            abi: erc20Abi,
            functionName: 'transfer',
            args: [to, amount],
          }),
        })
      : this.signRequest(account, nonce, options.feeCurrency, {
          to,
          value: amount,
        });
  }

  /** Prepare (fees in `feeCurrency` when given) and sign with Celo's serializer, without sending. */
  private async signRequest(
    account: LocalAccount,
    nonce: number,
    feeCurrency: Address | undefined,
    tx: { to: Address; data?: Hex; value?: bigint },
  ) {
    const request = await this.wallet.prepareTransactionRequest({
      account,
      chain: this.wallet.chain,
      nonce,
      ...tx,
      ...(feeCurrency ? { feeCurrency } : {}),
    } as Parameters<WalletClient['prepareTransactionRequest']>[0]);
    const raw = await account.signTransaction(
      request as TransactionSerializable,
      { serializer: this.serializer },
    );
    return { hash: keccak256(raw), raw };
  }

  isVault(factory: Address, vault: Address) {
    return this.client.readContract({
      address: factory,
      abi: factoryAbi,
      functionName: 'isVault',
      args: [vault],
    });
  }

  async vaultState(vault: Address): Promise<VaultState> {
    const read = <
      F extends
        | 'owner'
        | 'token'
        | 'orgCommitment'
        | 'agent'
        | 'perBillCap'
        | 'weekCap'
        | 'spent'
        | 'weekStart',
    >(
      functionName: F,
    ) =>
      this.client.readContract({ address: vault, abi: vaultAbi, functionName });
    const [
      owner,
      token,
      orgCommitment,
      agent,
      perBillCap,
      weekCap,
      spent,
      weekStart,
    ] = await Promise.all([
      read('owner'),
      read('token'),
      read('orgCommitment'),
      read('agent'),
      read('perBillCap'),
      read('weekCap'),
      read('spent'),
      read('weekStart'),
    ]);
    return {
      owner: lower(owner as Address),
      token: lower(token as Address),
      orgCommitment: orgCommitment as Hex,
      agent: lower(agent as Address),
      perBillCap: perBillCap as bigint,
      weekCap: weekCap as bigint,
      spent: spent as bigint,
      weekStart: weekStart as bigint,
    };
  }

  payeeAllowed(vault: Address, payee: Address) {
    return this.client.readContract({
      address: vault,
      abi: vaultAbi,
      functionName: 'allowed',
      args: [payee],
    });
  }

  async bill(vault: Address, billKey: Hex): Promise<OnChainBill> {
    const [payee, amount, docHash, status] = await this.client.readContract({
      address: vault,
      abi: vaultAbi,
      functionName: 'bills',
      args: [billKey],
    });
    const named = onChainBillStatus[status];
    if (!named) throw new Error('Unknown on-chain bill status');
    return { payee: lower(payee), amount, docHash, status: named };
  }

  async invoice(vault: Address, invoiceKey: Hex): Promise<OnChainInvoice> {
    const [amount, docHash, status] = await this.client.readContract({
      address: vault,
      abi: vaultAbi,
      functionName: 'invoices',
      args: [invoiceKey],
    });
    const named = onChainInvoiceStatus[status];
    if (!named) throw new Error('Unknown on-chain invoice status');
    return { amount, docHash, status: named };
  }

  async invoicePayment(vault: Address, invoiceKey: Hex, fromBlock: bigint) {
    const logs = await this.client.getContractEvents({
      address: vault,
      abi: vaultAbi,
      eventName: 'InvoicePaid',
      args: { id: invoiceKey },
      fromBlock,
      toBlock: 'finalized',
    });
    const found = logs.flatMap((log) =>
      invoicePaymentFromLog(log, log.transactionHash, log.blockNumber),
    );
    if (found.length > 1)
      throw new Error('More than one payment event for an invoice');
    return found[0] ?? null;
  }

  async token(address: Address) {
    const [symbol, decimals] = await Promise.all([
      this.client.readContract({
        address,
        abi: erc20Abi,
        functionName: 'symbol',
      }),
      this.client.readContract({
        address,
        abi: erc20Abi,
        functionName: 'decimals',
      }),
    ]);
    return { symbol, decimals };
  }

  /** EOA, ERC-1271 and ERC-6492 signatures, so smart-account owners can bind too. */
  verifySignature(address: Address, message: string, signature: Hex) {
    return this.client.verifyMessage({ address, message, signature });
  }

  latestBlock() {
    return this.client.getBlockNumber();
  }

  async finalizedBlock() {
    return (await this.client.getBlock({ blockTag: 'finalized' })).number;
  }

  /** The nonce comes from AgentNonces, never from the node, so several processors can sign (ADR-0024). */
  sign(
    vault: Address,
    call: VaultCall,
    account: LocalAccount,
    nonce: number,
    feeCurrency?: Address,
  ) {
    return this.signRequest(account, nonce, feeCurrency, {
      to: vault,
      data: encodeCall(call),
    });
  }

  async broadcast(raw: Hex) {
    await this.client.sendRawTransaction({ serializedTransaction: raw });
  }

  async receipt(vault: Address, hash: Hex): Promise<VaultReceipt | null> {
    try {
      const receipt = await this.client.getTransactionReceipt({ hash });
      return {
        status: receipt.status,
        blockNumber: receipt.blockNumber,
        payments: receipt.logs.flatMap((log) =>
          lower(log.address) === lower(vault)
            ? paymentFromLog(log, hash, receipt.blockNumber)
            : [],
        ),
        invoicePayments: receipt.logs.flatMap((log) =>
          lower(log.address) === lower(vault)
            ? invoicePaymentFromLog(log, hash, receipt.blockNumber)
            : [],
        ),
      };
    } catch (error) {
      if (
        error instanceof Error &&
        error.name === 'TransactionReceiptNotFoundError'
      )
        return null;
      throw error;
    }
  }

  async paymentEvent(vault: Address, billKey: Hex, fromBlock: bigint) {
    const query = {
      address: vault,
      abi: vaultAbi,
      args: { id: billKey },
      fromBlock,
      toBlock: 'finalized',
    } as const;
    const logs = (
      await Promise.all([
        this.client.getContractEvents({ ...query, eventName: 'Autopaid' }),
        this.client.getContractEvents({ ...query, eventName: 'Approved' }),
      ])
    ).flat();
    const found = logs.flatMap((log) =>
      paymentFromLog(log, log.transactionHash, log.blockNumber),
    );
    if (found.length > 1)
      throw new Error('More than one payment event for a bill');
    return found[0] ?? null;
  }

  tokenBalance(token: Address, holder: Address, blockNumber: bigint) {
    return this.client.readContract({
      address: token,
      abi: erc20Abi,
      functionName: 'balanceOf',
      args: [holder],
      blockNumber,
    });
  }

  async transferReceipt(hash: Hex): Promise<TransferReceipt | null> {
    try {
      const receipt = await this.client.getTransactionReceipt({ hash });
      return {
        status: receipt.status,
        blockNumber: receipt.blockNumber,
        from: lower(receipt.from),
        to: receipt.to ? lower(receipt.to) : null,
        logs: receipt.logs.flatMap((log) => {
          try {
            const event = decodeEventLog({
              abi: erc20Abi,
              data: log.data,
              topics: log.topics,
            });
            if (event.eventName !== 'Transfer') return [];
            return [
              {
                address: lower(log.address),
                from: lower(event.args.from),
                to: lower(event.args.to),
                value: event.args.value,
              },
            ];
          } catch {
            return [];
          }
        }),
      };
    } catch (error) {
      if (
        error instanceof Error &&
        error.name === 'TransactionReceiptNotFoundError'
      )
        return null;
      throw error;
    }
  }

  async tokenTransfers(
    token: Address,
    holder: Address,
    fromBlock: bigint,
    toBlock: bigint,
  ) {
    if (fromBlock > toBlock) return [];
    const query = {
      address: token,
      abi: erc20Abi,
      eventName: 'Transfer',
      fromBlock,
      toBlock,
    } as const;
    // ponytail: one getLogs range per call; chunk the range if a provider caps it.
    const [incoming, outgoing] = await Promise.all([
      this.client.getContractEvents({ ...query, args: { to: holder } }),
      this.client.getContractEvents({ ...query, args: { from: holder } }),
    ]);
    const seen = new Set<string>();
    return [...incoming, ...outgoing]
      .filter((log) => {
        const key = `${log.transactionHash}:${log.logIndex}`;
        if (seen.has(key)) return false;
        seen.add(key);
        return true;
      })
      .map((log) => ({
        txHash: log.transactionHash,
        blockNumber: log.blockNumber,
        logIndex: log.logIndex,
        from: lower(log.args.from!),
        to: lower(log.args.to!),
        value: log.args.value!,
      }))
      .sort((a, b) =>
        a.blockNumber === b.blockNumber
          ? a.logIndex - b.logIndex
          : a.blockNumber < b.blockNumber
            ? -1
            : 1,
      );
  }
}

function encodeCall(call: VaultCall): Hex {
  switch (call.fn) {
    case 'book':
      return encodeFunctionData({
        abi: vaultAbi,
        functionName: 'book',
        args: [call.billKey, call.payee, call.amount, call.docHash],
      });
    case 'autopay':
      return encodeFunctionData({
        abi: vaultAbi,
        functionName: 'autopay',
        args: [call.billKey],
      });
    case 'propose':
      return encodeFunctionData({
        abi: vaultAbi,
        functionName: 'propose',
        args: [call.billKey, call.reason],
      });
    case 'bookInvoice':
      return encodeFunctionData({
        abi: vaultAbi,
        functionName: 'bookInvoice',
        args: [call.invoiceKey, call.amount, call.docHash],
      });
    case 'cancelInvoice':
      return encodeFunctionData({
        abi: vaultAbi,
        functionName: 'cancelInvoice',
        args: [call.invoiceKey],
      });
  }
}

function invoicePaymentFromLog(
  log: { data: Hex; topics: readonly Hex[] },
  txHash: Hex,
  blockNumber: bigint,
): InvoicePayment[] {
  try {
    const event = decodeEventLog({
      abi: vaultAbi,
      data: log.data,
      topics: log.topics as [Hex, ...Hex[]],
    });
    if (event.eventName !== 'InvoicePaid') return [];
    return [
      {
        invoiceKey: event.args.id,
        payer: lower(event.args.payer),
        amount: event.args.amount,
        txHash,
        blockNumber,
      },
    ];
  } catch {
    return [];
  }
}

function paymentFromLog(
  log: { data: Hex; topics: readonly Hex[] },
  txHash: Hex,
  blockNumber: bigint,
): PaymentEvent[] {
  try {
    const event = decodeEventLog({
      abi: vaultAbi,
      data: log.data,
      topics: log.topics as [Hex, ...Hex[]],
    });
    if (event.eventName !== 'Autopaid' && event.eventName !== 'Approved')
      return [];
    return [
      {
        kind: event.eventName === 'Autopaid' ? 'AUTOPAID' : 'APPROVED',
        billKey: event.args.id,
        payee: lower(event.args.payee),
        amount: event.args.amount,
        txHash,
        blockNumber,
      },
    ];
  } catch {
    return [];
  }
}

function lower(address: Address): Address {
  return address.toLowerCase() as Address;
}
