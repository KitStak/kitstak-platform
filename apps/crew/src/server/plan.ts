/**
 * Crew's view of the organization's plan (docs/billing/CONTRACTS.md section 18), Pulse's
 * `getPlanView` for Crew: access level, the banner, the lock screen and the app switcher badges in
 * one read. Every word and every link comes from `@kitstak/billing`, so Crew says the same thing as
 * the Portal and the other apps. The plan lives in `core`, so the read runs with `asSystem`.
 */
import { offlineEntitlements } from '@kitstak/entitlements/dev';
import 'server-only';
import { billingLink } from '@kitstak/billing/links';
import {
  checkPeopleAvailable,
  getAppPlanView,
  type AppPlanView,
  type BillingReadDb,
} from '@kitstak/billing/server';
import { db } from '@/server/db';
import { asSystem } from '@/server/db/scope';
import { entitlementsAllowAll } from '@/server/entitlements';
import { appUrls } from '@/server/env';
import { DomainError } from '@/server/errors';

export interface PlanViewInput {
  readonly orgId: string;
  readonly userId: string;
  /** The raw `core.member.role` string (a comma list). */
  readonly role: string;
}

/**
 * A view with nothing to say: full access, no banner. Used only when the plan gate is off (allow
 * all) and the plan cannot be read, for example a local database without the billing tables.
 */
const QUIET_VIEW: AppPlanView = {
  access: 'full',
  notice: null,
  lock: null,
  badges: {
    crm: 'included',
    wms: 'included',
    projects: 'included',
    pulse: 'included',
    crew: 'included',
    ledger: 'included',
  },
  usage: {
    seatsUsed: 0,
    seatsPaid: null,
    seatLimit: null,
    pendingInvites: 0,
    seatFloor: 0,
    warehousesUsed: null,
    warehousesPaid: null,
  },
};

/** Access level, banner, lock screen and badges for this person in Crew. */
export async function getPlanView(input: PlanViewInput): Promise<AppPlanView> {
  const allowAll = entitlementsAllowAll();
  try {
    return await asSystem(
      'plan state lives in core billing tables, read for the active workspace',
      () => getAppPlanView(db, { ...input, module: 'crew', portalUrl: appUrls().portal, allowAll }),
      input.orgId,
    );
  } catch (error) {
    if (offlineEntitlements()) return QUIET_VIEW;
    throw error;
  }
}

/** Link into Portal billing with Crew as the way back. */
export function crewBillingLink(intent: Parameters<typeof billingLink>[1], orgId?: string): string {
  return billingLink(appUrls().portal, intent, 'crew', orgId);
}

/**
 * The people limit of the paid plan (Crew is priced per person, billing SPEC P7): throws
 * `plan.people_limit` with the plan's own sentence ("Your plan covers 12 people. Add one more for
 * $4.00 more per month.") when `adding` more active people would pass what the plan pays for.
 * During a free trial, with no paid plan, and when Crew is not paid for there is no limit. The plan
 * lives in core billing tables, so the read runs with `asSystem`, like the entitlement check. With
 * the allow all switch on (local dev), the limit is skipped like every other plan rule.
 */
export async function assertPeopleAvailable(orgId: string, adding: number): Promise<void> {
  if (adding <= 0 || entitlementsAllowAll()) return;
  const check = await asSystem(
    'people limit: the plan lives in core billing tables, read for this workspace',
    () => checkPeopleAvailable(db as unknown as BillingReadDb, { orgId, adding }),
    orgId,
  );
  if (!check.ok) throw new DomainError('plan.people_limit', check.message);
}
