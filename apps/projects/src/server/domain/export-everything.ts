/**
 * "Export everything" (T-26, compliance row LIFE-04): every business record of the organization in
 * Projects as one ZIP of CSV files, so a customer can take their work out before Projects leaves
 * the plan and while it is view only.
 *
 * Who: an org owner or admin who can already see every project, private ones included, and money on
 * every program. The export never shows more than the app shows that person: each file is read
 * through the same visibility rules the pages use (`visibleProjectsWhere`, `visibleSpaces`,
 * `visibleGoalsWhere`, `visibleDashboards`, `visibleActivity`).
 *
 * Not in the export: uploaded file contents (their names and sizes are), storage addresses of
 * files, public form link tokens, notifications, favorites, recently opened items, personal
 * preferences, other people's personal views and drafts, and the internal job tables.
 */
import 'server-only';
import { and, asc, eq, getTableColumns, inArray, isNull, or, sql, type SQL } from 'drizzle-orm';
import type { PgColumn, PgTable } from 'drizzle-orm/pg-core';
import { implicitProjectReach, projectFieldVisible } from '@kitstak/pm-bridge/permissions';
import { CRM_RECORD_NAME } from '@kitstak/db/crm-viewer';
import { member, organization, user } from '@kitstak/db/schema';
import { db } from '@/server/db';
import * as pm from '@/server/db/schema';
import { forbidden } from '@/server/errors';
import { EXPORT_ERROR_LINES, failedFileText } from '@kitstak/export-archive/readme';
import { streamFromSink, ZipStream, type ZipSink } from '@kitstak/export-archive/zip-stream';
import { hiddenCrmTargets } from '@/server/integrations/crm-viewer';
import { csvFile, csvLine } from '@/lib/csv';
import { parseOrgRole } from '@/lib/permissions';
import { taskKey } from '@/lib/task-key';
import type { DomainContext } from './_shared';
import { visibleProjectIds, visibleProjectsWhere, visibleTaskIds } from './access';
import { logActivity, readableActivityMeta, readableCrmNames, visibleActivity } from './activity';
import { orgAllows } from './authz';
import { visibleGoalsWhere } from './goals';
import { seesMoneyFor } from './programs/access';
import { visibleSpaces } from './spaces';
import { visibleDashboards } from './views';

/** Rows read per query. Every file is read in pages by its key, never in one unbounded query. */
export const EXPORT_PAGE_SIZE = 1000;
/** Plain ZIP holds 4 GB per file and per archive: stop well before, for one file and for the whole. */
export const EXPORT_MAX_BYTES = 3_500_000_000;
/** The route may run for 300 seconds: stop reading at 240 so the archive always closes properly. */
export const EXPORT_MAX_MS = 240_000;

export const EXPORT_FORBIDDEN_MESSAGE =
  'Only an owner or admin who can see every project can export everything. Ask an owner of your organization.';

type Row = Record<string, unknown>;

/** The org role part of the rule: an owner or admin of the whole workspace, on every project. */
function isWorkspaceAdmin(ctx: DomainContext): boolean {
  return (
    ctx.actorKind === 'user' &&
    // Owners and admins hold this one; no other template does.
    orgAllows(ctx, ctx.orgRole, 'workspace:manage') &&
    // The same test that shows a person every private space and private project: it asks for an
    // owner or admin template that reaches every project.
    implicitProjectReach(ctx.assignments, ctx.orgRole, 'private') === 'all'
  );
}

/** The JS property of a column in its table (`projectId` for `project_id`). */
function keyOf(columns: Record<string, PgColumn>, column: PgColumn): string {
  for (const [key, candidate] of Object.entries(columns)) if (candidate === column) return key;
  throw new Error(`Column ${column.name} is not selected.`);
}

/**
 * Reads the rows that match, `EXPORT_PAGE_SIZE` at a time, in the order of the cursor columns
 * (uuid keys). Each page is handed over and then dropped, so memory holds one page of rows.
 */
async function readPages(
  table: PgTable,
  columns: Record<string, PgColumn>,
  where: SQL | undefined,
  cursor: readonly PgColumn[],
  onPage: (rows: Row[]) => Promise<void> | void,
  /** Asked after a full page, before the next is read. False stops the walk with rows left. */
  goOn: () => boolean = () => true,
): Promise<boolean> {
  const cursorKeys = cursor.map((column) => keyOf(columns, column));
  let after: unknown[] | null = null;
  for (;;) {
    const past: SQL | undefined = after
      ? sql`(${sql.join([...cursor], sql`, `)}) > (${sql.join(
          after.map((value) => sql`${value}::uuid`),
          sql`, `,
        )})`
      : undefined;
    const rows = (await db
      .select(columns)
      .from(table)
      .where(and(where, past))
      .orderBy(...cursor.map((column) => asc(column)))
      .limit(EXPORT_PAGE_SIZE)) as Row[];
    if (rows.length > 0) await onPage(rows);
    if (rows.length < EXPORT_PAGE_SIZE) return true;
    if (!goOn()) return false;
    const last = rows[rows.length - 1] as Row;
    after = cursorKeys.map((key) => last[key]);
  }
}

/** Ids of the programs this person can see, read in pages. */
async function programIds(ctx: DomainContext): Promise<string[]> {
  const ids: string[] = [];
  await readPages(
    pm.projects,
    { id: pm.projects.id },
    visibleProjectsWhere(ctx, { kind: 'program' }),
    [pm.projects.id],
    (rows) => {
      for (const row of rows) ids.push(row.id as string);
    },
  );
  return ids;
}

/**
 * May this person export everything? True only for a workspace owner or admin who sees every
 * project, money on every project and money on every program, so the export holds nothing the app
 * would hide from them.
 */
