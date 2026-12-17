/**
 * Ledger's view of the organization's plan (docs/billing/CONTRACTS.md section 18), Pulse's
 * `getPlanView` for Ledger: access level, the banner, the lock screen and the app switcher badges in
 * one read. Every word and every link comes from `@kitstak/billing`, so Ledger says the same thing as
 * the Portal and the other apps. The plan lives in `core`, so the read runs with `asSystem`.
 */
import { offlineEntitlements } from '@kitstak/entitlements/dev';
import 'server-only';
import { billingLink } from '@kitstak/billing/links';
import type { ProductId } from '@kitstak/billing/catalog';
import type { PlanLock } from '@kitstak/billing/plan-state';
import { getAppPlanView, type AppPlanView } from '@kitstak/billing/server';
import { db } from '@/server/db';
import { asSystem } from '@/server/db/scope';
import { entitlementsAllowAll } from '@/server/entitlements';
import { appUrls } from '@/server/env';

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

/** Access level, banner, lock screen and badges for this person in Ledger. */
export async function getPlanView(input: PlanViewInput): Promise<AppPlanView> {
  const allowAll = entitlementsAllowAll();
  try {
    return await asSystem(
      'plan state lives in core billing tables, read for the active workspace',
      () => getAppPlanView(db, { ...input, module: 'ledger', portalUrl: appUrls().portal, allowAll }),
      input.orgId,
    );
  } catch (error) {
    if (offlineEntitlements()) return QUIET_VIEW;
    throw error;
  }
}

/** Link into Portal billing with Ledger as the way back. */
export function ledgerBillingLink(intent: Parameters<typeof billingLink>[1], orgId?: string): string {
  return billingLink(appUrls().portal, intent, 'ledger', orgId);
}

const PRODUCTS: readonly ProductId[] = ['crm', 'wms', 'projects', 'pulse', 'crew', 'ledger'];

/** The Portal plan picker link for each app, with that app turned on (app switcher rows not in the plan). */
export function planAddLinks(orgId: string): Readonly<Record<ProductId, string>> {
  return Object.fromEntries(
    PRODUCTS.map((product) => [product, ledgerBillingLink({ to: 'add', product }, orgId)]),
  ) as Record<ProductId, string>;
}

/**
 * The lock screen when the plan view has none to give (the plan read said full while the
 * entitlement row says locked, for example a grant ended a moment ago).
 */
export function planLockFallback(orgId: string): PlanLock {
  return {
    kind: 'not_in_plan',
    title: 'Ledger is not in your plan yet',
    body: 'Add Ledger to your plan in the Portal to use it.',
    priceLine: null,
    primary: {
      label: 'Add Ledger to your plan',
      href: ledgerBillingLink({ to: 'add', product: 'ledger' }, orgId),
    },
    secondary: { label: 'Back to Portal', href: appUrls().portal },
    testId: 'plan-lock',
  };
}
