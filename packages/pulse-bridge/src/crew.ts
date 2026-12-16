/**
 * Reads of Pulse for KitStak Crew (docs/crew/SPEC.md 8.2): labor classes, the loaded rate of an hour,
 * a job's target pace, the jobs on the floor and the share of paid time not on a job. Rates and classes
 * stay in Pulse; Crew mirrors the classes and reads the rest when it needs them.
 *
 * Every read never throws and answers `{ available: false, reason }` when the pulse schema is missing.
 * Money (`getLoadedRate`) needs a person who may see wages in Pulse (`seesWages`); system reads carry no
 * money at all. `listFloorJobs` shows job number and name only, never a client or a price, because a
 * kiosk on the floor shows it to everyone.
 */
import { sql } from 'drizzle-orm';
import { resolvePulseAccess } from './access';
import { isUuid, pulseAvailability, query, queryOne, toInt, type BridgeExecutor } from './executor';
import type { PulseReader, PulseUnavailable } from './types';

const ISO_DATE = /^\d{4}-\d{2}-\d{2}$/;
const NOT_INSTALLED: PulseUnavailable = { available: false, reason: 'not_installed' };
const NO_ACCESS: PulseUnavailable = { available: false, reason: 'no_access' };

export interface PulseLaborClassRef {
  readonly id: string;
  readonly code: string;
  readonly name: string;
  readonly kind: string;
  readonly isDefault: boolean;
  readonly archived: boolean;
}

/** Pulse labor classes of an org (no money). Archived classes are listed with `archived: true`. */
export async function listLaborClasses(
  db: BridgeExecutor,
  input: { readonly orgId: string },
): Promise<{ readonly available: true; readonly rows: readonly PulseLaborClassRef[] } | PulseUnavailable> {
  if (!isUuid(input.orgId)) return NO_ACCESS;
  try {
    if (!(await pulseAvailability(db)).installed) return NOT_INSTALLED;
    const found = await query<{
      id: string;
      code: string;
      name: string;
      kind: string;
      is_default: boolean;
      archived: boolean;
    }>(
      db,
      sql`select id::text as id, code, name, kind, is_default, archived_at is not null as archived
            from pulse.labor_classes where org_id = ${input.orgId} and deleted_at is null order by name`,
    );
    return {
      available: true,
      rows: found.map((row) => ({
        id: row.id,
        code: row.code,
        name: row.name,
        kind: row.kind,
        isDefault: Boolean(row.is_default),
        archived: Boolean(row.archived),
      })),
    };
  } catch {
    return NOT_INSTALLED;
  }
}

export interface PulseLoadedRate {
  /** The real cost of an hour (wage plus burden and overhead), cents. */
  readonly loadedRateCents: number;
  readonly wageCents: number;
  /** `class`: a rate row of the class; `default`: the Pulse default rate; `none`: no rate at all. */
  readonly source: 'class' | 'default' | 'none';
}

/**
 * The Pulse `rate_for` (SPEC 8.2): the loaded rate of a labor class at a Pulse site on a date. Money:
 * only for a person who may see wages in Pulse, else `no_access`.
 */
export async function getLoadedRate(
  db: BridgeExecutor,
  who: PulseReader,
  input: { readonly laborClassId: string | null; readonly pulseSiteId: string | null; readonly date: string },
): Promise<({ readonly available: true } & PulseLoadedRate) | PulseUnavailable> {
  if (!isUuid(who.orgId) || !isUuid(who.userId) || !ISO_DATE.test(input.date)) return NO_ACCESS;
  if (
    (input.laborClassId && !isUuid(input.laborClassId)) ||
    (input.pulseSiteId && !isUuid(input.pulseSiteId))
  )
    return NO_ACCESS;
  try {
    if (!(await pulseAvailability(db)).installed) return NOT_INSTALLED;
    const access = await resolvePulseAccess(db, who);
    if (!(access.canRead ?? access.role !== 'none') || !access.seesWages) return NO_ACCESS;
    const row = await queryOne<{ found: boolean; rate_cents: unknown; wage_cents: unknown; source: string }>(
      db,
      sql`select found, rate_cents, wage_cents, source from pulse.rate_for(${who.orgId}::uuid, ${input.laborClassId}::uuid, ${input.pulseSiteId}::uuid, ${input.date}::date) limit 1`,
    );
    if (!row) return { available: true, loadedRateCents: 0, wageCents: 0, source: 'none' };
    const source = row.source === 'class' || row.source === 'default' ? row.source : 'none';
    return {
      available: true,
      loadedRateCents: toInt(row.rate_cents) ?? 0,
      wageCents: toInt(row.wage_cents) ?? 0,
      source,
    };
  } catch {
    return NOT_INSTALLED;
  }
}

export interface PulseTargetPace {
  readonly jobId: string;
  readonly number: string;
  readonly name: string;
  readonly unitLabel: string;
  /** Units per labor hour, or null when the job has no target pace. */
  readonly unitsPerLaborHour: string | null;
  readonly siteId: string | null;
}