export async function mayExportEverything(ctx: DomainContext): Promise<boolean> {
  if (!isWorkspaceAdmin(ctx)) return false;
  // Money also sits on builds in ordinary projects (`builds.csv`, `build_output.csv`), where the
  // app hides it with `projectFieldVisible`. A workspace admin reaches every project, so the answer
  // does not depend on the project: it is false only when a role of theirs carries the money deny
  // or their money right does not reach every project. Asked with no project, it fails closed.
  if (!projectFieldVisible(ctx.assignments, '')) return false;
  const programs = await programIds(ctx);
  if (programs.length === 0) return true;
  return (await seesMoneyFor(ctx, programs)).size === programs.length;
}

/** Small tables every file looks names up in. Sized by setup, not by the amount of work. */
interface Lookups {
  readonly people: ReadonlyMap<string, { readonly name: string; readonly email: string }>;
  readonly projects: ReadonlyMap<string, string>;
  readonly spaces: ReadonlyMap<string, string>;
  readonly statuses: ReadonlyMap<string, { readonly name: string; readonly category: string }>;
  readonly labels: ReadonlyMap<string, string>;
  /** Custom fields that are not deleted. A value of a deleted field is never exported. */
  readonly fields: ReadonlyMap<string, FieldInfo>;
}

interface FieldInfo {
  readonly name: string;
  readonly type: string;
  readonly options: ReadonlyMap<string, string>;
}

/** Extra columns worked out for one page of rows. */
interface Extra {
  readonly headers: readonly string[];
  readonly cells: (rows: readonly Row[]) => Promise<unknown[][]> | unknown[][];
}

interface FileSpec {
  readonly name: string;
  /** One plain sentence for README.txt. */
  readonly about: string;
  readonly table: PgTable;
  readonly where: SQL | undefined;
  /** Key columns to page by (uuid). Default: the `id` column. */
  readonly cursor?: readonly PgColumn[];
  /** Database column names to leave out, on top of `org_id` and `deleted_at`. */
  readonly omit?: readonly string[];
  readonly extras?: readonly Extra[];
  /** Changes a page of rows before it is written (the same trimming the app does on read). */
  readonly rewrite?: (rows: readonly Row[]) => Promise<Row[]> | Row[];
}

const ALWAYS_OMIT: readonly string[] = ['org_id', 'deleted_at'];

/** Takes the lines of one page of rows, without line ends. */
type Emit = (lines: readonly string[]) => Promise<void>;

/**
 * One file of the archive: its header and a walk that hands over the lines page by page, so no
 * file sits in memory (F-138). The walk answers false when `goOn` stopped it with rows left.
 */
interface PlannedFile {
  readonly name: string;
  readonly about: string;
  readonly header: readonly string[];
  readonly write: (emit: Emit, goOn: () => boolean) => Promise<boolean>;
}

function planFile(spec: FileSpec): PlannedFile {
  const all = getTableColumns(spec.table) as Record<string, PgColumn>;
  const cursor = spec.cursor ?? [all.id as PgColumn];
  const omit = new Set([...ALWAYS_OMIT, ...(spec.omit ?? [])]);
  const columns: Record<string, PgColumn> = {};
  for (const [key, column] of Object.entries(all))
    if (!omit.has(column.name) || cursor.includes(column)) columns[key] = column;
  const keys = Object.keys(columns).filter((key) => !omit.has((columns[key] as PgColumn).name));
  const extras = spec.extras ?? [];
  const header = [...keys.map((key) => (columns[key] as PgColumn).name), ...extras.flatMap((e) => e.headers)];
  return {
    name: spec.name,
    about: spec.about,
    header,
    write: (emit, goOn) =>
      readPages(
        spec.table,
        columns,
        spec.where,
        cursor,
        async (page) => {
          const rows = spec.rewrite ? await spec.rewrite(page) : page;
          const more = await Promise.all(extras.map((extra) => extra.cells(rows)));
          await emit(
            rows.map((row, index) =>
              csvLine([
                ...keys.map((key) => row[key]),
                ...more.flatMap((cells) => cells[index] as unknown[]),
              ]),
            ),
          );
        },
        goOn,
      ),
  };
}

/** Members of the organization, a page at a time, each with the name and email of the person. */
async function eachMemberPage(
  ctx: DomainContext,
  onPage: (
    people: { readonly id: string; readonly name: string; readonly email: string; readonly role: string }[],
  ) => Promise<void> | void,
  goOn: () => boolean = () => true,
): Promise<boolean> {
  return readPages(
    member,
    { memberId: member.id, userId: member.userId, role: member.role },
    eq(member.organizationId, ctx.orgId),
    [member.id],
    async (rows) => {
      const found = await db
        .select({ id: user.id, name: user.name, email: user.email })
        .from(user)
        .where(
          inArray(
            user.id,
            rows.map((row) => row.userId as string),
          ),
        );
      const byId = new Map(found.map((person) => [person.id, person]));
      await onPage(
        rows.flatMap((row) => {
          const person = byId.get(row.userId as string);
          return person ? [{ ...person, role: row.role as string }] : [];
        }),
      );
    },
    goOn,
  );
}

