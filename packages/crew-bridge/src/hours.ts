/**
 * Hours reads for sibling apps (docs/crew/SPEC.md 8.1, 8.2 and 8.6). System reads: names, numbers
 * and hours only, never pay, private details or attendance. Every read never throws and answers
 * `{ available: false, reason }` when Crew is not here or the input is not usable.
 *
 * Hours follow the Crew rule (SPEC 4.1): minutes become hundredths of an hour once per person, day
 * and bucket, then are added. So `listApprovedHours` gives the same numbers as the timesheet and the
 * payroll file, to the cent of an hour.
 */
import { sql } from 'drizzle-orm';
import { crewAvailability, isUuid, query, tableExists, type BridgeExecutor } from './executor';
import {
  BAD_INPUT,
  FAILED,
  ISO_DATE,
  NOT_INSTALLED,
  addDaysIso,
  daysBetween,
  hours100Text,
  isoOf,
  minutesToHours100,
  personName,
} from './shared';
import type {
  CrewAgencyHours,
  CrewApprovedHours,
  CrewApprovedHoursRow,
  CrewRows,
  CrewSuggestedJobHours,
  CrewWeekState,
} from './types';

/** The longest range one call may ask for. */
export const MAX_HOURS_RANGE_DAYS = 120;

async function clockReady(db: BridgeExecutor, ...tables: string[]): Promise<boolean> {
  if (!(await crewAvailability(db)).installed) return false;
  for (const table of tables) if (!(await tableExists(db, table))) return false;
  return true;
}

interface ApprovedRow {
  readonly person_id: string;
  readonly number: string;
  readonly first_name: string;
  readonly last_name: string;
  readonly preferred_name: string | null;
  readonly site_id: string;
  readonly site_code: string;
  readonly pulse_site_id: string | null;
  readonly week_start: string;
  readonly work_date: string;
  readonly labor_class_id: string | null;
  readonly labor_class_code: string | null;
  readonly pulse_labor_class_id: string | null;
  readonly regular_minutes: number;
  readonly ot_minutes: number;
  readonly dt_minutes: number;
  readonly approved_at: unknown;
}

/**
 * Approved hours per person and work day in `[from, to]` (at most 120 days), plus the approval state
 * of every site week that touches the range. A week that was reopened has no rows and shows in `weeks`
 * as `reopened`, so a reader can take its rows out. `updatedSince` keeps only weeks approved since then
 * (the `weeks` list always covers the whole range). Sample people are left out. Each row also carries
 * the day's paid segment minutes, in all and per Pulse job, so a reader can share the hours out over jobs.
 */
