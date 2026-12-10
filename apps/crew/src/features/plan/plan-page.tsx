import 'server-only';
import { CalendarDays, Gauge, TrendingUp } from 'lucide-react';
import { Page, Panel } from '@/components/layout/page';
import { ButtonLink } from '@/components/crew/button-link';
import { Teach } from '@/components/crew/teach';
import { BlockedPage } from '@/features/people/blocked';
import { readPlanPage } from '@/server/domain/plan';
import { isDomainError } from '@/server/errors';
import { pageFor } from '@/server/page';
import { routes } from '@/lib/routes';
import { PlanView } from './plan-view';

/** `/plan` (docs/crew/SPEC.md 6.1): the next 14 days per site, the day's work, new work coming and plan against actual. */
export async function PlanPage({
  siteId,
  day,
}: {
  readonly siteId: string | null;
  readonly day: string | null;
}) {
  const { ctx, can, locked, access } = await pageFor(routes.plan());
  if (locked) return null;
  if (!can('plan:read')) return <BlockedPage title="Labor plan" role={access.role} />;
  let data;
  try {
    data = await readPlanPage(ctx, { siteId });
  } catch (error) {
    if (!isDomainError(error) || error.code !== 'NOT_FOUND') throw error;
    return (
      <Page title="Labor plan" width="narrow">
        <Panel>
          <Teach
            testId="plan-no-site"
            icon={CalendarDays}
            title="No site to plan yet"
            why="Add a site in Settings first. Each site has its own plan, shifts and target paces."
            actions={
              can('settings:manage') ? <ButtonLink href={routes.settings()}>Open Settings</ButtonLink> : null
            }
          />
        </Panel>
      </Page>
    );
  }
  return (
    <Page
      title="Labor plan"
      icon={<TrendingUp aria-hidden className="size-6 text-icon" />}
      subtitle="How many people each of the next 14 days needs, against how many are scheduled."
      width="full"
      actions={
        <span className="flex gap-2">
          <ButtonLink
            href={routes.planPaces()}
            variant="secondary"
            icon={<Gauge aria-hidden className="size-4" />}
            testId="plan-paces-link"
          >
            Target paces
          </ButtonLink>
          {can('schedule:read') ? (
            <ButtonLink href={routes.schedule(data.site.id)} variant="ghost">
              Schedule
            </ButtonLink>
          ) : null}
        </span>
      }
    >
      <PlanView key={data.site.id} data={data} day={day} />
    </Page>
  );
}
