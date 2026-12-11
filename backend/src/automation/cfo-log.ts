import { createHash } from 'node:crypto';
import type { Prisma } from '@prisma/client';
import { recoverMessageAddress, type Hex, type LocalAccount } from 'viem';
import { privateKeyToAccount } from 'viem/accounts';

/** ADR-0027: signed, hash-chained log of AI CFO decisions and forecasts. */
export type CfoLogKind =
  | 'PROPOSAL'
  | 'DECISION'
  | 'AGENT_DECISION'
  | 'FORECAST'
  | 'BILL_INTAKE'
  | 'INVOICE_DRAFT'
  | 'WEEKLY_REPORT'
  | 'TREASURY_BUCKET';

export const cfoLogSigner = (key: string | undefined): LocalAccount | null =>
  key ? privateKeyToAccount(key as Hex) : null;

export const GENESIS_HASH = `0x${'0'.repeat(64)}` as Hex;

export type CfoLogEntryData = {
  organizationId: string;
  sequence: number;
  kind: CfoLogKind;
  entityId: string;
  payload: unknown;
  prevHash: Hex;
  createdAt: Date;
  entryHash: Hex;
  signature: Hex | null;
  signer: Hex | null;
};

/** Sorted-key JSON, so the hash survives any re-serialization of an export. */
export function canonical(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonical).join(',')}]`;
  if (value && typeof value === 'object')
    return `{${Object.keys(value)
      .sort()
      .map(
        (key) =>
          `${JSON.stringify(key)}:${canonical((value as Record<string, unknown>)[key])}`,
      )
      .join(',')}}`;
  if (typeof value === 'bigint') return JSON.stringify(value.toString());
  return JSON.stringify(value ?? null);
}

function hashOf(
  entry: Omit<CfoLogEntryData, 'entryHash' | 'signature' | 'signer'>,
): Hex {
  return `0x${createHash('sha256')
    .update(
      canonical({
        organizationId: entry.organizationId,
        sequence: entry.sequence,
        kind: entry.kind,
        entityId: entry.entityId,
        payload: entry.payload,
        prevHash: entry.prevHash,
        createdAt: new Date(entry.createdAt).toISOString(),
      }),
    )
    .digest('hex')}`;
}

export async function sealEntry(
  entry: Omit<CfoLogEntryData, 'entryHash' | 'signature' | 'signer'>,
  signer: LocalAccount | null,
): Promise<CfoLogEntryData> {
  const entryHash = hashOf(entry);
  return {
    ...entry,
    entryHash,
    signature: signer
      ? await signer.signMessage({ message: { raw: entryHash } })
      : null,
    signer: signer?.address ?? null,
  };
}

/** Appends inside the caller's transaction, under the audit chain's per-business lock. */
export async function appendCfoLog(
  tx: Prisma.TransactionClient,
  signer: LocalAccount | null,
  input: {
    organizationId: string;
    kind: CfoLogKind;
    entityId: string;
    payload: unknown;
  },
) {
  await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended(${input.organizationId}::text, 0))`;
  const last = await tx.cfoLogEntry.findFirst({
    where: { organizationId: input.organizationId },
    orderBy: { sequence: 'desc' },
    select: { sequence: true, entryHash: true },
  });
  // Round-trip through JSON so the hashed payload is exactly what Postgres stores.
  const payload = JSON.parse(canonical(input.payload)) as Prisma.InputJsonValue;
  const entry = await sealEntry(
    {
      ...input,
      payload,
      sequence: (last?.sequence ?? 0) + 1,
      prevHash: (last?.entryHash as Hex | undefined) ?? GENESIS_HASH,
      createdAt: new Date(),
    },
    signer,
  );
  await tx.cfoLogEntry.create({ data: { ...entry, payload } });
  return entry;
}

export type CfoLogVerdict =
  | { ok: true; entries: number; signer: Hex | null }
  | {
      ok: false;
      brokenAt: number;
      reason:
        | 'SEQUENCE_GAP'
        | 'BROKEN_LINK'
        | 'HASH_MISMATCH'
        | 'BAD_SIGNATURE'
        | 'WRONG_SIGNER'
        | 'UNSIGNED';
    };

/** Recomputes every hash, link and signature. Pure: the outsider script runs the same checks. */
export async function verifyCfoLog(
  entries: CfoLogEntryData[],
  expectedSigner?: string,
): Promise<CfoLogVerdict> {
  let prevHash = GENESIS_HASH;
  let signer: Hex | null = null;
  for (const [index, entry] of entries.entries()) {
    const fail = (reason: Extract<CfoLogVerdict, { ok: false }>['reason']) =>
      ({ ok: false, brokenAt: entry.sequence, reason }) as const;
    if (entry.sequence !== index + 1) return fail('SEQUENCE_GAP');
    if (entry.prevHash !== prevHash) return fail('BROKEN_LINK');
    if (hashOf(entry) !== entry.entryHash) return fail('HASH_MISMATCH');
    if (entry.signature) {
      const recovered = await recoverMessageAddress({
        message: { raw: entry.entryHash },
        signature: entry.signature,
      });
      if (recovered.toLowerCase() !== entry.signer?.toLowerCase())
        return fail('BAD_SIGNATURE');
      if (
        expectedSigner &&
        recovered.toLowerCase() !== expectedSigner.toLowerCase()
      )
        return fail('WRONG_SIGNER');
      signer = recovered;
    } else if (expectedSigner) return fail('UNSIGNED');
    prevHash = entry.entryHash;
  }
  return { ok: true, entries: entries.length, signer };
}