export async function listApprovedHours(
  db: BridgeExecutor,
  input: {
    readonly orgId: string;
    readonly from: string;
    readonly to: string;
    readonly updatedSince?: string | null;
  },
): Promise<CrewApprovedHours> {
  const { orgId, from, to } = input;
  if (
    !isUuid(orgId) ||
    !ISO_DATE.test(from) ||
    !ISO_DATE.test(to) ||
    to < from ||
    daysBetween(from, to) > MAX_HOURS_RANGE_DAYS
  )
    return BAD_INPUT;
  const since = input.updatedSince ? new Date(input.updatedSince) : null;
  if (since && Number.isNaN(since.getTime())) return BAD_INPUT;
  try {
    if (!(await clockReady(db, 'crew.time_days', 'crew.week_approvals'))) return NOT_INSTALLED;
    const found = await query<ApprovedRow>(
      db,
      sql`select d.person_id::text as person_id, p.number, p.first_name, p.last_name, p.preferred_name,
                 d.site_id::text as site_id, s.code as site_code, s.pulse_site_id::text as pulse_site_id,
                 to_char(d.week_start, 'YYYY-MM-DD') as week_start, to_char(d.work_date, 'YYYY-MM-DD') as work_date,
                 p.labor_class_id::text as labor_class_id, lc.code as labor_class_code, lc.pulse_labor_class_id::text as pulse_labor_class_id,
                 d.regular_minutes, d.ot_minutes, d.dt_minutes, a.approved_at
            from crew.time_days d
            join crew.week_approvals a on a.org_id = d.org_id and a.site_id = d.site_id and a.week_start = d.week_start and a.status = 'approved'
            join crew.people p on p.org_id = d.org_id and p.id = d.person_id
            join crew.sites s on s.org_id = d.org_id and s.id = d.site_id
            left join crew.labor_classes lc on lc.org_id = p.org_id and lc.id = p.labor_class_id
           where d.org_id = ${orgId} and d.work_date between ${from}::date and ${to}::date
             and p.is_sample = false and d.worked_minutes > 0
             ${since ? sql`and a.approved_at >= ${since.toISOString()}::timestamptz` : sql``}
           order by d.work_date, s.code, p.number`,
    );
    const weekRows = await query<{
      site_id: string;
      pulse_site_id: string | null;
      week_start: string;
      status: 'approved' | 'reopened';
      at: unknown;
    }>(
      db,
      sql`select a.site_id::text as site_id, s.pulse_site_id::text as pulse_site_id, to_char(a.week_start, 'YYYY-MM-DD') as week_start, a.status,
                 coalesce(case when a.status = 'reopened' then a.reopened_at end, a.approved_at, a.updated_at) as at
            from crew.week_approvals a
            join crew.sites s on s.org_id = a.org_id and s.id = a.site_id
           where a.org_id = ${orgId} and a.week_start between ${addDaysIso(from, -6)}::date and ${to}::date
           order by a.week_start, s.code`,
    );
    // Paid segment minutes per person, site, day and job (null = not on a job), for the job share of
    // each approved day (SPEC 8.2). Segments of an approved week are frozen with its time cards.
    const segments = (await tableExists(db, 'crew.time_segments'))
      ? await query<{
          person_id: string;
          site_id: string;
          work_date: string;
          pulse_job_id: string | null;
          minutes: number | string;
        }>(
          db,
          sql`select seg.person_id::text as person_id, seg.site_id::text as site_id, to_char(seg.work_date, 'YYYY-MM-DD') as work_date,
                     seg.pulse_job_id::text as pulse_job_id, sum(seg.minutes)::int as minutes
                from crew.time_segments seg
               where seg.org_id = ${orgId} and seg.work_date between ${from}::date and ${to}::date and seg.kind in ('work', 'paid_break')
               group by seg.person_id, seg.site_id, seg.work_date, seg.pulse_job_id`,
        )
      : [];
    const dayKey = (person: string, site: string, date: string) => `${person}|${site}|${date}`;
    const byDay = new Map<string, { total: number; jobs: Map<string, number> }>();
    for (const seg of segments) {
      const minutes = Math.max(0, Number(seg.minutes) || 0);
      const key = dayKey(seg.person_id, seg.site_id, seg.work_date);
      const day = byDay.get(key) ?? { total: 0, jobs: new Map<string, number>() };
      day.total += minutes;
      if (seg.pulse_job_id) day.jobs.set(seg.pulse_job_id, (day.jobs.get(seg.pulse_job_id) ?? 0) + minutes);
      byDay.set(key, day);
    }
    const rows: CrewApprovedHoursRow[] = found.map((row) => {
      const regular = minutesToHours100(row.regular_minutes);
      const overtime = minutesToHours100(row.ot_minutes);
      const doubleTime = minutesToHours100(row.dt_minutes);
      const day = byDay.get(dayKey(row.person_id, row.site_id, row.work_date));
      return {
        personId: row.person_id,
        number: row.number,
        name: personName(row),
        siteId: row.site_id,
        siteCode: row.site_code,
        pulseSiteId: row.pulse_site_id,
        weekStart: row.week_start,
        workDate: row.work_date,
        laborClassId: row.labor_class_id,
        laborClassCode: row.labor_class_code,
        pulseLaborClassId: row.pulse_labor_class_id,
        regularHours: hours100Text(regular),
        overtimeHours: hours100Text(overtime),
        doubleTimeHours: hours100Text(doubleTime),
        totalHours: hours100Text(regular + overtime + doubleTime),
        approvedAt: isoOf(row.approved_at),
        segmentMinutes: day?.total ?? 0,
        jobMinutes: [...(day?.jobs ?? new Map<string, number>())]
          .filter(([, minutes]) => minutes > 0)
          .map(([pulseJobId, minutes]) => ({ pulseJobId, minutes }))
          .sort((a, b) => a.pulseJobId.localeCompare(b.pulseJobId)),
      };
    });
    const weeks: CrewWeekState[] = weekRows.map((row) => ({
      siteId: row.site_id,
      pulseSiteId: row.pulse_site_id,
      weekStart: row.week_start,
      status: row.status,
      at: isoOf(row.at),
    }));
    return { available: true, rows, weeks };
  } catch {
    return FAILED;
  }
}

