/**
 * Phase 5 on the real database (docs/ledger/SPEC.md 13, "5. Expenses"), as the plain role with the
 * guard on. Throwaway orgs; the org cascade removes them at the end.
 *
 * Proves the definition of done:
 *   - a submitter sees only their own expenses and receipts: the list (every tab), the detail, the
 *     receipt list and the file download through the domain, and `GET /api/v1/expenses` and
 *     `GET /api/v1/expenses/[ref]` through the route handlers;
 *   - reimbursement payouts post (Dr Owed to people; Cr the bank) and clear Owed to people: two
 *     people's approved expenses paid in one payment bring account 2350 back to zero; voiding the
 *     payment owes them again.
 * And the rest of 4.8: the receipt rule at its edge, card expenses posting to the card, split lines
 * that must add up, separate approval, send back and send again, take back, void, the approver's
 * queue, a Pulse job that is not this workspace's.
 */
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import type { LedgerContext } from '@/server/session';

let apiAs: LedgerContext | null = null;
vi.mock('@/server/session', async (original) => ({
  ...(await original<typeof import('@/server/session')>()),
  getApiContext: async () => apiAs,
  requireActionContext: async () => apiAs,
}));

// The test has no Next request lifecycle. Keep the real action, plan, permission and posting checks.
vi.mock('next/cache', () => ({ revalidatePath: vi.fn() }));
vi.mock('next/server', async (original) => ({
  ...(await original<typeof import('next/server')>()),
  after: vi.fn(),
}));

import { approveExpenseAction } from '@/server/actions/expenses';
import { GET as listRoute } from '@/app/api/v1/expenses/route';
import { GET as detailRoute } from '@/app/api/v1/expenses/[ref]/route';
import { dbGuardStatus } from '@/server/db/system';
import { ensureLedgerSetup } from '@/server/domain/setup';
import {
  createExpense,
  deleteExpenseDraft,
  submitExpense,
  updateExpense,
  withdrawExpense,
  type ExpenseInput,
} from '@/server/domain/expenses';
import { approveExpense, rejectExpense, voidExpense } from '@/server/domain/expense-approval';
import { payReimbursements, voidReimbursementPayment } from '@/server/domain/reimbursements';
import {
  expensesHome,
  expensesWaitingCount,
  getExpenseDetail,
  listExpenses,
  payBackData,
} from '@/server/domain/expense-reads';
import { listExpenseFiles, readAttachment, uploadExpenseFile } from '@/server/domain/attachments';
import { isDomainError } from '@/server/errors';
import { addDays, todayInZone } from '@/lib/dates';
import type { LedgerRole } from '@/lib/permissions';
import type { DomainContext } from './_shared';
import { createTestOrg, databaseReady, type TestOrg } from '@/test/db';

const ready = (await databaseReady()) && (await dbGuardStatus()).ready;
const B = (n: number | string) => BigInt(n);
const today = todayInZone('UTC');

/** A tiny real PNG header is enough for the type sniff. */
const PNG = new Uint8Array([
  0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13, 0x49, 0x48, 0x44, 0x52,
]);

async function failure(
  promise: Promise<unknown>,
): Promise<{ code: string; message: string; fields?: Readonly<Record<string, string>> } | null> {
  try {
    await promise;
    return null;
  } catch (error) {
    if (isDomainError(error)) return { code: error.code, message: error.message, fields: error.fields };
    throw error;
  }
}

interface World {
  org: TestOrg;
  owner: DomainContext;
  roles: Record<'bookkeeper' | 'approver' | 'submitter' | 'submitter2' | 'viewer', DomainContext>;
  account: Record<string, string>;
}

async function makeWorld(label: string, extra: { approver?: boolean } = {}): Promise<World> {
  const org = await createTestOrg(label);
  const owner = await org.member('owner', 'Expense Owner');
  await ensureLedgerSetup(org.orgId);
  await org.query(`update ledger.settings set timezone = 'UTC' where org_id = $1`, [org.orgId]);
  const want: [keyof World['roles'], LedgerRole][] = [
    ['bookkeeper', 'bookkeeper'],
    ['submitter', 'submitter'],
    ['submitter2', 'submitter'],
    ['viewer', 'viewer'],
  ];
  if (extra.approver !== false) want.push(['approver', 'approver']);
  const roles = {} as World['roles'];
  for (const [key, role] of want) {
    const ctx = await org.member('member', `Expense ${key}`);
    await org.query('insert into ledger.member_roles (org_id, user_id, role) values ($1, $2, $3)', [
      org.orgId,
      ctx.userId,
      role,
    ]);
    roles[key] = ctx;
  }
  const account: Record<string, string> = {};
  for (const row of await org.query<{ id: string; number: string }>(
    `select id, number from ledger.accounts where org_id = $1`,
    [org.orgId],
  ))
    account[row.number] = row.id;
  return { org, owner, roles, account };
}

