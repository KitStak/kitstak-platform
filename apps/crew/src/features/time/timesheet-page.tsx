import 'server-only';
import { Clock3, Download, Wrench } from 'lucide-react';
import { Page } from '@/components/layout/page';
import { ButtonLink } from '@/components/crew/button-link';
import { BlockedPage } from '@/features/people/blocked';
import { readTimesheet } from '@/server/domain/approvals';
import { pageFor } from '@/server/page';
import { routes } from '@/lib/routes';
import { TimesheetView } from './timesheet-view';

export interface TimesheetQuery {
  readonly site: string | null;
  readonly week: string | null;
  readonly only: string | null;
  readonly agency: string | null;
}

/** `/time` (docs/crew/SPEC.md 6.1): timesheets for one site and week, then approve the week. */
export async function TimesheetPage({ query }: { readonly query: TimesheetQuery }) {
  const { ctx, can, locked, access } = await pageFor(
    routes.time(query.site ?? undefined, query.week ?? undefined),
  );
  if (locked) return null;
  if (!can('crew:read') || access.role === 'viewer') return <BlockedPage title="Time" role={access.role} />;
  const sheet = await readTimesheet(ctx, {
    siteId: query.site,
    week: query.week,
    only: query.only === 'fixes' || query.only === 'temps' ? query.only : null,
    agencyId: query.agency,
  });
  return (
    <Page
      title="Time"
      icon={<Clock3 aria-hidden className="size-6 text-icon" />}
      subtitle={
        access.role === 'lead'
          ? 'Your crew, one week at a time. Your supervisor fixes and approves.'
          : 'Time cards for one site and week. Fix what needs a fix, then approve the week.'
      }
      actions={
        <>
          {can('punch:edit') ? (
            <ButtonLink
              href={routes.timeFixes()}
              variant="secondary"
              icon={<Wrench aria-hidden className="size-4" />}
              testId="time-open-fixes"
            >
              Needs a fix
            </ButtonLink>
          ) : null}
          {can('export:payroll') ? (
            <ButtonLink
              href={routes.timeExport()}
              variant="secondary"
              icon={<Download aria-hidden className="size-4" />}
              testId="time-open-export"
            >
              Payroll export
            </ButtonLink>
          ) : null}
        </>
      }
    >
      <TimesheetView
        sheet={sheet}
        only={query.only === 'fixes' || query.only === 'temps' ? query.only : null}
        agency={query.agency}
      />
    </Page>
  );
}