async function loadLookups(ctx: DomainContext): Promise<Lookups> {
  const people = new Map<string, { name: string; email: string }>();
  await eachMemberPage(ctx, (page) => {
    for (const person of page) people.set(person.id, { name: person.name, email: person.email });
  });
  const projects = new Map<string, string>();
  await readPages(
    pm.projects,
    { id: pm.projects.id, key: pm.projects.key },
    visibleProjectsWhere(ctx, { kind: 'any' }),
    [pm.projects.id],
    (rows) => {
      for (const row of rows) projects.set(row.id as string, row.key as string);
    },
  );
  const spaces = new Map<string, string>();
  await readPages(
    pm.spaces,
    { id: pm.spaces.id, name: pm.spaces.name },
    visibleSpaces(ctx),
    [pm.spaces.id],
    (rows) => {
      for (const row of rows) spaces.set(row.id as string, row.name as string);
    },
  );
  const statuses = new Map<string, { name: string; category: string }>();
  await readPages(
    pm.statuses,
    { id: pm.statuses.id, name: pm.statuses.name, category: pm.statuses.category },
    and(eq(pm.statuses.orgId, ctx.orgId), inArray(pm.statuses.projectId, visibleProjectIds(ctx))),
    [pm.statuses.id],
    (rows) => {
      for (const row of rows)
        statuses.set(row.id as string, { name: row.name as string, category: row.category as string });
    },
  );
  const labels = new Map<string, string>();
  await readPages(
    pm.labels,
    { id: pm.labels.id, name: pm.labels.name },
    and(
      eq(pm.labels.orgId, ctx.orgId),
      or(isNull(pm.labels.projectId), inArray(pm.labels.projectId, visibleProjectIds(ctx))),
    ),
    [pm.labels.id],
    (rows) => {
      for (const row of rows) labels.set(row.id as string, row.name as string);
    },
  );
  const fields = new Map<string, FieldInfo>();
  await readPages(
    pm.customFields,
    {
      id: pm.customFields.id,
      name: pm.customFields.name,
      type: pm.customFields.type,
      config: pm.customFields.config,
    },
    and(
      eq(pm.customFields.orgId, ctx.orgId),
      isNull(pm.customFields.deletedAt),
      or(isNull(pm.customFields.projectId), inArray(pm.customFields.projectId, visibleProjectIds(ctx))),
    ),
    [pm.customFields.id],
    (rows) => {
      for (const row of rows) {
        const config = (row.config ?? {}) as pm.CustomFieldConfig;
        fields.set(row.id as string, {
          name: row.name as string,
          type: row.type as string,
          options: new Map((config.options ?? []).map((option) => [option.id, option.label])),
        });
      }
    },
  );
  return { people, projects, spaces, statuses, labels, fields };
}

/** The custom field values of a task without those of deleted fields (they stay in the row). */
function liveFieldValues(value: unknown, look: Lookups): Record<string, unknown> {
  return Object.fromEntries(
    Object.entries((value ?? {}) as Record<string, unknown>).filter(([fieldId]) => look.fields.has(fieldId)),
  );
}

/** Human task ids (`OPS-42`) for the task ids of one page. Only tasks of this organization. */
async function taskKeysFor(
  ctx: DomainContext,
  look: Lookups,
  ids: readonly unknown[],
): Promise<Map<string, string>> {
  const wanted = [...new Set(ids.filter((id): id is string => typeof id === 'string'))];
  const out = new Map<string, string>();
  if (wanted.length === 0) return out;
  const rows = await db
    .select({ id: pm.tasks.id, projectId: pm.tasks.projectId, number: pm.tasks.number })
    .from(pm.tasks)
    .where(and(eq(pm.tasks.orgId, ctx.orgId), inArray(pm.tasks.id, wanted)));
  for (const row of rows) {
    const key = look.projects.get(row.projectId);
    if (key) out.set(row.id, taskKey(key, row.number));
  }
  return out;
}