const reimbursement = (w: World, cents: number, extra: Partial<ExpenseInput> = {}): ExpenseInput => ({
  kind: 'reimbursement',
  spentOn: addDays(today, -3),
  merchant: 'Home Depot',
  paidFromAccountId: null,
  amountCents: B(cents),
  memo: null,
  lines: [{ accountId: w.account['5200']!, amountCents: B(cents) }],
  ...extra,
});

async function receipt(ctx: DomainContext, expenseId: string | null) {
  return uploadExpenseFile(ctx, { expenseId, name: 'receipt.png', contentType: 'image/png', bytes: PNG });
}

async function entryLines(w: World, sourceType: string, sourceId: string) {
  return w.org.query<{ number: string; debit: string; credit: string }>(
    `select a.number, l.debit_cents::text as debit, l.credit_cents::text as credit from ledger.journal_lines l
       join ledger.journal_entries e on e.id = l.entry_id join ledger.accounts a on a.id = l.account_id
      where e.org_id = $1 and e.source_type = $2 and e.source_id = $3 order by e.posting_seq, l.line_no`,
    [w.org.orgId, sourceType, sourceId],
  );
}

async function owedToPeople(w: World): Promise<bigint> {
  const [row] = await w.org.query<{ net: string }>(
    `select coalesce(sum(l.credit_cents - l.debit_cents), 0)::text as net from ledger.journal_lines l join ledger.accounts a on a.id = l.account_id where l.org_id = $1 and a.number = '2350'`,
    [w.org.orgId],
  );
  return B(row!.net);
}

function contextOf(w: World, ctx: DomainContext): LedgerContext {
  return {
    session: null,
    user: { id: ctx.userId, name: ctx.userName, email: `${ctx.userId}@ledger-test.example`, image: null },
    org: {
      id: w.org.orgId,
      name: 'Test',
      slug: w.org.slug,
      logo: null,
      role: ctx.orgRole,
      roleString: ctx.orgRole,
    },
    orgRole: ctx.orgRole,
    orgs: [],
  };
}

