/**
 * Payroll exports (docs/crew/SPEC.md 6.1 `/time/export`, 7 and 7.1). Approved weeks only. Two generic
 * layouts: by week (one row per person, site and week) and by day, and four payroll provider files
 * (ADP, Paychex, Gusto, QuickBooks Online Payroll) with the workspace's earning codes (`provider-files.ts`). No wage or pay columns: payroll
 * holds the pay **(choice)**. Every export writes a `crew.payroll_exports` row with the hours hash of
 * each site and week in it, and keeps the file (in the documents service), so a past file downloads
 * again byte for byte and the page can say "You exported this week on Nov 3" or "This week changed
 * after it was exported". Hours are converted once per person, day and bucket and then added, so the
 * file totals equal the timesheet to the cent of an hour (4.1).
 *
 * Also the `/export` streams `hours.csv` and `punches.csv` (approved weeks, `export:run`, pay type
 * only for pay readers).
 */
import 'server-only';
import { createHash, randomUUID } from 'node:crypto';
import { and, asc, desc, eq, gte, inArray, isNull, lte } from 'drizzle-orm';
import { vendors } from '@kitstak/db/schema';
import { readDocument, storeDocument } from '@kitstak/documents';
import { db, type Executor } from '@/server/db';
import { scoped } from '@/server/db/scope';
import {
  areas,
  laborClasses,
  payrollExports,
  people,
  personPay,
  punches,
  settings,
  sites,
  weekApprovals,
  type ExportedWeek,
} from '@/server/db/schema';
import { forbidden, invalid, notFound } from '@/server/errors';
import { parseCsv } from '@/lib/csv/parse';
import { exportFileName, toCsv } from '@/lib/csv/write';
import { addDays, formatDate, isRealDate } from '@/lib/dates';
import { paidTypeCodes } from './time-off-core';
import {
  buildHoursFile,
  dayHours,
  hours100Text,
  isoLocal,
  PAYROLL_LAYOUT_LABELS,
  type HoursApproval,
  type HoursFile,
  type HoursPerson,
  type HoursSite,
  type PayrollLayout,
} from '@/lib/time/hours';
import {
  buildProviderFile,
  codesFor,
  isProviderLayout,
  missingForProvider,
  readSavedCodes,
} from '@/lib/time/provider-files';
import { roundPunch } from '@/lib/time/round';
import { weekStartOf } from '@/lib/time/zone';
import { logActivity } from './activity';
import { crewFiles, fileOf, PAYROLL_FILE } from './files';
import { requireCrew } from './access';
import { inTx, isUuid, todayInZone, type DomainContext } from './_shared';
import { siteInScope } from './people';
import { rulesInForce } from './time-cards';
import { nameOr, siteWeekDays, userNames, type SiteWeekDay } from './week-hours';
import type { CsvFile } from './exports';

export interface WeekPick {
  readonly siteId: string;
  readonly weekStart: string;
}

const weekKey = (pick: WeekPick) => `${pick.siteId}|${pick.weekStart}`;

interface BuiltFile {
  readonly file: HoursFile;
  readonly weeks: readonly ExportedWeek[];
  readonly siteIds: readonly string[];
  readonly weekStart: string;
  readonly weekEnd: string;
  readonly hash: string;
}

async function peopleFor(
  executor: Executor,
  orgId: string,
  ids: readonly string[],
  withPay: boolean,
): Promise<Map<string, HoursPerson>> {
  if (ids.length === 0) return new Map();
  const rows = await executor
    .select({
      id: people.id,
      number: people.number,
      firstName: people.firstName,
      lastName: people.lastName,
      kind: people.kind,
      externalRefs: people.externalRefs,
      agency: vendors.name,
      laborClass: laborClasses.code,
      payType: personPay.payType,
    })
    .from(people)
    .leftJoin(vendors, eq(vendors.id, people.agencyVendorId))
    .leftJoin(
      laborClasses,
      and(eq(laborClasses.orgId, people.orgId), eq(laborClasses.id, people.laborClassId)),
    )
    .leftJoin(personPay, and(eq(personPay.orgId, people.orgId), eq(personPay.personId, people.id)))
    .where(and(eq(people.orgId, orgId), inArray(people.id, [...ids])));
  return new Map(
    rows.map((row) => [
      row.id,
      {
        id: row.id,
        number: row.number,
        payrollId: row.externalRefs?.payroll_id ?? row.externalRefs?.payroll ?? '',
        firstName: row.firstName,
        lastName: row.lastName,
        kind: row.kind,
        agency: row.agency ?? '',
        laborClass: row.laborClass ?? '',
        payType: withPay ? (row.payType ?? 'hourly') : null,
      },
    ]),
  );
}

