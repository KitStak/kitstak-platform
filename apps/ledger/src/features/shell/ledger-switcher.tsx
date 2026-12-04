'use client';
/** The shared app switcher, from Ledger. Ledger is the current row; the other apps link out. */
import { AppSwitcher } from '@kitstak/ui/app-switcher';
import type { ShellSwitcherProps } from './shell-context';

export function LedgerAppSwitcher({ urls, modules, planBadges }: ShellSwitcherProps) {
  return (
    <AppSwitcher
      current="ledger"
      urls={urls}
      entitled={modules}
      planBadges={planBadges}
    />
  );
}
