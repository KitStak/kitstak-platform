/**
 * Floor reads for sibling apps (docs/crew/SPEC.md 8.1, 8.3 and 8.4): who is clocked in right now,
 * what people are cleared for, and approved days out. System reads: names, numbers, sites, card
 * status and skill levels only. Never pay, private details, attendance, a time off type or a reason.
 * Every read never throws and answers `{ available: false, reason }` when Crew is not here.
 */
import { sql } from 'drizzle-orm';
import { crewAvailability, isUuid, query, tableExists, type BridgeExecutor } from './executor';
import {
  BAD_INPUT,
  FAILED,
  ISO_DATE,
  NOT_INSTALLED,
  cleanIds,
  daysBetween,
  inList,
  isoOf,
  personName,
} from './shared';
import type { CrewCertStatus, CrewClearance, CrewOnSitePerson, CrewRows, CrewTimeOffDay } from './types';

/** A clock in older than this with no clock out is a forgotten clock out, not someone on site (SPEC 4.2). */
const OPEN_RUN_HOURS = 16;

/**
 * People clocked in right now at one site (by Crew site id or by the WMS warehouse it is linked to),
 * or at every site. Their current area, Pulse job, since when and whether they are on a break.
 */
export async function getWhoIsOnSite(
  db: BridgeExecutor,
  input: {
    readonly orgId: string;
    readonly siteId?: string | null;
    readonly wmsWarehouseId?: string | null;
    readonly now?: Date;
  },
): Promise<CrewRows<CrewOnSitePerson>> {
  const { orgId } = input;
  if (
    !isUuid(orgId) ||
    (input.siteId && !isUuid(input.siteId)) ||
    (input.wmsWarehouseId && input.wmsWarehouseId.length > 120)
  )
    return BAD_INPUT;
  const now = input.now ?? new Date();
  const after = new Date(now.getTime() - OPEN_RUN_HOURS * 3_600_000).toISOString();
  try {
    if (!(await crewAvailability(db)).installed || !(await tableExists(db, 'crew.punches')))
      return NOT_INSTALLED;
    const site = input.siteId
      ? sql`and s.id = ${input.siteId}`
      : input.wmsWarehouseId
        ? sql`and s.wms_warehouse_id = ${input.wmsWarehouseId}`
        : sql``;
    const found = await query<{
      person_id: string;
      number: string;
      first_name: string;
      last_name: string;
      preferred_name: string | null;
      kind: CrewOnSitePerson['kind'];
      wms_user_id: string | null;
      site_id: string;
      site_name: string;
      wms_warehouse_id: string | null;
      punch_kind: string;
      area_id: string | null;
      area_name: string | null;
      pulse_job_id: string | null;
      punched_at: unknown;
    }>(
      db,
      sql`select last.person_id::text as person_id, p.number, p.first_name, p.last_name, p.preferred_name, p.kind, p.wms_user_id,
                 s.id::text as site_id, s.name as site_name, s.wms_warehouse_id, last.kind as punch_kind,
                 run.area_id::text as area_id, ar.name as area_name, run.pulse_job_id::text as pulse_job_id, last.punched_at
            from (
              select distinct on (pu.person_id) pu.person_id, pu.site_id, pu.kind, pu.punched_at
                from crew.punches pu
               where pu.org_id = ${orgId} and pu.superseded_at is null and pu.punched_at > ${after}::timestamptz and pu.punched_at <= ${now.toISOString()}::timestamptz
               order by pu.person_id, pu.punched_at desc
            ) last
            join crew.sites s on s.org_id = ${orgId} and s.id = last.site_id ${site}
            join crew.people p on p.org_id = ${orgId} and p.id = last.person_id and p.deleted_at is null
            left join lateral (
              select w.area_id, w.pulse_job_id from crew.punches w
               where w.org_id = ${orgId} and w.person_id = last.person_id and w.superseded_at is null and w.kind in ('in', 'switch')
                 and w.punched_at <= last.punched_at
               order by w.punched_at desc limit 1
            ) run on true
            left join crew.areas ar on ar.org_id = ${orgId} and ar.id = run.area_id
           where last.kind <> 'out'
           order by s.name, p.last_name, p.first_name`,
    );
    const rows: CrewOnSitePerson[] = found.map((row) => ({
      personId: row.person_id,
      number: row.number,
      name: personName(row),
      kind: row.kind,
      siteId: row.site_id,
      siteName: row.site_name,
      wmsWarehouseId: row.wms_warehouse_id,
      areaId: row.area_id,
      areaName: row.area_name,
      pulseJobId: row.pulse_job_id,
      since: isoOf(row.punched_at),
      onBreak: row.punch_kind === 'break_start',
      wmsUserId: row.wms_user_id,
    }));
    return { available: true, rows };
  } catch {
    return FAILED;
  }
}

