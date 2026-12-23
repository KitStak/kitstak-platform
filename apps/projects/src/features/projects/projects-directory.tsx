'use client';
/**
 * Projects directory (portfolio): every project you can see as cards or a sortable table,
 * grouped by space. Filter by status, health, space and stars; search by name or key; star,
 * archive / restore and delete (with undo) right from the card menu.
 */
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useMemo, useState, useSyncExternalStore, type ReactNode } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import {
  Archive,
  ArchiveRestore,
  ArrowDown,
  ArrowUp,
  BarChart3,
  ChevronDown,
  Copy,
  ExternalLink,
  LayoutGrid,
  List,
  MoreHorizontal,
  PanelRight,
  Plus,
  Search,
  Settings2,
  Star,
  Trash2,
  Users,
  X,
} from 'lucide-react';
import {
  Badge,
  Button,
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
  EmptyState,
  IconButton,
  Input,
  Select,
  ToggleGroup,
  Tooltip,
  cn,
  toast,
} from '@/components/ui';
import { DueDate, EntityIcon, PersonAvatar } from '@/components/pm';
import { Page } from '@/components/layout/page';
import { useProjectPanel } from '@/features/integrations/project-panel';
import { SampleProjectButton } from '@/features/onboarding/sample-project-button';
import {
  PROJECT_HEALTHS,
  PROJECT_HEALTH_LABELS,
  PROJECT_STATUSES,
  PROJECT_STATUS_LABELS,
  type ProjectHealth,
  type ProjectStatus,
} from '@/lib/constants';
import { useProjects, useSpaces } from '@/lib/hooks/use-data';
import { qk } from '@/lib/query-keys';
import { countOf, showsDirectoryToolbar } from '@/lib/noise';
import { routes } from '@/lib/routes';
import type { ProjectSummary, SpaceDTO } from '@/lib/types';
import {
  archiveProjectAction,
  deleteProjectAction,
  duplicateProjectAction,
  restoreProjectAction,
  starProjectAction,
} from '@/server/actions/projects';
import { useShell } from '@/features/shell/shell-context';
import { ProgressRing } from '@/features/dashboards/charts';
import { ProjectHealthBadge, healthMismatch } from './health';
import { healthProgressTone } from '@/lib/health';

export { HealthBadge } from './health';

type SortKey = 'name' | 'due' | 'progress' | 'health' | 'updated';
type Layout = 'cards' | 'table';

const HEALTH_ORDER: Readonly<Record<ProjectHealth, number>> = { off_track: 0, at_risk: 1, on_track: 2 };
const PREFS_KEY = 'ks-projects:directory';

interface DirectoryPrefs {
  readonly layout: Layout;
  readonly grouped: boolean;
  readonly sort: SortKey;
  readonly dir: 'asc' | 'desc';
}

const DEFAULT_PREFS: DirectoryPrefs = { layout: 'cards', grouped: true, sort: 'health', dir: 'asc' };

const PREFS_EVENT = 'ks-projects:directory-prefs';

function readRaw(): string | null {
  try {
    return window.localStorage.getItem(PREFS_KEY);
  } catch {
    return null;
  }
}

function subscribePrefs(callback: () => void): () => void {
  window.addEventListener(PREFS_EVENT, callback);
  window.addEventListener('storage', callback);
  return () => {
    window.removeEventListener(PREFS_EVENT, callback);
    window.removeEventListener('storage', callback);
  };
}

/** Layout / grouping / sort remembered per browser (server renders the defaults, then this kicks in). */
function useDirectoryPrefs(): [DirectoryPrefs, (patch: Partial<DirectoryPrefs>) => void] {
  const raw = useSyncExternalStore(subscribePrefs, readRaw, () => null);
  const prefs = useMemo<DirectoryPrefs>(() => {
    if (!raw) return DEFAULT_PREFS;
    try {
      return { ...DEFAULT_PREFS, ...(JSON.parse(raw) as Partial<DirectoryPrefs>) };
    } catch {
      return DEFAULT_PREFS;
    }
  }, [raw]);
  const setPrefs = (patch: Partial<DirectoryPrefs>) => {
    try {
      window.localStorage.setItem(PREFS_KEY, JSON.stringify({ ...prefs, ...patch }));
    } catch {
      // Private mode: the choice just isn't remembered.
    }
    window.dispatchEvent(new Event(PREFS_EVENT));
  };
  return [prefs, setPrefs];
}

