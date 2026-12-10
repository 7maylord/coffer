import type { LocalAccount } from 'viem';
import { describe, expect, it } from 'vitest';
import { generatePrivateKey, privateKeyToAccount } from 'viem/accounts';
import {
  canonical,
  GENESIS_HASH,
  sealEntry,
  verifyCfoLog,
  type CfoLogEntryData,
} from './cfo-log.js';

const signer = privateKeyToAccount(generatePrivateKey());
const org = '11111111-1111-4111-8111-111111111111';

async function chain(count: number, account: LocalAccount | null = signer) {
  const entries: CfoLogEntryData[] = [];
  for (let sequence = 1; sequence <= count; sequence += 1) {
    entries.push(
      await sealEntry(
        {
          organizationId: org,
          sequence,
          kind: 'PROPOSAL',
          entityId: `proposal-${sequence}`,
          payload: {
            allocations: [{ category: 'ops', amountAtomic: `${sequence}00` }],
          },
          prevHash: entries.at(-1)?.entryHash ?? GENESIS_HASH,
          createdAt: new Date(Date.UTC(2026, 11, 10, 0, 0, sequence)),
        },
        account,
      ),
    );
  }
  return entries;
}

describe('canonical', () => {
  it('ignores key order so a re-serialized export still hashes the same', () => {
    expect(canonical({ b: 1, a: { d: [2, { y: 1, x: 2 }], c: null } })).toBe(
      canonical({ a: { c: null, d: [2, { x: 2, y: 1 }] }, b: 1 }),
    );
  });
});

describe('verifyCfoLog', () => {
  it('accepts an untouched chain from the expected signer', async () => {
    expect(await verifyCfoLog(await chain(3), signer.address)).toEqual({
      ok: true,
      entries: 3,
      signer: signer.address,
    });
  });

  it('catches an edited amount at that entry, so a replayed log cannot be quietly changed', async () => {
    const entries = await chain(3);
    (
      entries[1]!.payload as { allocations: { amountAtomic: string }[] }
    ).allocations[0]!.amountAtomic = '999999';
    expect(await verifyCfoLog(entries)).toMatchObject({
      ok: false,
      brokenAt: 2,
      reason: 'HASH_MISMATCH',
    });
  });

  it('catches a dropped entry', async () => {
    const entries = await chain(3);
    entries.splice(1, 1);
    expect(await verifyCfoLog(entries)).toMatchObject({
      ok: false,
      brokenAt: 3,
    });
  });

  it('catches entries re-chained and re-signed by another key', async () => {
    const other = privateKeyToAccount(generatePrivateKey());
    expect(
      await verifyCfoLog(await chain(2, other), signer.address),
    ).toMatchObject({
      ok: false,
      brokenAt: 1,
      reason: 'WRONG_SIGNER',
    });
  });

  it('reports an unsigned log as unsigned, never as verified', async () => {
    const entries = await chain(2, null);
    expect(entries[0]!.signature).toBeNull();
    expect(await verifyCfoLog(entries)).toEqual({
      ok: true,
      entries: 2,
      signer: null,
    });
    expect(await verifyCfoLog(entries, signer.address)).toMatchObject({
      ok: false,
      reason: 'UNSIGNED',
    });
  });
});
