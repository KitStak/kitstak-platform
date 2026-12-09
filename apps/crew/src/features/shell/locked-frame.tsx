'use client';
/**
 * The frame around the lock screen when Crew is not in the plan (docs/billing/SPEC.md 9.3), the
 * same quiet frame as every KitStak app (`PlanLockFrame` in `@kitstak/ui`): the logo, the
 * organization name and the app switcher. No navigation and no "Today" button, because nothing
 * can be opened in a locked app. The words and both links come from `planLockFor` in
 * `@kitstak/billing`, so the main button opens the Portal plan picker with Crew turned on.
 */
import Link from 'next/link';
import { PlanLockFrame, PlanLockScreen, type PlanLockView } from '@kitstak/ui/plan-lock';
import { CrewAppSwitcher } from './app-switcher';
import { Logo } from './logo';
import type { ShellContextValue } from './shell-context';

export interface LockedFrameProps {
  readonly lock: PlanLockView;
  readonly context: Pick<ShellContextValue, 'org' | 'appUrls' | 'modules' | 'planBadges' | 'warehouseOnly'>;
}

export function LockedFrame({ lock, context }: LockedFrameProps) {
  const { org, appUrls, modules, planBadges, warehouseOnly } = context;
  return (
    <PlanLockFrame
      logo={
        <Link href="/" aria-label="KitStak Crew home">
          <Logo size={24} />
        </Link>
      }
      orgName={org.name}
      switcher={
        <CrewAppSwitcher
          appUrls={appUrls}
          modules={modules}
          planBadges={planBadges}
          warehouseOnly={warehouseOnly}
        />
      }
    >
      <PlanLockScreen app="crew" lock={lock} />
    </PlanLockFrame>
  );
}
