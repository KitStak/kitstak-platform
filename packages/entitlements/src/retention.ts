/**
 * Data retention (ADR-022, LIFE-05 and LIFE-06; docs/architecture/SUBSCRIPTION_LIFECYCLE.md
 * section 3.10). Retention is a policy, not a constant: `core.retention_policies` holds the platform
 * default recovery period (90 days) and what a contract, a regulation or a legal hold extends for
 * one organization.
 *
 * The clock of an app starts when the organization's access to it ended for good: the app was
 * removed from the plan, the plan ended, the trial ended, or staff revoked it. It does not run
 * while a plan that still carries the app is open (a late payment, an unpaid plan, a pause): that
 * plan has not ended. It is derived from the entitlement row, so nothing has to be written when
 * access ends, and adding the app again (any write that gives full access) ends the clock by itself.
 *
 * Nothing here deletes or changes anything. Past the retention end an app's data is only reported
 * as eligible; it stays view only and it stays restorable. No job purges customer data until the
 * owner approves a written policy (ADR-022), and the table refuses `purge_enabled` until then.
 */
import { and, eq, isNull, or } from 'drizzle-orm';
import {
  billingSubscriptions,
  entitlements,
  organization,
  retentionPolicies,
  type EntitlementSource,
  type EntitlementStatus,
  type RetentionBasis,
} from '@kitstak/db/schema';
import type { PgDatabase, PgQueryResultHKT } from 'drizzle-orm/pg-core';
import type { EntitlementsDb } from './db';
import { MODULES, isModule, type Module } from './modules';
import { GRACE_DAYS, moduleAccess } from './read';

/** The recovery period of ADR-022, used when the policy table has no platform default row. */
export const DEFAULT_RECOVERY_DAYS = 90;

/**
 * Subscription statuses of a plan that is still open. Equal to the live statuses of
 * `@kitstak/billing` (`isLiveSubscriptionStatus`); a test in that package keeps the two lists equal.
 */
export const OPEN_PLAN_STATUSES: readonly string[] = ['trialing', 'active', 'past_due', 'unpaid'];

const DAY_MS = 24 * 60 * 60 * 1000;

type ReadDb = Pick<EntitlementsDb, 'select'>;

/** One row of `core.retention_policies`, the parts the rule needs. */
export interface RetentionPolicyInput {
  /** null: the platform default. */
  readonly orgId: string | null;
  /** null: every app. */
  readonly module: string | null;
  readonly recoveryDays: number;
  readonly basis: RetentionBasis;
  readonly legalHold: boolean;
}

/** What applies to one app of one organization. */
export interface RetentionTerms {
  readonly recoveryDays: number;
  readonly basis: RetentionBasis;
  readonly legalHold: boolean;
}

/**
 * The terms for one app of one organization. Pure. The platform default is the row with no
 * organization (the one for this app before the one for every app), else 90 days. A row of the
 * organization only ever extends it: the longest recovery period that applies wins, and a legal
 * hold on any applying row holds. Rows of other organizations and other apps are ignored.
 */
export function resolveRetentionTerms(
  rows: readonly RetentionPolicyInput[],
  orgId: string,
  module: Module,
): RetentionTerms {
  const applies = (row: RetentionPolicyInput) => row.module === null || row.module === module;
  const platform = rows.filter((row) => row.orgId === null && applies(row));
  const base = platform.find((row) => row.module === module) ?? platform.find((row) => row.module === null);
  let terms: RetentionTerms = {
    recoveryDays: base ? base.recoveryDays : DEFAULT_RECOVERY_DAYS,
    basis: 'default',
    legalHold: false,
  };
  for (const row of rows) {
    if (row.orgId !== orgId || !applies(row)) continue;
    const longer = row.recoveryDays > terms.recoveryDays;
    terms = {
      recoveryDays: longer ? row.recoveryDays : terms.recoveryDays,
      basis: row.legalHold ? 'legal_hold' : longer && !terms.legalHold ? row.basis : terms.basis,
      legalHold: terms.legalHold || row.legalHold,
    };
  }
  return terms;
}

/** One `core.entitlements` row, with what the clock needs. */
export interface RetentionClockInput {
  readonly status: EntitlementStatus;
  readonly source: EntitlementSource;
  readonly periodEnd: Date | null;
  readonly revokedAt: Date | null;
  readonly updatedAt: Date;
  /** An open subscription still carries this app (late, unpaid or paused): the plan has not ended. */
  readonly planOpen: boolean;
}

