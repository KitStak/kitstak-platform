import type { Metadata } from 'next';
import Link from 'next/link';
import { notFound } from 'next/navigation';
import { Card, Eyebrow } from '@/components/ui';
import { ForbiddenPage } from '@/features/access/forbidden-page';
import { auditPath, auditReader, readHistory, type HistoryParams } from '@/server/audit-history';

export const metadata: Metadata = { title: 'Audit history' };
const labels = {
  core: 'Core',
  portal: 'Portal',
  crm: 'CRM',
  wms: 'WMS',
  projects: 'Projects',
  crew: 'Crew',
  ledger: 'Ledger',
  pulse: 'Pulse',
};
const date = new Intl.DateTimeFormat('en-US', {
  year: 'numeric',
  month: 'short',
  day: 'numeric',
  hour: '2-digit',
  minute: '2-digit',
  second: '2-digit',
  hourCycle: 'h23',
  timeZone: 'UTC',
});

export default async function AuditHistoryPage({ searchParams }: { searchParams: Promise<HistoryParams> }) {
  const history = await readHistory(await searchParams);
  // A mangled link of a person who may read it is a missing page, not a refusal.
  if (!history) return (await auditReader()) ? notFound() : <ForbiddenPage />;
  const { organization, sources, selected, page } = history;
  const latest = auditPath + '?source=' + selected;
  return (
    <div className="mx-auto flex w-full max-w-[880px] flex-col gap-5">
      <header>
        <Link href="/settings/organization" className="text-sm text-fg-secondary underline">
          Organization settings
        </Link>
        <h1 className="mt-3 text-2xl font-semibold tracking-[-0.02em] text-fg">Audit history</h1>
        <p className="mt-1 text-md text-fg-secondary">
          Review access and changes in {organization}. Choose a source to see its latest events.
        </p>
      </header>
      <nav aria-label="Audit source" className="flex flex-wrap gap-2">
        {sources.map((source) => (
          <Link
            key={source}
            href={auditPath + '?source=' + source}
            prefetch={false}
            aria-current={source === selected ? 'page' : undefined}
            className={
              'rounded-lg border px-3 py-1.5 text-sm font-medium ' +
              (source === selected
                ? 'border-inverse bg-inverse text-fg-inverse'
                : 'border-border-default text-fg hover:bg-hover')
            }
          >
            {labels[source]}
          </Link>
        ))}
      </nav>
      <Card className="p-5 sm:p-6">
        <div className="flex items-center justify-between gap-2">
          <Eyebrow>{labels[selected]} events</Eyebrow>
          <span className="text-sm text-fg-muted">Times in UTC</span>
        </div>
        {!page ? (
          <p role="alert" className="mt-4">
            History is unavailable. Try again later.
          </p>
        ) : !page.entries.length ? (
          <p className="mt-4 text-fg-secondary">No events to show.</p>
        ) : (
          <ol className="mt-2 divide-y divide-border-subtle">
            {page.entries.map(({ action, actor, at, fields }, index) => (
              <li className="grid gap-1 py-3 sm:grid-cols-[1fr_1fr_auto] sm:gap-4" key={index}>
                <div className="text-sm font-medium text-fg">
                  {action}
                  {fields && <p className="text-xs font-normal text-fg-muted">{fields}</p>}
                </div>
                <span className="break-words text-sm text-fg-secondary">{actor}</span>
                <time dateTime={at} className="text-sm tabular-nums text-fg-secondary">
                  {date.format(new Date(at))}
                </time>
              </li>
            ))}
          </ol>
        )}
      </Card>
      <nav className="flex justify-between text-sm" aria-label="Audit pages">
        <Link prefetch={false} href={latest} className="underline">
          Latest events
        </Link>
        {page?.nextCursor && (
          <Link
            prefetch={false}
            href={latest + '&before=' + encodeURIComponent(page.nextCursor)}
            className="underline"
          >
            Older events
          </Link>
        )}
      </nav>
    </div>
  );
}
