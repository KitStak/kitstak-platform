/**
 * `/time/fixes` (docs/crew/SPEC.md 6.1): every open "Needs a fix" across sites and weeks, worst first,
 * so nothing slips past payroll. A fix is open while its week is not approved. Blocking ones stop the
 * week's approval; warnings can be ticked "OK as is" when the week is approved. A shift still going is
 * not a missing clock out. Supervisors see their sites, payroll and up every site; needs `punch:edit`.
 */
import 'server-only';
import { and, asc, desc, eq, inArray, isNull, lte, sql } from 'drizzle-orm';
import { db } from '@/server/db';
import { scoped } from '@/server/db/scope';
import { people, punches, sites, timeDays } from '@/server/db/schema';
import { EXCEPTION_LABELS, isBlocking, type TimeException } from '@/lib/time/card';
import { PUNCH_LABELS } from '@/lib/time/edits';
import { formatClock } from '@/lib/time/zone';
import { requireCrew } from './access';
import type { DomainContext } from './_shared';
import { clockStatuses } from './kiosk-public';
import { siteInScope } from './people';
import { personName } from './schedule-dto';

export interface FixRow {
  readonly personId: string;
  readonly name: string;
  readonly number: string;
  readonly siteId: string;
  readonly siteName: string;
  readonly workDate: string;
  readonly weekStart: string;
  readonly exceptions: readonly {
    readonly code: string;
    readonly label: string;
    readonly blocking: boolean;
  }[];
  readonly blocking: boolean;
  /** The last live punch of the day, so the fixer sees where the day stopped. */
  readonly lastPunch: string | null;
  /** The punch to add for a one tap fix (missing clock out or break end), else null. */
  readonly quickFix: 'out' | 'break_end' | null;
}

export interface FixesDto {
  readonly rows: readonly FixRow[];
  readonly blocking: number;
  readonly warnings: number;
  readonly sites: readonly { readonly id: string; readonly name: string }[];
  readonly truncated: boolean;
}

const LIMIT = 300;

export const readFixes = scoped(async function readFixes(
  ctx: DomainContext,
  options: { readonly siteId?: string | null; readonly kind?: 'blocking' | 'warning' | null } = {},
): Promise<FixesDto> {
  const access = await requireCrew(ctx, 'punch:edit');
  const siteRows = (
    await db
      .select({ id: sites.id, name: sites.name, timezone: sites.timezone })
      .from(sites)
      .where(and(eq(sites.orgId, ctx.orgId), isNull(sites.deletedAt)))
      .orderBy(asc(sites.name))
  ).filter((site) => siteInScope(access, site.id));
  const ids = siteRows.map((site) => site.id).filter((id) => !options.siteId || id === options.siteId);
  if (ids.length === 0)
    return {
      rows: [],
      blocking: 0,
      warnings: 0,
      sites: siteRows.map(({ id, name }) => ({ id, name })),
      truncated: false,
    };
  const rows = await db
    .select({
      personId: timeDays.personId,
      workDate: timeDays.workDate,
      weekStart: timeDays.weekStart,
      siteId: timeDays.siteId,
      exceptions: timeDays.exceptions,
      number: people.number,
      firstName: people.firstName,
      lastName: people.lastName,
      preferredName: people.preferredName,
    })
    .from(timeDays)
    .innerJoin(people, and(eq(people.orgId, timeDays.orgId), eq(people.id, timeDays.personId)))
    .where(
      and(
        eq(timeDays.orgId, ctx.orgId),
        inArray(timeDays.siteId, ids),
        sql`cardinality(${timeDays.exceptions}) > 0`,
        sql`NOT EXISTS (SELECT 1 FROM crew.week_approvals a WHERE a.org_id = ${timeDays.orgId} AND a.site_id = ${timeDays.siteId} AND a.week_start = ${timeDays.weekStart} AND a.status = 'approved')`,
      ),
    )
    .orderBy(desc(timeDays.workDate))
    .limit(LIMIT + 1);
  const openIds = [
    ...new Set(
      rows
        .filter(
          (row) => row.exceptions.includes('missing_out') || row.exceptions.includes('missing_break_end'),
        )
        .map((row) => row.personId),
    ),
  ];
  const open = openIds.length > 0 ? await clockStatuses(db, ctx.orgId, openIds, new Date()) : new Map();
  const siteOf = new Map(siteRows.map((site) => [site.id, site]));
  const out: FixRow[] = [];
  for (const row of rows.slice(0, LIMIT)) {
    const status = open.get(row.personId) as { state: string; workDate: string | null } | undefined;
    const going = Boolean(status && status.state !== 'off' && status.workDate === row.workDate);
    const codes = going
      ? row.exceptions.filter((code) => code !== 'missing_out' && code !== 'missing_break_end')
      : row.exceptions;
    if (codes.length === 0) continue;
    const blocking = codes.some(isBlocking);
    if (options.kind === 'blocking' && !blocking) continue;
    if (options.kind === 'warning' && blocking) continue;
    const site = siteOf.get(row.siteId)!;
    const [last] = await db
      .select({ kind: punches.kind, breakKind: punches.breakKind, punchedAt: punches.punchedAt })
      .from(punches)
      .where(
        and(
          eq(punches.orgId, ctx.orgId),
          eq(punches.personId, row.personId),
          eq(punches.workDate, row.workDate),
          isNull(punches.supersededAt),
          lte(punches.punchedAt, new Date()),
        ),
      )
      .orderBy(desc(punches.punchedAt))
      .limit(1);
    const lastLabel = last
      ? `${last.kind === 'break_start' ? (last.breakKind === 'rest' ? 'Start rest break' : 'Start meal break') : (PUNCH_LABELS[last.kind] ?? last.kind)} at ${formatClock(last.punchedAt, site.timezone)}`
      : null;
    const onlyMissing = codes.every(
      (code) => code === 'missing_out' || code === 'missing_break_end' || !isBlocking(code),
    );
    const quickFix =
      onlyMissing && codes.includes('missing_break_end') && last?.kind === 'break_start'
        ? 'break_end'
        : onlyMissing && codes.includes('missing_out') && !codes.includes('missing_break_end')
          ? 'out'
          : null;
    out.push({
      personId: row.personId,
      name: personName(row),
      number: row.number,
      siteId: row.siteId,
      siteName: site.name,
      workDate: row.workDate,
      weekStart: row.weekStart,
      exceptions: codes.map((code) => ({
        code,
        label: EXCEPTION_LABELS[code as TimeException] ?? code,
        blocking: isBlocking(code),
      })),
      blocking,
      lastPunch: lastLabel,
      quickFix,
    });
  }
  out.sort(
    (a, b) =>
      Number(b.blocking) - Number(a.blocking) ||
      a.workDate.localeCompare(b.workDate) ||
      a.name.localeCompare(b.name),
  );
  return {
    rows: out,
    blocking: out.filter((row) => row.blocking).length,
    warnings: out.filter((row) => !row.blocking).length,
    sites: siteRows.map(({ id, name }) => ({ id, name })),
    truncated: rows.length > LIMIT,
  };
});
