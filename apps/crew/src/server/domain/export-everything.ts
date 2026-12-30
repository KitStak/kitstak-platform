/**
 * "Export everything" (T-26, compliance row LIFE-04): every business record Crew holds for one
 * workspace, one CSV file per kind of record, in one ZIP with a README.txt. A workspace takes its
 * data out with it before Crew leaves its plan and while Crew is view only, so this is a read.
 *
 * Who: `export:run` alone is not enough, because a supervisor holds it for their own sites and
 * never sees pay. The ZIP is for the people who run Crew for every site: they also hold
 * `settings:manage` (owner and admin), with no site limit on either right. Pay files and pay
 * columns still need pay rights, and private files and columns still need private rights, as in
 * the single file exports (SPEC 3.3: exports drop the columns).
 *
 * How: every read is tied to the workspace by the database guard (`scoped`) and by its own org
 * filter, selects only the columns listed here (never a hash, key or file body), and walks the
 * table in pages by its key, so no query is unbounded.
 *
 * Size (F-138): the ZIP is a stream. Each page is written to the archive as it is read, so no file
 * and no archive sits in memory, and the answer is not held to the 4.5 MB a serverless function
 * may send as one buffer. Reading stops at a time and a size limit; README.txt, the last entry,
 * says which files are complete.
 */
import 'server-only';
import { seesEverySite } from '@kitstak/crew-bridge';
import { assignmentsByMember, usesCoreRoles } from '@kitstak/db/member-roles';
import { member, user, vendors } from '@kitstak/db/schema';
import { pageDocuments } from '@kitstak/documents';
import { and, asc, eq, gt, inArray, isNull, not, or, sql, type SQL } from 'drizzle-orm';
import type { AnyPgColumn, PgTable } from 'drizzle-orm/pg-core';
import { exportEnding } from '@kitstak/export-archive/readme';
import { streamFromSink, ZipStream, type ZipSink } from '@kitstak/export-archive/zip-stream';
import { escapeCell, toCsv, type CsvCell } from '@/lib/csv/write';
import {
  buildReadme,
  everythingFileName,
  exportCell,
  labelHeader,
  type ReadmeFile,
} from '@/lib/export-everything';
import { db } from '@/server/db';
import { scoped } from '@/server/db/scope';
import {
  activity,
  agencyLinks,
  agencySubmissions,
  areas,
  attendanceEvents,
  breakRules,
  certificationTypes,
  importBatches,
  kioskDevices,
  laborClasses,
  memberRoles,
  payrollExports,
  people,
  personAvailability,
  personCertifications,
  personPay,
  personPrivate,
  personSkills,
  personWages,
  planDays,
  planInputs,
  planPaces,
  planSignals,
  planSnapshots,
  publishedAssignments,
  publishedShifts,
  punchEdits,
  punches,
  requirements,
  scheduleWeeks,
  settings,
  shiftAssignments,
  shiftRequests,
  shiftTemplates,
  shifts,
  siteRules,
  sites,
  skills,
  timeDays,
  timeOffLedger,
  timeOffRequests,
  timeOffTypes,
  timeSegments,
  weekApprovals,
} from '@/server/db/schema';
import { forbidden, isDomainError } from '@/server/errors';
import { requireCrew, type CrewAccess } from './access';
import { todayInZone, type DomainContext } from './_shared';
import { crewFiles, PAYROLL_FILE } from './files';
import { logActivity } from './activity';
import { planSources } from './plan-sources';
import { listMemberAccess } from './roles';

/** Rows read per query. */
export const EXPORT_PAGE_SIZE = 1000;
/** Plain ZIP holds 4 GB per file and per archive: stop well before, for one file and for the whole. */
export const EXPORT_MAX_BYTES = 3_500_000_000;
/** The route may run for 300 seconds: stop reading at 240 so the archive always closes properly. */
export const EXPORT_MAX_MS = 240_000;

const encoder = new TextEncoder();
const CRLF = String.fromCharCode(13, 10);

type OrgTable = PgTable & { readonly orgId: AnyPgColumn };
type ColumnKey<T extends PgTable> = keyof T['_']['columns'] & string;
type Columns = Readonly<Record<string, AnyPgColumn>>;
type Row = Record<string, unknown>;

/** What an id points at, and so which readable columns sit beside it. */
type RefKind =
  | 'person'
  | 'site'
  | 'area'
  | 'laborClass'
  | 'agency'
  | 'template'
  | 'timeOffType'
  | 'certType'
  | 'skill'
  | 'user';

/** The readable columns of each kind: header suffix and, for a Crew table, the column it comes from. */
const REF_LABELS: Readonly<Record<RefKind, readonly string[]>> = {
  person: ['number'],
  site: ['code'],
  area: ['code'],
  laborClass: ['code'],
  agency: ['name'],
  template: ['code'],
  timeOffType: ['code'],
  certType: ['code'],
  skill: ['name'],
  user: ['name', 'email'],
};

const AGENCY = sql`'temp_agency' = any(${vendors.kinds})`;

/** Where the labels of each kind are read. Deleted rows are read too, so an old punch still names its person. */
const REF_SOURCES: Readonly<
  Record<Exclude<RefKind, 'user'>, { readonly table: OrgTable; readonly where?: SQL }>
> = {
  person: { table: people },
  site: { table: sites },
  area: { table: areas },
  laborClass: { table: laborClasses },
  agency: { table: vendors, where: AGENCY },
  template: { table: shiftTemplates },
  timeOffType: { table: timeOffTypes },
  certType: { table: certificationTypes },
  skill: { table: skills },
};

type Sensitive = 'pay' | 'private';

