/**
 * The Production schedule read (src/lib/production-plan.ts has the shape): the program's lines,
 * its builds, the current plan from the range start and from today on, the original plan, the
 * output, and how many units the parts on hand can build per variant.
 */
import 'server-only';
import { and, desc, eq } from 'drizzle-orm';
import { addDays, daysBetween } from '@kitstak/programs-engine/calendar';
import { db } from '@/server/db';
import { planRevisions } from '@/server/db/schema';
import { invalid } from '@/server/errors';
import { isIsoDate } from '@/lib/dates';
import type { IsoDate } from '@/lib/program-types';
import {
  viewRange,
  type PlanBuildDTO,
  type PlanRowDTO,
  type ProductionPlanDTO,
  type ScheduleView,
} from '@/lib/production-plan';
import { variantKitShortages } from '@/server/integrations/wms-kits';
import type { DomainContext } from '../_shared';
import { calendarFor, loadOrgCalendar, todayInZone } from './_program';
import { requireProgram } from './access';
import { loadLines, toLineConfig } from './lines';
import { loadActualByBuild, loadCurrentPlan, loadOriginalPlan } from './plan';
import { loadProductionBuilds, type ProductionBuild } from './work-orders';

/** The longest range one read covers: a month grid is six weeks. */
export const MAX_PLAN_RANGE_DAYS = 62;
const WMS_BATCH = 6;
const SCALE = 1000;
const units = (qty: number) => Math.round(qty * SCALE);

const isOpen = (b: ProductionBuild) => b.category === 'todo' || b.category === 'in_progress';

export async function getProductionPlan(
  ctx: DomainContext,
  key: string,
  input: { from?: IsoDate | null; to?: IsoDate | null; view?: ScheduleView } = {},
): Promise<ProductionPlanDTO> {
  const access = await requireProgram(ctx, key);
  const calendar = await calendarFor(db, ctx, access.program, access.settings);
  const today = todayInZone(calendar.timezone);
  const fallback = input.view ? viewRange(input.view, today) : { from: today, to: addDays(today, 13) };
  const from = input.from ?? fallback.from;
  const to = input.to ?? (input.from ? addDays(input.from, 13) : fallback.to);
  if (!isIsoDate(from) || !isIsoDate(to) || to < from) throw invalid('Pick a valid date range.');
  if (daysBetween(from, to) >= MAX_PLAN_RANGE_DAYS)
    throw invalid(`Pick ${MAX_PLAN_RANGE_DAYS} days or fewer.`);
  const programId = access.program.id;
  const [lineRows, all, inRange, future, original, org, [latest]] = await Promise.all([
    loadLines(db, ctx, programId),
    loadProductionBuilds(db, ctx, access.program),
    loadCurrentPlan(db, ctx, programId, { from, to }),
    loadCurrentPlan(db, ctx, programId, { from: today }),
    loadOriginalPlan(db, ctx, programId, { from, to }),
    loadOrgCalendar(db, ctx.orgId),
    db
      .select({ number: planRevisions.number, at: planRevisions.createdAt, note: planRevisions.note })
      .from(planRevisions)
      .where(and(eq(planRevisions.orgId, ctx.orgId), eq(planRevisions.programId, programId)))
      .orderBy(desc(planRevisions.number))
      .limit(1),
  ]);
  const plan = new Map<string, PlanRowDTO>();
  for (const row of [...inRange, ...future])
    plan.set(`${row.buildId}|${row.day}`, {
      buildId: row.buildId,
      day: row.day,
      qty: row.qty,
      source: row.source,
      lineId: row.lineId,
    });
  const touched = new Set([...plan.values()].map((r) => r.buildId));
  const kept = all.filter((b) => b.category !== 'cancelled');
  const first = kept.filter((b) => isOpen(b) || touched.has(b.id));
  const firstIds = new Set(first.map((b) => b.id));
  // A finished build with no plan rows here still shows when it has output in the range.
  const [actualBy, rangeOnly] = await Promise.all([
    loadActualByBuild(
      db,
      ctx,
      first.map((b) => b.id),
    ),
    loadActualByBuild(
      db,
      ctx,
      kept.filter((b) => !firstIds.has(b.id)).map((b) => b.id),
      { from, to },
    ),
  ]);
  for (const [buildId, days] of rangeOnly) actualBy.set(buildId, days);
  const shown = kept.filter((b) => firstIds.has(b.id) || rangeOnly.has(b.id));
  const builds: PlanBuildDTO[] = shown.map((b) => {
    const before = Array.from(actualBy.get(b.id) ?? []).reduce(
      (sum, [day, qty]) => (day < today ? sum + units(qty) : sum),
      0,
    );
    return {
      id: b.id,
      key: b.key,
      title: b.title,
      workOrderRef: b.workOrderRef,
      variantId: b.variantId,
      variantName: b.variantName,
      lineId: b.lineId ?? null,
      plannedQty: b.plannedQty,
      priorQty: b.priorQty,
      builtQty: b.builtQty,
      open: isOpen(b) ? Math.max(0, units(b.plannedQty) - units(b.priorQty) - before) / SCALE : 0,
      buildDate: b.buildDate,
      dueOn: b.customerDueOn,
      held: b.held,
      finished: !isOpen(b),
      splitFromId: b.splitFromId,
    };
  });
  const shownIds = new Set(builds.map((b) => b.id));
  const actual = [];
  for (const [buildId, days] of actualBy)
    for (const [day, qty] of days)
      if (day >= from && day <= to && day <= today) actual.push({ buildId, day, qty });
  return {
    key: access.program.key,
    unit: access.settings.unitPlural,
    today,
    canPlan: access.caps.canPlan,
    from,
    to,
    calendar,
    holidays: org.holidays.filter((h) => h.date >= from && h.date <= to && calendar.daysOff.includes(h.date)),
    lines: lineRows.filter((l) => l.status === 'active').map(toLineConfig),
    retiredLines: lineRows
      .filter((l) => l.status !== 'active' && builds.some((b) => b.lineId === l.id))
      .map((l) => ({ id: l.id, name: `${l.name} (retired)` })),
    builds,
    plan: [...plan.values()].filter((r) => shownIds.has(r.buildId)),
    original: original
      .filter((r) => shownIds.has(r.buildId))
      .map((r) => ({ buildId: r.buildId, day: r.day, qty: r.qty })),
    actual,
    materials: await loadMaterials(ctx, shown.filter(isOpen), builds),
    revision: latest
      ? { number: latest.number, at: new Date(latest.at).toISOString(), note: latest.note }
      : null,
  };
}