/** The files, in the order they appear in the ZIP and in README.txt. */
function fileSpecs(ctx: DomainContext, look: Lookups, activityWhere: SQL): FileSpec[] {
  const org = (column: PgColumn): SQL => eq(column, ctx.orgId);
  const inProjects = (column: PgColumn): SQL => inArray(column, visibleProjectIds(ctx));
  const inProjectsOrNone = (column: PgColumn): SQL => or(isNull(column), inProjects(column)) as SQL;
  const inTasks = (column: PgColumn): SQL => inArray(column, visibleTaskIds(ctx));

  const projectKey = (key: string, header = 'project_key'): Extra => ({
    headers: [header],
    cells: (rows) => rows.map((row) => [look.projects.get(row[key] as string) ?? null]),
  });
  const person = (key: string, prefix: string): Extra => ({
    headers: [`${prefix}_name`, `${prefix}_email`],
    cells: (rows) =>
      rows.map((row) => {
        const found = look.people.get(row[key] as string);
        return [found?.name ?? null, found?.email ?? null];
      }),
  });
  const taskRef = (key: string, header = 'task_key'): Extra => ({
    headers: [header],
    cells: async (rows) => {
      const keys = await taskKeysFor(
        ctx,
        look,
        rows.map((row) => row[key]),
      );
      return rows.map((row) => [keys.get(row[key] as string) ?? null]);
    },
  });

  const liveCycles = () =>
    db
      .select({ id: pm.cycles.id })
      .from(pm.cycles)
      .where(and(org(pm.cycles.orgId), isNull(pm.cycles.deletedAt), inProjects(pm.cycles.projectId)));
  const liveForms = () =>
    db
      .select({ id: pm.forms.id })
      .from(pm.forms)
      .where(and(org(pm.forms.orgId), isNull(pm.forms.deletedAt), inProjects(pm.forms.projectId)));
  const liveGoals = () => db.select({ id: pm.goals.id }).from(pm.goals).where(visibleGoalsWhere(ctx));
  const liveVersions = () =>
    db
      .select({ id: pm.priceCardVersions.id })
      .from(pm.priceCardVersions)
      .where(
        and(
          org(pm.priceCardVersions.orgId),
          isNull(pm.priceCardVersions.deletedAt),
          inProjects(pm.priceCardVersions.programId),
        ),
      );
  const liveSchedules = () =>
    db
      .select({ id: pm.buildSchedules.id })
      .from(pm.buildSchedules)
      .where(
        and(
          org(pm.buildSchedules.orgId),
          isNull(pm.buildSchedules.deletedAt),
          inProjects(pm.buildSchedules.programId),
        ),
      );

  return [
    {
      name: 'spaces.csv',
      about: 'Spaces that group projects.',
      table: pm.spaces,
      where: visibleSpaces(ctx),
      extras: [person('createdBy', 'created_by')],
    },
    {
      name: 'projects.csv',
      about: 'Projects and programs, with status, health, dates, owner and space.',
      table: pm.projects,
      where: visibleProjectsWhere(ctx, { kind: 'any' }),
      extras: [
        {
          headers: ['space_name'],
          cells: (rows) => rows.map((row) => [look.spaces.get(row.spaceId as string) ?? null]),
        },
        person('ownerId', 'owner'),
      ],
    },
    {
      name: 'project_members.csv',
      about: 'Who is on each project and their project role.',
      table: pm.projectMembers,
      where: and(org(pm.projectMembers.orgId), inProjects(pm.projectMembers.projectId)),
      cursor: [pm.projectMembers.projectId, pm.projectMembers.userId],
      extras: [projectKey('projectId'), person('userId', 'user')],
    },
    {
      name: 'statuses.csv',
      about: 'The workflow statuses of each project.',
      table: pm.statuses,
      where: and(org(pm.statuses.orgId), inProjects(pm.statuses.projectId)),
      extras: [projectKey('projectId')],
    },
    {
      name: 'sections.csv',
      about: 'The list sections of each project.',
      table: pm.sections,
      where: and(org(pm.sections.orgId), inProjects(pm.sections.projectId)),
      extras: [projectKey('projectId')],
    },
    {
      name: 'milestones.csv',
      about: 'Project milestones.',
      table: pm.milestones,
      where: and(
        org(pm.milestones.orgId),
        isNull(pm.milestones.deletedAt),
        inProjects(pm.milestones.projectId),
      ),
      extras: [projectKey('projectId')],
    },
    {
      name: 'material_requirements.csv',
      about: 'The material list of each project: what it needs, how much, by when and its status.',
      table: pm.materialRequirements,
      where: and(
        org(pm.materialRequirements.orgId),
        isNull(pm.materialRequirements.deletedAt),
        inProjects(pm.materialRequirements.projectId),
      ),
      extras: [projectKey('projectId'), person('createdBy', 'created_by')],
    },
    {
      name: 'labels.csv',
      about: 'Labels. An empty project means the label is for the whole workspace.',
      table: pm.labels,
      where: and(org(pm.labels.orgId), inProjectsOrNone(pm.labels.projectId)),
      extras: [projectKey('projectId')],
    },
    {
      name: 'custom_fields.csv',
      about: 'Custom field definitions. An empty project means the field is for the whole workspace.',
      table: pm.customFields,
      where: and(
        org(pm.customFields.orgId),
        isNull(pm.customFields.deletedAt),
        inProjectsOrNone(pm.customFields.projectId),
      ),
      extras: [projectKey('projectId')],
    },
    {
      name: 'tasks.csv',
      about: 'Tasks and builds, with status, assignee, dates, estimates, labels and custom field values.',
      table: pm.tasks,
      where: and(org(pm.tasks.orgId), isNull(pm.tasks.deletedAt), inProjects(pm.tasks.projectId)),
      omit: ['search'],
      rewrite: (rows) =>
        rows.map((row) => ({ ...row, customFields: liveFieldValues(row.customFields, look) })),
      extras: [
        {
          headers: ['task_key', 'project_key', 'status_name', 'status_category'],
          cells: (rows) =>
            rows.map((row) => {
              const key = look.projects.get(row.projectId as string);
              const status = look.statuses.get(row.statusId as string);
              return [
                key ? taskKey(key, row.number as number) : null,
                key ?? null,
                status?.name ?? null,
                status?.category ?? null,
              ];
            }),
        },
        person('assigneeId', 'assignee'),
        person('reporterId', 'reporter'),
        {
          headers: ['labels'],
          cells: async (rows) => {
            const links = await db
              .select({ taskId: pm.taskLabels.taskId, labelId: pm.taskLabels.labelId })
              .from(pm.taskLabels)
              .where(
                and(
                  org(pm.taskLabels.orgId),
                  inArray(
                    pm.taskLabels.taskId,
                    rows.map((row) => row.id as string),
                  ),
                ),
              );
            const byTask = new Map<string, string[]>();
            for (const link of links) {
              const name = look.labels.get(link.labelId);
              if (name) byTask.set(link.taskId, [...(byTask.get(link.taskId) ?? []), name]);
            }
            return rows.map((row) => {
              const names = byTask.get(row.id as string);
              return [names ? names.sort() : null];
            });
          },
        },
      ],
    },
    {
      name: 'task_dependencies.csv',
      about: 'Which task blocks which.',
      table: pm.taskDependencies,
      where: and(
        org(pm.taskDependencies.orgId),
        inTasks(pm.taskDependencies.blockingTaskId),
        inTasks(pm.taskDependencies.blockedTaskId),
      ),
      extras: [taskRef('blockingTaskId', 'blocking_task_key'), taskRef('blockedTaskId', 'blocked_task_key')],
    },
    {
      name: 'task_watchers.csv',
      about: 'Who follows each task.',
      table: pm.watchers,
      where: and(org(pm.watchers.orgId), inTasks(pm.watchers.taskId)),
      cursor: [pm.watchers.taskId, pm.watchers.userId],
      extras: [taskRef('taskId'), person('userId', 'user')],
    },
    {
      name: 'comments.csv',
      about: 'Comments on tasks.',
      table: pm.comments,
      where: and(
        org(pm.comments.orgId),
        isNull(pm.comments.deletedAt),
        inProjects(pm.comments.projectId),
        inTasks(pm.comments.taskId),
      ),
      extras: [projectKey('projectId'), taskRef('taskId'), person('authorId', 'author')],
    },
    {
      name: 'attachments.csv',
      about:
        'Uploaded files: name, type, size and what each is attached to. The files are not in the export.',
      table: pm.attachments,
      where: and(
        org(pm.attachments.orgId),
        isNull(pm.attachments.deletedAt),
        inProjects(pm.attachments.projectId),
        or(isNull(pm.attachments.taskId), inTasks(pm.attachments.taskId)),
      ),
      omit: ['data', 'storage', 'storage_key'],
      extras: [projectKey('projectId'), taskRef('taskId'), person('uploadedBy', 'uploaded_by')],
    },
    {
      name: 'time_entries.csv',
      about: 'Time logged on tasks.',
      table: pm.timeEntries,
      where: and(
        org(pm.timeEntries.orgId),
        isNull(pm.timeEntries.deletedAt),
        inProjects(pm.timeEntries.projectId),
        inTasks(pm.timeEntries.taskId),
      ),
      extras: [projectKey('projectId'), taskRef('taskId'), person('userId', 'user')],
    },
    {
      name: 'cycles.csv',
      about: 'Cycles (sprints) of each project.',
      table: pm.cycles,
      where: and(org(pm.cycles.orgId), isNull(pm.cycles.deletedAt), inProjects(pm.cycles.projectId)),
      extras: [projectKey('projectId')],
    },
    {
      name: 'cycle_tasks.csv',
      about: 'Which tasks were in which cycle, and when they left.',
      table: pm.cycleTasks,
      where: and(
        org(pm.cycleTasks.orgId),
        inArray(pm.cycleTasks.cycleId, liveCycles()),
        inTasks(pm.cycleTasks.taskId),
      ),
      extras: [taskRef('taskId')],
    },
    {
      name: 'triage_requests.csv',
      about: 'Requests sent to a project for triage, and what was decided.',
      table: pm.triageItems,
      where: and(org(pm.triageItems.orgId), inProjects(pm.triageItems.projectId)),
      extras: [projectKey('projectId'), taskRef('taskId')],
    },
    {
      name: 'goals.csv',
      about: 'Goals.',
      table: pm.goals,
      where: visibleGoalsWhere(ctx),
      extras: [person('ownerId', 'owner')],
    },
    {
      name: 'goal_key_results.csv',
      about: 'Key results of goals.',
      table: pm.goalKeyResults,
      where: and(
        org(pm.goalKeyResults.orgId),
        inArray(pm.goalKeyResults.goalId, liveGoals()),
        inProjectsOrNone(pm.goalKeyResults.projectId),
      ),
      extras: [projectKey('projectId')],
    },
    {
      name: 'goal_projects.csv',
      about: 'Which projects count toward which goal.',
      table: pm.goalProjects,
      where: and(
        org(pm.goalProjects.orgId),
        inArray(pm.goalProjects.goalId, liveGoals()),
        inProjects(pm.goalProjects.projectId),
      ),
      cursor: [pm.goalProjects.goalId, pm.goalProjects.projectId],
      extras: [projectKey('projectId')],
    },
    {
      name: 'forms.csv',
      about: 'Request forms and their questions. Public link tokens are left out.',
      table: pm.forms,
      where: and(org(pm.forms.orgId), isNull(pm.forms.deletedAt), inProjects(pm.forms.projectId)),
      omit: ['public_token'],
      extras: [projectKey('projectId')],
    },
    {
      name: 'form_submissions.csv',
      about: 'What people sent in through forms.',
      table: pm.formSubmissions,
      where: and(org(pm.formSubmissions.orgId), inArray(pm.formSubmissions.formId, liveForms())),
      extras: [taskRef('taskId')],
    },
    {
      name: 'saved_views.csv',
      about: 'Shared saved views, and your own.',
      table: pm.savedViews,
      where: and(
        org(pm.savedViews.orgId),
        inProjectsOrNone(pm.savedViews.projectId),
        or(isNull(pm.savedViews.userId), eq(pm.savedViews.userId, ctx.userId)),
      ),
      extras: [projectKey('projectId')],
    },
    {
      name: 'dashboards.csv',
      about: 'Dashboards and their widgets.',
      table: pm.dashboards,
      where: visibleDashboards(ctx),
      extras: [projectKey('projectId')],
    },
    {
      name: 'automations.csv',
      about: 'Automation rules.',
      table: pm.automations,
      where: and(
        org(pm.automations.orgId),
        isNull(pm.automations.deletedAt),
        inProjectsOrNone(pm.automations.projectId),
      ),
      extras: [projectKey('projectId')],
    },
    {
      name: 'record_triggers.csv',
      about: 'Rules that make work from CRM and WMS records.',
      table: pm.recordTriggers,
      where: and(org(pm.recordTriggers.orgId), isNull(pm.recordTriggers.deletedAt)),
    },
    {
      name: 'templates.csv',
      about: 'Project and program templates saved by your organization.',
      table: pm.templates,
      where: and(org(pm.templates.orgId), isNull(pm.templates.deletedAt)),
    },
    {
      name: 'record_links.csv',
      about: 'Links from projects and tasks to CRM, WMS and Ledger records.',
      table: pm.integrationLinks,
      where: and(
        org(pm.integrationLinks.orgId),
        inProjectsOrNone(pm.integrationLinks.projectId),
        or(isNull(pm.integrationLinks.taskId), inTasks(pm.integrationLinks.taskId)),
      ),
      // Every link stays in the file. The details of a CRM record follow the CRM's own rule (F-200).
      rewrite: async (rows) => {
        const targetOf = (row: Row) => ({ type: row.targetType as string, id: row.targetId as string });
        const hidden = await hiddenCrmTargets(ctx, rows.map(targetOf));
        return rows.map((row) =>
          hidden(targetOf(row))
            ? { ...row, cachedTitle: CRM_RECORD_NAME, cachedStatus: null, cachedUrl: null, meta: {} }
            : row,
        );
      },
      extras: [projectKey('projectId'), taskRef('taskId')],
    },
    {
      name: 'activity.csv',
      about: 'The history of changes: who did what and when.',
      table: pm.activity,
      where: and(org(pm.activity.orgId), activityWhere),
      rewrite: (rows) =>
        readableCrmNames(
          ctx,
          rows.map((row) => ({
            ...row,
            verb: row.verb as string,
            before: row.before,
            after: row.after,
            meta: readableActivityMeta(row.verb as string, (row.meta ?? {}) as Record<string, unknown>),
          })),
        ),
      extras: [projectKey('projectId'), person('actorId', 'actor')],
    },
    {
      name: 'work_calendar.csv',
      about: 'The work calendar of your organization: time zone, working days and holidays.',
      table: pm.orgCalendar,
      where: org(pm.orgCalendar.orgId),
      cursor: [pm.orgCalendar.orgId],
    },
    {
      name: 'program_settings.csv',
      about: 'Settings of each program.',
      table: pm.programSettings,
      where: and(org(pm.programSettings.orgId), inProjects(pm.programSettings.programId)),
      cursor: [pm.programSettings.programId],
      extras: [projectKey('programId', 'program_key')],
    },
    {
      name: 'program_attributes.csv',
      about: 'Attributes that describe the variants of a program.',
      table: pm.programAttributes,
      where: and(
        org(pm.programAttributes.orgId),
        isNull(pm.programAttributes.deletedAt),
        inProjects(pm.programAttributes.programId),
      ),
      extras: [projectKey('programId', 'program_key')],
    },
    {
      name: 'program_variants.csv',
      about: 'Variants (what a program builds).',
      table: pm.programVariants,
      where: and(
        org(pm.programVariants.orgId),
        isNull(pm.programVariants.deletedAt),
        inProjects(pm.programVariants.programId),
      ),
      extras: [projectKey('programId', 'program_key')],
    },
    {
      name: 'price_card_versions.csv',
      about: 'Price card versions of each program.',
      table: pm.priceCardVersions,
      where: and(
        org(pm.priceCardVersions.orgId),
        isNull(pm.priceCardVersions.deletedAt),
        inProjects(pm.priceCardVersions.programId),
      ),
      extras: [projectKey('programId', 'program_key')],
    },
    {
      name: 'price_card_rules.csv',
      about: 'Rate rules of price card versions.',
      table: pm.priceCardRules,
      where: and(org(pm.priceCardRules.orgId), inArray(pm.priceCardRules.versionId, liveVersions())),
    },
    {
      name: 'price_card_lines.csv',
      about: 'Price lines of price card versions.',
      table: pm.priceCardLines,
      where: and(org(pm.priceCardLines.orgId), inArray(pm.priceCardLines.versionId, liveVersions())),
    },
    {
      name: 'program_one_time_charges.csv',
      about: 'One time charges and credits on programs.',
      table: pm.programOneTimeCharges,
      where: and(
        org(pm.programOneTimeCharges.orgId),
        isNull(pm.programOneTimeCharges.deletedAt),
        inProjects(pm.programOneTimeCharges.programId),
      ),
      extras: [projectKey('programId', 'program_key')],
    },
    {
      name: 'build_schedules.csv',
      about: 'Repeating build schedules.',
      table: pm.buildSchedules,
      where: and(
        org(pm.buildSchedules.orgId),
        isNull(pm.buildSchedules.deletedAt),
        inProjects(pm.buildSchedules.programId),
      ),
      extras: [projectKey('programId', 'program_key')],
    },
    {
      name: 'build_schedule_lines.csv',
      about: 'What each build schedule makes, and how many.',
      table: pm.buildScheduleLines,
      where: and(
        org(pm.buildScheduleLines.orgId),
        inArray(pm.buildScheduleLines.scheduleId, liveSchedules()),
      ),
    },
    {
      name: 'production_lines.csv',
      about: 'Production lines of programs.',
      table: pm.productionLines,
      where: and(org(pm.productionLines.orgId), inProjects(pm.productionLines.programId)),
      extras: [projectKey('programId', 'program_key')],
    },
    {
      name: 'builds.csv',
      about: 'Builds: planned and built quantities. Each build is also a row in tasks.csv.',
      table: pm.builds,
      where: and(org(pm.builds.orgId), inProjects(pm.builds.containerId), inTasks(pm.builds.taskId)),
      cursor: [pm.builds.taskId],
      extras: [projectKey('containerId', 'container_key'), taskRef('taskId')],
    },
    {
      name: 'build_output.csv',
      about: 'Output logged on builds, day by day, with price and revenue.',
      table: pm.buildOutput,
      where: and(
        org(pm.buildOutput.orgId),
        isNull(pm.buildOutput.deletedAt),
        inProjects(pm.buildOutput.containerId),
        inTasks(pm.buildOutput.buildId),
      ),
      extras: [projectKey('containerId', 'container_key'), taskRef('buildId', 'build_key')],
    },
    {
      name: 'plan_days.csv',
      about: 'The production plan: how many of each build on each day.',
      table: pm.planDays,
      where: and(org(pm.planDays.orgId), inProjects(pm.planDays.programId), inTasks(pm.planDays.buildId)),
      extras: [projectKey('programId', 'program_key'), taskRef('buildId', 'build_key')],
    },
    {
      name: 'plan_revisions.csv',
      about: 'Saved revisions of the production plan.',
      table: pm.planRevisions,
      where: and(org(pm.planRevisions.orgId), inProjects(pm.planRevisions.programId)),
      extras: [projectKey('programId', 'program_key')],
    },
    {
      name: 'program_ledger.csv',
      about: 'Charges of each program, line by line.',
      table: pm.programLedger,
      where: and(
        org(pm.programLedger.orgId),
        isNull(pm.programLedger.deletedAt),
        inProjects(pm.programLedger.programId),
      ),
      extras: [projectKey('programId', 'program_key')],
    },
    {
      name: 'program_month_closes.csv',
      about: 'Months that were closed on a program, with totals.',
      table: pm.programCloses,
      where: and(org(pm.programCloses.orgId), inProjects(pm.programCloses.programId)),
      extras: [projectKey('programId', 'program_key')],
    },
  ];
}