/** The file for approved site weeks. Throws when a pick is not approved or not in scope. */
async function buildFile(
  executor: Executor,
  orgId: string,
  picks: readonly WeekPick[],
  layout: PayrollLayout,
  withPayType: boolean,
): Promise<BuiltFile> {
  const unique = [
    ...new Map(
      picks
        .filter((pick) => isUuid(pick.siteId) && isRealDate(pick.weekStart))
        .map((pick) => [weekKey(pick), pick]),
    ).values(),
  ];
  if (unique.length === 0) throw invalid('Pick at least one approved week.');
  if (unique.length > 60) throw invalid('Pick 60 weeks or fewer in one file.');
  const siteIds = [...new Set(unique.map((pick) => pick.siteId))];
  const siteRows = await executor
    .select({ id: sites.id, code: sites.code, name: sites.name, timezone: sites.timezone })
    .from(sites)
    .where(and(eq(sites.orgId, orgId), inArray(sites.id, siteIds)));
  if (siteRows.length !== siteIds.length) throw notFound('One of those sites');
  const approvalRows = await executor
    .select()
    .from(weekApprovals)
    .where(and(eq(weekApprovals.orgId, orgId), inArray(weekApprovals.siteId, siteIds)));
  const approvals: HoursApproval[] = [];
  const weeks: ExportedWeek[] = [];
  const days: SiteWeekDay[] = [];
  const names = await userNames(
    executor,
    approvalRows.map((row) => row.approvedBy),
  );
  for (const pick of unique) {
    const row = approvalRows.find(
      (entry) => entry.siteId === pick.siteId && entry.weekStart === pick.weekStart,
    );
    const site = siteRows.find((entry) => entry.id === pick.siteId)!;
    if (!row || row.status !== 'approved')
      throw invalid(
        `${site.name}, the week of ${formatDate(pick.weekStart)}, is not approved yet. Only approved weeks go to payroll.`,
      );
    const weekDays = await siteWeekDays(executor, orgId, pick.siteId, pick.weekStart);
    days.push(...weekDays);
    approvals.push({
      siteId: pick.siteId,
      weekStart: pick.weekStart,
      approvedBy: nameOr(names, row.approvedBy),
      approvedAt: row.approvedAt,
    });
    weeks.push({ siteId: pick.siteId, weekStart: pick.weekStart, hoursHash: row.hoursHash });
  }
  const peopleMap = await peopleFor(
    executor,
    orgId,
    [...new Set(days.map((day) => day.personId))],
    withPayType,
  );
  const siteMap = new Map<string, HoursSite>(
    siteRows.map((row) => [row.id, { id: row.id, code: row.code, timezone: row.timezone }]),
  );
  const paidTypes = await paidTypeCodes(executor, orgId);
  let file: HoursFile;
  if (isProviderLayout(layout)) {
    const [saved] = await executor
      .select({ codes: settings.payrollCodes })
      .from(settings)
      .where(eq(settings.orgId, orgId));
    const codes = codesFor(layout, readSavedCodes(saved?.codes), paidTypes);
    const missing = missingForProvider(layout, codes);
    if (missing) throw invalid(missing);
    file = buildProviderFile({ layout, days, people: peopleMap, sites: siteMap, paidTypes, codes });
  } else {
    file = buildHoursFile({
      layout,
      days,
      people: peopleMap,
      sites: siteMap,
      approvals,
      paidTypes,
      withPayType,
    });
  }
  const starts = unique.map((pick) => pick.weekStart).sort();
  const hash = createHash('sha256')
    .update(
      weeks
        .map((week) => `${weekKey(week)}|${week.hoursHash}`)
        .sort()
        .join('\n'),
    )
    .digest('hex');
  return { file, weeks, siteIds, weekStart: starts[0]!, weekEnd: addDays(starts.at(-1)!, 6), hash };
}

