'use client';
/** The shared app switcher, for Crew. Crew is the current row; the other apps link out. */
import { AppSwitcher } from '@kitstak/ui/app-switcher';
import type { ShellContextValue } from './shell-context';

export function CrewAppSwitcher({ appUrls, modules, planBadges, addHrefs }: Pick<ShellContextValue, 'appUrls' | 'modules' | 'planBadges' | 'addHrefs'>) {
  return (
    <AppSwitcher
      current="crew"
      urls={appUrls}
      entitled={modules}
      notInPlan={[]}
      planBadges={planBadges}
      addHref={addHrefs ? (app) => (app === 'portal' ? undefined : addHrefs[app]) ?? `${appUrls.portal}/billing/plan?add=${app}` : undefined}
    />
  );
}