interface FileSpec {
  readonly name: string;
  readonly about: string;
  readonly table: OrgTable;
  /** The columns written, in order. Nothing else is read. */
  readonly columns: readonly string[];
  /** The key the pages walk by. Default `id`. */
  readonly key: readonly string[];
  readonly refs: Readonly<Record<string, RefKind>>;
  /** The whole file is for readers with this right. */
  readonly need?: Sensitive;
  readonly payColumns: readonly string[];
  readonly privateColumns: readonly string[];
  readonly where?: SQL;
  /** Rows that are pay or private as a whole: left out for a reader without that sight. */
  readonly payRows?: SQL;
  readonly privateRows?: SQL;
  /** Plan rows that came from a sibling app follow that app's access (plan-sources.ts). */
  readonly sibling?: 'inputs' | 'signals';
}

function file<T extends OrgTable>(
  name: string,
  about: string,
  table: T,
  columns: readonly ColumnKey<T>[],
  extra: {
    readonly key?: readonly ColumnKey<T>[];
    readonly refs?: Partial<Record<ColumnKey<T>, RefKind>>;
    readonly need?: Sensitive;
    readonly payColumns?: readonly ColumnKey<T>[];
    readonly privateColumns?: readonly ColumnKey<T>[];
    readonly where?: SQL;
    readonly payRows?: SQL;
    readonly privateRows?: SQL;
    readonly sibling?: 'inputs' | 'signals';
  } = {},
): FileSpec {
  return {
    name,
    about,
    table,
    columns,
    key: extra.key ?? ['id'],
    refs: (extra.refs ?? {}) as Record<string, RefKind>,
    need: extra.need,
    payColumns: extra.payColumns ?? [],
    privateColumns: extra.privateColumns ?? [],
    where: extra.where,
    payRows: extra.payRows,
    privateRows: extra.privateRows,
    sibling: extra.sibling,
  };
}

const ROLES_FILE = 'roles.csv';
const FILES_FILE = 'attachments.csv';
const FILES_ABOUT =
  'The files Crew stores (card copies, punch photos, payroll files): name, size and what each belongs to.';

/**
 * Every file of the ZIP. A table that is not here is left out on purpose: notifications, the email
 * outbox, import working rows and presets, sync state and runs, dismissals and per user view
 * preferences are rebuilt as Crew runs. Columns that are not here are left out on purpose too:
 * PIN and badge hashes, time clock and agency link tokens and keys, and file bodies.
 */
