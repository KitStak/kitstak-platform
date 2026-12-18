/**
 * The Plan inputs stream of the import center (docs/crew/SPEC.md section 7). The import center (`imports.ts`)
 * owns the batch, the raw rows, the stored plans and the counts; this file plans, writes and undoes the rows.
 *
 *   match   `entry_id` (a plan input of this workspace), else (work_date, site_code, label), else a new row.
 *   site    a blank site code is the default site; a site outside a supervisor's sites is an error.
 *   write   through `savePlanInput` rules (the same checks as the form), with `source = 'csv'`.
 *   undo    rows the file added are taken off; rows it changed go back, unless one was changed by hand since.
 */
import 'server-only';
import { planSources } from './plan-sources';
import { and, eq, inArray, isNull, sql } from 'drizzle-orm';
import type { Executor, Transaction } from '@/server/db';
import { importRows, planInputs, sites } from '@/server/db/schema';
import { conflict, forbidden } from '@/server/errors';
import { ACTIVITY_LABELS, unitsText } from '@/lib/plan';
import { readPlanInputRow } from '@/lib/csv/plan-inputs';
import type { StreamIssue } from '@/lib/csv/skill-files';
import type { CrewAccess } from './access';
import { logActivity } from './activity';
import { siteInScope } from './people';
import { savePlanInput } from './plan';
import type { StreamPlan } from './skill-imports';
import type { DomainContext } from './_shared';

const lc = (text: string | null | undefined): string => (text ?? '').trim().toLowerCase();
const err = (column: string | null, message: string): StreamIssue => ({ column, level: 'error', message });

export interface PlanInputPlan {
  readonly siteId: string;
  readonly workDate: string;
  readonly label: string;
  readonly activity: string;
  readonly units: string;
  readonly pace: string | null;
  readonly setupHours: string;
  readonly version: number | null;
}

/** Plans every row of a plan inputs batch (reads only; safe inside the commit transaction). */
export async function planPlanInputs(
  executor: Executor,
  ctx: DomainContext,
  access: CrewAccess,
  raws: readonly Record<string, string>[],
): Promise<StreamPlan[]> {
  const siteRows = await executor
    .select()
    .from(sites)
    .where(and(eq(sites.orgId, ctx.orgId), isNull(sites.deletedAt), isNull(sites.archivedAt)));
  const byCode = new Map(siteRows.map((site) => [lc(site.code), site]));
  const fallback = siteRows.find((site) => site.isDefault) ?? siteRows[0];
  const existing = await executor
    .select()
    .from(planInputs)
    .where(
      and(
        eq(planInputs.orgId, ctx.orgId),
        isNull(planInputs.deletedAt),
        (await planSources(ctx.orgId)).inputs,
      ),
    );
  const byId = new Map(existing.map((row) => [row.id, row]));
  const byKey = new Map(existing.map((row) => [`${row.siteId}|${row.workDate}|${lc(row.label)}`, row]));
  const seen = new Set<string>();
  return raws.map((raw): StreamPlan => {
    const read = readPlanInputRow(raw);
    const issues = [...read.issues];
    const v = read.values;
    const site = v.site_code ? byCode.get(lc(v.site_code)) : fallback;
    if (v.site_code && !site) issues.push(err('site_code', `There is no site with the code ${v.site_code}.`));
    if (!site && !v.site_code) issues.push(err('site_code', 'Add a site in Settings first.'));
    if (site && !siteInScope(access, site.id))
      issues.push(err('site_code', `${site.name} is not one of your sites.`));
    const match = v.entry_id ? byId.get(v.entry_id) : undefined;
    if (v.entry_id && !match)
      issues.push(
        err('entry_id', 'There is no plan row with that entry id. Leave it empty to add new work.'),
      );
    if (match && !siteInScope(access, match.siteId))
      issues.push(err('entry_id', 'That plan row is at a site that is not one of yours.'));
    if (
      issues.some((issue) => issue.level === 'error') ||
      !site ||
      !v.work_date ||
      !v.label ||
      v.units === undefined
    )
      return { action: 'error', issues, matchId: null, personId: null, changes: [] };
    const found = match ?? byKey.get(`${site.id}|${v.work_date}|${lc(v.label)}`);
    const key = found?.id ?? `${site.id}|${v.work_date}|${lc(v.label)}`;
    if (seen.has(key))
      return {
        action: 'error',
        issues: [...issues, err(null, 'Another row in this file is for the same work on the same day.')],
        matchId: null,
        personId: null,
        changes: [],
      };
    seen.add(key);
    const activity = v.activity ?? (found?.activity as typeof v.activity) ?? 'other';
    const plan: PlanInputPlan = {
      siteId: site.id,
      workDate: v.work_date,
      label: v.label,
      activity,
      units: v.units,
      pace: v.units_per_labor_hour ?? null,
      setupHours: v.setup_hours ?? found?.setupHours ?? '0.00',
      version: found?.version ?? null,
    };
    if (!found)
      return { action: 'create', issues, matchId: null, personId: null, changes: [], planInput: plan };
    const changes = [
      ...(found.siteId !== plan.siteId ? ['site_code'] : []),
      ...(found.workDate !== plan.workDate ? ['work_date'] : []),
      ...(found.label !== plan.label ? ['label'] : []),
      ...(found.activity !== plan.activity ? ['activity'] : []),
      ...(Number(found.units) !== Number(plan.units) ? ['units'] : []),
      ...((found.unitsPerLaborHour === null ? null : Number(found.unitsPerLaborHour)) !==
      (plan.pace === null ? null : Number(plan.pace))
        ? ['units_per_labor_hour']
        : []),
      ...(Number(found.setupHours) !== Number(plan.setupHours) ? ['setup_hours'] : []),
    ];
    if (changes.includes('units'))
      issues.push({
        column: 'units',
        level: 'warning',
        message: `From ${unitsText(found.units)} to ${unitsText(plan.units)} ${ACTIVITY_LABELS[activity].toLowerCase()}.`,
      });
    return {
      action: changes.length > 0 ? 'update' : 'unchanged',
      issues,
      matchId: found.id,
      personId: null,
      changes,
      planInput: plan,
    };
  });
}

