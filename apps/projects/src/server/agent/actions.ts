/**
 * The only actions a platform API token can run in Projects (docs/integration/AGENT_WRITE_API.md
 * section 3). Each write is an operation a screen already has; nothing else is reachable. The list is
 * frozen in `actions.test.ts`.
 *
 * Left out on purpose: every delete (taking a link off deletes it), sharing (visibility, members,
 * owners, who may see money), price overrides on one build, month close and reopen, Pulse jobs (a Projects token must not write to another app), templates, automations,
 * forms, goals, cycles, views and imports.
 */
import 'server-only';
import { requirePermission, type Permission } from '@/server/request-permission';
import { agentAction, type AgentAction, type AgentWriteOptions } from '@kitstak/db/agent-endpoint';
import { z } from 'zod';
import {
  getProjectDetail,
  getTaskDetail,
  listOrgPeople,
  listProjects,
  listSpaces,
  resolveTaskKey,
} from '@/server/domain';
import type { DomainContext } from '@/server/domain/_shared';
import {
  getOutputSheet,
  getProgramDetail,
  listAttributes,
  listBuilds,
  listCardVersions,
  listOneTimeCharges,
  listPrograms,
  listSchedules,
  listVariants,
} from '@/server/domain/programs';
import {
  createBuildOperation,
  createBuildsOperation,
  cancelBuildsOperation,
  restoreBuildsOperation,
  updateBuildOperation,
} from '@/server/operations/builds';
import { addCommentOperation } from '@/server/operations/comments';
import { addLinkOperation } from '@/server/operations/links';
import { operation, type Operation } from '@/server/operations/_operation';
import { logOutputOperation } from '@/server/operations/output';
import {
  addOneTimeChargeOperation,
  createDraftVersionOperation,
  publishVersionOperation,
  updateDraftVersionOperation,
  updateOneTimeChargeOperation,
} from '@/server/operations/price-cards';
import { createProgramOperation, updateProgramSettingsOperation } from '@/server/operations/programs';
import { archiveProjectOperation, createProjectOperation } from '@/server/operations/projects';
import {
  createScheduleOperation,
  endScheduleOperation,
  pauseScheduleOperation,
  resumeScheduleOperation,
  updateScheduleOperation,
} from '@/server/operations/schedules';
import { createSpaceOperation } from '@/server/operations/spaces';
import {
  createCustomFieldOperation,
  createLabelOperation,
  createMilestoneOperation,
  createSectionOperation,
  createStatusOperation,
  updateMilestoneOperation,
  updateStatusOperation,
} from '@/server/operations/structure';
import {
  addDependencyOperation,
  createSchema as createTaskSchema,
  createTaskOperation,
  moveTaskOperation,
  setTaskDoneOperation,
  setTaskLabelsOperation,
} from '@/server/operations/tasks';
import { addManualTimeOperation } from '@/server/operations/time';
import {
  createVariantsOperation,
  restoreVariantOperation,
  retireVariantOperation,
  saveAttributesOperation,
  setVariantRateOperation,
  updateVariantOperation,
} from '@/server/operations/variants';
import { guardedLinkRecord, guardedUpdateProgram, guardedUpdateProject, guardedUpdateTask } from './guarded';
import { parseTaskKey } from '@/lib/task-key';
import { notFound } from '@/server/errors';

/** Tasks one `tasks.create_many` call may make: all of them or none. */
export const MAX_TASKS = 100;

type Action = AgentAction<DomainContext>;
const write = <S extends z.ZodType, T>(
  permission: Permission,
  op: Operation<S, T>,
  options: AgentWriteOptions<z.output<S>> = {},
): Action =>
  agentAction<DomainContext, z.output<S>>(
    'write',
    (ctx, data) => requirePermission(ctx, permission, data),
    op,
    options,
  );
const read = <S extends z.ZodType, T>(
  permission: Permission,
  schema: S,
  run: Operation<S, T>['run'],
): Action =>
  agentAction<DomainContext, z.output<S>>(
    'read',
    (ctx, data) => requirePermission(ctx, permission, data),
    operation(schema, run),
  );

const NO_SHARING = 'An API token cannot change who can see something. Do that in Projects.';
const NO_PULSE = 'A Projects token cannot change Pulse. Link the Pulse job in Projects.';
const NO_OWNER = 'An API token cannot change who owns something. Do that in Projects.';
const NO_OVERRIDE =
  'An API token cannot override the price of one build. Use the price card, or do it in Projects.';
