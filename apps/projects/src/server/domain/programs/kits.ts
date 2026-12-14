/**
 * Kit reads for a program (docs/programs/SPEC.md 6.3, 4.2 `kits.ts`): WMS capacity for a
 * variant's kit, shortages for a build, the planner capacity tint, and the Link kit picker
 * (only the program client's kits). Read only, fail soft.
 */
import { crmRead } from '@kitstak/db/crm-read';
import 'server-only';
import { and, eq, isNull, sql } from 'drizzle-orm';
import { listRecordLinks } from '@kitstak/db/record-links';
import { db } from '@/server/db';
import { builds, programVariants, type Project } from '@/server/db/schema';
import { notFound } from '@/server/errors';
import { getCustomers } from '@/server/integrations/customers';
import { tableExists } from '@/server/integrations/detect';
import { variantKitCapacity, variantKitShortages } from '@/server/integrations/wms-kits';
import type { IsoDate } from '@/lib/program-types';
import type { DomainContext } from '../_shared';
import { requireTask } from '../access';
import { shared } from './_program';
import { requireProgram } from './access';

const UUID = /^[0-9a-f-]{36}$/i;
const PICKER_LIMIT = 1000;

export interface KitPickerItem {
  readonly id: string;
  readonly customerId: string;
  readonly sku: string;
  readonly name: string;
}

export interface ProgramKitPicker {
  /** The program's client (a core customer), or null when none is mapped. */
  readonly client: { readonly id: string; readonly name: string } | null;
  readonly items: readonly KitPickerItem[];
}

/**
 * The program's client as a core customer id: the program's own client, else a linked client,
 * else the client its linked CRM account maps to (crm.customer_links). Null when none is mapped.
 */
export async function programClientId(
  ctx: DomainContext,
  program: Pick<Project, 'id' | 'crmCustomerId'>,
): Promise<string | null> {
  if (program.crmCustomerId) return program.crmCustomerId;
  const edges = await listRecordLinks(
    shared(db),
    ctx.orgId,
    { type: 'pm_program', id: program.id },
    { relation: 'belongs_to' },
  );
  const other = (type: string) =>
    edges
      .map((edge) => (edge.to.type === type ? edge.to.id : edge.from.type === type ? edge.from.id : null))
      .find((id): id is string => Boolean(id && UUID.test(id))) ?? null;
  const linked = other('core_customer');
  if (linked) return linked;
  const accountId = other('crm_account');
  if (!accountId || !(await tableExists('crm.customer_links'))) return null;
  const found = await db.execute<{ id: string }>(
    sql`select core_customer_id::text as id from ${crmRead.customer_links(ctx.orgId)} scoped_customer_links where org_id = ${ctx.orgId}::uuid and item_id = ${accountId}::uuid limit 1`,
  );
  return found.rows[0]?.id ?? null;
}

/** Kit items for the Link kit picker: only the program client's kits; none without a client. */
export async function programKitPicker(ctx: DomainContext, key: string): Promise<ProgramKitPicker> {
  const { program } = await requireProgram(ctx, key);
  const clientId = await programClientId(ctx, program);
  const customer = clientId ? (await getCustomers(ctx, [clientId])).get(clientId) : undefined;
  if (!customer) return { client: null, items: [] };
  const result = await db.execute<{ id: string; customer_id: string; sku: string; name: string }>(sql`
    select id::text, customer_id::text, sku, name from core.items
     where org_id = ${ctx.orgId}::uuid and customer_id = ${customer.id}::uuid and is_kit = true and deleted_at is null
     order by sku limit ${PICKER_LIMIT}`);
  return {
    client: { id: customer.id, name: customer.name },
    items: result.rows.map((row) => ({
      id: row.id,
      customerId: row.customer_id,
      sku: row.sku,
      name: row.name,
    })),
  };
}

/** Whether a core item is a kit of the program's client (the Link kit guard). */
export async function isProgramClientKit(
  ctx: DomainContext,
  program: Pick<Project, 'id' | 'crmCustomerId'>,
  coreItemId: string,
): Promise<boolean> {
  const clientId = await programClientId(ctx, program);
  if (!clientId || !UUID.test(coreItemId)) return false;
  const found = await db.execute<{ ok: number }>(sql`
    select 1 as ok from core.items
     where id = ${coreItemId}::uuid and org_id = ${ctx.orgId}::uuid and customer_id = ${clientId}::uuid and deleted_at is null limit 1`);
  return found.rows.length > 0;
}

export async function variantKit(ctx: DomainContext, key: string, variantId: string) {
  const { program } = await requireProgram(ctx, key);
  const [variant] = await db
    .select()
    .from(programVariants)
    .where(
      and(
        eq(programVariants.id, variantId),
        eq(programVariants.programId, program.id),
        isNull(programVariants.deletedAt),
      ),
    );
  if (!variant) throw notFound('That variant');
  return variantKitCapacity(ctx, variant);
}

export async function buildShortages(ctx: DomainContext, buildId: string) {
  await requireTask(ctx, buildId);
  const [build] = await db.select().from(builds).where(eq(builds.taskId, buildId));
  if (!build || !build.variantId) return { available: false as const, reason: 'not_linked' as const };
  const [variant] = await db.select().from(programVariants).where(eq(programVariants.id, build.variantId));
  if (!variant) return { available: false as const, reason: 'not_linked' as const };
  const remaining = Math.max(0, Number(build.plannedQty) - Number(build.builtQty));
  return variantKitShortages(ctx, variant, String(remaining));
}

/** Per linked variant: what WMS can build, and the first short component for the planned qty in the range. */
export async function plannerCapacity(
  ctx: DomainContext,
  key: string,
  range: { readonly from: IsoDate; readonly to: IsoDate },
) {
  const { program } = await requireProgram(ctx, key);
  const variants = await db
    .select()
    .from(programVariants)
    .where(
      and(
        eq(programVariants.programId, program.id),
        isNull(programVariants.deletedAt),
        sql`(${programVariants.coreItemId} is not null or ${programVariants.wmsProductId} is not null)`,
      ),
    );
  const planned = await db.execute(
    sql`select b.variant_id::text as variant_id, coalesce(sum(b.planned_qty - b.built_qty), 0)::text as qty from pm.builds b join pm.tasks t on t.id = b.task_id and t.deleted_at is null
         where b.program_id = ${program.id}::uuid and b.build_date between ${range.from}::date and ${range.to}::date group by 1`,
  );
  const qtyBy = new Map(
    (planned as unknown as { rows: { variant_id: string; qty: string }[] }).rows.map((r) => [
      r.variant_id,
      r.qty,
    ]),
  );
  const out = [];
  for (const variant of variants) {
    const capacity = await variantKitCapacity(ctx, variant);
    const shortages = await variantKitShortages(ctx, variant, qtyBy.get(variant.id) ?? '0');
    const first = shortages.available
      ? (shortages.components.find((c) => Number(c.short) > 0) ?? null)
      : null;
    out.push({
      variantId: variant.id,
      available: capacity.available,
      canBuild: capacity.available
        ? capacity.warehouses.reduce((sum, w) => sum + Number(w.netKittingCapacity), 0)
        : null,
      plannedQty: qtyBy.get(variant.id) ?? '0',
      firstShort: first,
    });
  }
  return { from: range.from, to: range.to, variants: out };
}
