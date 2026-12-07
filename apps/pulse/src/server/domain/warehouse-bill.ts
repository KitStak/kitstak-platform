/**
 * Warehouse bill jobs (SPEC 4.8, `jobs.revenue_source = 'wms_bill'`). A warehouse (3PL) client's
 * job can take its revenue from the client's warehouse bill instead of its own price. Then:
 *
 *  - the job's unit price or fixed price earns nothing (`restampProduction`, `restampFixedJob`),
 *  - each bill line becomes a revenue row on the job (`source_ref = wms:billrev:...`), booked by the
 *    WMS sync (`sync.ts`), approved and draft alike (a draft row is marked "Not approved yet"),
 *  - the billed memo rows of the client's bills sit on the job, so billed and not billed yet are
 *    told per job; they stay billed memo and never count as profit.
 *
 * This file holds the rules every path shares. Closed months are never changed: every statement
 * filters them out first, and the database trigger refuses them anyway.
 */
import 'server-only';
import { sql } from 'drizzle-orm';
import type { Executor } from '@/server/db';
import { scoped } from '@/server/db/scope';
import { rows, type DomainContext } from './_shared';
import { finishWrite, newTouched, openMonth } from './recalc';

/** Ref of one booked bill line: `wms:billrev:<reportId>:<operation>`. */
export const billRevenueRef = (reportId: string, operationSlug: string): string =>
  `wms:billrev:${reportId}:${operationSlug}`;
export const BILL_REVENUE_PREFIX = 'wms:billrev:';

/**
 * A job stops earning from the warehouse bill: its booked bill lines are removed (soft deleted) and
 * the billed memo rows go back to the client, in open months only. A closed month keeps what it
 * showed when it closed. Returns how many rows changed; the caller restamps the job.
 */
export const releaseWarehouseBill = scoped(async function releaseWarehouseBill(
  tx: Executor,
  ctx: DomainContext,
  jobId: string,
): Promise<number> {
  const removed = await rows<{ client_id: string }>(
    tx,
    sql`UPDATE pulse.revenue_entries r SET deleted_at = now(), version = version + 1, updated_by = ${ctx.userId}, updated_at = now()
         WHERE r.org_id = ${ctx.orgId} AND r.job_id = ${jobId} AND r.source = 'wms' AND r.source_ref LIKE ${`${BILL_REVENUE_PREFIX}%`}
           AND r.deleted_at IS NULL AND ${openMonth('r', 'revenue_date')}
     RETURNING r.client_id`,
  );
  const moved = await rows<{ client_id: string }>(
    tx,
    sql`UPDATE pulse.revenue_entries r SET job_id = NULL, version = version + 1, updated_by = ${ctx.userId}, updated_at = now()
         WHERE r.org_id = ${ctx.orgId} AND r.job_id = ${jobId} AND r.source = 'wms' AND r.kind = 'invoice' AND r.source_ref LIKE 'wms:bill:%'
           AND r.deleted_at IS NULL AND ${openMonth('r', 'revenue_date')}
     RETURNING r.client_id`,
  );
  if (removed.length + moved.length === 0) return 0;
  const touched = newTouched();
  touched.jobIds.add(jobId);
  for (const row of [...removed, ...moved]) touched.clientIds.add(row.client_id);
  await finishWrite(tx, ctx, touched);
  return removed.length + moved.length;
}, 1);

/**
 * A job starts earning from the warehouse bill: the program fees on it (`pmf:` rows from Projects)
 * leave its open months at once, so nothing is counted twice until the program sync runs (it books
 * no fees on such a job, docs/programs/SPEC.md 6.1). Build lines stay for their units and labor;
 * the caller's restamp sets their revenue to 0. Closed months keep what they showed.
 */
export const dropProgramFees = scoped(async function dropProgramFees(
  tx: Executor,
  ctx: DomainContext,
  jobId: string,
): Promise<number> {
  const removed = await rows<{ id: string }>(
    tx,
    sql`UPDATE pulse.revenue_entries r SET deleted_at = now(), version = version + 1, updated_by = ${ctx.userId}, updated_at = now()
         WHERE r.org_id = ${ctx.orgId} AND r.job_id = ${jobId} AND r.source = 'projects' AND r.source_ref LIKE 'pmf:%'
           AND r.deleted_at IS NULL AND ${openMonth('r', 'revenue_date')}
     RETURNING r.id`,
  );
  return removed.length;
}, 1);
