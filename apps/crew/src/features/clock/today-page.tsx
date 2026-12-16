import 'server-only';
import { Suspense } from 'react';
import { Sun } from 'lucide-react';
import { Page } from '@/components/layout/page';
import { ButtonLink } from '@/components/crew/button-link';
import { BlockedPage } from '@/features/people/blocked';
import { readTodayBoard } from '@/server/domain/today-board';
import { pageFor } from '@/server/page';
import { routes } from '@/lib/routes';
import { TodayView } from './today-view';

/** `/today` (docs/crew/SPEC.md 6.1): the daily board per site, refreshed every 30 seconds. */
export async function TodayPage() {
  const { ctx, can, locked, access } = await pageFor('/today');
  if (locked) return null;
  if (!can('crew:read')) return <BlockedPage title="Today" role={access.role} />;
  const sites = await readTodayBoard(ctx);
  const canOpenCards = access.role === 'lead' || can('hours:approve') || can('punch:edit');
  return (
    <Page
      title="Today"
      icon={<Sun aria-hidden className="size-6 text-icon" />}
      subtitle={
        access.role === 'lead'
          ? 'Your crew on the floor right now.'
          : 'Who is on the floor right now, by area. It refreshes on its own.'
      }
      actions={
        can('schedule:read') ? (
          <ButtonLink href={routes.schedule()} variant="secondary">
            Schedule
          </ButtonLink>
        ) : null
      }
    >
      <Suspense>
        <TodayView sites={sites} canOpenCards={canOpenCards} canMakeKiosk={can('kiosk:manage')} />
      </Suspense>
    </Page>
  );
}
