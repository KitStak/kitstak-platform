/**
 * `production.completed.v1` (EVT-06, decision D7): written in the transaction that logged a
 * build's output, for the destinations the workspace has. Only builds the warehouse does not
 * feed publish it: a build linked to a warehouse work order is the warehouse's to report, so the
 * same units are never announced twice. The event names the build and the day; consumers read the
 * stored output again and do not apply the payload.
 */
import 'server-only';
import { sql } from 'drizzle-orm';
import { listRecordLinks } from '@kitstak/db/record-links';
import { publishFact } from '@kitstak/events';
import type { Executor } from '@/server/db';
import type { DomainContext } from '../_shared';
import { bridge } from './_program';

export interface LoggedOutput {
  readonly programId: string | null;
  readonly buildId: string;
  readonly variantId: string | null;
  readonly workDate: string;
  /** The build row's version after this write. */
  readonly version: number;
}

export async function publishProductionCompleted(
  tx: Executor,
  ctx: DomainContext,
  logged: LoggedOutput,
): Promise<void> {
  if (!logged.programId || !logged.variantId) return;
  const ready = await tx.execute(
    sql`select to_regclass('core.event_outbox') is not null and to_regclass('core.entitlements') is not null as ok`,
  );
  if (!(ready as unknown as { rows: { ok: boolean }[] }).rows[0]?.ok) return;
  const day = await tx.execute(
    sql`select qty::text as qty from pm.build_output
         where org_id = ${ctx.orgId}::uuid and build_id = ${logged.buildId}::uuid and work_date = ${logged.workDate}::date and deleted_at is null`,
  );
  // The contract carries whole units. A day with none left, or a part unit, publishes nothing;
  // the program signal written with every output change still wakes the readers.
  const units = Number((day as unknown as { rows: { qty: string }[] }).rows[0]?.qty ?? '0');
  if (!Number.isInteger(units) || units <= 0) return;
  const fed = await listRecordLinks(
    bridge(tx),
    ctx.orgId,
    { type: 'pm_build', id: logged.buildId },
    { otherType: 'wms_work_order' },
  );
  if (fed.length > 0) return;
  const result = await publishFact(tx, ctx.orgId, 'production.completed.v1', {
    actorId: ctx.actorKind === 'user' ? ctx.userId : null,
    entityId: logged.buildId,
    entityVersion: logged.version,
    payload: {
      programId: logged.programId,
      buildId: logged.buildId,
      variantId: logged.variantId,
      unitsBuilt: units,
      workDate: logged.workDate,
      workOrderId: null,
    },
  });
  // A record that does not fit the contract publishes nothing; the output still saves.
  if (result === 'invalid')
    console.warn('[projects] workflow event skipped', { kind: 'production.completed.v1' });
}
