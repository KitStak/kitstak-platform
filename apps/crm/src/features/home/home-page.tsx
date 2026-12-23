'use client';
/**
 * Org home on the shared dashboard frame (docs/design/UI-CLEANUP.md): greeting header with
 * Import and New board, the Getting started guide, recently visited cards, then work (my work
 * due this week, the updates feed) with a rail of inbox, favorites and templates.
 * One aggregate request (`/shell/home`) feeds the main column.
 */
import { Suspense, useEffect, useMemo, useState } from 'react';
import { useRouter } from 'next/navigation';
import { Plus, Upload } from 'lucide-react';
import { DashColumns, DashboardFrame, DashboardHeader } from '@kitstak/ui/dashboard';
import { useGreeting, useTodayLabel } from '@kitstak/ui/text';
import { Button, Tooltip, cn } from '@/components/ui';
import { useShellHome, useWorkspaces } from '@/features/shell/api';
import { useCan, useOrg } from '@/features/shell/org-context';
import { useHydrated } from '@/lib/hooks';
import { routes } from '@/features/shell/routes';
import { startRouteProgress } from '@/features/shell/route-progress';
import { useShellStore } from '@/features/shell/store';
import { weekWindow } from '@/server/services/shell-home-model';
import { useOpenWizard } from '@/features/wizards/use-open-wizard';
import { ASK_ADMIN_FOR_WORKSPACE, newBoardMode, showWorkSection } from './format';
import { FavoritesCard, InboxPreview, TemplatesRail, useRailCards } from './home-rail';
import { MyWorkSection, RecentSection, UpdatesSection } from './home-sections';
import { SetupGuideCard } from './setup-guide-card';

/** The workspace Home acts in, and whether the list has answered (null then means there is none). */
function useActiveWorkspace(): { readonly workspaceId: string | null; readonly loaded: boolean } {
  const { org } = useOrg();
  const workspaces = useWorkspaces(org.id);
  const stored = useShellStore((state) => state.activeWorkspaceByOrg[org.id]);
  const list = workspaces.data ?? [];
  return {
    workspaceId: list.find((workspace) => workspace.id === stored)?.id ?? list[0]?.id ?? null,
    loaded: workspaces.isSuccess,
  };
}

function QuickActions({
  workspaceId,
  workspacesLoaded,
}: {
  readonly workspaceId: string | null;
  readonly workspacesLoaded: boolean;
}) {
  const router = useRouter();
  const { org } = useOrg();
  const requestCreate = useShellStore((state) => state.requestCreate);
  const canCreate = useCan('board:create');
  const canImport = useCan('data:import');
  const openers = useOpenWizard();
  // With no workspace the button never waits for one that is not coming (T-26).
  const mode = newBoardMode({
    workspaceId,
    workspacesLoaded,
    canCreateWorkspace: useCan('workspace:write'),
  });
  // Enabled while workspaces load: a click is queued and opens the dialog once one is known.
  const [pendingCreate, setPendingCreate] = useState(false);
  useEffect(() => {
    if (!pendingCreate || mode === 'wait') return;
    const timer = setTimeout(() => {
      // The list answered: open the dialog, or drop the queued click when there is no workspace.
      setPendingCreate(false);
      if (workspaceId) requestCreate({ kind: 'board', workspaceId });
    }, 0);
    return () => clearTimeout(timer);
  }, [pendingCreate, mode, workspaceId, requestCreate]);
  const newBoard = (
    <Button
      leadingIcon={<Plus aria-hidden />}
      data-testid="home-new-board"
      // In view only this press opens the "view only" dialog instead (see ViewOnlyGuard).
      data-plan-write
      loading={pendingCreate && mode === 'wait'}
      disabled={mode === 'ask_admin'}
      onClick={() => {
        if (workspaceId) requestCreate({ kind: 'board', workspaceId });
        else if (mode === 'create_workspace') openers.workspace();
        else setPendingCreate(true);
      }}
    >
      New board
    </Button>
  );
  return (
    <div className="flex flex-wrap items-center gap-2" data-testid="home-quick-actions">
      {canImport ? (
        <Button
          variant="secondary"
          leadingIcon={<Upload aria-hidden />}
          // In view only this press opens the "view only" dialog instead (see ViewOnlyGuard).
          data-plan-write
          onClick={() => {
            startRouteProgress();
            router.push(routes.importData(org.slug));
          }}
        >
          Import
        </Button>
      ) : null}
      {!canCreate ? null : mode === 'ask_admin' ? (
        // A disabled button swallows pointer events; the focusable wrapper keeps the reason
        // reachable by mouse and keyboard.
        <Tooltip content={ASK_ADMIN_FOR_WORKSPACE}>
          <span
            tabIndex={0}
            className="inline-flex rounded-md outline-none focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-focus"
          >
            {newBoard}
          </span>
        </Tooltip>
      ) : (
        newBoard
      )}
    </div>
  );
}

