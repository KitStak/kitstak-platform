import 'server-only';
import Link from 'next/link';
import { Settings2 } from 'lucide-react';
import { Page, Panel } from '@/components/layout/page';
import { BlockedPage } from '@/features/people/blocked';
import { listLaborClasses } from '@/server/domain/labor-classes';
import { listRoles } from '@/server/domain/roles';
import { loadSettings } from '@/server/domain/settings';
import { listSitesWithAreas } from '@/server/domain/sites';
import { sampleStatus } from '@/server/domain/sample-data';
import { pageFor } from '@/server/page';
import { arrivesIn } from '@/lib/pages';
import { assignableRoles } from '@/lib/permissions';
import { routes } from '@/lib/routes';
import { ClassesPanel } from './classes-panel';
import { GeneralPanel } from './general-panel';
import { RolesPanel } from './roles-panel';
import { NoticesPanel, SamplePanel } from './schedule-panel';
import { SitesPanel } from './sites-panel';
import { TimeOffTypesPanel } from './time-off-types-panel';
import { listTimeOffTypes } from '@/server/domain/time-off-balances';

const READY = [
  { title: 'Labor rules', href: routes.settingsRules(), detail: 'Overtime, rounding, grace times and meal break checks, per site.' },
  { title: 'Time clocks', href: routes.settingsKiosks(), detail: 'Tablet links at the door, how people sign in, photos and language.' },
  { title: 'Phone clock and fence', href: `${routes.settingsKiosks()}#phone`, detail: 'Let people clock in from their phone, and how far from the site.' },
];

const LATER = [
  { title: 'Connected apps', href: routes.settingsApps(), phase: 8 as const },
];

/** `/settings` (docs/crew/SPEC.md 6.1): General, Sites and areas, Labor classes, People and roles, Time off types. */
export async function SettingsPage() {
  const { ctx, can, locked, access } = await pageFor('/settings');
  if (locked) return null;
  if (!can('settings:manage')) return <BlockedPage title="Settings" role={access.role} />;
  const [settings, sites, classes, members, timeOffTypes] = await Promise.all([loadSettings(ctx.orgId), listSitesWithAreas(ctx), listLaborClasses(ctx), can('roles:manage') ? listRoles(ctx) : Promise.resolve([]), listTimeOffTypes(ctx)]);
  const sample = can('sample:manage') ? await sampleStatus(ctx) : null;
  return (
    <Page title="Settings" icon={<Settings2 aria-hidden className="size-6 text-icon" />} subtitle="Set Crew up for how your floor works.">
      <div className="flex flex-col gap-4">
        <GeneralPanel
          settings={{ weekStart: settings.weekStart, pinLength: settings.pinLength === 6 ? 6 : 4, numberPrefixTemp: settings.numberPrefixTemp, defaultMemberRole: settings.defaultMemberRole, defaultTimezone: settings.defaultTimezone, agencyLinks: settings.agencyLinks }}
        />
        <SitesPanel sites={sites} />
        <ClassesPanel classes={classes} />
        {can('roles:manage') ? (
          <RolesPanel
            members={members.map((m) => ({ userId: m.userId, name: m.name, email: m.email, orgRole: m.orgRole, role: m.access.role, siteIds: m.access.siteIds ? [...m.access.siteIds] : null, source: m.access.source }))}
            sites={sites.map((site) => ({ value: site.id, label: site.name }))}
            assignable={[...assignableRoles(access.role)]}
            me={ctx.userId}
          />
        ) : null}
        <TimeOffTypesPanel types={timeOffTypes} />
        <NoticesPanel scheduleEmail={settings.scheduleEmail} />
        {sample ? <SamplePanel loaded={sample.loaded} loadedAt={sample.loadedAt} people={sample.people} /> : null}
        <Panel title="Time clock and labor rules">
          <ul className="grid gap-2 sm:grid-cols-3">
            {READY.map((entry) => (
              <li key={entry.title}>
                <Link href={entry.href} className="block h-full rounded-lg border border-border-subtle bg-panel p-3 transition-colors hover:border-border-strong hover:bg-muted focus-visible:outline-2 focus-visible:outline-focus">
                  <span className="text-sm font-semibold text-fg-link">{entry.title}</span>
                  <span className="mt-1 block text-xs text-fg-secondary">{entry.detail}</span>
                </Link>
              </li>
            ))}
          </ul>
        </Panel>
        <Panel title="More settings">
          <ul className="grid gap-2 sm:grid-cols-3">
            {LATER.map((entry) => (
              <li key={entry.title} className="rounded-lg border border-border-subtle bg-sunken p-3">
                {entry.href ? (
                  <Link href={entry.href} className="text-sm font-medium text-fg-link hover:underline">
                    {entry.title}
                  </Link>
                ) : (
                  <p className="text-sm font-medium text-fg">{entry.title}</p>
                )}
                <p className="text-xs text-fg-muted">{arrivesIn(entry.phase)}</p>
              </li>
            ))}
          </ul>
        </Panel>
      </div>
    </Page>
  );
}
