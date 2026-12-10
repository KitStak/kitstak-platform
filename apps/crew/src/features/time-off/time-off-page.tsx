import 'server-only';
import { Suspense } from 'react';
import { CalendarOff } from 'lucide-react';
import { Page } from '@/components/layout/page';
import { ButtonLink } from '@/components/crew/button-link';
import { BlockedPage } from '@/features/people/blocked';
import { readTimeOffPage } from '@/server/domain/time-off-reads';
import { pageFor } from '@/server/page';
import { routes } from '@/lib/routes';
import { TimeOffView } from './time-off-view';

/** `/time-off` (docs/crew/SPEC.md 6.1): requests waiting, who is out, balances and recent decisions. */
export async function TimeOffPage({
  siteId,
  from,
  tab,
}: {
  readonly siteId: string | null;
  readonly from: string | null;
  readonly tab: string | null;
}) {
  const { ctx, can, locked, access } = await pageFor(routes.timeOff());
  if (locked) return null;
  if (!can('timeoff:decide')) return <BlockedPage title="Time off" role={access.role} />;
  const data = await readTimeOffPage(ctx, { siteId, from });
  return (
    <Page
      title="Time off"
      icon={<CalendarOff aria-hidden className="size-6 text-icon" />}
      subtitle="Decide requests, see who is out and keep balances right. Approved time off goes to payroll."
      actions={
        <ButtonLink href={routes.schedule()} variant="secondary">
          Schedule
        </ButtonLink>
      }
    >
      <Suspense>
        <TimeOffView data={data} tab={tab} />
      </Suspense>
    </Page>
  );
}