describe.skipIf(!ready)('expenses on the database', () => {
  let w: World;

  beforeAll(async () => {
    w = await makeWorld('expenses');
  });
  afterAll(async () => w?.org.destroy());

  it('a submitter sees only their own expenses and receipts, in the domain and through the API', async () => {
    const mineFile = await receipt(w.roles.submitter, null);
    const mine = await createExpense(
      w.roles.submitter,
      { ...reimbursement(w, 8640), attachmentIds: [mineFile.id] },
      { submit: { approverId: w.roles.approver.userId } },
    );
    const otherFile = await receipt(w.roles.submitter2, null);
    const other = await createExpense(
      w.roles.submitter2,
      { ...reimbursement(w, 4215, { merchant: 'Uline' }), attachmentIds: [otherFile.id] },
      { submit: { approverId: w.roles.approver.userId } },
    );
    const otherDraft = await createExpense(
      w.roles.submitter2,
      reimbursement(w, 999, { merchant: 'Parking' }),
    );

    for (const tab of ['mine', 'waiting', 'to_pay_back', 'all'] as const) {
      const list = await listExpenses(w.roles.submitter, { tab });
      expect(list.tabs).toEqual(['mine']);
      expect(list.rows.map((row) => row.id)).toEqual([mine.id]);
      expect(list.counts.all).toBe(1);
    }
    expect(await getExpenseDetail(w.roles.submitter, mine.number)).not.toBeNull();
    expect(await getExpenseDetail(w.roles.submitter, other.number)).toBeNull();
    expect(await getExpenseDetail(w.roles.submitter, other.id)).toBeNull();
    expect((await listExpenseFiles(w.roles.submitter, mine.id)).map((file) => file.id)).toEqual([
      mineFile.id,
    ]);
    expect(await listExpenseFiles(w.roles.submitter, other.id)).toEqual([]);
    expect((await readAttachment(w.roles.submitter, mineFile.id)).contentType).toBe('image/png');
    expect((await failure(readAttachment(w.roles.submitter, otherFile.id)))?.code).toBe('NOT_FOUND');

    // The approver sees both submitted ones (sent to them) but not the other person's draft.
    const queue = await listExpenses(w.roles.approver, { tab: 'all' });
    expect(queue.tabs).toEqual(['mine', 'waiting']);
    expect(
      (await listExpenses(w.roles.approver, { tab: 'waiting' })).rows.map((row) => row.id).sort(),
    ).toEqual([mine.id, other.id].sort());
    expect(await getExpenseDetail(w.roles.approver, otherDraft.id)).toBeNull();
    expect((await readAttachment(w.roles.approver, otherFile.id)).name).toBe('receipt.png');
    // The bookkeeper (ap:read) sees everything.
    expect((await listExpenses(w.roles.bookkeeper, { tab: 'all' })).rows.length).toBe(3);

    // Through the route handlers, as the submitter.
    apiAs = contextOf(w, w.roles.submitter);
    const listed = await listRoute(new Request('http://localhost:3700/api/v1/expenses?tab=all'), {
      params: Promise.resolve({}),
    });
    expect(listed.status).toBe(200);
    const body = (await listed.json()) as { data: { rows: { id: string }[]; tabs: string[] } };
    expect(body.data.rows.map((row) => row.id)).toEqual([mine.id]);
    expect(JSON.stringify(body)).not.toContain('Uline');
    const own = await detailRoute(new Request(`http://localhost:3700/api/v1/expenses/${mine.number}`), {
      params: Promise.resolve({ ref: mine.number }),
    });
    expect(own.status).toBe(200);
    const theirs = await detailRoute(new Request(`http://localhost:3700/api/v1/expenses/${other.number}`), {
      params: Promise.resolve({ ref: other.number }),
    });
    expect(theirs.status).toBe(404);
    expect(JSON.stringify(await theirs.json())).not.toContain('4215');
    apiAs = null;

    // A submitter never changes someone else's expense: it looks like it is not there.
    expect((await failure(deleteExpenseDraft(w.roles.submitter, otherDraft.id)))?.code).toBe('NOT_FOUND');
    expect(
      (await failure(submitExpense(w.roles.submitter, otherDraft.id, w.roles.approver.userId)))?.code,
    ).toBe('NOT_FOUND');
    await deleteExpenseDraft(w.roles.submitter2, otherDraft.id);
  });

  it('needs a receipt from $25.00 up, and not below', async () => {
    const big = await createExpense(w.roles.submitter, reimbursement(w, 2500));
    const refused = await failure(submitExpense(w.roles.submitter, big.id, w.roles.approver.userId));
    expect(refused?.code).toBe('VALIDATION');
    expect(refused?.message).toContain('A receipt is needed for $25.00 or more.');
    expect(refused?.fields?.receipt).toBeTruthy();
    await receipt(w.roles.submitter, big.id);
    await submitExpense(w.roles.submitter, big.id, w.roles.approver.userId);
    const small = await createExpense(
      w.roles.submitter,
      reimbursement(w, 2499, { merchant: 'City parking' }),
      { submit: { approverId: w.roles.approver.userId } },
    );
    expect(small.status).toBe('submitted');
    await rejectExpense(w.roles.approver, big.id, 'Duplicate of an earlier one');
    await rejectExpense(w.roles.approver, small.id, 'Parking is on the company account');
  });

  it('a card expense posts to the card when approved; split lines must add up to the receipt', async () => {
    const off = await failure(
      createExpense(w.roles.bookkeeper, {
        kind: 'card',
        spentOn: addDays(today, -2),
        merchant: 'Shell',
        paidFromAccountId: w.account['2100']!,
        amountCents: B(8640),
        memo: null,
        lines: [
          { accountId: w.account['6700']!, amountCents: B(4320) },
          { accountId: w.account['5200']!, amountCents: B(4000) },
        ],
      }),
    );
    expect(off?.code).toBe('VALIDATION');
    expect(off?.message).toBe('The lines add up to $83.20, but the receipt says $86.40. Make them match.');
    const card = await createExpense(
      w.roles.bookkeeper,
      {
        kind: 'card',
        spentOn: addDays(today, -2),
        merchant: 'Shell',
        paidFromAccountId: w.account['2100']!,
        amountCents: B(8640),
        memo: null,
        lines: [
          { accountId: w.account['6700']!, amountCents: B(4320) },
          { accountId: w.account['5200']!, amountCents: B(4320) },
        ],
        attachmentIds: [(await receipt(w.roles.bookkeeper, null)).id],
      },
      { submit: { approverId: w.roles.approver.userId } },
    );
    expect(card.number).toMatch(/^EXP-\d+$/);
    expect(await entryLines(w, 'expense', card.id)).toEqual([]);
    expect(await expensesWaitingCount(w.roles.approver, true)).toBeGreaterThan(0);
    await approveExpense(w.roles.approver, card.id);
    expect(await entryLines(w, 'expense', card.id)).toEqual([
      { number: '6700', debit: '4320', credit: '0' },
      { number: '5200', debit: '4320', credit: '0' },
      { number: '2100', debit: '0', credit: '8640' },
    ]);
    // A card expense is done: there is nothing to pay back.
    const refused = await failure(
      payReimbursements(w.roles.bookkeeper, {
        expenseIds: [card.id],
        paidOn: today,
        accountId: w.account['1000']!,
        method: 'ach',
        reference: null,
        memo: null,
      }),
    );
    expect(refused?.code).toBe('CONFLICT');
    // Void reverses it on its own date.
    await voidExpense(w.roles.bookkeeper, card.id, 'Charged twice by the station');
    const lines = await entryLines(w, 'expense', card.id);
    expect(lines.length).toBe(6);
    expect(lines.reduce((sum, line) => sum + B(line.debit) - B(line.credit), B(0))).toBe(B(0));
  });

  it('reimbursement payouts post and clear Owed to people; voiding the payment owes them again', async () => {
    const start = await owedToPeople(w);
    const a = await createExpense(
      w.roles.submitter,
      { ...reimbursement(w, 8640), attachmentIds: [(await receipt(w.roles.submitter, null)).id] },
      { submit: { approverId: w.roles.approver.userId } },
    );
    const b = await createExpense(
      w.roles.submitter2,
      reimbursement(w, 1450, { merchant: 'Parking garage' }),
      { submit: { approverId: w.roles.approver.userId } },
    );
    await approveExpense(w.roles.approver, a.id);
    await approveExpense(w.roles.approver, b.id);
    expect(await entryLines(w, 'reimbursement', a.id)).toEqual([
      { number: '5200', debit: '8640', credit: '0' },
      { number: '2350', debit: '0', credit: '8640' },
    ]);
    expect((await owedToPeople(w)) - start).toBe(B(10090));
    const data = await payBackData(w.roles.bookkeeper);
    expect(data.expenses.map((row) => row.id).sort()).toEqual([a.id, b.id].sort());
    expect(B(data.owedToPeopleCents) - start).toBe(B(10090));
    const home = await expensesHome(w.roles.bookkeeper);
    expect(home?.toPayBackCents).toBe(String(B(10090) + start));
    // Submitters never pay.
    expect(
      (
        await failure(
          payReimbursements(w.roles.submitter, {
            expenseIds: [a.id],
            paidOn: today,
            accountId: w.account['1000']!,
            method: 'ach',
            reference: null,
            memo: null,
          }),
        )
      )?.code,
    ).toBe('FORBIDDEN');

    const paid = await payReimbursements(w.roles.bookkeeper, {
      expenseIds: [a.id, b.id],
      paidOn: today,
      accountId: w.account['1000']!,
      method: 'ach',
      reference: 'ACH 5521',
      memo: null,
    });
    expect(paid).toMatchObject({ number: 'RP-1001', amountCents: '10090', count: 2 });
    expect(await entryLines(w, 'reimbursement_payment', paid.id)).toEqual([
      { number: '2350', debit: '10090', credit: '0' },
      { number: '1000', debit: '0', credit: '10090' },
    ]);
    expect(await owedToPeople(w)).toBe(start);
    expect((await getExpenseDetail(w.roles.submitter, a.id))?.status).toBe('paid');
    expect((await getExpenseDetail(w.roles.submitter, a.id))?.payment?.number).toBe('RP-1001');
    // Paying the same expense twice is refused.
    expect(
      (
        await failure(
          payReimbursements(w.roles.bookkeeper, {
            expenseIds: [a.id],
            paidOn: today,
            accountId: w.account['1000']!,
            method: 'ach',
            reference: null,
            memo: null,
          }),
        )
      )?.code,
    ).toBe('CONFLICT');

    await voidReimbursementPayment(w.roles.bookkeeper, paid.id, 'Recorded on the wrong day');
    expect((await owedToPeople(w)) - start).toBe(B(10090));
    expect((await getExpenseDetail(w.roles.bookkeeper, b.id))?.status).toBe('approved');
    const again = await payReimbursements(w.roles.bookkeeper, {
      expenseIds: [a.id, b.id],
      paidOn: today,
      accountId: w.account['1000']!,
      method: 'check',
      reference: '1042',
      memo: null,
    });
    expect(again.number).toBe('RP-1002');
    expect(await owedToPeople(w)).toBe(start);
    // A paid expense cannot be voided before its payment.
    expect((await failure(voidExpense(w.roles.bookkeeper, a.id, 'nope')))?.code).toBe('CONFLICT');
  });

  it('nobody approves their own expense when two or more can approve; send back, change and send again; take back', async () => {
    const own = await createExpense(
      w.roles.approver,
      reimbursement(w, 1200, { merchant: 'Coffee for the crew' }),
    );
    expect((await failure(submitExpense(w.roles.approver, own.id, w.roles.approver.userId)))?.message).toBe(
      'Nobody approves their own expense here. Pick someone else.',
    );
    await submitExpense(w.roles.approver, own.id, w.owner.userId);
    expect((await failure(approveExpense(w.roles.approver, own.id)))?.code).toBe('FORBIDDEN');
    await rejectExpense(w.owner, own.id, 'Which job was it for?');
    const sentBack = await getExpenseDetail(w.roles.approver, own.id);
    expect(sentBack?.status).toBe('rejected');
    expect(sentBack?.approval.rejected?.note).toBe('Which job was it for?');
    expect((await expensesHome(w.roles.approver))?.sentBackToMe).toBeGreaterThan(0);
    await updateExpense(
      w.roles.approver,
      own.id,
      reimbursement(w, 1200, { merchant: 'Coffee for the crew', memo: 'For the Harbor Roast kit run' }),
      sentBack!.version,
      { submit: { approverId: w.owner.userId } },
    );
    expect((await getExpenseDetail(w.owner, own.id))?.status).toBe('submitted');
    await withdrawExpense(w.roles.approver, own.id);
    expect((await getExpenseDetail(w.owner, own.id))?.status).toBe('draft');
    expect((await failure(approveExpense(w.owner, own.id)))?.code).toBe('CONFLICT');
  });

  it('refuses a Pulse job that is not this workspace own, and a category that is not a cost', async () => {
    const job = await failure(
      createExpense(
        w.roles.submitter,
        reimbursement(w, 500, {
          lines: [
            {
              accountId: w.account['5200']!,
              amountCents: B(500),
              pulseJobId: '00000000-0000-4000-8000-000000000001',
            },
          ],
        }),
      ),
    );
    expect(job?.code).toBe('VALIDATION');
    const bank = await failure(
      createExpense(
        w.roles.submitter,
        reimbursement(w, 500, { lines: [{ accountId: w.account['1000']!, amountCents: B(500) }] }),
      ),
    );
    expect(bank?.code).toBe('VALIDATION');
    const future = await failure(
      createExpense(w.roles.submitter, reimbursement(w, 500, { spentOn: addDays(today, 3) })),
    );
    expect(future?.fields?.spentOn).toBeTruthy();
  });
});