export const EVERYTHING_FILES: readonly FileSpec[] = [
  file(
    'settings.csv',
    'The Crew settings of the workspace.',
    settings,
    [
      'defaultMemberRole',
      'weekStart',
      'defaultTimezone',
      'pinLength',
      'phoneClock',
      'fenceMode',
      'punchPhotos',
      'photoRetentionDays',
      'scheduleEmail',
      'agencyLinks',
      'numberPrefixTemp',
      'indirectBp',
      'planTempClassId',
      'payrollCodes',
      'updatedAt',
    ],
    { key: ['orgId'], refs: { planTempClassId: 'laborClass' }, payColumns: ['payrollCodes'] },
  ),
  file(
    ROLES_FILE,
    'The Crew role each login was given.',
    memberRoles,
    ['id', 'userId', 'role', 'siteIds', 'createdAt', 'updatedAt'],
    { refs: { userId: 'user' } },
  ),
  file('sites.csv', 'Your sites.', sites, [
    'id',
    'code',
    'name',
    'timezone',
    'isDefault',
    'address',
    'geoLat',
    'geoLng',
    'fenceRadiusM',
    'weekStart',
    'defaultTemplateId',
    'pulseSiteId',
    'wmsWarehouseId',
    'isSample',
    'archivedAt',
    'createdAt',
    'updatedAt',
  ]),
  file(
    'labor_rules.csv',
    'Rounding, grace and overtime rules of each site, by start date.',
    siteRules,
    [
      'id',
      'siteId',
      'effectiveFrom',
      'preset',
      'roundingMode',
      'roundIncrementMinutes',
      'lateGraceMinutes',
      'earlyOutGraceMinutes',
      'shortBreakPaidUnderMinutes',
      'otWeeklyMinutes',
      'otDailyMinutes',
      'dtDailyMinutes',
      'seventhDayRule',
      'note',
      'createdAt',
      'updatedAt',
    ],
    { refs: { siteId: 'site' } },
  ),
  file('break_rules.csv', 'The break rules of each row of labor_rules.csv.', breakRules, [
    'id',
    'siteRuleId',
    'kind',
    'nth',
    'afterWorkedMinutes',
    'minMinutes',
    'paid',
    'checked',
  ]),
  file(
    'areas.csv',
    'The areas of each site.',
    areas,
    ['id', 'siteId', 'code', 'name', 'color', 'position', 'isSample', 'archivedAt', 'createdAt', 'updatedAt'],
    { refs: { siteId: 'site' } },
  ),
  file(
    'labor_classes.csv',
    'Labor classes.',
    laborClasses,
    [
      'id',
      'code',
      'name',
      'kind',
      'isDefault',
      'pulseLaborClassId',
      'wageCents',
      'archivedAt',
      'source',
      'sourceRef',
      'isSample',
      'createdAt',
      'updatedAt',
    ],
    { payColumns: ['wageCents'] },
  ),
  file(
    'agencies.csv',
    'The temp agencies your people come from.',
    vendors,
    [
      'id',
      'name',
      'kinds',
      'email',
      'phone',
      'address',
      'notes',
      'externalRefs',
      'archivedAt',
      'createdAt',
      'updatedAt',
    ],
    { where: AGENCY },
  ),
  file(
    'people.csv',
    'Everyone who works here.',
    people,
    [
      'id',
      'number',
      'firstName',
      'lastName',
      'preferredName',
      'kind',
      'status',
      'homeSiteId',
      'usualAreaId',
      'laborClassId',
      'leadPersonId',
      'agencyVendorId',
      'agencyRef',
      'startDate',
      'endDate',
      'userId',
      'wmsUserId',
      'email',
      'phone',
      'language',
      'notifyEmail',
      'externalRefs',
      'notes',
      'source',
      'sourceRef',
      'isSample',
      'createdAt',
      'updatedAt',
    ],
    {
      refs: {
        homeSiteId: 'site',
        usualAreaId: 'area',
        laborClassId: 'laborClass',
        leadPersonId: 'person',
        agencyVendorId: 'agency',
      },
      // As the person page reads them (people-dto.ts): notes are private.
      privateColumns: ['email', 'phone', 'notes'],
    },
  ),
  file(
    'people_private.csv',
    'Emergency contacts, home addresses and private notes.',
    personPrivate,
    [
      'personId',
      'emergencyName',
      'emergencyPhone',
      'emergencyRelation',
      'homeAddress',
      'privateNotes',
      'updatedAt',
    ],
    {
      key: ['personId'],
      refs: { personId: 'person' },
      need: 'private',
      // The table has no deleted mark of its own: the details of a removed person stay out, as
      // their row stays out of people.csv.
      where: sql`exists (select 1 from ${people} where ${people.id} = ${personPrivate.personId} and ${people.orgId} = ${personPrivate.orgId} and ${people.deletedAt} is null)`,
    },
  ),
  file(
    'pay.csv',
    'Pay type and overtime exemption of each person.',
    personPay,
    ['personId', 'payType', 'overtimeExempt', 'updatedAt'],
    { key: ['personId'], refs: { personId: 'person' }, need: 'pay' },
  ),
  file(
    'wages.csv',
    'Wages by start date, in cents.',
    personWages,
    [
      'id',
      'personId',
      'effectiveFrom',
      'wageCents',
      'annualSalaryCents',
      'note',
      'sentToPulseAt',
      'createdAt',
    ],
    { refs: { personId: 'person' }, need: 'pay' },
  ),
  file(
    'availability.csv',
    'When each person can work, by weekday (0 is Sunday).',
    personAvailability,
    ['id', 'personId', 'weekday', 'available', 'fromMinute', 'toMinute', 'untilDate', 'updatedAt'],
    { refs: { personId: 'person' } },
  ),
  file(
    'agency_links.csv',
    'The links agencies were given to send people in. The link keys are not stored.',
    agencyLinks,
    ['id', 'vendorId', 'siteId', 'expiresAt', 'maxPeople', 'revokedAt', 'createdAt'],
    { refs: { vendorId: 'agency', siteId: 'site' } },
  ),
  file(
    'agency_submissions.csv',
    'The people agencies sent in, and what was decided.',
    agencySubmissions,
    [
      'id',
      'linkId',
      'firstName',
      'lastName',
      'phone',
      'email',
      'agencyRef',
      'startDate',
      'language',
      'status',
      'personId',
      'decidedBy',
      'decidedAt',
      'createdAt',
    ],
    { refs: { personId: 'person', decidedBy: 'user' }, privateColumns: ['phone', 'email'] },
  ),
  file(
    'shift_templates.csv',
    'Shift templates.',
    shiftTemplates,
    [
      'id',
      'siteId',
      'areaId',
      'code',
      'name',
      'startTime',
      'endTime',
      'unpaidBreakMinutes',
      'paidBreakMinutes',
      'weekdays',
      'defaultHeadcount',
      'color',
      'isSample',
      'archivedAt',
      'createdAt',
      'updatedAt',
    ],
    { refs: { siteId: 'site', areaId: 'area' } },
  ),
  file(
    'schedule_weeks.csv',
    'Each site week of the schedule and whether it was sent.',
    scheduleWeeks,
    [
      'id',
      'siteId',
      'weekStart',
      'status',
      'publishedAt',
      'publishedBy',
      'publishCount',
      'changedSincePublish',
      'isSample',
    ],
    { refs: { siteId: 'site', publishedBy: 'user' } },
  ),
  file(
    'shifts.csv',
    'Every shift on the schedule.',
    shifts,
    [
      'id',
      'siteId',
      'weekStart',
      'areaId',
      'templateId',
      'workDate',
      'startAt',
      'endAt',
      'unpaidBreakMinutes',
      'headcount',
      'leadPersonId',
      'status',
      'note',
      'isSample',
      'createdAt',
      'updatedAt',
    ],
    { refs: { siteId: 'site', areaId: 'area', templateId: 'template', leadPersonId: 'person' } },
  ),
  file(
    'shift_assignments.csv',
    'Who is on each shift.',
    shiftAssignments,
    ['id', 'shiftId', 'personId', 'assignedBy', 'overrideReason', 'warnings', 'isSample', 'createdAt'],
    { refs: { personId: 'person', assignedBy: 'user' } },
  ),
  file(
    'published_shifts.csv',
    'Each shift as it was last sent to people.',
    publishedShifts,
    [
      'id',
      'shiftId',
      'siteId',
      'weekStart',
      'areaId',
      'templateId',
      'workDate',
      'startAt',
      'endAt',
      'unpaidBreakMinutes',
      'headcount',
      'leadPersonId',
      'status',
    ],
    { refs: { siteId: 'site', areaId: 'area', templateId: 'template', leadPersonId: 'person' } },
  ),
  file(
    'published_assignments.csv',
    'Who was sent each shift.',
    publishedAssignments,
    ['id', 'shiftId', 'personId'],
    { refs: { personId: 'person' } },
  ),
  file(
    'shift_requests.csv',
    'Requests to drop, pick up or swap a shift.',
    shiftRequests,
    [
      'id',
      'kind',
      'shiftId',
      'fromPersonId',
      'toPersonId',
      'toShiftId',
      'status',
      'requestedBy',
      'decidedBy',
      'decidedAt',
      'note',
      'decisionNote',
      'peerAnswer',
      'peerAnsweredAt',
      'isSample',
      'createdAt',
    ],
    { refs: { fromPersonId: 'person', toPersonId: 'person', requestedBy: 'user', decidedBy: 'user' } },
  ),
  file(
    'time_clocks.csv',
    'Your time clock tablets. Their keys are not in this file.',
    kioskDevices,
    [
      'id',
      'siteId',
      'name',
      'identifyMode',
      'photoOnPunch',
      'defaultLanguage',
      'idleSeconds',
      'lastSeenAt',
      'appVersion',
      'revokedAt',
      'createdAt',
    ],
    { refs: { siteId: 'site' } },
  ),
  file(
    'punches.csv',
    'Every punch, including the ones an edit replaced (superseded_at is filled).',
    punches,
    [
      'id',
      'personId',
      'siteId',
      'kind',
      'breakKind',
      'punchedAt',
      'workDate',
      'weekStart',
      'areaId',
      'pulseJobId',
      'source',
      'deviceId',
      'deviceTime',
      'receivedAt',
      'queued',
      'verified',
      'fenceDistanceM',
      'insideFence',
      'photoId',
      'flags',
      'supersededAt',
      'supersededByEditId',
      'isSample',
      'createdBy',
      'createdAt',
    ],
    { refs: { personId: 'person', siteId: 'site', areaId: 'area', createdBy: 'user' } },
  ),
  file(
    'punch_edits.csv',
    'Every change to a punch, with its reason.',
    punchEdits,
    [
      'id',
      'personId',
      'siteId',
      'workDate',
      'weekStart',
      'kind',
      'oldPunchId',
      'newPunchId',
      'reasonCode',
      'reason',
      'editedBy',
      'editedAt',
      'before',
      'after',
    ],
    { refs: { personId: 'person', siteId: 'site', editedBy: 'user' } },
  ),
  file(
    'hours_by_day.csv',
    'Worked, break, regular, overtime and double time minutes of each person and day.',
    timeDays,
    [
      'personId',
      'workDate',
      'siteId',
      'weekStart',
      'firstIn',
      'lastOut',
      'roundedIn',
      'roundedOut',
      'workedMinutes',
      'paidBreakMinutes',
      'unpaidBreakMinutes',
      'regularMinutes',
      'otMinutes',
      'dtMinutes',
      'timeOffMinutes',
      'exceptions',
      'shiftId',
    ],
    { key: ['personId', 'workDate'], refs: { personId: 'person', siteId: 'site' } },
  ),
  file(
    'time_segments.csv',
    'Each stretch of work or break, with its area and job.',
    timeSegments,
    ['id', 'personId', 'siteId', 'workDate', 'startAt', 'endAt', 'minutes', 'kind', 'areaId', 'pulseJobId'],
    { refs: { personId: 'person', siteId: 'site', areaId: 'area' } },
  ),
  file(
    'week_approvals.csv',
    'Which site weeks were approved for payroll, by whom, and any reopening.',
    weekApprovals,
    [
      'id',
      'siteId',
      'weekStart',
      'status',
      'approvedBy',
      'approvedAt',
      'accepted',
      'reopenedBy',
      'reopenedAt',
      'reopenReason',
      'approveCount',
      'approvedMinutes',
      'people',
    ],
    { refs: { siteId: 'site', approvedBy: 'user', reopenedBy: 'user' } },
  ),
  file(
    'payroll_exports.csv',
    'The log of payroll files that were made.',
    payrollExports,
    [
      'id',
      'format',
      'siteIds',
      'weekStart',
      'weekEnd',
      'weeks',
      'rowCount',
      'totalMinutes',
      'totalHours100',
      'fileName',
      'fileAttachmentId',
      'createdBy',
      'createdAt',
    ],
    { refs: { createdBy: 'user' }, need: 'pay' },
  ),
  file(
    'attendance.csv',
    'Late, early out, no show and called out events.',
    attendanceEvents,
    [
      'id',
      'personId',
      'siteId',
      'workDate',
      'shiftId',
      'shiftStart',
      'shiftEnd',
      'kind',
      'minutes',
      'source',
      'excused',
      'excuseReason',
      'excusedBy',
      'excusedAt',
      'voidedAt',
      'voidedBy',
      'voidReason',
      'note',
      'isSample',
      'createdAt',
    ],
    { refs: { personId: 'person', siteId: 'site', excusedBy: 'user', voidedBy: 'user' } },
  ),
  file('time_off_types.csv', 'Time off types.', timeOffTypes, [
    'id',
    'code',
    'name',
    'paid',
    'usesBalance',
    'color',
    'position',
    'isSample',
  ]),
  file(
    'time_off_requests.csv',
    'Time off requests and what was decided.',
    timeOffRequests,
    [
      'id',
      'personId',
      'typeId',
      'startDate',
      'endDate',
      'minutesPerDay',
      'status',
      'requestedBy',
      'decidedBy',
      'decidedAt',
      'reason',
      'declineReason',
      'days',
      'totalMinutes',
      'clearedShifts',
      'cancelledBy',
      'cancelledAt',
      'isSample',
      'createdAt',
    ],
    {
      refs: {
        personId: 'person',
        typeId: 'timeOffType',
        requestedBy: 'user',
        decidedBy: 'user',
        cancelledBy: 'user',
      },
    },
  ),
  file(
    'time_off_ledger.csv',
    'Every change to a time off balance, in minutes. A balance is the sum of its rows.',
    timeOffLedger,
    [
      'id',
      'personId',
      'typeId',
      'entryDate',
      'minutes',
      'reason',
      'requestId',
      'note',
      'isSample',
      'createdBy',
      'createdAt',
    ],
    { refs: { personId: 'person', typeId: 'timeOffType', createdBy: 'user' } },
  ),
  file('certification_types.csv', 'The kinds of certification you track.', certificationTypes, [
    'id',
    'code',
    'name',
    'validMonths',
    'warnDays',
    'cardRequired',
    'position',
    'isSample',
  ]),
  file(
    'certifications.csv',
    'Each certification a person holds. The card copy is listed in attachments.csv.',
    personCertifications,
    [
      'id',
      'personId',
      'typeId',
      'earnedOn',
      'expiresOn',
      'cardAttachmentId',
      'verifiedBy',
      'verifiedAt',
      'note',
      'source',
      'isSample',
      'createdAt',
      'updatedAt',
    ],
    { refs: { personId: 'person', typeId: 'certType', verifiedBy: 'user' } },
  ),
  file(
    'skill_list.csv',
    'The skills you track.',
    skills,
    ['id', 'kind', 'name', 'coreItemId', 'areaId', 'pmProgramId', 'position', 'isSample'],
    { refs: { areaId: 'area' } },
  ),
  file(
    'skills.csv',
    'The skill level of each person.',
    personSkills,
    ['id', 'personId', 'skillId', 'level', 'setBy', 'setAt', 'isSample'],
    { refs: { personId: 'person', skillId: 'skill', setBy: 'user' } },
  ),
  file(
    'requirements.csv',
    'The certification or skill an area, shift template or shift asks for.',
    requirements,
    ['id', 'targetType', 'targetId', 'certTypeId', 'skillId', 'minLevel', 'createdAt'],
    { refs: { certTypeId: 'certType', skillId: 'skill' } },
  ),
  file(
    'plan_paces.csv',
    'Labor plan paces: units per labor hour, by start date.',
    planPaces,
    [
      'id',
      'siteId',
      'activity',
      'unitLabel',
      'unitsPerLaborHour',
      'effectiveFrom',
      'note',
      'isSample',
      'createdAt',
      'updatedAt',
    ],
    { refs: { siteId: 'site' } },
  ),
  file(
    'plan_inputs.csv',
    'The planned work of each site and day.',
    planInputs,
    [
      'id',
      'siteId',
      'workDate',
      'label',
      'activity',
      'unitLabel',
      'units',
      'unitsPerLaborHour',
      'setupHours',
      'pulseJobId',
      'pmBuildId',
      'wmsRef',
      'note',
      'source',
      'sourceRef',
      'isSample',
      'createdAt',
      'updatedAt',
    ],
    { refs: { siteId: 'site' }, sibling: 'inputs' },
  ),
  file(
    'plan_days.csv',
    'Typed hours of time not on a job, by site and day.',
    planDays,
    ['siteId', 'workDate', 'indirectHours', 'note', 'updatedAt'],
    { key: ['siteId', 'workDate'], refs: { siteId: 'site' } },
  ),
  file(
    'plan_snapshots.csv',
    'The plan as it stood each day, and the hours that were worked.',
    planSnapshots,
    [
      'id',
      'siteId',
      'workDate',
      'takenAt',
      'hoursNeeded',
      'shiftHours',
      'peopleNeeded',
      'peopleScheduled',
      'inputs',
      'actualWorkedHours',
      'actualFilledAt',
    ],
    { refs: { siteId: 'site' } },
  ),
  file(
    'plan_signals.csv',
    'Coming work the plan should know about.',
    planSignals,
    [
      'id',
      'crmDealItemId',
      'title',
      'startDate',
      'peoplePerDay',
      'siteId',
      'note',
      'source',
      'sourceRef',
      'createdAt',
      'updatedAt',
    ],
    { refs: { siteId: 'site' }, sibling: 'signals' },
  ),
  // Built from the documents service (`writeFilesList`), not from the table named here: this entry only
  // keeps the file's place in the ZIP and the README.
  file(FILES_FILE, FILES_ABOUT, payrollExports, ['id']),
  file(
    'imports.csv',
    'The files that were imported, with their row counts.',
    importBatches,
    [
      'id',
      'stream',
      'fileName',
      'fileSize',
      'status',
      'totalRows',
      'createCount',
      'updateCount',
      'unchangedCount',
      'skipCount',
      'errorCount',
      'warningCount',
      'committedAt',
      'undoneAt',
      'createdBy',
      'createdAt',
    ],
    { refs: { createdBy: 'user' } },
  ),
  file(
    'activity.csv',
    'The activity log: who did what, and when.',
    activity,
    ['id', 'createdAt', 'actorId', 'actorKind', 'verb', 'entityType', 'entityId'],
    {
      refs: { actorId: 'user' },
      // The activity list drops person pay and private rows whole for a reader without the sight
      // (people-dto.ts); payroll file rows follow payroll_exports.csv.
      payRows: inArray(activity.entityType, ['person_pay', 'person_wage', 'payroll_export']),
      privateRows: eq(activity.entityType, 'person_private'),
    },
  ),
];

