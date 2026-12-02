'use client';
/** The shared app switcher, from Ledger. Ledger is the current row; the other apps link out. */
import { AppSwitcher } from '@kitstak/ui/app-switcher';
import type { ShellSwitcherProps } from './shell-context';

export function LedgerAppSwitcher({ urls, modules, planBadges, addHrefs }: ShellSwitcherProps) {
  return (
    <AppSwitcher
      current="ledger"
      urls={urls}
      entitled={modules}
      planBadges={planBadges}
      // No link for the Portal row: it opens the Portal itself. Every app row has its plan picker link.
      addHref={addHrefs ? (app) => (app === 'portal' ? urls.portal : addHrefs[app]) : undefined}
    />
  );
}
