import 'server-only';
import { sql } from 'drizzle-orm';
import type {
  InventoryReceived,
  ProductionCompleted,
  ShipmentConfirmed,
  TimeEntryApproved,
} from '@kitstak/contracts';
import { deliverWorkflow, deliveredLedgerEvent } from '@kitstak/events';
import { periodHolding } from './program-invoices';
import { searchPoLines } from './wms-purchase-orders';
import { listBills } from './bill-reads';
import { listInvoices } from './invoice-reads';
import { isUuid } from './_shared';
import { ledgerAllows } from '@kitstak/ledger-bridge/authorize';
import { routes } from '@/lib/routes';
import { db } from '@/server/db';
import { scoped } from '@/server/db/scope';
import { workflowPlans } from '@/server/entitlements';
import { ledgerAccessFor } from './access';
import type { DomainContext } from './_shared';

type Notice = InventoryReceived | ProductionCompleted | ShipmentConfirmed | TimeEntryApproved;
const sources = [
  [
    'production.completed.v1',
    'projects',
    'ledger.projects.programs',
    'invoice:write',
    'Review program output',
  ],
  ['inventory.received.v1', 'wms', 'ledger.wms.purchase_orders', 'bill:enter', 'Match the purchase order'],
  ['shipment.confirmed.v1', 'wms', 'ledger.wms.bills', 'invoice:write', 'Check fulfillment charges'],
  ['time_entry.approved.v1', 'crew', 'ledger.crew.agency_hours', 'bill:enter', 'Check agency hours'],
] as const;

function enabled(org: string) {
  return (
    !!org &&
    process.env.KITSTAK_LEDGER_EVENTS_PREVIEW_ORG === org &&
    (process.env.VERCEL_ENV === 'preview' || (!process.env.VERCEL_ENV && process.env.NODE_ENV === 'test'))
  );
}

// Facts at the time of the event only. Authoritative figures and present
// status are resolved by the existing bill match and invoice flows.
function review(event: Notice) {
  switch (event.type) {
    case 'production.completed.v1':
      if (event.payload.workOrderId !== null) throw new Error('Warehouse work belongs to WMS');
      return {
        reference: event.payload.programId,
        summary: `Program output on ${event.payload.workDate} was ${event.payload.unitsBuilt} units.`,
      };
    case 'inventory.received.v1': {
      const discrepancies = event.payload.lines.filter(
        (l) => l.damaged > 0 || l.expected !== l.received,
      ).length;
      return {
        reference: event.payload.purchaseOrderId,
        summary: `Purchase order received. Lines with damage or quantity differences: ${discrepancies}.`,
      };
    }
    case 'shipment.confirmed.v1':
      return {
        reference: event.payload.shipmentOrderId,
        summary:
          event.payload.labelCostCents === null
            ? 'Shipment confirmed without a reported label cost.'
            : 'Shipment confirmed with a reported label cost.',
      };
    case 'time_entry.approved.v1':
      return {
        reference: event.payload.siteId,
        summary: `Crew approved the week starting ${event.payload.weekStart}. Check current hours before paying.`,
      };
  }
}

/** Only commit the receipt with its immutable cue. Never post amounts or
 * recreate an invoice from an old notification. */
export const takeWorkflowReviews = scoped(async function takeWorkflowReviews(ctx: DomainContext) {
  if (
    !enabled(ctx.orgId) ||
    ctx.actorKind !== 'automation' ||
    ctx.userId !== 'automation' ||
    ctx.orgRole !== 'owner'
  )
    return [];
  const check = await workflowPlans(ctx.orgId);
  const results = [];
  for (const [kind, source, feature] of sources) {
    results.push(
      await deliverWorkflow(
        db,
        ctx.orgId,
        kind,
        'ledger',
        async () => check(source, feature),
        async (tx, event) => {
          const cue = review(event);
          await tx.execute(sql`insert into ledger.workflow_reviews(org_id,event_id,kind,reference,summary,occurred_at)
     values(${ctx.orgId},${event.eventId},${kind},${cue.reference},${cue.summary},${event.occurredAt})
     on conflict(org_id,event_id) do nothing`);
        },
      ),
    );
  }
  return results;
});