/* Reading ---------------------------------------------------------------------------------------- */

const columnsOf = (table: PgTable): Columns => table as unknown as Columns;

function column(table: PgTable, key: string): AnyPgColumn {
  const found = columnsOf(table)[key];
  if (!found) throw new Error(`Export everything: no column ${key}.`);
  return found;
}

/** Rows after the last row of the page before: `(a, b) > (x, y)`, each value a parameter. */
function afterKey(keys: readonly AnyPgColumn[], last: readonly unknown[]): SQL | undefined {
  return or(
    ...keys.map((key, at) =>
      and(...keys.slice(0, at).map((before, i) => eq(before, last[i])), gt(key, last[at])),
    ),
  );
}

/**
 * Walks the rows of one workspace in a table, a page at a time, in key order. Only the named
 * columns are read. The org filter is always there, beside the database guard.
 */
async function eachPage(
  orgId: string,
  table: OrgTable,
  keys: readonly string[],
  key: readonly string[],
  where: SQL | undefined,
  onPage: (rows: readonly Row[]) => void | Promise<void>,
  /** Asked after a full page, before the next is read. False stops the walk with rows left. */
  goOn: () => boolean = () => true,
): Promise<boolean> {
  const select = Object.fromEntries(
    [...new Set([...keys, ...key])].map((name) => [name, column(table, name)]),
  );
  const keyColumns = key.map((name) => column(table, name));
  let last: unknown[] | null = null;
  for (;;) {
    const page: Row[] = await db
      .select(select)
      .from(table)
      .where(and(eq(table.orgId, orgId), where, last ? afterKey(keyColumns, last) : undefined))
      .orderBy(...keyColumns.map((keyColumn) => asc(keyColumn)))
      .limit(EXPORT_PAGE_SIZE);
    if (page.length > 0) await onPage(page);
    if (page.length < EXPORT_PAGE_SIZE) return true;
    if (!goOn()) return false;
    const tail = page[page.length - 1]!;
    last = key.map((name) => tail[name]);
  }
}