/**
 * A card's status on a date (SPEC 4.10): Expired after its last valid day, Ending soon within the
 * type's warning days, else Good. A card with no end date never ends.
 */
export function certStatusOn(expiresOn: string | null, onDate: string, warnDays: number): CrewCertStatus {
  if (!expiresOn) return 'good';
  if (expiresOn < onDate) return 'expired';
  return daysBetween(onDate, expiresOn) <= Math.max(0, warnDays) ? 'ending_soon' : 'good';
}

/**
 * What people are cleared for on `onDate` (SPEC 8.4: WMS task assignment skips a forklift putaway for
 * someone whose card ended). Pick the people by Crew person id or by WMS user id (up to 500), and
 * optionally only some certification codes. Per type, the card that lasts longest counts; a card
 * earned after the date does not count yet.
 */
export async function getClearances(
  db: BridgeExecutor,
  input: {
    readonly orgId: string;
    readonly personIds?: readonly string[];
    readonly wmsUserIds?: readonly string[];
    readonly certCodes?: readonly string[];
    readonly onDate: string;
  },
): Promise<CrewRows<CrewClearance>> {
  const { orgId, onDate } = input;
  const personIds = cleanIds(input.personIds).filter(isUuid);
  const wmsUserIds = cleanIds(input.wmsUserIds);
  const codes = cleanIds(input.certCodes, 50).map((code) => code.toUpperCase());
  if (!isUuid(orgId) || !ISO_DATE.test(onDate) || (personIds.length === 0 && wmsUserIds.length === 0))
    return BAD_INPUT;
  try {
    if (!(await crewAvailability(db)).installed || !(await tableExists(db, 'crew.person_certifications')))
      return NOT_INSTALLED;
    const who =
      personIds.length > 0
        ? sql`p.id in (${inList(personIds)})`
        : sql`p.wms_user_id in (${inList(wmsUserIds)})`;
    const people = await query<{
      person_id: string;
      number: string;
      first_name: string;
      last_name: string;
      preferred_name: string | null;
      wms_user_id: string | null;
    }>(
      db,
      sql`select p.id::text as person_id, p.number, p.first_name, p.last_name, p.preferred_name, p.wms_user_id
            from crew.people p where p.org_id = ${orgId} and p.deleted_at is null and ${who}
           order by p.last_name, p.first_name`,
    );
    if (people.length === 0) return { available: true, rows: [] };
    const ids = people.map((row) => row.person_id);
    const certs = await query<{
      person_id: string;
      code: string;
      name: string;
      warn_days: number;
      expires_on: string | null;
    }>(
      db,
      sql`select distinct on (pc.person_id, pc.type_id) pc.person_id::text as person_id, t.code, t.name, t.warn_days, to_char(pc.expires_on, 'YYYY-MM-DD') as expires_on
            from crew.person_certifications pc
            join crew.certification_types t on t.org_id = pc.org_id and t.id = pc.type_id and t.deleted_at is null
           where pc.org_id = ${orgId} and pc.deleted_at is null and pc.person_id in (${inList(ids)})
             and (pc.earned_on is null or pc.earned_on <= ${onDate}::date)
             ${codes.length > 0 ? sql`and upper(t.code) in (${inList(codes)})` : sql``}
           order by pc.person_id, pc.type_id, pc.expires_on desc nulls first`,
    );
    const skills = await query<{ person_id: string; name: string; kind: string; level: number }>(
      db,
      sql`select ps.person_id::text as person_id, s.name, s.kind, ps.level
            from crew.person_skills ps
            join crew.skills s on s.org_id = ps.org_id and s.id = ps.skill_id and s.deleted_at is null
           where ps.org_id = ${orgId} and ps.person_id in (${inList(ids)}) and ps.level > 0
           order by s.kind, s.name`,
    );
    const rows: CrewClearance[] = people.map((person) => ({
      personId: person.person_id,
      number: person.number,
      name: personName(person),
      wmsUserId: person.wms_user_id,
      certs: certs
        .filter((cert) => cert.person_id === person.person_id)
        .map((cert) => ({
          code: cert.code,
          name: cert.name,
          status: certStatusOn(cert.expires_on, onDate, Number(cert.warn_days) || 0),
          expiresOn: cert.expires_on,
        })),
      skills: skills
        .filter((skill) => skill.person_id === person.person_id)
        .map((skill) => ({ name: skill.name, kind: skill.kind, level: Number(skill.level) })),
    }));
    return { available: true, rows };
  } catch {
    return FAILED;
  }
}

