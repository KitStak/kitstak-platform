/**
 * "Export everything" (T-26, LIFE-04, LC-6): each app has one download with every record the
 * organization keeps in it. Billing offers the links where a plan or an app ends: the cancel
 * screen, the plan screen, and Billing home while an app is on its way out or in its recovery
 * period. The app checks who may download; Billing only links.
 */
import type { ProductId } from '@kitstak/billing/catalog';
import type { PlanState } from '@kitstak/billing/plan-state';

/**
 * Where each app serves its full export, under the app's own address. The CRM is not here: its API
 * takes the organization from a request header, which a link cannot send, so Billing links to the
 * CRM page that holds the "Export everything" button (Admin, Usage).
 */
export const EXPORT_EVERYTHING_PATH: Readonly<Record<Exclude<ProductId, 'crm'>, string>> = {
  wms: '/api/exports/everything.zip',
  projects: '/api/v1/export/everything.zip',
  pulse: '/api/v1/export/everything.zip',
  crew: '/api/v1/export/everything.zip',
  ledger: '/api/v1/export/everything.zip',
};

export function exportEverythingHref(appUrl: string, product: ProductId, orgSlug: string): string {
  const base = appUrl.replace(/\/+$/, '');
  if (product === 'crm') return `${base}/${encodeURIComponent(orgSlug)}/admin/usage`;
  return `${base}${EXPORT_EVERYTHING_PATH[product]}`;
}

/** Phases in which the plan is on its way out or over: every app in it gets the export link. */
const LEAVING_PHASES: ReadonlySet<PlanState['phase']> = new Set([
  'cancel_scheduled',
  'pause_scheduled',
  'paused',
  'unpaid',
  'trial_ended',
  'ended',
]);

/**
 * Whether Billing home shows the export link for one app:
 *  - the app is in its recovery period and still opens (view only). A locked app (a staff revoke)
 *    refuses every read, so there is no link: support hands out that export;
 *  - or the plan that carries the app is ending, paused or over, and the app still opens.
 */
export function offersExport(
  state: Pick<PlanState, 'phase' | 'modules'>,
  product: ProductId,
  recoveryAccess: 'read_only' | 'locked' | null,
): boolean {
  if (recoveryAccess === 'locked') return false;
  if (recoveryAccess === 'read_only') return true;
  const plan = state.modules[product];
  if (plan.access === 'locked') return false;
  return plan.inPlan && LEAVING_PHASES.has(state.phase);
}
