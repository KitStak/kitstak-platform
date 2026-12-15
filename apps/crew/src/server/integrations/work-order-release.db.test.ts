import { expect, it, vi } from 'vitest';
import { publishWorkflow } from '@kitstak/events';
import { workflowContracts } from '@kitstak/contracts';
import { db } from '@/server/db';
import { asSystem } from '@/server/db/scope';
import { createTestOrg, databaseReady, type TestOrg } from '@/test/db';
import { acceptWorkOrderRelease } from './work-order-release';
import { syncIfStale } from './sync';

vi.mock('./sibling', () => ({
  SIBLING_APPS: ['wms'],
  siblingStates: async () => ({ wms: { state: 'connected', readOnly: false } }),
}));
const work = vi.hoisted(() => vi.fn(async () => ({ available: true, rows: [] })));
vi.mock('./readers', () => ({
  readWmsSetup: async () => ({ available: true, warehouses: [], users: [] }),
  readWmsWork: work,
}));

async function release(org: TestOrg) {
  const id = crypto.randomUUID();
  const type = 'work_order.released.v1';
  const event = workflowContracts[type].schema.parse({
    type,
    source: 'wms',
    eventId: crypto.randomUUID(),
    tenantId: org.orgId,
    entityType: 'work_order',
    entityId: id,
    actorId: null,
    entityVersion: 1,
    occurredAt: new Date().toISOString(),
    payload: {
      workOrderId: id,
      code: 'WO',
      buildId: null,
      customerId: id,
      kitItemId: id,
      quantity: 1,
      warehouseId: id,
      dueOn: null,
    },
  });
  await asSystem('Synthetic WMS publication fixture', () => publishWorkflow(db, org.orgId, 'wms', event));
}
async function processed(org: TestOrg) {
  return org.query(
    'select consumer from core.event_deliveries where org_id=$1 and processed_at is not null',
    [org.orgId],
  );
}

it.skipIf(!(await databaseReady()))(
  'coalesces only authorized WMS releases into one fresh plan refresh per bounded batch',
  async () => {
    const org = await createTestOrg('release');
    const foreign = await createTestOrg('elsewhere');
    try {
      vi.stubEnv('CREW_DB_GUARD', '1');
      vi.stubEnv('VERCEL_ENV', undefined);
      vi.stubEnv('ENTITLEMENTS_DEV_ALLOW_ALL', '0');
      vi.stubEnv('KITSTAK_CREW_EVENTS_PREVIEW_ORG', '');
      const ctx = {
        orgId: org.orgId,
        orgSlug: org.slug,
        userId: '00000000-0000-0000-0000-000000000000',
        userName: 'Crew',
        orgRole: 'owner',
        actorKind: 'integration',
      } as const;
      const params = [org.orgId];
      await org.query(
        "insert into core.entitlements(org_id,module,status,source) values ($1,'crew','active','manual'),($1,'wms','active','manual')",
        params,
      );
      await org.query(
        "insert into crew.sync_state(org_id,source,last_run_at) values ($1,'wms',now())",
        params,
      );
      await release(foreign);
      await release(org);
      expect(await acceptWorkOrderRelease(ctx)).toBe('disabled');
      vi.stubEnv('KITSTAK_CREW_EVENTS_PREVIEW_ORG', org.orgId);
      expect(await acceptWorkOrderRelease({ ...ctx, orgId: foreign.orgId })).toBe('disabled');
      expect(await acceptWorkOrderRelease({ ...ctx, actorKind: 'user' })).toBe('disabled');
      await org.query(
        "insert into core.capability_settings(org_id,capability,enabled) values ($1,'crew.sites.from_wms',false)",
        params,
      );
      expect(await acceptWorkOrderRelease(ctx)).toBe('held');
      await org.query('delete from core.capability_settings where org_id=$1', params);
      await org.query(
        "update crew.sync_state set locked_until=now()+interval '1 minute' where org_id=$1",
        params,
      );
      expect(await acceptWorkOrderRelease(ctx)).toBe('held');
      expect(await processed(org)).toEqual([]);
      await org.query('update crew.sync_state set locked_until=null where org_id=$1', params);
      const stale = () =>
        org.query(
          "select last_run_at is null as stale from crew.sync_state where org_id=$1 and source='wms'",
          params,
        );
      expect(await stale()).toEqual([{ stale: false }]);
      expect(await acceptWorkOrderRelease(ctx)).toBe('delivered');
      expect(await stale()).toEqual([{ stale: true }]);
      expect(await acceptWorkOrderRelease(ctx)).toBe('empty');
      await org.query('update crew.sync_state set last_run_at=now() where org_id=$1', params);
      for (let i = 0; i < 11; i++) await release(org);
      await syncIfStale(ctx, 'page');
      expect(work).not.toHaveBeenCalled();
      await syncIfStale(ctx, 'cron');
      expect(await processed(org)).toEqual(Array.from({ length: 11 }, () => ({ consumer: 'crew' })));
      expect(work).toHaveBeenCalledTimes(1);
      expect(await stale()).toEqual([{ stale: false }]);
      await syncIfStale(ctx, 'cron');
      expect(await processed(org)).toHaveLength(12);
      await syncIfStale(ctx, 'cron');
      expect(work).toHaveBeenCalledTimes(2);
      expect(await processed(foreign)).toEqual([]);
    } finally {
      vi.unstubAllEnvs();
      await Promise.all(
        [org, foreign].map(async (fixture) => {
          await fixture.query('delete from core.event_outbox where org_id=$1', [fixture.orgId]);
          await fixture.destroy();
        }),
      );
    }
  },
  30000,
);