/** `people.csv`: names, emails and org roles only. Never a password, a session or a token. */
function peopleFile(ctx: DomainContext): PlannedFile {
  return {
    name: 'people.csv',
    about: 'People in your organization: name, email and organization role.',
    header: ['user_id', 'name', 'email', 'org_role'],
    write: (emit, goOn) =>
      eachMemberPage(
        ctx,
        (page) =>
          emit(
            page.map((person) =>
              csvLine([person.id, person.name, person.email, parseOrgRole(person.role) ?? 'inactive']),
            ),
          ),
        goOn,
      ),
  };
}

/** A custom field value as a person reads it: option labels and names in place of ids. */
function fieldValue(field: FieldInfo | undefined, value: unknown, look: Lookups): unknown {
  if (!field) return value;
  const one = (item: unknown): unknown => {
    if (typeof item !== 'string') return item;
    if (field.type === 'select' || field.type === 'multiselect') return field.options.get(item) ?? item;
    if (field.type === 'person') return look.people.get(item)?.name ?? item;
    return item;
  };
  return Array.isArray(value) ? value.map(one) : one(value);
}

/** `task_custom_field_values.csv`: one row per filled in custom field of a task. */
function customFieldValuesFile(ctx: DomainContext, look: Lookups): PlannedFile {
  const read = (emit: Emit, goOn: () => boolean): Promise<boolean> =>
    readPages(
      pm.tasks,
      {
        id: pm.tasks.id,
        projectId: pm.tasks.projectId,
        number: pm.tasks.number,
        customFields: pm.tasks.customFields,
      },
      and(
        eq(pm.tasks.orgId, ctx.orgId),
        isNull(pm.tasks.deletedAt),
        inArray(pm.tasks.projectId, visibleProjectIds(ctx)),
        sql`${pm.tasks.customFields} <> '{}'::jsonb`,
      ),
      [pm.tasks.id],
      async (rows) => {
        const lines: string[] = [];
        for (const row of rows) {
          const key = look.projects.get(row.projectId as string);
          for (const [fieldId, value] of Object.entries(liveFieldValues(row.customFields, look))) {
            if (value === null || value === undefined || value === '') continue;
            const field = look.fields.get(fieldId);
            lines.push(
              csvLine([
                row.id,
                key ? taskKey(key, row.number as number) : null,
                fieldId,
                field?.name ?? null,
                field?.type ?? null,
                fieldValue(field, value, look),
              ]),
            );
          }
        }
        await emit(lines);
      },
      goOn,
    );
  return {
    name: 'task_custom_field_values.csv',
    about: 'Custom field values of tasks, one row per value.',
    header: ['task_id', 'task_key', 'field_id', 'field_name', 'field_type', 'value'],
    write: read,
  };
}

