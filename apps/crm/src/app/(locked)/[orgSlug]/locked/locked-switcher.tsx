'use client';
/** The app switcher on the CRM lock screen, so a person can go to an app that is in their plan. */
import { AppSwitcher, type AppSwitcherPlanBadge } from '@kitstak/ui/app-switcher';

const URLS = {
  portal: (process.env.NEXT_PUBLIC_PORTAL_URL || 'http://localhost:3300').replace(/\/+$/, ''),
  crm: process.env.NEXT_PUBLIC_APP_URL || 'http://localhost:3100',
  wms: process.env.NEXT_PUBLIC_WMS_URL || 'http://localhost:3000',
  projects: process.env.NEXT_PUBLIC_PROJECTS_URL || 'http://localhost:3400',
  pulse: (process.env.NEXT_PUBLIC_PULSE_URL || 'http://localhost:3500').replace(/\/+$/, ''),
  crew: (process.env.NEXT_PUBLIC_CREW_URL || 'http://localhost:3800').replace(/\/+$/, ''),
  ledger: process.env.NEXT_PUBLIC_LEDGER_URL,
};

export function LockedSwitcher({
  badges,
  billingOnly = false,
  warehouseOnly = false,
}: {
  readonly badges?: Readonly<Partial<Record<'crm' | 'wms' | 'projects' | 'pulse' | 'crew' | 'ledger', AppSwitcherPlanBadge>>>;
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
