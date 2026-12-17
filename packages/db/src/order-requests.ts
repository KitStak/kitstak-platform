import { crmRead, singleAccountId } from './crm-read';
import { sql } from 'drizzle-orm';
import { dealFacts } from './crm-deal-facts';
import { queryFirst, type Executor } from './programs/executor';
import { linkRecords } from './record-links';

export type OrderOrigin = 'deal' | 'build';
export interface RequestedBuild {
  readonly kitProductId: string | null;
  readonly coreItemId: string | null;
  readonly remainingUnits: number;
}
type Identity = { orgId: string; userId: string };
type Request = Identity & { source: OrderOrigin; sourceId: string; customerId: string; containerId?: string };
type RequestRow = { id: string; source_id: string; container_id: string | null; target_id: string | null };

// Compare locked revisions inside the WMS transaction. Keep native values out of Core.
async function sourceVersion(
  tx: Executor,
  r: Request,
): Promise<{ revision: string; build?: RequestedBuild } | null> {
  const { orgId, userId, sourceId, customerId } = r;
  const active = await queryFirst<{ version: number }>(
    tx,
    sql`select c.version from core.customers c join core.member m on m.organization_id=c.org_id where c.org_id=${orgId} and c.id=${customerId} and c.deleted_at is null and c.status='Active' and m.user_id=${userId} and m.role !~* '(^|,)[[:space:]]*deactivated:' for share of c,m`,
  );
  if (!active) return null;
  if (r.source === 'deal') {
    const locked = await queryFirst<{ revision: string }>(
      tx,
      sql`select encode(sha256(convert_to(jsonb_build_array(
        ${active.version}::bigint,d.board_id,extract(epoch from d.updated_at),d.values,a.id,a.board_id,
        extract(epoch from a.updated_at))::text,'UTF8')),'hex') revision
      from ${crmRead.items(orgId)} d
      join ${crmRead.boards(orgId)} b on b.org_id=d.org_id and b.id=d.board_id and b.kind='deals'
      join ${crmRead.items(orgId)} a on a.org_id=d.org_id and a.id::text=${singleAccountId(sql`d.values`)}
      join ${crmRead.boards(orgId)} ab on ab.org_id=d.org_id and ab.id=a.board_id and ab.kind='accounts'
      join ${crmRead.customer_links(orgId)} l on l.org_id=a.org_id and l.item_id=a.id and l.board_id=a.board_id
      where d.org_id=${orgId} and d.id=${sourceId} and l.core_customer_id=${customerId}
        and d.parent_item_id is null and d.archived_at is null and d.deleted_at is null
        and a.parent_item_id is null and a.archived_at is null and a.deleted_at is null
        and b.archived_at is null and b.deleted_at is null
        and ab.archived_at is null and ab.deleted_at is null
      for share of d,a,l,b,ab`,
    );
    if (!locked) return null;
    const facts = await dealFacts(tx, orgId, sourceId);
    return !!facts?.won && facts.coreCustomerId === customerId && !!facts.accountItemId
      ? { revision: locked.revision }
      : null;
  }
  const build = await queryFirst<{
    revision: string;
    product: string | null;
    item: string | null;
    units: string;
  }>(
    tx,
    sql`select encode(sha256(convert_to(jsonb_build_array(
      ${active.version}::bigint,t.status_id,extract(epoch from t.updated_at),b.version,b.variant_id,
      b.planned_qty,b.built_qty,b.prior_qty,b.build_date,p.id,v.wms_product_id,v.core_item_id
    )::text,'UTF8')),'hex') revision, v.wms_product_id product,v.core_item_id item,
    floor(b.planned_qty-b.built_qty-b.prior_qty)::text units
    from pm.tasks t
    join pm.builds b on b.org_id=t.org_id and b.task_id=t.id and b.container_id=t.project_id
    join pm.statuses s on s.org_id=t.org_id and s.id=t.status_id and s.project_id=t.project_id
    join pm.projects p on p.org_id=t.org_id and p.id=t.project_id
    left join lateral (
      select id,wms_product_id,core_item_id from pm.program_variants
      where org_id=b.org_id and id=b.variant_id and program_id=b.program_id and deleted_at is null
      for share
    ) v on true
    where t.org_id=${orgId} and t.id=${sourceId} and s.category not in ('done','cancelled')
      and b.finished_on is null and t.kind='build' and p.id=${r.containerId ?? null}::uuid
      and t.deleted_at is null and t.completed_at is null and p.deleted_at is null and p.archived_at is null
      and p.crm_customer_id=${customerId} and b.planned_qty-b.built_qty-b.prior_qty>=1 and not b.closed_short
      and (b.variant_id is null or v.id is not null)
    for share of t,b,p,s`,
  );
  if (!build) return null;
  return {
    revision: build.revision,
    build: { kitProductId: build.product, coreItemId: build.item, remainingUnits: Number(build.units) },
  };
}
/** Caller must authorize the native source before issuing a short lived request. */
export function requestOrder(db: Executor, r: Request) {
  return db.transaction(async (tx) => {
    if (r.source === 'build' && !r.containerId) return null;
    const version = await sourceVersion(tx, r);
    if (!version) return null;
    const key = sql`org_id=${r.orgId} and source=${r.source} and source_id=${r.sourceId}`;
    const issued = await queryFirst<RequestRow>(
      tx,
      sql`insert into core.order_requests(org_id,source,source_id,customer_id,requested_by,container_id,source_version)
 values(${r.orgId},${r.source},${r.sourceId},${r.customerId},${r.userId},${r.containerId ?? null},${version.revision})
 on conflict(org_id,source,source_id) do update set id=gen_random_uuid(),source_version=excluded.source_version,container_id=excluded.container_id,requested_by=excluded.requested_by,customer_id=excluded.customer_id,expires_at=excluded.expires_at
 where core.order_requests.target_id is null and (core.order_requests.expires_at<=now() or
 core.order_requests.source_version is distinct from excluded.source_version) returning id,source_id,target_id,container_id`,
    );
    if (issued) return { ...issued, issued: true };
    return queryFirst<RequestRow & { issued: boolean }>(
      tx,
      sql`select id,source_id,target_id,container_id,false as issued from core.order_requests where ${key} and container_id is not distinct from ${r.containerId ?? null}::uuid and customer_id=${r.customerId} and requested_by=${r.userId}`,
    );
  });
}
/** The WMS handler owns this transaction, including inventory, audit and the canonical edge. */
export async function fulfillOrder<T extends { id: string }>(
  tx: Executor,
  who: Identity,
  source: OrderOrigin,
  requestId: string,
  customerId: string,
  create: (build?: RequestedBuild) => Promise<T>,
) {
  if (!/^[a-f0-9]{8}(-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i.test(requestId)) return null;
  const row = await queryFirst<RequestRow & { source_version: string | null }>(
    tx,
    sql`select id,source_id,target_id,container_id,source_version from core.order_requests where id=${requestId} and org_id=${who.orgId} and requested_by=${who.userId} and source=${source} and customer_id=${customerId} and expires_at>now() and target_id is null for update`,
  );
  if (!row?.source_version) return null;
  const live = await sourceVersion(tx, {
    ...who,
    source,
    sourceId: row.source_id,
    containerId: row.container_id ?? undefined,
    customerId,
  });
  if (!live || row.source_version !== live.revision) return null;
  const order = await create(live.build);
  await linkRecords(tx, {
    orgId: who.orgId,
    from: { type: source === 'deal' ? 'crm_deal' : 'pm_build', id: row.source_id },
    to: { type: source === 'deal' ? 'wms_shipment_order' : 'wms_work_order', id: order.id },
    createdBy: who.userId,
    meta: { requestId },
  });
  await tx.execute(
    sql`update core.order_requests set target_id=${order.id},completed_at=now() where org_id=${who.orgId} and id=${requestId}`,
  );
  return order;
}