type Labels = ReadonlyMap<RefKind, ReadonlyMap<string, readonly string[]>>;

/** The readable values of every reference kind the files use: a person's number, a site's code. */
async function loadLabels(orgId: string): Promise<Labels> {
  const labels = new Map<RefKind, Map<string, readonly string[]>>();
  for (const kind of Object.keys(REF_SOURCES) as Exclude<RefKind, 'user'>[]) {
    const source = REF_SOURCES[kind];
    const found = new Map<string, readonly string[]>();
    const fields = REF_LABELS[kind];
    await eachPage(orgId, source.table, ['id', ...fields], ['id'], source.where, (rows) => {
      for (const row of rows)
        found.set(
          String(row.id),
          fields.map((field) => String(row[field] ?? '')),
        );
    });
    labels.set(kind, found);
  }
  // Logins: the members of this workspace only, by member id.
  const users = new Map<string, readonly string[]>();
  let last: string | null = null;
  for (;;) {
    const page: { memberId: string; id: string; name: string; email: string }[] = await db
      .select({ memberId: member.id, id: user.id, name: user.name, email: user.email })
      .from(member)
      .innerJoin(user, eq(user.id, member.userId))
      .where(and(eq(member.organizationId, orgId), last ? gt(member.id, last) : undefined))
      .orderBy(asc(member.id))
      .limit(EXPORT_PAGE_SIZE);
    for (const row of page) users.set(row.id, [row.name, row.email]);
    if (page.length < EXPORT_PAGE_SIZE) break;
    last = page[page.length - 1]!.memberId;
  }
  labels.set('user', users);
  return labels;
}

