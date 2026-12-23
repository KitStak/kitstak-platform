import 'server-only';
import { sql } from 'drizzle-orm';
import { COUNTED_OUTPUT } from '@kitstak/db/programs';
import { addDays, eachDay, isPausedOn, isPlannableDay } from '@kitstak/programs-engine/calendar';
import { db } from '@/server/db';
import { variantKitShortages } from '@/server/integrations/wms-kits';
import { finishedGoods } from '@/server/integrations/wms-production';
import { resolveRange, type ProductionRangeKind } from '@/lib/production-range';
import { countWorkOrders, rollupWorkOrders } from '@/lib/work-orders';
import type { DomainContext } from '../_shared';
import { requireProgram } from './access';
import { calendarFor, loadOrgCalendar, todayInZone } from './_program';
import {
  productionAlerts,
  productionMetrics,
  type ProductionPlan,
  type ScheduledOrder,
} from './production-metrics';
import { loadProductionBuilds } from './work-orders';

/** How many work orders the overview lists (progress and deadlines). */
const OVERVIEW_ORDERS = 8;
const DEADLINE_DAYS = 14;
/** Concurrent WMS reads, so large programs leave connections for other requests. */
const WMS_BATCH = 4;

export interface ProductionRangeInput {
  readonly range?: ProductionRangeKind | null;
  readonly from?: string | null;
  readonly to?: string | null;
}

export type MaterialState = 'ready' | 'short' | 'unknown';

