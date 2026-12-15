import { expect, it, vi } from 'vitest';
import { sql } from 'drizzle-orm';
import { publishWorkflow } from '@kitstak/events';
import { createTestOrgs, databaseAvailable } from './db-fixture';

it.skipIf(!(await databaseAvailable()))(
  'indexes shipment and payment revisions only for the selected Preview organization',
  async () => {
    const { db } = await import('@/server/db');
    const { accountActivity, drainAccountActivity } = await import('../account-activity');
    const fixture = await createTestOrgs([
      { key: 'one', users: { owner: 'owner' } },
      { key: 'two', users: { owner: 'owner' } },
    ]);
    const tenantId = fixture.orgs.one!.orgId;
    const other = fixture.orgs.two!.orgId;
    const customerId = crypto.randomUUID();
    const entityId = crypto.randomUUID();
    const occurredAt = new Date().toISOString();
    const common = { tenantId, entityId, occurredAt, actorId: null, entityVersion: 2 };
    const payment = {
      type: 'invoice.paid.v1',
      entityType: 'invoice',
      source: 'ledger',
      payload: {
        customerId,
        invoiceId: entityId,
        amountPaidCents: '100',
        balanceCents: '0',
        currency: 'USD',
        paidAt: occurredAt,
        sourceRefs: [] as never[],
      },
    } as const;

    try {
      vi.stubEnv('KITSTAK_CRM_EVENTS_PREVIEW_ORG', tenantId);
      vi.stubEnv('VERCEL_ENV', 'production');
      await db.execute(
        sql`insert into core.entitlements(org_id,module,status,source) values(${tenantId},'crm','active','manual'),(${tenantId},'ledger','active','manual'),(${tenantId},'wms','active','manual')`,
      );
      for (const entityVersion of [2, 1]) {
        await publishWorkflow(db, tenantId, 'ledger', {
          ...common,
          ...payment,
          entityVersion,
          eventId: crypto.randomUUID(),
        });
      }
      await publishWorkflow(db, tenantId, 'wms', {
        ...common,
        type: 'shipment.confirmed.v1',
        entityType: 'shipment',
        source: 'wms',
        eventId: crypto.randomUUID(),
        payload: {
          shipmentOrderId: entityId,
          customerId,
          shippedAt: occurredAt,
          units: 1,
          currency: 'USD',
          tracking: null,
          carrier: null,
          labelCostCents: null,
        },
      });
      expect(await drainAccountActivity()).toEqual([]);
      vi.stubEnv('VERCEL_ENV', 'preview');
      await db.execute(sql`insert into core.capability_settings(org_id,capability,enabled)
        values(${tenantId},'crm.ledger.balances',false),(${tenantId},'crm.wms.activity',false)`);
      expect(await drainAccountActivity()).toEqual(['held', 'held']);
      await db.execute(sql`delete from core.capability_settings where org_id=${tenantId}`);
      expect(await drainAccountActivity()).toEqual(['delivered', 'delivered', 'delivered']);
      expect(await drainAccountActivity()).toEqual([]);
      for (const kind of ['invoice.paid.v1', 'shipment.confirmed.v1'] as const) {
        expect(await accountActivity(db, tenantId, customerId, kind)).toEqual([
          { id: entityId, revision: '2', at: expect.any(String) },
        ]);
        expect(await accountActivity(db, tenantId, other, kind)).toEqual([]);
        expect(await accountActivity(db, other, customerId, kind)).toEqual([]);
      }
      const sibling = await db.execute(
        sql`select count(*)::int n from core.event_deliveries where org_id=${tenantId} and consumer='projects' and processed_at is null`,
      );
      // Only invoice events target Projects. Shipment confirmations target Ledger instead.
      expect(sibling.rows[0]?.n).toBe(2);
    } finally {
      vi.unstubAllEnvs();
      await db.execute(sql`delete from core.capability_settings where org_id=${tenantId}`);
      await fixture.cleanup();
    }
  },
  30000,
);
