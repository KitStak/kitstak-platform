/**
 * "Bring labor classes and wages from Crew" (docs/crew/SPEC.md 8.2). When Pulse is added to a
 * workspace that already runs KitStak Crew, wages move to Pulse: for each Crew labor class Pulse makes
 * the class if it is missing and one rate row dated today, with wage = the hours weighted average of
 * the active people's Crew wages in that class over the last 8 weeks and the Pulse default burdens.
 * It is shown as a preview first. After the save Crew stamps those wages as sent and stops using them.
 *
 * Needs `rate:manage` in Pulse and the pay right in Crew (the bridge refuses the wage read otherwise).
 * A class that already has a rate dated today is left as it is and listed.
 */
import 'server-only';
import { sql } from 'drizzle-orm';
import { db } from '@/server/db';
import { scoped } from '@/server/db/scope';
import { crewClassWages, crewMarkWagesSent, crewReady } from '@/server/integrations/crew';
import { invalid } from '@/server/errors';
import { inTx, rows, todayInZone, type DomainContext } from './_shared';
import { requirePulse } from './access';
import { insertLaborClass, insertLaborRate } from './labor';
import { loadSettings } from './settings';

export interface CrewWageRowDTO {
  readonly crewClassId: string;
  readonly code: string;
  readonly name: string;
  readonly kind: 'employee' | 'temp_agency';
  /** The Pulse class it lands in, or null when Pulse makes a new one. */
  readonly pulseClassId: string | null;
  readonly pulseClassName: string | null;
  readonly wageCents: number | null;
  readonly people: number;
  readonly hours: string;
  /** What happens on save, in plain words. */
  readonly outcome: 'add' | 'no_wage' | 'has_rate_today' | 'already_sent';
}

export interface CrewWagesPreviewDTO {
  readonly state: 'ready' | 'not_connected' | 'no_access' | 'failed';
  readonly date: string;
  readonly rows: readonly CrewWageRowDTO[];
  /** How many rows a save adds. */
  readonly toAdd: number;
}

export interface CrewWagesResultDTO {
  readonly classesMade: number;
  readonly ratesAdded: number;
  readonly wagesStamped: number;
  readonly message: string;
}

async function today(ctx: DomainContext): Promise<string> {
  const [site] = await rows<{ timezone: string }>(
    db,
    sql`SELECT timezone FROM pulse.sites WHERE org_id = ${ctx.orgId} AND deleted_at IS NULL ORDER BY is_default DESC, code LIMIT 1`,
  );
  return todayInZone(site?.timezone ?? 'America/New_York');
}

/** The preview: what a save would make, per Crew class. */
export const previewCrewWages = scoped(async function previewCrewWages(
  ctx: DomainContext,
): Promise<CrewWagesPreviewDTO> {
  await requirePulse(ctx, 'rate:manage');
  const date = await today(ctx);
  if (!(await crewReady(ctx))) return { state: 'not_connected', date, rows: [], toAdd: 0 };
  const answer = await crewClassWages(ctx, date);
  if (!answer.available)
    return {
      state:
        answer.reason === 'no_access'
          ? 'no_access'
          : answer.reason === 'not_installed'
            ? 'not_connected'
            : 'failed',
      date,
      rows: [],
      toAdd: 0,
    };
  const classes = await rows<{ id: string; code: string; name: string }>(
    db,
    sql`SELECT id, code, name FROM pulse.labor_classes WHERE org_id = ${ctx.orgId} AND deleted_at IS NULL`,
  );
  const byId = new Map(classes.map((row) => [row.id, row]));
  const byCode = new Map(classes.map((row) => [row.code.toLowerCase(), row]));
  const ratedToday = new Set(
    (
      await rows<{ labor_class_id: string }>(
        db,
        sql`SELECT labor_class_id FROM pulse.labor_rates WHERE org_id = ${ctx.orgId} AND deleted_at IS NULL AND site_id IS NULL AND effective_from = ${date}::date`,
      )
    ).map((row) => row.labor_class_id),
  );
  const out: CrewWageRowDTO[] = answer.rows.map((row) => {
    const pulse =
      (row.pulseLaborClassId ? byId.get(row.pulseLaborClassId) : undefined) ??
      byCode.get(row.code.toLowerCase()) ??
      null;
    const outcome: CrewWageRowDTO['outcome'] = row.alreadySent
      ? 'already_sent'
      : row.wageCents === null
        ? 'no_wage'
        : pulse && ratedToday.has(pulse.id)
          ? 'has_rate_today'
          : 'add';
    return {
      crewClassId: row.laborClassId,
      code: row.code,
      name: row.name,
      kind: row.kind,
      pulseClassId: pulse?.id ?? null,
      pulseClassName: pulse?.name ?? null,
      wageCents: row.wageCents,
      people: row.people,
      hours: row.hours,
      outcome,
    };
  });
  return { state: 'ready', date, rows: out, toAdd: out.filter((row) => row.outcome === 'add').length };
});

/** The save: classes and rates in one transaction, then the stamp in Crew. */
export const bringCrewWages = scoped(async function bringCrewWages(
  ctx: DomainContext,
): Promise<CrewWagesResultDTO> {
  const preview = await previewCrewWages(ctx);
  if (preview.state === 'no_access')
    throw invalid(
      'Your Crew role cannot see pay, so the wages cannot be read. Ask a Crew owner or payroll person to do this.',
    );
  if (preview.state !== 'ready')
    throw invalid('KitStak Crew could not be read just now. Nothing was changed. Try again in a minute.');
  const adding = preview.rows.filter((row) => row.outcome === 'add');
  if (adding.length === 0)
    return {
      classesMade: 0,
      ratesAdded: 0,
      wagesStamped: 0,
      message: 'Nothing new to bring from Crew. Every class already has its wage here.',
    };
  const settings = await loadSettings(ctx.orgId);
  let classesMade = 0;
  await inTx(async (tx) => {
    for (const row of adding) {
      let classId = row.pulseClassId;
      if (!classId) {
        const made = await insertLaborClass(tx, ctx, { code: row.code, name: row.name, kind: row.kind });
        classId = made.id;
        classesMade += 1;
      }
      await insertLaborRate(tx, ctx, {
        laborClassId: classId,
        siteId: null,
        effectiveFrom: preview.date,
        wageCents: row.wageCents!,
        payrollTaxBp: settings.defaultPayrollTaxBp,
        benefitsBp: settings.defaultBenefitsBp,
        otherBurdenBp: settings.defaultOtherBurdenBp,
        overheadPerHourCents: settings.defaultOverheadPerHourCents,
        note: `From KitStak Crew: the average wage of ${row.people} ${row.people === 1 ? 'person' : 'people'} over ${row.hours} hours in the last 8 weeks.`,
        source: 'system',
        sourceRef: `crew_wage:${row.crewClassId}:${preview.date}`,
      });
    }
  });
  const wagesStamped = await crewMarkWagesSent(
    ctx,
    adding.map((row) => row.crewClassId),
  );
  const parts = [`${adding.length} ${adding.length === 1 ? 'rate' : 'rates'} added from Crew, dated today`];
  if (classesMade > 0)
    parts.push(`${classesMade} new ${classesMade === 1 ? 'labor class' : 'labor classes'}`);
  return {
    classesMade,
    ratesAdded: adding.length,
    wagesStamped,
    message: `${parts.join(', ')}. Crew now uses these rates.`,
  };
});