export async function getProduction(ctx: DomainContext, key: string, input: ProductionRangeInput = {}) {
  const { program, settings } = await requireProgram(ctx, key);
  const calendar = await calendarFor(db, ctx, program, settings);
  const today = todayInZone(calendar.timezone);
  const range = resolveRange(input.range, today, input.from, input.to);
  const [org, plan, output, upcoming, planned, actual, buildRows] = await Promise.all([
    loadOrgCalendar(db, ctx.orgId),
    db.execute(sql`select v.id::text as "variantId", v.name as "variantName", v.core_item_id as "coreItemId", v.wms_product_id as "wmsProductId",
 sum(b.planned_qty)::float8 as planned, sum((b.built_qty+b.prior_qty))::float8 as built,
 sum(least(b.planned_qty,(b.built_qty+b.prior_qty)))::float8 as fulfilled,
 count(*)::int as builds, count(*) filter(where s.category='done')::int as finished,
 max(b.build_date)::text as deadline,
 count(*) filter(where s.category in ('todo','in_progress') and (b.held or lower(trim(s.name)) in ('on hold','hold','paused')))::int as holds,
 bool_or(b.closed_short or (s.category='done' and b.built_qty+b.prior_qty<b.planned_qty)) as short,
 sum(case when s.category in ('todo','in_progress') then greatest(b.planned_qty-(b.built_qty+b.prior_qty),0) else 0 end)::float8 as remaining,
 -- Planned load includes work completed today. Prior production consumed no time on this plan.
 coalesce(sum(b.planned_qty-b.prior_qty) filter(where b.build_date=${today}::date),0)::float8 as scheduled,
 v.std_minutes_per_unit::float8 as minutes
 from pm.builds b join pm.tasks t on t.id=b.task_id and t.org_id=b.org_id and t.deleted_at is null
 join pm.statuses s on s.id=t.status_id and s.category <> 'cancelled'
 left join pm.program_variants v on v.id=b.variant_id and v.program_id=b.program_id and v.org_id=b.org_id and v.deleted_at is null
 where b.org_id=${ctx.orgId}::uuid and b.program_id=${program.id}::uuid group by v.id`),
    db.execute(sql`select o.work_date::text as day,sum(o.qty)::float8 as units from pm.build_output o
 join pm.tasks t on t.id=o.build_id and t.org_id=o.org_id and t.deleted_at is null
 where o.org_id=${ctx.orgId}::uuid and o.program_id=${program.id}::uuid and o.deleted_at is null and ${COUNTED_OUTPUT}
 and o.work_date between ${addDays(today, -6)}::date and ${today}::date group by o.work_date`),
    db.execute(sql`select b.build_date::text as day, ${program.key}::text || '-' || t.number::text as key,
      (b.planned_qty-b.prior_qty-b.built_qty)::float8 as remaining,
      (b.held or lower(trim(s.name)) in ('on hold','hold','paused')) as held
      from pm.builds b join pm.tasks t on t.id=b.task_id and t.org_id=b.org_id and t.deleted_at is null
      join pm.statuses s on s.id=t.status_id and s.category in ('todo','in_progress')
      where b.org_id=${ctx.orgId}::uuid and b.program_id=${program.id}::uuid
        and b.build_date between ${today}::date and ${addDays(today, 13)}::date
        and b.planned_qty>b.prior_qty+b.built_qty
      order by b.build_date,t.number`),
    // Planned per day: what the plan asks of that day (prior production was made before the plan).
    db.execute(sql`select b.build_date::text as day, sum(b.planned_qty-b.prior_qty)::float8 as units,
      coalesce(sum((b.planned_qty-b.prior_qty)*v.std_minutes_per_unit),0)::float8 / 60 as hours,
      bool_or(v.std_minutes_per_unit is null) as "missingTimes"
      from pm.builds b join pm.tasks t on t.id=b.task_id and t.org_id=b.org_id and t.deleted_at is null
      join pm.statuses s on s.id=t.status_id and s.category <> 'cancelled'
      left join pm.program_variants v on v.id=b.variant_id and v.org_id=b.org_id and v.deleted_at is null
      where b.org_id=${ctx.orgId}::uuid and b.program_id=${program.id}::uuid
        and b.build_date between ${range.from}::date and ${range.to}::date
      group by b.build_date`),
    db.execute(sql`select o.work_date::text as day, sum(o.qty)::float8 as units from pm.build_output o
      join pm.tasks t on t.id=o.build_id and t.org_id=o.org_id and t.deleted_at is null
      where o.org_id=${ctx.orgId}::uuid and o.program_id=${program.id}::uuid and o.deleted_at is null and ${COUNTED_OUTPUT}
        and o.work_date between ${range.from}::date and ${range.to}::date
      group by o.work_date`),
    loadProductionBuilds(db, ctx, program),
  ]);
  const rows = plan.rows as unknown as Array<
    {
      variantId: string | null;
      variantName: string | null;
      coreItemId: string | null;
      wmsProductId: string | null;
      holds: number;
    } & ProductionPlan
  >;
  const needs = new Map<string, { need: number; free: number }>();
  const materials: { variantId: string | null; name: string; state: MaterialState; short: number }[] = [];
  let unknown = 0;
  const pending = rows.filter((row) => row.remaining > 0);
  for (let i = 0; i < pending.length; i += WMS_BATCH) {
    await Promise.all(
      pending.slice(i, i + WMS_BATCH).map(async (row) => {
        const name = row.variantName ?? 'No variant';
        if (!row.coreItemId && !row.wmsProductId) {
          unknown++;
          materials.push({ variantId: row.variantId, name, state: 'unknown', short: 0 });
          return;
        }
        const kit = await variantKitShortages(ctx, row, row.remaining.toFixed(3)).catch(() => null);
        if (!kit?.available || !kit.components.length) {
          unknown++;
          materials.push({ variantId: row.variantId, name, state: 'unknown', short: 0 });
          return;
        }
        const short = kit.components.filter((c) => Number(c.short) > 0).length;
        materials.push({ variantId: row.variantId, name, state: short ? 'short' : 'ready', short });
        for (const { component, need, free } of kit.components) {
          const previous = needs.get(component.sku);
          needs.set(component.sku, { need: (previous?.need ?? 0) + Number(need), free: Number(free) });
        }
      }),
    );
  }
  materials.sort((a, b) => a.name.localeCompare(b.name));
  const shortages = Array.from(needs, ([sku, { need, free }]) => ({
    sku,
    qty: Number((need - free).toFixed(3)),
  })).filter((item) => item.qty > 0);
  const held = program.status === 'on_hold' || isPausedOn(calendar, today);
  const capacity = Number(org.dailyCapacityHours);
  const metrics = productionMetrics(
    rows,
    output.rows as unknown as { day: string; units: number }[],
    today,
    calendar,
    held,
    capacity,
    upcoming.rows as unknown as ScheduledOrder[],
  );
  const plannedBy = new Map(
    (planned.rows as unknown as { day: string; units: number; hours: number; missingTimes: boolean }[]).map(
      (r) => [r.day, r],
    ),
  );
  const actualBy = new Map(
    (actual.rows as unknown as { day: string; units: number }[]).map((r) => [r.day, r.units]),
  );
  let cumulative = 0;
  const series = eachDay(range.from, range.to).map((day) => {
    const p = plannedBy.get(day);
    const done = day <= today ? (actualBy.get(day) ?? 0) : null;
    cumulative += done ?? 0;
    return {
      day,
      working: isPlannableDay(calendar, day),
      planned: Number((p?.units ?? 0).toFixed(3)),
      actual: done === null ? null : Number(done.toFixed(3)),
      cumulative: day <= today ? Number(cumulative.toFixed(3)) : null,
      hours: p?.missingTimes && p.units > 0 ? null : Number((p?.hours ?? 0).toFixed(2)),
    };
  });
  const workOrders = rollupWorkOrders(buildRows, today);
  const counts = countWorkOrders(workOrders);
  const open = workOrders.filter(
    (w) => w.status === 'planned' || w.status === 'building' || w.status === 'hold',
  );
  const deadlineEnd = addDays(today, DEADLINE_DAYS);
  const deadlines = open
    .filter((w) => w.dueDate <= deadlineEnd)
    .sort((a, b) => a.dueDate.localeCompare(b.dueDate))
    .slice(0, OVERVIEW_ORDERS);
  const variants = Array.from(
    new Map(
      buildRows
        .filter((b) => b.variantId && (b.coreItemId || b.wmsProductId))
        .map((b) => [b.variantId!, { coreItemId: b.coreItemId, wmsProductId: b.wmsProductId }]),
    ).values(),
  );
  const goods = variants.length ? await finishedGoods(ctx, variants).catch(() => null) : null;
  // Today's target comes from the plan, not the chosen range, so changing the range never changes it.
  const todayPlanned = rows.reduce((sum, row) => sum + Number(row.scheduled ?? 0), 0);
  const todayActual = metrics.days.at(-1)?.units ?? 0;
  const alerts = productionAlerts({
    held,
    today,
    workOrders,
    shortages: shortages.length,
    unknown,
    capacity,
    series,
    deadline: metrics.deadline,
    projected: metrics.projected,
    remaining: metrics.remaining,
  });
  return {
    holds: rows.reduce((sum, row) => sum + row.holds, 0),
    key: program.key,
    unit: settings.unitPlural,
    today,
    held,
    shortages,
    unknown,
    range,
    series,
    materials,
    counts,
    orders: open.slice(0, OVERVIEW_ORDERS),
    openOrders: open.length,
    deadlines,
    goods,
    todayPlanned: Number(todayPlanned.toFixed(3)),
    todayActual: Number(todayActual.toFixed(3)),
    alerts,
    ...metrics,
  };
}