describe.skipIf(!ready)('T-08 Ledger approval availability and writes', () => {
  it.each(['legacy', 'core'])(
    '%s detail agrees with the action before submission, by role and after posting',
    async (reader) => {
      const world = await makeWorld('expense-action');
      try {
        const { owner, roles, org } = world;
        if (reader === 'core') {
          await org.query(
            `insert into core.member_roles(org_id, user_id, app, template) values
            ($1, $2, 'ledger', 'ledger.owner'),
            ($1, $3, 'ledger', 'ledger.submitter'),
            ($1, $4, 'ledger', 'ledger.approver') on conflict do nothing`,
            [org.orgId, owner.userId, roles.submitter.userId, roles.approver.userId],
          );
        }
        vi.stubEnv('KITSTAK_CORE_ROLE_APPS', reader === 'core' ? 'ledger' : '');
        const { id } = await createExpense(roles.submitter, reimbursement(world, 1250));
        const check = async (
          actor: DomainContext,
          status: string,
          denial: 'CONFLICT' | 'FORBIDDEN' | null,
        ) => {
          const detail = await getExpenseDetail(actor, id);
          expect(detail?.status).toBe(status);
          expect(detail?.approval.cannotApprove).toEqual(denial ? expect.any(String) : null);
          apiAs = contextOf(world, actor);
          const result = await approveExpenseAction({ id });
          if (denial) expect(result).toMatchObject({ ok: false, error: { code: denial } });
          else expect(result).toMatchObject({ ok: true, data: { entryNumber: expect.any(String) } });
        };

        await check(owner, 'draft', 'CONFLICT');
        await submitExpense(roles.submitter, id, roles.approver.userId);
        await check(roles.submitter, 'submitted', 'FORBIDDEN');
        expect(await owedToPeople(world)).toBe(B(0));
        await check(roles.approver, 'submitted', null);
        expect(await owedToPeople(world)).toBe(B(1250));
        await check(roles.approver, 'approved', 'CONFLICT');
        expect(await owedToPeople(world)).toBe(B(1250));
      } finally {
        apiAs = null;
        vi.unstubAllEnvs();
        await world.org.destroy();
      }
    },
  );
});