/** Units the parts on hand can build, per variant with open work. */
async function loadMaterials(
  ctx: DomainContext,
  open: readonly ProductionBuild[],
  builds: readonly PlanBuildDTO[],
): Promise<ProductionPlanDTO['materials']> {
  const left = new Map(builds.map((b) => [b.id, b.open]));
  const variants = new Map<
    string,
    { name: string; coreItemId: string | null; wmsProductId: string | null; qty: number }
  >();
  for (const b of open) {
    if (!b.variantId) continue;
    const entry = variants.get(b.variantId) ?? {
      name: b.variantName ?? 'Variant',
      coreItemId: b.coreItemId,
      wmsProductId: b.wmsProductId,
      qty: 0,
    };
    entry.qty += left.get(b.id) ?? 0;
    variants.set(b.variantId, entry);
  }
  const list = [...variants].filter(([, v]) => v.qty > 0);
  const out: ProductionPlanDTO['materials'][number][] = [];
  for (let i = 0; i < list.length; i += WMS_BATCH) {
    await Promise.all(
      list.slice(i, i + WMS_BATCH).map(async ([variantId, v]) => {
        out.push({ variantId, name: v.name, buildable: await buildableUnits(ctx, v) });
      }),
    );
  }
  return out.sort((a, b) => a.name.localeCompare(b.name));
}

async function buildableUnits(
  ctx: DomainContext,
  v: { coreItemId: string | null; wmsProductId: string | null; qty: number },
): Promise<number | null> {
  if (!v.coreItemId && !v.wmsProductId) return null;
  const kit = await variantKitShortages(ctx, v, v.qty.toFixed(3)).catch(() => null);
  if (!kit?.available || kit.components.length === 0) return null;
  const kits = Math.ceil(v.qty);
  let most = Infinity;
  for (const part of kit.components) {
    const each = Number(part.need) / kits;
    if (!(each > 0)) continue;
    most = Math.min(most, Math.floor(Math.max(0, Number(part.free)) / each));
  }
  return Number.isFinite(most) ? most : null;
}
