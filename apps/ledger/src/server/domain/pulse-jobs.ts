/**
 * Pulse jobs to tag an expense line with (docs/ledger/SPEC.md 4.8, 9.4): "A line tagged to a job or a
 * client counts as Pulse cost". Read only, fail soft.
 *
 * Only when the workspace has Pulse and the database has its schema. An org without Pulse, or a
 * database without the `pulse` schema, reads as "no Pulse": the job picker is hidden and the client
 * tag still works. A view only Pulse (CR-4) still shows what is already tagged and its earned and
 * billed amounts (`read`); billing jobs, tagging a new job, change notes and the month lock write
 * through Pulse, so they need full access (`write`, the default). The Pulse schema has no Ledger policy, so the plain role of the database guard
 * cannot read it: each read runs `asSystem` with this workspace's own org filter.
 */
import { integration } from '@kitstak/capabilities/registry';
import 'server-only';
import { sql, type SQL } from 'drizzle-orm';
import { db, type Transaction } from '@/server/db';
import { asSystem, scoped } from '@/server/db/scope';
import {
  canTagProgramJob,
  emitBridgeEvent,
  getCloseReadiness,
  getEarnedBilled,
  getReadyToBill,
  getRepeatingCostMonths,
  type BridgeExecutor,
  type PulseEarnedBilledRow,
  type PulseReadyToBillRow,
} from '@kitstak/pulse-bridge';
import { invalid } from '@/server/errors';
import { orgSiblingLevel } from '@/server/entitlements';
import type { SiblingUse } from '@kitstak/entitlements';
import { isUuid, type DomainContext } from './_shared';

export interface PulseJobOption {
  readonly id: string;
  readonly number: string;
  readonly name: string;
  readonly clientName: string | null;
  /** The shared customer behind the Pulse client, so picking a job can fill the client tag. */
  readonly customerId: string | null;
}

function pulseRead<T extends Record<string, unknown>>(query: SQL) {
  return asSystem(
    'sibling read: this workspace own Pulse jobs to tag expense lines (the Pulse schema has no Ledger policy)',
    () => db.execute<T>(query),
  );
}

function softFail(where: string, error: unknown): void {
  console.error(`[ledger] Pulse read failed (${where})`, error instanceof Error ? error.message : error);
}

/** True when the workspace may use Pulse this way and the database has its jobs. Never throws. */
export const pulseJobsAvailable = scoped(async function pulseJobsAvailable(
  ctx: DomainContext,
  use: SiblingUse = 'write',
): Promise<boolean> {
  try {
    if ((await orgSiblingLevel(ctx.orgId, ...integration('ledger.pulse.billing', use))) === 'off')
      return false;
    const found = await pulseRead<{ ok: boolean }>(
      sql`select (to_regclass('pulse.jobs') is not null and to_regclass('pulse.clients') is not null) as ok`,
    );
    return Boolean(found.rows[0]?.ok);
  } catch (error) {
    softFail('available', error);
    return false;
  }
});

/** A program link can outlive a job. Never tag a new invoice with a stale or foreign target. */
export const requireProgramJob = scoped(async function requireProgramJob(
  ctx: DomainContext,
  programId: string,
  jobId: string,
): Promise<void> {
  if (!(await pulseJobsAvailable(ctx, 'write')))
    throw invalid(
      'This program bills to a Pulse job. Full access to KitStak Pulse is needed to draft this invoice.',
    );
  const available = await asSystem(
    'sibling read: verify the program invoice job belongs to this workspace',
    () => canTagProgramJob(db as unknown as BridgeExecutor, ctx.orgId, programId, jobId),
  );
  if (!available) throw invalid('This Pulse job is unavailable. Check the program link in Projects.');
});

/** Open and planned jobs of this workspace, newest number first. Empty when there is no Pulse. */
export const pulseJobOptions = scoped(async function pulseJobOptions(
  ctx: DomainContext,
  limit = 200,
): Promise<readonly PulseJobOption[]> {
  if (!(await pulseJobsAvailable(ctx))) return [];
  try {
    const result = await pulseRead<{
      id: string;
      number: string;
      name: string;
      client_name: string | null;
      customer_id: string | null;
    }>(
      sql`select j.id, j.number, j.name, c.name as client_name, c.core_customer_id as customer_id
            from pulse.jobs j left join pulse.clients c on c.org_id = j.org_id and c.id = j.client_id
           where j.org_id = ${ctx.orgId}::uuid and j.archived_at is null and j.status in ('planned', 'active', 'on_hold')
           order by j.number desc limit ${Math.min(Math.max(limit, 1), 500)}`,
    );
    return result.rows.map((row) => ({
      id: row.id,
      number: row.number,
      name: row.name,
      clientName: row.client_name,
      customerId: row.customer_id,
    }));
  } catch (error) {
    softFail('options', error);
    return [];
  }
});

/** Number and name of each job id that is this workspace's own. Missing or foreign ids are left out. */
export const pulseJobLabels = scoped(async function pulseJobLabels(
  ctx: DomainContext,
  ids: readonly string[],
): Promise<Map<string, string>> {
  const wanted = [...new Set(ids.filter(isUuid))];
  if (wanted.length === 0 || !(await pulseJobsAvailable(ctx, 'read'))) return new Map();
  try {
    const result = await pulseRead<{ id: string; label: string }>(
      sql`select id, number || ' ' || name as label from pulse.jobs where org_id = ${ctx.orgId}::uuid and id in (${sql.join(
        wanted.map((id) => sql`${id}::uuid`),
        sql`, `,
      )})`,
    );
    return new Map(result.rows.map((row) => [row.id, row.label]));
  } catch (error) {
    softFail('labels', error);
    return new Map();
  }
});

