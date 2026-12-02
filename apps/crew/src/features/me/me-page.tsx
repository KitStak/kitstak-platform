import 'server-only';
import { UserRound } from 'lucide-react';
import { Page, Panel } from '@/components/layout/page';
import { Teach } from '@/components/crew/teach';
import { getMyWork } from '@/server/domain/my-work';
import { pageFor } from '@/server/page';
import { readTimeCard } from '@/server/domain/time-card-view';
import { addDays } from '@/lib/dates';
import { MeView } from './me-view';
import { MyTimeCard } from './my-time-card';

/** `/me` My work (docs/crew/SPEC.md 6.1), shifts, open shifts, requests and notices (Phase 2), and my time card (Phase 3). */
export async function MePage() {
  const { ctx, can, locked } = await pageFor('/me');
  if (locked) return null;
  if (!can('self')) {
    return (
      <Page title="My work" width="narrow">
        <Panel>
          <Teach testId="me-not-linked" icon={UserRound} title="Your login is not linked to a person yet" why="My work shows your own shifts and lets you pick up open ones. Ask your supervisor to link your login to your person in Crew." />
        </Panel>
      </Page>
    );
  }
  const work = await getMyWork(ctx);
  const thisWeek = await readTimeCard(ctx, work.person.id, work.today);
  const lastWeek = await readTimeCard(ctx, work.person.id, addDays(thisWeek.weekStart, -1));
  return (
    <Page title="My work" icon={<UserRound aria-hidden className="size-6 text-icon" />} subtitle={`${work.person.name}, ${work.person.number}, ${work.person.siteName}`}>
      <div className="flex flex-col gap-4">
        <MyTimeCard thisWeek={thisWeek} lastWeek={lastWeek} />
        <MeView work={work} />
      </div>
    </Page>
  );
}
