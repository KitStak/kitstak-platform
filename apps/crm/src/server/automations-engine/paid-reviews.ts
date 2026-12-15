import 'server-only';
import { sql } from 'drizzle-orm';
import type { Executor, deliverWorkflow } from '@kitstak/events';
type InvoicePaid = Parameters<Parameters<typeof deliverWorkflow<'invoice.paid.v1'>>[5]>[1];
import {
  confirmedInvoicePayments,
  getCustomerBalances,
  rowsOf,
  type BridgeExecutor,
} from '@kitstak/ledger-bridge';
import {
  getEntitlementsFresh,
  disabledFeatures,
  moduleAccess,
  type EntitlementsDb,
} from '@kitstak/entitlements';
import type { ServiceContext } from '@/server/services/context';
import { tracksAccountActivity } from '@/server/services/account-activity';

export const PAID = 'account_invoice_paid';
export const REVIEW = 'record_payment_review';

export function reviewOnly(recipe: { conditions: readonly unknown[]; actions: readonly { type: string }[] }) {
  return recipe.conditions.length === 0 && recipe.actions.length === 1 && recipe.actions[0]?.type === REVIEW;
}

export async function canReview(ctx: ServiceContext) {
  if (!ctx.userId || !ctx.roles.includes('owner') || !tracksAccountActivity(ctx.orgId)) return false;
  const db = ctx.db as unknown as EntitlementsDb;
  const plans = await getEntitlementsFresh(db, ctx.orgId);
  if (moduleAccess(plans.crm) !== 'full' || moduleAccess(plans.ledger) !== 'full') return false;
  const off = await disabledFeatures(db, ctx.orgId);
  if (['crm.app', 'ledger.app', 'crm.ledger.balances'].some((k) => off.has(k))) return false;
  const grant = await getCustomerBalances(
    ctx.db as unknown as BridgeExecutor,
    { orgId: ctx.orgId, userId: ctx.userId },
    { coreCustomerIds: [] },
  );
  return grant.available && !grant.moneyHidden;
}

export async function visibleRecipes<T>(
  ctx: ServiceContext,
  rows: T[],
  select: (row: T) => { trigger: { type: string }; createdBy: string | null },
) {
  if (!rows.some((r) => select(r).trigger.type === PAID)) return rows;
  const show = await canReview(ctx);
  return rows.filter((r) => select(r).trigger.type !== PAID || (show && select(r).createdBy === ctx.userId));
}

// The account-activity transaction owns the delivery claim and has already
// checked the current plans, switches and monotonic revision. No generic
// dispatch, item update, email, webhook or other recipe action runs here.
export async function recordPaidReviews(tx: Executor, e: InvoicePaid) {
  const org = e.tenantId;
  if (
    !tracksAccountActivity(org) ||
    e.entityVersion === null ||
    e.entityId !== e.payload.invoiceId ||
    e.payload.balanceCents !== '0' ||
    e.payload.amountPaidCents === '0'
  )
    return;
  const recipes = rowsOf<{ id: string; board: string; creator: string }>(
    await tx.execute(sql`
 select a.id,a.board_id as board,a.created_by as creator
 from crm.automations a join crm.boards b on b.id=a.board_id and b.org_id=a.org_id
 join core.member m on m.organization_id=a.org_id and m.user_id=a.created_by
 where a.org_id=${org} and a.enabled and a.deleted_at is null and a.updated_at<=${e.occurredAt}::timestamptz
 and a.trigger='{"type":"account_invoice_paid","config":{}}'::jsonb
 and a.actions='[{"type":"record_payment_review","config":{}}]'::jsonb and a.conditions='[]'::jsonb
 and b.kind='accounts' and b.deleted_at is null and b.archived_at is null
 and 'owner'=any(string_to_array(m.role,',')) and m.role !~* 'deactivated:'
 order by a.id for update of a`),
  );
  for (const row of recipes) {
    const confirmed = await confirmedInvoicePayments(
      tx,
      { orgId: org, userId: row.creator },
      e.payload.customerId,
      [{ id: e.entityId, revision: String(e.entityVersion), at: e.payload.paidAt }],
    );
    if (!confirmed.length) continue;
    await tx.execute(sql`with recorded as (
 insert into crm.automation_runs(org_id,automation_id,board_id,item_id,status,trigger_event,result,started_at,finished_at,duration_ms)
 select i.org_id,${row.id},i.board_id,i.id,'succeeded',
 jsonb_build_object('type','account_invoice_paid','eventId',${e.eventId}::text),
 '{"actions":[{"type":"record_payment_review"}]}'::jsonb,now(),now(),0
 from crm.items i join crm.customer_links c on c.org_id=i.org_id and c.board_id=i.board_id and c.item_id=i.id
 where i.org_id=${org} and i.board_id=${row.board} and c.core_customer_id=${e.payload.customerId}
 and i.parent_item_id is null and i.deleted_at is null and i.archived_at is null
 and not exists(select 1 from crm.automation_runs r where r.org_id=i.org_id and r.automation_id=${row.id}
 and r.item_id=i.id and r.trigger_event->>'eventId'=${e.eventId})
 returning id)
 update crm.automations set run_count=run_count+(select count(*) from recorded), last_run_at=now()
 where org_id=${org} and id=${row.id} and exists(select from recorded)`);
  }
}
