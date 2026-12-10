/**
 * "Send again" (docs/ledger/SPEC.md 8.5 "Re sync"): one record, one month, or everything from the
 * start date. Each record is queued again; the worker re pushes with the stored remote ids, so only
 * what is missing in QuickBooks is created and an unchanged record is not sent at all. A parked row
 * is unparked by sending it again.
 */
import 'server-only';
import { sql } from 'drizzle-orm';
import { db } from '@/server/db';
import { scoped } from '@/server/db/scope';
import { conflict, invalid } from '@/server/errors';
import { isDocType } from '@/server/sync/types';
import { requireRight } from './access';
import { logActivity } from './activity';
import { PROVIDER } from './sync-core';
import { enqueueSync } from './sync-outbox';
import type { DomainContext } from './_shared';

const MONTH = /^\d{4}-(0[1-9]|1[0-2])$/;

/**
 * Queues every posted record dated in `month` (YYYY-MM), or from the start date when null.
 * Returns how many records were queued. No right check: callers check it.
 */
export const queueRange = scoped(async function queueRange(
  ctx: DomainContext,
  month: string | null,
): Promise<number> {
  const from = month
    ? sql`${`${month}-01`}::date`
    : sql`coalesce((select start_date from ledger.sync_connections where org_id = ${ctx.orgId}::uuid and provider = ${PROVIDER}), '1900-01-01'::date)`;
  const to = month
    ? sql`(${`${month}-01`}::date + interval '1 month' - interval '1 day')::date`
    : sql`'9999-12-31'::date`;
  const result = await db.execute(
    sql`with records as (
          select case when e.source_type = 'application' then 'payment' else e.source_type end as local_type,
                 case when e.source_type = 'application' then a.payment_id when e.source_id is null then e.id else e.source_id end as local_id,
                 min(case when e.source_type = 'application' then p.received_on else e.entry_date end) as doc_date
            from ledger.journal_entries e
            left join ledger.payment_applications a on e.source_type = 'application' and a.org_id = e.org_id and a.id = e.source_id
            left join ledger.payments p on p.org_id = a.org_id and p.id = a.payment_id
           where e.org_id = ${ctx.orgId}::uuid and e.source_type <> 'opening' and (e.source_id is not null or e.source_type in ('manual', 'payroll'))
           group by 1, 2
          union all
          select 'credit_application', id, applied_on from ledger.payment_applications where org_id = ${ctx.orgId}::uuid and credit_note_id is not null
          union all
          select 'vendor_credit_application', id, applied_on from ledger.bill_payment_applications where org_id = ${ctx.orgId}::uuid and vendor_credit_id is not null
        )
        insert into ledger.sync_queue (org_id, provider, local_type, local_id, op, doc_date, op_note)
        select c.org_id, c.provider, r.local_type, r.local_id, 'upsert', r.doc_date, 'Sent again'
          from records r cross join ledger.sync_connections c
         where c.org_id = ${ctx.orgId}::uuid and c.provider = ${PROVIDER} and c.status in ('connected', 'needs_reconnect', 'paused')
           and r.local_id is not null and r.doc_date between ${from} and ${to}
           and (c.start_date is null or r.doc_date >= c.start_date)
           and not exists (select 1 from ledger.sync_objects o where o.org_id = c.org_id and o.provider = c.provider and o.local_type = r.local_type and o.local_id = r.local_id and o.stopped_at is not null)
        on conflict (org_id, provider, local_type, local_id) where parked_at is null do update set next_try_at = now(), attempts = 0, updated_at = now()`,
  );
  return result.rowCount ?? 0;
});

/** Send again: one record (also unparks it). */
export const sendAgain = scoped(async function sendAgain(
  ctx: DomainContext,
  localType: string,
  localId: string,
): Promise<void> {
  await requireRight(ctx, 'sync:manage');
  if (!isDocType(localType)) throw invalid('That record is not one Ledger sends.');
  const found = await db.execute<{ doc_date: string | null }>(
    sql`select coalesce((select doc_date from ledger.sync_queue where org_id = ${ctx.orgId}::uuid and provider = ${PROVIDER} and local_type = ${localType} and local_id = ${localId}::uuid order by created_at desc limit 1),
                        (select doc_date from ledger.sync_objects where org_id = ${ctx.orgId}::uuid and provider = ${PROVIDER} and local_type = ${localType} and local_id = ${localId}::uuid),
                        (select min(entry_date) from ledger.journal_entries where org_id = ${ctx.orgId}::uuid and source_type = ${localType} and (source_id = ${localId}::uuid or (source_id is null and id = ${localId}::uuid))))::text as doc_date`,
  );
  const date = found.rows[0]?.doc_date;
  if (!date) throw conflict('Ledger has nothing to send for that record.');
  await db.transaction(async (tx) => {
    await tx.execute(
      sql`delete from ledger.sync_queue where org_id = ${ctx.orgId}::uuid and provider = ${PROVIDER} and local_type = ${localType} and local_id = ${localId}::uuid and parked_at is not null`,
    );
    await tx.execute(
      sql`update ledger.sync_objects set status = 'pending', last_error = null, updated_at = now() where org_id = ${ctx.orgId}::uuid and provider = ${PROVIDER} and local_type = ${localType} and local_id = ${localId}::uuid and status = 'failed'`,
    );
    const queued = await enqueueSync(tx, ctx, localType, localId, date, 'Sent again');
    if (queued === 0)
      throw conflict('QuickBooks is not connected, or this record is dated before the start date.');
    await logActivity(tx, ctx, { verb: 'sync.resent', entityType: localType, entityId: localId });
  });
});

/** Send again: a month (YYYY-MM) or everything from the start date (null). */
export const sendAgainRange = scoped(async function sendAgainRange(
  ctx: DomainContext,
  month: string | null,
): Promise<number> {
  await requireRight(ctx, 'sync:manage');
  if (month !== null && !MONTH.test(month)) throw invalid('Pick a month.', { month: 'Pick a month.' });
  return db.transaction(async (tx) => {
    await tx.execute(
      sql`delete from ledger.sync_queue where org_id = ${ctx.orgId}::uuid and provider = ${PROVIDER} and parked_at is not null
          ${month ? sql`and doc_date between ${`${month}-01`}::date and (${`${month}-01`}::date + interval '1 month' - interval '1 day')::date` : sql``}`,
    );
    const queued = await queueRange(ctx, month);
    await logActivity(tx, ctx, { verb: 'sync.resent', entityType: 'sync', after: { month, queued } });
    return queued;
  });
});
