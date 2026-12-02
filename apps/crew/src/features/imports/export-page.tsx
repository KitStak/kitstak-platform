import 'server-only';
import Link from 'next/link';
import { Download } from 'lucide-react';
import { Page, Panel } from '@/components/layout/page';
import { BlockedPage } from '@/features/people/blocked';
import { personFormOptions } from '@/server/domain/people';
import { pageFor } from '@/server/page';
import { arrivesIn } from '@/lib/pages';
import { todayInZone } from '@/server/domain/_shared';
import { HoursExport, PeopleExport, SkillsExport } from './export-view';

const READY_ELSEWHERE = [
  { name: 'Time off balances', href: '/time-off?tab=balances', detail: 'Import, set and adjust them on Time off, Balances.' },
  { name: 'Attendance', href: '/attendance', detail: 'Download the CSV on Attendance, with your filters.' },
];

const LATER = [{ name: 'Plan inputs', phase: 7 as const }];

/** `/export` (docs/crew/SPEC.md 6.1): every stream in its template columns. People, hours, punches, certifications and skills work now. */
export async function ExportPage() {
  const { ctx, can, locked, access } = await pageFor('/export');
  if (locked) return null;
  if (!can('export:run')) return <BlockedPage title="Export" role={access.role} />;
  const options = await personFormOptions(ctx);
  return (
    <Page title="Export" icon={<Download aria-hidden className="size-6 text-icon" />} subtitle="Download your Crew data as CSV files that open in Excel.">
      <div className="flex flex-col gap-4">
        <PeopleExport sites={options.sites} canSeePay={access.canSeePay} canSeePrivate={access.canSeePrivate} />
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
            {LATER.map((stream) => (
              <li key={stream.name} className="rounded-lg border border-border-subtle bg-sunken p-3">
                <p className="text-sm font-medium text-fg">{stream.name}</p>
                <p className="text-xs text-fg-muted">{arrivesIn(stream.phase)}</p>
              </li>
            ))}
          </ul>
        </Panel>
      </div>
    </Page>
  );
}
