'use client';
/**
 * The sections of Settings that live on `/settings`: the chosen one (`?section=`) next to the one
 * settings navigation, so a link can point straight at a section.
 */
import Link from 'next/link';
import { useSearchParams } from 'next/navigation';
import type { ReactNode } from 'react';
import { CATALOG } from '@kitstak/billing/catalog';
import { Panel } from '@/components/layout/page';
import { useShell } from '@/features/shell/shell-context';
import { useSettings } from '@/lib/hooks/use-data';
import { routes } from '@/lib/routes';
import type { SettingsDTO } from '@/lib/types';
import type { SampleStateDTO } from '@/server/domain/sample';
import { CostRulesSection, GeneralSection, LaborDefaultsSection } from './sections/forms';
import { CatalogsSection, JobTypesSection, SitesSection } from './sections/lists';
import {
  DangerSection,
  DevicesSection,
  MathSection,
  NotificationsSection,
  SampleDataSection,
} from './sections/more';
import { PeopleSection } from './sections/people';
import { SETTINGS_SECTIONS, SettingsFrame } from './settings-frame';

/** Seats the flat Pulse price covers (docs/billing/SPEC.md P8). From the one pricing catalog. */
const PULSE_SEATS = CATALOG.products.pulse.includedSeats;

export function SettingsView({
  crewTime,
  initialSettings,
  initialSample,
  planCard = null,
}: {
  readonly crewTime: boolean;
  readonly initialSettings: SettingsDTO;
  readonly initialSample: SampleStateDTO;
  /** The "Plan and payment" card, rendered on the server from `@kitstak/billing`. */
  readonly planCard?: ReactNode;
}) {
  const shell = useShell();
  const params = useSearchParams();
  const wanted = params?.get('section') ?? 'general';
  const active = SETTINGS_SECTIONS.find((section) => section.id === wanted && !section.href)?.id ?? 'general';
  const settings = useSettings({ initialData: initialSettings }).data ?? initialSettings;
  const canEdit = shell.can('settings:manage');
  const canRoles = shell.can('roles:manage');
  const canSample = shell.can('sample:manage');

  return (
    <SettingsFrame active={active}>
      {active === 'general' ? <GeneralSection settings={settings} canEdit={canEdit} /> : null}
      {active === 'sites' ? <SitesSection canEdit={canEdit} /> : null}
      {active === 'job-types' ? <JobTypesSection canEdit={shell.can('job:manage')} /> : null}
      {active === 'labor' ? <LaborDefaultsSection settings={settings} canEdit={canEdit} /> : null}
      {active === 'cost-rules' ? <CostRulesSection settings={settings} canEdit={canEdit} /> : null}
      {active === 'people' ? (
        canRoles ? (
          <div className="flex flex-col gap-4">
            {PULSE_SEATS ? (
              <p
                className="rounded-lg border border-border-subtle bg-sunken px-4 py-3 text-sm text-fg-secondary"
                data-testid="pulse-seat-rule"
              >
                Pulse is one flat price for up to {PULSE_SEATS} seats. A seat is one person on your team who
                can sign in.{' '}
                <Link
                  href={routes.settings('plan')}
                  className="font-medium text-fg underline underline-offset-2 hover:text-primary"
                >
                  See your plan
                </Link>
              </p>
            ) : null}
            <PeopleSection settings={settings} canEdit={canRoles} crewTime={crewTime} />
          </div>
        ) : (
          <Panel title="People and roles">
            <p className="text-sm text-fg-secondary" data-testid="people-admin-only">
              Only an admin or the owner of this workspace can see who uses Pulse and change roles. Ask one of
              them if you need a different role or need to see money.
            </p>
          </Panel>
        )
      ) : null}
      {active === 'plan'
        ? (planCard ?? (
            <Panel title="Plan and payment">
              <p className="text-sm text-fg-secondary" data-testid="plan-unavailable">
                We could not load your plan right now. Open Billing in the Portal to see it.
              </p>
            </Panel>
          ))
        : null}
      {active === 'catalogs' ? (
        <CatalogsSection canEdit={shell.can('job:manage')} seesMoney={shell.seesMoney} />
      ) : null}
      {active === 'notifications' ? <NotificationsSection /> : null}
      {active === 'devices' ? <DevicesSection crewTime={crewTime} /> : null}
      {active === 'sample-data' ? <SampleDataSection initial={initialSample} canManage={canSample} /> : null}
      {active === 'danger' ? <DangerSection sample={initialSample} canManageSample={canSample} /> : null}
      {active === 'math' ? <MathSection /> : null}
    </SettingsFrame>
  );
}