/** The longest an open run counts for a suggestion (a forgotten clock out never adds a whole day). */
const OPEN_RUN_CAP_MINUTES = 16 * 60;

/**
 * Labor hours per Pulse job and Pulse labor class at the Crew sites mapped to `pulseSiteId`, on
 * `date` (SPEC 8.2 flow out 2): closed work segments on a Pulse job plus the run still going now. Each
 * person's minutes on a job are converted once, then added. Nothing is written anywhere.
 */
export async function getSuggestedJobHours(
  db: BridgeExecutor,
  input: { readonly orgId: string; readonly pulseSiteId: string; readonly date: string; readonly now?: Date },
): Promise<CrewRows<CrewSuggestedJobHours>> {
  const { orgId, pulseSiteId, date } = input;
  if (!isUuid(orgId) || !isUuid(pulseSiteId) || !ISO_DATE.test(date)) return BAD_INPUT;
  const now = input.now ?? new Date();
  try {
    if (!(await clockReady(db, 'crew.time_segments', 'crew.punches'))) return NOT_INSTALLED;
    const closed = await query<{
      pulse_job_id: string;
      person_id: string;
      pulse_labor_class_id: string | null;
      minutes: number | string;
    }>(
      db,
      sql`select seg.pulse_job_id::text as pulse_job_id, seg.person_id::text as person_id, lc.pulse_labor_class_id::text as pulse_labor_class_id, sum(seg.minutes)::int as minutes
            from crew.time_segments seg
            join crew.sites s on s.org_id = seg.org_id and s.id = seg.site_id and s.pulse_site_id = ${pulseSiteId}
            join crew.people p on p.org_id = seg.org_id and p.id = seg.person_id
            left join crew.labor_classes lc on lc.org_id = p.org_id and lc.id = p.labor_class_id
           where seg.org_id = ${orgId} and seg.work_date = ${date}::date and seg.kind in ('work', 'paid_break') and seg.pulse_job_id is not null
           group by seg.pulse_job_id, seg.person_id, lc.pulse_labor_class_id`,
    );
    const open = await query<{
      person_id: string;
      kind: string;
      pulse_job_id: string | null;
      punched_at: unknown;
      pulse_labor_class_id: string | null;
    }>(
      db,
      sql`select distinct on (pu.person_id) pu.person_id::text as person_id, pu.kind, pu.pulse_job_id::text as pulse_job_id, pu.punched_at, lc.pulse_labor_class_id::text as pulse_labor_class_id
            from crew.punches pu
            join crew.sites s on s.org_id = pu.org_id and s.id = pu.site_id and s.pulse_site_id = ${pulseSiteId}
            join crew.people p on p.org_id = pu.org_id and p.id = pu.person_id
            left join crew.labor_classes lc on lc.org_id = p.org_id and lc.id = p.labor_class_id
           where pu.org_id = ${orgId} and pu.work_date = ${date}::date and pu.superseded_at is null
           order by pu.person_id, pu.punched_at desc`,
    );
    const perPerson = new Map<
      string,
      { job: string; cls: string | null; person: string; minutes: number; open: boolean }
    >();
    const key = (job: string, cls: string | null, person: string) => `${job}|${cls ?? ''}|${person}`;
    for (const row of closed) {
      perPerson.set(key(row.pulse_job_id, row.pulse_labor_class_id, row.person_id), {
        job: row.pulse_job_id,
        cls: row.pulse_labor_class_id,
        person: row.person_id,
        minutes: Number(row.minutes) || 0,
        open: false,
      });
    }
    for (const row of open) {
      if (!row.pulse_job_id || !['in', 'switch', 'break_end'].includes(row.kind)) continue;
      const started = new Date(isoOf(row.punched_at)).getTime();
      const minutes = Math.min(
        OPEN_RUN_CAP_MINUTES,
        Math.max(0, Math.floor((now.getTime() - started) / 60_000)),
      );
      const k = key(row.pulse_job_id, row.pulse_labor_class_id, row.person_id);
      const entry = perPerson.get(k) ?? {
        job: row.pulse_job_id,
        cls: row.pulse_labor_class_id,
        person: row.person_id,
        minutes: 0,
        open: false,
      };
      perPerson.set(k, { ...entry, minutes: entry.minutes + minutes, open: true });
    }
    const groups = new Map<
      string,
      { job: string; cls: string | null; hours100: number; people: Set<string>; still: Set<string> }
    >();
    for (const entry of perPerson.values()) {
      if (entry.minutes <= 0) continue;
      const k = `${entry.job}|${entry.cls ?? ''}`;
      const group = groups.get(k) ?? {
        job: entry.job,
        cls: entry.cls,
        hours100: 0,
        people: new Set<string>(),
        still: new Set<string>(),
      };
      group.hours100 += minutesToHours100(entry.minutes);
      group.people.add(entry.person);
      if (entry.open) group.still.add(entry.person);
      groups.set(k, group);
    }
    const rows = [...groups.values()]
      .map((group) => ({
        pulseJobId: group.job,
        pulseLaborClassId: group.cls,
        laborHours: hours100Text(group.hours100),
        people: group.people.size,
        stillWorking: group.still.size,
      }))
      .sort(
        (a, b) =>
          a.pulseJobId.localeCompare(b.pulseJobId) ||
          (a.pulseLaborClassId ?? '').localeCompare(b.pulseLaborClassId ?? ''),
      );
    return { available: true, rows };
  } catch {
    return FAILED;
  }
}