interface Sight {
  readonly pay: boolean;
  readonly private: boolean;
}

/** What one file holds for this reader: its columns, its header row and its row filter. */
interface FilePlan {
  readonly spec: FileSpec;
  readonly keys: readonly string[];
  readonly cols: readonly {
    readonly key: string;
    readonly numeric: boolean;
    readonly ref: RefKind | undefined;
    readonly labelHeaders: readonly string[];
  }[];
  readonly headers: readonly string[];
  readonly where: SQL | undefined;
  /** Column names left out because the reader's role does not show them. */
  readonly hidden: readonly string[];
}

function planFile(
  spec: FileSpec,
  sight: Sight,
  siblingWhere: Readonly<Record<'inputs' | 'signals', SQL | undefined>>,
): FilePlan {
  const hidden = [...(sight.pay ? [] : spec.payColumns), ...(sight.private ? [] : spec.privateColumns)];
  const keys = spec.columns.filter((key) => !hidden.includes(key));
  const cols = keys.map((key) => {
    const found = column(spec.table, key);
    const ref = spec.refs[key];
    return {
      key,
      header: found.name,
      numeric: found.getSQLType().startsWith('numeric'),
      ref,
      labelHeaders: ref ? REF_LABELS[ref].map((suffix) => labelHeader(found.name, suffix)) : [],
    };
  });
  const headers = cols.flatMap((col) => [col.header, ...col.labelHeaders]);
  const live = columnsOf(spec.table).deletedAt;
  const where = and(
    spec.where,
    !sight.pay && spec.payRows ? not(spec.payRows) : undefined,
    !sight.private && spec.privateRows ? not(spec.privateRows) : undefined,
    live ? isNull(live) : undefined,
    spec.sibling ? siblingWhere[spec.sibling] : undefined,
  );
  return { spec, keys, cols, headers, where, hidden: hidden.map((key) => column(spec.table, key).name) };
}

/** How the reading of one file went. `failure` is set when it stopped with one: rows are missing. */
interface FileResult {
  readonly rows: number;
  readonly cut: boolean;
  readonly failure: { readonly error: unknown } | null;
}

interface Limits {
  readonly deadline: number;
  readonly maxBytes: number;
}

/**
 * Writes one file into the archive, a page of rows at a time: the header first, then each page as
 * it is read. Stops with rows left (`cut`) when the time or size limit is reached after a full page.
 * `walk` reads the pages: it hands each to `onLines` and asks `goOn` after a full one, and answers
 * whether it reached the end.
 */
