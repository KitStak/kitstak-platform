/**
 * Plan badge ids and their words on screen (docs/billing/CONTRACTS.md section 17), for the plan
 * summary on each app's settings page. The app switcher shows no badges. Kept out of the client
 * component file so server components can read the words too.
 */
import type { AppSwitcherPlanBadge } from './model';

export type { AppSwitcherPlanBadge };

/** Badge words on screen. Text, never color alone. */
export const APP_SWITCHER_BADGE_LABELS: Readonly<Record<AppSwitcherPlanBadge, string>> = {
  trial: 'Trial',
  active: 'Active',
  past_due: 'Payment due',
  view_only: 'View only',
  not_in_plan: 'Not in your plan',
  included: 'Included',
};
