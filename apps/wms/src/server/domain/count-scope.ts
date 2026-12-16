import { sql, type SQL } from 'drizzle-orm';
import type { AppDb } from '@/server/api/db';
import { hasWarehouse, type Scope } from '@/server/auth/scope';
import { dbGet } from '@/server/db/sql';
import { DomainError } from './errors';

export function requireLocationCountScope(scope: Scope): void {
  if (scope.clientIds !== 'all')
    throw new DomainError('FORBIDDEN', 'Counting a whole location requires access to all clients.');
}

function values(ids: readonly string[]) {
  return sql.join(
    ids.map((id) => sql`${id}`),
    sql`, `,
  );
}

export function countClientScope(scope: Scope, column: SQL): SQL {
  return scope.clientIds === 'all'
    ? sql`true`
    : scope.clientIds.length
      ? sql`${column} IN (${values(scope.clientIds)})`
      : sql`false`;
}

/** Plan operations are atomic. A restricted counter can work with a SKU or LP plan
 * only if every line belongs to a client in scope. A location has no single owner.
 * Used with count_plans aliased as p across point reads, grids, jobs and analytics. */
export function countPlanScope(scope: Scope): SQL {
  if (!scope.warehouseIds.length) return sql`false`;
  const warehouses = sql`p.warehouse_id IN (${values(scope.warehouseIds)})`;
  if (scope.clientIds === 'all') return warehouses;
  if (!scope.clientIds.length) return sql`false`;
  const clients = values(scope.clientIds);
  return sql`(${warehouses} AND p.count_type IN ('SKU','LP') AND p.operation_type <> 'Instant Count'
    AND EXISTS (SELECT 1 FROM count_plan_lines cx WHERE cx.plan_id = p.id)
    AND NOT EXISTS (
      SELECT 1 FROM count_plan_lines cx
      LEFT JOIN products cp ON cp.id = cx.product_id
      LEFT JOIN license_plates plate ON plate.id = cx.lp_id
      WHERE cx.plan_id = p.id AND (
        (p.count_type = 'SKU' AND (cp.client_id IS NULL OR cp.client_id NOT IN (${clients}))) OR
        (p.count_type = 'LP' AND (plate.client_id IS NULL OR plate.client_id NOT IN (${clients}) OR plate.warehouse_id <> p.warehouse_id
          OR EXISTS (SELECT 1 FROM inventory ci LEFT JOIN products ip ON ip.id = ci.product_id
            WHERE ci.lp_id = cx.lp_id AND (ci.client_id IS DISTINCT FROM plate.client_id OR
              ip.client_id IS DISTINCT FROM plate.client_id OR ci.warehouse_id <> p.warehouse_id))))
        OR EXISTS (SELECT 1 FROM count_line_entries ce LEFT JOIN products ep ON ep.id=ce.product_id
          WHERE ce.line_id=cx.id AND (ep.client_id IS NULL OR ep.client_id NOT IN (${clients}) OR
            (p.count_type='SKU' AND ce.product_id IS DISTINCT FROM cx.product_id) OR
            (p.count_type='LP' AND (ce.lp_id IS DISTINCT FROM cx.lp_id OR ep.client_id IS DISTINCT FROM plate.client_id))))
      )
    ))`;
}

export async function canReadCountPlan(
  db: AppDb,
  scope: Scope,
  plan: { id: string; warehouseId: string },
): Promise<boolean> {
  if (!hasWarehouse(scope, plan.warehouseId)) return false;
  if (scope.clientIds === 'all') return true;
  return Boolean(
    await dbGet(db, sql`SELECT 1 FROM count_plans p WHERE p.id = ${plan.id} AND ${countPlanScope(scope)}`),
  );
}

export async function requireCountPlanScope(
  db: AppDb,
  scope: Scope,
  plan: { id: string; warehouseId: string; countType: string },
) {
  if (plan.countType === 'Location') requireLocationCountScope(scope);
  if (!(await canReadCountPlan(db, scope, plan))) throw new DomainError('NOT_FOUND', 'Count plan not found');
}
