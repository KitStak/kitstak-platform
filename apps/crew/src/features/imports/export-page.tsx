import 'server-only';
import Link from 'next/link';
import { Download } from 'lucide-react';
import { Page, Panel } from '@/components/layout/page';
import { BlockedPage } from '@/features/people/blocked';
import { ExportEverythingLink } from './export-everything-link';
import { mayExportEverything } from '@/server/domain/export-everything';
import { personFormOptions } from '@/server/domain/people';
import { pageFor } from '@/server/page';
import { todayInZone } from '@/server/domain/_shared';
import { HoursExport, PeopleExport, SkillsExport } from './export-view';

const READY_ELSEWHERE = [
  {
    name: 'Time off balances',
    href: '/time-off?tab=balances',
    detail: 'Import, set and adjust them on Time off, Balances.',
  },
  { name: 'Attendance', href: '/attendance', detail: 'Download the CSV on Attendance, with your filters.' },
  {
    name: 'Labor plan',
    href: '/plan',
    detail: 'Plan inputs download with certifications and skills above. The plan itself is on Plan.',
  },
];

/** `/export` (docs/crew/SPEC.md 6.1): every stream in its template columns. People, hours, punches, certifications, skills and plan inputs. */
export async function ExportPage() {
  const { ctx, can, locked, access } = await pageFor('/export');
  if (locked) return null;
  if (!can('export:run')) return <BlockedPage title="Export" role={access.role} />;
  const [options, everything] = await Promise.all([personFormOptions(ctx), mayExportEverything(ctx)]);
  return (
    <Page
      title="Export"
      icon={<Download aria-hidden className="size-6 text-icon" />}
      subtitle="Download your Crew data as CSV files that open in Excel."
    >
      <div className="flex flex-col gap-4">
        <PeopleExport
          sites={options.sites}
          canSeePay={access.canSeePay}
          canSeePrivate={access.canSeePrivate}
        />
        <HoursExport sites={options.sites} canSeePay={access.canSeePay} today={todayInZone('UTC')} />
        <SkillsExport sites={options.sites} />
        <Panel title="More files">
          <ul className="grid gap-2 sm:grid-cols-3">
            {READY_ELSEWHERE.map((stream) => (
              <li key={stream.name} className="rounded-lg border border-border-subtle bg-panel p-3">
                <Link href={stream.href} className="text-sm font-medium text-fg-link hover:underline">
                  {stream.name}
                </Link>
                <p className="text-xs text-fg-muted">{stream.detail}</p>
              </li>
            ))}
          </ul>
        </Panel>
        {everything ? (
          <Panel title="Export everything">
            <p className="mb-3 text-sm text-fg-secondary">
              One ZIP with every Crew record of your workspace as CSV files: people, schedules, punches,
              hours, time off, certifications, skills, the labor plan and your setup, with a README that lists
              them. It also works while your plan is view only. Pay and private files are in it only when your
              role shows them.
            </p>
            <ExportEverythingLink
              href="/api/v1/export/everything.zip"
              icon={<Download aria-hidden className="size-4" />}
              className="inline-flex h-8 items-center gap-1.5 rounded-md bg-primary px-3 text-sm font-medium text-primary-fg hover:bg-primary-hover"
            >
              Export everything
            </ExportEverythingLink>
          </Panel>
        ) : null}
      </div>
    </Page>
  );
}