/**
 * Latest approval visible to the agency bill comparison. Keep the same eligibility
 * rules as getAgencyHours, returning only a day in the caller's workspace timezone.
 */
export async function lastAgencyApprovalDay(
  db: BridgeExecutor,
  input: { readonly orgId: string; readonly timezone: string },
): Promise<string | null> {
  if (!isUuid(input.orgId)) return null;
  try {
    if (!(await clockReady(db, 'crew.time_days', 'crew.week_approvals'))) return null;
    const [row] = await query<{ day: string | null }>(
      db,
      sql`select (max(a.approved_at) at time zone ${input.timezone})::date::text as day
            from crew.week_approvals a
           where a.org_id = ${input.orgId} and a.status = 'approved'
             and exists (
               select 1 from crew.time_days d
               join crew.people p on p.org_id = d.org_id and p.id = d.person_id
               join core.vendors v on v.org_id = p.org_id and v.id = p.agency_vendor_id
               where d.org_id = a.org_id and d.site_id = a.site_id and d.week_start = a.week_start
                 and p.is_sample = false and d.worked_minutes > 0
             )`,
    );
    return row?.day ?? null;
  } catch {
    return null;
  }
}

/**
 * Approved hours per agency for the site weeks that start on `weekStart` (SPEC 8.6), per person.
 * Ledger compares them with the agency's bill ("Agency billed 412 hours. Crew recorded 396.").
 * Weeks not approved yet are counted in `weeksWaiting`, never in the hours.
 */