function sortProjects(list: readonly ProjectSummary[], sort: SortKey, dir: 'asc' | 'desc'): ProjectSummary[] {
  const sign = dir === 'asc' ? 1 : -1;
  const compare = (a: ProjectSummary, b: ProjectSummary): number => {
    switch (sort) {
      case 'name':
        return a.name.localeCompare(b.name);
      case 'due':
        return (a.dueDate ?? '9999-12-31').localeCompare(b.dueDate ?? '9999-12-31');
      case 'progress':
        return a.progress.percent - b.progress.percent;
      case 'health':
        // Owner's health first, then projects whose numbers disagree with it, then the due date.
        return (
          HEALTH_ORDER[a.health] - HEALTH_ORDER[b.health] ||
          Number(healthMismatch(b)) - Number(healthMismatch(a)) ||
          (a.dueDate ?? '9999').localeCompare(b.dueDate ?? '9999')
        );
      case 'updated':
        return b.updatedAt.localeCompare(a.updatedAt);
    }
  };
  return [...list].sort((a, b) => sign * compare(a, b) || a.name.localeCompare(b.name));
}

const ringTone = healthProgressTone;

/** Star / archive / restore / delete with optimistic cache updates and undo toasts. */
function useProjectOps() {
  const queryClient = useQueryClient();
  const router = useRouter();
  const refresh = () => {
    void queryClient.invalidateQueries({ queryKey: qk.projects() });
    router.refresh();
  };
  const patchCaches = (projectId: string, patch: Partial<ProjectSummary>) => {
    queryClient.setQueriesData<ProjectSummary[]>({ queryKey: qk.projects() }, (old) =>
      Array.isArray(old) ? old.map((p) => (p.id === projectId ? { ...p, ...patch } : p)) : old,
    );
  };
  return {
    star: async (project: ProjectSummary) => {
      patchCaches(project.id, { starred: !project.starred });
      const result = await starProjectAction({ projectId: project.id, starred: !project.starred });
      if (!result.ok) {
        patchCaches(project.id, { starred: project.starred });
        toast.error("Couldn't update the star", result.error.message);
        return;
      }
      toast.success(project.starred ? `Removed ${project.name} from Starred` : `Starred ${project.name}`);
      refresh();
    },
    archive: async (project: ProjectSummary, archived: boolean) => {
      const result = await archiveProjectAction({ projectId: project.id, archived });
      if (!result.ok) {
        toast.error(
          archived ? "Couldn't archive the project" : "Couldn't restore the project",
          result.error.message,
        );
        return;
      }
      refresh();
      toast.undo(archived ? `Archived ${project.name}` : `Restored ${project.name}`, {
        onUndo: async () => {
          const undo = await archiveProjectAction({ projectId: project.id, archived: !archived });
          if (!undo.ok) throw new Error(undo.error.message);
          refresh();
        },
      });
    },
    remove: async (project: ProjectSummary) => {
      const result = await deleteProjectAction({ projectId: project.id });
      if (!result.ok) {
        toast.error("Couldn't delete the project", result.error.message);
        return;
      }
      refresh();
      toast.undo(`Deleted ${project.name}`, {
        onUndo: async () => {
          const undo = await restoreProjectAction({ projectId: project.id });
          if (!undo.ok) throw new Error(undo.error.message);
          refresh();
        },
      });
    },
    duplicate: async (project: ProjectSummary) => {
      const pending = toast.loading(`Copying ${project.name}…`);
      const result = await duplicateProjectAction({
        projectId: project.id,
        name: `${project.name} (copy)`,
        includeTasks: true,
      });
      toast.dismiss(pending);
      if (!result.ok) {
        toast.error("Couldn't copy the project", result.error.message);
        return;
      }
      refresh();
      toast.success(`Created ${result.data.name}`, 'Opening your copy now.');
      router.push(routes.project(result.data.key));
    },
  };
}