async function writeCsv(
  zip: ZipStream,
  name: string,
  headers: readonly string[],
  limits: Limits,
  walk: (
    onLines: (lines: readonly (readonly CsvCell[])[]) => Promise<void>,
    goOn: () => boolean,
  ) => Promise<boolean>,
): Promise<FileResult> {
  let rows = 0;
  let cut = false;
  const failure = await zip.tryFile(name, async (push) => {
    let fileBytes = 0;
    const write = async (text: string): Promise<void> => {
      const bytes = encoder.encode(text);
      fileBytes += bytes.length;
      await push(bytes);
    };
    // The byte order mark and the header row, exactly as `toCsv` starts a file.
    await write(toCsv(headers, []));
    const whole = await walk(
      async (lines) => {
        await write(
          lines.map((cells) => `${cells.map((cell) => escapeCell(cell)).join(',')}${CRLF}`).join(''),
        );
        rows += lines.length;
      },
      () =>
        Date.now() <= limits.deadline && fileBytes <= limits.maxBytes && zip.bytesWritten <= limits.maxBytes,
    );
    cut = !whole;
  });
  return { rows, cut, failure };
}

/** A file read from its own table. */
function writeTable(zip: ZipStream, orgId: string, plan: FilePlan, labels: Labels, limits: Limits) {
  return writeCsv(zip, plan.spec.name, plan.headers, limits, (onLines, goOn) =>
    eachPage(
      orgId,
      plan.spec.table,
      plan.keys,
      plan.spec.key,
      plan.where,
      (page) =>
        onLines(
          page.map((row) =>
            plan.cols.flatMap((col): CsvCell[] => {
              const value = row[col.key];
              if (!col.ref) return [exportCell(value, col.numeric)];
              const found = typeof value === 'string' ? labels.get(col.ref)?.get(value) : undefined;
              return [exportCell(value), ...col.labelHeaders.map((_, at) => found?.[at] ?? '')];
            }),
          ),
        ),
      goOn,
    ),
  );
}

/**
 * `attachments.csv`: the files Crew keeps in the shared documents service, never their bytes. The
 * columns are the ones the file always had.
 */
function writeFilesList(zip: ZipStream, orgId: string, sight: Sight, labels: Labels, limits: Limits) {
  const userLabels = REF_LABELS.user.map((suffix) => labelHeader('uploaded_by', suffix));
  const headers = [
    'id',
    'owner_type',
    'owner_id',
    'name',
    'content_type',
    'size_bytes',
    'expires_at',
    'uploaded_by',
    ...userLabels,
    'created_at',
  ];
  return writeCsv(zip, FILES_FILE, headers, limits, async (onLines, goOn) => {
    let afterId: string | null = null;
    for (;;) {
      const page = await pageDocuments(db, crewFiles(orgId), {
        afterId,
        limit: EXPORT_PAGE_SIZE,
        // A payroll file is listed for the people who may see payroll_exports.csv.
        withoutPurposes: sight.pay ? [] : [PAYROLL_FILE],
      });
      if (page.length > 0)
        await onLines(
          page.map((item) => {
            const who = item.uploadedBy ? labels.get('user')?.get(item.uploadedBy) : undefined;
            return [
              exportCell(item.id),
              exportCell(item.record?.ownerType ?? item.purpose),
              exportCell(item.record?.ownerId ?? null),
              exportCell(item.name),
              exportCell(item.contentType),
              exportCell(item.sizeBytes),
              exportCell(item.expiresAt),
              exportCell(item.uploadedBy),
              ...userLabels.map((_, at) => who?.[at] ?? ''),
              exportCell(item.createdAt),
            ];
          }),
        );
      if (page.length < EXPORT_PAGE_SIZE) return true;
      if (!goOn()) return false;
      afterId = page[page.length - 1]!.id;
    }
  });
}

/**
 * `roles.csv` when Crew roles are managed in Core: `crew.member_roles` is no longer written there,
 * so the file lists the role each member holds now, as Crew resolves it for them.
 */
async function coreRolesFile(ctx: DomainContext): Promise<{ readonly rows: number; readonly csv: string }> {
  // Only the members who hold a Crew role in Core.
  const held = await assignmentsByMember(db, ctx.orgId, 'crew');
  const lines: CsvCell[][] = (await listMemberAccess(ctx))
    .filter((entry) => (held.get(entry.userId)?.length ?? 0) > 0)
    .map((entry) => [
      entry.userId,
      entry.name,
      entry.email,
      entry.access.role,
      exportCell(entry.access.siteIds),
    ]);
  return {
    rows: lines.length,
    csv: toCsv(['user_id', 'user_name', 'user_email', 'role', 'site_ids'], lines),
  };
}

const CORE_ROLES_ABOUT = 'The Crew role each login holds.';

/* Access ----------------------------------------------------------------------------------------- */

const NOT_FOR_YOU =
  'Only an owner or admin of Crew, for every site, can export everything. You can still download single files on Export.';

/**
 * The reader's access when they may take everything out: `export:run` and `settings:manage`, both
 * for every site. Null otherwise. The returned access carries the pay and private sight.
 */
async function everythingAccess(ctx: DomainContext): Promise<CrewAccess | null> {
  let access: CrewAccess;
  let admin: CrewAccess;
  try {
    access = await requireCrew(ctx, 'export:run');
    admin = await requireCrew(ctx, 'settings:manage');
  } catch (error) {
    if (isDomainError(error) && error.code === 'FORBIDDEN') return null;
    throw error;
  }
  return seesEverySite(access) && seesEverySite(admin) ? access : null;
}

