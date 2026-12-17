/**
 * What KitStak Ledger reads from Pulse and the one place Ledger writes into it (docs/ledger/SPEC.md 9.4).
 *
 *   getReadyToBill      jobs with work done and not on an invoice yet, by customer (Ledger "From Pulse")
 *   getEarnedBilled     earned and billed per job through a date, for the month end accrual (SPEC 4.10)
 *   getCloseReadiness   Pulse's side of Ledger's close checklist for one month
 *   getRepeatingCostMonths  months and categories Pulse's own repeating costs already counted (F-130)
 *   lockMonthForLedger  closes the Pulse month inside Ledger's own transaction
 *   reopenMonthForLedger  opens it again, with the reason, inside Ledger's transaction
 *
 * Reads are system reads (Ledger checks its own rights first) and never throw: no Pulse answers
 * null. The two writes run on the caller's transaction and DO throw on a database error, so a
 * failure in Pulse rolls back Ledger's close and a failure in Ledger rolls back Pulse's lock. With
 * no Pulse installed they answer `{ done: false, reason: 'not_installed' }` and change nothing.
 */
import { sql } from 'drizzle-orm';
import { isUuid, pulseAvailability, query, queryOne, toCount, type BridgeExecutor } from './executor';

const MONTH = /^\d{4}-\d{2}$/;
const ISO_DATE = /^\d{4}-\d{2}-\d{2}$/;

const firstOf = (month: string): string => `${month}-01`;

/** A program must still bill to this workspace's own job when Ledger tags a new invoice. */
export async function canTagProgramJob(
  db: BridgeExecutor,
  orgId: string,
  programId: string,
  jobId: string,
): Promise<boolean> {
  if (!isUuid(orgId) || !isUuid(programId) || !isUuid(jobId)) return false;
  try {
    if (!(await pulseAvailability(db)).installed) return false;
    const job = await queryOne<{ id: string }>(
      db,
      sql`select j.id from pulse.jobs j
            join core.record_links l on l.org_id = j.org_id and l.to_uuid = j.id
           where j.org_id = ${orgId}::uuid and j.id = ${jobId}::uuid
             and j.deleted_at is null and j.archived_at is null
             and l.from_type = 'pm_program' and l.from_uuid = ${programId}::uuid
             and l.to_type = 'pulse_job' and l.relation = 'bills_to'`,
    );
    return Boolean(job);
  } catch {
    return false;
  }
}

export interface PulseReadyToBillRow {
  readonly jobId: string;
  readonly jobNumber: string;
  readonly jobName: string;
  readonly status: string;
  readonly poNumber: string | null;
  readonly coreCustomerId: string | null;
  readonly clientName: string | null;
  readonly earnedCents: string;
  readonly billedCents: string;
  readonly notBilledCents: string;
  /** The program this job bills through (`core.record_links` bills_to): invoice it from the program. */
  readonly billsThroughProgram: { readonly id: string; readonly name: string } | null;
}