/**
 * Target pace of Pulse jobs (SPEC 8.2 flow in): the job's own standard, else the standard Pulse worked
 * out for it (`job_stats`). Several jobs at once; unknown ids are left out. No money.
 */
export async function getTargetPace(
  db: BridgeExecutor,
  input: { readonly orgId: string; readonly pulseJobIds: readonly string[] },
): Promise<{ readonly available: true; readonly rows: readonly PulseTargetPace[] } | PulseUnavailable> {
  const ids = [...new Set(input.pulseJobIds.filter(isUuid))].slice(0, 500);
  if (!isUuid(input.orgId)) return NO_ACCESS;
  if (ids.length === 0) return { available: true, rows: [] };
  try {
    if (!(await pulseAvailability(db)).installed) return NOT_INSTALLED;
    const found = await query<{
      id: string;
      number: string;
      name: string;
      unit_label: string | null;
      uph: string | null;
      site_id: string | null;
    }>(
      db,
      sql`select j.id::text as id, j.number, j.name, j.unit_label, nullif(coalesce(j.standard_uph, st.standard_uph), 0)::text as uph, j.site_id::text as site_id
            from pulse.jobs j left join pulse.job_stats st on st.job_id = j.id
           where j.org_id = ${input.orgId} and j.deleted_at is null and j.id in (${sql.join(
             ids.map((id) => sql`${id}::uuid`),
             sql`, `,
           )})`,
    );
    return {
      available: true,
      rows: found.map((row) => ({
        jobId: row.id,
        number: row.number,
        name: row.name,
        unitLabel: row.unit_label || 'units',
        unitsPerLaborHour: row.uph,
        siteId: row.site_id,
      })),
    };
  } catch {
    return NOT_INSTALLED;
  }
}

export interface PulseFloorJob {
  readonly id: string;
  readonly number: string;
  readonly name: string;
}

/** Active jobs at a Pulse site for the time clock (SPEC 8.2): number and name only. Up to 60. */
export async function listFloorJobs(
  db: BridgeExecutor,
  input: { readonly orgId: string; readonly pulseSiteId: string },
): Promise<{ readonly available: true; readonly rows: readonly PulseFloorJob[] } | PulseUnavailable> {
  if (!isUuid(input.orgId) || !isUuid(input.pulseSiteId)) return NO_ACCESS;
  try {
    if (!(await pulseAvailability(db)).installed) return NOT_INSTALLED;
    const found = await query<{ id: string; number: string; name: string }>(
      db,
      sql`select id::text as id, number, name from pulse.jobs
           where org_id = ${input.orgId} and site_id = ${input.pulseSiteId} and deleted_at is null and archived_at is null
             and status = 'active' and is_sample = false
           order by number limit 60`,
    );
    return {
      available: true,
      rows: found.map((row) => ({ id: row.id, number: row.number, name: row.name })),
    };
  } catch {
    return NOT_INSTALLED;
  }
}

export interface PulseIndirectShare {
  readonly paidHours: string;
  readonly notOnJobHours: string;
  /** Time not on a job over paid hours, basis points (null when there were no paid hours). */
  readonly shareBp: number | null;
}

/**
 * The share of paid time that was not on a job over `[from, to]` (Crew "Use my last 90 days", SPEC 8.2):
 * time not on a job (indirect entries) over paid hours. No money.
 */
export async function getIndirectShare(
  db: BridgeExecutor,
  input: {
    readonly orgId: string;
    readonly from: string;
    readonly to: string;
    readonly pulseSiteId?: string | null;
  },
): Promise<({ readonly available: true } & PulseIndirectShare) | PulseUnavailable> {
  if (
    !isUuid(input.orgId) ||
    !ISO_DATE.test(input.from) ||
    !ISO_DATE.test(input.to) ||
    (input.pulseSiteId && !isUuid(input.pulseSiteId))
  )
    return NO_ACCESS;
  try {
    if (!(await pulseAvailability(db)).installed) return NOT_INSTALLED;
    const site = input.pulseSiteId ? sql`and site_id = ${input.pulseSiteId}` : sql``;
    const row = await queryOne<{ paid: string | null; indirect: string | null }>(
      db,
      sql`select (select coalesce(sum(paid_hours), 0)::text from pulse.paid_hours where org_id = ${input.orgId} and deleted_at is null and is_sample = false
                    and work_date between ${input.from}::date and ${input.to}::date ${site}) as paid,
                 (select coalesce(sum(hours), 0)::text from pulse.indirect_entries where org_id = ${input.orgId} and deleted_at is null and is_sample = false
                    and work_date between ${input.from}::date and ${input.to}::date ${site}) as indirect`,
    );
    const paid = Number(row?.paid ?? 0);
    const indirect = Number(row?.indirect ?? 0);
    const shareBp = paid > 0 ? Math.min(10_000, Math.round((indirect * 10_000) / paid)) : null;
    return { available: true, paidHours: paid.toFixed(2), notOnJobHours: indirect.toFixed(2), shareBp };
  } catch {
    return NOT_INSTALLED;
  }
}
