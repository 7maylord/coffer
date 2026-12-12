import {
  createPublicClient,
  defineChain,
  http,
  parseAbi,
  parseEventLogs,
  type PublicClient,
} from 'viem';
import { CELO_SEPOLIA } from './x402.js';

type Hex = `0x${string}`;

/**
 * ADR-0031: what an EIP-3009 authorization did on chain. Found by its nonce, so a
 * seller's claimed transaction hash is never trusted on its own.
 */
export type SettlementState =
  | { state: 'UNUSED' }
  | { state: 'PENDING' }
  | { state: 'SETTLED'; txHash: string }
  | { state: 'MISMATCH'; txHash: string };

export interface X402Chain {
  usdcBalance(asset: string, owner: string): Promise<bigint>;
  /** The latest block and its timestamp: the chain's own clock. */
  head(): Promise<{ number: bigint; timestamp: Date }>;
  findSettlement(input: {
    asset: string;
    payer: string;
    payTo: string;
    amountAtomic: bigint;
    nonce: string;
    fromBlock: bigint;
    /** Read the chain as of this block, so a decision rests on a known view. */
    toBlock?: bigint;
  }): Promise<SettlementState>;
}

export const X402_CHAIN = Symbol('X402_CHAIN');

const abi = parseAbi([
  'function balanceOf(address) view returns (uint256)',
  'function authorizationState(address authorizer, bytes32 nonce) view returns (bool)',
  'event AuthorizationUsed(address indexed authorizer, bytes32 indexed nonce)',
  'event Transfer(address indexed from, address indexed to, uint256 value)',
]);
const same = (a: string, b: string) => a.toLowerCase() === b.toLowerCase();

export class ViemX402Chain implements X402Chain {
  private readonly client: PublicClient;

  constructor(rpcUrl: string) {
    this.client = createPublicClient({
      chain: defineChain({
        id: CELO_SEPOLIA,
        name: 'Celo Sepolia',
        nativeCurrency: { name: 'CELO', symbol: 'CELO', decimals: 18 },
        rpcUrls: { default: { http: [rpcUrl] } },
      }),
      transport: http(rpcUrl, { timeout: 15_000 }),
    });
  }

  usdcBalance(asset: string, owner: string) {
    return this.client.readContract({
      address: asset as Hex,
      abi,
      functionName: 'balanceOf',
      args: [owner as Hex],
    });
  }

  async head() {
    const block = await this.client.getBlock({ blockTag: 'latest' });
    return {
      number: block.number,
      timestamp: new Date(Number(block.timestamp) * 1000),
    };
  }

  async findSettlement(input: Parameters<X402Chain['findSettlement']>[0]) {
    // ponytail: one getLogs range from signing; chunk it if a provider caps ranges.
    const [used] = await this.client.getLogs({
      address: input.asset as Hex,
      event: abi[2],
      args: { authorizer: input.payer as Hex, nonce: input.nonce as Hex },
      fromBlock: input.fromBlock,
      toBlock: input.toBlock,
    });
    if (!used) {
      const spent = await this.client.readContract({
        address: input.asset as Hex,
        abi,
        functionName: 'authorizationState',
        args: [input.payer as Hex, input.nonce as Hex],
        blockNumber: input.toBlock,
      });
      return spent
        ? { state: 'PENDING' as const }
        : { state: 'UNUSED' as const };
    }
    const [receipt, finalized] = await Promise.all([
      this.client.getTransactionReceipt({ hash: used.transactionHash }),
      this.client.getBlock({ blockTag: 'finalized' }),
    ]);
    if (finalized.number < receipt.blockNumber)
      return { state: 'PENDING' as const };
    const paid = parseEventLogs({
      abi,
      logs: receipt.logs,
      eventName: 'Transfer',
    }).some(
      (log) =>
        same(log.address, input.asset) &&
        same(log.args.from, input.payer) &&
        same(log.args.to, input.payTo) &&
        log.args.value === input.amountAtomic,
    );
    return receipt.status === 'success' && paid
      ? { state: 'SETTLED' as const, txHash: used.transactionHash }
      : { state: 'MISMATCH' as const, txHash: used.transactionHash };
  }
}
