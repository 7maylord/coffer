import { createHash, randomUUID } from 'node:crypto';
import { PrismaClient } from '@prisma/client';
import { parseEnvironment } from '../src/config/env.js';
import { verifyCfoLog } from '../src/automation/cfo-log.js';
import { AssetRegistry } from '../src/treasury/asset-registry.js';
import { MockBillReader } from '../src/vault/bill-intake.js';
import { PrismaVaultStore } from '../src/vault/prisma-vault.store.js';
import { VaultService } from '../src/vault/vault.service.js';

const environment = parseEnvironment({
  DATABASE_URL: process.env.DATABASE_URL,
});
// The mock reader always reads this vendor, address and 125.5 (6 decimals).
const VENDOR = 'Synthetic Supplies Ltd';
const READ_ADDRESS = '0x00000000000000000000000000000000000b111e';

describe('bill intake (Postgres, ADR-0028)', () => {
  const prisma = new PrismaClient({ datasourceUrl: environment.DATABASE_URL });
  const store = new PrismaVaultStore(environment);
  const service = new VaultService(
    store,
    new AssetRegistry(),
    environment,
    null,
    null,
    new MockBillReader(),
  );
  const organizationIds: string[] = [];
  let userId: string;
  const image = {
    buffer: Buffer.from(`bill-${randomUUID()}`),
    mimetype: 'image/png',
  };
  const sha = createHash('sha256').update(image.buffer).digest('hex');

  async function business() {
    const organization = await prisma.organization.create({
      data: { slug: `intake-${randomUUID()}`, name: 'Intake Fixture' },
    });
    organizationIds.push(organization.id);
    await prisma.payVaultBinding.create({
      data: {
        organizationId: organization.id,
        chainId: 11142220,
        factoryAddress: `0x${'f'.repeat(40)}`,
        vaultAddress: `0x${randomUUID().replaceAll('-', '').padEnd(40, '0')}`,
        ownerAddress: `0x${'0'.repeat(39)}1`,
        assetId: 'mock:celo:usdc',
        organizationCommitment: randomUUID(),
        ownerSignature: '0x00',
        fromBlock: 0,
        verifiedAt: new Date(),
      },
    });
    return organization.id;
  }

  async function payeeWithBills(
    organizationId: string,
    address: string,
    bills: { amountAtomic: bigint; documentSha256?: string }[],
  ) {
    const payee = await prisma.payee.create({
      data: { organizationId, vendorRef: VENDOR, address },
    });
    for (const bill of bills) {
      const id = randomUUID();
      await prisma.vendorBill.create({
        data: {
          id,
          organizationId,
          payeeId: payee.id,
          billKey: `0x${id.replaceAll('-', '').padEnd(64, '0')}`,
          payeeAddress: address,
          assetId: 'mock:celo:usdc',
          amountAtomic: bill.amountAtomic.toString(),
          documentSha256:
            bill.documentSha256 ??
            randomUUID().replaceAll('-', '').padEnd(64, '0'),
          status: 'PAID',
          idempotencyKey: id,
          requestDigest: id,
          createdById: userId,
        },
      });
    }
  }

  beforeAll(async () => {
    userId = (
      await prisma.user.create({ data: { displayName: 'Intake Operator' } })
    ).id;
  });

  afterAll(async () => {
    const where = { organizationId: { in: organizationIds } };
    await prisma.vendorBill.deleteMany({ where });
    await prisma.payee.deleteMany({ where });
    await prisma.payVaultBinding.deleteMany({ where });
    await prisma.$transaction(async (tx) => {
      await tx.$queryRawUnsafe(
        "SELECT set_config('coffer.audit_reset', 'on', true)",
      );
      await tx.cfoLogEntry.deleteMany({ where });
      await tx.auditEvent.deleteMany({ where });
    });
    await prisma.organization.deleteMany({
      where: { id: { in: organizationIds } },
    });
    await prisma.user.delete({ where: { id: userId } });
    await Promise.all([store.onModuleDestroy(), prisma.$disconnect()]);
  });

  it('turns a photo into exact atomic units and books nothing', async () => {
    const id = await business();
    const result = await service.readBill(id, userId, image);
    expect(result).toMatchObject({
      documentSha256: sha,
      extracted: {
        vendorRef: VENDOR,
        payeeAddress: READ_ADDRESS,
        amountAtomic: '125500000',
      },
      flags: ['NEW_PAYEE'],
      attestationStatus: 'NOT_REQUESTED',
    });
    // A reading is only a proposal: no payee or bill may appear until a person books it.
    expect(await prisma.payee.count({ where: { organizationId: id } })).toBe(0);
    expect(
      await prisma.vendorBill.count({ where: { organizationId: id } }),
    ).toBe(0);
  });

  // Same vendor, same file, new payout address, far above normal: every check must fire.
  it('flags a re-sent bill with a changed address and an unusual amount', async () => {
    const id = await business();
    await payeeWithBills(id, `0x${'2'.repeat(40)}`, [
      { amountAtomic: 10_000_000n, documentSha256: sha },
      { amountAtomic: 11_000_000n },
      { amountAtomic: 12_000_000n },
    ]);
    const result = await service.readBill(id, userId, image);
    expect(result.flags).toEqual([
      'DUPLICATE_DOCUMENT',
      'UNUSUAL_AMOUNT',
      'PAYEE_ADDRESS_CHANGED',
    ]);
  });

  it("never flags against another business's bills", async () => {
    const other = await business();
    await payeeWithBills(other, `0x${'2'.repeat(40)}`, [
      { amountAtomic: 1n, documentSha256: sha },
    ]);
    const id = await business();
    expect((await service.readBill(id, userId, image)).flags).toEqual([
      'NEW_PAYEE',
    ]);
  });

  it('logs each reading in the signed CFO log without the image', async () => {
    const id = await business();
    await service.readBill(id, userId, image);
    const log = await store.logBillIntake(id, {
      documentSha256: 'x'.repeat(64),
    });
    expect(log.sequence).toBe(2);
    const entries = await prisma.cfoLogEntry.findMany({
      where: { organizationId: id },
      orderBy: { sequence: 'asc' },
    });
    expect(entries[0]!.kind).toBe('BILL_INTAKE');
    expect(JSON.stringify(entries)).not.toContain(
      image.buffer.toString('base64'),
    );
    expect(
      (
        await verifyCfoLog(
          entries.map(({ id: _id, ...row }) => row) as unknown as Parameters<
            typeof verifyCfoLog
          >[0],
        )
      ).ok,
    ).toBe(true);
  });

  it('refuses a file that is not an image', async () => {
    const id = await business();
    await expect(
      service.readBill(id, userId, {
        buffer: Buffer.from('%PDF'),
        mimetype: 'application/pdf',
      }),
    ).rejects.toThrow('JPEG, PNG, GIF or WebP');
  });
});
