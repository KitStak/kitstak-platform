/**
 * Planned program builds for KitStak Crew's labor plan (docs/crew/SPEC.md 8.3): each build still to
 * make, on its build date, with what is left to build and the Pulse job its program bills to (through
 * `core.record_links` `bills_to`). System read: no money, no people. Never throws; answers
 * `{ available: false, reason }` when the program tables are not in this database.
 */
import { sql } from 'drizzle-orm';
import { isUuid, pmAvailability, query, type BridgeExecutor } from './executor';

const ISO_DATE = /^\d{4}-\d{2}-\d{2}$/;

export interface PlannedBuild {
  /** The build's task id (one build = one task). */
  readonly taskId: string;
  readonly title: string;
  readonly buildDate: string;
  readonly programId: string;
  readonly programName: string;
  readonly variantId: string | null;
  readonly variantName: string | null;
  /** `planned_qty - built_qty - prior_qty`, never below 0 ("150"). */
  readonly remainingQty: string;
  readonly plannedQty: string;
  readonly builtQty: string;
  /** Finished or closed short: nothing left to plan. */
  readonly finished: boolean;
  /** The Pulse job the program bills to, when linked. */
  readonly pulseJobId: string | null;
}

export type PlannedBuilds =
  | { readonly available: true; readonly rows: readonly PlannedBuild[] }
  | { readonly available: false; readonly reason: 'not_installed' | 'bad_input' | 'failed' };

/** Builds dated in `[from, to]` (at most 120 days) of live programs. */
export async function listPlannedBuilds(
  db: BridgeExecutor,
  input: { readonly orgId: string; readonly from: string; readonly to: string },
): Promise<PlannedBuilds> {
  const { orgId, from, to } = input;
  if (
    !isUuid(orgId) ||
    !ISO_DATE.test(from) ||
    !ISO_DATE.test(to) ||
    to < from ||
    Date.parse(to) - Date.parse(from) > 120 * 86_400_000
  )
    return { available: false, reason: 'bad_input' };
  try {
    if (!(await pmAvailability(db)).programs) return { available: false, reason: 'not_installed' };
    const links =
      (await query<{ ok: boolean }>(db, sql`select to_regclass('core.record_links') is not null as ok`))[0]
        ?.ok === true;
    const found = await query<{
      task_id: string;
      title: string;
      build_date: string;
      program_id: string;
      program_name: string;
      variant_id: string | null;
      variant_name: string | null;
      planned: string;
      built: string;
      prior: string;
      finished: boolean;
      pulse_job_id: string | null;
    }>(
      db,
      sql`select b.task_id::text as task_id, t.title, to_char(b.build_date, 'YYYY-MM-DD') as build_date, b.program_id::text as program_id, p.name as program_name,
                 b.variant_id::text as variant_id, v.name as variant_name, b.planned_qty::text as planned, b.built_qty::text as built, b.prior_qty::text as prior,
                 (b.finished_on is not null or b.closed_short) as finished,
                 ${
                   links
                     ? sql`(select l.to_uuid from core.record_links l where l.org_id = b.org_id and l.from_type = 'pm_program' and l.from_uuid = b.program_id
                              and l.to_type = 'pulse_job' and l.relation = 'bills_to' order by l.created_at limit 1)`
                     : sql`null::text`
                 } as pulse_job_id
            from pm.builds b
            join pm.tasks t on t.org_id = b.org_id and t.id = b.task_id and t.deleted_at is null
            join pm.projects p on p.org_id = b.org_id and p.id = b.program_id and p.deleted_at is null
            left join pm.program_variants v on v.org_id = b.org_id and v.id = b.variant_id
           where b.org_id = ${orgId} and b.build_date between ${from}::date and ${to}::date
           order by b.build_date, p.name, v.name`,
    );
    return {
      available: true,
      rows: found.map((row) => {
        const remaining = Math.max(0, Number(row.planned) - Number(row.built) - Number(row.prior));
        return {
          taskId: row.task_id,
          title: row.title,
          buildDate: row.build_date,
          programId: row.program_id,
          programName: row.program_name,
          variantId: row.variant_id,
          variantName: row.variant_name,
          remainingQty: String(Number(remaining.toFixed(3))),
          plannedQty: String(Number(Number(row.planned).toFixed(3))),
          builtQty: String(Number(Number(row.built).toFixed(3))),
          finished: Boolean(row.finished),
          pulseJobId: isUuid(row.pulse_job_id) ? row.pulse_job_id : null,
        };
      }),
    };
  } catch {
    return { available: false, reason: 'failed' };
  }
}
