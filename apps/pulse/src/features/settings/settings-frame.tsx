'use client';
/**
 * The one navigation of Settings: the list of sections on the left (a picker on a phone) and the
 * chosen section on the right. Month close, Connected apps and the Audit log have their own
 * addresses and sit in the same list.
 */
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import type { ReactNode } from 'react';
import {
  BellRing,
  BookOpen,
  Boxes,
  Building2,
  CalendarCheck2,
  CreditCard,
  HandCoins,
  History,
  MonitorSmartphone,
  Plug,
  Scale,
  Settings2,
  Shapes,
  TestTubeDiagonal,
  TriangleAlert,
  UsersRound,
  type LucideIcon,
} from 'lucide-react';
import { Select } from '@/components/ui';
import { cn } from '@/components/ui/cn';
import { ScrollX } from '@/components/ui/scroll-x';
import { routes } from '@/lib/routes';

export interface SettingsSectionInfo {
  readonly id: string;
  readonly icon: LucideIcon;
  readonly title: string;
  /** A section that lives on its own page. */
  readonly href?: string;
}

export const SETTINGS_SECTIONS: readonly SettingsSectionInfo[] = [
  { id: 'general', icon: Settings2, title: 'General' },
  { id: 'sites', icon: Building2, title: 'Sites' },
  { id: 'job-types', icon: Shapes, title: 'Job types' },
  { id: 'labor', icon: HandCoins, title: 'Labor defaults' },
  { id: 'cost-rules', icon: Scale, title: 'Cost rules' },
  { id: 'people', icon: UsersRound, title: 'People and roles' },
  { id: 'plan', icon: CreditCard, title: 'Plan and payment' },
  { id: 'catalogs', icon: Boxes, title: 'Catalogs' },
  { id: 'notifications', icon: BellRing, title: 'Notifications' },
  { id: 'devices', icon: MonitorSmartphone, title: 'Device links' },
  { id: 'close', icon: CalendarCheck2, title: 'Month close', href: routes.settingsClose() },
  { id: 'apps', icon: Plug, title: 'Connected apps', href: routes.settingsApps() },
  { id: 'audit', icon: History, title: 'Audit log', href: routes.settingsAudit() },
  { id: 'sample-data', icon: TestTubeDiagonal, title: 'Sample data' },
  { id: 'danger', icon: TriangleAlert, title: 'Danger zone' },
  { id: 'math', icon: BookOpen, title: 'How Pulse does the math' },
];

/** Where a section lives. */
export function settingsSectionHref(section: SettingsSectionInfo): string {
  return section.href ?? routes.settings(section.id);
}

export function SettingsFrame({
  active,
  children,
}: {
  readonly active: string;
  readonly children: ReactNode;
}) {
  const router = useRouter();
  return (
    <div
      className="grid grid-cols-[minmax(0,1fr)] gap-5 lg:grid-cols-[220px_minmax(0,1fr)] lg:items-start"
      data-testid="settings"
      data-section={active}
    >
      <nav aria-label="Settings sections" className="min-w-0 lg:sticky lg:top-4">
        {/* On a phone a sideways strip showed 3 of 16 names. A picker shows the whole list. */}
        <div className="sm:hidden">
          <Select
            aria-label="Settings section"
            size="lg"
            value={active}
            onValueChange={(id) => {
              const section = SETTINGS_SECTIONS.find((item) => item.id === id);
              if (section) router.push(settingsSectionHref(section), { scroll: false });
            }}
            options={SETTINGS_SECTIONS.map((section) => ({
              value: section.id,
              label: section.title,
              icon: <section.icon aria-hidden className="size-4 shrink-0 text-icon" />,
            }))}
            data-testid="settings-section-picker"
          />
        </div>
        <ScrollX
          label="Settings sections"
          tabStop={false}
          fade="app"
          className="max-sm:hidden"
          scrollerClassName="pb-1 lg:overflow-visible lg:pb-0"
          testId="settings-nav-scroll"
        >
          <ul className="flex gap-1 lg:flex-col">
            {SETTINGS_SECTIONS.map((section) => {
              const current = section.id === active;
              return (
                <li key={section.id} className="shrink-0">
                  <Link
                    href={settingsSectionHref(section)}
                    scroll={false}
                    aria-current={current ? 'page' : undefined}
                    data-testid={`settings-nav-${section.id}`}
                    className={cn(
                      'flex items-center gap-2.5 rounded-lg px-2.5 py-2 text-sm whitespace-nowrap transition-colors focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-focus',
                      current
                        ? 'bg-selected font-medium text-fg'
                        : 'text-fg-secondary hover:bg-hover hover:text-fg',
                    )}
                  >
                    <section.icon
                      aria-hidden
                      className={cn('size-4 shrink-0', current ? 'text-icon-strong' : 'text-icon')}
                    />
                    {section.title}
                  </Link>
                </li>
              );
            })}
          </ul>
        </ScrollX>
      </nav>
      <div className="min-w-0">{children}</div>
    </div>
  );
}
