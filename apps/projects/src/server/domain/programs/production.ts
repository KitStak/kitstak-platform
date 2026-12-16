import 'server-only';
import { sql } from 'drizzle-orm';
import { COUNTED_OUTPUT } from '@kitstak/db/programs';
import { addDays, isPausedOn } from '@kitstak/programs-engine/calendar';
import { db } from '@/server/db';
import { variantKitShortages } from '@/server/integrations/wms-kits';
import type { DomainContext } from '../_shared';
import { requireProgram } from './access';
import { calendarFor, loadOrgCalendar, todayInZone } from './_program';
import { productionMetrics, type ProductionPlan, type ScheduledOrder } from './production-metrics';

export async function getProduction(ctx: DomainContext, key: string) {
  const { program, settings } = await requireProgram(ctx, key);
  const calendar = await calendarFor(db, ctx, program, settings);
  const today = todayInZone(calendar.timezone);
  const [org, plan, output, upcoming] = await Promise.all([
    loadOrgCalendar(db, ctx.orgId),
    db.execute(sql`select v.core_item_id as "coreItemId", v.wms_product_id as "wmsProductId",
 sum(b.planned_qty)::float8 as planned, sum((b.built_qty+b.prior_qty))::float8 as built,
 sum(least(b.planned_qty,(b.built_qty+b.prior_qty)))::float8 as fulfilled,
 count(*)::int as builds, count(*) filter(where s.category='done')::int as finished,
 max(b.build_date)::text as deadline,
 count(*) filter(where s.category in ('todo','in_progress') and lower(trim(s.name)) in ('on hold','hold','paused'))::int as holds,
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
      lower(trim(s.name)) in ('on hold','hold','paused') as held
      from pm.builds b join pm.tasks t on t.id=b.task_id and t.org_id=b.org_id and t.deleted_at is null
      join pm.statuses s on s.id=t.status_id and s.category in ('todo','in_progress')
      where b.org_id=${ctx.orgId}::uuid and b.program_id=${program.id}::uuid
        and b.build_date between ${today}::date and ${addDays(today, 13)}::date
        and b.planned_qty>b.prior_qty+b.built_qty
      order by b.build_date,t.number`),
  ]);
  const rows = plan.rows as unknown as Array<
    { coreItemId: string | null; wmsProductId: string | null; holds: number } & ProductionPlan
  >;
  const needs = new Map<string, { need: number; free: number }>();
  let unknown = 0;
  const pending = rows.filter((row) => row.remaining > 0);
  // Limit concurrent WMS reads so large programs leave connections for other requests.
  for (let i = 0; i < pending.length; i += 4) {
    await Promise.all(
      pending.slice(i, i + 4).map(async (row) => {
        if (!row.coreItemId && !row.wmsProductId) {
          unknown++;
          return;
        }
        const kit = await variantKitShortages(ctx, row, row.remaining.toFixed(3)).catch(() => null);
        if (!kit?.available || !kit.components.length) {
          unknown++;
          return;
        }
        for (const { component, need, free } of kit.components) {
          const previous = needs.get(component.sku);
          needs.set(component.sku, { need: (previous?.need ?? 0) + Number(need), free: Number(free) });
        }
      }),
    );
  }
  const shortages = Array.from(needs, ([sku, { need, free }]) => ({
    sku,
    qty: Number((need - free).toFixed(3)),
  })).filter((item) => item.qty > 0);
  const held = program.status === 'on_hold' || isPausedOn(calendar, today);
  const metrics = productionMetrics(
    rows,
    output.rows as unknown as { day: string; units: number }[],
    today,
    calendar,
    held,
    Number(org.dailyCapacityHours),
    upcoming.rows as unknown as ScheduledOrder[],
  );
  return {
    holds: rows.reduce((sum, row) => sum + row.holds, 0),
    key: program.key,
    unit: settings.unitPlural,
    today,
    held,
    shortages,
    unknown,
    ...metrics,
  };
}