export async function getReadyToBill(
  db: BridgeExecutor,
  orgId: string,
  filter: { readonly coreCustomerId?: string | null } = {},
): Promise<readonly PulseReadyToBillRow[] | null> {
  if (!isUuid(orgId)) return null;
  if (filter.coreCustomerId && !isUuid(filter.coreCustomerId)) return [];
  try {
    const availability = await pulseAvailability(db);
    if (!availability.installed) return null;
    const links =
      (
        await queryOne<{ ok: boolean }>(
          db,
          sql`select to_regclass('core.record_links') is not null and to_regclass('pm.projects') is not null as ok`,
        )
      )?.ok === true;
    const rows = await query<{
      job_id: string;
      number: string;
      name: string;
      status: string;
      po_number: string | null;
      core_customer_id: string | null;
      client_name: string | null;
      earned: string;
      billed: string;
      program_id: string | null;
      program_name: string | null;
    }>(
      db,
      sql`select j.id::text as job_id, j.number, j.name, j.status, j.po_number, c.core_customer_id::text as core_customer_id, c.name as client_name,
                 (coalesce(s.revenue_cents, 0))::text as earned, (coalesce(s.billed_cents, 0))::text as billed,
                 ${links ? sql`pl.from_uuid` : sql`null::text`} as program_id, ${links ? sql`pp.name` : sql`null::text`} as program_name
            from pulse.jobs j
            join pulse.job_stats s on s.org_id = j.org_id and s.job_id = j.id
            left join pulse.clients c on c.org_id = j.org_id and c.id = j.client_id
            ${
              links
                ? sql`left join lateral (select l.from_uuid from core.record_links l where l.org_id = j.org_id and l.from_type = 'pm_program'
                                           and l.to_type = 'pulse_job' and l.to_uuid = j.id and l.relation = 'bills_to' order by l.created_at limit 1) pl on true
                      left join pm.projects pp on pp.org_id = j.org_id and pp.id = pl.from_uuid`
                : sql``
            }
           where j.org_id = ${orgId}::uuid and j.deleted_at is null and not j.is_sample and j.status <> 'cancelled'
             and coalesce(s.revenue_cents, 0) - coalesce(s.billed_cents, 0) > 0
             ${filter.coreCustomerId ? sql`and c.core_customer_id = ${filter.coreCustomerId}::uuid` : sql``}
           order by coalesce(s.revenue_cents, 0) - coalesce(s.billed_cents, 0) desc, j.number
           limit 500`,
    );
    return rows.map((row) => ({
      jobId: row.job_id,
      jobNumber: row.number,
      jobName: row.name,
      status: row.status,
      poNumber: row.po_number,
      coreCustomerId: row.core_customer_id,
      clientName: row.client_name,
      earnedCents: row.earned,
      billedCents: row.billed,
      notBilledCents: (BigInt(row.earned) - BigInt(row.billed)).toString(),
      billsThroughProgram: row.program_id
        ? { id: row.program_id, name: row.program_name ?? 'a program' }
        : null,
    }));
  } catch {
    return null;
  }
}

export interface PulseEarnedBilledRow {
  readonly jobId: string;
  readonly jobNumber: string;
  readonly coreCustomerId: string | null;
  readonly earnedCents: string;
  readonly billedCents: string;
}

/**
 * Earned (base, extra service and other revenue) and billed (billed memo) per job, work dated on or
 * before `through`. Only jobs where the two differ. Ledger books the difference as the accrual.
 */
export async function getEarnedBilled(
  db: BridgeExecutor,
  orgId: string,
  input: { readonly through: string },
): Promise<readonly PulseEarnedBilledRow[] | null> {
  if (!isUuid(orgId) || !ISO_DATE.test(input.through)) return null;
  try {
    const availability = await pulseAvailability(db);
    if (!availability.installed) return null;
    const rows = await query<{
      job_id: string;
      number: string;
      core_customer_id: string | null;
      earned: string;
      billed: string;
    }>(
      db,
      sql`select f.job_id::text as job_id, j.number, c.core_customer_id::text as core_customer_id,
                 sum(f.amount_cents) filter (where f.kind in ('revenue_base', 'revenue_vas', 'revenue_other'))::text as earned,
                 coalesce(sum(f.amount_cents) filter (where f.kind = 'billed_memo'), 0)::text as billed
            from pulse.fact_days f
            join pulse.jobs j on j.org_id = f.org_id and j.id = f.job_id and j.deleted_at is null and not j.is_sample
            left join pulse.clients c on c.org_id = j.org_id and c.id = j.client_id
           where f.org_id = ${orgId}::uuid and f.job_id is not null and f.work_date <= ${input.through}::date
           group by f.job_id, j.number, c.core_customer_id
          having coalesce(sum(f.amount_cents) filter (where f.kind in ('revenue_base', 'revenue_vas', 'revenue_other')), 0)
              <> coalesce(sum(f.amount_cents) filter (where f.kind = 'billed_memo'), 0)
           order by j.number`,
    );
    return rows.map((row) => ({
      jobId: row.job_id,
      jobNumber: row.number,
      coreCustomerId: row.core_customer_id,
      earnedCents: row.earned ?? '0',
      billedCents: row.billed,
    }));
  } catch {
    return null;
  }
}