/**
 * Approved days out in `[from, to]` (at most 120 days) for people picked by their login (core user id)
 * or by Crew person id (SPEC 8.3: Projects workload shows "Out"). No type, no reason, no minutes.
 */
export async function getTimeOff(
  db: BridgeExecutor,
  input: {
    readonly orgId: string;
    readonly userIds?: readonly string[];
    readonly personIds?: readonly string[];
    readonly from: string;
    readonly to: string;
  },
): Promise<CrewRows<CrewTimeOffDay>> {
  const { orgId, from, to } = input;
  const userIds = cleanIds(input.userIds).filter(isUuid);
  const personIds = cleanIds(input.personIds).filter(isUuid);
  if (
    !isUuid(orgId) ||
    !ISO_DATE.test(from) ||
    !ISO_DATE.test(to) ||
    to < from ||
    daysBetween(from, to) > 120 ||
    (userIds.length === 0 && personIds.length === 0)
  )
    return BAD_INPUT;
  try {
    if (!(await crewAvailability(db)).installed || !(await tableExists(db, 'crew.time_off_requests')))
      return NOT_INSTALLED;
    const who =
      userIds.length > 0 ? sql`p.user_id in (${inList(userIds)})` : sql`p.id in (${inList(personIds)})`;
    const found = await query<{
      person_id: string;
      user_id: string | null;
      minutes_per_day: number | null;
      days: unknown;
    }>(
      db,
      sql`select r.person_id::text as person_id, p.user_id::text as user_id, r.minutes_per_day, r.days
            from crew.time_off_requests r
            join crew.people p on p.org_id = r.org_id and p.id = r.person_id and p.deleted_at is null
           where r.org_id = ${orgId} and r.status = 'approved' and r.start_date <= ${to}::date and r.end_date >= ${from}::date and ${who}`,
    );
    const seen = new Map<string, CrewTimeOffDay>();
    for (const row of found) {
      const days = Array.isArray(row.days)
        ? (row.days as { date?: unknown }[])
        : typeof row.days === 'string'
          ? (JSON.parse(row.days) as { date?: unknown }[])
          : [];
      for (const day of days) {
        const date = typeof day.date === 'string' ? day.date : null;
        if (!date || date < from || date > to) continue;
        const key = `${row.person_id}:${date}`;
        const fullDay = row.minutes_per_day === null;
        const before = seen.get(key);
        seen.set(key, {
          personId: row.person_id,
          userId: row.user_id,
          date,
          fullDay: fullDay || Boolean(before?.fullDay),
        });
      }
    }
    const rows = [...seen.values()].sort(
      (a, b) => a.date.localeCompare(b.date) || a.personId.localeCompare(b.personId),
    );
    return { available: true, rows };
  } catch {
    return FAILED;
  }
}