/** The file name part of each layout (`hours-by-week-<org>-<from>-<to>.csv`). */
const EXPORT_STREAMS: Readonly<Record<PayrollLayout, string>> = {
  generic_week: 'hours-by-week',
  generic_day: 'hours-by-day',
  adp_wfn: 'adp-paydata',
  paychex_flex: 'paychex-hours',
  gusto: 'gusto-hours',
  qbo_payroll: 'quickbooks-timesheets',
};

export interface ExportPreview {
  readonly columns: readonly string[];
  readonly rows: readonly (readonly string[])[];
  readonly rowCount: number;
  readonly shown: number;
  readonly totals: {
    readonly regular: string;
    readonly overtime: string;
    readonly doubleTime: string;
    readonly total: string;
  };
  readonly people: number;
  readonly warnings: readonly string[];
}

const PREVIEW_ROWS = 200;

async function warningsFor(
  orgId: string,
  weeks: readonly ExportedWeek[],
  siteNames: ReadonlyMap<string, string>,
  siteZones: ReadonlyMap<string, string>,
): Promise<string[]> {
  if (weeks.length === 0) return [];
  const past = await db
    .select({ createdAt: payrollExports.createdAt, weeks: payrollExports.weeks })
    .from(payrollExports)
    .where(
      and(
        eq(payrollExports.orgId, orgId),
        gte(payrollExports.weekEnd, weeks.map((week) => week.weekStart).sort()[0]!),
      ),
    )
    .orderBy(desc(payrollExports.createdAt))
    .limit(200);
  const out: string[] = [];
  for (const week of weeks) {
    const last = past.find((entry) =>
      entry.weeks.some((item) => item.siteId === week.siteId && item.weekStart === week.weekStart),
    );
    if (!last) continue;
    const then = last.weeks.find((item) => item.siteId === week.siteId && item.weekStart === week.weekStart)!;
    const where = `${siteNames.get(week.siteId) ?? 'A site'}, week of ${formatDate(week.weekStart)}`;
    const sentOn = formatDate(todayInZone(siteZones.get(week.siteId) ?? 'UTC', last.createdAt));
    out.push(
      then.hoursHash === week.hoursHash
        ? `${where}: you exported this week on ${sentOn}. Sending it again pays it twice unless payroll replaces the old file.`
        : `${where}: this week changed after it was exported on ${sentOn}. Send the new file and tell payroll to replace the old one.`,
    );
  }
  return out;
}

export const previewPayrollExport = scoped(async function previewPayrollExport(
  ctx: DomainContext,
  input: { readonly weeks: readonly WeekPick[]; readonly layout: PayrollLayout },
): Promise<ExportPreview> {
  const access = await requireCrew(ctx, 'export:payroll');
  if (input.weeks.some((week) => !siteInScope(access, week.siteId)))
    throw forbidden('You can export only weeks at your sites.');
  // DYN-27: the same field rule as hours.csv. A reader who may not see pay gets no `pay_type`.
  const built = await buildFile(db, ctx.orgId, input.weeks, input.layout, access.canSeePay);
  const siteRows = await db
    .select({ id: sites.id, name: sites.name, timezone: sites.timezone })
    .from(sites)
    .where(and(eq(sites.orgId, ctx.orgId), inArray(sites.id, [...built.siteIds])));
  const { file } = built;
  return {
    columns: file.columns,
    rows: file.rows
      .slice(0, PREVIEW_ROWS)
      .map((row) => file.columns.map((column) => row.cells[column] ?? '')),
    rowCount: file.rows.length,
    shown: Math.min(PREVIEW_ROWS, file.rows.length),
    totals: {
      regular: hours100Text(file.totals.regular),
      overtime: hours100Text(file.totals.overtime),
      doubleTime: hours100Text(file.totals.doubleTime),
      total: hours100Text(file.totals.total),
    },
    people: new Set(file.rows.map((row) => row.personId)).size,
    warnings: await warningsFor(
      ctx.orgId,
      built.weeks,
      new Map(siteRows.map((row) => [row.id, row.name])),
      new Map(siteRows.map((row) => [row.id, row.timezone])),
    ),
  };
});

