/**
 * DYN-19 for Ledger, on the database: what a bill's page hands to the browser, per role. Only the signed
 * in person is stubbed. The role, the read and the page are the real ones, and the test looks through
 * everything the page returns for the record's own values.
 */
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { dbGuardStatus } from '@/server/db/system';
import type { DomainContext } from '@/server/domain/_shared';
import { createBill } from '@/server/domain/bills';
import { ensureLedgerSetup } from '@/server/domain/setup';
import { createVendor } from '@/server/domain/vendors';
import { createTestOrg, databaseReady, type TestOrg } from '@/test/db';
import { sentBy, signedIn } from '@/test/pages';

const request = vi.hoisted(() => ({ context: null as unknown }));
vi.mock('@/server/session', async (original) => ({
  ...(await original<typeof import('@/server/session')>()),
  requirePageContext: async () => request.context,
}));

const ready = (await databaseReady()) && (await dbGuardStatus()).ready;
const SECRET = { vendor: 'Halvorsen Freight', memo: 'Rush pallets', ref: 'HF-90210', amount: '7654321' };

describe.skipIf(!ready)('Ledger bill page by role (DYN-19)', { timeout: 60_000 }, () => {
  let org: TestOrg;
  let number: string;
  const people = {} as Record<
    'owner' | 'bookkeeper' | 'approver' | 'otherApprover' | 'submitter' | 'none',
    DomainContext
  >;

  beforeAll(async () => {
    org = await createTestOrg('ledger-role-pages');
    people.owner = await org.member('owner', 'Olive Owner');
    await ensureLedgerSetup(org.orgId);
    const roles = {
      bookkeeper: 'bookkeeper',
      approver: 'approver',
      otherApprover: 'approver',
      submitter: 'submitter',
    };
    for (const [who, role] of Object.entries(roles) as [keyof typeof roles, string][]) {
      people[who] = await org.member('member', `Test ${who}`);
      await org.query('insert into ledger.member_roles (org_id, user_id, role) values ($1, $2, $3)', [
        org.orgId,
        people[who].userId,
        role,
      ]);
    }
    people.none = await org.member('member', 'No role');
    const [account] = await org.query<{ id: string }>(
      `select id from ledger.accounts where org_id = $1 and number = '5200'`,
      [org.orgId],
    );
    const vendorId = await createVendor(people.owner, {
      name: SECRET.vendor,
      kinds: ['supplier'],
      email: null,
      phone: null,
      address: null,
      notes: null,
      termsId: null,
      defaultAccountId: account!.id,
      tracks1099: false,
      w9OnFile: false,
    });
    const bill = await createBill(
      people.bookkeeper,
      {
        kind: 'bill',
        vendorId,
        vendorRef: SECRET.ref,
        billDate: '2026-11-03',
        dueDate: null,
        termsId: null,
        memo: SECRET.memo,
        lines: [
          {
            description: 'Pallets',
            accountId: account!.id,
            quantity: null,
            unitPrice: null,
            amountCents: BigInt(SECRET.amount),
          },
        ],
      },
      { submit: { approverId: people.approver.userId } },
    );
    number = bill.number;
  }, 120_000);
  afterAll(async () => {
    await org?.destroy();
  });

  const open = async (who: DomainContext, edit = false) => {
    request.context = signedIn(who);
    const { BillPage } = await import('./bills/bill-page');
    return sentBy(BillPage({ refValue: number, edit }));
  };

  it.each(['owner', 'bookkeeper', 'approver'] as const)('opens the bill for the %s', async (who) => {
    const sent = await open(people[who]);
    for (const value of Object.values(SECRET)) expect(sent.text).toContain(value);
  });

  it('answers an approver the bill was not sent to with not found', async () => {
    await expect(open(people.otherApprover)).rejects.toMatchObject({
      digest: 'NEXT_HTTP_ERROR_FALLBACK;404',
    });
  });

  it.each(['submitter', 'none'] as const)(
    'shows the no access screen to a person with role %s',
    async (who) => {
      for (const edit of [false, true]) {
        const sent = await open(people[who], edit);
        expect(sent.screen).toBe('PageBlocked');
        for (const value of Object.values(SECRET)) expect(sent.text).not.toContain(value);
      }
    },
  );
});
