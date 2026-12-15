import 'server-only';
import { deliverWorkflow } from '@kitstak/events';
import { sql } from 'drizzle-orm';
import { db } from '@/server/db';
import { scoped } from '@/server/db/scope';
import { workflowAccess } from '@/server/entitlements';
import type { DomainContext } from './_shared';

const routes = [
  ['work_order.released.v1', 'wms', 'pulse.wms.jobs'],
  ['inventory.received.v1', 'wms', 'pulse.wms.jobs'],
  ['shipment.confirmed.v1', 'wms', 'pulse.wms.jobs'],
  ['production.completed.v1', 'projects', 'pulse.programs'],
  ['time_entry.approved.v1', 'crew', 'pulse.labor.from_crew'],
  ['invoice.paid.v1', 'ledger', 'pulse.ledger.feed'],
] as const;

/** Cron only. A receipt invalidates one source's freshness, never supplies
 * amounts or hours. The normal scoped sync re-reads current records. A busy
 * lease must finish before a later change can be acknowledged. */
export const acceptSyncWakes = scoped(async function acceptSyncWakes(ctx: DomainContext) {
  const org = ctx.orgId;
  if (
    !org ||
    ctx.actorKind !== 'system' ||
    ctx.orgRole !== 'owner' ||
    process.env.KITSTAK_PULSE_EVENTS_PREVIEW_ORG !== org ||
    !(process.env.VERCEL_ENV === 'preview' || (!process.env.VERCEL_ENV && process.env.NODE_ENV === 'test'))
  )
    return [];
  const results = [];
  for (const [kind, source, feature] of routes) {
    // The system plan reader can share a single-connection pool with the
    // tenant role. Finish that read before borrowing a receipt transaction.
    const gate = await workflowAccess(org, source, feature);
    results.push(
      await deliverWorkflow(
        db,
        org,
        kind,
        'pulse',
        async (tx) => {
          if (!gate.allow) return gate;
          const busy = (await tx.execute(
            sql`select 1 from pulse.sync_state where org_id=${org} and source=${source} and locked_until >= now()`,
          )) as { rows: unknown[] };
          return busy.rows.length ? { allow: false, layer: 'sync', code: 'busy' } : { allow: true };
        },
        async (tx) => {
          const state = (await tx.execute(sql`insert into pulse.sync_state(org_id,source,last_run_at)
        values(${org},${source},null) on conflict(org_id,source) do update
        set last_run_at=null,updated_at=now()
        where pulse.sync_state.locked_until is null or pulse.sync_state.locked_until < now()
        returning source`)) as { rows: unknown[] };
          if (state.rows.length !== 1) throw new Error('Pulse sync lease acquired concurrently');
        },
      ),
    );
  }
  return results;
});