/**
 * Pulse's own close state for a month (SPEC 4.11 `pulse_checks`): null when the workspace has no
 * Pulse; else whether Pulse has closed the month itself and how many of its days are not reviewed.
 * Read only, fail soft (a failure reads as "no Pulse"). It decides whether Ledger's close locks the
 * Pulse month, a write, so a view only Pulse reads as null and Ledger closes alone (CR-4).
 */
export interface PulseMonthState {
  readonly closed: boolean;
  /** Who closed it: Pulse itself, or Ledger's own close. Null while open. */
  readonly closedVia: 'pulse' | 'ledger' | null;
  readonly entriesNeedingRate: number;
  readonly daysWithUnitsNoHours: number;
  readonly changesWaiting: number;
}

export const pulseMonthState = scoped(async function pulseMonthState(
  ctx: DomainContext,
  month: string,
): Promise<PulseMonthState | null> {
  if (!/^\d{4}-\d{2}$/.test(month)) return null;
  try {
    if ((await orgSiblingLevel(ctx.orgId, ...integration('ledger.pulse.close', 'write'))) !== 'full')
      return null;
    const ready = await asSystem(
      'sibling read: this workspace own Pulse close checks for the month (the Pulse schema has no Ledger policy)',
      () => getCloseReadiness(db as unknown as BridgeExecutor, ctx.orgId, { month }),
    );
    if (!ready) return null;
    return {
      closed: ready.status === 'closed',
      closedVia: ready.closedVia,
      entriesNeedingRate: ready.entriesNeedingRate,
      daysWithUnitsNoHours: ready.daysWithUnitsNoHours,
      changesWaiting: ready.changesWaiting,
    };
  } catch (error) {
    softFail('month', error);
    return null;
  }
});

/** Pulse jobs with work done and not on an invoice, for one customer or all. Null without Pulse. */
export const pulseReadyToBill = scoped(async function pulseReadyToBill(
  ctx: DomainContext,
  coreCustomerId: string | null,
): Promise<readonly PulseReadyToBillRow[] | null> {
  if (coreCustomerId !== null && !isUuid(coreCustomerId)) return [];
  if (!(await pulseJobsAvailable(ctx))) return null;
  return asSystem(
    'sibling read: this workspace own Pulse jobs ready to invoice (the Pulse schema has no Ledger policy)',
    () => getReadyToBill(db as unknown as BridgeExecutor, ctx.orgId, { coreCustomerId }),
  );
});

/**
 * Earned and billed per Pulse job through a date, for the month end accrual and the report. Null
 * without Pulse. A read, so a view only Pulse still fills them in (CR-4).
 */
export const pulseEarnedBilled = scoped(async function pulseEarnedBilled(
  ctx: DomainContext,
  through: string,
): Promise<readonly PulseEarnedBilledRow[] | null> {
  if (!(await pulseJobsAvailable(ctx, 'read'))) return null;
  return asSystem(
    'sibling read: this workspace own Pulse earned and billed amounts for the accrual (the Pulse schema has no Ledger policy)',
    () => getEarnedBilled(db as unknown as BridgeExecutor, ctx.orgId, { through }),
  );
});

/**
 * What Pulse's own repeating company costs counted, from `from` to `to` (`YYYY-MM`), keyed
 * `YYYY-MM:category` (F-130). A recurring bill run flags a draft for a month Pulse already counted,
 * so a person decides which one counts instead of it counting twice. A read that only feeds that
 * flag on Ledger's own draft: a view only Pulse still answers (CR-4), a locked one answers null, and
 * any failure answers null (the draft is made unflagged, as before).
 */
export const pulseRepeatMonths = scoped(async function pulseRepeatMonths(
  ctx: DomainContext,
  from: string,
  to: string,
): Promise<ReadonlyMap<string, { readonly amountCents: string }> | null> {
  try {
    if ((await orgSiblingLevel(ctx.orgId, ...integration('ledger.pulse.repeating_costs', 'read'))) === 'off')
      return null;
    const found = await asSystem(
      'sibling read: this workspace own Pulse repeating costs by month, to flag a recurring bill draft (the Pulse schema has no Ledger policy)',
      () => getRepeatingCostMonths(db as unknown as BridgeExecutor, ctx.orgId, { from, to }),
    );
    if (!found) return null;
    return new Map(found.map((row) => [`${row.month}:${row.category}`, { amountCents: row.amountCents }]));
  } catch (error) {
    softFail('repeats', error);
    return null;
  }
});

/**
 * Enqueue the refresh in the same transaction as the posting. A publication failure
 * must roll back the posting instead of leaving Pulse indefinitely out of date.
 */
export const notePulseLedgerChange = scoped(async function notePulseLedgerChange(
  tx: Transaction,
  ctx: DomainContext,
  documentId: string,
) {
  if ((await orgSiblingLevel(ctx.orgId, ...integration('ledger.pulse.billing', 'write'))) !== 'full') return;
  await emitBridgeEvent(
    tx as unknown as BridgeExecutor,
    { orgId: ctx.orgId },
    { kind: 'ledger_doc_changed', targetId: documentId },
  );
}, 1);
