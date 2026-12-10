/** 5.7 Labor plan (migration 0008): paces, inputs, plan days, snapshots and signals. */
import { boolean, date, integer, jsonb, numeric, primaryKey, text, uuid } from 'drizzle-orm/pg-core';
import { base, createdAt, crewSchema, deletedAt, src, tstz, updatedAt, version } from './_shared';

export const planPaces = crewSchema.table('plan_paces', {
  ...base(),
  /** null = every site. */
  siteId: uuid('site_id'),
  activity: text('activity').notNull(),
  unitLabel: text('unit_label').notNull().default('units'),
  unitsPerLaborHour: numeric('units_per_labor_hour', { precision: 12, scale: 3 }).notNull(),
  effectiveFrom: date('effective_from').notNull(),
  note: text('note'),
  isSample: boolean('is_sample').notNull().default(false),
  createdBy: uuid('created_by'),
  updatedBy: uuid('updated_by'),
  version: version(),
  deletedAt: deletedAt(),
});

export const planInputs = crewSchema.table('plan_inputs', {
  ...base(),
  siteId: uuid('site_id').notNull(),
  workDate: date('work_date').notNull(),
  label: text('label').notNull(),
  activity: text('activity').notNull().default('other'),
  unitLabel: text('unit_label'),
  units: numeric('units', { precision: 14, scale: 3 }).notNull(),
  /** null = look the pace up (Pulse job, then the site's typed pace). */
  unitsPerLaborHour: numeric('units_per_labor_hour', { precision: 12, scale: 3 }),
  setupHours: numeric('setup_hours', { precision: 10, scale: 2 }).notNull().default('0'),
  pulseJobId: uuid('pulse_job_id'),
  pmBuildId: uuid('pm_build_id'),
  wmsRef: text('wms_ref'),
  lockedFields: text('locked_fields').array().notNull().default([]),
  note: text('note'),
  ...src(),
  version: version(),
  deletedAt: deletedAt(),
});

export const planDays = crewSchema.table(
  'plan_days',
  {
    orgId: uuid('org_id').notNull(),
    siteId: uuid('site_id').notNull(),
    workDate: date('work_date').notNull(),
    /** Typed hours of time not on a job; null = use the org's percent. */
    indirectHours: numeric('indirect_hours', { precision: 10, scale: 2 }),
    note: text('note'),
    updatedBy: uuid('updated_by'),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [primaryKey({ columns: [t.orgId, t.siteId, t.workDate], name: 'plan_days_pkey' })],
);

export interface SnapshotInput {
  readonly label: string;
  readonly activity: string;
  readonly units: string;
  readonly pace: string | null;
  readonly setupHours: string;
}

export const planSnapshots = crewSchema.table('plan_snapshots', {
  ...base(),
  siteId: uuid('site_id').notNull(),
  workDate: date('work_date').notNull(),
  takenAt: tstz('taken_at').notNull().defaultNow(),
  hoursNeeded: numeric('hours_needed', { precision: 10, scale: 2 }).notNull(),
  shiftHours: numeric('shift_hours', { precision: 6, scale: 2 }),
  peopleNeeded: integer('people_needed'),
  peopleScheduled: integer('people_scheduled').notNull().default(0),
  inputs: jsonb('inputs').$type<SnapshotInput[]>().notNull().default([]),
  actualWorkedHours: numeric('actual_worked_hours', { precision: 10, scale: 2 }),
  actualFilledAt: tstz('actual_filled_at'),
});

export const planSignals = crewSchema.table('plan_signals', {
  ...base(),
  crmDealItemId: uuid('crm_deal_item_id'),
  title: text('title').notNull(),
  startDate: date('start_date').notNull(),
  peoplePerDay: numeric('people_per_day', { precision: 6, scale: 2 }),
  siteId: uuid('site_id'),
  note: text('note'),
  ...src(),
  version: version(),
  deletedAt: deletedAt(),
});