export interface PulseRepeatMonth {
  /** `YYYY-MM`. */
  readonly month: string;
  /** A company cost category (`rent`, `utilities`, `equipment`, `salaried_staff`, `insurance`, `other`). */
  readonly category: string;
  /** Live rows Pulse's repeating costs made for that month and category. */
  readonly rows: number;
  readonly amountCents: string;
}

/**
 * The months, from `from` to `to` (`YYYY-MM`, inclusive, at most 36), in which Pulse's own repeating
 * company costs made a cost that still counts (`source = 'system'`, `source_ref = repeat:<id>:<YYYY-MM>`,
 * not deleted), by category. Ledger asks before a recurring bill run, so a draft for a month Pulse
 * already counted is flagged for a person instead of counted twice (F-130). Null without Pulse or
 * on any error.
 */
export async function getRepeatingCostMonths(
  db: BridgeExecutor,
  orgId: string,
  input: { readonly from: string; readonly to: string },
): Promise<readonly PulseRepeatMonth[] | null> {
  if (!isUuid(orgId) || !MONTH.test(input.from) || !MONTH.test(input.to) || input.from > input.to)
    return null;
  const [fromYear, fromMonth] = input.from.split('-').map(Number) as [number, number];
  const [toYear, toMonth] = input.to.split('-').map(Number) as [number, number];
  if ((toYear - fromYear) * 12 + (toMonth - fromMonth) >= 36) return null;
  try {
    const availability = await pulseAvailability(db);
    if (!availability.installed) return null;
    const rows = await query<{ month: string; category: string; rows: number; cents: string }>(
      db,
      sql`select to_char(date_trunc('month', c.cost_date), 'YYYY-MM') as month, c.category, count(*)::int as rows,
                 sum(c.amount_cents)::text as cents
            from pulse.cost_entries c
           where c.org_id = ${orgId}::uuid and c.source = 'system' and c.source_ref like 'repeat:%' and c.deleted_at is null
             and c.cost_date >= ${firstOf(input.from)}::date and c.cost_date < (${firstOf(input.to)}::date + interval '1 month')
           group by 1, 2
           order by 1, 2`,
    );
    return rows.map((row) => ({
      month: row.month,
      category: row.category,
      rows: toCount(row.rows),
      amountCents: row.cents ?? '0',
    }));
  } catch {
    return null;
  }
}

export interface PulseCloseReadiness {
  readonly status: 'open' | 'closed';
  readonly closedVia: 'pulse' | 'ledger' | null;
  /** Changes from other apps Pulse has not taken in yet. */
  readonly changesWaiting: number;
  /** Days with units logged and no hours. */
  readonly daysWithUnitsNoHours: number;
  /** Work entries with no labor rate. */
  readonly entriesNeedingRate: number;
}