export interface CreatedExport {
  readonly exportId: string;
  readonly fileName: string;
  readonly rowCount: number;
  readonly total: string;
  readonly url: string;
}

export const createPayrollExport = scoped(async function createPayrollExport(
  ctx: DomainContext,
  input: { readonly weeks: readonly WeekPick[]; readonly layout: PayrollLayout },
): Promise<CreatedExport> {
  const access = await requireCrew(ctx, 'export:payroll');
  if (input.weeks.some((week) => !siteInScope(access, week.siteId)))
    throw forbidden('You can export only weeks at your sites.');
  return inTx(async (tx) => {
    const built = await buildFile(tx, ctx.orgId, input.weeks, input.layout, access.canSeePay);
    const { file } = built;
    const csv = toCsv(
      file.columns,
      file.rows.map((row) => file.columns.map((column) => row.cells[column] ?? '')),
    );
    const stream = EXPORT_STREAMS[input.layout];
    const fileName = exportFileName(stream, ctx.orgSlug, built.weekStart, built.weekEnd);
    const data = Buffer.from(csv, 'utf8');
    if (data.length > 5_242_880) throw invalid('That file would be over 5 MB. Pick fewer weeks.');
    const exportId = randomUUID();
    const file_ = await storeDocument(tx, crewFiles(ctx.orgId), {
      purpose: PAYROLL_FILE,
      record: fileOf(PAYROLL_FILE, exportId),
      name: fileName,
      bytes: data,
      declaredType: 'text/csv',
      uploadedBy: ctx.actorKind === 'user' ? ctx.userId : null,
      policy: { maxBytes: 5_242_880, types: ['text/csv'] },
    });
    await tx.insert(payrollExports).values({
      id: exportId,
      orgId: ctx.orgId,
      format: input.layout,
      siteIds: [...built.siteIds],
      weekStart: built.weekStart,
      weekEnd: built.weekEnd,
      weeks: [...built.weeks],
      rowCount: file.rows.length,
      totalMinutes: file.totalMinutes,
      totalHours100: file.totals.total,
      hoursHash: built.hash,
      fileName,
      fileAttachmentId: file_.id,
      createdBy: ctx.actorKind === 'user' ? ctx.userId : null,
    });
    await logActivity(tx, ctx, {
      verb: 'payroll.exported',
      entityType: 'payroll_export',
      entityId: exportId,
      after: {
        layout: input.layout,
        weeks: built.weeks.length,
        rows: file.rows.length,
        total: hours100Text(file.totals.total),
        hoursHash: built.hash,
      },
    });
    return {
      exportId,
      fileName,
      rowCount: file.rows.length,
      total: hours100Text(file.totals.total),
      url: `/api/v1/payroll/${exportId}.csv`,
    };
  });
});

/** A past export, exactly as it was sent. */
export const downloadPayrollExport = scoped(async function downloadPayrollExport(
  ctx: DomainContext,
  exportId: string,
): Promise<CsvFile> {
  const access = await requireCrew(ctx, 'export:payroll');
  if (!isUuid(exportId)) throw notFound('That export');
  const [row] = await db
    .select({
      siteIds: payrollExports.siteIds,
      fileName: payrollExports.fileName,
      rows: payrollExports.rowCount,
      fileId: payrollExports.fileAttachmentId,
    })
    .from(payrollExports)
    .where(and(eq(payrollExports.orgId, ctx.orgId), eq(payrollExports.id, exportId)));
  if (!row?.fileId || row.siteIds.some((id) => !siteInScope(access, id))) throw notFound('That export');
  const stored = await readDocument(db, crewFiles(ctx.orgId), row.fileId, fileOf(PAYROLL_FILE, exportId));
  if (!stored) throw notFound('That export');
  const csv = Buffer.from(stored.bytes).toString('utf8');
  return { fileName: row.fileName, csv: access.canSeePay ? csv : withoutPayType(csv), rows: row.rows };
});

