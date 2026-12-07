import { parseEnvironment } from '../src/config/env.js';
import { AgentNonces } from '../src/vault/agent-nonce.js';

const environment = parseEnvironment({
  DATABASE_URL: process.env.DATABASE_URL,
});
const CHAIN = 31337;
let n = 0;
const address = () =>
  `0x${(Date.now() * 1000 + n++).toString(16).padStart(40, '0')}`;

/** A node's pending count: a broadcast it accepts takes the next nonce. */
function node(start: number) {
  let pending = start;
  return {
    pending: async () => pending,
    accept: (nonce: number) => {
      pending = Math.max(pending, nonce + 1);
    },
  };
}

describe('AgentNonces (Postgres)', () => {
  const nonces = new AgentNonces(environment);
  afterAll(() => nonces.onModuleDestroy());

  // Two processors signing for one agent must never reuse a nonce: one tx would replace or fail.
  it('hands concurrent signers distinct consecutive nonces', async () => {
    const agent = address();
    const chain = node(5);
    const got = await Promise.all(
      Array.from({ length: 4 }, () =>
        nonces.withNonce(CHAIN, agent, chain.pending, async (nonce) => {
          await new Promise((r) => setTimeout(r, 20));
          chain.accept(nonce);
          return nonce;
        }),
      ),
    );
    expect(got.sort()).toEqual([5, 6, 7, 8]);
  });

  // A swallowed broadcast must not leave a gap that blocks every later transaction of this agent.
  it('reuses the nonce of a transaction the node never took', async () => {
    const agent = address();
    const chain = node(3);
    await nonces.withNonce(CHAIN, agent, chain.pending, async (x) => x);
    expect(
      await nonces.withNonce(CHAIN, agent, chain.pending, async (x) => x),
    ).toBe(3);
  });

  it('does not block other agents', async () => {
    const chain = node(0);
    let release!: () => void;
    const held = nonces.withNonce(
      CHAIN,
      address(),
      chain.pending,
      () => new Promise<number>((r) => (release = () => r(0))),
    );
    await new Promise((r) => setTimeout(r, 50));
    expect(
      await nonces.withNonce(CHAIN, address(), chain.pending, async (x) => x),
    ).toBe(0);
    release();
    await held;
  });
});