interface PlanInputBefore {
  readonly version: number;
  readonly row: Record<string, unknown> | null;
}

/** Writes the create and update rows. Returns how many were written. */
export async function commitPlanInputs(
  tx: Transaction,
  ctx: DomainContext,
  batchId: string,
  rows: readonly { readonly id: string }[],
  plans: readonly StreamPlan[],
): Promise<number> {
  let written = 0;
  for (const [index, row] of rows.entries()) {
    const plan = plans[index]!;
    if ((plan.action !== 'create' && plan.action !== 'update') || !plan.planInput) continue;
    const input = plan.planInput;
    let before: PlanInputBefore = { version: 0, row: null };
    if (plan.matchId) {
      const [current] = await tx
        .select()
        .from(planInputs)
        .where(and(eq(planInputs.orgId, ctx.orgId), eq(planInputs.id, plan.matchId)));
      if (current)
        before = {
          version: current.version,
          row: {
            siteId: current.siteId,
            workDate: current.workDate,
            label: current.label,
            activity: current.activity,
            units: current.units,
            unitsPerLaborHour: current.unitsPerLaborHour,
            setupHours: current.setupHours,
          },
        };
    }
    const saved = await savePlanInput(
      ctx,
      {
        id: plan.matchId,
        siteId: input.siteId,
        workDate: input.workDate,
        label: input.label,
        activity: input.activity,
        units: input.units,
        unitsPerLaborHour: input.pace,
        setupHours: input.setupHours,
        version: plan.matchId ? before.version : null,
      },
      { source: 'csv', importBatchId: batchId },
      tx,
    );
    written += 1;
    await tx
      .update(importRows)
      .set({
        entityId: saved.id,
        before: before as unknown as Record<string, unknown>,
        updatedAt: new Date(),
      })
      .where(and(eq(importRows.orgId, ctx.orgId), eq(importRows.id, row.id)));
  }
  return written;
}

type ImportRowRecord = typeof importRows.$inferSelect;

/** Puts every plan row back. Refused as a whole when a row was changed by hand since. */
export async function undoPlanInputs(
  tx: Transaction,
  ctx: DomainContext,
  access: CrewAccess,
  rows: readonly ImportRowRecord[],
): Promise<{ readonly removed: number; readonly restored: number }> {
  const ids = rows.flatMap((row) => (row.entityId ? [row.entityId] : []));
  const current =
    ids.length > 0
      ? await tx
          .select()
          .from(planInputs)
          .where(
            and(
              eq(planInputs.orgId, ctx.orgId),
              inArray(planInputs.id, ids),
              (await planSources(ctx.orgId)).inputs,
            ),
          )
          .for('update')
      : [];
  const byId = new Map(current.map((row) => [row.id, row]));
  for (const row of rows) {
    const found = row.entityId ? byId.get(row.entityId) : undefined;
    const before = row.before as unknown as PlanInputBefore | null;
    if (!found || found.deletedAt || found.version !== (before?.version ?? 0) + 1)
      throw conflict(
        'Some plan rows in this file were changed after it was brought in, so undo would lose that work. Change them by hand instead.',
      );
    if (!siteInScope(access, found.siteId))
      throw forbidden('This file has work at a site that is not one of yours, so you cannot undo it.');
  }
  let removed = 0;
  let restored = 0;
  for (const row of rows) {
    const found = byId.get(row.entityId!)!;
    const before = row.before as unknown as PlanInputBefore;
    const at = and(eq(planInputs.orgId, ctx.orgId), eq(planInputs.id, found.id));
    if (row.action === 'create' || !before.row) {
      await tx
        .update(planInputs)
        .set({
          deletedAt: new Date(),
          updatedBy: ctx.userId,
          updatedAt: new Date(),
          version: sql`${planInputs.version} + 1`,
        })
        .where(at);
      removed += 1;
    } else {
      const b = before.row as {
        siteId: string;
        workDate: string;
        label: string;
        activity: string;
        units: string;
        unitsPerLaborHour: string | null;
        setupHours: string;
      };
      await tx
        .update(planInputs)
        .set({
          siteId: b.siteId,
          workDate: b.workDate,
          label: b.label,
          activity: b.activity,
          units: b.units,
          unitsPerLaborHour: b.unitsPerLaborHour,
          setupHours: b.setupHours,
          updatedBy: ctx.userId,
          updatedAt: new Date(),
          version: sql`${planInputs.version} + 1`,
        })
        .where(at);
      restored += 1;
    }
    await logActivity(tx, ctx, {
      verb: 'plan.input_import_undone',
      entityType: 'plan_input',
      entityId: found.id,
      before: { label: found.label, units: found.units },
    });
  }
  return { removed, restored };
}