const CRLF = String.fromCharCode(13) + String.fromCharCode(10);

/** How the reading of one file went. */
export interface ReadmeFile {
  readonly name: string;
  readonly about: string;
  readonly rows: number;
  /**
   * `cut`: a limit was reached with rows left. `skipped`: a limit was reached before this file.
   * `failed`: reading it stopped with an error, so rows are missing.
   */
  readonly state: 'complete' | 'cut' | 'skipped' | 'failed';
}

function readmeFileLine(file: ReadmeFile, width: number): string {
  const rows = `${file.rows} ${file.rows === 1 ? 'row' : 'rows'}`;
  const name = file.name.padEnd(width);
  if (file.state === 'skipped') return `  ${name}  NOT EXPORTED. ${file.about}`;
  if (file.state === 'failed') return `  ${name}  ${failedFileText(file.rows)}. ${file.about}`;
  if (file.state === 'cut') return `  ${name}  CUT SHORT after ${rows}. ${file.about}`;
  return `  ${name}  ${rows}. ${file.about}`;
}

/**
 * README.txt, the last entry of the ZIP: what it holds, whether every file is complete, and what
 * it leaves out, in plain words.
 */
export function exportReadme(input: {
  readonly orgName: string;
  readonly exportedAt: Date;
  readonly files: readonly ReadmeFile[];
}): string {
  const width = Math.max(...input.files.map((file) => file.name.length), 0);
  const failed = input.files.some((file) => file.state === 'failed');
  const limited = input.files.some((file) => file.state === 'cut' || file.state === 'skipped');
  const lines = [
    'KitStak Projects: export of everything',
    '',
    `Organization: ${input.orgName}`,
    `Exported: ${input.exportedAt.toISOString()} (UTC)`,
    '',
    ...(failed || limited ? ['THIS EXPORT IS NOT COMPLETE.'] : []),
    ...(failed ? EXPORT_ERROR_LINES : []),
    ...(limited
      ? [
          'One download holds at most 3.5 GB and reads for at most 4 minutes. This organization holds',
          'more than that, so the files marked "CUT SHORT" below miss their last rows and the files',
          'marked "NOT EXPORTED" are not in this ZIP. Ask KitStak support for a full export.',
        ]
      : []),
    failed || limited
      ? 'Every other file is complete.'
      : 'This export is complete: every file holds all of its rows.',
    '',
    'Each file is a CSV table (UTF-8, comma separated, first line is the column names).',
    'Open them in a spreadsheet or load them into another tool. Times are in UTC.',
    'Columns that end in _id match the id column of another file. Columns such as',
    'project_key, task_key and the name and email columns repeat that record in words.',
    'Some columns hold a list or a small record written as JSON.',
    'A cell that a spreadsheet could read as a formula starts with one apostrophe.',
    '',
    'Files',
    ...input.files.map((file) => readmeFileLine(file, width)),
    '',
    'Not in this export',
    '  The contents of uploaded files. attachments.csv lists their names and sizes.',
    '  Deleted items.',
    '  Passwords, sign in sessions, API keys and public form link tokens.',
    '  Personal things: notifications, favorites, recently opened items, preferences,',
    '  unfinished program drafts and the personal saved views of other people.',
    '  Time off. It lives in KitStak Crew.',
    '  Records in CRM, WMS, Pulse and Ledger. record_links.csv lists the links to them.',
    '',
  ];
  return lines.join(CRLF);
}

