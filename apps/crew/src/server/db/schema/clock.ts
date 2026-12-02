/** 5.4 Clock (migrations 0004 and 0005): kiosk devices, punches (append only), punch edits, the rebuilt time segments and days, week approvals and payroll exports. */
import { bigint, boolean, date, integer, jsonb, primaryKey, smallint, text, uuid } from 'drizzle-orm/pg-core';
import { base, createdAt, crewSchema, deletedAt, orgId, tstz, updatedAt, version } from './_shared';

export const kioskDevices = crewSchema.table('kiosk_devices', {
  ...base(),
  siteId: uuid('site_id').notNull(),
  name: text('name').notNull(),
  tokenHash: text('token_hash').notNull(),
  tokenPrefix: text('token_prefix').notNull(),
  identifyMode: text('identify_mode').notNull().default('number_pin'),
  photoOnPunch: boolean('photo_on_punch').notNull().default(false),
  defaultLanguage: text('default_language').notNull().default('en'),
  idleSeconds: smallint('idle_seconds').notNull().default(20),
  keyVersion: smallint('key_version').notNull().default(1),
  /** SPKI, base64: the tablet encrypts queued PINs with it. */
  publicKey: text('public_key').notNull(),
  /** The RSA OAEP private key, sealed (src/server/domain/kiosk-keys.ts). Never leaves the server. */
  privateKeyEnc: text('private_key_enc').notNull(),
  lastSeenAt: tstz('last_seen_at'),
  clockSkewSeconds: integer('clock_skew_seconds'),
  appVersion: text('app_version'),
  revokedAt: tstz('revoked_at'),
  version: version(),
  deletedAt: deletedAt(),
  createdBy: uuid('created_by'),
});

/** Append only: a trigger refuses every change but superseded and photo set once (SPEC 4.6). */
export const punches = crewSchema.table('punches', {
  ...base(),
  personId: uuid('person_id').notNull(),
  siteId: uuid('site_id').notNull(),
  kind: text('kind').notNull(),
  breakKind: text('break_kind'),
  punchedAt: tstz('punched_at').notNull(),
  workDate: date('work_date').notNull(),
  weekStart: date('week_start').notNull(),
  areaId: uuid('area_id'),
  pulseJobId: uuid('pulse_job_id'),
  source: text('source').notNull(),
  deviceId: uuid('device_id'),
  clientRef: text('client_ref'),
  deviceTime: tstz('device_time'),
  receivedAt: tstz('received_at').notNull().defaultNow(),
  queued: boolean('queued').notNull().default(false),
  verified: boolean('verified').notNull().default(true),
  fenceDistanceM: integer('fence_distance_m'),
  insideFence: boolean('inside_fence'),
  photoId: uuid('photo_id'),
  flags: text('flags').array().notNull().default([]),
  supersededAt: tstz('superseded_at'),
  supersededByEditId: uuid('superseded_by_edit_id'),
  isSample: boolean('is_sample').notNull().default(false),
  createdBy: uuid('created_by'),
});

/** Append only. */
export const punchEdits = crewSchema.table('punch_edits', {
  ...base(),
  personId: uuid('person_id').notNull(),
  siteId: uuid('site_id').notNull(),
  workDate: date('work_date').notNull(),
  weekStart: date('week_start').notNull(),
  kind: text('kind').notNull(),
  oldPunchId: uuid('old_punch_id'),
  newPunchId: uuid('new_punch_id'),
  reasonCode: text('reason_code').notNull(),
  reason: text('reason').notNull(),
  editedBy: uuid('edited_by'),
  editedAt: tstz('edited_at').notNull().defaultNow(),
  before: jsonb('before').$type<Record<string, unknown>>(),
  after: jsonb('after').$type<Record<string, unknown>>(),
});

