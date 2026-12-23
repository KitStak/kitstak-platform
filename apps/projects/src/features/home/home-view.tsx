'use client';
/**
 * Home: a friendly greeting, the numbers nothing else on the page shows (my open tasks, done this
 * week), the getting-started checklist for new people, your Today / Overdue / This week lists with
 * one-click complete, and a rail with the inbox and goals. Built on the shared dashboard frame
 * (`@kitstak/ui/dashboard`, docs/design/UI-CLEANUP.md): every number and row is a link.
 */
import { useRouter } from 'next/navigation';
import { useMemo, useState } from 'react';
import { FolderPlus, PartyPopper } from 'lucide-react';
import {
  Count,
  DashColumns,
  DashSection,
  DashboardFrame,
  DashboardHeader,
  EmptyNote,
  Pill,
  StatRow,
  StatTile,
  type DashAction,
} from '@kitstak/ui/dashboard';
import { Button, Tabs, TabsList, TabsTrigger, cn } from '@/components/ui';
import { TaskRow } from '@/components/pm';
import type { InboxPage } from '@/lib/hooks/use-data';
import { useGoals, useMyTasks, useNotifications, useProjects } from '@/lib/hooks/use-data';
import { todayIso } from '@/lib/dates';
import { countOf } from '@/lib/noise';
import { routes } from '@/lib/routes';
import type { GoalDTO, ProjectSummary, TaskSummary } from '@/lib/types';
import { useShell } from '@/features/shell/shell-context';
import { useQuickAddPlaces } from '@/features/shell/quick-add-doors';
import { useShellStore } from '@/features/shell/store';
import { CustomersCard } from './customers-card';
import { ProgramsTodayCard } from './programs-today-card';
import { GettingStartedCard } from './getting-started';
import { GoalsSnapshot, InboxPreview, RecentProjects } from './home-rail';
import { useGreeting, useTodayLabel } from '@kitstak/ui/text';
import { homeBuckets, homeStats } from './home-model';

type Bucket = 'today' | 'overdue' | 'week';

const BUCKET_LABEL: Readonly<Record<Bucket, string>> = {
  today: 'Today',
  overdue: 'Overdue',
  week: 'This week',
};

/** The My work filter that shows the same tasks as each Home tab. */
const BUCKET_WHEN = { today: 'today', overdue: 'overdue', week: 'upcoming' } as const;

/** How many tasks a tab lists before "All N in My work" takes over. */
const LIST_LIMIT = 12;

