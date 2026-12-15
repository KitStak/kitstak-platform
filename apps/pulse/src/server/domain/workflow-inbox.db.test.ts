import { expect, it, vi } from 'vitest';
import { createTestOrg, databaseReady } from '@/test/db';
import { sql } from 'drizzle-orm';
import { db } from '@/server/db';
import { withOrg } from '@/server/db/scope';
import { acceptSyncWakes } from './workflow-inbox';

const key = crypto.randomUUID(),
  day = '2026-12-14',
  now = day + 'T00:00:00Z';
const cases = [
  [
    'work_order.released.v1',
    'wms',
    {
      workOrderId: key,
      code: 'WO',
      buildId: null,
      customerId: key,
      kitItemId: key,
      quantity: 1,
      warehouseId: key,
      dueOn: null,
    },
  ],
  [
    'production.completed.v1',
    'projects',
    { programId: key, buildId: key, variantId: key, unitsBuilt: 1, workDate: day, workOrderId: null },
  ],
  [
    'inventory.received.v1',
    'wms',
    {
      receiptId: key,
      purchaseOrderId: key,
      customerId: key,
      lines: [{ itemId: key, expected: 1, received: 1, damaged: 0 }],
      receivedAt: now,
    },
  ],
  [
    'shipment.confirmed.v1',
    'wms',
    {
      shipmentOrderId: key,
      customerId: key,
      shippedAt: now,
      carrier: null,
      tracking: null,
      units: 1,
      labelCostCents: null,
      currency: 'USD',
    },
  ],
  [
    'time_entry.approved.v1',
    'crew',
    {
      siteId: key,
      weekStart: day,
      entries: [
        {
          personId: key,
          workDate: day,
          laborClassId: null,
          jobId: null,
          regular: 800,
          overtime: 0,
          doubleTime: 0,
        },
      ],
    },
  ],
  [
    'invoice.paid.v1',
    'ledger',
    {
      invoiceId: key,
      customerId: key,
      amountPaidCents: '100',
      balanceCents: '0',
      currency: 'USD',
      paidAt: now,
      sourceRefs: [],
    },
  ],
] as const;

it.skipIf(!(await databaseReady()))(
  'wakes only the scoped Pulse sources once and respects leases and configuration',
  async () => {
    const a = await createTestOrg(),
      b = await createTestOrg();
    try {
      vi.stubEnv('ENTITLEMENTS_DEV_ALLOW_ALL', '0');
      vi.stubEnv('PULSE_DB_GUARD', '1');
      await a.query(
        "insert into core.entitlements(org_id,module,status,source) select $1,m,'active','manual' from unnest(array['pulse','wms','projects','crew','ledger']) m",
        [a.orgId],
      );
      const owner = await a.member('owner');
      const system = { ...owner, actorKind: 'system' as const };
      for (const org of [a, b]) {
        for (const [type, source, payload] of cases) {
          const eventId = crypto.randomUUID(),
            entityId = type === 'time_entry.approved.v1' ? key + ':' + day : key;
          const body = {
            type,
            source,
            payload,
            eventId,
            entityId,
            tenantId: org.orgId,
            entityType: type.split('.')[0],
            entityVersion: 1,
            actorId: null,
            occurredAt: now,
          };
          await org.query(
            'insert into core.event_outbox(id,org_id,kind,source,entity_id,body) values($1,$2,$3,$4,$5,$6)',
            [eventId, org.orgId, type, source, entityId, body],
          );
          await org.query(
            "insert into core.event_deliveries(org_id,event_id,consumer) values($1,$2,'pulse'),($1,$2,'other')",
            [org.orgId, eventId],
          );
        }
      }
      await a.query(
        "insert into pulse.sync_state(org_id,source,last_run_at,locked_until) values($1,'wms',now(),now()+interval '5 minutes'),($1,'ledger',now(),null)",
        [a.orgId],
      );
      vi.stubEnv('KITSTAK_PULSE_EVENTS_PREVIEW_ORG', b.orgId);
      expect(await acceptSyncWakes(system)).toEqual([]);
      vi.stubEnv('KITSTAK_PULSE_EVENTS_PREVIEW_ORG', a.orgId);
      expect(await acceptSyncWakes(owner)).toEqual([]);
      vi.stubEnv('VERCEL_ENV', 'production');
      expect(await acceptSyncWakes(system)).toEqual([]);
      vi.stubEnv('VERCEL_ENV', 'preview');
      const visible = await withOrg(a.orgId, async () =>
        db.execute(
          sql`select current_user as actor,org_id,consumer,count(*)::int as n from core.event_deliveries where org_id in (${a.orgId},${b.orgId}) group by org_id,consumer`,
        ),
      );
      expect(visible.rows).toEqual([{ actor: 'pulse_app', org_id: a.orgId, consumer: 'pulse', n: 6 }]);
      await a.query(
        "insert into core.capability_settings(org_id,capability,enabled) values($1,'pulse.programs',false)",
        [a.orgId],
      );
      expect(await acceptSyncWakes(system)).toEqual([
        'held',
        'held',
        'held',
        'held',
        'delivered',
        'delivered',
      ]);
      expect(
        await a.query('select source from pulse.sync_state where org_id=$1 and last_run_at is not null', [
          a.orgId,
        ]),
      ).toEqual([{ source: 'wms' }]);
      await a.query("update pulse.sync_state set locked_until=null where org_id=$1 and source='wms'", [
        a.orgId,
      ]);
      await a.query('delete from core.capability_settings where org_id=$1', [a.orgId]);
      const pair = await Promise.all([acceptSyncWakes(system), acceptSyncWakes(system)]);
      expect(pair.flat().filter((r) => r === 'delivered')).toHaveLength(4);
      expect(await acceptSyncWakes(system)).toEqual(Array(6).fill('empty'));
      expect(
        await a.query('select source from pulse.sync_state where org_id=$1 and last_run_at is null', [
          a.orgId,
        ]),
      ).toHaveLength(4);
      expect(
        await a.query(
          'select distinct org_id,consumer from core.event_deliveries where org_id in ($1,$2) and processed_at is not null',
          [a.orgId, b.orgId],
        ),
      ).toEqual([{ org_id: a.orgId, consumer: 'pulse' }]);
    } finally {
      vi.unstubAllEnvs();
      await a.query('delete from core.capability_settings where org_id=$1', [a.orgId]);
      await Promise.all([a.destroy(), b.destroy()]);
    }
  },
  60000,
);
