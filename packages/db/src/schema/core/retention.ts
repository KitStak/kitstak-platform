/**
 * core.retention_policies (migration 0065, ADR-022): how long an organization's data stays
 * recoverable after an app is removed, a plan ends or a trial ends. One platform default row
 * (`org_id` NULL, 90 days) plus rows that extend it for one organization, for every app (`module`
 * NULL) or one app. Read through `@kitstak/entitlements` (`retention.ts`); written only by staff
 * with that package's retention CLI.
 */
import { sql } from 'drizzle-orm';
import { boolean, check, integer, text, uuid } from 'drizzle-orm/pg-core';
import { coreSchema, createdAt, id, updatedAt } from '../_shared';
import { ENTITLEMENT_MODULES } from './billing';

export const RETENTION_BASES = ['default', 'contract', 'regulation', 'legal_hold'] as const;
export type RetentionBasis = (typeof RETENTION_BASES)[number];

export const retentionPolicies = coreSchema.table(
  'retention_policies',
  {
    id: id(),
    /** NULL: the platform default. The SQL FK to core.organization is in the migration. */
    orgId: uuid('org_id'),
    /** NULL: every app. No SQL list here: core.entitlements owns the app list (0021, AF-14). */
    module: text('module', { enum: ENTITLEMENT_MODULES }),
    recoveryDays: integer('recovery_days').notNull(),
    basis: text('basis', { enum: RETENTION_BASES }).notNull().default('default'),
    /** A legal hold: the data has no retention end while this is set. */
    legalHold: boolean('legal_hold').notNull().default(false),
    note: text('note'),
    /** Always false: the database refuses true until the approved written policy ships (ADR-022). */
    purgeEnabled: boolean('purge_enabled').notNull().default(false),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [
    check('retention_policies_days_check', sql`${t.recoveryDays} BETWEEN 1 AND 36500`),
    check(
      'retention_policies_basis_check',
      sql`${t.basis} IN ('default', 'contract', 'regulation', 'legal_hold')`,
    ),
    check('retention_policies_hold_basis', sql`NOT ${t.legalHold} OR ${t.basis} = 'legal_hold'`),
    check('retention_policies_default_basis', sql`(${t.orgId} IS NULL) = (${t.basis} = 'default')`),
    check('retention_policies_purge_off', sql`${t.purgeEnabled} = false`),
  ],
);

export type RetentionPolicy = typeof retentionPolicies.$inferSelect;
