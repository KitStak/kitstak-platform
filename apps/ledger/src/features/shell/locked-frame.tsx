'use client';
/**
 * The frame around the lock screen when Ledger is not in the plan (docs/billing/SPEC.md 9.3): the
 * same quiet frame as every KitStak app (`PlanLockFrame` in `@kitstak/ui`): the logo, the
 * organization name and the app switcher. No navigation and no "New invoice" button, because
 * nothing can be opened in a locked app. The words and both links come from `planLockFor` in
 * `@kitstak/billing`, so the main button opens the Portal plan picker with Ledger turned on.
 */
import Link from 'next/link';
import { PlanLockFrame, PlanLockScreen, type PlanLockView } from '@kitstak/ui/plan-lock';
import { LedgerAppSwitcher } from './ledger-switcher';
import { Logo } from './logo';
import type { ShellSwitcherProps } from './shell-context';

export interface LockedFrameProps extends ShellSwitcherProps {
  readonly orgName: string;
  readonly lock: PlanLockView;
}

export function LockedFrame({ orgName, lock, ...switcher }: LockedFrameProps) {
  return (
    <PlanLockFrame
      logo={
        <Link href="/" aria-label="KitStak Ledger home">
          <Logo size={24} />
        </Link>
      }
      orgName={orgName}
      switcher={<LedgerAppSwitcher {...switcher} />}
    >
      <PlanLockScreen app="ledger" lock={lock} />
    </PlanLockFrame>
  );
}