function ProjectMenu({
  project,
  ops,
  canCreate,
}: {
  readonly project: ProjectSummary;
  readonly ops: ReturnType<typeof useProjectOps>;
  readonly canCreate: boolean;
}) {
  const router = useRouter();
  const canEdit = project.role === 'owner' || project.role === 'editor';
  const details = useProjectPanel(project);
  return (
    <>
      {details.panel}
      <DropdownMenu>
        <DropdownMenuTrigger asChild>
          <IconButton
            label={`More actions for ${project.name}`}
            icon={<MoreHorizontal aria-hidden />}
            size="sm"
            data-testid="project-menu"
          />
        </DropdownMenuTrigger>
        <DropdownMenuContent align="end" className="w-52">
          <DropdownMenuItem
            icon={<ExternalLink aria-hidden />}
            onSelect={() => router.push(routes.project(project.key))}
          >
            Open project
          </DropdownMenuItem>
          <DropdownMenuItem
            icon={<PanelRight aria-hidden />}
            onSelect={details.show}
            data-testid="project-open-panel"
          >
            See details
          </DropdownMenuItem>
          <DropdownMenuItem
            icon={<BarChart3 aria-hidden />}
            onSelect={() => router.push(`${routes.dashboards()}?project=${project.key}`)}
          >
            See reports
          </DropdownMenuItem>
          <DropdownMenuItem icon={<Star aria-hidden />} onSelect={() => void ops.star(project)}>
            {project.starred ? 'Remove star' : 'Star project'}
          </DropdownMenuItem>
          {canCreate && !project.archivedAt ? (
            <DropdownMenuItem icon={<Copy aria-hidden />} onSelect={() => void ops.duplicate(project)}>
              Make a copy
            </DropdownMenuItem>
          ) : null}
          {canEdit ? (
            <>
              <DropdownMenuItem
                icon={<Settings2 aria-hidden />}
                onSelect={() => router.push(routes.projectTab(project.key, 'settings'))}
              >
                Project settings
              </DropdownMenuItem>
              <DropdownMenuSeparator />
              <DropdownMenuItem
                icon={project.archivedAt ? <ArchiveRestore aria-hidden /> : <Archive aria-hidden />}
                onSelect={() => void ops.archive(project, !project.archivedAt)}
              >
                {project.archivedAt ? 'Restore project' : 'Archive project'}
              </DropdownMenuItem>
            </>
          ) : null}
          {project.role === 'owner' ? (
            <DropdownMenuItem
              icon={<Trash2 aria-hidden />}
              variant="danger"
              onSelect={() => void ops.remove(project)}
            >
              Delete project
            </DropdownMenuItem>
          ) : null}
        </DropdownMenuContent>
      </DropdownMenu>
    </>
  );
}

function StarButton({
  project,
  ops,
}: {
  readonly project: ProjectSummary;
  readonly ops: ReturnType<typeof useProjectOps>;
}) {
  return (
    <IconButton
      label={project.starred ? `Remove star from ${project.name}` : `Star ${project.name}`}
      icon={<Star aria-hidden className={cn(project.starred && 'fill-warning text-warning')} />}
      size="sm"
      aria-pressed={project.starred}
      onClick={() => void ops.star(project)}
      className={cn(!project.starred && 'opacity-60 group-hover:opacity-100 focus-visible:opacity-100')}
    />
  );
}

function ProjectCard({
  project,
  space,
  ops,
  canCreate,
}: {
  readonly project: ProjectSummary;
  readonly space?: SpaceDTO;
  readonly ops: ReturnType<typeof useProjectOps>;
  readonly canCreate: boolean;
}) {
  return (
    <article
      data-testid="project-card"
      className={cn(
        'group relative flex flex-col gap-3 rounded-xl border border-border-subtle bg-panel p-4 shadow-xs',
        'transition-[border-color,box-shadow,transform] duration-[var(--duration-fast)] ease-out hover:-translate-y-px hover:border-border-default hover:shadow-sm motion-reduce:hover:translate-y-0',
        'focus-within:border-border-default',
        project.archivedAt && 'opacity-80',
      )}
    >
      <div className="flex items-start gap-3">
        <EntityIcon icon={project.icon} color={project.color} size={36} />
        <div className="min-w-0 flex-1">
          <h3 className="truncate text-base font-semibold text-fg">
            <Link
              href={routes.project(project.key)}
              className="outline-none after:absolute after:inset-0 after:rounded-xl after:content-[''] focus-visible:after:outline-2 focus-visible:after:outline-focus"
            >
              {project.name}
            </Link>
          </h3>
          <p className="truncate text-xs text-fg-muted">
            <span className="font-key">{project.key}</span>
            {space ? ` · ${space.name}` : ''} ·{' '}
            {project.archivedAt ? 'Archived' : PROJECT_STATUS_LABELS[project.status]}
          </p>
        </div>
        <div className="relative z-[1] -mt-1 -mr-1 flex items-center">
          <StarButton project={project} ops={ops} />
          <ProjectMenu project={project} ops={ops} canCreate={canCreate} />
        </div>
      </div>
      <div className="flex items-center gap-3">
        {project.progress.total > 0 ? (
          <Tooltip
            content={`${project.progress.done} of ${countOf(project.progress.total, 'task', 'tasks')} done`}
          >
            <span
              tabIndex={0}
              className="relative z-[1] inline-flex shrink-0 rounded-full outline-none focus-visible:outline-2 focus-visible:outline-focus"
            >
              <ProgressRing
                percent={project.progress.percent}
                size={48}
                strokeWidth={4.5}
                label={`${project.name} progress`}
                tone={ringTone(project.health)}
              />
            </span>
          </Tooltip>
        ) : null}
        <div className="min-w-0 flex-1">
          <div className="mb-1">
            <ProjectHealthBadge project={project} size="sm" />
          </div>
          {project.progress.total === 0 ? (
            <p className="truncate text-xs text-fg-secondary">No tasks yet</p>
          ) : null}
          {project.progress.overdue > 0 ? (
            <p className="truncate text-xs font-medium text-danger-text">
              {project.progress.overdue} overdue
            </p>
          ) : null}
        </div>
      </div>
      {project.healthNote ? (
        <p className="line-clamp-2 text-sm text-fg-secondary">{project.healthNote}</p>
      ) : null}
      <div className="mt-auto flex items-center justify-between gap-2 border-t border-border-subtle pt-3 text-xs">
        <span className="flex min-w-0 items-center gap-2">
          <PersonAvatar userId={project.ownerId} size="xs" showName />
          <Tooltip
            content={`${project.memberCount} ${project.memberCount === 1 ? 'person' : 'people'} on this project`}
          >
            <span
              tabIndex={0}
              className="relative z-[1] inline-flex shrink-0 items-center gap-1 rounded-sm text-fg-muted outline-none focus-visible:outline-2 focus-visible:outline-focus"
            >
              <Users aria-hidden className="size-3.5" />
              <span className="tabular-nums">{project.memberCount}</span>
            </span>
          </Tooltip>
        </span>
        {project.dueDate ? (
          <DueDate date={project.dueDate} done={project.status === 'completed'} />
        ) : (
          <span className="text-fg-muted">No due date</span>
        )}
      </div>
    </article>
  );
}