export interface EverythingExport {
  readonly fileName: string;
  /** The archive, produced while it is read. */
  readonly body: ReadableStream<Uint8Array>;
  /** Names of the files of the ZIP, in order. README.txt is the last. */
  readonly files: readonly string[];
}

export interface ExportEverythingOptions {
  /** Tests pass short limits. */
  readonly maxMs?: number;
  readonly maxBytes?: number;
}

const encoder = new TextEncoder();

/**
 * Every record of the organization this person can see, as one ZIP of CSV files.
 *
 * The ZIP is a stream (F-138): each page of rows is written to the archive as it is read, so no
 * file and no archive sits in memory, and the answer is not held to the 4.5 MB a serverless
 * function may send as one buffer. The access check, the lookups and the activity entry all happen
 * before the first byte, so a refusal is still a plain 403 and an export is on record even when
 * the download is cancelled.
 */
export async function exportEverything(
  ctx: DomainContext,
  options: ExportEverythingOptions = {},
): Promise<EverythingExport> {
  if (!(await mayExportEverything(ctx))) throw forbidden(EXPORT_FORBIDDEN_MESSAGE);
  // The limit counts from here: what is read before the first byte takes time too.
  const deadline = Date.now() + (options.maxMs ?? EXPORT_MAX_MS);
  const maxBytes = options.maxBytes ?? EXPORT_MAX_BYTES;
  const exportedAt = new Date();
  const look = await loadLookups(ctx);
  const planned: PlannedFile[] = [peopleFile(ctx)];
  for (const spec of fileSpecs(ctx, look, await visibleActivity(ctx))) {
    planned.push(planFile(spec));
    // The values file belongs right after the tasks it describes.
    if (spec.name === 'tasks.csv') planned.push(customFieldValuesFile(ctx, look));
  }
  const [org] = await db
    .select({ name: organization.name })
    .from(organization)
    .where(eq(organization.id, ctx.orgId));
  const orgName = org?.name ?? ctx.orgSlug;
  const files = [...planned.map((file) => file.name), 'README.txt'];
  // Before the stream starts: the row count is not known yet, and it is in README.txt.
  await logActivity(db, ctx, {
    verb: 'export.run',
    entityType: 'export',
    meta: { stream: 'everything', files },
  });

  const writeArchive = async (sink: ZipSink): Promise<void> => {
    const zip = new ZipStream(sink, exportedAt);
    const done: ReadmeFile[] = [];
    let exhausted = false;
    for (const file of planned) {
      if (exhausted) {
        done.push({ name: file.name, about: file.about, rows: 0, state: 'skipped' });
        continue;
      }
      let rows = 0;
      let whole = true;
      const failure = await zip.tryFile(file.name, async (push) => {
        let fileBytes = 0;
        const write = async (text: string): Promise<void> => {
          const bytes = encoder.encode(text);
          fileBytes += bytes.length;
          await push(bytes);
        };
        // The byte order mark and the header row, exactly as `csvFile` starts a file.
        await write(csvFile(file.header, []));
        whole = await file.write(
          async (lines) => {
            if (lines.length === 0) return;
            await write(`${lines.join(CRLF)}${CRLF}`);
            rows += lines.length;
          },
          () => Date.now() <= deadline && fileBytes <= maxBytes && zip.bytesWritten <= maxBytes,
        );
      });
      if (failure)
        console.error('[projects] export everything: a file could not be read', {
          orgId: ctx.orgId,
          file: file.name,
          error: failure.error,
        });
      done.push({
        name: file.name,
        about: file.about,
        rows,
        state: failure ? 'failed' : whole ? 'complete' : 'cut',
      });
      if (!whole || Date.now() > deadline || zip.bytesWritten > maxBytes) exhausted = true;
    }
    // The last entry, because it reports how the reading went.
    await zip.text('README.txt', exportReadme({ orgName, exportedAt, files: done }));
    await zip.end(done.every((file) => file.state === 'complete'));
  };

  const body = streamFromSink(async (sink) => {
    try {
      await writeArchive(sink);
    } catch (error) {
      console.error('[projects] export everything stopped', { orgId: ctx.orgId, error });
      throw error;
    }
  });
  const slug = ctx.orgSlug.replace(/[^a-z0-9-]+/gi, '-').replace(/^-+|-+$/g, '') || 'workspace';
  return { fileName: `projects-${slug}-${exportedAt.toISOString().slice(0, 10)}.zip`, body, files };
}