/** Builds a schedule line may plan at once, for the limit: it plans ahead when it is made or changed. */
const BUILDS_PER_LINE = 10;

const createTasksOperation = operation(
  z.object({
    projectId: z.uuid(),
    tasks: z
      .array(createTaskSchema.omit({ projectId: true }))
      .min(1)
      .max(MAX_TASKS),
  }),
  async (data, ctx) => {
    const made = [];
    // One after another: task numbers and positions follow the order given.
    for (const task of data.tasks)
      made.push(await createTaskOperation.run({ ...task, projectId: data.projectId }, ctx));
    return made;
  },
);

const projectKey = z.string().trim().min(2).max(6);
const day = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Use a YYYY-MM-DD date.');

async function taskByRef(ctx: DomainContext, ref: string) {
  const parsed = parseTaskKey(ref);
  if (!parsed) throw notFound('That task');
  return getTaskDetail(ctx, await resolveTaskKey(ctx, parsed.projectKey, parsed.number));
}

async function programOverview(ctx: DomainContext, key: string) {
  const program = await getProgramDetail(ctx, key);
  const [attributes, variants, priceCard, oneTime, schedules] = [
    await listAttributes(ctx, key),
    await listVariants(ctx, key, { includeRetired: true }),
    await listCardVersions(ctx, key),
    await listOneTimeCharges(ctx, key),
    await listSchedules(ctx, key),
  ];
  return { program, attributes, variants, priceCard, oneTime, schedules };
}

