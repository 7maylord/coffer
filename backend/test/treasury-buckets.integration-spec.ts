import { randomUUID } from 'node:crypto';
import { JournalSide, LedgerAccountType, PrismaClient } from '@prisma/client';
import { parseEnvironment } from '../src/config/env.js';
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

  /** A business with 1000 posted to CASH and a 600 RESERVE bucket on it. */
  async function fixture() {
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
    const cash = await account('CASH', LedgerAccountType.ASSET);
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

  afterAll(async () => {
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
});
