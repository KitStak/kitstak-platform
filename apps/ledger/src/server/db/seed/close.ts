/**
 * Seed step 8 (docs/ledger/SPEC.md 11, 4.10, 4.11): the month end close for the kitstak org, done
 * through the domain layer the way the owner would.
 *
 *   - Settings, Close checklist: 3 tasks of the shop's own (the owner's month pack on the 5th,
 *     finance@ checks payroll on the 3rd and files receipts on the 7th).
 *   - Every finished month before last month is closed in order: each warning ticked by the owner
 *     ("I checked this"), each task ticked done, the accrual reviewed. The month before last books
 *     the Apex example: Apex Threads earned 12,500.00 and was billed 9,000.00, so 3,500.00 is booked
 *     on its last day and reversed on the 1st.
 *   - Last month stays open and next to close, blocked by what the earlier steps left on purpose:
 *     the 3 planned unmatched bank lines, the draft bills, the expense waiting for approval and the
 *     accrual not reviewed yet. Its tasks are made and left open.
 * Checks: the closed months, the accrual entry and its reversal, the snapshot balanced, and last
 * month blocked by the bank step.
 */
import { sql } from 'drizzle-orm';
import { db } from '@/server/db';
import { withOrg } from '@/server/db/scope';
import type { DomainContext } from '@/server/domain/_shared';
import {
  closeMonth,
  closeMonthView,
  closeOverview,
  saveAccrualReview,
  setCloseTaskDone,
  tickCloseStep,
} from '@/server/domain/close';
import { closeTemplate, saveCloseTemplate } from '@/server/domain/close-template';
import { monthEnd, reversalDate } from '@/lib/calc/accrual';
import { addMonths } from '@/lib/calc/close';

export interface CloseSeedResult {
  readonly closed: readonly string[];
  readonly next: string | null;
  readonly accrualCents: string;
  readonly nextWaiting: readonly string[];
  readonly checks: Readonly<Record<string, boolean>>;
}

const B = (n: number) => BigInt(n);

async function personId(ctx: DomainContext, email: string): Promise<string | null> {
  const found = await withOrg(ctx.orgId, () =>
    db.execute<{ id: string }>(
      sql`select u.id from core."user" u join core.member m on m.user_id = u.id where m.organization_id = ${ctx.orgId}::uuid and lower(u.email) = ${email}`,
    ),
  );
  return found.rows[0]?.id ?? null;
}

export async function seedClose(owner: DomainContext, bookkeeper: DomainContext): Promise<CloseSeedResult> {
  const [ownerId, financeId] = [
    await personId(owner, 'admin@kitstak.io'),
    await personId(owner, 'finance@kitstak.io'),
  ];
  const template = await closeTemplate(owner);
  const want = [
    { title: "Send the owner the month's numbers", ownerId: ownerId ?? owner.userId, dueDay: 5 },
    {
      title: 'Check the payroll entry against the payroll report',
      ownerId: financeId ?? bookkeeper.userId,
      dueDay: 3,
    },
    { title: "File the month's receipts", ownerId: financeId ?? bookkeeper.userId, dueDay: 7 },
  ];
  for (const task of want)
    if (!template.rows.some((row) => row.title === task.title)) await saveCloseTemplate(owner, null, task);

  const apex = await withOrg(owner.orgId, () =>
    db.execute<{ id: string; name: string }>(
      sql`select id, name from core.customers where org_id = ${owner.orgId}::uuid and code = 'APX'`,
    ),
  );
  const overview = await closeOverview(owner);
  const lastMonth = addMonths(overview.today.slice(0, 7), -1);
  const accrualMonth = addMonths(lastMonth, -1);
  const closed: string[] = [];
  for (let month = overview.next; month && month < lastMonth; month = addMonths(month, 1)) {
    const view = await closeMonthView(owner, month);
    for (const step of view.steps)
      if (step.status === 'warning' && !step.ticked) await tickCloseStep(owner, month, step.key, true);
    for (const task of view.tasks)
      if (!task.doneAt)
        await setCloseTaskDone(task.ownerId === bookkeeper.userId ? bookkeeper : owner, task.id, true);
    const apexRow = apex.rows[0];
    await saveAccrualReview(owner, month, {
      rows:
        month === accrualMonth && apexRow
          ? [
              {
                customerId: apexRow.id,
                label: apexRow.name,
                earnedCents: B(1_250_000),
                billedCents: B(900_000),
              },
            ]
          : [],
      note:
        month === accrualMonth ? 'Apex kitting done on the 30th and 31st, invoiced in the next month' : null,
    });
    await closeMonth(owner, month);
    closed.push(month);
  }

  const after = await closeOverview(owner);
  const next = after.next ? await closeMonthView(owner, after.next) : null;
  const entries = await withOrg(owner.orgId, () =>
    db.execute<{ source_type: string; entry_date: string; total: string }>(
      sql`select e.source_type, e.entry_date::text, sum(l.debit_cents)::text as total from ledger.journal_entries e join ledger.journal_lines l on l.entry_id = e.id
           where e.org_id = ${owner.orgId}::uuid and e.source_type in ('accrual', 'accrual_reversal') group by e.id, e.source_type, e.entry_date order by e.entry_date`,
    ),
  );
  const accrual = entries.rows.find(
    (row) => row.source_type === 'accrual' && row.entry_date === monthEnd(accrualMonth),
  );
  const reversal = entries.rows.find(
    (row) => row.source_type === 'accrual_reversal' && row.entry_date === reversalDate(accrualMonth),
  );
  const lastClosed = closed.length > 0 ? await closeMonthView(owner, closed[closed.length - 1]!) : null;
  const waiting = next?.readiness.waitingSteps ?? [];
  return {
    closed,
    next: after.next,
    accrualCents: accrual?.total ?? '0',
    nextWaiting: waiting,
    checks: {
      monthsClosedInOrder:
        closed.length > 0 &&
        closed.every((month, index) => index === 0 || month === addMonths(closed[index - 1]!, 1)),
      lastMonthIsNext: after.next === lastMonth,
      accrualBooked: accrual?.total === '350000',
      accrualReversed: reversal?.total === '350000',
      snapshotBalanced: Boolean(
        lastClosed?.snapshot?.trialBalance.balanced && lastClosed.snapshot.balanceSheet.balanced,
      ),
      lastMonthBlockedByBank: waiting.includes('bank_matched'),
      lastMonthHasTasks: (next?.tasks.length ?? 0) === want.length,
    },
  };
}