export async function getAgencyHours(
  db: BridgeExecutor,
  input: { readonly orgId: string; readonly weekStart: string; readonly vendorId?: string | null },
): Promise<CrewRows<CrewAgencyHours>> {
  const { orgId, weekStart } = input;
  if (!isUuid(orgId) || !ISO_DATE.test(weekStart) || (input.vendorId && !isUuid(input.vendorId)))
    return BAD_INPUT;
  try {
    if (!(await clockReady(db, 'crew.time_days', 'crew.week_approvals'))) return NOT_INSTALLED;
    const found = await query<{
      vendor_id: string;
      vendor_name: string;
      person_id: string;
      number: string;
      first_name: string;
      last_name: string;
      preferred_name: string | null;
      agency_ref: string | null;
      site_id: string;
      approved: boolean;
      regular_minutes: number;
      ot_minutes: number;
      dt_minutes: number;
    }>(
      db,
      sql`select p.agency_vendor_id::text as vendor_id, v.name as vendor_name, p.id::text as person_id, p.number, p.first_name, p.last_name, p.preferred_name, p.agency_ref,
                 d.site_id::text as site_id, (a.status = 'approved') is true as approved, d.regular_minutes, d.ot_minutes, d.dt_minutes
            from crew.time_days d
            join crew.people p on p.org_id = d.org_id and p.id = d.person_id
            join core.vendors v on v.org_id = p.org_id and v.id = p.agency_vendor_id
            left join crew.week_approvals a on a.org_id = d.org_id and a.site_id = d.site_id and a.week_start = d.week_start
           where d.org_id = ${orgId} and d.week_start = ${weekStart}::date and p.agency_vendor_id is not null and p.is_sample = false and d.worked_minutes > 0
             ${input.vendorId ? sql`and p.agency_vendor_id = ${input.vendorId}` : sql``}
           order by v.name, p.number, d.work_date`,
    );
    const agencies = new Map<
      string,
      {
        name: string;
        hours100: number;
        waiting: Set<string>;
        people: Map<string, { number: string; name: string; agencyRef: string | null; hours100: number }>;
      }
    >();
    for (const row of found) {
      const agency = agencies.get(row.vendor_id) ?? {
        name: row.vendor_name,
        hours100: 0,
        waiting: new Set<string>(),
        people: new Map(),
      };
      if (!row.approved) {
        agency.waiting.add(row.site_id);
        agencies.set(row.vendor_id, agency);
        continue;
      }
      const day =
        minutesToHours100(row.regular_minutes) +
        minutesToHours100(row.ot_minutes) +
        minutesToHours100(row.dt_minutes);
      const person = agency.people.get(row.person_id) ?? {
        number: row.number,
        name: personName(row),
        agencyRef: row.agency_ref,
        hours100: 0,
      };
      agency.people.set(row.person_id, { ...person, hours100: person.hours100 + day });
      agency.hours100 += day;
      agencies.set(row.vendor_id, agency);
    }
    const rows: CrewAgencyHours[] = [...agencies.entries()].map(([vendorId, agency]) => ({
      vendorId,
      vendorName: agency.name,
      weekStart,
      hours: hours100Text(agency.hours100),
      people: [...agency.people.entries()].map(([personId, person]) => ({
        personId,
        number: person.number,
        name: person.name,
        agencyRef: person.agencyRef,
        hours: hours100Text(person.hours100),
      })),
      weeksWaiting: agency.waiting.size,
    }));
    return { available: true, rows };
  } catch {
    return FAILED;
  }
}
