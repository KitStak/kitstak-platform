'use client';
/** The app switcher on the WMS lock screen, so a person can go to an app that is in their plan. */
import { AppSwitcher, type AppSwitcherPlanBadge } from '@kitstak/ui/app-switcher';
import { appOriginsFromEnv } from '@kitstak/ui/app-urls';

/** Production builds never fall back to localhost (fix list F-70). */
const URLS = appOriginsFromEnv();

export function LockedSwitcher({
  badges,
  billingOnly = false,
}: {
  readonly badges?: Readonly<Partial<Record<'crm' | 'wms' | 'projects' | 'pulse' | 'crew' | 'ledger', AppSwitcherPlanBadge>>>;
  /** A person who only manages billing: the apps are listed as text, and the Portal row opens Billing. */
  readonly billingOnly?: boolean;
}) {
  return (
    <AppSwitcher
      current="wms"
      urls={URLS}
      planBadges={badges}
      billingOnly={billingOnly}
    />
  );
}