export function HomeView({
  initialTasks,
  initialProjects,
  initialInbox,
  initialGoals,
  createdTaskCount,
  gettingStartedDismissed,
  forceGettingStarted,
  timeZone = null,
}: {
  readonly initialTasks: TaskSummary[];
  readonly initialProjects: ProjectSummary[];
  readonly initialInbox: InboxPage;
  readonly initialGoals: GoalDTO[];
  readonly createdTaskCount: number;
  readonly gettingStartedDismissed: boolean;
  readonly forceGettingStarted: boolean;
  /** The IANA time zone saved on the account; the browser's zone when null (F-69). */
  readonly timeZone?: string | null;
}) {
  const router = useRouter();
  const { user, org, can } = useShell();
  const openQuickAdd = useShellStore((state) => state.openQuickAdd);
  const canAddTask = useQuickAddPlaces().task;
  const tasks = useMyTasks('assigned', undefined, { initialData: initialTasks });
  const projects = useProjects({}, { initialData: initialProjects });
  const inbox = useNotifications('unread', { initialData: initialInbox });
  const goals = useGoals({ initialData: initialGoals });
  const [sessionStart] = useState(() => new Date(Date.now() - 1000).toISOString());
  const today = todayIso();
  const firstName = user.name.trim().split(/\s+/)[0] || 'there';
  const greeting = useGreeting();
  // Decided in the browser only, never by the UTC server (F-69).
  const dateLine = useTodayLabel(timeZone);
  const list = useMemo(() => tasks.data ?? [], [tasks.data]);

  // Tasks you finish while looking at Home stay in place (struck through) until you leave.
  const keepDone = useMemo(
    () =>
      new Set(
        list
          .filter((t) => t.statusCategory === 'done' && t.completedAt && t.completedAt >= sessionStart)
          .map((t) => t.id),
      ),
    [list, sessionStart],
  );
  const buckets = useMemo(() => homeBuckets(list, today, keepDone), [list, today, keepDone]);
  const stats = useMemo(() => homeStats(list, today), [list, today]);
  // Same rule as Dashboards: the big number counts tasks; subtasks are listed beside it.
  const openSubtasks = useMemo(
    () =>
      homeStats(
        list.filter((task) => task.parentTaskId !== null),
        today,
      ).open,
    [list, today],
  );
  const projectNames = useMemo(
    () => new Map((projects.data ?? []).map((p) => [p.id, p.name])),
    [projects.data],
  );
  const [bucketChoice, setBucket] = useState<Bucket | null>(null);
  const bucket: Bucket =
    bucketChoice ?? (buckets.today.length ? 'today' : buckets.overdue.length ? 'overdue' : 'week');
  const shown = buckets[bucket];
  const allDoneToday =
    bucket === 'today' && buckets.today.length > 0 && buckets.today.every((t) => keepDone.has(t.id));
  // Tabs with nothing in them are not drawn, and a strip of one tab becomes the section's description.
  const tabs = (['today', 'overdue', 'week'] as const)
    .map((value) => ({ value, count: buckets[value].length }))
    .filter((tab) => tab.count > 0 || tab.value === bucket);
  const myOpenTasks = stats.open - openSubtasks;
  const hasStats = myOpenTasks > 0 || stats.doneThisWeek > 0;
  const listAction: DashAction = {
    label: shown.length > LIST_LIMIT ? `All ${shown.length} in My work` : 'Open My work',
    href: routes.myWork(BUCKET_WHEN[bucket]),
  };

  return (
    <div className="mx-auto w-full max-w-[1240px] px-4 py-6 sm:px-6" data-testid="home">
      <DashboardFrame app="projects">
        <DashboardHeader
          eyebrow={
            <span data-testid="home-date-line">{dateLine ? `${dateLine} · ${org.name}` : org.name}</span>
          }
          title={
            <span
              className={cn('transition-opacity', greeting ? 'opacity-100' : 'opacity-0')}
              data-testid="home-greeting"
            >
              {greeting ?? 'Good morning'}, {firstName}
            </span>
          }
          actions={
            can('project:create') ? (
              <Button
                variant="secondary"
                leadingIcon={<FolderPlus aria-hidden />}
                // In view only this press opens the "view only" dialog instead (see ViewOnlyGuard).
                data-plan-write
                onClick={() => router.push(routes.newProject())}
              >
                New project
              </Button>
            ) : undefined
          }
        />

        {hasStats ? (
          <StatRow label="Your numbers" data-testid="home-stats">
            {myOpenTasks > 0 ? (
              <StatTile
                label="My open tasks"
                value={myOpenTasks}
                caption={openSubtasks ? `Plus ${countOf(openSubtasks, 'subtask', 'subtasks')}` : undefined}
                href={routes.myWork()}
                help="Open tasks assigned to you. Subtasks are counted on their own."
                data-testid="home-stat"
              />
            ) : null}
            {stats.doneThisWeek > 0 ? (
              <StatTile
                label="Done by me this week"
                value={stats.doneThisWeek}
                href={routes.myWork('done')}
                data-testid="home-stat"
              />
            ) : null}
          </StatRow>
        ) : null}

        <GettingStartedCard
          projectCount={(projects.data ?? []).length}
          createdTaskCount={createdTaskCount}
          tasks={list}
          dismissed={gettingStartedDismissed}
          force={forceGettingStarted}
        />

        <DashColumns
          main={
            <>
              <DashSection
                title="My tasks"
                description={tabs.length === 1 && shown.length > 0 ? BUCKET_LABEL[bucket] : undefined}
                action={listAction}
                flush
                data-testid="home-my-tasks"
                aside={
                  tabs.length > 1 ? (
                    <Tabs value={bucket} onValueChange={(value) => setBucket(value as Bucket)}>
                      <TabsList aria-label="When it’s due" className="gap-5 border-b-0">
                        {tabs.map((tab) => (
                          <TabsTrigger
                            key={tab.value}
                            value={tab.value}
                            data-testid={`home-tab-${tab.value}`}
                          >
                            {BUCKET_LABEL[tab.value]}{' '}
                            <Count
                              value={tab.count}
                              tone={tab.value === 'overdue' ? 'critical' : undefined}
                              label="tasks"
                            />
                          </TabsTrigger>
                        ))}
                      </TabsList>
                    </Tabs>
                  ) : undefined
                }
              >
                {list.length === 0 ? (
                  <EmptyNote
                    action={canAddTask ? { label: 'New task', onClick: () => openQuickAdd() } : null}
                  >
                    {canAddTask
                      ? 'Nothing is assigned to you yet. Add a task, or find work in a project.'
                      : 'Nothing is assigned to you yet. Work a teammate gives you shows up here.'}
                  </EmptyNote>
                ) : shown.length === 0 ? (
                  <BucketEmpty bucket={bucket} />
                ) : (
                  <div className="p-2">
                    {allDoneToday ? (
                      <p className="flex items-center px-2 pt-1 pb-2" role="status">
                        <Pill tone="positive" icon={<PartyPopper />}>
                          Everything due today is done. Great work!
                        </Pill>
                      </p>
                    ) : null}
                    <div className="flex flex-col" data-testid={`home-list-${bucket}`}>
                      {shown.slice(0, LIST_LIMIT).map((task) => (
                        <TaskRow key={task.id} task={task} projectName={projectNames.get(task.projectId)} />
                      ))}
                    </div>
                  </div>
                )}
              </DashSection>
              <ProgramsTodayCard />
              <CustomersCard />
              <RecentProjects projects={projects.data ?? []} />
            </>
          }
          rail={
            <>
              <InboxPreview items={inbox.data?.items ?? []} />
              <GoalsSnapshot goals={goals.data ?? []} />
            </>
          }
        />
      </DashboardFrame>
    </div>
  );
}

const BUCKET_EMPTY: Readonly<Record<Bucket, { readonly text: string; readonly action: DashAction }>> = {
  today: {
    text: 'Nothing is due today. Plan something for today, or pull in work that is coming up.',
    action: { label: 'See the next 7 days', href: routes.myWork('upcoming') },
  },
  overdue: {
    text: 'Nothing is overdue. You’re on top of things.',
    action: { label: 'See what is due today', href: routes.myWork('today') },
  },
  week: {
    text: 'Nothing is due in the next 7 days. Tasks with a due date this week show up here.',
    action: { label: 'See all your work', href: routes.myWork() },
  },
};

function BucketEmpty({ bucket }: { readonly bucket: Bucket }) {
  const copy = BUCKET_EMPTY[bucket];
  return <EmptyNote action={copy.action}>{copy.text}</EmptyNote>;
}
