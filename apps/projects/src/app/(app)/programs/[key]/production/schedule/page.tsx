import type { Metadata } from 'next';
import { SchedulePage } from '@/features/programs/production/schedule-page';
import { listSchedules } from '@/server/domain/programs';
import { getProductionPlan } from '@/server/domain/programs/plan-view';
import { SCHEDULE_VIEWS, type ScheduleView } from '@/lib/production-plan';
import { pageContext } from '@/server/page';
import { routes } from '@/lib/routes';

export const metadata: Metadata = { title: 'Production schedule' };

type Props = {
  readonly params: Promise<{ key: string }>;
  readonly searchParams: Promise<Record<string, string | string[] | undefined>>;
};

/** Production > Schedule: the day plan as a calendar, timeline or table, and the repeating builds. */
export default async function Page({ params, searchParams }: Props) {
  const key = decodeURIComponent((await params).key).toUpperCase();
  const asked = (await searchParams).view;
  const view: ScheduleView = SCHEDULE_VIEWS.some((v) => v.id === asked)
    ? (asked as ScheduleView)
    : 'calendar';
  const { ctx } = await pageContext(routes.production(key, 'schedule'));
  const [plan, schedules] = await Promise.all([
    getProductionPlan(ctx, key, { view }),
    listSchedules(ctx, key),
  ]);
  return <SchedulePage initialPlan={plan} initialView={view} initialSchedules={schedules} />;
}
