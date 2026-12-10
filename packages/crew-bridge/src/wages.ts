/**
 * Wages move to Pulse the day Pulse is added (docs/crew/SPEC.md 8.2). Pulse Labor shows "Bring labor
 * classes and wages from Crew": it makes any missing class and one rate row per class dated today,
 * with wage = the hours weighted average of the active people's Crew wages in that class over the last
 * 8 weeks. Then `person_wages.sent_to_pulse_at` is stamped and Crew stops using its wages.
 *
 * This is the only bridge read that carries pay, so it takes the reader and answers `no_access`
 * unless that person may see pay in Crew (owner, admin, payroll). The one write (`markWagesSentToPulse`)
 * needs the same right and touches nothing but the stamp.
 */
import { sql } from 'drizzle-orm';
import { resolveCrewAccess } from './access';
import { crewAvailability, isUuid, query, type BridgeExecutor } from './executor';
import { ISO_DATE, addDaysIso, inList } from './shared';
import type { CrewReader } from './types';

export interface CrewClassWage {
  readonly laborClassId: string;
  readonly code: string;
  readonly name: string;
  readonly kind: 'employee' | 'temp_agency';
  /** The Pulse class this Crew class mirrors, if any. */
  readonly pulseLaborClassId: string | null;
  /** Hours weighted average of the people's wages in force on each day worked, cents; null when nobody has a wage. */
  readonly wageCents: number | null;
  /** People in the class with a wage. */
  readonly people: number;
  /** Worked hours in the 8 weeks that weighed the average ("412.50"). */
  readonly hours: string;
  /** The class's typed wage (temp agencies), used when nobody worked. */
  readonly typedWageCents: number | null;
  readonly alreadySent: boolean;
}

export type CrewClassWages =
  | { readonly available: true; readonly rows: readonly CrewClassWage[] }
  | { readonly available: false; readonly reason: 'not_installed' | 'no_access' | 'failed' };

/**
 * Wage per Crew labor class over the 8 weeks before `onDate`, weighted by worked hours (a person who
 * worked no hours counts once, at their current wage, so a class with no hours still has a number).
 * Integer cents, rounded half away from zero once.
 */
export async function getClassWages(
  db: BridgeExecutor,
  who: CrewReader,
  input: { readonly onDate: string },
): Promise<CrewClassWages> {
  if (!isUuid(who.orgId) || !isUuid(who.userId) || !ISO_DATE.test(input.onDate))
    return { available: false, reason: 'no_access' };
  try {
    if (!(await crewAvailability(db)).installed) return { available: false, reason: 'not_installed' };
    const access = await resolveCrewAccess(db, who);
    if (!access.canSeePay) return { available: false, reason: 'no_access' };
    const from = addDaysIso(input.onDate, -56);
    const found = await query<{
      class_id: string;
      code: string;
      name: string;
      kind: 'employee' | 'temp_agency';
      pulse_labor_class_id: string | null;
      typed_wage: number | null;
      person_id: string | null;
      minutes: number | string | null;
      weighted: string | null;
      current_wage: number | null;
      sent: boolean | null;
    }>(
      db,
      sql`select lc.id::text as class_id, lc.code, lc.name, lc.kind, lc.pulse_labor_class_id::text as pulse_labor_class_id, lc.wage_cents as typed_wage,
                 p.id::text as person_id,
                 (select coalesce(sum(d.worked_minutes), 0) from crew.time_days d where d.org_id = p.org_id and d.person_id = p.id and d.work_date between ${from}::date and ${input.onDate}::date) as minutes,
                 (select sum(d.worked_minutes::numeric * w.wage_cents)::text
                    from crew.time_days d
                    join lateral (select pw.wage_cents from crew.person_wages pw where pw.org_id = d.org_id and pw.person_id = d.person_id and pw.effective_from <= d.work_date order by pw.effective_from desc limit 1) w on true
                   where d.org_id = p.org_id and d.person_id = p.id and d.work_date between ${from}::date and ${input.onDate}::date) as weighted,
                 (select pw.wage_cents from crew.person_wages pw where pw.org_id = p.org_id and pw.person_id = p.id and pw.effective_from <= ${input.onDate}::date order by pw.effective_from desc limit 1) as current_wage,
                 (select bool_and(pw.sent_to_pulse_at is not null) from crew.person_wages pw where pw.org_id = p.org_id and pw.person_id = p.id) as sent
            from crew.labor_classes lc
            left join crew.people p on p.org_id = lc.org_id and p.labor_class_id = lc.id and p.deleted_at is null and p.status = 'active' and p.is_sample = false
           where lc.org_id = ${who.orgId} and lc.deleted_at is null and lc.archived_at is null
           order by lc.name`,
    );
    const classes = new Map<
      string,
      {
        row: (typeof found)[number];
        minutes: number;
        weighted: number;
        people: number;
        flat: number[];
        sent: boolean;
      }
    >();
    for (const row of found) {
      const entry = classes.get(row.class_id) ?? {
        row,
        minutes: 0,
        weighted: 0,
        people: 0,
        flat: [],
        sent: true,
      };
      if (row.person_id && row.current_wage !== null) {
        const minutes = Number(row.minutes) || 0;
        entry.people += 1;
        if (row.sent === false) entry.sent = false;
        if (minutes > 0 && row.weighted !== null) {
          entry.minutes += minutes;
          entry.weighted += Number(row.weighted);
        } else entry.flat.push(Number(row.current_wage));
      }
      classes.set(row.class_id, entry);
    }
    const rows: CrewClassWage[] = [...classes.values()].map(
      ({ row, minutes, weighted, people, flat, sent }) => {
        let wageCents: number | null = null;
        if (minutes > 0) wageCents = Math.round(weighted / minutes);
        else if (flat.length > 0)
          wageCents = Math.round(flat.reduce((sum, value) => sum + value, 0) / flat.length);
        else if (row.typed_wage !== null) wageCents = Number(row.typed_wage);
        return {
          laborClassId: row.class_id,
          code: row.code,
          name: row.name,
          kind: row.kind,
          pulseLaborClassId: row.pulse_labor_class_id,
          wageCents,
          people,
          hours: (Math.round((minutes * 100) / 60) / 100).toFixed(2),
          typedWageCents: row.typed_wage === null ? null : Number(row.typed_wage),
          alreadySent: people > 0 && sent,
        };
      },
    );
    return { available: true, rows };
  } catch {
    return { available: false, reason: 'failed' };
  }
}

/**
 * Stamps `sent_to_pulse_at` on the wages of active people in the given Crew classes (after Pulse saved
 * the rates). Needs the pay right in Crew. Answers how many wage rows were stamped; never throws.
 */
export async function markWagesSentToPulse(
  db: BridgeExecutor,
  who: CrewReader,
  input: { readonly laborClassIds: readonly string[] },
): Promise<number> {
  const ids = [...new Set(input.laborClassIds.filter(isUuid))].slice(0, 200);
  if (!isUuid(who.orgId) || !isUuid(who.userId) || ids.length === 0) return 0;
  try {
    if (!(await crewAvailability(db)).installed) return 0;
    if (!(await resolveCrewAccess(db, who)).canSeePay) return 0;
    const done = await query<{ id: string }>(
      db,
      sql`update crew.person_wages pw set sent_to_pulse_at = now(), updated_at = now()
            from crew.people p
           where pw.org_id = ${who.orgId} and p.org_id = pw.org_id and p.id = pw.person_id and pw.sent_to_pulse_at is null
             and p.labor_class_id in (${inList(ids)})
       returning pw.id::text as id`,
    );
    return done.length;
  } catch {
    return 0;
  }
}
