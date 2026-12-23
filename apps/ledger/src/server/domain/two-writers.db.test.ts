/**
 * DB-08: two people save the same bill or vendor from the same version. One save lands whole, the other is
 * told that someone else changed it, and nothing of the losing save is kept.
 */
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { dbGuardStatus } from '@/server/db/system';
import { createBill, updateBill, type BillInput } from '@/server/domain/bills';
import { ensureLedgerSetup } from '@/server/domain/setup';
import { createVendor, getVendor, updateVendor, type VendorInput } from '@/server/domain/vendors';
import { todayInZone } from '@/lib/dates';
import { createTestOrg, databaseReady, type TestOrg } from '@/test/db';
import type { DomainContext } from './_shared';

const ready = (await databaseReady()) && (await dbGuardStatus()).ready;

describe.skipIf(!ready)('two people save the same Ledger record (DB-08)', () => {
  let org: TestOrg;
  let people: readonly DomainContext[];
  let supplies: string;

  const vendorInput = (name: string, notes: string | null = null): VendorInput => ({
    name,
    kinds: ['supplier'],
    email: null,
    phone: null,
    address: null,
    notes,
    termsId: null,
    defaultAccountId: supplies,
    tracks1099: false,
    w9OnFile: false,
  });
  const billInput = (vendorId: string, memo: string | null, cents: number): BillInput => ({
    kind: 'bill',
    vendorId,
    vendorRef: 'TW-1',
    billDate: todayInZone('UTC'),
    dueDate: null,
    termsId: null,
    memo,
    lines: [
      {
        description: memo ?? 'Boxes',
        accountId: supplies,
        quantity: null,
        unitPrice: null,
        amountCents: BigInt(cents),
      },
    ],
  });
  /** Both saves at once: the index of the one that landed, after checking what the other was told. */
  const race = async (saves: readonly Promise<unknown>[]): Promise<number> => {
    const results = await Promise.allSettled(saves);
    expect(results.map((result) => result.status).sort()).toEqual(['fulfilled', 'rejected']);
    const lost = results.find((result) => result.status === 'rejected') as PromiseRejectedResult;
    expect(lost.reason).toMatchObject({
      code: 'CONFLICT',
      message: expect.stringContaining('Someone else changed this'),
    });
    return results.findIndex((result) => result.status === 'fulfilled');
  };

  beforeAll(async () => {
    vi.stubEnv('LEDGER_DB_GUARD', '1');
    org = await createTestOrg('ledger-two-writers');
    people = [await org.member('owner', 'First Owner'), await org.member('owner', 'Second Owner')];
    await ensureLedgerSetup(org.orgId);
    [{ id: supplies }] = (await org.query<{ id: string }>(
      `select id from ledger.accounts where org_id = $1 and number = '5200'`,
      [org.orgId],
    )) as [{ id: string }];
  }, 60_000);

  afterAll(async () => {
    vi.unstubAllEnvs();
    await org?.destroy();
  }, 120_000);

  it('a draft bill keeps one save whole and refuses the other', async () => {
    const vendorId = await createVendor(people[0]!, vendorInput('Race Supply'));
    const { id } = await createBill(people[0]!, billInput(vendorId, null, 100));
    const read = async () =>
      (
        await org.query<{ version: number; memo: string | null; total: string; lines: string[] }>(
          `select b.version, b.memo, b.total_cents::text as total, array(select l.description from ledger.bill_lines l where l.bill_id = b.id) as lines
             from ledger.bills b where b.org_id = $1 and b.id = $2`,
          [org.orgId, id],
        )
      )[0]!;
    const { version } = await read();
    const won = await race(
      people.map((ctx, i) => updateBill(ctx, id, billInput(vendorId, `Save ${i}`, 1000 + i), version)),
    );
    expect(await read()).toEqual({
      version: version + 1,
      memo: `Save ${won}`,
      total: String(1000 + won),
      lines: [`Save ${won}`],
    });
  });

  it('a vendor keeps one save whole and refuses the other', async () => {
    const id = await createVendor(people[0]!, vendorInput('Race Vendor'));
    const { version } = await getVendor(people[0]!, id);
    const won = await race(
      people.map((ctx, i) =>
        updateVendor(ctx, id, vendorInput(`Race Vendor ${i}`, `Note ${i}`), { version }),
      ),
    );
    expect(await getVendor(people[0]!, id)).toMatchObject({
      name: `Race Vendor ${won}`,
      notes: `Note ${won}`,
    });
  });
});
