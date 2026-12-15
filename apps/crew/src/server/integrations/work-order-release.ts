import 'server-only';
import { deliverWorkflow } from '@kitstak/events';
import { sql } from 'drizzle-orm';
import { db } from '@/server/db';
import { scoped } from '@/server/db/scope';
import { releasePlanAccess } from '@/server/entitlements';
import type { DomainContext } from '@/server/domain/_shared';

/** Invalidate only the WMS plan input. The normal sync resolves the site's
 * warehouse and remaining quantity from the current work order. */
export const acceptWorkOrderRelease = scoped(async function acceptWorkOrderRelease(ctx: DomainContext) {
  const org = ctx.orgId;
  if (
    !org ||
    ctx.actorKind !== 'integration' ||
    ctx.userId !== '00000000-0000-0000-0000-000000000000' ||
    process.env.KITSTAK_CREW_EVENTS_PREVIEW_ORG !== org ||
    !(process.env.VERCEL_ENV === 'preview' || (!process.env.VERCEL_ENV && process.env.NODE_ENV === 'test'))
  )
    return 'disabled';
  const access = await releasePlanAccess(org);
  return deliverWorkflow(
    db,
    org,
    'work_order.released.v1',
    'crew',
    async (tx) => {
      if (!access.allow) return access;
      const busy = (await tx.execute(
        sql`select 1 from crew.sync_state where org_id=${org} and source='wms' and locked_until>=now()`,
      )) as { rows: unknown[] };
      return busy.rows.length ? { allow: false, layer: 'sync', code: 'busy' } : { allow: true };
    },
    async (tx) => {
      const result = (await tx.execute(sql`insert into crew.sync_state(org_id,source,last_run_at)
    values(${org},'wms',null) on conflict(org_id,source) do update set last_run_at=null,updated_at=now()
    where crew.sync_state.locked_until is null or crew.sync_state.locked_until<now() returning source`)) as {
        rows: unknown[];
      };
      if (result.rows.length !== 1) throw new Error('Plan refresh in progress');
    },
  );
});