export const recentWorkflowReviews = scoped(async function recentWorkflowReviews(ctx: DomainContext) {
  if (!enabled(ctx.orgId) || ctx.actorKind !== 'user') return [];
  const access = await ledgerAccessFor(ctx);
  const check = await workflowPlans(ctx.orgId);
  const output = [];
  for (const [kind, source, feature, right, action] of sources) {
    if (!ledgerAllows(ctx, access.assignments, right) || !check(source, feature).allow) continue;
    const records = await db.execute<{ id: string; reference: string; summary: string; day: string }>(sql`
      select event_id::text as id,reference,summary,to_char(occurred_at at time zone 'UTC','YYYY-MM-DD') as day
      from ledger.workflow_reviews where org_id=${ctx.orgId} and kind=${kind}
      order by occurred_at desc,event_id desc limit 3`);
    for (const row of records.rows) output.push({ ...row, href: '/reviews/' + row.id, action });
  }
  return output;
});

/** A saved link is never authority. Resolve the original event in this tenant
 * and recheck both apps and the viewer before looking up current records. */
export const workflowReviewDetail = scoped(async function workflowReviewDetail(
  ctx: DomainContext,
  id: string,
) {
  if (!enabled(ctx.orgId) || ctx.actorKind !== 'user' || !isUuid(id)) return null;
  const access = await ledgerAccessFor(ctx);
  const check = await workflowPlans(ctx.orgId);
  const result = await db.execute<{
    kind: string;
    reference: string;
  }>(sql`
 select r.kind,r.reference from ledger.workflow_reviews r
 where r.org_id=${ctx.orgId} and r.event_id=${id}`);
  const row = result.rows[0];
  const route = sources.find(([kind]) => kind === row?.kind);
  if (!row || !route || !ledgerAllows(ctx, access.assignments, route[3]) || !check(route[1], route[2]).allow)
    return null;
  const event = await deliveredLedgerEvent(db, ctx.orgId, id, route[0]);
  if (!event) return null;
  if (event.type === 'production.completed.v1' && event.payload.workOrderId !== null) return null;
  const cue = review(event);
  if (cue.reference !== row.reference) return null;
  const common = { ...cue, title: route[4] };
  if (event.type === 'production.completed.v1') {
    const settings = await db.execute<{ cadence: 'monthly' | 'weekly'; weekday: number | null }>(sql`
     select cadence,weekday from ledger.program_billing where org_id=${ctx.orgId} and program_id=${cue.reference}::uuid`);
    const plan = settings.rows[0];
    const period = periodHolding(event.payload.workDate, plan?.cadence ?? 'monthly', plan?.weekday ?? 1);
    return {
      redirect:
        routes.newInvoice() + '?' + new URLSearchParams({ from: 'program', program: cue.reference, period }),
    };
  }
  if (event.type === 'shipment.confirmed.v1') {
    if (!ledgerAllows(ctx, access.assignments, 'money:read')) return null;
    const list = await listInvoices(ctx, { tab: 'all', customerId: event.payload.customerId });
    const links = list.rows
      .filter((i) => i.source === 'wms' && i.kind === 'invoice' && i.status !== 'void')
      .map((i) => ({
        href: routes.invoice(i.number ?? i.id),
        label: [i.customerName, i.number ?? 'Draft', i.issueDate, i.status].join(' · '),
      }));
    return {
      ...common,
      links,
      description:
        'Warehouse invoices among the latest 200 documents for this customer. Check the shipment reference before attributing a charge.',
    };
  }
  const po =
    event.type === 'inventory.received.v1'
      ? await searchPoLines(ctx, '', 100, event.payload.purchaseOrderId)
      : [];
  const filter =
    event.type === 'time_entry.approved.v1'
      ? { week: event.payload.weekStart }
      : { poLines: po.map((l) => l.id) };
  const bills = await listBills(ctx, { tab: 'all', review: filter });
  const links = bills.rows
    .filter((b) => b.status !== 'void')
    .map((b) => ({
      href: '/bills/' + encodeURIComponent(b.number ?? b.id),
      label: [b.vendorName, b.number ?? 'Draft', b.billDate, b.status].join(' · '),
    }));
  const description =
    'week' in filter
      ? 'Agency bills dated for this Crew week across sites. Open a bill to check the agency and approved hours.'
      : po.length
        ? 'Bills linked to the first 100 lines of purchase order ' +
          po[0]!.poCode +
          '. Open a bill to compare receipts.'
        : 'No active purchase order lines available for this receipt.';
  return { ...common, links, description };
});