function SortHeader({
  label,
  sortKey,
  sort,
  dir,
  onSort,
  className,
}: {
  readonly label: string;
  readonly sortKey: SortKey;
  readonly sort: SortKey;
  readonly dir: 'asc' | 'desc';
  readonly onSort: (key: SortKey) => void;
  readonly className?: string;
}) {
  const active = sort === sortKey;
  return (
    <th
      scope="col"
      aria-sort={active ? (dir === 'asc' ? 'ascending' : 'descending') : 'none'}
      className={cn('px-3 py-2.5 font-medium', className)}
    >
      <button
        type="button"
        onClick={() => onSort(sortKey)}
        className="inline-flex items-center gap-1 rounded-sm outline-none hover:text-fg focus-visible:outline-2 focus-visible:outline-focus"
      >
        {label}
        {active ? (
          dir === 'asc' ? (
            <ArrowUp aria-hidden className="size-3" />
          ) : (
            <ArrowDown aria-hidden className="size-3" />
          )
        ) : null}
      </button>
    </th>
  );
}

function ProjectTable({
  projects,
  spaceById,
  ops,
  canCreate,
  sort,
  dir,
  onSort,
}: {
  readonly projects: readonly ProjectSummary[];
  readonly spaceById: ReadonlyMap<string, SpaceDTO>;
  readonly ops: ReturnType<typeof useProjectOps>;
  readonly canCreate: boolean;
  readonly sort: SortKey;
  readonly dir: 'asc' | 'desc';
  readonly onSort: (key: SortKey) => void;
}) {
  return (
    <div className="overflow-x-auto rounded-xl border border-border-subtle bg-panel shadow-xs">
      <table className="w-full min-w-[920px] text-sm" data-testid="projects-table">
        <thead className="border-b border-border-subtle bg-sunken/40 text-left text-xs text-fg-muted">
          <tr>
            <th scope="col" className="w-10 px-2 py-2.5">
              <span className="sr-only">Starred</span>
            </th>
            <SortHeader
              label="Project"
              sortKey="name"
              sort={sort}
              dir={dir}
              onSort={onSort}
              className="pl-1"
            />
            <th scope="col" className="px-3 py-2.5 font-medium">
              Status
            </th>
            <SortHeader label="Health" sortKey="health" sort={sort} dir={dir} onSort={onSort} />
            <SortHeader label="Progress" sortKey="progress" sort={sort} dir={dir} onSort={onSort} />
            <th scope="col" className="px-3 py-2.5 font-medium">
              Owner
            </th>
            <th scope="col" className="px-3 py-2.5 font-medium">
              People
            </th>
            <SortHeader label="Due" sortKey="due" sort={sort} dir={dir} onSort={onSort} />
            <th scope="col" className="w-10 px-2 py-2.5">
              <span className="sr-only">Actions</span>
            </th>
          </tr>
        </thead>
        <tbody>
          {projects.map((project) => {
            const space = project.spaceId ? spaceById.get(project.spaceId) : undefined;
            return (
              <tr
                key={project.id}
                className="group border-b border-border-subtle last:border-0 hover:bg-hover"
                data-testid="project-row"
              >
                <td className="px-2 py-2">
                  <StarButton project={project} ops={ops} />
                </td>
                <td className="py-2 pr-3 pl-1">
                  <Link
                    href={routes.project(project.key)}
                    className="flex min-w-0 items-center gap-2.5 rounded-sm outline-none focus-visible:outline-2 focus-visible:outline-focus"
                  >
                    <EntityIcon icon={project.icon} color={project.color} size={24} />
                    <span className="min-w-0">
                      <span className="block truncate font-medium text-fg group-hover:underline">
                        {project.name}
                      </span>
                      <span className="block truncate text-xs text-fg-muted">
                        <span className="font-key">{project.key}</span>
                        {space ? ` · ${space.name}` : ''}
                      </span>
                    </span>
                  </Link>
                </td>
                <td className="px-3 py-2 text-fg-secondary">
                  {project.archivedAt ? 'Archived' : PROJECT_STATUS_LABELS[project.status]}
                </td>
                <td className="px-3 py-2">
                  <ProjectHealthBadge project={project} size="sm" />
                </td>
                <td className="px-3 py-2">
                  <div className="flex items-center gap-2">
                    {project.progress.total > 0 ? (
                      <ProgressRing
                        percent={project.progress.percent}
                        size={28}
                        strokeWidth={3}
                        showLabel={false}
                        label={`${project.name} progress`}
                        tone={ringTone(project.health)}
                      />
                    ) : null}
                    <span className="text-xs text-fg-secondary tabular-nums">
                      {project.progress.total === 0
                        ? 'No tasks yet'
                        : `${project.progress.done} of ${project.progress.total}`}
                    </span>
                    {project.progress.overdue ? (
                      <Badge tone="danger">{project.progress.overdue} late</Badge>
                    ) : null}
                  </div>
                </td>
                <td className="px-3 py-2">
                  <PersonAvatar userId={project.ownerId} size="xs" showName />
                </td>
                <td className="px-3 py-2 text-fg-secondary tabular-nums">
                  <span className="inline-flex items-center gap-1">
                    <Users aria-hidden className="size-3.5 text-icon" />
                    {project.memberCount}
                  </span>
                </td>
                <td className="px-3 py-2">
                  {project.dueDate ? (
                    <DueDate date={project.dueDate} done={project.status === 'completed'} />
                  ) : (
                    <span className="text-xs text-fg-muted">None</span>
                  )}
                </td>
                <td className="px-2 py-2">
                  <ProjectMenu project={project} ops={ops} canCreate={canCreate} />
                </td>
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}

function SpaceSection({
  title,
  icon,
  count,
  children,
  defaultOpen = true,
  id,
}: {
  readonly title: string;
  readonly icon: ReactNode;
  readonly count: number;
  readonly children: ReactNode;
  readonly defaultOpen?: boolean;
  readonly id: string;
}) {
  const [open, setOpen] = useState(defaultOpen);
  return (
    <section aria-labelledby={`space-${id}`} className="flex flex-col gap-3" data-testid="space-group">
      <h2 id={`space-${id}`} className="flex items-center gap-2">
        <button
          type="button"
          onClick={() => setOpen(!open)}
          aria-expanded={open}
          className="-ml-1 inline-flex items-center gap-2 rounded-md px-1 py-0.5 text-sm font-semibold text-fg outline-none hover:bg-hover focus-visible:outline-2 focus-visible:outline-focus"
        >
          <ChevronDown
            aria-hidden
            className={cn(
              'size-4 text-icon transition-transform duration-[var(--duration-fast)]',
              !open && '-rotate-90',
            )}
          />
          {icon}
          {title}
          {/* Open, the section shows its projects; folded, the count stands in for them. */}
          {open ? null : (
            <span className="rounded-full bg-sunken px-1.5 text-xs font-medium text-fg-muted tabular-nums">
              {count}
            </span>
          )}
        </button>
      </h2>
      {open ? children : null}
    </section>
  );
}

/** `?customer=` deep link (Portal/CRM/WMS): only projects serving this shared customer. */
export interface CustomerFilter {
  readonly id: string;
  readonly name: string;
  readonly projectIds: readonly string[];
}

export function ProjectsDirectory({
  initialProjects,
  initialSpaces,
  spaceFilter,
  customerFilter,
  healthFilter,
}: {
  readonly initialProjects: ProjectSummary[];
  readonly initialSpaces: SpaceDTO[];
  readonly spaceFilter?: string;
  readonly customerFilter?: CustomerFilter;
  readonly healthFilter?: ProjectHealth;
}) {
  const { can } = useShell();
  const canCreate = can('project:create');
  const ops = useProjectOps();
  const [prefs, setPrefs] = useDirectoryPrefs();
  const [query, setQuery] = useState('');
  const [space, setSpace] = useState<string>(spaceFilter ?? 'all');
  const [status, setStatus] = useState<'all' | ProjectStatus>('all');
  const [health, setHealth] = useState<'all' | ProjectHealth>(healthFilter ?? 'all');
  const [customer, setCustomer] = useState<CustomerFilter | null>(customerFilter ?? null);
  const [customerProp, setCustomerProp] = useState(customerFilter);
  if (customerProp !== customerFilter) {
    setCustomerProp(customerFilter);
    setCustomer(customerFilter ?? null);
  }
  const customerIds = useMemo(() => (customer ? new Set(customer.projectIds) : null), [customer]);
  const [starredOnly, setStarredOnly] = useState(false);
  const [show, setShow] = useState<'active' | 'completed' | 'archived'>('active');
  const archived = show === 'archived';
  const active = useProjects({}, { initialData: initialProjects });
  // Also read while nothing is active, so a workspace with only archived projects keeps the switch to them.
  const noneActive = !(active.data ?? []).some(
    (p) => !p.archivedAt && !p.isTemplate && p.status !== 'completed',
  );
  const withArchived = useProjects({ archived: true }, { enabled: archived || noneActive });
  const archivedCount = (withArchived.data ?? []).filter((p) => p.archivedAt && !p.isTemplate).length;
  const spaces = useSpaces({ initialData: initialSpaces });
  const spaceById = useMemo(() => new Map((spaces.data ?? []).map((s) => [s.id, s])), [spaces.data]);

  // Follow the sidebar's space links (?space=…) when they change.
  const [spaceProp, setSpaceProp] = useState(spaceFilter);
  if (spaceProp !== spaceFilter) {
    setSpaceProp(spaceFilter);
    setSpace(spaceFilter ?? 'all');
  }

  const source = archived
    ? (withArchived.data ?? []).filter((p) => p.archivedAt)
    : (active.data ?? []).filter(
        (p) => !p.archivedAt && (show === 'completed' ? p.status === 'completed' : p.status !== 'completed'),
      );
  const loading = archived && withArchived.isPending;
  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    const list = source.filter(
      (p) =>
        !p.isTemplate &&
        (space === 'all' || (space === 'none' ? p.spaceId === null : p.spaceId === space)) &&
        (status === 'all' || p.status === status) &&
        (health === 'all' || p.health === health) &&
        (!customerIds || customerIds.has(p.id) || p.crmCustomerId === customer?.id) &&
        (!starredOnly || p.starred) &&
        (!q || p.name.toLowerCase().includes(q) || p.key.toLowerCase().includes(q)),
    );
    return sortProjects(list, prefs.sort, prefs.dir);
  }, [source, query, space, status, health, customerIds, customer?.id, starredOnly, prefs.sort, prefs.dir]);

  const groups = useMemo(() => {
    if (!prefs.grouped) return null;
    const bySpace = new Map<string, ProjectSummary[]>();
    for (const project of filtered) {
      const key = project.spaceId && spaceById.has(project.spaceId) ? project.spaceId : 'none';
      bySpace.set(key, [...(bySpace.get(key) ?? []), project]);
    }
    const ordered = (spaces.data ?? [])
      .filter((s) => bySpace.has(s.id))
      .map((s) => ({ id: s.id, space: s as SpaceDTO | null, projects: bySpace.get(s.id) ?? [] }));
    if (bySpace.has('none')) ordered.push({ id: 'none', space: null, projects: bySpace.get('none') ?? [] });
    return ordered;
  }, [filtered, prefs.grouped, spaceById, spaces.data]);

  const counts = useMemo(() => {
    const all = (active.data ?? []).filter((p) => !p.archivedAt && !p.isTemplate);
    const live = all.filter((p) => p.status !== 'completed');
    return {
      total: live.length,
      completed: all.length - live.length,
      atRisk: live.filter((p) => p.health === 'at_risk').length,
      offTrack: live.filter((p) => p.health === 'off_track').length,
      review: live.filter((p) => healthMismatch(p)).length,
      starred: live.filter((p) => p.starred).length,
    };
  }, [active.data]);

  const filtersOn =
    query.trim() !== '' ||
    space !== 'all' ||
    status !== 'all' ||
    health !== 'all' ||
    starredOnly ||
    customer !== null;
  const clearFilters = () => {
    setQuery('');
    setCustomer(null);
    setSpace('all');
    setStatus('all');
    setHealth('all');
    setStarredOnly(false);
  };
  // While the active list is empty, the empty state carries the primary button; the toolbar (with the
  // Active / Completed / Archived switch) stays as long as there is a project in any state.
  const activeEmpty = show === 'active' && !filtersOn && counts.total === 0;
  const hasToolbar = showsDirectoryToolbar({
    active: counts.total,
    completed: counts.completed,
    archived: archivedCount,
    inUse: show !== 'active' || filtersOn,
  });
  const onSort = (key: SortKey) =>
    setPrefs(prefs.sort === key ? { dir: prefs.dir === 'asc' ? 'desc' : 'asc' } : { sort: key, dir: 'asc' });

  const renderList = (list: readonly ProjectSummary[]) =>
    prefs.layout === 'cards' ? (
      <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 xl:grid-cols-3" data-testid="projects-grid">
        {list.map((project) => (
          <ProjectCard
            key={project.id}
            project={project}
            space={prefs.grouped ? undefined : project.spaceId ? spaceById.get(project.spaceId) : undefined}
            ops={ops}
            canCreate={canCreate}
          />
        ))}
      </div>
    ) : (
      <ProjectTable
        projects={list}
        spaceById={spaceById}
        ops={ops}
        canCreate={canCreate}
        sort={prefs.sort}
        dir={prefs.dir}
        onSort={onSort}
      />
    );

  return (
    <Page
      title="Projects"
      subtitle={
        // Only what the list does not say by itself: how many need help. The tabs carry the totals.
        counts.offTrack || counts.atRisk || counts.review ? (
          <span className="flex flex-wrap gap-x-2">
            {counts.offTrack ? <span className="text-danger-text">{counts.offTrack} off track</span> : null}
            {counts.atRisk ? <span className="text-warning-text">{counts.atRisk} at risk</span> : null}
            {counts.review ? (
              <span
                title="The owner's status and the numbers (time used vs tasks done) disagree. Look for the amber dot."
                data-testid="projects-review-count"
              >
                <span
                  aria-hidden
                  className="relative -top-px inline-block size-1.5 rounded-full bg-warning align-middle"
                />{' '}
                {counts.review} {counts.review === 1 ? 'needs' : 'need'} a status check
              </span>
            ) : null}
          </span>
        ) : undefined
      }
      actions={
        canCreate && !activeEmpty ? (
          <Link href={routes.newProject()}>
            <Button leadingIcon={<Plus aria-hidden />} data-testid="new-project">
              New project
            </Button>
          </Link>
        ) : undefined
      }
    >
      {hasToolbar ? (
        <>
          <div className="mb-3 flex flex-wrap items-center gap-2" data-testid="projects-filters">
            {customer ? (
              <span
                className="inline-flex h-8 items-center gap-1.5 rounded-md bg-selected pr-1 pl-2.5 text-sm font-medium text-fg"
                data-testid="customer-filter"
              >
                Client: {customer.name}
                <button
                  type="button"
                  onClick={() => setCustomer(null)}
                  aria-label={`Show projects for every client`}
                  className="inline-flex size-6 items-center justify-center rounded-sm hover:bg-hover"
                >
                  <X aria-hidden className="size-3.5" />
                </button>
              </span>
            ) : null}
            <Input
              value={query}
              onChange={(event) => setQuery(event.target.value)}
              onKeyDown={(event) => {
                if (event.key === 'Escape') setQuery('');
              }}
              placeholder="Find a project by name or key"
              leadingIcon={<Search aria-hidden />}
              aria-label="Find a project"
              containerClassName="w-full sm:w-64"
            />
            <Select
              aria-label="Space"
              value={space}
              onValueChange={setSpace}
              options={[
                { value: 'all', label: 'All spaces' },
                ...(spaces.data ?? []).map((s) => ({ value: s.id, label: s.name })),
                { value: 'none', label: 'Other projects' },
              ]}
              className="w-[calc(50%-4px)] sm:w-40"
            />
            <Select
              aria-label="Status"
              value={status}
              onValueChange={(value) => setStatus(value as 'all' | ProjectStatus)}
              options={[
                { value: 'all', label: 'Any status' },
                ...PROJECT_STATUSES.filter(
                  (s) =>
                    s !== 'archived' &&
                    (show === 'archived' || (show === 'completed' ? s === 'completed' : s !== 'completed')),
                ).map((s) => ({ value: s, label: PROJECT_STATUS_LABELS[s] })),
              ]}
              className="w-[calc(50%-4px)] sm:w-36"
            />
            <Select
              aria-label="Health"
              value={health}
              onValueChange={(value) => setHealth(value as 'all' | ProjectHealth)}
              options={[
                { value: 'all', label: 'Any health' },
                ...PROJECT_HEALTHS.map((h) => ({ value: h, label: PROJECT_HEALTH_LABELS[h] })),
              ]}
              className="w-[calc(50%-4px)] sm:w-36"
            />
            <Button
              variant={starredOnly ? 'secondary' : 'ghost'}
              size="md"
              aria-pressed={starredOnly}
              leadingIcon={<Star aria-hidden className={cn(starredOnly && 'fill-warning text-warning')} />}
              onClick={() => setStarredOnly(!starredOnly)}
              className="w-[calc(50%-4px)] sm:w-auto"
            >
              Starred{counts.starred ? ` (${counts.starred})` : ''}
            </Button>
            {filtersOn ? (
              <Button variant="ghost" onClick={clearFilters}>
                Clear filters
              </Button>
            ) : null}
          </div>
          <div className="mb-5 flex flex-wrap items-center gap-2" data-testid="projects-view-options">
            {/* The tabs say how many there are; a filter says how many match. */}
            <p className="mr-auto text-sm text-fg-muted" aria-live="polite">
              {loading
                ? 'Loading…'
                : filtersOn && filtered.length > 0
                  ? `${countOf(filtered.length, 'project', 'projects')} ${filtered.length === 1 ? 'matches' : 'match'}`
                  : ''}
            </p>
            <div className="flex flex-wrap items-center gap-2">
              <ToggleGroup
                label="Show"
                value={show}
                onValueChange={(value) => {
                  setShow(value);
                  setStatus('all');
                }}
                options={[
                  { value: 'active', label: `Active${counts.total ? ` (${counts.total})` : ''}` },
                  ...(counts.completed || show === 'completed'
                    ? [
                        {
                          value: 'completed' as const,
                          label: counts.completed ? `Completed (${counts.completed})` : 'Completed',
                        },
                      ]
                    : []),
                  { value: 'archived', label: 'Archived' },
                ]}
              />
              {(spaces.data ?? []).length > 0 ? (
                <ToggleGroup
                  label="Group"
                  value={prefs.grouped ? 'space' : 'none'}
                  onValueChange={(value) => setPrefs({ grouped: value === 'space' })}
                  options={[
                    { value: 'space', label: 'By space' },
                    { value: 'none', label: 'One list' },
                  ]}
                />
              ) : null}
              <ToggleGroup
                label="Layout"
                value={prefs.layout}
                onValueChange={(layout) => setPrefs({ layout })}
                className="ml-auto sm:ml-0"
                options={[
                  { value: 'cards', label: 'Cards', icon: <LayoutGrid aria-hidden />, iconOnly: true },
                  { value: 'table', label: 'Table', icon: <List aria-hidden />, iconOnly: true },
                ]}
              />
              {prefs.layout === 'cards' ? (
                <Select
                  aria-label="Sort by"
                  size="md"
                  value={prefs.sort}
                  onValueChange={(value) => setPrefs({ sort: value as SortKey, dir: 'asc' })}
                  options={[
                    { value: 'health', label: 'Needs attention first' },
                    { value: 'due', label: 'Due soonest' },
                    { value: 'progress', label: 'Least progress' },
                    { value: 'name', label: 'Name A to Z' },
                    { value: 'updated', label: 'Recently updated' },
                  ]}
                  className="w-44"
                />
              ) : null}
            </div>
          </div>
        </>
      ) : null}

      {loading ? (
        <div
          className="grid grid-cols-1 gap-4 sm:grid-cols-2 xl:grid-cols-3"
          aria-busy="true"
          aria-label="Loading projects"
        >
          {Array.from({ length: 3 }, (_, i) => (
            <div key={i} className="ks-skeleton h-[190px] rounded-xl" />
          ))}
        </div>
      ) : filtered.length === 0 ? (
        <EmptyState
          illustration={filtersOn ? 'search' : 'workspace'}
          title={
            archived
              ? filtersOn
                ? 'No archived projects match'
                : 'No archived projects'
              : show === 'completed'
                ? filtersOn
                  ? 'No completed projects match'
                  : 'No completed projects yet'
                : filtersOn
                  ? 'No projects match these filters'
                  : counts.completed
                    ? 'No active projects'
                    : 'No projects yet'
          }
          description={
            archived
              ? 'Archive a project from its menu. You can restore it any time.'
              : show === 'completed' && !filtersOn
                ? 'Projects set to Completed move here.'
                : filtersOn
                  ? 'Try a different search or clear the filters.'
                  : 'Start from a template or a blank project.'
          }
          actions={
            filtersOn ? (
              <Button variant="secondary" onClick={clearFilters}>
                Clear filters
              </Button>
            ) : canCreate && show === 'active' ? (
              <>
                <Link href={routes.newProject()}>
                  <Button leadingIcon={<Plus aria-hidden />} data-testid="new-project">
                    New project
                  </Button>
                </Link>
                {/* Studio onboarding: a practice project to explore with. */}
                <SampleProjectButton />
              </>
            ) : null
          }
        />
      ) : groups ? (
        <div className="flex flex-col gap-7">
          {groups.map((group) => (
            <SpaceSection
              key={group.id}
              id={group.id}
              title={group.space?.name ?? 'Other projects'}
              count={group.projects.length}
              icon={
                group.space ? (
                  <EntityIcon icon={group.space.icon} color={group.space.color} size={20} />
                ) : (
                  <EntityIcon icon="folder" color="gray" size={20} />
                )
              }
            >
              {renderList(group.projects)}
            </SpaceSection>
          ))}
        </div>
      ) : (
        renderList(filtered)
      )}
    </Page>
  );
}