/**
 * A stored file may have been made by someone who sees pay. A reader who may not see pay gets it
 * with the `pay_type` column dropped (DYN-27), the same as a file they make themselves.
 */
function withoutPayType(csv: string): string {
  const limit = Number.MAX_SAFE_INTEGER;
  const parsed = parseCsv(csv, { delimiter: ',', maxRows: limit, maxBytes: limit, maxCellLength: limit });
  const at = parsed.headers.indexOf('pay_type');
  if (at < 0) return csv;
  if (parsed.problems.some((problem) => problem.level === 'error')) throw notFound('That export');
  const drop = (cells: readonly string[]) => cells.filter((_, index) => index !== at);
  // Cells are written back as stored: the formula guard was applied when the file was made.
  return toCsv(drop(parsed.headers), parsed.rows.map(drop), { guard: false });
}

export interface ExportableWeek {
  readonly siteId: string;
  readonly siteName: string;
  readonly weekStart: string;
  readonly status: 'approved' | 'waiting';
  readonly approvedBy: string | null;
  readonly approvedAt: string | null;
  readonly people: number;
  readonly hours: string;
  readonly lastExportedAt: string | null;
  readonly changedSinceExport: boolean;
}

export interface PastExport {
  readonly id: string;
  readonly createdAt: string;
  readonly createdBy: string;
  readonly layout: string;
  readonly weeks: readonly {
    readonly siteName: string;
    readonly weekStart: string;
    readonly changedSince: boolean;
  }[];
  readonly rowCount: number;
  readonly total: string;
  readonly fileName: string;
}

export interface ExportCenterDto {
  readonly weeks: readonly ExportableWeek[];
  readonly past: readonly PastExport[];
}

