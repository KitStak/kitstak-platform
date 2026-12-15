import 'server-only';
import { sql } from 'drizzle-orm';
import { deliverWorkflow } from '@kitstak/events';
import {
  getEntitlementsFresh,
  disabledFeatures,
  moduleAccess,
  type EntitlementsDb,
} from '@kitstak/entitlements';
import { db, type Executor } from '@/server/db';

export function tracksAccountActivity(org: string) {
  return (
    !!org &&
    process.env.KITSTAK_CRM_EVENTS_PREVIEW_ORG === org &&
    (process.env.VERCEL_ENV === 'preview' || (!process.env.VERCEL_ENV && process.env.NODE_ENV === 'test'))
  );
}
const sources = [
  ['invoice.paid.v1', 'ledger', 'crm.ledger.balances'],
  ['shipment.confirmed.v1', 'wms', 'crm.wms.activity'],
] as const;

/** Scheduler only. Persist the highest revision without copying financial,
 * address, tracking or user data into the CRM activity index. */
export async function drainAccountActivity() {
  const org = process.env.KITSTAK_CRM_EVENTS_PREVIEW_ORG;
  if (!org || !tracksAccountActivity(org)) return [];
  const results = [];
  for (const [kind, source, feature] of sources) {
    for (let i = 0; i < 10; i++) {
      const result = await deliverWorkflow(
        db,
        org,
        kind,
        'crm',
        async (tx) => {
          const reader = tx as unknown as EntitlementsDb;
          const plans = await getEntitlementsFresh(reader, org);
          for (const level of [moduleAccess(plans.crm), moduleAccess(plans[source])]) {
            if (level !== 'full') return { allow: false, layer: 'entitlement', code: 'plan.' + level };
          }
          const disabled = await disabledFeatures(reader, org);
          if (['crm.app', source + '.app', feature].some((k) => disabled.has(k)))
            return { allow: false, layer: 'configuration', code: 'disabled' };
          return { allow: true };
        },
        async (tx, event) => {
          if (event.entityVersion === null) throw new Error('A revision is required for account activity');
          if (
            event.type === 'invoice.paid.v1' &&
            (event.payload.balanceCents !== '0' || event.payload.amountPaidCents === '0')
          )
            throw new Error('Invalid paid amount');
          const at = event.type === 'invoice.paid.v1' ? event.payload.paidAt : event.payload.shippedAt;
          const written =
            await tx.execute(sql`insert into crm.workflow_activity(org_id,kind,entity_id,customer_id,version,event_id,occurred_at)
      values(${org},${kind},${event.entityId},${event.payload.customerId},${event.entityVersion},${event.eventId},${at})
      on conflict(org_id,kind,entity_id) do update set customer_id=excluded.customer_id,
      version=excluded.version,event_id=excluded.event_id,occurred_at=excluded.occurred_at
      where crm.workflow_activity.version<excluded.version returning event_id`);
          if (event.type === 'invoice.paid.v1' && (written as { rows: unknown[] }).rows.length) {
            const { recordPaidReviews } = await import('@/server/automations-engine/paid-reviews');
            await recordPaidReviews(tx, event);
          }
        },
      );
      if (result === 'empty') break;
      results.push(result);
      if (result === 'held') break;
    }
  }
  return results;
}

export async function accountActivity(
  reader: Executor,
  org: string,
  customer: string,
  kind: (typeof sources)[number][0],
) {
  if (!tracksAccountActivity(org)) return [];
  const result = await reader.execute<{ id: string; revision: string; at: string }>(sql`
  select entity_id as id,version::text as revision,to_char(occurred_at at time zone 'UTC','YYYY-MM-DD"T"HH24:MI:SS"Z"') as at
   from crm.workflow_activity where org_id=${org} and customer_id=${customer} and kind=${kind}
   order by occurred_at desc,event_id limit 50`);
  return result.rows;
}