export const AGENT_ACTIONS: Readonly<Record<string, Action>> = {
  // Reads: what a writer needs to look up first. As the token's owner, never more.
  'spaces.list': read('core.org.read', z.object({}), (_data, ctx) => listSpaces(ctx)),
  'people.list': read('core.org.read', z.object({}), (_data, ctx) => listOrgPeople(ctx)),
  'projects.list': read(
    'core.org.read',
    z.object({ search: z.string().max(120).optional(), includeArchived: z.boolean().optional() }),
    (data, ctx) => listProjects(ctx, data),
  ),
  'projects.get': read('project:read', z.object({ key: projectKey }), (data, ctx) =>
    getProjectDetail(ctx, { key: data.key.toUpperCase() }),
  ),
  'tasks.get': read('core.org.read', z.object({ key: z.string().trim().min(3).max(40) }), (data, ctx) =>
    taskByRef(ctx, data.key),
  ),
  'programs.list': read('core.org.read', z.object({ includeArchived: z.boolean().optional() }), (data, ctx) =>
    listPrograms(ctx, data),
  ),
  'programs.get': read('project:read', z.object({ key: projectKey }), (data, ctx) =>
    programOverview(ctx, data.key.toUpperCase()),
  ),
  'programs.builds': read(
    'project:read',
    z.object({ key: projectKey, from: day.optional(), to: day.optional() }),
    (data, ctx) => listBuilds(ctx, data.key.toUpperCase(), { from: data.from, to: data.to }),
  ),
  'programs.output_sheet': read('project:read', z.object({ key: projectKey, date: day }), (data, ctx) =>
    getOutputSheet(ctx, data.key.toUpperCase(), data.date),
  ),

  // Projects and tasks
  'spaces.create': write('space:manage', createSpaceOperation, {
    refuse: (data) => (data.isPrivate ? NO_SHARING : null),
  }),
  'projects.create': write('project:create', createProjectOperation, {
    refuse: (data) => {
      if (data.members || data.visibility) return NO_SHARING;
      return data.wmsRef || data.crmItemId ? 'An API token links records with links.add.' : null;
    },
  }),
  'projects.update': write('project:update', guardedUpdateProject, {
    refuse: (data) => {
      const { visibility, ownerId, settings, key, spaceId, crmCustomerId, crmItemId, wmsRef } = data.patch;
      if (visibility) return NO_SHARING;
      if (ownerId !== undefined) return NO_OWNER;
      const fixed = [settings, key, spaceId, crmCustomerId, crmItemId, wmsRef].some(
        (value) => value !== undefined,
      );
      return fixed
        ? 'An API token cannot change a project key, space, settings or linked records. Do that in Projects.'
        : null;
    },
  }),
  'projects.archive': write('project:update', archiveProjectOperation),
  'tasks.create': write('task:create', createTaskOperation),
  'tasks.create_many': write('task:create', createTasksOperation, { records: (data) => data.tasks.length }),
  'tasks.update': write('task:update', guardedUpdateTask),
  'tasks.move': write('task:update', moveTaskOperation),
  'tasks.set_done': write('task:update', setTaskDoneOperation),
  'tasks.set_labels': write('task:update', setTaskLabelsOperation),
  'tasks.add_dependency': write('core.org.read', addDependencyOperation),
  'tasks.comment': write('core.org.read', addCommentOperation, {
    refuse: (data) => (data.attachmentIds?.length ? 'An API token cannot attach files.' : null),
  }),
  'tasks.add_time': write('core.org.read', addManualTimeOperation),
  'statuses.create': write('core.org.read', createStatusOperation),
  'statuses.update': write('core.org.read', updateStatusOperation),
  'sections.create': write('core.org.read', createSectionOperation),
  'labels.create': write('core.org.read', createLabelOperation),
  'fields.create': write('core.org.read', createCustomFieldOperation),
  'milestones.create': write('core.org.read', createMilestoneOperation),
  'milestones.update': write('core.org.read', updateMilestoneOperation),
  'links.add': write('core.org.read', addLinkOperation),

  // Programs
  'programs.create': write('project:create', createProgramOperation, {
    records: (data) =>
      data.variants.rows.length +
      data.variants.manual.length +
      (data.schedule.enabled ? data.schedule.lines.length * BUILDS_PER_LINE : 0),
    refuse: (data) => {
      if (data.links.pulseJobId || data.links.createPulseJob) return NO_PULSE;
      return data.links.members?.length ? NO_SHARING : null;
    },
  }),
  'programs.update': write('project:update', guardedUpdateProgram, {
    refuse: (data) => {
      if (data.patch.visibility) return NO_SHARING;
      return data.patch.ownerId !== undefined ? NO_OWNER : null;
    },
  }),
  'programs.update_settings': write('core.org.read', updateProgramSettingsOperation, {
    refuse: (data) => (data.patch.moneyMinRole ? NO_SHARING : null),
  }),
  'variants.save_attributes': write('project:update', saveAttributesOperation),
  'variants.create': write('project:update', createVariantsOperation, {
    records: (data) => data.rows.length,
  }),
  'variants.update': write('core.org.read', updateVariantOperation),
  'variants.retire': write('core.org.read', retireVariantOperation),
  'variants.restore': write('core.org.read', restoreVariantOperation),
  'variants.set_rate': write('core.org.read', setVariantRateOperation),
  'price_card.create_draft': write('core.org.read', createDraftVersionOperation),
  'price_card.update_draft': write('core.org.read', updateDraftVersionOperation),
  'price_card.publish': write('core.org.read', publishVersionOperation),
  'charges.add': write('core.org.read', addOneTimeChargeOperation),
  'charges.update': write('core.org.read', updateOneTimeChargeOperation),
  'schedules.create': write('core.org.read', createScheduleOperation, {
    records: (data) => data.input.lines.length * BUILDS_PER_LINE,
  }),
  'schedules.update': write('core.org.read', updateScheduleOperation, {
    records: (data) => (data.patch.lines?.length ?? 1) * BUILDS_PER_LINE,
  }),
  'schedules.pause': write('core.org.read', pauseScheduleOperation),
  'schedules.resume': write('core.org.read', resumeScheduleOperation, { records: () => BUILDS_PER_LINE }),
  'schedules.end': write('core.org.read', endScheduleOperation),
  'builds.create': write('core.org.read', createBuildOperation, {
    refuse: (data) => (data.rateOverride === undefined || data.rateOverride === null ? null : NO_OVERRIDE),
  }),
  'builds.create_many': write('core.org.read', createBuildsOperation, {
    records: (data) => data.rows.length,
  }),
  'builds.update': write('core.org.read', updateBuildOperation, {
    refuse: (data) => {
      if (data.patch.rateOverride !== undefined) return NO_OVERRIDE;
      return data.patch.assigneeId !== undefined
        ? 'An API token cannot reassign a build. Do that in Projects.'
        : null;
    },
  }),
  'builds.cancel': write('core.org.read', cancelBuildsOperation, { records: (data) => data.ids.length }),
  'builds.restore': write('core.org.read', restoreBuildsOperation, { records: (data) => data.ids.length }),
  'output.log': write('core.org.read', logOutputOperation, { records: (data) => data.entries.length }),
  'records.link': write('core.org.read', guardedLinkRecord, {
    refuse: (data) => {
      if (data.from.type === 'pulse_job' || data.to.type === 'pulse_job') return NO_PULSE;
      return data.cache ? 'An API token cannot set the title or address of a link.' : null;
    },
  }),
};