export async function getCloseReadiness(
  db: BridgeExecutor,
  orgId: string,
  input: { readonly month: string },
): Promise<PulseCloseReadiness | null> {
  if (!isUuid(orgId) || !MONTH.test(input.month)) return null;
  try {
    const availability = await pulseAvailability(db);
    if (!availability.installed) return null;
    const start = firstOf(input.month);
    const row = await queryOne<{
      status: string | null;
      closed_via: string | null;
      waiting: number;
      no_hours: number;
      no_rate: number;
    }>(
      db,
      sql`select (select status from pulse.periods where org_id = ${orgId}::uuid and period_month = ${start}::date) as status,
                 (select closed_via from pulse.periods where org_id = ${orgId}::uuid and period_month = ${start}::date) as closed_via,
                 (select count(*)::int from pulse.bridge_events where org_id = ${orgId}::uuid and processed_at is null) as waiting,
                 (select count(distinct (job_id, work_date))::int from pulse.production_entries
                   where org_id = ${orgId}::uuid and deleted_at is null and units_good > 0 and coalesce(hours, 0) = 0
                     and work_date >= ${start}::date and work_date < (${start}::date + interval '1 month')) as no_hours,
                 (select count(*)::int from pulse.production_entries
                   where org_id = ${orgId}::uuid and deleted_at is null and needs_rate
                     and work_date >= ${start}::date and work_date < (${start}::date + interval '1 month')) as no_rate`,
    );
    return {
      status: row?.status === 'closed' ? 'closed' : 'open',
      closedVia: row?.status === 'closed' ? (row.closed_via === 'ledger' ? 'ledger' : 'pulse') : null,
      changesWaiting: toCount(row?.waiting),
      daysWithUnitsNoHours: toCount(row?.no_hours),
      entriesNeedingRate: toCount(row?.no_rate),
    };
  } catch {
    return null;
  }
}

export type PulseLockResult =
  | { readonly done: true; readonly alreadyClosed: boolean }
  | { readonly done: false; readonly reason: 'not_installed' | 'bad_input' | 'not_closed' };

/** The door Pulse migration 0018 opened for Ledger (a security definer function). */
async function hasDoor(tx: BridgeExecutor): Promise<boolean> {
  const row = await queryOne<{ ok: boolean }>(
    tx,
    sql`select to_regprocedure('pulse.ledger_set_month(uuid, uuid, date, boolean, text)') is not null as ok`,
  );
  return row?.ok === true;
}

async function setMonth(
  tx: BridgeExecutor,
  orgId: string,
  userId: string | null,
  month: string,
  close: boolean,
  reason: string | null,
): Promise<string> {
  const row = await queryOne<{ answer: string }>(
    tx,
    sql`select pulse.ledger_set_month(${orgId}::uuid, ${userId}::uuid, ${firstOf(month)}::date, ${close}, ${reason}) as answer`,
  );
  return row?.answer ?? '';
}

/**
 * Closes `month` in Pulse inside the caller's transaction. Pulse's closed month trigger takes effect
 * at once; Pulse fills its snapshot later (`snapshot_pending`). A month Pulse already closed stays
 * as it is. Throws on a database error so the caller's whole transaction rolls back.
 */
export async function lockMonthForLedger(
  tx: BridgeExecutor,
  who: { readonly orgId: string; readonly userId: string | null },
  input: { readonly month: string },
): Promise<PulseLockResult> {
  if (!isUuid(who.orgId) || (who.userId !== null && !isUuid(who.userId)) || !MONTH.test(input.month))
    return { done: false, reason: 'bad_input' };
  if (!(await hasDoor(tx))) return { done: false, reason: 'not_installed' };
  const answer = await setMonth(tx, who.orgId, who.userId, input.month, true, null);
  return { done: true, alreadyClosed: answer === 'already_closed' };
}

/** Opens `month` in Pulse inside the caller's transaction, with the reason Ledger was given. */
export async function reopenMonthForLedger(
  tx: BridgeExecutor,
  who: { readonly orgId: string; readonly userId: string | null },
  input: { readonly month: string; readonly reason: string },
): Promise<PulseLockResult> {
  const reason = input.reason.trim().slice(0, 500);
  if (
    !isUuid(who.orgId) ||
    (who.userId !== null && !isUuid(who.userId)) ||
    !MONTH.test(input.month) ||
    !reason
  )
    return { done: false, reason: 'bad_input' };
  if (!(await hasDoor(tx))) return { done: false, reason: 'not_installed' };
  const answer = await setMonth(tx, who.orgId, who.userId, input.month, false, reason);
  return answer === 'opened' ? { done: true, alreadyClosed: false } : { done: false, reason: 'not_closed' };
}
