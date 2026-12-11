import { randomUUID } from 'node:crypto';
import { JournalSide, LedgerAccountType, PrismaClient } from '@prisma/client';
import { generatePrivateKey, privateKeyToAccount } from 'viem/accounts';
import {
  verifyCfoLog,
  type CfoLogEntryData,
} from '../src/automation/cfo-log.js';
import { parseEnvironment } from '../src/config/env.js';
import { TreasuryBuckets } from '../src/treasury/buckets.js';
import { PrismaAutomationStore } from '../src/automation/prisma-automation.store.js';
import { LedgerService } from '../src/treasury/ledger.service.js';
import { InsufficientFundsError } from '../src/treasury/ledger.types.js';
import { PrismaLedgerStore } from '../src/treasury/prisma-ledger.store.js';

// ADR-0030: money in a bucket (the reserve floor) must stay out of reach of
// reservations that ask for it, even under concurrency.
describe('treasury buckets', () => {
  const environment = parseEnvironment();
  const prisma = new PrismaClient({ datasourceUrl: environment.DATABASE_URL });
  const store = new PrismaLedgerStore(environment);
  const ledger = new LedgerService(store);
  const assetId = 'mock:celo:usdc';
  const signingKey = generatePrivateKey();
  const buckets = new TreasuryBuckets({
    ...environment,
    CFO_LOG_SIGNING_KEY: signingKey,
  });

  /** A business with 1000 posted to CASH and a 600 RESERVE bucket on it. */
  async function fixture(cashCode = 'CASH') {
    const suffix = randomUUID().slice(0, 8);
    const { id: organizationId } = await prisma.organization.create({
      data: { slug: `buckets-${suffix}`, name: 'Buckets Fixture' },
    });
    const account = (code: string, accountType: LedgerAccountType) =>
      ledger.createAccount({
        organizationId,
        assetId,
        code,
        name: code,
        accountType,
      });
    const cash = await account(cashCode, LedgerAccountType.ASSET);
    const equity = await account('FUNDING', LedgerAccountType.EQUITY);
    await ledger.post({
      organizationId,
      assetId,
      reference: `fund:${suffix}`,
      description: 'Synthetic funding',
      lines: [
        { accountId: cash.id, side: JournalSide.DEBIT, amountAtomic: '1000' },
        {
          accountId: equity.id,
          side: JournalSide.CREDIT,
          amountAtomic: '1000',
        },
      ],
    });
    await prisma.treasuryBucket.create({
      data: {
        organizationId,
        assetId,
        accountId: cash.id,
        code: 'RESERVE',
        name: 'Reserve',
        amountAtomic: '600',
        updatedByUserId: randomUUID(),
      },
    });
    const reserve = (amountAtomic: string, respectBuckets?: boolean) =>
      ledger.reserve({
        organizationId,
        assetId,
        accountId: cash.id,
        reference: `r:${randomUUID()}`,
        amountAtomic,
        respectBuckets,
      });
    return { organizationId, cashId: cash.id, reserve };
  }

  const automation = new PrismaAutomationStore(environment);

  afterAll(async () => {
    await automation.onModuleDestroy();
    await buckets.onModuleDestroy();
    await store.onModuleDestroy();
    await prisma.$disconnect();
  });

  it('refuses a reservation that would dip into the reserve and allows one that fits operating', async () => {
    const { reserve } = await fixture();
    await expect(reserve('401', true)).rejects.toBeInstanceOf(
      InsufficientFundsError,
    );
    await expect(reserve('400', true)).resolves.toMatchObject({
      created: true,
    });
  });

  it('leaves callers that do not ask for buckets unchanged', async () => {
    // Settlement and splits don't pass respectBuckets: the floor must not block them.
    const { reserve } = await fixture();
    await expect(reserve('900')).resolves.toMatchObject({ created: true });
  });

  it('lets only one of two concurrent reservations through when both together breach the reserve', async () => {
    const { reserve, cashId } = await fixture();
    const results = await Promise.allSettled([
      reserve('300', true),
      reserve('300', true),
    ]);
    expect(results.filter((r) => r.status === 'fulfilled')).toHaveLength(1);
    const account = await prisma.ledgerAccount.findUniqueOrThrow({
      where: { id: cashId },
    });
    expect(account.reservedBalanceAtomic.toString()).toBe('300');
  });

  it('reports operating money as posted minus reserved minus buckets', async () => {
    const { organizationId, cashId, reserve } = await fixture();
    await reserve('100');
    expect(await buckets.summary(organizationId, cashId)).toMatchObject({
      postedAtomic: '1000',
      reservedAtomic: '100',
      bucketedAtomic: '600',
      reserveFloorAtomic: '600',
      operatingAtomic: '300',
    });
  });

  it('signs every bucket change into the CFO log so floor changes are auditable', async () => {
    const { organizationId, cashId } = await fixture();
    const set = (code: string, amountAtomic: string) =>
      buckets.set({
        organizationId,
        actorUserId: randomUUID(),
        accountId: cashId,
        code,
        name: code,
        amountAtomic,
      });
    await set('TAX', '150');
    const after = await set('RESERVE', '0');
    expect(after).toMatchObject({
      bucketedAtomic: '150',
      reserveFloorAtomic: '0',
    });
    const entries = (await prisma.cfoLogEntry.findMany({
      where: { organizationId },
      orderBy: { sequence: 'asc' },
    })) as unknown as CfoLogEntryData[];
    expect(
      entries.map((e) => [e.kind, (e.payload as { code: string }).code]),
    ).toEqual([
      ['TREASURY_BUCKET', 'TAX'],
      ['TREASURY_BUCKET', 'RESERVE'],
    ]);
    expect(entries[1]!.payload).toMatchObject({
      previousAtomic: '600',
      amountAtomic: '0',
    });
    expect(
      await verifyCfoLog(entries, privateKeyToAccount(signingKey).address),
    ).toMatchObject({ ok: true });
  });

  it('refuses a bucket above the balance but always allows lowering one', async () => {
    const { organizationId, cashId } = await fixture();
    const set = (amountAtomic: string) =>
      buckets.set({
        organizationId,
        actorUserId: randomUUID(),
        accountId: cashId,
        code: 'RESERVE',
        name: 'Reserve',
        amountAtomic,
      });
    await expect(set('1001')).rejects.toThrow(
      'larger than the account balance',
    );
    await expect(set('200')).resolves.toMatchObject({
      reserveFloorAtomic: '200',
    });
  });

  it('cannot set a bucket on another business account', async () => {
    const victim = await fixture();
    const attacker = await fixture();
    await expect(
      buckets.set({
        organizationId: attacker.organizationId,
        actorUserId: randomUUID(),
        accountId: victim.cashId,
        code: 'RESERVE',
        name: 'Reserve',
        amountAtomic: '1',
      }),
    ).rejects.toThrow('Ledger account not found');
    await expect(
      buckets.summary(attacker.organizationId, victim.cashId),
    ).rejects.toThrow('Ledger account not found');
  });

  it('gives the forecast and the CFO the vault balance and its buckets', async () => {
    const { organizationId, cashId, reserve } = await fixture('VAULT_CASH');
    await reserve('100');
    const { cash } = await automation.forecastItems(organizationId);
    expect(cash).toEqual([{ assetId, openingAtomic: 900n, floorAtomic: 600n }]);
    await expect(
      automation.operatingBalance(organizationId, cashId),
    ).resolves.toMatchObject({
      operatingAtomic: '300',
      reserveFloorAtomic: '600',
    });
    const other = await fixture();
    await expect(
      automation.operatingBalance(other.organizationId, cashId),
    ).resolves.toBeNull();
  });
});
