'use client';
/** The shared app switcher, for Crew. Crew is the current row; the other apps link out. */
import { AppSwitcher } from '@kitstak/ui/app-switcher';
import type { ShellContextValue } from './shell-context';

export function CrewAppSwitcher({ appUrls, modules, planBadges }: Pick<ShellContextValue, 'appUrls' | 'modules' | 'planBadges'>) {
  return (
    <AppSwitcher
      current="crew"
      urls={appUrls}
      entitled={modules}
      notInPlan={[]}
      planBadges={planBadges}
    />
  );
}
