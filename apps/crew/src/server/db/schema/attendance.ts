/** 5.5 Attendance and time off (migration 0006): attendance events, time off types, requests and the balance ledger. */
import { boolean, date, integer, jsonb, smallint, text, uuid } from 'drizzle-orm/pg-core';
import { base, crewSchema, deletedAt, tstz, version } from './_shared';

/** Late, early out, no call no show (found by the engine) and called out (typed). SPEC 4.7. */
export const attendanceEvents = crewSchema.table('attendance_events', {
  ...base(),
  personId: uuid('person_id').notNull(),
  siteId: uuid('site_id').notNull(),
  workDate: date('work_date').notNull(),
  shiftId: uuid('shift_id'),
  shiftStart: tstz('shift_start'),
  shiftEnd: tstz('shift_end'),
  kind: text('kind').notNull(),
  minutes: integer('minutes'),
  source: text('source').notNull().default('auto'),
  excused: boolean('excused').notNull().default(false),
  excuseReason: text('excuse_reason'),
  excusedBy: uuid('excused_by'),
  excusedAt: tstz('excused_at'),
  voidedAt: tstz('voided_at'),
  voidedBy: uuid('voided_by'),
  voidReason: text('void_reason'),
  note: text('note'),
  decidedBy: uuid('decided_by'),
  createdBy: uuid('created_by'),
  isSample: boolean('is_sample').notNull().default(false),
  version: version(),
  deletedAt: deletedAt(),
});

export const timeOffTypes = crewSchema.table('time_off_types', {
  ...base(),
  code: text('code').notNull(),
  name: text('name').notNull(),
  paid: boolean('paid').notNull().default(true),
  usesBalance: boolean('uses_balance').notNull().default(true),
  color: text('color'),
  position: smallint('position').notNull().default(0),
  isSample: boolean('is_sample').notNull().default(false),
  version: version(),
  deletedAt: deletedAt(),
});

/** One work day a request covers, and its minutes (worked out from the schedule). */
export interface TimeOffDay {
  readonly date: string;
  readonly minutes: number;
  /** True when the minutes came from a scheduled shift that day. */
  readonly fromShift: boolean;
}

export const timeOffRequests = crewSchema.table('time_off_requests', {
  ...base(),
  personId: uuid('person_id').notNull(),
  typeId: uuid('type_id').notNull(),
  startDate: date('start_date').notNull(),
  endDate: date('end_date').notNull(),
  minutesPerDay: integer('minutes_per_day'),
  status: text('status').notNull().default('pending'),
  requestedBy: uuid('requested_by'),
  decidedBy: uuid('decided_by'),
  decidedAt: tstz('decided_at'),
  reason: text('reason'),
  declineReason: text('decline_reason'),
  days: jsonb('days').$type<TimeOffDay[]>().notNull().default([]),
  totalMinutes: integer('total_minutes').notNull().default(0),
  clearedShifts: integer('cleared_shifts').notNull().default(0),
  cancelledBy: uuid('cancelled_by'),
  cancelledAt: tstz('cancelled_at'),
  isSample: boolean('is_sample').notNull().default(false),
  version: version(),
});

/** The balance is the sum of a person's rows for a type. */
export const timeOffLedger = crewSchema.table('time_off_ledger', {
  id: base().id,
  orgId: base().orgId,
  personId: uuid('person_id').notNull(),
  typeId: uuid('type_id').notNull(),
  entryDate: date('entry_date').notNull(),
  minutes: integer('minutes').notNull(),
  reason: text('reason').notNull(),
  requestId: uuid('request_id'),
  note: text('note'),
  importRef: uuid('import_ref'),
  isSample: boolean('is_sample').notNull().default(false),
  createdBy: uuid('created_by'),
  createdAt: base().createdAt,
});
