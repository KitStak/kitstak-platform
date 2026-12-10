import 'server-only';
import { UserRound } from 'lucide-react';
import { Page, Panel } from '@/components/layout/page';
import { Teach } from '@/components/crew/teach';
import { getMyWork } from '@/server/domain/my-work';
import { pageFor } from '@/server/page';
import { readTimeCard } from '@/server/domain/time-card-view';
import { addDays } from '@/lib/dates';
import { MeView } from './me-view';
import { MyTimeOff } from './my-time-off';
import { readMyTimeOff } from '@/server/domain/time-off-reads';
import { myCalledOutShifts } from '@/server/domain/attendance';
import { MyTimeCard } from './my-time-card';
import { MyCerts } from './my-certs';
import { readMyCerts } from '@/server/domain/skills-reads';
import { readLinkMeOptions } from '@/server/domain/link-me';
import { LinkMe } from './link-me';
import { readAvailability } from '@/server/domain/availability';
import { AvailabilityEditor } from '@/features/people/availability-editor';

/** `/me` My work (docs/crew/SPEC.md 6.1), shifts, open shifts, requests and notices (Phase 2), my time card (Phase 3), my time off and I will miss my shift (Phase 5), my cards and skills (Phase 6). */
export async function MePage() {
  const { ctx, can, locked } = await pageFor('/me');
  if (locked) return null;
  if (!can('self')) {
    const linkMe = await readLinkMeOptions(ctx);
    return (
      <Page title="My work" width="narrow">
        <Panel>
          {linkMe.canLink ? (
            <Teach
              testId="me-not-linked"
              icon={UserRound}
              title="Your login is not linked to a person yet"
              why="My work shows your own shifts, time card and time off. You run people in Crew, so you can link your login yourself: pick your person, or add yourself."
              actions={<LinkMe options={linkMe} />}
            />
          ) : (
            <Teach
              testId="me-not-linked"
              icon={UserRound}
              title="Your login is not linked to a person yet"
              why="My work shows your own shifts and lets you pick up open ones. Ask your supervisor to link your login to your person in Crew."
            />
          )}
        </Panel>
      </Page>
    );
  }
  const work = await getMyWork(ctx);
  const thisWeek = await readTimeCard(ctx, work.person.id, work.today);
  const lastWeek = await readTimeCard(ctx, work.person.id, addDays(thisWeek.weekStart, -1));
  const timeOff = await readMyTimeOff(ctx);
  const certs = await readMyCerts(ctx);
  const calledOut = [...(await myCalledOutShifts(ctx.orgId, work.person.id))];
  const availability = await readAvailability(ctx, work.person.id);
  return (
    <Page
      title="My work"
      icon={<UserRound aria-hidden className="size-6 text-icon" />}
      subtitle={`${work.person.name}, ${work.person.number}, ${work.person.siteName}`}
    >
      <div className="flex flex-col gap-4">
        <MyTimeCard thisWeek={thisWeek} lastWeek={lastWeek} />
        <div className="grid gap-4 lg:grid-cols-2">
          <MyTimeOff data={timeOff} />
          <MyCerts data={certs} />
        </div>
        <MeView work={work} calledOut={calledOut} />
        <AvailabilityEditor personId={work.person.id} availability={availability} self today={work.today} />
      </div>
    </Page>
  );
}
