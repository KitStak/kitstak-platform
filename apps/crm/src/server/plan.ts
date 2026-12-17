/**
 * The CRM's view of the organization's plan (docs/billing/CONTRACTS.md section 18): one call for
 * the app shell (`getPlanView`: access level, the banner, the lock screen, the app switcher badges)
 * and one for the admin "Plan and payment" row (`getPlanSummary`). Reads only. Every word and every
 * link comes from `@kitstak/billing`, so the CRM says the same thing as the Portal and the other apps.
 */
import { offlineEntitlements } from '@kitstak/entitlements/dev';
import 'server-only';
import { CATALOG, formatDay, formatMoney } from '@kitstak/billing/catalog';
import { billingLink } from '@kitstak/billing/links';
import {
  billingMode,
  getAppPlanView,
  getBillingAccess,
  getPlanState,
  userTimeZone,
  type AppPlanView,
} from '@kitstak/billing/server';
import { planSummaryFor, type PlanSummaryView } from '@kitstak/ui/plan-summary-model';
import { resolveAppOrigin } from '@kitstak/ui/app-urls';
import { db } from '@/server/db';
import { entitlementsAllowAll } from '@/server/entitlements';

/** Portal origin, no trailing slash. Unset: the dev port in dev, the real domain in a production build (F-70). */
export function portalUrl(env: NodeJS.ProcessEnv = process.env): string {
  return resolveAppOrigin('portal', env.NEXT_PUBLIC_PORTAL_URL, {
    nodeEnv: env.NODE_ENV,
    vercelEnv: env.VERCEL_ENV,
  });
}

/** Marketing site origin, for "Talk to us". */
function siteUrl(env: NodeJS.ProcessEnv = process.env): string {
  return (env.NEXT_PUBLIC_SITE_URL?.trim() || 'https://kitstak.com').replace(/\/+$/, '');
}

export interface PlanViewInput {
  readonly orgId: string;
  readonly userId: string;
  /** The raw `core.member.role` string (a comma list). */
  readonly role: string;
  readonly timeZone?: string;
}

/**
 * A view with nothing to say: full access, no banner. Used only when the plan gate is off
 * (allow-all) and the plan cannot be read, for example a local database without the billing
 * tables. That keeps the app able to run on its own. With the gate on, a failed read is an error.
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

/** Access level, banner, lock screen and badges for this person in the CRM. */
export async function getPlanView(input: PlanViewInput): Promise<AppPlanView> {
  const allowAll = entitlementsAllowAll();
  try {
    return await getAppPlanView(db, { ...input, module: 'crm', portalUrl: portalUrl(), allowAll });
  } catch (error) {
    if (offlineEntitlements()) return QUIET_VIEW;
    throw error;
  }
}

/** Link into Portal billing with the CRM as the way back. */
export function crmBillingLink(intent: Parameters<typeof billingLink>[1], orgId?: string): string {
  // With the organization named, the Portal opens the page for it, whichever one was used last there.
  return billingLink(portalUrl(), intent, 'crm', orgId);
}

/** The "Plan and payment" row on the CRM admin page (SPEC 9.5). */
export async function getPlanSummary(input: PlanViewInput): Promise<PlanSummaryView> {
  const now = new Date();
  // The same day as the banner and the Portal: the person's own zone, not UTC (F-46).
  const timeZone = input.timeZone ?? (await userTimeZone(db, input.userId));
  const [view, state, access] = await Promise.all([
    getPlanView(input),
    getPlanState({ db, mode: billingMode(), now: () => now }, input.orgId),
    getBillingAccess(db, { orgId: input.orgId, userId: input.userId, role: input.role }),
  ]);
  return planSummaryFor({
    app: 'crm',
    state,
    badge: view.badges.crm,
    openAccess: entitlementsAllowAll() && state.phase === 'none',
    canView: access.canView,
    ownerName: access.ownerName,
    billingHref: crmBillingLink({ to: 'home' }, input.orgId),
    pulseIncludedSeats: CATALOG.products.pulse.includedSeats ?? 0,
    contactHref: `${siteUrl()}/contact`,
    format: { money: (cents) => formatMoney(cents), day: (date) => formatDay(date, timeZone ?? undefined) },
  });
}