/** The export page: approved weeks of the last 16 weeks (and the ones still waiting), and past exports. */
export const readExportCenter = scoped(async function readExportCenter(
  ctx: DomainContext,
): Promise<ExportCenterDto> {
  const access = await requireCrew(ctx, 'export:payroll');
  const siteRows = await db
    .select({ id: sites.id, name: sites.name, timezone: sites.timezone, weekStart: sites.weekStart })
    .from(sites)
    .where(and(eq(sites.orgId, ctx.orgId), isNull(sites.deletedAt)))
    .orderBy(asc(sites.name));
  const siteName = new Map(siteRows.map((row) => [row.id, row.name]));
  const approvals = await db
    .select()
    .from(weekApprovals)
    .where(eq(weekApprovals.orgId, ctx.orgId))
    .orderBy(desc(weekApprovals.weekStart));
  const pastRows = (
    await db
      .select()
      .from(payrollExports)
      .where(eq(payrollExports.orgId, ctx.orgId))
      .orderBy(desc(payrollExports.createdAt))
      .limit(40)
  ).filter((row) => row.siteIds.every((id) => siteInScope(access, id)));
  const names = await userNames(db, [
    ...approvals.map((row) => row.approvedBy),
    ...pastRows.map((row) => row.createdBy),
  ]);
  const currentHash = new Map(
    approvals
      .filter((row) => row.status === 'approved')
      .map((row) => [`${row.siteId}|${row.weekStart}`, row.hoursHash]),
  );
  const weeks: ExportableWeek[] = [];
  const paidTypes = await paidTypeCodes(db, ctx.orgId);
  for (const site of siteRows) {
    if (!siteInScope(access, site.id)) continue;
    const thisWeek = weekStartOf(todayInZone(site.timezone), site.weekStart);
    for (let back = 1; back <= 16; back += 1) {
      const weekStart = addDays(thisWeek, -7 * back);
      const approval = approvals.find((row) => row.siteId === site.id && row.weekStart === weekStart);
      const approved = approval?.status === 'approved';
      let peopleCount = 0;
      let hours100 = 0;
      const days = await siteWeekDays(db, ctx.orgId, site.id, weekStart);
      if (days.length === 0 && !approval) continue;
      peopleCount = new Set(days.map((day) => day.personId)).size;
      hours100 = days.reduce((sum, day) => sum + dayHours(day, paidTypes).total, 0);
      const last = pastRows.find((row) =>
        row.weeks.some((item) => item.siteId === site.id && item.weekStart === weekStart),
      );
      const then = last?.weeks.find((item) => item.siteId === site.id && item.weekStart === weekStart);
      weeks.push({
        siteId: site.id,
        siteName: site.name,
        weekStart,
        status: approved ? 'approved' : 'waiting',
        approvedBy: approved ? nameOr(names, approval!.approvedBy) : null,
        approvedAt: approved ? approval!.approvedAt.toISOString() : null,
        people: peopleCount,
        hours: hours100Text(hours100),
        lastExportedAt: last ? last.createdAt.toISOString() : null,
        changedSinceExport: Boolean(then && approved && then.hoursHash !== approval!.hoursHash),
      });
    }
  }
  weeks.sort((a, b) => b.weekStart.localeCompare(a.weekStart) || a.siteName.localeCompare(b.siteName));
  return {
    weeks,
    past: pastRows.map((row) => ({
      id: row.id,
      createdAt: row.createdAt.toISOString(),
      createdBy: nameOr(names, row.createdBy),
      layout: PAYROLL_LAYOUT_LABELS[row.format as PayrollLayout] ?? row.format,
      weeks: row.weeks.map((item) => {
        const now = currentHash.get(`${item.siteId}|${item.weekStart}`);
        return {
          siteName: siteName.get(item.siteId) ?? 'A site',
          weekStart: item.weekStart,
          changedSince: now === undefined ? true : now !== item.hoursHash,
        };
      }),
      rowCount: row.rowCount,
      total: hours100Text(row.totalHours100),
      fileName: row.fileName,
    })),
  };
});

/** Approved site weeks between two dates, in the reader's site scope. */
async function approvedWeeksBetween(
  ctx: DomainContext,
  siteId: string | null,
  from: string,
  to: string,
  scopeCheck: (siteId: string) => boolean,
): Promise<WeekPick[]> {
  const rows = await db
    .select({ siteId: weekApprovals.siteId, weekStart: weekApprovals.weekStart })
    .from(weekApprovals)
    .where(
      and(
        eq(weekApprovals.orgId, ctx.orgId),
        eq(weekApprovals.status, 'approved'),
        gte(weekApprovals.weekStart, addDays(from, -6)),
        lte(weekApprovals.weekStart, to),
        siteId ? eq(weekApprovals.siteId, siteId) : undefined,
      ),
    );
  return rows.filter((row) => scopeCheck(row.siteId));
}

function range(input: { readonly from?: string | null; readonly to?: string | null }): {
  from: string;
  to: string;
} {
  const today = todayInZone('UTC');
  const to = input.to && isRealDate(input.to) ? input.to : today;
  const from = input.from && isRealDate(input.from) ? input.from : addDays(to, -90);
  if (from > to) throw invalid('The start date is after the end date.');
  return { from, to };
}

