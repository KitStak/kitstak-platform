/** 5.3 Schedule: shift templates, site weeks, shifts, assignments and shift requests (migration 0002), and the copy people were sent (0003). */
import { boolean, date, integer, jsonb, smallint, text, time, uuid } from 'drizzle-orm/pg-core';
import { base, crewSchema, deletedAt, tstz, version } from './_shared';

export const shiftTemplates = crewSchema.table('shift_templates', {
  ...base(),
  siteId: uuid('site_id').notNull(),
  areaId: uuid('area_id'),
  code: text('code').notNull(),
  name: text('name').notNull(),
  /** `HH:MM:SS`. An end at or before the start means the next day. */
  startTime: time('start_time').notNull(),
  endTime: time('end_time').notNull(),
  unpaidBreakMinutes: smallint('unpaid_break_minutes').notNull().default(30),
  paidBreakMinutes: smallint('paid_break_minutes').notNull().default(0),
  /** 0 = Sunday to 6 = Saturday. */
  weekdays: smallint('weekdays').array().notNull().default([1, 2, 3, 4, 5]),
  defaultHeadcount: smallint('default_headcount').notNull().default(1),
  color: text('color'),
  isSample: boolean('is_sample').notNull().default(false),
  archivedAt: tstz('archived_at'),
  deletedAt: deletedAt(),
  createdBy: uuid('created_by'),
  updatedBy: uuid('updated_by'),
});

export const scheduleWeeks = crewSchema.table('schedule_weeks', {
  ...base(),
  siteId: uuid('site_id').notNull(),
  weekStart: date('week_start').notNull(),
  status: text('status').notNull().default('draft'),
  publishedAt: tstz('published_at'),
  publishedBy: uuid('published_by'),
  publishCount: integer('publish_count').notNull().default(0),
  changedSincePublish: boolean('changed_since_publish').notNull().default(false),
  isSample: boolean('is_sample').notNull().default(false),
  version: version(),
});

export const shifts = crewSchema.table('shifts', {
  ...base(),
  siteId: uuid('site_id').notNull(),
  weekStart: date('week_start').notNull(),
  areaId: uuid('area_id'),
  templateId: uuid('template_id'),
  workDate: date('work_date').notNull(),
  startAt: tstz('start_at').notNull(),
  endAt: tstz('end_at').notNull(),
  unpaidBreakMinutes: smallint('unpaid_break_minutes').notNull(),
  headcount: smallint('headcount').notNull().default(1),
  leadPersonId: uuid('lead_person_id'),
  status: text('status').notNull().default('active'),
  note: text('note'),
  isSample: boolean('is_sample').notNull().default(false),
  version: version(),
  deletedAt: deletedAt(),
  createdBy: uuid('created_by'),
  updatedBy: uuid('updated_by'),
});

/** One warning shown when a person was put on a shift (stored as it was then). */
export interface StoredWarning {
  readonly kind: string;
  readonly text: string;
}

export const shiftAssignments = crewSchema.table('shift_assignments', {
  ...base(),
  shiftId: uuid('shift_id').notNull(),
  personId: uuid('person_id').notNull(),
  assignedBy: uuid('assigned_by'),
  overrideReason: text('override_reason'),
  warnings: jsonb('warnings').$type<StoredWarning[]>().notNull().default([]),
  isSample: boolean('is_sample').notNull().default(false),
  deletedAt: deletedAt(),
});

/** A shift as it was last sent (one row per shift of a published week). */
export const publishedShifts = crewSchema.table('published_shifts', {
  ...base(),
  shiftId: uuid('shift_id').notNull(),
  siteId: uuid('site_id').notNull(),
  weekStart: date('week_start').notNull(),
  areaId: uuid('area_id'),
  templateId: uuid('template_id'),
  workDate: date('work_date').notNull(),
  startAt: tstz('start_at').notNull(),
  endAt: tstz('end_at').notNull(),
  unpaidBreakMinutes: smallint('unpaid_break_minutes').notNull(),
  headcount: smallint('headcount').notNull(),
  leadPersonId: uuid('lead_person_id'),
  status: text('status').notNull(),
});

/** Who was sent that shift. */
export const publishedAssignments = crewSchema.table('published_assignments', {
  ...base(),
  shiftId: uuid('shift_id').notNull(),
  personId: uuid('person_id').notNull(),
});

export const shiftRequests = crewSchema.table('shift_requests', {
  ...base(),
  kind: text('kind').notNull(),
  shiftId: uuid('shift_id').notNull(),
  fromPersonId: uuid('from_person_id'),
  toPersonId: uuid('to_person_id'),
  toShiftId: uuid('to_shift_id'),
  status: text('status').notNull().default('pending'),
  requestedBy: uuid('requested_by'),
  decidedBy: uuid('decided_by'),
  decidedAt: tstz('decided_at'),
  note: text('note'),
  decisionNote: text('decision_note'),
  /** Swaps: the coworker's answer. Null while they have not answered. */
  peerAnswer: text('peer_answer'),
  peerAnsweredAt: tstz('peer_answered_at'),
  isSample: boolean('is_sample').notNull().default(false),
});
