import { AssetRegistry } from './asset-registry.js';

describe('AssetRegistry', () => {
  it('uses canonical identity instead of symbols', () => {
    const registry = new AssetRegistry();
    expect(registry.require('mock:celo:usdc')).toMatchObject({
      symbol: 'USDC',
      decimals: 6,
      adapter: 'mock',
    });
    expect(() => registry.require('USDC')).toThrow('Unknown canonical asset');
  });

  it('binds a Celo token to its exact chain and contract', () => {
    const registry = new AssetRegistry();
    const asset = registry.registerCeloToken({
      chainId: 11142220,
      address: `0x${'7'.repeat(40)}`,
      symbol: 'USDC',
      decimals: 6,
      mainnet: false,
    });
    expect(asset).toMatchObject({
      assetId: `eip155:11142220:erc20:0x${'7'.repeat(40)}`,
      adapter: 'celo-vault',
      testOnly: true,
    });
    // A real token must never route through the mock settlement adapter.
    expect(() => registry.assertAdapter(asset.assetId, 'mock')).toThrow(
      'selected adapter',
    );
    // Decimals drive every display and cap; they cannot change once registered.
    expect(() =>
      registry.registerCeloToken({
        chainId: 11142220,
        address: `0x${'7'.repeat(40)}`,
        symbol: 'USDC',
        decimals: 18,
        mainnet: false,
      }),
    ).toThrow('cannot change');
  });
});
