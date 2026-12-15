import { randomUUID } from 'node:crypto';
import { it, expect, vi } from 'vitest';
import { sql } from 'drizzle-orm';
import { db } from '@/server/db';
import { withOrg } from '@/server/db/scope';
import { createTestOrg, databaseReady } from '@/test/db';
import { recentWorkflowReviews, takeWorkflowReviews, workflowReviewDetail } from './workflow-reviews';

it.skipIf(!(await databaseReady()))(
  'restricts four receipt types to the right plan, app, reader and organization and projects each once',
  async () => {
    const org = await createTestOrg('ledger-review'),
      other = await createTestOrg('ledger-review');
    try {
      vi.stubEnv('LEDGER_DB_GUARD', '1');
      vi.stubEnv('ENTITLEMENTS_DEV_ALLOW_ALL', '0');
      const owner = await org.member('owner'),
        member = await org.member('member');
      const worker = { ...owner, userId: 'automation', actorKind: 'automation' as const };
      const key = randomUUID(),
        day = '2026-12-14',
        now = day + 'T00:00:00Z';
      const events = [
        [
          'production.completed.v1',
          'projects',
          { programId: key, buildId: key, variantId: key, unitsBuilt: 3, workDate: day, workOrderId: null },
        ],
        [
          'inventory.received.v1',
          'wms',
          {
            receiptId: key,
            purchaseOrderId: key,
            customerId: key,
            lines: [{ itemId: key, expected: 3, received: 1, damaged: 1 }],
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
            labelCostCents: '450',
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
                personId: member.userId,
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
      ] as const;
      for (const target of [org, other])
        for (const [type, source, payload] of events) {
          const eventId = randomUUID(),
            entityId = source === 'crew' ? key + ':' + day : key;
          const body = {
            eventId,
            entityId,
            tenantId: target.orgId,
            type,
            source,
            entityType: type.split('.')[0],
            actorId: null,
            entityVersion: 1,
            occurredAt: now,
            payload,
          };
          await target.query(
            'insert into core.event_outbox(id,org_id,kind,source,entity_id,body) values($1,$2,$3,$4,$5,$6)',
            [eventId, target.orgId, type, source, entityId, body],
          );
          await target.query(
            "insert into core.event_deliveries(org_id,event_id,consumer) values($1,$2,'ledger'),($1,$2,'pulse')",
            [target.orgId, eventId],
          );
        }
      await org.query(
        "insert into core.entitlements(org_id,module,status,source) select $1,m,'active','manual' from unnest(array['ledger','projects','crew','wms']) m",
        [org.orgId],
      );
      vi.stubEnv('KITSTAK_LEDGER_EVENTS_PREVIEW_ORG', org.orgId);
      vi.stubEnv('VERCEL_ENV', 'production');
      expect(await takeWorkflowReviews(worker)).toEqual([]);
      vi.stubEnv('VERCEL_ENV', 'preview');
      expect(await takeWorkflowReviews(owner)).toEqual([]);
      expect(await takeWorkflowReviews({ ...worker, orgId: other.orgId })).toEqual([]);
      await org.query(
        "insert into core.capability_settings(org_id,capability,enabled) values($1,'ledger.wms.bills',false)",
        [org.orgId],
      );
      expect(await takeWorkflowReviews(worker)).toEqual(['delivered', 'delivered', 'held', 'delivered']);
      await org.query('delete from core.capability_settings where org_id=$1', [org.orgId]);
      const drains = await Promise.all([takeWorkflowReviews(worker), takeWorkflowReviews(worker)]);
      expect(drains.flat().filter((v) => v === 'delivered')).toHaveLength(1);
      expect(await takeWorkflowReviews(worker)).toEqual(Array(4).fill('empty'));
      const reviews = await recentWorkflowReviews(owner);
      expect(reviews).toHaveLength(4);
      expect(reviews[0]?.summary).toContain('3 units');
      expect(reviews[1]?.summary).toContain('differences: 1');
      expect(reviews[2]?.summary).toContain('with a reported label cost');
      expect(reviews[3]?.summary).toContain(day);
      for (const r of reviews) expect(r.href).toBe('/reviews/' + r.id);
      expect(await workflowReviewDetail(owner, reviews[0]!.id)).toEqual({
        redirect: '/invoices/new?from=program&program=' + key + '&period=2026-12',
      });
      expect(await workflowReviewDetail(owner, reviews[1]!.id)).toMatchObject({ reference: key, links: [] });
      expect(await workflowReviewDetail(owner, reviews[2]!.id)).toMatchObject({ reference: key, links: [] });
      expect(await workflowReviewDetail(owner, reviews[3]!.id)).toMatchObject({ reference: key, links: [] });
      expect(await workflowReviewDetail(member, reviews[0]!.id)).toBeNull();
      await org.query(
        "insert into ledger.program_billing(org_id,program_id,cadence,weekday) values($1,$2,'weekly',0)",
        [org.orgId, key],
      );
      expect(await workflowReviewDetail(owner, reviews[0]!.id)).toEqual({
        redirect: '/invoices/new?from=program&program=' + key + '&period=2026-12-13',
      });
      await org.query("insert into core.customers(id,org_id,name,code) values($1,$2,'Customer','REV')", [
        key,
        org.orgId,
      ]);
      await org.query(
        "insert into ledger.invoices(id,org_id,customer_id,issue_date,source) values($1,$2,$1,$3,'wms')",
        [key, org.orgId, day],
      );
      await org.query(
        "insert into core.vendors(id,org_id,name,kinds) values($1,$2,'Agency',array['temp_agency'])",
        [key, org.orgId],
      );
      await org.query(
        'insert into ledger.bills(id,org_id,vendor_id,bill_date,agency_week_start) values($1,$2,$1,$3,$3), (gen_random_uuid(),$2,$1,$3,$3::date+7)',
        [key, org.orgId, day],
      );
      expect(await workflowReviewDetail(owner, reviews[2]!.id)).toMatchObject({
        links: [{ href: '/invoices/' + key }],
      });
      expect(await workflowReviewDetail(owner, reviews[3]!.id)).toMatchObject({
        links: [{ href: '/bills/' + key }],
      });
      expect(await workflowReviewDetail(owner, randomUUID())).toBeNull();
      expect(JSON.stringify(reviews)).not.toContain(member.userId);
      expect(await recentWorkflowReviews(member)).toEqual([]);
      await org.query(
        "insert into core.capability_settings(org_id,capability,enabled) values($1,'ledger.wms.bills',false)",
        [org.orgId],
      );
      expect(await recentWorkflowReviews(owner)).toHaveLength(3);
      expect(await workflowReviewDetail(owner, reviews[2]!.id)).toBeNull();
      const observed = await withOrg(other.orgId, async () =>
        db.execute(
          sql`select current_user as actor,(select count(*)::int from ledger.workflow_reviews where org_id=${org.orgId}) as n`,
        ),
      );
      expect(observed.rows).toEqual([{ actor: 'ledger_app', n: 0 }]);
      // Only the purge transaction may remove a review, even in this organization.
      const removed = await withOrg(org.orgId, async () =>
        db.execute(sql`delete from ledger.workflow_reviews where org_id=${org.orgId} returning event_id`),
      );
      expect(removed.rows).toEqual([]);
      expect(
        await org.query(
          'select org_id,consumer,count(*)::int n from core.event_deliveries where org_id in ($1,$2) and processed_at is not null group by org_id,consumer',
          [org.orgId, other.orgId],
        ),
      ).toEqual([{ org_id: org.orgId, consumer: 'ledger', n: 4 }]);
    } finally {
      vi.unstubAllEnvs();
      await org.query('delete from core.capability_settings where org_id=$1', [org.orgId]);
      await Promise.all([org.destroy(), other.destroy()]);
    }
  },
  60000,
);
