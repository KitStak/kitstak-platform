'use client';
/** The app switcher on the CRM lock screen, so a person can go to an app that is in their plan. */
import { AppSwitcher, type AppSwitcherPlanBadge } from '@kitstak/ui/app-switcher';
import { appOriginsFromEnv, buildAppOriginOptions, resolveAppOrigin } from '@kitstak/ui/app-urls';

/** The CRM is NEXT_PUBLIC_APP_URL here. Production builds never fall back to localhost (F-70). */
const URLS = {
  ...appOriginsFromEnv(),
  crm: resolveAppOrigin('crm', process.env.NEXT_PUBLIC_APP_URL, buildAppOriginOptions()),
};

export function LockedSwitcher({
  badges,
  billingOnly = false,
  warehouseOnly = false,
}: {
  readonly badges?: Readonly<
    Partial<Record<'crm' | 'wms' | 'projects' | 'pulse' | 'crew' | 'ledger', AppSwitcherPlanBadge>>
  >;
  /** A person who only manages billing: the apps are listed as text, and the Portal row opens Billing. */
  readonly billingOnly?: boolean;
  /** A person who only works in the warehouse: the Portal, the WMS and Crew are listed, nothing else. */
  readonly warehouseOnly?: boolean;
}) {
  return (
    <AppSwitcher
      current="crm"
      urls={URLS}
      planBadges={badges}
      billingOnly={billingOnly}
      warehouseOnly={warehouseOnly}
    />
  );
}
