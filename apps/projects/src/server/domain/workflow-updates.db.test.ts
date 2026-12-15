import { randomUUID } from 'node:crypto';
import { it, expect, vi } from 'vitest';
import { createTestOrg, databaseReady } from '@/test/db';
import { acceptProjectUpdates, pendingWorkflowOrgs, projectUpdates } from './workflow-updates';
import { listOrgPeople } from './people';
import { countLinkedWork } from './links';
import {
  listRecordTriggers,
  updateRecordTrigger,
  deleteRecordTrigger,
  runRecordTriggers,
} from '../integrations/record-triggers';

it('schedules idle deal recipients independently of the Projects observations gate in Preview only', () => {
  try {
    vi.stubEnv('KITSTAK_PROJECTS_EVENTS_PREVIEW_ORG', 'one');
    vi.stubEnv('KITSTAK_DEAL_WON_PREVIEW_ORG', 'two');
    vi.stubEnv('VERCEL_ENV', 'preview');
    expect([...pendingWorkflowOrgs(['one'])]).toEqual(['one', 'two']);
    vi.stubEnv('VERCEL_ENV', 'production');
    expect([...pendingWorkflowOrgs(['three'])]).toEqual(['three']);
  } finally {
    vi.unstubAllEnvs();
  }
});

it.skipIf(!(await databaseReady(['core.event_deliveries', 'pm.workflow_updates'])))(
  'accepts four Projects routes once, preserving other workspaces and destination claims',
  async () => {
    const org = await createTestOrg('inbox'),
      other = await createTestOrg('other');
    const id = org.orgId;
    try {
      const owner = await org.member('owner'),
        actor = { ...owner, actorKind: 'integration' as const };
      const purchaseOrderId = randomUUID();
      const key = randomUUID(),
        day = '2026-12-14',
        now = day + 'T00:00:00Z';
      await org.query(
        `with p as (insert into pm.projects(org_id,key,name,position) values($1,'WS','QA','a0') returning id)
        insert into pm.integration_links(org_id,project_id,target_type,target_id,cached_status)
        select $1,p.id,'wms_receipt',t,'Old' from p cross join unnest(array[$2,$3]::text[]) t`,
        [id, key, purchaseOrderId],
      );
      expect(await countLinkedWork(owner, 'wms_receipt', [purchaseOrderId])).toEqual({
        [purchaseOrderId]: { tasks: 0, projects: 1 },
      });
      expect(await countLinkedWork(await org.member('guest'), 'wms_receipt', [purchaseOrderId])).toEqual({});
      expect(await countLinkedWork(await other.member('owner'), 'wms_receipt', [purchaseOrderId])).toEqual(
        {},
      );
      const cases = [
        [
          'work_order.released.v1',
          'wms',
          {
            workOrderId: key,
            code: 'WO',
            buildId: key,
            customerId: key,
            kitItemId: key,
            quantity: 3,
            warehouseId: key,
            dueOn: null,
          },
        ],
        [
          'inventory.received.v1',
          'wms',
          {
            receiptId: key,
            purchaseOrderId,
            customerId: key,
            lines: [{ itemId: key, expected: 10, received: 9, damaged: 0 }],
            receivedAt: now,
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
                personId: owner.userId,
                workDate: day,
                laborClassId: null,
                jobId: null,
                regular: 800,
                overtime: 15,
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
            amountPaidCents: '12345',
            balanceCents: '0',
            currency: 'USD',
            paidAt: now,
            sourceRefs: ['reference'],
          },
        ],
      ] as const;
      vi.stubEnv('ENTITLEMENTS_DEV_ALLOW_ALL', '0');
      vi.stubEnv('KITSTAK_PROJECTS_EVENTS_PREVIEW_ORG', id);
      for (const o of [org, other]) {
        for (const [type, source, payload] of cases) {
          const eventId = randomUUID(),
            entityId = source === 'crew' ? key + ':' + day : key;
          const body = {
            type,
            source,
            payload,
            eventId,
            entityId,
            entityType: type.split('.')[0],
            actorId: null,
            tenantId: o.orgId,
            occurredAt: now,
            entityVersion: 1,
          };
          await o.query(
            'insert into core.event_outbox(id,org_id,kind,source,entity_id,body) values($1,$2,$3,$4,$5,$6)',
            [eventId, o.orgId, type, source, entityId, body],
          );
          await o.query(
            "insert into core.event_deliveries(org_id,event_id,consumer) values($1,$2,'projects'),($1,$2,'pulse')",
            [o.orgId, eventId],
          );
        }
      }
      await org.query(
        "insert into core.entitlements(org_id,module,status,source) select $1,m,'active','manual' from unnest(array['projects','ledger','crew','wms']) m",
        [id],
      );
      vi.stubEnv('VERCEL_ENV', 'production');
      expect(await acceptProjectUpdates(actor)).toEqual([]);
      vi.stubEnv('VERCEL_ENV', 'preview');
      expect(await acceptProjectUpdates(owner)).toEqual([]);
      await org.query(
        "insert into core.capability_settings(org_id,capability,enabled) values($1,'projects.labor.track',false)",
        [id],
      );
      expect(await acceptProjectUpdates(actor)).toEqual(['delivered', 'delivered', 'held', 'delivered']);
      expect(await projectUpdates(owner)).toHaveLength(3);
      await org.query('delete from core.capability_settings where org_id=$1', [id]);
      const concurrent = await Promise.all([acceptProjectUpdates(actor), acceptProjectUpdates(actor)]);
      expect(concurrent.flat().filter((x) => x === 'delivered')).toHaveLength(1);
      const updates = await projectUpdates(owner);
      expect(
        await org.query(
          'select target_id from pm.integration_links where org_id=$1 and cached_status is null',
          [id],
        ),
      ).toEqual([{ target_id: purchaseOrderId }]);
      expect(updates).toHaveLength(4);
      expect(updates.map((u) => u.kind).sort()).toEqual(cases.map(([kind]) => kind).sort());
      expect(updates.map((x) => x.text)).toEqual(
        expect.arrayContaining([
          expect.stringContaining('8.15'),
          expect.stringContaining('3 units'),
          expect.stringContaining('1 of 1'),
          expect.stringContaining('Invoice payment'),
        ]),
      );
      expect(JSON.stringify(updates)).not.toMatch(/12345|personId|jobHundredths/);
      expect(await projectUpdates(await org.member('member'))).toEqual([]);
      expect(await projectUpdates(await other.member('owner'))).toEqual([]);
      expect(
        await org.query(
          'select distinct org_id,consumer from core.event_deliveries where org_id in ($1,$2) and processed_at is not null',
          [id, other.orgId],
        ),
      ).toEqual([{ org_id: id, consumer: 'projects' }]);
    } finally {
      vi.unstubAllEnvs();
      await org.query('delete from core.capability_settings where org_id=$1', [id]);
      await Promise.all([org.destroy(), other.destroy()]);
    }
  },
  60000,
);
it.skipIf(!(await databaseReady(['pm.record_triggers'])))(
  'protects the directory and prevents managing another creator’s rules',
  async () => {
    const org = await createTestOrg('recipe-gate');
    try {
      const guest = await org.member('guest'),
        member = await org.member('member'),
        creator = await org.member('member');
      expect(await listOrgPeople(guest)).toEqual([]);
      const [row] = await org.query<{ id: string }>(
        `insert into pm.record_triggers(org_id,kind,name,config,created_by) values($1,'crm_deal_won','Test','{"templateId":"builtin:sales-handoff"}',$2) returning id`,
        [org.orgId, creator.userId],
      );
      const id = row!.id;
      await expect(listRecordTriggers(guest)).rejects.toMatchObject({ code: 'FORBIDDEN' });
      expect(await listRecordTriggers(member)).toEqual([]);
      expect(await listRecordTriggers(creator)).toHaveLength(1);
      await expect(updateRecordTrigger(member, id, { enabled: false })).rejects.toMatchObject({
        code: 'NOT_FOUND',
      });
      await expect(deleteRecordTrigger(member, id)).rejects.toMatchObject({ code: 'NOT_FOUND' });
      expect(await runRecordTriggers(member, { manual: true, force: true, triggerId: id })).toBe(0);
      await updateRecordTrigger(creator, id, { enabled: false });
      expect(await org.query('select enabled from pm.record_triggers where org_id=$1', [org.orgId])).toEqual([
        { enabled: false },
      ]);
    } finally {
      await org.destroy();
    }
  },
);