/** `hours.csv` (SPEC 7, export only): the by week layout of approved weeks in a date range. */
export const exportHoursCsv = scoped(async function exportHoursCsv(
  ctx: DomainContext,
  input: { readonly siteId?: string | null; readonly from?: string | null; readonly to?: string | null },
): Promise<CsvFile> {
  const access = await requireCrew(ctx, 'export:run');
  const { from, to } = range(input);
  const picks = await approvedWeeksBetween(
    ctx,
    input.siteId && isUuid(input.siteId) ? input.siteId : null,
    from,
    to,
    (siteId) => siteInScope(access, siteId),
  );
  const fileName = exportFileName('hours', ctx.orgSlug, from, to);
  if (picks.length === 0) {
    const columns = buildHoursFile({
      layout: 'generic_week',
      days: [],
      people: new Map(),
      sites: new Map(),
      approvals: [],
      paidTypes: await paidTypeCodes(db, ctx.orgId),
      withPayType: access.canSeePay,
    }).columns;
    return { fileName, csv: toCsv(columns, []), rows: 0 };
  }
  const built = await buildFile(db, ctx.orgId, picks, 'generic_week', access.canSeePay);
  return {
    fileName,
    csv: toCsv(
      built.file.columns,
      built.file.rows.map((row) => built.file.columns.map((column) => row.cells[column] ?? '')),
    ),
    rows: built.file.rows.length,
  };
});

export const PUNCH_COLUMNS = [
  'punch_id',
  'employee_number',
  'name',
  'site_code',
  'work_date',
  'kind',
  'break_kind',
  'punched_at',
  'rounded_at',
  'area_code',
  'pulse_job_number',
  'source',
  'verified',
  'flags',
  'edited',
] as const;

/** `punches.csv` (SPEC 7, export only): live punches of approved weeks, real and rounded time. */
export const exportPunchesCsv = scoped(async function exportPunchesCsv(
  ctx: DomainContext,
  input: { readonly siteId?: string | null; readonly from?: string | null; readonly to?: string | null },
): Promise<CsvFile> {
  const access = await requireCrew(ctx, 'export:run');
  const { from, to } = range(input);
  const picks = await approvedWeeksBetween(
    ctx,
    input.siteId && isUuid(input.siteId) ? input.siteId : null,
    from,
    to,
    (siteId) => siteInScope(access, siteId),
  );
  const fileName = exportFileName('punches', ctx.orgSlug, from, to);
  const out: string[][] = [];
  const siteRows = await db
    .select({ id: sites.id, code: sites.code, timezone: sites.timezone })
    .from(sites)
    .where(eq(sites.orgId, ctx.orgId));
  const areaRows = await db
    .select({ id: areas.id, code: areas.code })
    .from(areas)
    .where(eq(areas.orgId, ctx.orgId));
  const areaCode = new Map(areaRows.map((row) => [row.id, row.code]));
  for (const pick of picks) {
    const site = siteRows.find((row) => row.id === pick.siteId);
    if (!site) continue;
    const { rules } = await rulesInForce(db, ctx.orgId, site.id, pick.weekStart);
    const rows = await db
      .select({
        punch: punches,
        number: people.number,
        firstName: people.firstName,
        lastName: people.lastName,
      })
      .from(punches)
      .innerJoin(people, and(eq(people.orgId, punches.orgId), eq(people.id, punches.personId)))
      .where(
        and(
          eq(punches.orgId, ctx.orgId),
          eq(punches.siteId, site.id),
          eq(punches.weekStart, pick.weekStart),
          isNull(punches.supersededAt),
          gte(punches.workDate, from),
          lte(punches.workDate, to),
        ),
      )
      .orderBy(asc(punches.workDate), asc(people.number), asc(punches.punchedAt));
    for (const { punch, number, firstName, lastName } of rows) {
      const rounded =
        punch.kind === 'in' || punch.kind === 'out'
          ? roundPunch(
              punch.punchedAt,
              punch.kind,
              rules.roundingMode,
              rules.roundIncrementMinutes,
              site.timezone,
            )
          : punch.punchedAt;
      out.push([
        punch.id,
        number,
        `${firstName} ${lastName}`,
        site.code,
        punch.workDate,
        punch.kind,
        punch.breakKind ?? '',
        isoLocal(punch.punchedAt, site.timezone),
        isoLocal(rounded, site.timezone),
        punch.areaId ? (areaCode.get(punch.areaId) ?? '') : '',
        '',
        punch.source,
        punch.verified ? 'yes' : 'no',
        punch.flags.join(' '),
        punch.source === 'edit' ? 'yes' : 'no',
      ]);
    }
  }
  return { fileName, csv: toCsv([...PUNCH_COLUMNS], out), rows: out.length };
});
