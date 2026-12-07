import { generatePrivateKey, privateKeyToAccount } from 'viem/accounts';
import { openAgentKey, sealAgentKey } from './agent-keys.js';

const kek = Buffer.alloc(32, 7);
const orgA = '11111111-1111-4111-8111-111111111111';
const orgB = '22222222-2222-4222-8222-222222222222';

describe('agent key sealing', () => {
  it('opens to the same key and address for the same organization', () => {
    const key = generatePrivateKey();
    const sealed = sealAgentKey(kek, orgA, key);
    expect(sealed.address).toBe(privateKeyToAccount(key).address.toLowerCase());
    expect(sealed.sealedKey.toString('hex')).not.toContain(key.slice(2));
    expect(openAgentKey(kek, orgA, sealed)).toBe(key);
  });

  // A row copied to another business must not give that business this agent.
  it("refuses to open one organization's key as another's", () => {
    const sealed = sealAgentKey(kek, orgA, generatePrivateKey());
    expect(() => openAgentKey(kek, orgB, sealed)).toThrow();
  });

  it('refuses a different key encryption key', () => {
    const sealed = sealAgentKey(kek, orgA, generatePrivateKey());
    expect(() => openAgentKey(Buffer.alloc(32, 8), orgA, sealed)).toThrow();
  });

  it('refuses a row whose stored address does not match the key', () => {
    const sealed = sealAgentKey(kek, orgA, generatePrivateKey());
    expect(() =>
      openAgentKey(kek, orgA, { ...sealed, address: `0x${'a'.repeat(40)}` }),
    ).toThrow('address');
  });
});
