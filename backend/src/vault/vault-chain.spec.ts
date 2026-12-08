import { custom, decodeFunctionData, parseAbi, type Hex } from 'viem';
import { privateKeyToAccount } from 'viem/accounts';
import { parseTransaction } from 'viem/celo';
import { ViemVaultChain, type Address } from './vault-chain.js';

const CHAIN_ID = 11142220;
// Celo Sepolia, per docs.celo.org fee-currencies (ADR-0025): gas goes through the adapter,
// transfers through the token. Swapping them is the documented failure.
const ADAPTER = '0xbf1441ea57f43f35f713431001f35742c88071c7' as Address;
const TOKEN = '0x01c5c0122039549ad1493b8220cabedd739bc44e' as Address;
const VAULT = `0x${'d'.repeat(40)}` as Address;
const AGENT = `0x${'a'.repeat(40)}` as Address;
const account = privateKeyToAccount(`0x${'1'.repeat(64)}`);
const erc20 = parseAbi(['function transfer(address to, uint256 value)']);

/** A node that answers what viem asks while preparing a transaction, and logs it. */
function stubChain() {
  const calls: Array<{ method: string; params: unknown }> = [];
  const transport = custom({
    async request({ method, params }: { method: string; params: unknown }) {
      calls.push({ method, params });
      switch (method) {
        case 'eth_chainId':
          return `0x${CHAIN_ID.toString(16)}`;
        case 'eth_getBlockByNumber':
          return {
            number: '0x10',
            baseFeePerGas: '0x5',
            timestamp: '0x1',
            hash: `0x${'0'.repeat(64)}`,
            transactions: [],
          };
        case 'eth_gasPrice':
          return '0x64';
        case 'eth_maxPriorityFeePerGas':
          return '0xa';
        case 'eth_estimateGas':
          return '0x5208';
        default:
          throw new Error(`unexpected ${method}`);
      }
    },
  });
  const chain = new ViemVaultChain({
    rpcUrl: 'http://unused.invalid',
    chainId: CHAIN_ID,
    transport,
  });
  return { chain, calls };
}

describe('ViemVaultChain fee currency (ADR-0025)', () => {
  it('signs a CIP-64 transaction that names the adapter and prices gas in it', async () => {
    const { chain, calls } = stubChain();
    const { raw } = await chain.sign(
      VAULT,
      { fn: 'autopay', billKey: `0x${'2'.repeat(64)}` },
      account,
      3,
      ADAPTER,
    );
    expect(raw.startsWith('0x7b')).toBe(true);
    const tx = parseTransaction(raw);
    expect(tx).toMatchObject({ feeCurrency: ADAPTER, nonce: 3, to: VAULT });
    expect(calls).toContainEqual({ method: 'eth_gasPrice', params: [ADAPTER] });
  });

  it('signs a plain EIP-1559 transaction without a fee currency', async () => {
    const { chain } = stubChain();
    const { raw } = await chain.sign(
      VAULT,
      { fn: 'autopay', billKey: `0x${'2'.repeat(64)}` },
      account,
      3,
    );
    expect(raw.startsWith('0x02')).toBe(true);
    expect(parseTransaction(raw)).not.toHaveProperty('feeCurrency');
  });

  it('sends a USDC top-up to the token while paying its gas through the adapter', async () => {
    const { chain } = stubChain();
    const { raw } = await chain.signTransfer(account, AGENT, 500_000n, 0, {
      token: TOKEN,
      feeCurrency: ADAPTER,
    });
    const tx = parseTransaction(raw);
    expect(tx).toMatchObject({ to: TOKEN, feeCurrency: ADAPTER });
    expect(tx.value ?? 0n).toBe(0n);
    const call = decodeFunctionData({ abi: erc20, data: tx.data as Hex });
    expect(call.functionName).toBe('transfer');
    expect(call.args[0].toLowerCase()).toBe(AGENT);
    expect(call.args[1]).toBe(500_000n);
  });

  it('sends a CELO top-up as a plain value transfer', async () => {
    const { chain } = stubChain();
    const { raw } = await chain.signTransfer(account, AGENT, 10n ** 17n, 0, {});
    const tx = parseTransaction(raw);
    expect(tx).toMatchObject({ value: 10n ** 17n });
    expect(tx.to?.toLowerCase()).toBe(AGENT);
    expect(tx.data ?? '0x').toBe('0x');
  });
});