/** For the Export page: show the "Export everything" panel only to a person who may use it. */
export const mayExportEverything = scoped(async function mayExportEverything(
  ctx: DomainContext,
): Promise<boolean> {
  return (await everythingAccess(ctx)) !== null;
});

export interface EverythingZip {
  readonly fileName: string;
  /** The archive, produced while it is read. */
  readonly body: ReadableStream<Uint8Array>;
  /** The files this reader's archive holds, in order. README.txt follows them. */
  readonly files: readonly { readonly name: string; readonly about: string }[];
}

export interface ExportEverythingOptions {
  /** Tests pass short limits. */
  readonly maxMs?: number;
  readonly maxBytes?: number;
}

/**
 * `GET /api/v1/export/everything.zip`: every Crew record of the workspace this person may see.
 *
 * The access check, the list of files and the activity row all happen before the first byte, so a
 * refusal is still a plain 403 and an export is on record even when the download is cancelled.
 */
export const exportEverything = scoped(async function exportEverything(
  ctx: DomainContext,
  options: ExportEverythingOptions = {},
): Promise<EverythingZip> {
  const access = await everythingAccess(ctx);
  if (!access) {
    // Say why with the role's own sentence when the person has no export right at all.
    await requireCrew(ctx, 'export:run');
    throw forbidden(NOT_FOR_YOU);
  }
  // The limit counts from here: what is read before the first byte takes time too.
  const deadline = Date.now() + (options.maxMs ?? EXPORT_MAX_MS);
  // Pay and private sight as the single file exports read them: from the access of `export:run`.
  const sight: Sight = { pay: access.canSeePay, private: access.canSeePrivate };
  const sources = await planSources(ctx.orgId, 'read');
  const labels = await loadLabels(ctx.orgId);
  const plans: ({ readonly name: string; readonly about: string } & (
    | { readonly kind: 'table'; readonly plan: FilePlan }
    | { readonly kind: 'coreRoles' }
    | { readonly kind: 'files' }
  ))[] = [];
  const leftOut: string[] = [];
  for (const spec of EVERYTHING_FILES) {
    if (spec.need && !sight[spec.need]) {
      leftOut.push(
        spec.need === 'pay'
          ? `${spec.name} is for people who may see pay, so it is left out.`
          : `${spec.name} is for people who may see private details, so it is left out.`,
      );
      continue;
    }
    if (spec.name === ROLES_FILE && usesCoreRoles('crew')) {
      plans.push({ kind: 'coreRoles', name: ROLES_FILE, about: CORE_ROLES_ABOUT });
      continue;
    }
    if (spec.name === FILES_FILE) {
      plans.push({ kind: 'files', name: FILES_FILE, about: FILES_ABOUT });
      if (!sight.pay)
        leftOut.push(
          `${spec.name}: rows about pay or private details left out, because your role does not show them.`,
        );
      continue;
    }
    const plan = planFile(spec, sight, sources);
    plans.push({ kind: 'table', name: spec.name, about: spec.about, plan });
    if (plan.hidden.length > 0)
      leftOut.push(`${spec.name}: ${plan.hidden.join(', ')} left out, because your role does not show it.`);
    if ((!sight.pay && spec.payRows) || (!sight.private && spec.privateRows))
      leftOut.push(
        `${spec.name}: rows about pay or private details left out, because your role does not show them.`,
      );
  }
  const madeAt = new Date();
  const files = plans.map(({ name, about }) => ({ name, about }));
  // Before the stream starts: the row count is not known yet, and it is in README.txt.
  await logActivity(db, ctx, {
    verb: 'export.everything',
    entityType: 'export',
    meta: { files: files.map((item) => item.name), leftOut: leftOut.length },
  });
  const limits: Limits = { deadline, maxBytes: options.maxBytes ?? EXPORT_MAX_BYTES };

  const writeArchive = async (sink: ZipSink): Promise<void> => {
    const zip = new ZipStream(sink, madeAt);
    const done: ReadmeFile[] = [];
    let exhausted = false;
    for (const item of plans) {
      if (exhausted) {
        done.push({ name: item.name, about: item.about, rows: 0, state: 'skipped' });
        continue;
      }
      let result: FileResult;
      if (item.kind === 'coreRoles') {
        let rows = 0;
        const failure = await zip.tryFile(item.name, async (push) => {
          const roles = await coreRolesFile(ctx);
          await push(encoder.encode(roles.csv));
          rows = roles.rows;
        });
        result = { rows, cut: false, failure };
      } else if (item.kind === 'files') {
        result = await writeFilesList(zip, ctx.orgId, sight, labels, limits);
      } else {
        result = await writeTable(zip, ctx.orgId, item.plan, labels, limits);
      }
      const { rows, cut, failure } = result;
      if (failure)
        console.error('[crew] export everything: a file could not be read', {
          orgId: ctx.orgId,
          file: item.name,
          error: failure.error,
        });
      done.push({
        name: item.name,
        about: item.about,
        rows,
        state: failure ? 'failed' : cut ? 'cut' : 'complete',
      });
      if (cut || Date.now() > limits.deadline || zip.bytesWritten > limits.maxBytes) exhausted = true;
    }
    // The last entry, because it reports how the reading went.
    await zip.text('README.txt', buildReadme({ orgName: ctx.orgSlug, madeAt, files: done, leftOut }));
    await zip.end(exportEnding(done));
  };

  // Started here, inside the workspace scope: every later read of the stream keeps that scope.
  const body = streamFromSink(async (sink) => {
    try {
      await writeArchive(sink);
    } catch (error) {
      console.error('[crew] export everything stopped', { orgId: ctx.orgId, error });
      throw error;
    }
  });
  return { fileName: everythingFileName(ctx.orgSlug, todayInZone('UTC', madeAt)), body, files };
});
