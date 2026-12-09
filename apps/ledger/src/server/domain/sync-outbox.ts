/**
 * The sync outbox (docs/ledger/SPEC.md 8.5): posting a document, or voiding it, upserts a
 * `sync_queue` row in the same transaction, so a post that rolls back never leaves a row and a
 * post that commits is never forgotten. One row per record waits at a time (`sync_queue_pending_key`),
 * so bursts collapse. Nothing is queued while no accounting tool is connected, nor for records dated
 * before the start date (they are already in QuickBooks), nor for opening entries.
 *
 * `postEntry` calls `enqueueForEntry` for every entry. Changes that post nothing but change what
 * QuickBooks holds call `enqueueSync` themselves: a credit note applied to an invoice (both sides are
 * receivables in Ledger, a zero amount Payment in QuickBooks) and a vendor credit applied to a bill.
 */
import 'server-only';
import { sql } from 'drizzle-orm';
import type { Executor } from '@/server/db';
import { scoped } from '@/server/db/scope';
import { isDocType, type DocType } from '@/server/sync/types';
import type { DomainContext } from './_shared';

type Ctx = Pick<DomainContext, 'orgId'>;

/** Queues one record for every connected accounting tool. Returns how many rows were queued. */
export const enqueueSync = scoped(async function enqueueSync(
  ex: Executor,
  ctx: Ctx,
  localType: DocType,
  localId: string,
  docDate: string,
  note: string | null = null,
): Promise<number> {
  const result = await ex.execute(
    sql`insert into ledger.sync_queue (org_id, provider, local_type, local_id, op, doc_date, op_note)
        select c.org_id, c.provider, ${localType}, ${localId}::uuid, 'upsert', ${docDate}::date, ${note}
          from ledger.sync_connections c
         where c.org_id = ${ctx.orgId}::uuid
           and c.status in ('connected', 'needs_reconnect', 'paused')
           and (c.start_date is null or ${docDate}::date >= c.start_date)
        on conflict (org_id, provider, local_type, local_id) where parked_at is null
        do update set next_try_at = now(), attempts = 0, last_error = null, doc_date = least(ledger.sync_queue.doc_date, excluded.doc_date),
                      op_note = coalesce(excluded.op_note, ledger.sync_queue.op_note), updated_at = now()`,
  );
  return result.rowCount ?? 0;
}, 1);

/** Called by `postEntry` inside the posting transaction. */
export const enqueueForEntry = scoped(async function enqueueForEntry(
  ex: Executor,
  ctx: Ctx,
  sourceType: string,
  sourceId: string | null,
  entryDate: string,
): Promise<void> {
  if (!sourceId || sourceType === 'opening') return;
  const connected = await ex.execute(
    sql`select 1 from ledger.sync_connections where org_id = ${ctx.orgId}::uuid and status in ('connected', 'needs_reconnect', 'paused') limit 1`,
  );
  if (connected.rows.length === 0) return;
  if (sourceType === 'application') {
    // A payment's credit applied later (or taken back) changes the payment's links in QuickBooks.
    const found = await ex.execute<{ payment_id: string | null; received_on: string | null }>(
      sql`select a.payment_id, p.received_on::text from ledger.payment_applications a left join ledger.payments p on p.id = a.payment_id and p.org_id = a.org_id
           where a.org_id = ${ctx.orgId}::uuid and a.id = ${sourceId}::uuid`,
    );
    const row = found.rows[0];
    if (row?.payment_id) await enqueueSync(ex, ctx, 'payment', row.payment_id, row.received_on ?? entryDate);
    return;
  }
  if (!isDocType(sourceType)) return;
  await enqueueSync(ex, ctx, sourceType, sourceId, entryDate);
}, 1);