describe.skipIf(!ready)('expenses with one approver', () => {
  let w: World;
  beforeAll(async () => {
    w = await makeWorld('expenses-one', { approver: false });
    // Only the owner can approve: owner, admin, bookkeeper and approver all hold expense:approve, so leave just the owner and the bookkeeper off.
    await w.org.query(`update ledger.member_roles set role = 'viewer' where org_id = $1 and user_id = $2`, [
      w.org.orgId,
      w.roles.bookkeeper.userId,
    ]);
  });
  afterAll(async () => w?.org.destroy());

  it('the only approver may approve their own', async () => {
    const own = await createExpense(w.owner, reimbursement(w, 1800, { merchant: 'Tape' }), {
      submit: { approverId: w.owner.userId },
    });
    await approveExpense(w.owner, own.id);
    expect((await getExpenseDetail(w.owner, own.id))?.status).toBe('approved');
  });
});

/** CR-4 (F-127): a view only Pulse keeps the job tags an expense has; a new or changed tag needs full access. */
describe.skipIf(!ready)('expense job tags with Pulse view only (CR-4, F-127)', () => {
  let w: World;
  let pulseHere = false;
  const jobs: string[] = [];

  /** Pulse's entitlement row: none is locked, a trial that ended yesterday is view only, an active plan is full. */
  const setPulse = async (level: 'locked' | 'view_only' | 'full') => {
    await w.org.query(`delete from core.entitlements where org_id = $1 and module = 'pulse'`, [w.org.orgId]);
    if (level !== 'locked')
      await w.org.query(
        `insert into core.entitlements (org_id, module, status, source, current_period_end)
         values ($1, 'pulse', $2, $3, case when $2 = 'trialing' then now() - interval '1 day' end)`,
        [
          w.org.orgId,
          level === 'view_only' ? 'trialing' : 'active',
          level === 'view_only' ? 'trial' : 'manual',
        ],
      );
    const { clearEntitlementsCache } = await import('@kitstak/entitlements');
    clearEntitlementsCache();
  };
  const tagged = (jobId: string) =>
    reimbursement(w, 900, {
      merchant: 'Lumber yard',
      lines: [{ accountId: w.account['5200']!, amountCents: B(900), pulseJobId: jobId }],
    });
  const versionOf = async (id: string) =>
    Number(
      (await w.org.query<{ version: number }>('select version from ledger.expenses where id = $1', [id]))[0]!
        .version,
    );
  const tagsOf = async (id: string) =>
    (
      await w.org.query<{ id: string }>(
        'select pulse_job_id::text as id from ledger.expense_lines where expense_id = $1 order by position',
        [id],
      )
    ).map((row) => row.id);

  beforeAll(async () => {
    w = await makeWorld('expenses-pulse-view-only');
    const [row] = await w.org.query<{ ok: boolean }>("select to_regclass('pulse.jobs') is not null as ok");
    pulseHere = row?.ok === true;
    if (!pulseHere) return;
    const [client] = await w.org.query<{ id: string }>(
      `insert into pulse.clients (org_id, code, name) values ($1, 'ACME', 'Acme') returning id`,
      [w.org.orgId],
    );
    const [type] = await w.org.query<{ id: string }>(
      `insert into pulse.job_types (org_id, code, name) values ($1, 'KIT', 'Kitting') returning id`,
      [w.org.orgId],
    );
    const [site] = await w.org.query<{ id: string }>(
      `insert into pulse.sites (org_id, code, name, timezone) values ($1, 'MAIN', 'Main', 'UTC') returning id`,
      [w.org.orgId],
    );
    for (const n of ['J-1', 'J-2', 'J-3']) {
      const [job] = await w.org.query<{ id: string }>(
        `insert into pulse.jobs (org_id, number, name, client_id, job_type_id, site_id, status)
         values ($1, $2, $3, $4, $5, $6, 'active') returning id`,
        [w.org.orgId, n, `Job ${n}`, client!.id, type!.id, site!.id],
      );
      jobs.push(job!.id);
    }
    vi.stubEnv('ENTITLEMENTS_DEV_ALLOW_ALL', '0');
  }, 120_000);
  afterAll(async () => {
    vi.stubEnv('ENTITLEMENTS_DEV_ALLOW_ALL', '1');
    const { clearEntitlementsCache } = await import('@kitstak/entitlements');
    clearEntitlementsCache();
    await w?.org.destroy();
  });

  it('keeps the job an expense already has, and refuses a new or changed job', async (test) => {
    if (!pulseHere) test.skip();
    await setPulse('full');
    const saved = await createExpense(w.roles.submitter, tagged(jobs[0]!));
    await setPulse('view_only');
    const fresh = await failure(createExpense(w.roles.submitter, tagged(jobs[1]!)));
    expect(fresh).toMatchObject({ code: 'VALIDATION', message: expect.stringMatching(/view only/) });
    const changed = await failure(
      updateExpense(w.roles.submitter, saved.id, tagged(jobs[1]!), await versionOf(saved.id)),
    );
    expect(changed).toMatchObject({ code: 'VALIDATION', message: expect.stringMatching(/view only/) });
    expect(await tagsOf(saved.id)).toEqual([jobs[0]]);
    await updateExpense(
      w.roles.submitter,
      saved.id,
      { ...tagged(jobs[0]!), merchant: 'Lumber yard north' },
      await versionOf(saved.id),
    );
    expect(await tagsOf(saved.id)).toEqual([jobs[0]]);
    // The same job sent in upper case is still the job it had.
    await updateExpense(
      w.roles.submitter,
      saved.id,
      tagged(jobs[0]!.toUpperCase()),
      await versionOf(saved.id),
    );
    expect(await tagsOf(saved.id)).toEqual([jobs[0]]);
    const untagged = await createExpense(w.roles.submitter, reimbursement(w, 400));
    expect(await tagsOf(untagged.id)).toEqual([null]);
  });

  it('refuses any job tag while Pulse is locked', async (test) => {
    if (!pulseHere) test.skip();
    await setPulse('full');
    const saved = await createExpense(w.roles.submitter, tagged(jobs[0]!));
    await setPulse('locked');
    expect((await failure(createExpense(w.roles.submitter, tagged(jobs[1]!))))?.code).toBe('VALIDATION');
    expect(
      (await failure(updateExpense(w.roles.submitter, saved.id, tagged(jobs[0]!), await versionOf(saved.id))))
        ?.code,
    ).toBe('VALIDATION');
  });

  it('saves a new or changed job with Pulse at full access', async (test) => {
    if (!pulseHere) test.skip();
    await setPulse('full');
    const saved = await createExpense(w.roles.submitter, tagged(jobs[1]!));
    expect(await tagsOf(saved.id)).toEqual([jobs[1]]);
    await updateExpense(w.roles.submitter, saved.id, tagged(jobs[2]!), await versionOf(saved.id));
    expect(await tagsOf(saved.id)).toEqual([jobs[2]]);
  });
});