/**
 * When the organization's access to the app ended for good, or null when it has not: the app is
 * open in full, or an open plan still carries it. Pure.
 *
 *  - a trial past its end          -> the trial's end
 *  - `past_due` with no open plan  -> the end of the grace days (the row's last write when undated)
 *  - `canceled` by billing         -> the day it was removed or the plan ended (`period end`)
 *  - `canceled` by staff           -> the revoke (the row's last write for an ended manual grant)
 *
 * A staff revoke ends access whatever the plan says: billing never opens a revoked app again, also
 * while the subscription still carries it, so its clock runs from the revoke.
 */
export function accessEndedAt(row: RetentionClockInput, now: Date = new Date()): Date | null {
  const entitlement = { status: row.status, source: row.source, periodEnd: row.periodEnd, seats: null };
  if (moduleAccess(entitlement, now) === 'full') return null;
  if (row.revokedAt) return row.revokedAt;
  if (row.planOpen) return null;
  switch (row.status) {
    case 'trialing':
      return row.periodEnd ?? row.updatedAt;
    case 'past_due':
      return row.periodEnd ? new Date(row.periodEnd.getTime() + GRACE_DAYS * DAY_MS) : row.updatedAt;
    case 'canceled':
      if (row.source === 'manual') return row.revokedAt ?? row.updatedAt;
      return row.periodEnd ?? row.updatedAt;
    default:
      return row.updatedAt;
  }
}

/** The retention state of one app the organization no longer has in full. */
export interface AppRetention {
  readonly module: Module;
  /** Never 'full': an app in full access has no retention clock. */
  readonly access: 'read_only' | 'locked';
  /** When access ended for good: the start of the recovery period. */
  readonly endedAt: Date;
  /** The end of the recovery period. null under a legal hold: the data has no retention end. */
  readonly endsAt: Date | null;
  readonly recoveryDays: number;
  readonly basis: RetentionBasis;
  readonly legalHold: boolean;
  /**
   * Past the retention end and not held. Eligible means reported, nothing more: the data is kept,
   * the app stays view only, and adding it again restores it (ADR-022).
   */
  readonly eligible: boolean;
}

/** The retention state of one app, or null when its clock is not running. Pure. */
export function appRetention(
  module: Module,
  row: RetentionClockInput,
  terms: RetentionTerms,
  now: Date = new Date(),
): AppRetention | null {
  const endedAt = accessEndedAt(row, now);
  if (!endedAt) return null;
  const access = moduleAccess(
    { status: row.status, source: row.source, periodEnd: row.periodEnd, seats: null },
    now,
  );
  const endsAt = terms.legalHold ? null : new Date(endedAt.getTime() + terms.recoveryDays * DAY_MS);
  return {
    module,
    access: access === 'locked' ? 'locked' : 'read_only',
    endedAt,
    endsAt,
    recoveryDays: terms.recoveryDays,
    basis: terms.basis,
    legalHold: terms.legalHold,
    eligible: endsAt !== null && now.getTime() >= endsAt.getTime(),
  };
}

/** Per app: the retention state, or null when the app is open, was never added, or is held by an open plan. */
export type OrgRetention = Readonly<Record<Module, AppRetention | null>>;

interface SubscriptionRow {
  readonly status: string;
  readonly items: readonly { readonly product: string }[] | null;
}

function carries(subscription: SubscriptionRow | undefined, module: Module): boolean {
  if (!subscription || !OPEN_PLAN_STATUSES.includes(subscription.status)) return false;
  return (subscription.items ?? []).some((item) => item.product === module);
}

/**
 * The retention state of every app of one organization, read fresh (three small selects, no
 * cache). Throws when the policy table cannot be read (migration 0064 not applied yet): a caller
 * that shows dates to a customer must then show none, never a default that a contract may extend.
 */
