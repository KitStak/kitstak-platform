import 'server-only';
import { Suspense } from 'react';
import { ListChecks } from 'lucide-react';
import { Page } from '@/components/layout/page';
import { ButtonLink } from '@/components/crew/button-link';
import { BlockedPage } from '@/features/people/blocked';
import { readAttendance, type AttendanceFilters } from '@/server/domain/attendance';
import { pageFor } from '@/server/page';
import { routes } from '@/lib/routes';
import { AttendanceView } from './attendance-view';

/** `/attendance` (docs/crew/SPEC.md 6.1): events by site and date range with excuse, void, called out and CSV. */
export async function AttendancePage({ filters }: { readonly filters: AttendanceFilters }) {
  const { ctx, can, locked, access } = await pageFor(routes.attendance());
  if (locked) return null;
  if (!can('attendance:read')) return <BlockedPage title="Attendance" role={access.role} />;
  const data = await readAttendance(ctx, filters);
  return (
    <Page
      title="Attendance"
      icon={<ListChecks aria-hidden className="size-6 text-icon" />}
      subtitle="Late, early out, no call, no show and called out. Found from the time clock every night, so the record is fair and nobody types it."
      actions={<ButtonLink href={routes.today()} variant="secondary">Today</ButtonLink>}
    >
      <Suspense>
        <AttendanceView data={data} canExport={can('export:run')} />
      </Suspense>
    </Page>
  );
}