export function HomePage() {
  const { user, org, role } = useOrg();
  const window = useMemo(() => weekWindow(new Date()), []);
  const home = useShellHome(org.id, window);
  const { workspaceId, loaded: workspacesLoaded } = useActiveWorkspace();
  const firstName = user.name.split(' ')[0] ?? user.name;
  const greeting = useGreeting();
  // Decided in the browser only, in the account's saved zone or the browser's (F-69): the server is UTC.
  const dateLine = useTodayLabel(user.timeZone);
  // Loading until this page is live, so the first browser pass matches the server's placeholders.
  const hydrated = useHydrated();
  const loading = !hydrated || home.isPending;
  const rail = useRailCards();

  return (
    <div className="mx-auto w-full max-w-[1680px] px-4 py-6 sm:px-8 sm:py-8" data-testid="home-page">
      <DashboardFrame app="crm">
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
          actions={<QuickActions workspaceId={workspaceId} workspacesLoaded={workspacesLoaded} />}
        />

        {role === 'guest' ? (
          // A guest sets nothing up: no "Getting started" steps they cannot do (billing review round 5).
          <p
            className="rounded-xl border border-border-subtle bg-panel px-4 py-3 text-sm text-fg-secondary"
            data-testid="home-guest-note"
          >
            You are a guest. You see what your team adds you to.
          </p>
        ) : (
          // Suspense: the card reads ?guide=open (useSearchParams).
          <Suspense fallback={null}>
            <SetupGuideCard workspaceId={workspaceId} />
          </Suspense>
        )}

        <RecentSection
          recents={home.data?.recents ?? []}
          loading={loading}
          error={home.isError}
          onRetry={() => void home.refetch()}
        />

        <DashColumns
          main={
            <>
              {showWorkSection({
                loading,
                error: home.isError,
                workCount: home.data?.work.length ?? 0,
                updateCount: home.data?.updates.length ?? 0,
              }) ? (
                <MyWorkSection
                  work={home.data?.work ?? []}
                  today={window.today}
                  loading={loading}
                  error={home.isError}
                  onRetry={() => void home.refetch()}
                />
              ) : null}
              <UpdatesSection
                updates={home.data?.updates ?? []}
                loading={loading}
                error={home.isError}
                onRetry={() => void home.refetch()}
              />
            </>
          }
          rail={
            rail.inbox || rail.favorites || rail.templates ? (
              <aside
                aria-label="Inbox, favorites and templates"
                className="flex min-w-0 flex-col gap-[var(--dash-gap)]"
              >
                {rail.inbox ? <InboxPreview /> : null}
                {rail.favorites ? <FavoritesCard /> : null}
                {rail.templates ? <TemplatesRail workspaceId={workspaceId} /> : null}
              </aside>
            ) : undefined
          }
        />
      </DashboardFrame>
    </div>
  );
}