export async function getOrgRetention(
  db: ReadDb,
  orgId: string,
  now: Date = new Date(),
): Promise<OrgRetention> {
  const policies = await db
    .select({
      orgId: retentionPolicies.orgId,
      module: retentionPolicies.module,
      recoveryDays: retentionPolicies.recoveryDays,
      basis: retentionPolicies.basis,
      legalHold: retentionPolicies.legalHold,
    })
    .from(retentionPolicies)
    .where(or(isNull(retentionPolicies.orgId), eq(retentionPolicies.orgId, orgId)));
  const rows = await db
    .select({
      module: entitlements.module,
      status: entitlements.status,
      source: entitlements.source,
      periodEnd: entitlements.currentPeriodEnd,
      revokedAt: entitlements.revokedAt,
      updatedAt: entitlements.updatedAt,
    })
    .from(entitlements)
    .where(eq(entitlements.orgId, orgId));
  const [subscription] = await db
    .select({ status: billingSubscriptions.status, items: billingSubscriptions.items })
    .from(billingSubscriptions)
    .where(eq(billingSubscriptions.orgId, orgId));
  const result = Object.fromEntries(MODULES.map((module) => [module, null])) as Record<
    Module,
    AppRetention | null
  >;
  for (const row of rows) {
    if (!isModule(row.module)) continue;
    result[row.module] = appRetention(
      row.module,
      { ...row, planOpen: carries(subscription, row.module) },
      resolveRetentionTerms(policies, orgId, row.module),
      now,
    );
  }
  return result;
}

/** One line of the eligibility report. */
export interface RetentionReportRow extends AppRetention {
  readonly orgId: string;
  readonly orgName: string;
  readonly orgSlug: string | null;
}

/**
 * The eligibility report of ADR-022, for staff: every app of every organization whose recovery
 * period is running or over, soonest end first (held rows last). Reads only. It reads across
 * organizations, so it is for the retention CLI on a staff connection, never for a request.
 */
export async function retentionReport(db: ReadDb, now: Date = new Date()): Promise<RetentionReportRow[]> {
  const policies = await db
    .select({
      orgId: retentionPolicies.orgId,
      module: retentionPolicies.module,
      recoveryDays: retentionPolicies.recoveryDays,
      basis: retentionPolicies.basis,
      legalHold: retentionPolicies.legalHold,
    })
    .from(retentionPolicies);
  const subscriptions = await db
    .select({
      orgId: billingSubscriptions.orgId,
      status: billingSubscriptions.status,
      items: billingSubscriptions.items,
    })
    .from(billingSubscriptions);
  const byOrg = new Map(subscriptions.map((row) => [row.orgId, row]));
  const rows = await db
    .select({
      orgId: entitlements.orgId,
      orgName: organization.name,
      orgSlug: organization.slug,
      module: entitlements.module,
      status: entitlements.status,
      source: entitlements.source,
      periodEnd: entitlements.currentPeriodEnd,
      revokedAt: entitlements.revokedAt,
      updatedAt: entitlements.updatedAt,
    })
    .from(entitlements)
    .innerJoin(organization, eq(organization.id, entitlements.orgId));
  const report: RetentionReportRow[] = [];
  for (const row of rows) {
    if (!isModule(row.module)) continue;
    const state = appRetention(
      row.module,
      { ...row, planOpen: carries(byOrg.get(row.orgId), row.module) },
      resolveRetentionTerms(policies, row.orgId, row.module),
      now,
    );
    if (state) report.push({ ...state, orgId: row.orgId, orgName: row.orgName, orgSlug: row.orgSlug });
  }
  const order = (row: RetentionReportRow) => (row.endsAt ? row.endsAt.getTime() : Number.POSITIVE_INFINITY);
  return report.sort(
    (a, b) => order(a) - order(b) || a.orgName.localeCompare(b.orgName) || a.module.localeCompare(b.module),
  );
}

/** What a staff tool needs to remove a retention row. */
type PolicyWriteDb = Pick<PgDatabase<PgQueryResultHKT, Record<string, unknown>>, 'select' | 'delete'>;

/**
 * Removes the retention row of one organization for one app (null = its every app row), so the
 * platform default applies again. Never removes a row under a legal hold: the hold is lifted
 * first, on purpose. The check is part of the delete itself. Staff CLI only.
 */
export async function clearRetentionRow(
  db: PolicyWriteDb,
  orgId: string,
  module: Module | null,
): Promise<'cleared' | 'held' | 'none'> {
  const scope = and(
    eq(retentionPolicies.orgId, orgId),
    module ? eq(retentionPolicies.module, module) : isNull(retentionPolicies.module),
  );
  const removed = await db
    .delete(retentionPolicies)
    .where(and(scope, eq(retentionPolicies.legalHold, false)))
    .returning({ id: retentionPolicies.id });
  if (removed.length > 0) return 'cleared';
  const [left] = await db.select({ id: retentionPolicies.id }).from(retentionPolicies).where(scope);
  return left ? 'held' : 'none';
}