/** Rebuilt inside every punch write (src/server/domain/time-cards.ts). */
export const timeSegments = crewSchema.table('time_segments', {
  ...base(),
  personId: uuid('person_id').notNull(),
  siteId: uuid('site_id').notNull(),
  workDate: date('work_date').notNull(),
  startAt: tstz('start_at').notNull(),
  endAt: tstz('end_at').notNull(),
  minutes: integer('minutes').notNull(),
  kind: text('kind').notNull(),
  areaId: uuid('area_id'),
  pulseJobId: uuid('pulse_job_id'),
});

/** Rebuilt inside every punch write. CHECK regular + ot + dt = worked. */
export const timeDays = crewSchema.table(
  'time_days',
  {
    orgId: orgId(),
    personId: uuid('person_id').notNull(),
    workDate: date('work_date').notNull(),
    siteId: uuid('site_id').notNull(),
    weekStart: date('week_start').notNull(),
    firstIn: tstz('first_in'),
    lastOut: tstz('last_out'),
    roundedIn: tstz('rounded_in'),
    roundedOut: tstz('rounded_out'),
    workedMinutes: integer('worked_minutes').notNull().default(0),
    paidBreakMinutes: integer('paid_break_minutes').notNull().default(0),
    unpaidBreakMinutes: integer('unpaid_break_minutes').notNull().default(0),
    regularMinutes: integer('regular_minutes').notNull().default(0),
    otMinutes: integer('ot_minutes').notNull().default(0),
    dtMinutes: integer('dt_minutes').notNull().default(0),
    timeOffMinutes: jsonb('time_off_minutes').$type<Record<string, number>>().notNull().default({}),
    exceptions: text('exceptions').array().notNull().default([]),
    shiftId: uuid('shift_id'),
    rulesId: uuid('rules_id'),
    builtAt: tstz('built_at').notNull().defaultNow(),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [primaryKey({ columns: [t.orgId, t.personId, t.workDate], name: 'time_days_pkey' })],
);

/** One warning an approver ticked "OK as is" (SPEC 4.6). */
export interface AcceptedWarning {
  readonly personId: string;
  readonly workDate: string;
  readonly codes: readonly string[];
}

/** One row per site and week (migration 0005). An approved row locks the week's punches and edits (trigger KC005). */
export const weekApprovals = crewSchema.table('week_approvals', {
  ...base(),
  siteId: uuid('site_id').notNull(),
  weekStart: date('week_start').notNull(),
  status: text('status').notNull().default('approved'),
  approvedBy: uuid('approved_by'),
  approvedAt: tstz('approved_at').notNull().defaultNow(),
  accepted: jsonb('accepted').$type<AcceptedWarning[]>().notNull().default([]),
  reopenedBy: uuid('reopened_by'),
  reopenedAt: tstz('reopened_at'),
  reopenReason: text('reopen_reason'),
  approveCount: integer('approve_count').notNull().default(1),
  hoursHash: text('hours_hash').notNull(),
  approvedMinutes: integer('approved_minutes').notNull().default(0),
  people: integer('people').notNull().default(0),
  version: version(),
});

/** One site and week inside a payroll export, with the hours hash it had then. */
export interface ExportedWeek {
  readonly siteId: string;
  readonly weekStart: string;
  readonly hoursHash: string;
}

/** The payroll export log (migration 0005). The file itself is a `crew.attachments` row. */
export const payrollExports = crewSchema.table('payroll_exports', {
  ...base(),
  format: text('format').notNull(),
  siteIds: uuid('site_ids').array().notNull(),
  weekStart: date('week_start').notNull(),
  weekEnd: date('week_end').notNull(),
  weeks: jsonb('weeks').$type<ExportedWeek[]>().notNull().default([]),
  rowCount: integer('row_count').notNull(),
  totalMinutes: integer('total_minutes').notNull().default(0),
  totalHours100: bigint('total_hours100', { mode: 'number' }).notNull().default(0),
  hoursHash: text('hours_hash').notNull(),
  fileName: text('file_name').notNull(),
  fileAttachmentId: uuid('file_attachment_id'),
  createdBy: uuid('created_by'),
});
